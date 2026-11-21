package com.pokedaisy.app.cloud

import java.io.File
import java.io.OutputStream

/**
 * An in-memory cloud with the server's rules (firestore.rules / storage.rules / the functions): a head moves only from
 * the rev it replaces, versions past the account's count are pruned (not pinned ones, not conflicts), five ROM slots,
 * revoked devices refused. The sync tests run several "devices" against one, and ui-preview draws the cloud screens
 * over one ([preview]); never touches the network.
 */
class FakeCloud(var now: Long = 1_800_000_000_000L) {
    class Game(var head: CloudHead?, val versions: MutableList<CloudVersion> = mutableListOf(), val blobs: MutableMap<String, ByteArray> = mutableMapOf())

    val games = linkedMapOf<String, Game>()
    val leases = mutableMapOf<String, CloudLease>()
    val devices = linkedMapOf<String, CloudDevice>()
    val roms = sortedMapOf<Int, CloudRom>()
    val romBlobs = mutableMapOf<String, ByteArray>()
    /** Sprite sheets the account may read (by SHA-256) and each game's sheet. */
    val art = mutableMapOf<String, ByteArray>()
    val gameArt = mutableMapOf<String, GameArt>()
    var artUploads = 0
    var keep = CloudLimits.KEEP_DEFAULT
    /** The account's limits (the admin's override in tests); usedBytes is worked out from what's stored. */
    var limits = CloudAccount()
    var enabled = true
    var invited = true
    private var ids = 0

    /** Bytes stored: every save version and ROM (as the server counts them). */
    fun usedBytes(): Long = games.values.sumOf { g -> g.blobs.values.sumOf { it.size.toLong() } } + romBlobs.values.sumOf { it.size.toLong() }

    /** A device of this account; [online] false = every call fails as if there were no connection. */
    fun device(name: String, did: String = "did-${devices.size + 1}"): Device {
        devices[did] = CloudDevice(did, name, "Model", "android", "1.6.1", now, false)
        return Device(did, name)
    }

    inner class Device(override val deviceId: String, override val deviceName: String) : CloudApi {
        var online = true

        private fun gate() {
            if (!online) throw CloudException(CloudException.Reason.OFFLINE)
            if (!invited) throw CloudException(CloudException.Reason.NOT_INVITED)
            if (!enabled) throw CloudException(CloudException.Reason.PAUSED)
            if (devices[deviceId]?.revoked != false) throw CloudException(CloudException.Reason.REVOKED)
        }

        override fun serverNow(): Long { gate(); return now }

        override fun heads(): List<CloudHead> { gate(); return games.values.mapNotNull { it.head } }

        override fun head(gameKey: String): CloudHead? { gate(); return games[gameKey]?.head }

        override fun push(gameKey: String, upload: SaveUpload, expected: CloudHead?): CloudHead {
            gate()
            if (upload.bytes.isEmpty() || upload.bytes.size > CloudLimits.maxSave(upload.platform)) throw CloudException(CloudException.Reason.LIMIT)
            if (usedBytes() + upload.bytes.size > limits.maxBytes) throw CloudException(CloudException.Reason.FULL, "space")
            // The rules: a new game only while the account has room for one more save.
            if (games[gameKey]?.head == null && games.values.count { it.head != null } >= limits.maxSaves) throw CloudException(CloudException.Reason.FULL, "saves")
            val g = games.getOrPut(gameKey) { Game(null) }
            if (g.head?.rev != expected?.rev) throw CloudConflict(g.head)
            now += 1000
            val vid = "v${++ids}".padEnd(8, 'x')
            val rev = (expected?.rev ?: 0) + 1
            g.blobs[vid] = upload.bytes.copyOf()
            g.versions += CloudVersion(vid, upload.kind, rev, null, upload.sha1, upload.bytes.size, upload.platform, deviceId, deviceName, now, false, null, upload.summary)
            val h = CloudHead(gameKey, rev, vid, upload.kind, upload.sha1, upload.bytes.size, upload.platform, upload.title,
                deviceId, deviceName, now, "t$now", upload.summary)
            g.head = h
            prune(g)
            return h
        }

        override fun keepConflict(gameKey: String, upload: SaveUpload, baseRev: Int): CloudVersion {
            gate()
            val g = games.getOrPut(gameKey) { Game(null) }
            now += 1000
            val vid = "v${++ids}".padEnd(8, 'x')
            g.blobs[vid] = upload.bytes.copyOf()
            val v = CloudVersion(vid, VersionKind.CONFLICT, null, baseRev, upload.sha1, upload.bytes.size, upload.platform,
                deviceId, deviceName, now, false, now + CloudLimits.CONFLICT_DAYS * 86_400_000L, upload.summary)
            g.versions += v
            return v
        }

        override fun download(gameKey: String, versionId: String): ByteArray {
            gate()
            return games[gameKey]?.blobs?.get(versionId)?.copyOf() ?: throw CloudException(CloudException.Reason.REFUSED, "404")
        }

        override fun versions(gameKey: String): List<CloudVersion> { gate(); return games[gameKey]?.versions.orEmpty().sortedByDescending { it.createdAt } }

        override fun setPinned(gameKey: String, version: CloudVersion, pinned: Boolean) {
            gate()
            val list = games[gameKey]?.versions ?: return
            val i = list.indexOfFirst { it.id == version.id }.takeIf { it >= 0 } ?: return
            list[i] = list[i].copy(pinned = pinned, expireAt = if (pinned) null else list[i].expireAt ?: if (list[i].kind == VersionKind.CONFLICT) now + CloudLimits.CONFLICT_DAYS * 86_400_000L else null)
        }

        override fun lease(gameKey: String): CloudLease? { gate(); return leases[gameKey] }
        override fun holdLease(gameKey: String) { gate(); leases[gameKey] = CloudLease(deviceId, deviceName, now) }
        override fun dropLease(gameKey: String) { gate(); if (leases[gameKey]?.deviceId == deviceId) leases.remove(gameKey) }

        override fun devices(): List<CloudDevice> { gate(); return devices.values.toList() }
        override fun revoke(did: String) { gate(); devices[did]?.let { devices[did] = it.copy(revoked = true) } }
        override fun renameDevice(name: String, appVersion: String) {
            gate(); devices[deviceId]?.let { devices[deviceId] = it.copy(name = name, appVersion = appVersion, lastSeen = now) }
        }

        override fun keepVersions(): Int { gate(); return keep }
        override fun setKeepVersions(n: Int) { gate(); require(n in 1..CloudLimits.MAX_KEEP); keep = n }
        override fun account(): CloudAccount {
            gate()
            return limits.copy(usedBytes = usedBytes(), saveCount = games.values.sumOf { it.versions.size }, gameCount = games.values.count { it.head != null })
        }

        override fun hasArt(sha256: String): Boolean { gate(); return sha256 in art }
        override fun uploadArt(sha256: String, png: ByteArray) {
            gate()
            artUploads++
            // The server's check (functions/art.js): the name must be the file's SHA-256.
            if (SpriteSheet.sha256(png) == sha256 && png.size <= CloudLimits.MAX_ART) art[sha256] = png
        }
        override fun setGameArt(gameKey: String, art: GameArt) { gate(); gameArt[gameKey] = art }

        override fun roms(): List<CloudRom> { gate(); return roms.values.toList() }
        override fun putRom(slot: Int, rom: CloudRom, gz: File, progress: (Long) -> Unit) {
            gate()
            require(slot in 0 until limits.maxRoms)
            if (!limits.copy(usedBytes = usedBytes()).hasRoom(gz.length())) throw CloudException(CloudException.Reason.FULL, "space")
            val old = roms[slot]
            roms[slot] = rom.copy(slot = slot, gzSize = gz.length(), deviceName = deviceName, updatedAt = now)
            romBlobs[rom.sha1] = gz.readBytes()
            progress(gz.length())
            if (old != null && old.sha1 != rom.sha1 && roms.values.none { it.sha1 == old.sha1 }) romBlobs.remove(old.sha1)
        }
        override fun removeRom(slot: Int) {
            gate()
            val old = roms.remove(slot) ?: return
            if (roms.values.none { it.sha1 == old.sha1 }) romBlobs.remove(old.sha1)
        }
        override fun downloadRom(sha1: String, out: OutputStream, progress: (Long) -> Unit) {
            gate()
            val b = romBlobs[sha1] ?: throw CloudException(CloudException.Reason.REFUSED, "404")
            out.write(b)
            progress(b.size.toLong())
        }
    }

