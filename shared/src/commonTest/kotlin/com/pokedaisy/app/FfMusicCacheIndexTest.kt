package com.pokedaisy.app

import com.pokedaisy.app.companion.data.delete
import com.pokedaisy.app.companion.data.isFile
import com.pokedaisy.app.companion.data.writeBytes
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import okio.FileSystem
import okio.Path
import okio.SYSTEM

class FfMusicCacheIndexTest {
    private fun withTempDir(block: (Path) -> Unit) {
        val fs = FileSystem.SYSTEM
        val dir = FileSystem.SYSTEM_TEMPORARY_DIRECTORY / "pokedaisy-ffcache-${Random.nextLong().toULong()}"
        fs.createDirectories(dir)
        try {
            block(dir)
        } finally {
            fs.deleteRecursively(dir)
        }
    }

    private fun pcm(frames: Int, value: Short = 4000): ShortArray = ShortArray(frames * 2) { value }

    @Test
    fun writeClipAndWriteIntroPopulateInMemoryHitCacheAndClearInvalidatesIt() = withTempDir { dir ->
        val cache = FfMusicCache(dir, "aabbccdd", freeBytes = { 1L shl 30 })
        val key = "song_001"
        cache.writeIntro(key, pcm(64, 1000), 128, 48000)
        cache.writeClip(key, pcm(128, 2000), 0, 256, 48000)

        val clipPath = assertNotNull(cache.fileIfCached(key))
        val introPath = assertNotNull(cache.introIfCached(key))
        assertTrue(cache.has(key))
        assertTrue(cache.complete(key))

        // Delete the underlying files behind FfMusicCache's back to prove lookups use the in-memory index
        // instead of stat()ing the filesystem on every emulator frame.
        assertTrue(clipPath.delete())
        assertTrue(introPath.delete())
        assertFalse(clipPath.isFile)
        assertFalse(introPath.isFile)

        assertEquals(clipPath, cache.fileIfCached(key))
        assertEquals(introPath, cache.introIfCached(key))
        assertTrue(cache.has(key))
        assertTrue(cache.complete(key))

        // Clearing invalidates the in-memory index.
        cache.clear()
        assertNull(cache.fileIfCached(key))
        assertNull(cache.introIfCached(key))
        assertFalse(cache.has(key))
        assertFalse(cache.complete(key))
    }

    @Test
    fun emptyIntroMarkerIsCachedInMemoryAndInvalidatedOnClear() = withTempDir { dir ->
        val cache = FfMusicCache(dir, "aabbccde", freeBytes = { 1L shl 30 })
        val key = "song_whole"
        cache.writeIntro(key, ShortArray(0), 0, 48000)
        cache.writeClip(key, pcm(128, 3000), 0, 256, 48000)

        val clipPath = assertNotNull(cache.fileIfCached(key))
        assertNull(cache.introIfCached(key))
        assertTrue(cache.complete(key))

        val introMarker = clipPath.parent!! / "$key.intro.flac"
        assertTrue(introMarker.delete())
        assertFalse(introMarker.isFile)

        // Still served from the in-memory Empty marker without hitting disk.
        assertNull(cache.introIfCached(key))
        assertTrue(cache.complete(key))

        cache.clear()
        assertFalse(cache.complete(key))
    }

    @Test
    fun missFollowedByWriteClipAndWriteIntroUpdatesInMemoryCache() = withTempDir { dir ->
        val cache = FfMusicCache(dir, "aabbccdf", freeBytes = { 1L shl 30 })
        val key = "song_new"

        assertNull(cache.fileIfCached(key))
        assertNull(cache.introIfCached(key))
        assertFalse(cache.complete(key))

        cache.writeIntro(key, pcm(32, 500), 64, 48000)
        cache.writeClip(key, pcm(64, 1500), 0, 128, 48000)

        assertNotNull(cache.fileIfCached(key))
        assertNotNull(cache.introIfCached(key))
        assertTrue(cache.complete(key))
    }

    @Test
    fun lazyDiskProbePopulatesInMemoryHitCacheForExistingFiles() = withTempDir { dir ->
        val key = "song_existing"
        FfMusicCache(dir, "aabbcce0", freeBytes = { 1L shl 30 }).apply {
            writeIntro(key, pcm(32, 900), 64, 48000)
            writeClip(key, pcm(64, 1800), 0, 128, 48000)
        }

        val fresh = FfMusicCache(dir, "aabbcce0", freeBytes = { 1L shl 30 })
        val clipPath = assertNotNull(fresh.fileIfCached(key))
        val introPath = assertNotNull(fresh.introIfCached(key))
        assertTrue(fresh.complete(key))

        assertTrue(clipPath.delete())
        assertTrue(introPath.delete())
        assertEquals(clipPath, fresh.fileIfCached(key))
        assertEquals(introPath, fresh.introIfCached(key))
        assertTrue(fresh.complete(key))
    }

    @Test
    fun trimEvictionInvalidatesEvictedEntriesFromInMemoryCache() = withTempDir { dir ->
        // freeBytes = 0 makes budget = clipBytes / 4, so writing song_2 evicts song_1.
        val cache = FfMusicCache(dir, "aabbcce1", freeBytes = { 0L })
        cache.writeClip("song_1", pcm(512, 1234), 0, 1024, 48000)
        assertNotNull(cache.fileIfCached("song_1"))

        cache.writeClip("song_2", pcm(512, 5678), 0, 1024, 48000)
        assertNull(cache.fileIfCached("song_1"))
        assertNotNull(cache.fileIfCached("song_2"))
    }

    @Test
    fun prepareWavConversionInvalidatesLegacyWavCacheEntry() = withTempDir { dir ->
        val cache = FfMusicCache(dir, "aabbcce2", freeBytes = { 1L shl 30 })
        val key = "legacy_song"
        val wavPath = dir / "ffmusic" / "v${FfMusicCache.CACHE_VERSION}" / "aabbcce2" / "$key.wav"
        wavPath.writeBytes(buildStereo16BitWav(48000, pcm(64, 2000)))

        assertEquals(wavPath, cache.fileIfCached(key))

        cache.prepare(waiting = { false })

        val converted = assertNotNull(cache.fileIfCached(key))
        assertTrue(converted.name.endsWith(".flac"), "expected converted FLAC path, got ${converted.name}")
        assertFalse(wavPath.isFile)
    }

    private fun buildStereo16BitWav(sampleRate: Int, pcm: ShortArray): ByteArray {
        val dataBytes = pcm.size * 2
        val out = ByteArray(44 + dataBytes)
        fun writeAscii(at: Int, s: String) = s.forEachIndexed { i, c -> out[at + i] = c.code.toByte() }
        fun writeLe16(at: Int, v: Int) {
            out[at] = (v and 0xFF).toByte()
            out[at + 1] = ((v ushr 8) and 0xFF).toByte()
        }
        fun writeLe32(at: Int, v: Int) {
            writeLe16(at, v and 0xFFFF)
            writeLe16(at + 2, (v ushr 16) and 0xFFFF)
        }
        writeAscii(0, "RIFF")
        writeLe32(4, 36 + dataBytes)
        writeAscii(8, "WAVE")
        writeAscii(12, "fmt ")
        writeLe32(16, 16)
        writeLe16(20, 1) // PCM
        writeLe16(22, 2) // stereo
        writeLe32(24, sampleRate)
        writeLe32(28, sampleRate * 4)
        writeLe16(32, 4)
        writeLe16(34, 16)
        writeAscii(36, "data")
        writeLe32(40, dataBytes)
        for (i in pcm.indices) writeLe16(44 + i * 2, pcm[i].toInt())
        return out
    }
}
