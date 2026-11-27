package com.pokedaisy.app.companion.kits

import com.pokedaisy.app.companion.data.BestEffort
import com.pokedaisy.app.companion.data.GameKind
import com.pokedaisy.app.companion.data.KitNode
import com.pokedaisy.app.companion.data.NativeConfig
import com.pokedaisy.app.companion.data.kitBaseConfig
import com.pokedaisy.app.companion.data.kitBuildNativeConfig
import okio.ByteString.Companion.decodeBase64
import okio.ByteString.Companion.toByteString

/** Who made a kit and which one it is ([GameKit.info]). */
data class KitInfo(val id: String, val name: String, val author: String, val version: Int)

/** The engine a kit's game is built on: what the app reads it as (GameKind FIRERED / EMERALD). */
enum class KitEngine(val id: String) { FIRERED("firered"), EMERALD("emerald") }

/** The game a kit is for: matched by the masked SHA-1 the Poller hashes a ROM by, or the file's CRC32. */
data class KitGame(
    val title: String,
    val gameVersion: String?,
    val engine: KitEngine,
    val code: String?,
    val sha1s: Set<String>,
    val crc32s: Set<String>,
    val sizes: Set<Long>,
) {
    fun matches(sha1: String?, crc32: String?, size: Long, code: String?): Boolean =
        (sizes.isEmpty() || size in sizes) && (this.code == null || this.code == code) &&
            (sha1?.lowercase() in sha1s || crc32?.lowercase() in crc32s)
}

/**
 * A game kit, read and checked (docs/plans/game-kits.md): the game it's for, and the config the app reads it with,
 * built by KitConfigsGen.kt on [baseKey]'s. [official] only when its manifest's signature is one of [KitKeys]'.
 */
data class GameKit(
    val info: KitInfo,
    val game: KitGame,
    val config: NativeConfig,
    val baseKey: String?,
    val official: Boolean,
    /** What the companion reads it as: [KitGame]'s `kind`, else the built-in game its base config is, else the engine. */
    val kind: GameKind = if (game.engine == KitEngine.FIRERED) GameKind.FIRERED else GameKind.EMERALD,
    val pictures: Map<String, ByteArray> = emptyMap(),
    /** The lowest app version it's for ("1.7.0"), from its signed manifest; null for a player's kit. */
    val minApp: String? = null,
    /** Its EXPAND / field reads ([KitWide]); null = none. */
    val wide: KitWide? = null,
    /** Where its own names and data are in the ROM ([KitNames]); null = its base game's. */
    val names: KitNames? = null,
    /** Its other builds (`[build.<name>]`): each a whole kit for one build, its config / wide / names the kit's with the
     * build's own on top. Empty for a one-build kit. */
    val builds: List<GameKit> = emptyList(),
    /** The build's name ("v5-7-bugfix-2"); null for the kit's own [game]. */
    val buildName: String? = null,
) {
    /** Every build this kit can match: its own [game] (when that names a ROM) and each of [builds]. */
    fun matchable(): List<GameKit> =
        (if (game.sha1s.isNotEmpty() || game.crc32s.isNotEmpty()) listOf(copy(builds = emptyList())) else emptyList()) + builds
}

object GameKits {
    const val FORMAT = 1
    /** The prefix only a signed kit's id may have. */
    const val OFFICIAL_PREFIX = "official."

    private val ID = Regex("[a-z0-9][a-z0-9._-]{2,63}")
    private val SHA1 = Regex("[0-9a-f]{40}")
    private val CRC = Regex("[0-9a-f]{8}")
    private val CODE = Regex("[A-Z0-9]{4}")

