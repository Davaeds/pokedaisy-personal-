package com.pokedaisy.app.cloud

/**
 * CLOUD SYNC's numbers, the same as the server's (website/functions/cloud-limits.js, firestore.rules, storage.rules:
 * website/test/cloud.test.js checks they agree).
 */
object CloudLimits {
    /** The most a save may weigh: a DS one, then any other (128 KB flash + RetroArch's 16-byte RTC footer, rounded up). */
    const val MAX_SAVE_NDS = 2_097_152
    const val MAX_SAVE_OTHER = 262_144
    /** A cloud ROM: Game Boy, Game Boy Color or GBA only, at most 32 MB. */
    const val MAX_ROM = 33_554_432
    /** A sprite sheet's PNG at most (functions/art.js' ART_MAX_BYTES, storage.rules). */
    const val MAX_ART = 1_048_576
    /** BACKUPS PER GAME: the choices and the default (versions kept per game in the cloud). */
    val KEEP_CHOICES = listOf(3, 5, 10, 20)
    const val KEEP_DEFAULT = 10
    /** The most BACKUPS PER GAME the server takes, and the most ROM slots any plan has. */
    const val MAX_KEEP = 50
    const val MAX_ROM_SLOTS = 20
    /**
     * The default plan's limits (website/functions/cloud-limits.js' PLANS), until the server says the account's own
     * ([CloudAccount]): cloud space, saves stored in all (every game's current save and older ones), ROM slots, devices.
     */
    const val DEFAULT_MAX_BYTES = 1_073_741_824L
    const val DEFAULT_MAX_SAVES = 300
    const val DEFAULT_MAX_ROMS = 5
    const val DEFAULT_MAX_DEVICES = 5
    /** A side that lost a conflict is kept this long. */
    const val CONFLICT_DAYS = 30
    /** How long the check before a game starts may hold it up, at most. */
    const val LAUNCH_CHECK_MS = 4_000L
    /** "Open on <device>": a heartbeat this often while a game is up, stale after [LEASE_STALE_MS]. */
    const val LEASE_BEAT_MS = 120_000L
    const val LEASE_STALE_MS = 360_000L
    /** A copy of a game's save is sent this often while it's played (when it changed and isn't being written). */
    const val PLAYING_UPLOAD_MS = 600_000L

    fun maxSave(platform: String) = if (platform == "nds") MAX_SAVE_NDS else MAX_SAVE_OTHER
}
