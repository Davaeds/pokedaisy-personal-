@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.pokedaisy.app.game

import com.pokedaisy.app.FfMusicCache
import com.pokedaisy.app.SteadyMusicClip
import com.pokedaisy.app.SteadyMusicPosition
import com.pokedaisy.app.core.PkApiCore
import kotlinx.atomicfu.atomic
import kotlinx.atomicfu.locks.SynchronizedObject
import kotlinx.atomicfu.locks.synchronized
import kotlinx.cinterop.FloatVar
import kotlinx.cinterop.get
import kotlinx.cinterop.plus
import kotlinx.cinterop.sizeOf
import okio.FileSystem
import okio.Path
import okio.SYSTEM
import platform.AVFAudio.AVAudioFile
import platform.AVFAudio.AVAudioPCMBuffer
import platform.AVFAudio.AVAudioPCMFormatFloat32
import platform.AVFAudio.AVAudioPlayerNode
import platform.AVFAudio.AVAudioPlayerNodeBufferLoops
import platform.Foundation.NSLog
import platform.Foundation.NSNotificationCenter
import platform.Foundation.NSURL
import platform.QuartzCore.CACurrentMediaTime
import platform.UIKit.UIApplicationDidReceiveMemoryWarningNotification
import platform.darwin.NSObjectProtocol
import platform.darwin.dispatch_async
import platform.darwin.dispatch_queue_create
import platform.darwin.dispatch_sync
import platform.posix.memcpy

/**
 * Asynchronous clip preparation and sample-ordered intro and loop playback on the same engine as the game.
 *
 * Uses two dedicated serial GCD queues instead of bouncing through `Dispatchers.Main`:
 * - [nodeQueue] serializes all [AVAudioPlayerNode] calls (`stop`, `scheduleBuffer`, `play`) and fast LRU hits.
 * - [decodeQueue] decodes FLAC files off-main in chunks so cache misses start audio after ~0.5 s of PCM is ready,
 *   then stream the remaining intro/loop and promote the completed buffers into a small in-memory LRU cache.
 */