    /** [text] (a kit.toml) as a kit; [official] = its package's signature held ([KitPackage]). */
    fun read(text: String, official: Boolean): GameKit {
        val doc = KitToml.parse(text)
        val root = Fields(doc.table("")!!, "")
        if (root.num("format") != FORMAT.toLong()) throw KitError("This kit is format ${root.raw("format")}; this app reads format $FORMAT")
        root.done()

        val k = Fields(doc.table("kit") ?: throw KitError("The kit has no [kit] table"), "kit")
        val id = k.str("id")
        if (!ID.matches(id)) throw KitError("The kit's id should be 3 to 64 of a-z, 0-9, . _ -")
        if (id.startsWith(OFFICIAL_PREFIX) != official) throw KitError(
            if (official) "An official kit's id starts with $OFFICIAL_PREFIX" else "Only a signed kit's id can start with $OFFICIAL_PREFIX")
        val info = KitInfo(id, k.label("name"), k.label("author"), k.num("version").toInt().also {
            if (it !in 1..1_000_000) throw KitError("The kit's version should be 1 or more")
        })
        k.done()

        val g = Fields(doc.table("game") ?: throw KitError("The kit has no [game] table"), "game")
        val (game, kindName) = readGame(g, null)
        g.done()

        val tablesUsed = hashSetOf("", "kit", "game")
        val cfgTable = doc.table("config") ?: throw KitError("The kit has no [config] table")
        val node = KitNode(doc, cfgTable, "config")
        val baseKey = node.baseName()
        val base = baseKey?.let { kitBaseConfig(it) ?: throw KitError("`config.base` can't be $it: no config by that name") }
        val config = kitBuildNativeConfig(node, base)
        node.unread().firstOrNull()?.let { throw KitError("`$it` isn't something a config has") }
        tablesUsed += node.tablesRead()
        val engineKind = if (game.engine == KitEngine.FIRERED) GameKind.FIRERED else GameKind.EMERALD
        val kind = kindName?.let(::kindOf) ?: BestEffort.candidates.firstOrNull { it.cfg === base }?.kind ?: engineKind
        val wide = doc.table("wide")?.let { tablesUsed += "wide"; KitWide.read(it) }
        val names = doc.table("names")?.let { tablesUsed += "names"; KitNames.read(it, "names") }

        // [build.<name>]: another build of the game, matched by its own hashes, with its own [build.<name>.config] (and
        // .wide / .names) on top of the kit's.
        val builds = doc.tables.keys.mapNotNull { BUILD.matchEntire(it)?.groupValues?.get(1) }.map { b ->
            val bf = Fields(doc.table("build.$b")!!, "build.$b")
            val (bg, bk) = readGame(bf, game)
            bf.done()
            tablesUsed += "build.$b"
            if (bg.sha1s.isEmpty() && bg.crc32s.isEmpty()) throw KitError("[build.$b] names its ROM by sha1 or crc32")
            val bconfig = doc.table("build.$b.config")?.let { t ->
                if ("base" in t.entries) throw KitError("Line ${t.lines["base"]}: a build's config builds on the kit's (no base)")
                val bn = KitNode(doc, t, "build.$b.config", inherit = true)
                kitBuildNativeConfig(bn, config).also {
                    bn.unread().firstOrNull()?.let { u -> throw KitError("`$u` isn't something a config has") }
                    tablesUsed += bn.tablesRead()
                }
            } ?: config
            GameKit(
                info, bg, bconfig, baseKey, official, bk?.let(::kindOf) ?: kind,
                wide = doc.table("build.$b.wide")?.let { tablesUsed += "build.$b.wide"; KitWide.read(it) } ?: wide,
                names = doc.table("build.$b.names")?.let { tablesUsed += "build.$b.names"; KitNames.read(it, "build.$b.names") } ?: names,
                buildName = b,
            )
        }
        if (builds.size > MAX_BUILDS) throw KitError("A kit has $MAX_BUILDS builds at most")
        if (game.sha1s.isEmpty() && game.crc32s.isEmpty() && builds.isEmpty()) throw KitError("The kit names its game by sha1 or crc32")
        doc.tables.keys.firstOrNull { it !in tablesUsed }?.let { throw KitError("A kit has no [$it] table") }
        return GameKit(info, game, config, baseKey, official, kind, wide = wide, names = names, builds = builds)
    }

    private const val MAX_BUILDS = 32
    private val BUILD = Regex("build\\.([a-z0-9_-]{1,32})")

    private fun kindOf(name: String): GameKind = KIT_KINDS.firstOrNull { it.name == name }
        ?: throw KitError("The game's kind can't be $name (one of the GBA games the app reads, like FIRERED or UNBOUND)")

