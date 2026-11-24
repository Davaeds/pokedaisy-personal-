package com.pokedaisy.app.wii

import android.content.Context
import android.util.Log
import java.io.File
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Where Wii games keep their files (docs/plans/battle-revolution.md):
 *  - [userDir]: Dolphin's user folder, its emulated NAND with every game's save (`Wii/title/00010000/<id>/data/`),
 *    in the app's external files so a player can reach it;
 *  - [sysDir]: Dolphin's Sys data (game settings, shaders), copied out of the APK's `dolphin/Sys` once per app build;
 *  - [backupsDir]: a game's save folder copied before every start ([backupSave]), the newest [KEEP] distinct ones.
 */
object WiiFiles {
    private const val TAG = "pokedaisy/wii"
    private const val SYS_ASSETS = "dolphin/Sys"
    private const val KEEP = 10

    private fun root(context: Context) = File(context.getExternalFilesDir(null) ?: context.filesDir, "wii")

    fun userDir(context: Context) = File(root(context), "user").apply { mkdirs() }

    fun backupsDir(context: Context) = File(root(context), "pokedaisy-backups")

    /** A game's save folder in the NAND: its title id's low half is the game id's first four letters. */
    fun saveDir(context: Context, gameId: String): File {
        val low = gameId.take(4).toByteArray(Charsets.US_ASCII).joinToString("") { "%02x".format(it) }
        return File(userDir(context), "Wii/title/00010000/$low/data")
    }

    /** Dolphin's Sys folder, copied out of the APK when this build hasn't done it yet. Blocking (~13 MB): off the UI thread. */
    fun sysDir(context: Context): File {
        val dir = File(context.filesDir, "wii/Sys")
        val stamp = File(context.filesDir, "wii/Sys.version")
        val version = context.packageManager.getPackageInfo(context.packageName, 0).let {
            "${it.versionName}-${it.lastUpdateTime}"
        }
        if (dir.isDirectory && stamp.isFile && stamp.readText() == version) return dir
        dir.deleteRecursively()
        copyAssets(context, SYS_ASSETS, dir)
        stamp.writeText(version)
        return dir
    }

    private fun copyAssets(context: Context, path: String, to: File) {
        val children = context.assets.list(path).orEmpty()
        if (children.isEmpty()) {
            to.parentFile?.mkdirs()
            context.assets.open(path).use { input -> to.outputStream().use { input.copyTo(it) } }
            return
        }
        to.mkdirs()
        for (child in children) copyAssets(context, "$path/$child", File(to, child))
    }

    /**
     * The game's save folder copied into [backupsDir] before it starts (the rule every save follows: a copy first), unless
     * the newest copy already holds the same files; the oldest copies past [KEEP] go. Nothing to copy before the game's
     * first save.
     */
    fun backupSave(context: Context, gameId: String) {
        val save = saveDir(context, gameId)
        if (!save.isDirectory || save.walkTopDown().none { it.isFile }) return
        val dir = File(backupsDir(context), gameId).apply { mkdirs() }
        val digest = digestOf(save)
        val copies = dir.listFiles().orEmpty().filter { it.isDirectory }.sortedBy { it.name }
        if (copies.lastOrNull()?.let { digestOf(it) } == digest) return
        val stamp = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())
        save.copyRecursively(File(dir, stamp), overwrite = true)
        Log.i(TAG, "save backed up: $gameId/$stamp")
        (copies + File(dir, stamp)).dropLast(KEEP).forEach { it.deleteRecursively() }
    }

    private fun digestOf(dir: File): String {
        val md = MessageDigest.getInstance("SHA-1")
        dir.walkTopDown().filter { it.isFile }.sortedBy { it.relativeTo(dir).path }.forEach { f ->
            md.update(f.relativeTo(dir).path.toByteArray())
            md.update(f.readBytes())
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }
}
