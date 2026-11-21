package com.pokedaisy.app.cloud

import android.content.Context
import com.pokedaisy.app.Prefs
import com.pokedaisy.app.RomArchive
import com.pokedaisy.app.RomIdentity
import com.pokedaisy.app.RomPatcher
import com.pokedaisy.app.RomUris
import com.pokedaisy.app.companion.data.BlockedGames
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream

/**
 * CLOUD ROMS: up to five Game Boy / Game Boy Color / GBA games the player picked, kept in the account (private to it,
 * never shared) so another device can play them. Gzipped on the way up (a GBA ROM's padding shrinks well), checked by
 * SHA-1 on the way down, and put where PATCH A ROM puts its results (a linked folder named for its kind, else `roms/`).
 */
object CloudRoms {
    /** Why a game can't go up. */
    enum class Refusal { NOT_GB_OR_GBA, TOO_BIG, BLOCKED, UNREADABLE }

    /**
     * Null: [rom] may go up. A game on the blocked list (removed at its maker's request) never goes up, whatever the
     * build: [sha1] when known ([CloudKeys]), else only its size and header are checked here and the upload checks again.
     */
    fun refusal(rom: File, sha1: String?): Refusal? {
        val size = runCatching { RomArchive.romSize(rom) }.getOrDefault(-1L)
        if (size <= 0) return Refusal.UNREADABLE
        if (size > CloudLimits.MAX_ROM) return Refusal.TOO_BIG
        if (RomIdentity.isNds(rom)) return Refusal.NOT_GB_OR_GBA
        if (BlockedGames.listedSha1(sha1) != null) return Refusal.BLOCKED
        return null
    }

    fun platformOf(rom: File): String {
        val head = RomArchive.readAt(rom, 0, 0x200) ?: ByteArray(0)
        return when (RomPatcher.platformOf(head)) {
            RomPatcher.Platform.GB -> "gb"
            RomPatcher.Platform.GBC -> "gbc"
            RomPatcher.Platform.NDS -> "nds"
            RomPatcher.Platform.GBA -> "gba"
        }
    }

    /** [rom] up into [slot] (replacing what's there). Blocking; [progress] 0..1. */
    fun upload(context: Context, api: CloudApi, slot: Int, rom: File, title: String, progress: (Float) -> Unit) {
        val sha1 = CloudKeys.of(context, rom) ?: throw CloudException(CloudException.Reason.REFUSED, "unreadable")
        refusal(rom, sha1)?.let { throw CloudException(CloudException.Reason.LIMIT, it.name) }
        val gz = File(context.cacheDir, "cloud-rom-$sha1.gz")
        try {
            var size = 0L
            RomArchive.open(rom).use { input ->
                GZIPOutputStream(FileOutputStream(gz)).use { out ->
                    val buf = ByteArray(1 shl 16)
                    while (true) { val n = input.read(buf); if (n < 0) break; out.write(buf, 0, n); size += n }
                }
            }
            val total = gz.length().coerceAtLeast(1)
            // Room for it in the account's space (a ROM it replaces is only freed after, so it counts as taken).
            if (!api.account().hasRoom(gz.length())) throw CloudException(CloudException.Reason.FULL, "space")
            api.putRom(slot, CloudRom(slot, sha1, size, total, platformOf(rom), title, api.deviceName, 0), gz) { progress(it.toFloat() / total) }
        } finally {
            gz.delete()
        }
    }

    /**
     * [rom] down onto this device: into a linked folder of its kind, else `roms/`, named after its title. Skipped (the
     * file returned) when the library already has a ROM with its SHA-1. Blocking; [progress] 0..1.
     */
    fun download(context: Context, api: CloudApi, rom: CloudRom, library: List<File>, progress: (Float) -> Unit): File {
        library.firstOrNull { CloudKeys.cached(context, it) == rom.sha1 }?.let { return it }
        val prefs = Prefs(context)
        val imported = File(context.getExternalFilesDir(null) ?: context.filesDir, "roms").apply { mkdirs() }
        val platform = when (rom.platform) {
            "gb" -> RomPatcher.Platform.GB
            "gbc" -> RomPatcher.Platform.GBC
            else -> RomPatcher.Platform.GBA
        }
        val dir = RomPatcher.outputDir(platform, imported, prefs.romsFolders, imported)
        var name = RomUris.sanitizeFileName("${rom.title.ifBlank { "Cloud game" }}.${platform.extension}")
        var target = File(dir, name)
        var n = 2
        while (target.exists()) { target = File(dir, "${name.substringBeforeLast('.')} ($n).${platform.extension}"); n++ }
        val gz = File(context.cacheDir, "cloud-rom-${rom.sha1}.gz")
        val tmp = File(dir, "${target.name}.part")
        try {
            FileOutputStream(gz).use { out -> api.downloadRom(rom.sha1, out) { progress(0.9f * it / rom.gzSize.coerceAtLeast(1)) } }
            val md = MessageDigest.getInstance("SHA-1")
            GZIPInputStream(gz.inputStream()).use { input ->
                FileOutputStream(tmp).use { out ->
                    val buf = ByteArray(1 shl 16)
                    var total = 0L
                    while (true) {
                        val k = input.read(buf); if (k < 0) break
                        total += k
                        if (total > CloudLimits.MAX_ROM) throw CloudException(CloudException.Reason.REFUSED, "too big")
                        md.update(buf, 0, k); out.write(buf, 0, k)
                    }
                    out.fd.sync()
                }
            }
            val got = md.digest().joinToString("") { "%02x".format(it) }
            if (got != rom.sha1 || !RomIdentity.looksLikeRom(tmp)) throw CloudException(CloudException.Reason.REFUSED, "not the ROM that went up")
            if (!tmp.renameTo(target)) throw CloudException(CloudException.Reason.REFUSED, "couldn't write")
            progress(1f)
            return target
        } finally {
            gz.delete()
            tmp.delete()
        }
    }
}
