package com.pokedaisy.app.companion.data

import okio.Path

/**
 * Mystery Dungeon's own art, rebuilt from the player's cart (nothing bundled): the portraits ("kao" faces, 40x40) the
 * companion's TEAM shows, as the game shows them beside its text boxes.
 *
 * Red Rescue Team keeps them in its "monster" file archive (pret/pmd-red's gMonsterFileArchive: a `pksdir0` header,
 * a count and a table of {name, data} pointers): `kaoNNN` by species id, each a SIRO block pointing at a table of
 * {palette, picture} per emotion (the first is the plain face). A palette is 16 {r, g, b, 0x80}; a picture is AT4PX-
 * compressed 4bpp tiles, 5 x 5 of them (pret's decompress_at.c, ported in [decompressAt]). Only the species the story
 * gives a face (73 in Red) have one; the others get the companion's own drawing.
 */
object PmdArt {
    /** Bump when what [extractTo] writes changes (ROMs scanned before get scanned again). */
    private const val VERSION = 1
    const val PORTRAIT_SIZE = 40

    /** The art path of [species]' portrait (the running game's ids), under RomArt's dir. */
    fun portraitPath(species: Int) = when (activeGame) {
        GameKind.PMD_SKY -> skyPortraitPath("pmd/sky", species)
        GameKind.PMD_TIME -> skyPortraitPath("pmd/time", species)
        GameKind.PMD_DARKNESS -> skyPortraitPath("pmd/darkness", species)
        else -> "pmd/red/kao/$species.png"
    }

    private fun skyPortraitPath(dir: String, species: Int) = "$dir/kao/$species.png"

    /** Where an Explorers cart's portraits go, by its header's game code; null for any other cart. */
    fun explorersDir(code: String?): String? = when (code) {
        PmdSky.GAME_CODE -> "pmd/sky"
        PmdTd.TIME_CODE -> "pmd/time"
        PmdTd.DARKNESS_CODE -> "pmd/darkness"
        else -> null
    }

    /**
     * Explorers of Sky's faces (and Time / Darkness', the same file), from its FONT/kaomado.kao: 160 bytes an entity (40
     * emotions' offsets, the first the plain face; 0 or negative = none), each face 16 {r, g, b} then the same AT4PX tiles
     * as Red's. Female forms (600 on) have their own entries.
     */
    fun prefetchSky(filesDir: Path, rom: Path) {
        background("pokedaisy-pmd-sky-art") {
            runCatching {
                val wrote = extractSkyTo(rom, RomArt.dir(filesDir))
                if (wrote.isNotEmpty()) RomArt.announce()
            }.onFailure { Logs.w("PmdArt: Sky's portraits failed", it) }
        }
    }

    /** Writes [rom]'s portraits into [dir] if it's Explorers of Sky / Time / Darkness (US; once per [VERSION]); returns the paths written. */
    fun extractSkyTo(rom: Path, dir: Path): List<String> = withRomFile(rom) { f ->
        val header = f.readFully(0, 0x200)
        val base = explorersDir(ascii(header, 0x0C, 4)) ?: return@withRomFile emptyList()
        val marker = dir / "$base/scanned-v$VERSION"
        if (marker.isFile) return@withRomFile emptyList()
        val kao = NdsArt.file(f, header, "FONT/kaomado.kao") ?: return@withRomFile emptyList()
        val wrote = ArrayList<String>()
        for ((species, img) in skyPortraits(kao)) {
            val path = skyPortraitPath(base, species)
            (dir / path).writeAtomically(img.png())
            wrote += path
        }
        if (wrote.isNotEmpty()) marker.writeText(wrote.size.toString())
        wrote
    }

    /** Every entity's plain face in a kaomado.kao, by its id. */
    fun skyPortraits(kao: ByteArray): Map<Int, RomArt.Image> {
        val out = LinkedHashMap<Int, RomArt.Image>()
        for (species in 1 until kao.size / 160) {
            val at = u32(kao, species * 160).toInt()
            if (at <= 0 || at + 48 >= kao.size) continue
            val colors = IntArray(16) { k ->
                val o = at + 3 * k
                (0xFF shl 24) or ((kao[o].toInt() and 0xFF) shl 16) or ((kao[o + 1].toInt() and 0xFF) shl 8) or (kao[o + 2].toInt() and 0xFF)
            }
            val px = runCatching { decompressAt(kao, at + 48) }.getOrNull() ?: continue
            if (px.size >= 800) out[species] = tiles(px, colors)
        }
        return out
    }

