@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.pokedaisy.app.game

import com.pokedaisy.app.FlacWriter
import com.pokedaisy.app.SteadyMusicClip
import com.pokedaisy.app.SteadyMusicPosition
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlinx.atomicfu.atomic
import kotlinx.atomicfu.locks.SynchronizedObject
import kotlinx.atomicfu.locks.synchronized
import kotlinx.cinterop.get
import okio.FileSystem
import okio.Path
import okio.Path.Companion.toPath
import okio.SYSTEM
import platform.AVFAudio.AVAudioEngine
import platform.AVFAudio.AVAudioEngineManualRenderingModeOffline
import platform.AVFAudio.AVAudioEngineManualRenderingStatusSuccess
import platform.AVFAudio.AVAudioFormat
import platform.AVFAudio.AVAudioPCMBuffer
import platform.AVFAudio.AVAudioPlayerNode
import platform.Foundation.NSNotificationCenter
import platform.Foundation.NSTemporaryDirectory
import platform.Foundation.NSUUID
import platform.UIKit.UIApplicationDidReceiveMemoryWarningNotification
import platform.darwin.DISPATCH_TIME_FOREVER
import platform.darwin.dispatch_semaphore_create
import platform.darwin.dispatch_semaphore_signal
import platform.darwin.dispatch_semaphore_wait

class SteadyClipPlaybackTest {
    private val rate = 48000

    private fun withOfflineEngine(
        maxFrames: UInt = 64u,
        block: (dir: Path, engine: AVAudioEngine, node: AVAudioPlayerNode, format: AVAudioFormat) -> Unit,
    ) {
        val fs = FileSystem.SYSTEM
        val dir = NSTemporaryDirectory().toPath() / "steady-${NSUUID().UUIDString}"
        fs.createDirectories(dir)
        val engine = AVAudioEngine()
        try {
            val format = AVAudioFormat(standardFormatWithSampleRate = rate.toDouble(), channels = 2u)
            val node = AVAudioPlayerNode()
            engine.attachNode(node)
            engine.connect(node, to = engine.mainMixerNode, format = format)
            assertTrue(
                engine.enableManualRenderingMode(
                    AVAudioEngineManualRenderingModeOffline,
                    format = format,
                    maximumFrameCount = maxFrames,
                    error = null,
                ),
            )
            assertTrue(engine.startAndReturnError(null))
            block(dir, engine, node, format)
        } finally {
            engine.stop()
            fs.deleteRecursively(dir)
        }
    }

    private fun renderSamples(
        engine: AVAudioEngine,
        format: AVAudioFormat,
        chunkFrames: UInt,
        chunks: Int,
    ): List<Float> {
        val buffer = AVAudioPCMBuffer(format, frameCapacity = chunkFrames)
        val samples = ArrayList<Float>(chunkFrames.toInt() * chunks)
        repeat(chunks) {
            assertEquals(
                AVAudioEngineManualRenderingStatusSuccess,
                engine.renderOffline(chunkFrames, toBuffer = buffer, error = null),
            )
            val channel = assertNotNull(assertNotNull(buffer.floatChannelData)[0])
            repeat(buffer.frameLength.toInt()) { samples += channel[it] }
        }
        return samples
    }

    private fun writeClip(path: Path, frames: Int, sampleAt: (Int) -> Short): Path {
        val pcm = ShortArray(frames * 2) { idx -> sampleAt(idx / 2) }
        FlacWriter.write(path, pcm, pcm.size, rate)
        return path
    }

    @Test
    fun nativeDecoderPlaysTheRemainingIntroAndRepeatsTheLoopInOrder() = withOfflineEngine { dir, engine, node, format ->
        val intro = writeClip(dir / "intro.flac", 128) { 16000 }
        val loop = writeClip(dir / "loop.flac", 192) { if (it < 96) -8000 else 8000 }
        val music = SteadyClipPlayback.Prepared(
            SteadyMusicClip(loop, intro, 0L),
            SteadyMusicPosition(insideIntro = true, frame = 64L),
        )
        music.play(node)
        val samples = renderSamples(engine, format, 64u, 8)
        val start = samples.indexOfFirst { abs(it - 16000f / 32768) < 0.01f }
        assertTrue(start >= 0, "decoded intro is inaudible")
        for (offset in 0 until 64 + 2 * 192) {
            val expected = if (offset < 64) 16000f else if ((offset - 64) % 192 < 96) -8000f else 8000f
            assertTrue(abs(samples[start + offset] - expected / 32768) < 0.01f, "sample $offset at the intro or loop seam")
        }
        node.stop()
    }

