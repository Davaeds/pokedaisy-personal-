package com.pokedaisy.app.companion.data

import okio.Path

/**
 * Shared DS per-ROM gameplay helpers used by both Android and iOS:
 * - Wild encounter rate tables for retail carts, language ports, and supported DS hacks (`pk_nds_set_wild_rates`)
 * - Battle-engine hack detection for `ExpShare.dsFind`
 * - Gen 4 code-patch eligibility for `DsInstantText` / `DsReusableTms`
 */
object DsWildRates {
    /** Gen 4 game code prefixes whose ARM9 text printer and TM-use sites match [DsInstantText] / [DsReusableTms]. */
    val DS_TEXT_CODES = setOf("IPK", "IPG", "CPU")

    /** Whether [code] belongs to a Gen 4 DS cart supporting Instant Text / Reusable TMs code writes. */
    fun supportsCodeMods(code: String?): Boolean = !code.isNullOrEmpty() && code.take(3) in DS_TEXT_CODES

    /** Whether the ROM at [path] with header [code] is Origin HeartGold. */
    fun isOriginHeartGold(path: Path, code: String): Boolean =
        code == OriginHeartGold.CODE && runCatching { OriginHeartGold.matches(path) }.getOrDefault(false)

    /**
     * Hacks that keep a retail Gen 4 / Gen 5 header and ship modified battle code where [ExpShare.dsFind]'s
     * retail battle overlay offsets are not verified.
     */
    fun isBattleHack(path: Path, code: String): Boolean = runCatching {
        code == RenegadePlatinum.CODE && RenegadePlatinum.matches(path) ||
            (code == Black2Redux.CODE_BLACK2 || code == Black2Redux.CODE_WHITE2) && Black2Redux.matches(path) ||
            code == HeartfeltGold.CODE && HeartfeltGold.matches(path) ||
            (code == SacredGold.CODE_SACRED_GOLD || code == SacredGold.CODE_STORM_SILVER) && SacredGold.matches(path)
    }.getOrDefault(true)

    /**
     * Returns a lazy `[map, grass, surf]` wild-encounter rate loader for [code] (and [path] for supported ROM hacks),
     * or null when the cart is unknown. Hack detection runs here; the returned lambda loads/reads the rate table lazily
     * when the emulator core starts (preserving Android's lazy rate loading while sharing one resolver across hosts).
     */
    fun resolver(path: Path?, code: String, isOrigin: Boolean? = null): (() -> IntArray)? {
        if (code.isEmpty()) return null
        if (path != null) {
            val origin = isOrigin ?: isOriginHeartGold(path, code)
            if (origin) {
                return { (OriginHeartGold.data ?: NdsArt.readOrigin(path))?.wildRates ?: IntArray(0) }
            }
            if (code == RenegadePlatinum.CODE && runCatching { RenegadePlatinum.matches(path) }.getOrDefault(false)) {
                return { (RenegadePlatinum.data ?: NdsArt.readRenegade(path))?.wildRates ?: IntArray(0) }
            }
            if ((code == Black2Redux.CODE_BLACK2 || code == Black2Redux.CODE_WHITE2) &&
                runCatching { Black2Redux.matches(path) }.getOrDefault(false)
            ) {
                return { (Black2Redux.data ?: NdsArt.readRedux(path))?.wildRateWords() ?: IntArray(0) }
            }
            if (code == HeartfeltGold.CODE && runCatching { HeartfeltGold.matches(path) }.getOrDefault(false)) {
                return { (HeartfeltGold.data ?: NdsArt.readHeartfelt(path))?.wildRates ?: IntArray(0) }
            }
            if ((code == SacredGold.CODE_SACRED_GOLD || code == SacredGold.CODE_STORM_SILVER) &&
                runCatching { SacredGold.matches(path) }.getOrDefault(false)
            ) {
                return { (SacredGold.data ?: NdsArt.readSacredGold(path))?.wildRates ?: IntArray(0) }
            }
        }
        return retailResolverForCode(code)
    }

    /**
     * Resolves `[map, grass, surf]` wild-encounter rate triples for [code] (and [path] for supported ROM hacks).
     * Returns null when the cart is unknown, or an [IntArray] ready for `pk_nds_set_wild_rates`.
     */
    fun resolve(path: Path?, code: String, isOrigin: Boolean? = null): IntArray? =
        resolver(path, code, isOrigin)?.invoke()

    /** Lazy wild-encounter rate loader for retail carts and language ports by 4-character DS cart code. */
    fun retailResolverForCode(code: String): (() -> IntArray)? = when (code) {
        "CPUE", "CPUF" -> PLATINUM_WORLD::wildRates
        "IPKE", "IPKD", "IPKF" -> HEARTGOLD_WORLD::wildRates
        "IPGE", "IPGD", "IPGF" -> SOULSILVER_WORLD::wildRates
        "IRBO", "IRBF" -> ({ BLACK_WORLD.wildRateWords() })
        "IRAO", "IRAF" -> ({ WHITE_WORLD.wildRateWords() })
        "IREO" -> ({ BLACK2_WORLD.wildRateWords() })
        "IRDO" -> ({ WHITE2_WORLD.wildRateWords() })
        else -> when (DsPorts.byCode(code)?.kind) {
            GameKind.PLATINUM -> PLATINUM_WORLD::wildRates
            GameKind.HEARTGOLD -> HEARTGOLD_WORLD::wildRates
            GameKind.SOULSILVER -> SOULSILVER_WORLD::wildRates
            GameKind.BLACK -> ({ BLACK_WORLD.wildRateWords() })
            GameKind.WHITE -> ({ WHITE_WORLD.wildRateWords() })
            GameKind.BLACK2 -> ({ BLACK2_WORLD.wildRateWords() })
            GameKind.WHITE2 -> ({ WHITE2_WORLD.wildRateWords() })
            else -> null
        }
    }

    /** Retail and language-port wild encounter rate tables by 4-character DS cart code. */
    fun retailRatesForCode(code: String): IntArray? = retailResolverForCode(code)?.invoke()
}