internal class SteadyClipPlayback(
    private val node: AVAudioPlayerNode,
    private val cacheCapacity: Int = DEFAULT_CACHE_CAPACITY,
    private val firstChunkFrames: Int = FIRST_CHUNK_FRAMES,
    private val streamChunkFrames: Int = STREAM_CHUNK_FRAMES,
    private val clockMillis: () -> Long = ::steadyClockMillis,
    private val onDecodeChunk: ((SteadyMusicClip, Int) -> Unit)? = null,
    private val onPlayStarted: ((SteadyMusicClip, Boolean) -> Unit)? = null,
) {
    private val nodeQueue = dispatch_queue_create("com.pokedaisy.steady-audio.node", null)
    private val decodeQueue = dispatch_queue_create("com.pokedaisy.steady-audio.decode", null)
    private val requested = atomic<SteadyMusicClip?>(null)
    private val errorOn = atomic<SteadyMusicClip?>(null)
    private val generation = atomic(0L)
    private val closed = atomic(false)
    private val decodeOpens = atomic(0)

    private val cacheLock = SynchronizedObject()
    private val cache = LruCache<ClipId, DecodedClip>(cacheCapacity)
    private var cacheClearEpoch = 0L

    private val memoryWarningObserver: NSObjectProtocol =
        NSNotificationCenter.defaultCenter.addObserverForName(
            name = UIApplicationDidReceiveMemoryWarningNotification,
            `object` = null,
            queue = null,
        ) { _ -> clearCache() }

    val hasMusic: Boolean
        get() = !closed.value && requested.value.let { it != null && it != errorOn.value }

    internal val decodeOpenCount: Int get() = decodeOpens.value

    internal val cacheSize: Int get() = synchronized(cacheLock) { cache.size }

    /** Safe from any thread (including the emulator thread); never bounces through Dispatchers.Main. */
    fun select(clip: SteadyMusicClip?) {
        if (closed.value) return
        if (requested.getAndSet(clip) == clip) return
        errorOn.value = null
        val gen = generation.incrementAndGet()
        dispatch_async(nodeQueue) {
            if (isStale(gen)) return@dispatch_async
            runCatching { node.stop() }
            if (clip == null) return@dispatch_async

            val id = ClipId(clip.loop, clip.intro)
            val stamp = currentStamp(clip)
            val hit = lookupCached(id, stamp)
            if (hit != null) {
                runCatching {
                    scheduleCached(hit, clip)
                    onPlayStarted?.invoke(clip, true)
                }.onFailure { error -> failIfCurrent(gen, clip, error) }
                return@dispatch_async
            }

            val startCacheEpoch = synchronized(cacheLock) { cacheClearEpoch }
            dispatch_async(decodeQueue) {
                decodeAndPlay(clip, gen, id, stamp, startCacheEpoch)
            }
        }
    }

    /** Evicts all decoded PCM buffers from RAM (called on memory pressure, cache invalidation, or close). */
    fun clearCache() {
        synchronized(cacheLock) {
            cacheClearEpoch++
            cache.clear()
        }
    }

    /** Drains pending audio/decode work in tests without sleeps. */
    internal fun awaitIdle() {
        dispatch_sync(nodeQueue) {}
        dispatch_sync(decodeQueue) {}
        dispatch_sync(nodeQueue) {}
    }

    /**
     * Stops playback, cancels any in-flight decode, clears cached PCM buffers, and drains [nodeQueue] synchronously
     * so [GameAudio] can safely stop the engine and detach [node] immediately after [close] returns.
     */
    fun close() {
        if (closed.getAndSet(true)) return
        generation.incrementAndGet()
        requested.value = null
        errorOn.value = null
        NSNotificationCenter.defaultCenter.removeObserver(memoryWarningObserver)
        clearCache()
        dispatch_sync(nodeQueue) {
            runCatching { node.stop() }
        }
    }

    private fun isStale(gen: Long): Boolean = closed.value || generation.value != gen

    private fun failIfCurrent(gen: Long, clip: SteadyMusicClip, error: Throwable) {
        if (isStale(gen)) return
        runCatching { node.stop() }
        errorOn.value = clip
        NSLog("PokeDaisy: couldn't play fast-forward music: %@", error.message ?: "")
    }

    private fun dispatchOnNodeQueue(gen: Long, clip: SteadyMusicClip, block: () -> Unit) {
        dispatch_async(nodeQueue) {
            if (isStale(gen)) return@dispatch_async
            runCatching(block).onFailure { error -> failIfCurrent(gen, clip, error) }
        }
    }

    private fun lookupCached(id: ClipId, stamp: ClipStamp?): DecodedClip? = synchronized(cacheLock) {
        val entry = cache.get(id) ?: return null
        if (stamp == null || entry.stamp != stamp) {
            cache.remove(id)
            return null
        }
        entry
    }

    private fun putCached(id: ClipId, decoded: DecodedClip, startCacheEpoch: Long) {
        synchronized(cacheLock) {
            if (closed.value || cacheClearEpoch != startCacheEpoch) return
            cache.put(id, decoded)
        }
    }

    private fun scheduleCached(decoded: DecodedClip, clip: SteadyMusicClip) {
        val offset = SteadyMusicPosition.at(
            clockMillis() - clip.songStartedAt,
            PkApiCore.SAMPLE_RATE,
            decoded.intro?.frameLength?.toLong() ?: 0L,
            decoded.loop.frameLength.toLong(),
        )
        val head = if (offset.insideIntro && decoded.intro != null) {
            sliceOrWhole(decoded.intro, offset.frame)
        } else if (offset.frame > 0L) {
            sliceOrWhole(decoded.loop, offset.frame)
        } else null
        head?.let { node.scheduleBuffer(it, completionHandler = null) }
        node.scheduleBuffer(decoded.loop, atTime = null, options = AVAudioPlayerNodeBufferLoops, completionHandler = null)
        node.play()
    }

    private fun decodeAndPlay(
        clip: SteadyMusicClip,
        gen: Long,
        id: ClipId,
        stamp: ClipStamp?,
        startCacheEpoch: Long,
    ) {
        if (isStale(gen)) return
        try {
            decodeOpens.incrementAndGet()
            val loopFile = openAudioFile(clip.loop)
            val introFile = clip.intro?.let { runCatching { openAudioFile(it) }.getOrNull() }
            if (isStale(gen)) return

            val format = loopFile.processingFormat
            val loopTotal = loopFile.length.toInt()
            val introTotal = introFile?.length?.toInt() ?: 0
            val offset = SteadyMusicPosition.at(
                clockMillis() - clip.songStartedAt,
                PkApiCore.SAMPLE_RATE,
                introTotal.toLong(),
                loopTotal.toLong(),
            )

            val maxFileFrames = maxOf(loopTotal, introTotal).coerceAtLeast(1)
            val readCapacity = maxOf(firstChunkFrames, streamChunkFrames).coerceAtLeast(1).coerceAtMost(maxFileFrames)
            val readBuf = AVAudioPCMBuffer(format, frameCapacity = readCapacity.toUInt())

            val fullLoop = AVAudioPCMBuffer(format, frameCapacity = loopTotal.toUInt())
            val fullIntro = if (introFile != null) AVAudioPCMBuffer(format, frameCapacity = introTotal.toUInt()) else null

            var loopDecoded = 0
            var introDecoded = 0
            var totalDecodedForHook = 0
            var started = false

            fun readChunk(file: AVAudioFile, dest: AVAudioPCMBuffer, alreadyDecoded: Int, maxTotal: Int, maxToRead: Int): Int {
                var cur = alreadyDecoded
                var left = minOf(maxToRead, maxTotal - cur)
                while (left > 0 && !isStale(gen)) {
                    val step = minOf(left, readCapacity)
                    val ok = file.readIntoBuffer(readBuf, frameCount = step.toUInt(), error = null)
                    val got = readBuf.frameLength.toInt()
                    if (!ok || got <= 0) break
                    copyFrames(readBuf, 0L, dest, cur.toLong(), got)
                    cur += got
                    left -= got
                    totalDecodedForHook += got
                    onDecodeChunk?.invoke(clip, totalDecodedForHook)
                }
                return cur
            }

            fun startPlayback(oneShots: List<AVAudioPCMBuffer>, loopBuffer: AVAudioPCMBuffer? = null) {
                started = true
                dispatchOnNodeQueue(gen, clip) {
                    for (buf in oneShots) node.scheduleBuffer(buf, completionHandler = null)
                    if (loopBuffer != null) {
                        node.scheduleBuffer(loopBuffer, atTime = null, options = AVAudioPlayerNodeBufferLoops, completionHandler = null)
                    }
                    node.play()
                    onPlayStarted?.invoke(clip, false)
                }
            }

            fun enqueueOneShot(buffer: AVAudioPCMBuffer) {
                dispatchOnNodeQueue(gen, clip) {
                    node.scheduleBuffer(buffer, completionHandler = null)
                }
            }

            fun enqueueLoop(buffer: AVAudioPCMBuffer) {
                dispatchOnNodeQueue(gen, clip) {
                    node.scheduleBuffer(buffer, atTime = null, options = AVAudioPlayerNodeBufferLoops, completionHandler = null)
                }
            }

            if (offset.insideIntro && introFile != null && fullIntro != null) {
                val startFrame = offset.frame.toInt().coerceIn(0, (introTotal - 1).coerceAtLeast(0))
                val firstGoal = minOf(introTotal, startFrame + firstChunkFrames)
                var introEof = false
                while (introDecoded < firstGoal && !isStale(gen)) {
                    val prev = introDecoded
                    val step = minOf(streamChunkFrames, firstGoal - introDecoded)
                    introDecoded = readChunk(introFile, fullIntro, introDecoded, introTotal, step)
                    if (introDecoded == prev) {
                        introEof = true
                        break
                    }
                }
                if (isStale(gen)) return

                val introPlayable = (introDecoded - startFrame).coerceAtLeast(0)
                val introDone = introDecoded >= introTotal || introEof
                if (introPlayable > 0) {
                    val firstIntroSlice = copySlice(fullIntro, startFrame.toLong(), introPlayable)
                    if (introDone && introPlayable < firstChunkFrames) {
                        val loopNeed = minOf(loopTotal, firstChunkFrames - introPlayable)
                        var loopEof = false
                        while (loopDecoded < loopNeed && !isStale(gen)) {
                            val prev = loopDecoded
                            val step = minOf(streamChunkFrames, loopNeed - loopDecoded)
                            loopDecoded = readChunk(loopFile, fullLoop, loopDecoded, loopTotal, step)
                            if (loopDecoded == prev) {
                                loopEof = true
                                break
                            }
                        }
                        if (isStale(gen)) return
                        if ((loopDecoded >= loopTotal || loopEof) && loopDecoded > 0) {
                            fullLoop.frameLength = loopDecoded.toUInt()
                            startPlayback(listOf(firstIntroSlice), loopBuffer = fullLoop)
                        } else if (loopDecoded > 0) {
                            startPlayback(listOf(firstIntroSlice, copySlice(fullLoop, 0L, loopDecoded)))
                        } else {
                            startPlayback(listOf(firstIntroSlice))
                        }
                    } else {
                        startPlayback(listOf(firstIntroSlice))
                    }
                }

                // Decode and stream any remaining intro frames.
                var introCursor = maxOf(startFrame, introDecoded)
                while (!introEof && introDecoded < introTotal && !isStale(gen)) {
                    val prev = introDecoded
                    introDecoded = readChunk(introFile, fullIntro, introDecoded, introTotal, streamChunkFrames)
                    if (introDecoded == prev) break
                    if (isStale(gen)) return
                    if (introDecoded > introCursor) {
                        val slice = copySlice(fullIntro, introCursor.toLong(), introDecoded - introCursor)
                        introCursor = introDecoded
                        if (!started) startPlayback(listOf(slice)) else enqueueOneShot(slice)
                    }
                }
                if (isStale(gen)) return
                fullIntro.frameLength = introDecoded.toUInt()

                // Decode and stream the loop (unless the entire loop was already decoded and scheduled above).
                if (fullLoop.frameLength == 0u) {
                    var loopCursor = loopDecoded
                    while (loopDecoded < loopTotal && !isStale(gen)) {
                        val prev = loopDecoded
                        loopDecoded = readChunk(loopFile, fullLoop, loopDecoded, loopTotal, streamChunkFrames)
                        if (loopDecoded == prev) break
                        if (isStale(gen)) return
                        val finished = loopDecoded >= loopTotal
                        if (finished && loopCursor == 0) {
                            fullLoop.frameLength = loopDecoded.toUInt()
                            if (!started) startPlayback(emptyList(), loopBuffer = fullLoop) else enqueueLoop(fullLoop)
                        } else if (loopDecoded > loopCursor) {
                            val slice = copySlice(fullLoop, loopCursor.toLong(), loopDecoded - loopCursor)
                            loopCursor = loopDecoded
                            if (!started) startPlayback(listOf(slice)) else enqueueOneShot(slice)
                        }
                    }
                    if (isStale(gen)) return
                    check(loopDecoded > 0) { "empty music clip" }
                    if (fullLoop.frameLength == 0u) {
                        fullLoop.frameLength = loopDecoded.toUInt()
                        if (!started) startPlayback(emptyList(), loopBuffer = fullLoop) else enqueueLoop(fullLoop)
                    }
                }
            } else {
                val startFrame = offset.frame.toInt().coerceIn(0, (loopTotal - 1).coerceAtLeast(0))
                val firstGoal = minOf(loopTotal, startFrame + firstChunkFrames)
                var loopEof = false
                while (loopDecoded < firstGoal && !isStale(gen)) {
                    val prev = loopDecoded
                    val step = minOf(streamChunkFrames, firstGoal - loopDecoded)
                    loopDecoded = readChunk(loopFile, fullLoop, loopDecoded, loopTotal, step)
                    if (loopDecoded == prev) {
                        loopEof = true
                        break
                    }
                }
                if (isStale(gen)) return

                var loopCursor = startFrame
                if (loopDecoded >= loopTotal || loopEof) {
                    check(loopDecoded > 0) { "empty music clip" }
                    fullLoop.frameLength = loopDecoded.toUInt()
                    val head = if (startFrame in 1 until loopDecoded) {
                        listOf(copySlice(fullLoop, startFrame.toLong(), loopDecoded - startFrame))
                    } else emptyList()
                    startPlayback(head, loopBuffer = fullLoop)
                } else {
                    if (loopDecoded > loopCursor) {
                        val firstSlice = copySlice(fullLoop, loopCursor.toLong(), loopDecoded - loopCursor)
                        loopCursor = loopDecoded
                        startPlayback(listOf(firstSlice))
                    }
                    while (loopDecoded < loopTotal && !isStale(gen)) {
                        val prev = loopDecoded
                        loopDecoded = readChunk(loopFile, fullLoop, loopDecoded, loopTotal, streamChunkFrames)
                        if (loopDecoded == prev) break
                        if (isStale(gen)) return
                        if (loopDecoded > loopCursor) {
                            val slice = copySlice(fullLoop, loopCursor.toLong(), loopDecoded - loopCursor)
                            loopCursor = loopDecoded
                            if (!started) startPlayback(listOf(slice)) else enqueueOneShot(slice)
                        }
                    }
                    if (isStale(gen)) return
                    check(loopDecoded > 0) { "empty music clip" }
                    fullLoop.frameLength = loopDecoded.toUInt()
                    if (!started) startPlayback(emptyList(), loopBuffer = fullLoop) else enqueueLoop(fullLoop)
                }

                // Decode intro after playback is running so the LRU entry is complete for future switches from t=0.
                if (introFile != null && fullIntro != null) {
                    while (introDecoded < introTotal && !isStale(gen)) {
                        val prev = introDecoded
                        introDecoded = readChunk(introFile, fullIntro, introDecoded, introTotal, streamChunkFrames)
                        if (introDecoded == prev) break
                    }
                    if (isStale(gen)) return
                    fullIntro.frameLength = introDecoded.toUInt()
                }
            }

            if (isStale(gen)) return
            val readyIntro = fullIntro?.takeIf { it.frameLength > 0u }
            val readyStamp = stamp ?: currentStamp(clip)
            if (readyStamp != null) {
                putCached(id, DecodedClip(fullLoop, readyIntro, readyStamp), startCacheEpoch)
            }
        } catch (error: Throwable) {
            if (!isStale(gen)) {
                dispatch_async(nodeQueue) { failIfCurrent(gen, clip, error) }
            }
        }
    }

    internal data class ClipId(val loop: Path, val intro: Path?)

    internal data class ClipStamp(
        val loopSize: Long,
        val loopModified: Long,
        val introSize: Long,
        val introModified: Long,
    )

    internal class DecodedClip(
        val loop: AVAudioPCMBuffer,
        val intro: AVAudioPCMBuffer?,
        val stamp: ClipStamp,
    )

    internal class LruCache<K, V>(private val capacity: Int) {
        private val entries = LinkedHashMap<K, V>()

        val size: Int get() = entries.size

        fun get(key: K): V? {
            val value = entries.remove(key) ?: return null
            entries[key] = value
            return value
        }

        fun put(key: K, value: V): V? {
            if (capacity <= 0) return null
            entries.remove(key)
            entries[key] = value
            if (entries.size > capacity) {
                val eldest = entries.keys.first()
                return entries.remove(eldest)
            }
            return null
        }

        fun remove(key: K): V? = entries.remove(key)

        fun clear() = entries.clear()
    }

    internal class Prepared(clip: SteadyMusicClip, position: SteadyMusicPosition? = null) {
        private val loop = decodeAll(clip.loop)
        private val head: AVAudioPCMBuffer?

        init {
            val intro = clip.intro?.let { runCatching { decodeAll(it) }.getOrNull() }
            val offset = position ?: SteadyMusicPosition.at(
                steadyClockMillis() - clip.songStartedAt, PkApiCore.SAMPLE_RATE,
                intro?.frameLength?.toLong() ?: 0L, loop.frameLength.toLong(),
            )
            head = if (offset.insideIntro && intro != null) {
                sliceOrWhole(intro, offset.frame)
            } else if (offset.frame > 0L) {
                sliceOrWhole(loop, offset.frame)
            } else null
        }

        fun play(node: AVAudioPlayerNode) {
            head?.let { node.scheduleBuffer(it, completionHandler = null) }
            node.scheduleBuffer(loop, atTime = null, options = AVAudioPlayerNodeBufferLoops, completionHandler = null)
            node.play()
        }
    }

    companion object {
        const val DEFAULT_CACHE_CAPACITY = 4
        /** ~0.5 s at 48 kHz: fast first-play decode budget on a cache miss before node.play(). */
        const val FIRST_CHUNK_FRAMES = 24_000
        /** ~1.0 s at 48 kHz: incremental decode slice size so rapid switches cancel promptly. */
        const val STREAM_CHUNK_FRAMES = 48_000

        private fun currentStamp(clip: SteadyMusicClip): ClipStamp? {
            val loopMeta = FileSystem.SYSTEM.metadataOrNull(clip.loop)
            if (loopMeta == null || !loopMeta.isRegularFile) return null
            val introMeta = clip.intro?.let { FileSystem.SYSTEM.metadataOrNull(it) }
            return ClipStamp(
                loopSize = loopMeta.size ?: 0L,
                loopModified = loopMeta.lastModifiedAtMillis ?: 0L,
                introSize = introMeta?.size ?: 0L,
                introModified = introMeta?.lastModifiedAtMillis ?: 0L,
            )
        }

        private fun openAudioFile(path: Path): AVAudioFile {
            val file = AVAudioFile(
                forReading = NSURL.fileURLWithPath(path.toString()),
                commonFormat = AVAudioPCMFormatFloat32,
                interleaved = false,
                error = null,
            )
            val format = file.processingFormat
            val maximum = PkApiCore.SAMPLE_RATE.toLong() * FfMusicCache.CAPTURE_SECONDS
            check(file.length in 1L..maximum && format.sampleRate == PkApiCore.SAMPLE_RATE.toDouble() && format.channelCount == 2u) {
                "music clip format doesn't match the game audio engine"
            }
            return file
        }

        private fun decodeAll(path: Path): AVAudioPCMBuffer {
            val file = openAudioFile(path)
            // AVAudioFile cannot seek to arbitrary offsets in FLAC, so keep seeking in decoded samples.
            val pcm = AVAudioPCMBuffer(file.processingFormat, frameCapacity = file.length.toUInt())
            check(file.readIntoBuffer(pcm, error = null) && pcm.frameLength > 0u) { "empty music clip" }
            return pcm
        }

        private fun copyFrames(
            source: AVAudioPCMBuffer,
            sourceOffset: Long,
            dest: AVAudioPCMBuffer,
            destOffset: Long,
            frameCount: Int,
        ) {
            if (frameCount <= 0) return
            val input = checkNotNull(source.floatChannelData)
            val output = checkNotNull(dest.floatChannelData)
            val bytes = frameCount.toULong() * sizeOf<FloatVar>().toULong()
            repeat(source.format.channelCount.toInt()) { channel ->
                memcpy(
                    checkNotNull(output[channel]) + destOffset,
                    checkNotNull(input[channel]) + sourceOffset,
                    bytes,
                )
            }
        }

        private fun copySlice(source: AVAudioPCMBuffer, from: Long, count: Int): AVAudioPCMBuffer {
            val result = AVAudioPCMBuffer(source.format, frameCapacity = count.toUInt())
            copyFrames(source, from, result, 0L, count)
            result.frameLength = count.toUInt()
            return result
        }

        private fun sliceOrWhole(source: AVAudioPCMBuffer, from: Long): AVAudioPCMBuffer? {
            if (from <= 0L) return source
            val count = (source.frameLength.toLong() - from).toInt()
            if (count <= 0) return null
            return copySlice(source, from, count)
        }
    }
}

fun steadyClockMillis(): Long = (CACurrentMediaTime() * 1000.0).toLong()