    /** A [game] or [build.<name>] table: its title, engine, code and kind default to [parent]'s (a build's), its
     * version and hashes are its own. */
    private fun readGame(g: Fields, parent: KitGame?): Pair<KitGame, String?> {
        val engineId = g.strOrNull("engine") ?: parent?.engine?.id ?: g.str("engine")
        val game = KitGame(
            title = g.labelOrNull("title") ?: parent?.title ?: g.label("title"),
            gameVersion = g.labelOrNull("version"),
            engine = KitEngine.entries.firstOrNull { it.id == engineId } ?: throw KitError("The game's engine is firered or emerald"),
            code = (g.strOrNull("code") ?: parent?.code)?.also { if (!CODE.matches(it)) throw KitError("The game's code is 4 capitals or digits") },
            sha1s = g.strs("sha1").map { it.lowercase() }.onEach { if (!SHA1.matches(it)) throw KitError("A sha1 is 40 hex digits") }.toSet(),
            crc32s = g.strs("crc32").map { it.lowercase() }.onEach { if (!CRC.matches(it)) throw KitError("A crc32 is 8 hex digits") }.toSet(),
            sizes = g.nums("size").onEach { if (it !in 0x100L..0x2000000L) throw KitError("The game's size isn't a GBA ROM's") }.toSet()
                .ifEmpty { parent?.sizes ?: emptySet() },
        )
        return game to g.strOrNull("kind")
    }

    /** The kinds a kit's game may be read as: the Gen 3 GBA games' (never a Game Boy, DS, 3DS or spin-off reader). */
    val KIT_KINDS: List<GameKind> = listOf(
        GameKind.FIRERED, GameKind.EMERALD, GameKind.UNBOUND, GameKind.GAIA, GameKind.RADICAL_RED, GameKind.ODYSSEY,
        GameKind.HEART_AND_SOUL, GameKind.LAZARUS, GameKind.ROWE, GameKind.EMERALD_ROGUE, GameKind.AMETHYST,
        GameKind.EMERALD_SEAGLASS, GameKind.CELIA, GameKind.TMT2, GameKind.SOULGOLD, GameKind.GLAZED, GameKind.IMPERIUM,
        GameKind.QUETZAL, GameKind.ORANGE_ISLANDS, GameKind.RECHARGED_YELLOW, GameKind.MARIOMON, GameKind.SWORD_SHIELD,
        GameKind.GS_CHRONICLES, GameKind.ELITE_REDUX, GameKind.TEAM_ROCKET, GameKind.WISHES, GameKind.DREAMSTONE,
        GameKind.MONOMYTH, GameKind.RHYTHM, GameKind.OOPS_ALL_EEVEES, GameKind.CERULEUM, GameKind.RECORDKEEPERS,
        GameKind.GEN3_EVOLVED, GameKind.HNS_LEGENDS,
    )

    /** One of a kit's plain tables ([kit], [game], the file's top): known keys only, each read once. */
    private class Fields(val t: KitTomlTable, val name: String) {
        val read = HashSet<String>()
        fun where(key: String) = "Line ${t.lines[key] ?: t.line}: `${if (name.isEmpty()) "" else "$name."}$key`"
        fun raw(key: String): String = (t.entries[key] as? KitValue.Num)?.raw ?: "?"
        fun get(key: String): KitValue? = t.entries[key].also { read += key }
        fun num(key: String): Long = (get(key) as? KitValue.Num)?.value ?: throw KitError("${where(key)} should be a number")
        fun strOrNull(key: String): String? = when (val v = get(key)) {
            null -> null
            is KitValue.Str -> v.value
            else -> throw KitError("${where(key)} should be a string")
        }
        fun str(key: String): String = strOrNull(key) ?: throw KitError("${where(key)} is missing")
        fun labelOrNull(key: String): String? = strOrNull(key)?.trim()?.also {
            if (it.isEmpty() || it.length > KitLimits.LABEL_CHARS) throw KitError("${where(key)} should be 1 to ${KitLimits.LABEL_CHARS} characters")
        }
        fun label(key: String): String = labelOrNull(key) ?: throw KitError("${where(key)} is missing")
        fun strs(key: String): List<String> = when (val v = get(key)) {
            null -> emptyList()
            is KitValue.Str -> listOf(v.value)
            is KitValue.Arr -> v.items.map { (it as? KitValue.Str)?.value ?: throw KitError("${where(key)} should be strings") }
            else -> throw KitError("${where(key)} should be a string or a list of them")
        }
        fun nums(key: String): List<Long> = when (val v = get(key)) {
            null -> emptyList()
            is KitValue.Num -> listOf(v.value)
            is KitValue.Arr -> v.items.map { (it as? KitValue.Num)?.value ?: throw KitError("${where(key)} should be numbers") }
            else -> throw KitError("${where(key)} should be a number or a list of them")
        }
        fun done() {
            t.entries.keys.firstOrNull { it !in read }?.let { throw KitError("${where(it)} isn't something [$name] has") }
        }
    }
}

