package com.pokedaisy.app.companion.data

import okio.FileSystem
import okio.Path

/**
 * Shared Firestore payload formatting and on-disk queue for BEST EFFORT match sharing.
 * Platforms supply only the HTTP POST transport and background scheduling.
 */
object BestEffortShareQueue {
    private const val PROJECT = "pokedaisy"
    private const val COLLECTION = "bestEffortReports"
    const val ENDPOINT = "https://firestore.googleapis.com/v1/projects/$PROJECT/databases/(default)/documents/$COLLECTION"
    private const val QUEUE_FILE = "best-effort-share-queue.jsonl"

    /** The Firestore document [BestEffortReport.shareFields] become. Every value is checked first (hex, digits, A-Z ids), so nothing else fits in. */
    fun body(r: BestEffortReport, appVersion: String): String? {
        if (!r.sha1.matches(Regex("[0-9a-f]{40}")) || !r.gameCode.matches(Regex("[A-Z0-9]{4}")) ||
            !r.matchedAs.matches(Regex("[A-Z0-9_]{1,40}")) || !appVersion.matches(Regex("[0-9A-Za-z.\\-]{1,20}")) ||
            r.size !in 1..(64L shl 20) || r.revision !in 0..255
        ) return null
        val off = r.off.joinToString(",") { """{"stringValue":"${it.name}"}""" }
        return """{"fields":{""" +
            """"sha1":{"stringValue":"${r.sha1}"},""" +
            """"size":{"integerValue":"${r.size}"},""" +
            """"gameCode":{"stringValue":"${r.gameCode}"},""" +
            """"revision":{"integerValue":"${r.revision}"},""" +
            """"matchedAs":{"stringValue":"${r.matchedAs}"},""" +
            """"full":{"booleanValue":${r.full}},""" +
            """"off":{"arrayValue":{${if (off.isEmpty()) "" else """"values":[$off]"""}}},""" +
            """"appVersion":{"stringValue":"$appVersion"}""" +
            "}}"
    }

    fun queueFile(filesDir: Path): Path = filesDir / QUEUE_FILE

    fun hasQueued(filesDir: Path): Boolean = queueFile(filesDir).isFile

    /** Appends [r]'s serialized Firestore document to the queue file. Returns false if [r] fails validation. */
    fun enqueue(filesDir: Path, r: BestEffortReport, appVersion: String): Boolean {
        val json = body(r, appVersion) ?: return false
        val f = queueFile(filesDir)
        val existing = if (f.isFile) runCatching { f.readText() }.getOrNull().orEmpty() else ""
        val next = if (existing.isEmpty() || existing.endsWith('\n')) "$existing$json\n" else "$existing\n$json\n"
        f.writeTextAtomically(next)
        return true
    }

    /**
     * Drains queued records through [post], which returns null when done (2xx or permanent 4xx) or an error message
     * to keep the record queued. Call off the UI thread with host-side synchronization.
     */
    fun flush(filesDir: Path, post: (String) -> String?) {
        val f = queueFile(filesDir)
        if (!f.isFile) return
        val lines = runCatching { f.readText() }.getOrNull().orEmpty().lineSequence().filter { it.isNotBlank() }.toList()
        if (lines.isEmpty()) {
            f.delete()
            return
        }
        val left = lines.filter { json -> post(json) != null }
        if (left.isEmpty()) f.delete() else f.writeTextAtomically(left.joinToString("") { "$it\n" })
    }
}