    @Test
    fun lruCacheHitAvoidsReDecodingAndEvictsLeastRecentlyUsed() = withOfflineEngine { dir, engine, node, format ->
        val routeIntro = writeClip(dir / "route.intro.flac", 128) { 14000 }
        val routeLoop = writeClip(dir / "route.flac", 192) { -6000 }
        val battleLoop = writeClip(dir / "battle.flac", 192) { 10000 }
        val centerLoop = writeClip(dir / "center.flac", 192) { -12000 }

        var now = 10_000L
        val eventsLock = SynchronizedObject()
        val playEvents = ArrayList<Pair<Path, Boolean>>()
        val playback = SteadyClipPlayback(
            node = node,
            cacheCapacity = 2,
            firstChunkFrames = 64,
            streamChunkFrames = 64,
            clockMillis = { now },
            onPlayStarted = { clip, hit -> synchronized(eventsLock) { playEvents += clip.loop to hit } },
        )
        try {
            // 1. Route (miss -> decode #1, cached: [route])
            playback.select(SteadyMusicClip(routeLoop, routeIntro, songStartedAt = now))
            playback.awaitIdle()
            assertEquals(1, playback.decodeOpenCount)
            assertEquals(1, playback.cacheSize)

            // 2. Battle (miss -> decode #2, cached: [route, battle])
            now += 5_000L
            playback.select(SteadyMusicClip(battleLoop, null, songStartedAt = now))
            playback.awaitIdle()
            assertEquals(2, playback.decodeOpenCount)
            assertEquals(2, playback.cacheSize)

            // 3. Return to Route with a new songStartedAt (cache HIT -> 0 decodes, refreshes route: [battle, route])
            now += 5_000L
            playback.select(SteadyMusicClip(routeLoop, routeIntro, songStartedAt = now))
            playback.awaitIdle()
            assertEquals(2, playback.decodeOpenCount)
            assertEquals(2, playback.cacheSize)

            // Verify the cached route clip actually plays intro -> loop cleanly.
            val samples = renderSamples(engine, format, 64u, 7)
            val start = samples.indexOfFirst { abs(it - 14000f / 32768) < 0.01f }
            assertTrue(start >= 0, "cached route intro should be audible")
            for (offset in 0 until 128 + 192) {
                val expected = if (offset < 128) 14000f else -6000f
                assertTrue(abs(samples[start + offset] - expected / 32768) < 0.01f, "cached sample $offset mismatch")
            }

            // 4. PokeCenter (miss -> decode #3, evicts LRU=battle, cached: [route, center])
            now += 5_000L
            playback.select(SteadyMusicClip(centerLoop, null, songStartedAt = now))
            playback.awaitIdle()
            assertEquals(3, playback.decodeOpenCount)
            assertEquals(2, playback.cacheSize)

            // 5. Route is still cached (HIT -> decodeOpenCount stays 3)
            now += 5_000L
            playback.select(SteadyMusicClip(routeLoop, routeIntro, songStartedAt = now))
            playback.awaitIdle()
            assertEquals(3, playback.decodeOpenCount)

            // 6. Battle was evicted (MISS -> decode #4)
            now += 5_000L
            playback.select(SteadyMusicClip(battleLoop, null, songStartedAt = now))
            playback.awaitIdle()
            assertEquals(4, playback.decodeOpenCount)

            // 7. Memory warning clears the in-memory LRU cache.
            NSNotificationCenter.defaultCenter.postNotificationName(UIApplicationDidReceiveMemoryWarningNotification, `object` = null)
            assertEquals(0, playback.cacheSize)

            // 8. Switching back to Route after memory warning re-decodes (decode #5).
            now += 5_000L
            playback.select(SteadyMusicClip(routeLoop, routeIntro, songStartedAt = now))
            playback.awaitIdle()
            assertEquals(5, playback.decodeOpenCount)
            assertEquals(1, playback.cacheSize)

            // 9. Overwriting the clip on disk invalidates its stale cached entry on next switch (decode #6).
            writeClip(routeLoop, 256) { -9000 }
            now += 5_000L
            playback.select(SteadyMusicClip(routeLoop, routeIntro, songStartedAt = now))
            playback.awaitIdle()
            assertEquals(6, playback.decodeOpenCount)

            val recorded = synchronized(eventsLock) { playEvents.toList() }
            assertEquals(
                listOf(
                    routeLoop to false,
                    battleLoop to false,
                    routeLoop to true,
                    centerLoop to false,
                    routeLoop to true,
                    battleLoop to false,
                    routeLoop to false,
                    routeLoop to false,
                ),
                recorded,
            )
        } finally {
            playback.close()
        }
        assertEquals(0, playback.cacheSize)
        assertFalse(playback.hasMusic)
    }