/** The public keys an official kit's signature may be by: the one in use and a spare (docs/plans/game-kits.md). */
object KitKeys {
    class Key(val id: Int, hex: String) {
        val bytes: ByteArray = ByteArray(32) { hex.substring(2 * it, 2 * it + 2).toInt(16).toByte() }
    }

    val ALL = listOf(
        Key(1, "ea9e4ed265d28e8fbdec68ee6e295c3853166e22a827cbe99c8664b0894e4c39"),
        Key(2, "e06e6357472ea7f3532251c21558e6e34151b396bbf3e64319376986f800365b"),
    )
}

/**
 * A kit's package (its .pdkit unzipped, `KitFiles` on Android): `kit.toml`, up to [KitLimits.PICTURES] PNGs, and for
 * an official kit `manifest.toml` + `signature`. Every file is checked here before anything is read: the names, the
 * sizes, no game cartridge's data, the pictures' PNG headers, and the signature over the manifest, whose SHA-256s
 * must be every other file's. A signature that doesn't hold refuses the kit: a signed kit someone changed is no kit.
 */
object KitPackage {
    const val KIT = "kit.toml"
    const val MANIFEST = "manifest.toml"
    const val SIGNATURE = "signature"
    private val PICTURE = Regex("[a-z0-9_-]{1,32}\\.png")

    fun allowedName(name: String) = name == KIT || name == MANIFEST || name == SIGNATURE || PICTURE.matches(name)

    fun read(files: Map<String, ByteArray>, appVersion: String?, keys: List<KitKeys.Key> = KitKeys.ALL): GameKit {
        if (files.size > KitLimits.PACKAGE_ENTRIES) throw KitError("The kit has too many files")
        if (files.values.sumOf { it.size.toLong() } > KitLimits.UNPACKED_BYTES) throw KitError("The kit is too big")
        files.keys.firstOrNull { !allowedName(it) }?.let { throw KitError("A kit can't hold \"${it.take(40)}\"") }
        for ((name, bytes) in files) if (looksLikeCart(bytes)) throw KitError("\"$name\" holds a game's data: a kit can't")
        val pictures = files.filterKeys { PICTURE.matches(it) }
        if (pictures.size > KitLimits.PICTURES) throw KitError("A kit holds ${KitLimits.PICTURES} pictures at most")
        for ((name, png) in pictures) checkPng(name, png)
        val text = decode(files[KIT] ?: throw KitError("Not a game kit: it has no $KIT"))
        val manifest = files[MANIFEST]
        val signature = files[SIGNATURE]
        val signed = when {
            manifest == null && signature == null -> null
            manifest == null || signature == null -> throw KitError("The kit's signature is incomplete")
            else -> checkSignature(manifest, signature, files, keys)
        }
        signed?.minApp?.let { if (appVersion != null && compareVersions(appVersion, it) < 0) throw KitError("This kit needs PokeDaisy $it or newer") }
        val kit = GameKits.read(text, official = signed != null)
        if (signed != null && (kit.info.id != signed.id || kit.info.version != signed.version))
            throw KitError("The kit's signature is for another kit")
        return kit.copy(pictures = pictures, minApp = signed?.minApp)
    }

    internal fun decode(b: ByteArray): String = try {
        b.decodeToString(throwOnInvalidSequence = true)
    } catch (_: CharacterCodingException) {
        throw KitError("The kit's $KIT isn't UTF-8 text")
    }

    private class Manifest(val id: String, val version: Int, val minApp: String?)