    /** Rebuilds the portraits in the background when [rom] is Red Rescue Team and they aren't cached yet. */
    fun prefetch(filesDir: Path, rom: Path) {
        background("pokedaisy-pmd-art") {
            runCatching {
                val wrote = extractTo(readRomFile(rom), RomArt.dir(filesDir))
                if (wrote.isNotEmpty()) RomArt.announce()
            }.onFailure { Logs.w("PmdArt: failed", it) }
        }
    }

    /** Writes [rom]'s portraits into [dir] if it's Red Rescue Team (once per [VERSION]); returns the paths written. */
    fun extractTo(rom: ByteArray, dir: Path): List<String> {
        if (rom.size < 0xB0 || ascii(rom, 0xAC, 4) != PmdRed.GAME_CODE) return emptyList()
        val marker = dir / "pmd/red/scanned-v$VERSION"
        if (marker.isFile) return emptyList()
        val wrote = ArrayList<String>()
        for ((species, img) in portraits(rom)) {
            val path = portraitPath(species)
            (dir / path).writeAtomically(img.png())
            wrote += path
        }
        if (wrote.isNotEmpty()) marker.writeText(wrote.size.toString())
        return wrote
    }

    /** Every species' plain portrait in [rom], by species id. */
    fun portraits(rom: ByteArray): Map<Int, RomArt.Image> {
        val files = monsterArchive(rom) ?: return emptyMap()
        val out = LinkedHashMap<Int, RomArt.Image>()
        for ((name, at) in files) {
            if (!name.startsWith("kao")) continue
            val species = name.removePrefix("kao").toIntOrNull() ?: continue
            runCatching { portrait(rom, at) }.getOrNull()?.let { out[species] = it }
        }
        return out
    }

    /** The file archive holding the `kao` files: name -> file offset in [rom]. */
    internal fun monsterArchive(rom: ByteArray): Map<String, Int>? {
        val magic = byteArrayOf(0x70, 0x6B, 0x73, 0x64, 0x69, 0x72, 0x30, 0)   // "pksdir0\0"
        var i = 0
        while (true) {
            i = indexOf(rom, magic, i)
            if (i < 0) return null
            val count = u32(rom, i + 8)
            val entries = u32(rom, i + 12) - ROM
            if (count in 1..4999 && entries in 0..(rom.size - count * 8L)) {
                val files = HashMap<String, Int>()
                for (k in 0 until count.toInt()) {
                    val name = cString(rom, u32(rom, entries.toInt() + 8 * k) - ROM) ?: continue
                    val data = u32(rom, entries.toInt() + 8 * k + 4) - ROM
                    if (data in 0 until rom.size) files[name] = data.toInt()
                }
                if (files.keys.any { it.startsWith("kao") }) return files
            }
            i += magic.size
        }
    }

    /** A SIRO block's first portrait (the plain face) as a 40x40 image; null when it has none. */
    private fun portrait(rom: ByteArray, at: Int): RomArt.Image? {
        if (ascii(rom, at, 4) != "SIRO") return null
        val table = (u32(rom, at + 4) - ROM).toInt()
        val pal = u32(rom, table) - ROM
        val gfx = u32(rom, table + 4) - ROM
        if (pal !in 0 until rom.size || gfx !in 0 until rom.size) return null
        val colors = IntArray(16) { k ->
            val o = pal.toInt() + 4 * k
            (0xFF shl 24) or ((rom[o].toInt() and 0xFF) shl 16) or ((rom[o + 1].toInt() and 0xFF) shl 8) or (rom[o + 2].toInt() and 0xFF)
        }
        val px = decompressAt(rom, gfx.toInt()) ?: return null
        if (px.size < 800) return null
        return tiles(px, colors)
    }

