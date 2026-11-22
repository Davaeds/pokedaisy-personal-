package com.pokedaisy.app.cloud

import java.io.File
import java.io.OutputStream

/**
 * What a save says about the game, for the conflict window and the website: who's playing, how far. Every field may be
 * missing (a game whose save the app can't read). Read by [SaveFacts] from the save itself.
 */
data class SaveSummary(
    val trainer: String? = null,
    val trainerId: Long? = null,
    val playMinutes: Int? = null,
    val badges: Int? = null,
    val dexSeen: Int? = null,
    val dexCaught: Int? = null,
    /** Gen 3's save counter: each in-game save adds one, so a lower one for the same trainer is an older save. */
    val saveCounter: Long? = null,
) {
    fun toMap(): Map<String, Any?> = buildMap {
        trainer?.let { put("trainer", it.take(16)) }
        trainerId?.let { put("trainerId", it) }
        playMinutes?.let { put("playMinutes", it) }
        badges?.let { put("badges", it) }
        dexSeen?.let { put("dexSeen", it) }
        dexCaught?.let { put("dexCaught", it) }
        saveCounter?.let { put("saveCounter", it) }
    }

    val empty get() = toMap().isEmpty()

    companion object {
        fun of(m: Map<String, Any?>?): SaveSummary? = m?.let {
            SaveSummary(
                trainer = it["trainer"] as? String,
                trainerId = (it["trainerId"] as? Number)?.toLong(),
                playMinutes = (it["playMinutes"] as? Number)?.toInt(),
                badges = (it["badges"] as? Number)?.toInt(),
                dexSeen = (it["dexSeen"] as? Number)?.toInt(),
                dexCaught = (it["dexCaught"] as? Number)?.toInt(),
                saveCounter = (it["saveCounter"] as? Number)?.toLong(),
            )
        }
    }
}

/**
 * How a version came to be: a device's own save, a RESTORE of an older one, a file uploaded on the website, a save edited
 * in the website's editor (written the game's way: the next save of the one it was made from), a lost conflict.
 */
enum class VersionKind(val id: String) {
    SAVE("save"), RESTORED("restored"), UPLOADED("uploaded"), EDITED("edited"), CONFLICT("conflict");

    companion object {
        fun of(id: String?) = entries.firstOrNull { it.id == id } ?: SAVE
    }
}

/** A game's newest save in the cloud. [updateTime] is the document's, the precondition for the next upload over it. */
data class CloudHead(
    val gameKey: String,
    val rev: Int,
    val versionId: String,
    val kind: VersionKind,
    val sha1: String,
    val size: Int,
    val platform: String,
    val title: String,
    val deviceId: String,
    val deviceName: String,
    /** Server time, ms. */
    val updatedAt: Long,
    val updateTime: String?,
    val summary: SaveSummary?,
)

data class CloudVersion(
    val id: String,
    val kind: VersionKind,
    val rev: Int?,
    val baseRev: Int?,
    val sha1: String,
    val size: Int,
    val platform: String,
    val deviceId: String,
    val deviceName: String,
    val createdAt: Long,
    val pinned: Boolean,
    /** A conflict's deletion date (none once pinned). */
    val expireAt: Long?,
    val summary: SaveSummary?,
)

/** "This game is open on <device>". */
data class CloudLease(val deviceId: String, val deviceName: String, val heartbeat: Long)

data class CloudDevice(
    val did: String,
    val name: String,
    val model: String,
    val platform: String,
    val appVersion: String,
    val lastSeen: Long?,
    val revoked: Boolean,
)

data class CloudRom(
    val slot: Int,
    val sha1: String,
    val size: Long,
    val gzSize: Long,
    val platform: String,
    val title: String,
    val deviceName: String,
    val updatedAt: Long,
)

/** A save going up: its bytes and what the server records with them. */
class SaveUpload(
    val bytes: ByteArray,
    val sha1: String,
    val platform: String,
    val title: String,
    val summary: SaveSummary?,
    val kind: VersionKind = VersionKind.SAVE,
)