    @Test
    fun chunkedFirstPlayStartsBeforeFullDecodeAndRendersSampleExactAudio() = withOfflineEngine { dir, engine, node, format ->
        val introFrames = 160
        val loopFrames = 256
        val intro = writeClip(dir / "chunk.intro.flac", introFrames) { if (it < 80) 15000 else 7500 }
        val loop = writeClip(dir / "chunk.flac", loopFrames) { if (it < 128) -10000 else 10000 }

        val decodedAtPlayStart = atomic(-1)
        val decodedSoFar = atomic(0)
        val firstChunkPlayed = dispatch_semaphore_create(0)
        val allowRemainingDecode = dispatch_semaphore_create(0)
        val gated = atomic(false)

        val playback = SteadyClipPlayback(
            node = node,
            cacheCapacity = 2,
            firstChunkFrames = 48,
            streamChunkFrames = 64,
            clockMillis = { 0L },
            onDecodeChunk = { _, total ->
                decodedSoFar.value = total
                // Block on the second chunk until node.play() from the first chunk has already run.
                if (total > 48 && gated.compareAndSet(false, true)) {
                    dispatch_semaphore_wait(allowRemainingDecode, DISPATCH_TIME_FOREVER)
                }
            },
            onPlayStarted = { _, cacheHit ->
                assertFalse(cacheHit)
                decodedAtPlayStart.value = decodedSoFar.value
                dispatch_semaphore_signal(firstChunkPlayed)
            },
        )
        try {
            playback.select(SteadyMusicClip(loop, intro, songStartedAt = 0L))
            // Wait for node.play() to fire while chunk 2 is still blocked — proves chunked first-play does not wait for full decode.
            dispatch_semaphore_wait(firstChunkPlayed, DISPATCH_TIME_FOREVER)
            dispatch_semaphore_signal(allowRemainingDecode)
            playback.awaitIdle()

            assertTrue(
                decodedAtPlayStart.value in 48 until (introFrames + loopFrames),
                "expected playback to start before full decode completed, decoded=${decodedAtPlayStart.value}",
            )
            assertEquals(1, playback.cacheSize)

            // Verify sample-exact continuity across intro chunks -> intro/loop seam -> streamed loop -> repeating fullLoop.
            val samples = renderSamples(engine, format, 64u, 14)
            val start = samples.indexOfFirst { abs(it - 15000f / 32768) < 0.01f }
            assertTrue(start >= 0, "chunked intro is inaudible")
            for (offset in 0 until introFrames + 2 * loopFrames) {
                val expected = when {
                    offset < 80 -> 15000f
                    offset < introFrames -> 7500f
                    (offset - introFrames) % loopFrames < 128 -> -10000f
                    else -> 10000f
                }
                assertTrue(
                    abs(samples[start + offset] - expected / 32768) < 0.01f,
                    "sample $offset mismatch (got=${samples[start + offset]}, expected=${expected / 32768})",
                )
            }
        } finally {
            playback.close()
        }
    }

    @Test
    fun rapidSwitchCancelsInFlightChunkedDecodeWithoutOverlapOrCachePollution() = withOfflineEngine { dir, engine, node, format ->
        val trackA = writeClip(dir / "trackA.flac", 512) { 14000 }
        val trackB = writeClip(dir / "trackB.flac", 192) { -14000 }

        val clipA = SteadyMusicClip(trackA, null, songStartedAt = 0L)
        val clipB = SteadyMusicClip(trackB, null, songStartedAt = 0L)

        val trackAMidDecode = dispatch_semaphore_create(0)
        val resumeTrackA = dispatch_semaphore_create(0)
        val trackAPausedOnce = atomic(false)
        val trackADecodedFrames = atomic(0)

        val playback = SteadyClipPlayback(
            node = node,
            cacheCapacity = 4,
            firstChunkFrames = 48,
            streamChunkFrames = 64,
            clockMillis = { 0L },
            onDecodeChunk = { clip, total ->
                if (clip.loop == trackA) {
                    trackADecodedFrames.value = total
                    // Pause right after the second read (after chunk 1 has started playing) to simulate a rapid switch mid-decode.
                    if (total > 48 && trackAPausedOnce.compareAndSet(false, true)) {
                        dispatch_semaphore_signal(trackAMidDecode)
                        dispatch_semaphore_wait(resumeTrackA, DISPATCH_TIME_FOREVER)
                    }
                }
            },
        )
        try {
            playback.select(clipA)
            dispatch_semaphore_wait(trackAMidDecode, DISPATCH_TIME_FOREVER)

            // Rapidly switch away from A -> null -> B while A is paused mid-decode.
            playback.select(null)
            playback.select(clipB)
            dispatch_semaphore_signal(resumeTrackA)

            playback.awaitIdle()

            assertTrue(playback.hasMusic)
            // Track A must have aborted before decoding the entire 512 frames and must NOT be promoted into the LRU cache.
            assertTrue(
                trackADecodedFrames.value < 512,
                "track A should abort mid-decode, but decoded ${trackADecodedFrames.value} frames",
            )
            assertEquals(1, playback.cacheSize, "only completed track B should be cached")

            // Rendered output must contain only track B's waveform (-14000) and never leak track A (+14000).
            val samples = renderSamples(engine, format, 64u, 8)
            val bStart = samples.indexOfFirst { abs(it - (-14000f / 32768)) < 0.01f }
            assertTrue(bStart >= 0, "track B should be audible after rapid switch")
            for (offset in 0 until 2 * 192) {
                assertTrue(
                    abs(samples[bStart + offset] - (-14000f / 32768)) < 0.01f,
                    "unexpected sample at $offset after rapid switch: ${samples[bStart + offset]}",
                )
            }
            assertFalse(
                samples.any { abs(it - 14000f / 32768) < 0.01f },
                "stale track A samples leaked into playback after rapid switch",
            )
        } finally {
            playback.close()
        }
    }
}