    /** The functions' pruning: the game's newest [keep], then the account's maxSaves (the oldest older versions go). */
    private fun prune(g: Game) {
        val heads = g.versions.filter { it.kind != VersionKind.CONFLICT }.sortedByDescending { it.createdAt }
        val gone = heads.drop(keep).filter { !it.pinned && it.id != g.head?.versionId }.map { it.id }.toSet()
        g.versions.removeAll { it.id in gone }
        gone.forEach { g.blobs.remove(it) }
        val all = games.values.flatMap { game -> game.versions.map { game to it } }
        val over = all.size - limits.maxSaves
        if (over > 0) {
            all.filter { (game, v) -> !v.pinned && v.id != game.head?.versionId }
                .sortedWith(compareBy({ it.second.kind == VersionKind.CONFLICT }, { it.second.createdAt }))
                .take(over)
                .forEach { (game, v) -> game.versions.remove(v); game.blobs.remove(v.id) }
        }
    }

    companion object {
        /** The cloud ui-preview's shots draw: two devices, a few games, one in conflict, two ROMs. */
        fun preview(): FakeCloud = FakeCloud().apply {
            val thor = device("AYN Thor", "thor")
            val phone = device("Pixel 8", "phone")
            fun save(d: Device, key: String, title: String, mins: Int, badges: Int, b: Byte) =
                d.push(key, SaveUpload(ByteArray(131072) { b }, key.take(39) + b, "gba", title,
                    SaveSummary("RED", 12345, mins, badges, 120, 88, mins.toLong())), d.head(key))
            save(thor, "1".repeat(40), "FireRed", 1260, 5, 1)
            save(phone, "1".repeat(40), "FireRed", 1335, 6, 2)
            save(thor, "2".repeat(40), "Emerald", 600, 3, 3)
            save(thor, "3".repeat(40), "Crystal", 210, 2, 4)
            roms[0] = CloudRom(0, "4".repeat(40), 16_777_216, 9_100_000, "gba", "FireRed", "AYN Thor", now)
            roms[1] = CloudRom(1, "5".repeat(40), 2_097_152, 1_200_000, "gbc", "Crystal", "Pixel 8", now)
            leases["2".repeat(40)] = CloudLease("phone", "Pixel 8", now)
        }
    }
}