/**
 * The head moved since the device last saw it (another device uploaded first, maybe while this one was offline): the
 * upload didn't land. [head] is the cloud's newest now.
 */
class CloudConflict(val head: CloudHead?) : Exception("the cloud save moved")

/**
 * Everything CLOUD SYNC asks of the server, for one signed-in device. [FirebaseCloudApi] is the real one; [FakeCloud]
 * gives in-memory ones with the same rules (the tests, ui-preview). Blocking; never on the UI or emulator thread. Throws
 * [CloudException] (offline, refused...) and, from [push], [CloudConflict].
 */
interface CloudApi {
    val deviceId: String
    val deviceName: String

    /** The cloud's time now, by its clock (a device's own may be wrong). */
    fun serverNow(): Long

    fun heads(): List<CloudHead>
    fun head(gameKey: String): CloudHead?

    /**
     * [upload] as the game's new head, over [expected] (null: the game has none yet). Lands only if the head is still
     * [expected]; else [CloudConflict]. Never overwrites: the bytes go to a new version first.
     */
    fun push(gameKey: String, upload: SaveUpload, expected: CloudHead?): CloudHead

    /** Keeps a side that lost a conflict as a version (deleted after [CloudLimits.CONFLICT_DAYS]), the head untouched. */
    fun keepConflict(gameKey: String, upload: SaveUpload, baseRev: Int): CloudVersion

    fun download(gameKey: String, versionId: String): ByteArray

    /** Newest first. */
    fun versions(gameKey: String): List<CloudVersion>
    fun setPinned(gameKey: String, version: CloudVersion, pinned: Boolean)

    fun lease(gameKey: String): CloudLease?
    fun holdLease(gameKey: String)
    fun dropLease(gameKey: String)

    fun devices(): List<CloudDevice>
    fun revoke(did: String)
    fun renameDevice(name: String, appVersion: String)

    fun keepVersions(): Int
    fun setKeepVersions(n: Int)
    /** This account's limits and the space it uses (the defaults, or the admin's override for it). */
    fun account(): CloudAccount

    /** The account may read sprite sheet [sha256] (it sent it, from this device or another: users/{uid}/art/{sha256}). */
    fun hasArt(sha256: String): Boolean
    /** Sends a sprite sheet for the server to check and keep ([CloudArt]); the account can read it once that's done. */
    fun uploadArt(sha256: String, png: ByteArray)
    /** Names the sheet [gameKey]'s sprites are in. */
    fun setGameArt(gameKey: String, art: GameArt)

    fun roms(): List<CloudRom>
    /** [gz]: the ROM gzipped; the slot is written first (the storage rules want it to name the file). */
    fun putRom(slot: Int, rom: CloudRom, gz: File, progress: (Long) -> Unit = {})
    fun removeRom(slot: Int)
    fun downloadRom(sha1: String, out: OutputStream, progress: (Long) -> Unit = {})
}

/**
 * An account's plan and limits ([CloudLimits]' defaults until the server answers) and what it uses: cloud space, saves
 * stored (every game's current save and older ones: a new game needs room for one more), its games.
 */
data class CloudAccount(
    val plan: String = "basic",
    val maxBytes: Long = CloudLimits.DEFAULT_MAX_BYTES,
    val maxSaves: Int = CloudLimits.DEFAULT_MAX_SAVES,
    val maxRoms: Int = CloudLimits.DEFAULT_MAX_ROMS,
    val maxDevices: Int = CloudLimits.DEFAULT_MAX_DEVICES,
    val usedBytes: Long = 0,
    val saveCount: Int = 0,
    val gameCount: Int = 0,
    /** When a plan with an end (the Free tier) runs out, in millis, or null; [expired]: it has, so nothing new goes up. */
    val until: Long? = null,
    val expired: Boolean = false,
) {
    fun hasRoom(bytes: Long) = usedBytes + bytes <= maxBytes
    /** Room for another game (its first save). Older saves make room by themselves: the oldest go past [maxSaves]. */
    val roomForAGame get() = gameCount < maxSaves
}
