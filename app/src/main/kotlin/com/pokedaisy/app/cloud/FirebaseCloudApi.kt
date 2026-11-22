package com.pokedaisy.app.cloud

import com.pokedaisy.app.cloud.FirestoreJson.Ts
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.security.SecureRandom
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter

/**
 * [CloudApi] over Firebase's REST APIs: Firestore for the heads, versions, leases, devices and ROM slots, Cloud Storage
 * for the bytes. Every request carries this device's ID token (its `did` claim is what the rules check). A refusal is
 * explained by asking `cloudStatus` (removed from the list, paused, this device revoked) so the screens can say why.
 */
class FirebaseCloudApi(
    private val auth: CloudAuth,
    private val transport: HttpTransport,
    override val deviceName: String,
    private val clock: () -> Long = System::currentTimeMillis,
) : CloudApi {
    private val e get() = auth.endpoints
    private val session get() = auth.session ?: throw CloudException(CloudException.Reason.SIGNED_OUT)
    private val uid get() = session.uid
    override val deviceId get() = session.did
    private val userDoc get() = "projects/${e.project}/databases/(default)/documents/users/$uid"
    private val userUrl get() = "${e.documents}/users/$uid"

    /** Server time minus ours, from the last answer's Date header. */
    @Volatile private var skew = 0L

    override fun serverNow() = clock() + skew

    // ---- saves ----

    override fun heads(): List<CloudHead> = list("$userUrl/games").map(::head)

    override fun head(gameKey: String): CloudHead? = get("$userUrl/games/$gameKey")?.let(::head)

    override fun push(gameKey: String, upload: SaveUpload, expected: CloudHead?): CloudHead {
        checkSize(upload)
        val vid = newId()
        putBlob("users/$uid/saves/$gameKey/$vid", upload.bytes, "application/octet-stream", null)
        val rev = (expected?.rev ?: 0) + 1
        val version = mapOf(
            "kind" to upload.kind.id, "rev" to rev, "sha1" to upload.sha1, "size" to upload.bytes.size,
            "platform" to upload.platform, "deviceId" to deviceId, "deviceName" to deviceName.take(40), "pinned" to false,
        ) + (upload.summary?.takeIf { !it.empty }?.let { mapOf("summary" to it.toMap()) } ?: emptyMap())
        val head = mapOf(
            "rev" to rev, "parentRev" to (expected?.rev ?: 0), "versionId" to vid, "kind" to upload.kind.id,
            "sha1" to upload.sha1, "size" to upload.bytes.size, "platform" to upload.platform, "title" to upload.title.take(80),
            "deviceId" to deviceId, "deviceName" to deviceName.take(40),
        ) + (upload.summary?.takeIf { !it.empty }?.let { mapOf("summary" to it.toMap()) } ?: emptyMap())
        val writes = JSONArray()
            .put(FirestoreJson.write("$userDoc/games/$gameKey/versions/$vid", version, mask = false, serverTime = listOf("createdAt"), exists = false))
            .put(FirestoreJson.write(
                "$userDoc/games/$gameKey", head, mask = false, serverTime = listOf("updatedAt"),
                exists = if (expected == null) false else null, updateTime = expected?.updateTime,
            ))
        val r = commit(writes)
        if (!r.ok) {
            // Lost the race, or a stale device: the head isn't [expected] any more. A head that's still it means a
            // refusal of another kind (writing too often, removed, paused).
            val now = head(gameKey)
            if (now?.rev != expected?.rev) throw CloudConflict(now)
            throw refusal(r)
        }
        return head(gameKey) ?: throw CloudException(CloudException.Reason.OFFLINE, "head gone")
    }

    override fun keepConflict(gameKey: String, upload: SaveUpload, baseRev: Int): CloudVersion {
        checkSize(upload)
        val vid = newId()
        putBlob("users/$uid/saves/$gameKey/$vid", upload.bytes, "application/octet-stream", null)
        val expire = serverNow() + CloudLimits.CONFLICT_DAYS * 86_400_000L
        val fields = mapOf(
            "kind" to VersionKind.CONFLICT.id, "baseRev" to baseRev, "sha1" to upload.sha1, "size" to upload.bytes.size,
            "platform" to upload.platform, "deviceId" to deviceId, "deviceName" to deviceName.take(40), "pinned" to false,
            "expireAt" to Ts(expire),
        ) + (upload.summary?.takeIf { !it.empty }?.let { mapOf("summary" to it.toMap()) } ?: emptyMap())
        val r = commit(JSONArray().put(FirestoreJson.write(
            "$userDoc/games/$gameKey/versions/$vid", fields, mask = false, serverTime = listOf("createdAt"), exists = false,
        )))
        if (!r.ok) throw refusal(r)
        return CloudVersion(vid, VersionKind.CONFLICT, null, baseRev, upload.sha1, upload.bytes.size, upload.platform,
            deviceId, deviceName, serverNow(), false, expire, upload.summary)
    }

    override fun download(gameKey: String, versionId: String): ByteArray {
        val r = send(HttpRequest("GET", blobUrl("users/$uid/saves/$gameKey/$versionId") + "?alt=media", storageAuth()))
        if (!r.ok) throw refusal(r)
        return r.body
    }

    override fun versions(gameKey: String): List<CloudVersion> =
        list("$userUrl/games/$gameKey/versions").map { d ->
            CloudVersion(
                id = d.id, kind = VersionKind.of(d.str("kind")), rev = d.int("rev"), baseRev = d.int("baseRev"),
                sha1 = d.str("sha1").orEmpty(), size = d.int("size") ?: 0, platform = d.str("platform").orEmpty(),
                deviceId = d.str("deviceId").orEmpty(), deviceName = d.str("deviceName").orEmpty(),
                createdAt = d.time("createdAt") ?: 0, pinned = d.bool("pinned") == true, expireAt = d.time("expireAt"),
                summary = SaveSummary.of(d.map("summary")),
            )
        }.sortedByDescending { it.createdAt }

    override fun setPinned(gameKey: String, version: CloudVersion, pinned: Boolean) {
        val fields = buildMap<String, Any?> {
            put("pinned", pinned)
            if (!pinned && version.kind == VersionKind.CONFLICT) put("expireAt", Ts(serverNow() + CloudLimits.CONFLICT_DAYS * 86_400_000L))
        }
        // Pinning drops a conflict's expiry: a field named in the mask but not sent is deleted.
        val delete = if (pinned) listOf("expireAt") else emptyList()
        val r = commit(JSONArray().put(FirestoreJson.write("$userDoc/games/$gameKey/versions/${version.id}", fields, delete = delete)))
        if (!r.ok) throw refusal(r)
    }

    // ---- "open on <device>" ----

    override fun lease(gameKey: String): CloudLease? = get("$userUrl/leases/$gameKey")?.let {
        CloudLease(it.str("deviceId").orEmpty(), it.str("deviceName").orEmpty(), it.time("heartbeat") ?: 0)
    }

    override fun holdLease(gameKey: String) {
        val r = commit(JSONArray().put(FirestoreJson.write(
            "$userDoc/leases/$gameKey", mapOf("deviceId" to deviceId, "deviceName" to deviceName.take(40)),
            mask = false, serverTime = listOf("heartbeat"),
        )))
        if (!r.ok && r.code != 403) throw refusal(r)   // 403: a heartbeat under 20 s after the last; harmless
    }

    override fun dropLease(gameKey: String) {
        val l = lease(gameKey) ?: return
        if (l.deviceId != deviceId) return
        send(HttpRequest("DELETE", "$userUrl/leases/$gameKey", bearer()))
    }

    // ---- devices and settings ----

    override fun devices(): List<CloudDevice> = list("$userUrl/devices").map {
        CloudDevice(it.id, it.str("name").orEmpty(), it.str("model").orEmpty(), it.str("platform").orEmpty(),
            it.str("appVersion").orEmpty(), it.time("lastSeen"), it.bool("revoked") == true)
    }

    override fun revoke(did: String) {
        val r = commit(JSONArray().put(FirestoreJson.write("$userDoc/devices/$did", mapOf("revoked" to true))))
        if (!r.ok) throw refusal(r)
    }

    override fun renameDevice(name: String, appVersion: String) {
        val w = FirestoreJson.write("$userDoc/devices/$deviceId", mapOf("name" to name.take(40), "appVersion" to appVersion.take(20)))
        w.put("updateTransforms", JSONArray().put(JSONObject().put("fieldPath", "lastSeen").put("setToServerValue", "REQUEST_TIME")))
        val r = commit(JSONArray().put(w))
        if (!r.ok) throw refusal(r)
    }

    override fun keepVersions(): Int = get(userUrl)?.int("keepVersions")?.takeIf { it in 1..CloudLimits.MAX_KEEP } ?: CloudLimits.KEEP_DEFAULT

    override fun setKeepVersions(n: Int) {
        require(n in 1..CloudLimits.MAX_KEEP)
        val r = commit(JSONArray().put(FirestoreJson.write(userDoc, mapOf("keepVersions" to n), mask = false, serverTime = listOf("updatedAt"))))
        if (!r.ok) throw refusal(r)
    }

    /** The account's limits and space, from the cloudStatus call (the app can't read its gate document itself). */
    override fun account(): CloudAccount {
        val s = auth.status()
        val l = s.optJSONObject("limits") ?: JSONObject()
        val d = CloudAccount()
        return CloudAccount(
            plan = s.optString("plan", d.plan),
            maxBytes = l.optLong("maxBytes", d.maxBytes),
            maxSaves = l.optInt("maxSaves", d.maxSaves),
            maxRoms = l.optInt("maxRoms", d.maxRoms).coerceIn(0, CloudLimits.MAX_ROM_SLOTS),
            maxDevices = l.optInt("maxDevices", d.maxDevices),
            usedBytes = s.optLong("usedBytes", 0),
            saveCount = s.optInt("saveCount", 0),
            gameCount = s.optInt("gameCount", 0),
            until = if (s.isNull("until")) null else s.optLong("until").takeIf { it > 0 },
            expired = s.optBoolean("expired", false),
        )
    }

    // ---- sprites ----

    override fun hasArt(sha256: String): Boolean = get("$userUrl/art/$sha256") != null

    override fun uploadArt(sha256: String, png: ByteArray) {
        require(sha256.matches(Regex("[0-9a-f]{64}")) && png.size <= CloudLimits.MAX_ART)
        putBlob("users/$uid/art-incoming/$sha256", png, "image/png", null)
    }

    override fun setGameArt(gameKey: String, art: GameArt) {
        val fields = mapOf("sheet" to art.sheet, "cols" to art.cols, "cell" to art.cell, "count" to art.count, "egg" to art.egg)
        val r = commit(JSONArray().put(FirestoreJson.write("$userDoc/gameArt/$gameKey", fields, mask = false, serverTime = listOf("updatedAt"))))
        if (!r.ok) throw refusal(r)
    }

    // ---- ROMs ----

    override fun roms(): List<CloudRom> = list("$userUrl/roms").mapNotNull { d ->
        val slot = d.id.toIntOrNull()?.takeIf { it in 0 until CloudLimits.MAX_ROM_SLOTS } ?: return@mapNotNull null
        CloudRom(slot, d.str("sha1").orEmpty(), d.long("size") ?: 0, d.long("gzSize") ?: 0, d.str("platform").orEmpty(),
            d.str("title").orEmpty(), d.str("deviceName").orEmpty(), d.time("updatedAt") ?: 0)
    }.sortedBy { it.slot }

    override fun putRom(slot: Int, rom: CloudRom, gz: File, progress: (Long) -> Unit) {
        require(slot in 0 until CloudLimits.MAX_ROM_SLOTS && rom.platform in listOf("gb", "gbc", "gba") && rom.size <= CloudLimits.MAX_ROM)
        val fields = mapOf(
            "sha1" to rom.sha1, "size" to rom.size, "gzSize" to gz.length(), "platform" to rom.platform, "title" to rom.title.take(80),
            "deviceId" to deviceId, "deviceName" to deviceName.take(40),
        )
        val r = commit(JSONArray().put(FirestoreJson.write("$userDoc/roms/$slot", fields, mask = false, serverTime = listOf("updatedAt"))))
        if (!r.ok) throw refusal(r)
        uploadResumable("users/$uid/roms/${rom.sha1}.gz", gz, "application/gzip", mapOf("slot" to slot.toString()), progress)
    }

    override fun removeRom(slot: Int) {
        val r = send(HttpRequest("DELETE", "$userUrl/roms/$slot", bearer()))
        if (!r.ok && r.code != 404) throw refusal(r)
    }

    override fun downloadRom(sha1: String, out: OutputStream, progress: (Long) -> Unit) {
        val counting = object : OutputStream() {
            var n = 0L
            override fun write(b: Int) { out.write(b); n++; if (n % 262_144 == 0L) progress(n) }
            override fun write(b: ByteArray, off: Int, len: Int) { out.write(b, off, len); n += len; progress(n) }
        }
        val r = try {
            transport.send(HttpRequest("GET", blobUrl("users/$uid/roms/$sha1.gz") + "?alt=media", storageAuth()), counting)
        } catch (x: IOException) {
            throw CloudException(CloudException.Reason.OFFLINE, "offline", x)
        }
        if (!r.ok) throw refusal(r)
    }

    // ---- the plumbing ----

    private fun checkSize(u: SaveUpload) {
        if (u.bytes.isEmpty() || u.bytes.size > CloudLimits.maxSave(u.platform)) throw CloudException(CloudException.Reason.LIMIT, "size")
    }

    private fun bearer() = mapOf("Authorization" to "Bearer ${auth.idToken()}")
    private fun storageAuth() = mapOf("Authorization" to "Firebase ${auth.idToken()}")

    private fun blobUrl(path: String) = "${e.storage}/b/${e.bucket}/o/${CloudAuth.enc(path)}"

    private fun putBlob(path: String, bytes: ByteArray, type: String, metadata: Map<String, String>?) {
        val r = send(HttpRequest(
            "POST", "${e.storage}/b/${e.bucket}/o?name=${CloudAuth.enc(path)}",
            storageAuth() + mapOf("Content-Type" to type), bytes,
        ))
        if (!r.ok) throw refusal(r)
    }

    /** A ROM in 1 MB chunks (whole multiples of 256 KiB), so a dropped connection costs one chunk, not the file. */
    private fun uploadResumable(path: String, file: File, type: String, metadata: Map<String, String>, progress: (Long) -> Unit) {
        val start = send(HttpRequest(
            "POST", "${e.storage}/b/${e.bucket}/o?name=${CloudAuth.enc(path)}",
            storageAuth() + mapOf(
                "Content-Type" to "application/json",
                "X-Goog-Upload-Protocol" to "resumable",
                "X-Goog-Upload-Command" to "start",
                "X-Goog-Upload-Header-Content-Length" to file.length().toString(),
                "X-Goog-Upload-Header-Content-Type" to type,
            ),
            JSONObject().put("name", path).put("contentType", type).put("metadata", JSONObject(metadata)).toString().toByteArray(),
        ))
        if (!start.ok) throw refusal(start)
        val url = start.header("X-Goog-Upload-URL") ?: throw CloudException(CloudException.Reason.REFUSED, "no upload url")
        val chunk = 4 * 262_144
        file.inputStream().use { input ->
            var offset = 0L
            val buf = ByteArray(chunk)
            while (true) {
                var n = 0
                while (n < chunk) { val k = input.read(buf, n, chunk - n); if (k < 0) break; n += k }
                val last = offset + n >= file.length()
                var tries = 0
                while (true) {
                    val r = runCatching {
                        transport.send(HttpRequest("POST", url, mapOf(
                            "X-Goog-Upload-Command" to if (last) "upload, finalize" else "upload",
                            "X-Goog-Upload-Offset" to offset.toString(),
                        ), buf.copyOf(n)), null)
                    }.getOrNull()
                    if (r != null && r.ok) break
                    if (r != null && r.code in 400..499) throw refusal(r)
                    if (++tries >= 4) throw CloudException(CloudException.Reason.OFFLINE, "upload")
                    Thread.sleep(1000L shl tries)
                }
                offset += n
                progress(offset)
                if (last) break
            }
        }
    }

    private fun commit(writes: JSONArray): HttpResponse =
        send(HttpRequest("POST", "${e.documents}:commit", bearer() + mapOf("Content-Type" to "application/json"),
            JSONObject().put("writes", writes).toString().toByteArray()))

    private fun get(url: String): FirestoreJson.Doc? {
        val r = send(HttpRequest("GET", url, bearer()))
        if (r.code == 404) return null
        if (!r.ok) throw refusal(r)
        return FirestoreJson.doc(r.json())
    }

    private fun list(url: String): List<FirestoreJson.Doc> {
        val out = ArrayList<FirestoreJson.Doc>()
        var page: String? = null
        do {
            val r = send(HttpRequest("GET", "$url?pageSize=300" + (page?.let { "&pageToken=${CloudAuth.enc(it)}" } ?: ""), bearer()))
            if (!r.ok) throw refusal(r)
            val j = r.json()
            out += FirestoreJson.docs(j)
            page = j.optString("nextPageToken").takeIf { it.isNotEmpty() }
        } while (page != null)
        return out
    }

    private fun send(request: HttpRequest): HttpResponse {
        val r = try {
            transport.send(request, null)
        } catch (x: IOException) {
            throw CloudException(CloudException.Reason.OFFLINE, "offline", x)
        }
        r.header("Date")?.let { d ->
            runCatching { ZonedDateTime.parse(d, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli() }
                .onSuccess { skew = it - clock() }
        }
        if (r.code >= 500) throw CloudException(CloudException.Reason.OFFLINE, "server ${r.code}")
        return r
    }

    /** Why the server said no: a 401 / 403 is asked about (removed, paused, this device revoked), the rest by code. */
    private fun refusal(r: HttpResponse): CloudException {
        // The server's own words (Firestore / Storage put no data or tokens there), for the log.
        val said = runCatching { r.json().optJSONObject("error")?.let { "${it.optString("status")} ${it.optString("message")}" } }.getOrNull()
            ?.take(160).orEmpty()
        if (r.code == 401) return CloudException(CloudException.Reason.SIGNED_OUT, "401")
        if (r.code == 429) return CloudException(CloudException.Reason.LIMIT, "429")
        if (r.code == 403 || r.code == 400 || r.code == 409) {
            val s = runCatching { auth.status() }.getOrNull()
            return when {
                s == null -> CloudException(CloudException.Reason.REFUSED, "${r.code}")
                !s.optBoolean("invited") -> CloudException(CloudException.Reason.NOT_INVITED)
                !s.optBoolean("enabled") -> CloudException(CloudException.Reason.PAUSED)
                s.optBoolean("revoked") -> CloudException(CloudException.Reason.REVOKED)
                // A plan with an end ran out: everything stored stays readable, nothing new goes up.
                s.optBoolean("expired") -> CloudException(CloudException.Reason.PLAN_ENDED)
                // Storage refuses a file the account has no room for (a save is at most 2 MB); Firestore a new game past
                // the plan's total saves.
                spaceLeft(s) < CloudLimits.MAX_SAVE_NDS || s.optInt("gameCount", 0) >= (s.optJSONObject("limits")?.optInt("maxSaves", Int.MAX_VALUE) ?: Int.MAX_VALUE) ->
                    CloudException(CloudException.Reason.FULL, "${r.code} $said")
                else -> CloudException(CloudException.Reason.LIMIT, "${r.code} $said")
            }
        }
        return CloudException(CloudException.Reason.REFUSED, "${r.code}")
    }

    private fun spaceLeft(status: JSONObject): Long {
        val max = status.optJSONObject("limits")?.optLong("maxBytes", CloudLimits.DEFAULT_MAX_BYTES) ?: CloudLimits.DEFAULT_MAX_BYTES
        return max - status.optLong("usedBytes", 0)
    }

    companion object {
        private val random = SecureRandom()
        private const val ID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

        /** A version's id: 20 random characters (the rules want 8-40 of [A-Za-z0-9_-]). */
        fun newId(): String = String(CharArray(20) { ID_CHARS[random.nextInt(ID_CHARS.length)] })

        fun head(d: FirestoreJson.Doc) = CloudHead(
            gameKey = d.id, rev = d.int("rev") ?: 0, versionId = d.str("versionId").orEmpty(), kind = VersionKind.of(d.str("kind")),
            sha1 = d.str("sha1").orEmpty(), size = d.int("size") ?: 0, platform = d.str("platform").orEmpty(),
            title = d.str("title").orEmpty(), deviceId = d.str("deviceId").orEmpty(), deviceName = d.str("deviceName").orEmpty(),
            updatedAt = d.time("updatedAt") ?: 0, updateTime = d.updateTime, summary = SaveSummary.of(d.map("summary")),
        )
    }
}
