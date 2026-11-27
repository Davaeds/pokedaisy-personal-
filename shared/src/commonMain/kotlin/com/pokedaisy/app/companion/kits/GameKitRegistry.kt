package com.pokedaisy.app.companion.kits

import kotlin.concurrent.Volatile

/**
 * The game kits the player has turned on (docs/plans/game-kits.md), as the Poller and the library look them up. The
 * app fills it (`GameKitFiles` on Android) while [enabled] (FeatureFlags.gameKits); empty and off, nothing changes. A
 * kit is tried only for a game the app's own support doesn't cover, or a blocked one (Poller): a built-in config
 * always wins. For one game an official kit comes first, then the newest.
 */
object GameKitRegistry {
    @Volatile var enabled: Boolean = false
    @Volatile var kits: List<GameKit> = emptyList()

    /** The running ROM file's CRC32 (8 hex digits), set before a game starts: kits may name a game by it. */
    @Volatile var romCrc: String? = null

    /** The kit the running game is read with, once the Poller has taken it. */
    @Volatile var active: GameKit? = null

    /** Whether any kit could be [size] / [code]'s: a cheap look before the ROM is hashed. */
    fun mayMatch(size: Long, code: String?): Boolean =
        enabled && kits.any { k -> (k.game.sizes.isEmpty() || size in k.game.sizes) && (k.game.code == null || k.game.code == code) }

    fun forRom(sha1: String?, crc32: String?, size: Long, code: String?): GameKit? =
        if (!enabled) null else kits.filter { it.game.matches(sha1, crc32, size, code) }
            .sortedWith(compareByDescending<GameKit> { it.official }.thenByDescending { it.info.version }).firstOrNull()

    /** A kit for a ROM file the library knows only by its CRC32 and SHA-1 (no code to compare). */
    fun forFile(sha1: String?, crc32: String?, size: Long): GameKit? =
        if (!enabled) null else kits.filter { k ->
            (k.game.sizes.isEmpty() || size in k.game.sizes) && (sha1?.lowercase() in k.game.sha1s || crc32?.lowercase() in k.game.crc32s)
        }.sortedWith(compareByDescending<GameKit> { it.official }.thenByDescending { it.info.version }).firstOrNull()
}