    /** [signature] (`ed25519 <key id> <base64>`) over [signed] by one of [keys]: throws when it isn't. */
    fun checkSigned(signed: ByteArray, signature: ByteArray, keys: List<KitKeys.Key>) {
        val parts = decode(signature).trim().split(' ')
        if (parts.size != 3 || parts[0] != "ed25519") throw KitError("The kit's signature isn't one this app reads")
        val key = keys.firstOrNull { it.id.toString() == parts[1] } ?: throw KitError("The kit is signed with a key this app doesn't know")
        val sig = parts[2].decodeBase64()?.toByteArray() ?: throw KitError("The kit's signature isn't one this app reads")
        if (!Ed25519.verify(signed, sig, key.bytes)) throw KitError("The kit was changed after it was signed")
    }

    private fun checkSignature(manifest: ByteArray, signature: ByteArray, files: Map<String, ByteArray>, keys: List<KitKeys.Key>): Manifest {
        checkSigned(manifest, signature, keys)
        val doc = KitToml.parse(decode(manifest))
        val t = doc.table("") ?: throw KitError("The kit's manifest is empty")
        if (doc.tables.size != 1) throw KitError("The kit's manifest has tables it shouldn't")
        fun str(k: String) = (t.entries[k] as? KitValue.Str)?.value
        fun num(k: String) = (t.entries[k] as? KitValue.Num)?.value
        if (num("format") != GameKits.FORMAT.toLong()) throw KitError("The kit's manifest isn't one this app reads")
        val listed = ((t.entries["files"] as? KitValue.Arr)?.items ?: throw KitError("The kit's manifest lists no files")).associate {
            val p = (it as? KitValue.Arr)?.items
            val n = (p?.getOrNull(0) as? KitValue.Str)?.value
            val h = (p?.getOrNull(1) as? KitValue.Str)?.value
            if (p?.size != 2 || n == null || h == null) throw KitError("The kit's manifest lists a file wrongly")
            n to h.lowercase()
        }
        val signed = files.keys - setOf(MANIFEST, SIGNATURE)
        if (listed.keys != signed) throw KitError("The kit's files aren't the ones it was signed with")
        for (n in signed) if (files.getValue(n).toByteString().sha256().hex() != listed[n]) throw KitError("The kit was changed after it was signed")
        return Manifest(str("id") ?: throw KitError("The kit's manifest has no id"),
            num("version")?.toInt() ?: throw KitError("The kit's manifest has no version"), str("minApp"))
    }

    /** A GBA / DS (the logo at 0x04 / 0xC0) or Game Boy (0x104) cartridge header: a ROM's bytes, never in a kit. */
    fun looksLikeCart(b: ByteArray): Boolean {
        fun at(off: Int, vararg v: Int) = b.size >= off + v.size && v.indices.all { (b[off + it].toInt() and 0xFF) == v[it] }
        val logo = intArrayOf(0x24, 0xFF, 0xAE, 0x51, 0x69, 0x9A, 0xA2, 0x21)
        return at(0x04, *logo) || at(0xC0, *logo) || at(0x104, 0xCE, 0xED, 0x66, 0x66, 0xCC, 0x0D)
    }

    private fun checkPng(name: String, b: ByteArray) {
        if (b.size > KitLimits.PICTURE_BYTES) throw KitError("\"$name\" is too big")
        val sig = intArrayOf(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
        if (b.size < 33 || sig.indices.any { (b[it].toInt() and 0xFF) != sig[it] } || b.decodeToString(12, 16) != "IHDR")
            throw KitError("\"$name\" isn't a PNG picture")
        fun u32(o: Int) = (0 until 4).fold(0L) { a, i -> (a shl 8) or (b[o + i].toLong() and 0xFF) }
        val w = u32(16); val h = u32(20)
        if (w !in 1..KitLimits.PICTURE_SIDE.toLong() || h !in 1..KitLimits.PICTURE_SIDE.toLong())
            throw KitError("\"$name\" is larger than ${KitLimits.PICTURE_SIDE} x ${KitLimits.PICTURE_SIDE}")
    }

    /** "1.7.0" vs "1.6.2.1", by number. */
    fun compareVersions(a: String, b: String): Int {
        val x = a.split('.', '-').map { it.toIntOrNull() ?: 0 }
        val y = b.split('.', '-').map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(x.size, y.size)) {
            val c = (x.getOrElse(i) { 0 }).compareTo(y.getOrElse(i) { 0 })
            if (c != 0) return c
        }
        return 0
    }
}