    /** 5 x 5 4bpp tiles (low nibble the left pixel) in [colors]: a 40x40 portrait. */
    private fun tiles(px: ByteArray, colors: IntArray): RomArt.Image {
        val img = RomArt.Image(PORTRAIT_SIZE, PORTRAIT_SIZE)
        for (t in 0 until 25) {
            val tx = t % 5
            val ty = t / 5
            for (y in 0 until 8) for (x in 0 until 8) {
                val b = px[t * 32 + y * 4 + x / 2].toInt() and 0xFF
                val v = if (x and 1 == 1) b shr 4 else b and 0xF
                img.argb[(ty * 8 + y) * PORTRAIT_SIZE + tx * 8 + x] = colors[v]
            }
        }
        return img
    }

    /**
     * pret/pmd-red's DecompressAT (decompress_at.c): an AT4PX / AT3PX block at [at] in [src]. Each flag byte's bits pick,
     * high bit first, a literal byte or a command; nine of the commands (by the header's own numbers) write two bytes of
     * nibble patterns, the rest copy [command] bytes from up to 4 KB back.
     */
    fun decompressAt(src: ByteArray, at: Int): ByteArray? {
        fun b(i: Int) = src[at + i].toInt() and 0xFF
        val tag = ascii(src, at, 4)
        val start = when (tag) { "AT4P" -> 0x12; "AT3P" -> 0x10; else -> return null }
        val length = b(5) or (b(6) shl 8)
        if (b(4) == 'N'.code) return ByteArray(length) { src[at + 7 + it] }
        val flags = IntArray(9) { b(7 + it) + 3 }
        val out = ArrayList<Byte>(1024)
        var cur = start
        var bit = 8
        var current = 0
        while (cur < length) {
            if (bit == 8) { current = b(cur++); bit = 0 }
            if (current and 0x80 == 0) {
                var command = (b(cur) shr 4) + 3
                for (n in 0 until 9) if (command == flags[n]) command = 0x1F - n
                val c = b(cur) and 0xF
                val pattern = when (command) {
                    0x1F -> intArrayOf(c, c, c, c)
                    0x1E -> intArrayOf(c, c + 1, c + 1, c + 1)
                    0x1D -> intArrayOf(c, c - 1, c, c)
                    0x1C -> intArrayOf(c, c, c - 1, c)
                    0x1B -> intArrayOf(c, c, c, c - 1)
                    0x1A -> intArrayOf(c, c - 1, c - 1, c - 1)
                    0x19 -> intArrayOf(c, c + 1, c, c)
                    0x18 -> intArrayOf(c, c, c + 1, c)
                    0x17 -> intArrayOf(c, c, c, c + 1)
                    else -> null
                }
                if (pattern != null) {
                    out += (((pattern[0] and 0xF) shl 4) or (pattern[1] and 0xF)).toByte()
                    out += (((pattern[2] and 0xF) shl 4) or (pattern[3] and 0xF)).toByte()
                    cur++
                } else {
                    var from = ((b(cur) and 0xF) shl 8) + b(cur + 1) + out.size - 0x1000
                    cur += 2
                    repeat(command) {
                        if (from !in out.indices) return null
                        out += out[from++]
                    }
                }
            } else out += src[at + cur++]
            bit++
            current = current shl 1
        }
        return out.toByteArray()
    }

    private const val ROM = 0x08000000L

    private fun ascii(b: ByteArray, at: Int, len: Int): String =
        if (at < 0 || at + len > b.size) "" else buildString { for (i in 0 until len) append((b[at + i].toInt() and 0xFF).toChar()) }

    private fun u32(b: ByteArray, o: Int): Long =
        if (o < 0 || o + 4 > b.size) -1L
        else (b[o].toLong() and 0xFF) or ((b[o + 1].toLong() and 0xFF) shl 8) or
            ((b[o + 2].toLong() and 0xFF) shl 16) or ((b[o + 3].toLong() and 0xFF) shl 24)

    private fun cString(b: ByteArray, at: Long): String? {
        if (at !in 0 until b.size) return null
        val sb = StringBuilder()
        for (i in 0 until 32) {
            val o = (at + i).toInt()
            if (o >= b.size) return null
            val c = b[o].toInt() and 0xFF
            if (c == 0) return sb.toString().ifEmpty { null }
            sb.append(c.toChar())
        }
        return null
    }

    private fun indexOf(hay: ByteArray, needle: ByteArray, from: Int): Int {
        outer@ for (i in from..hay.size - needle.size) {
            for (j in needle.indices) if (hay[i + j] != needle[j]) continue@outer
            return i
        }
        return -1
    }
}
