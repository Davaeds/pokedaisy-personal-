@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.pokedaisy.app.ios

import com.pokedaisy.app.FfMusicCache
import com.pokedaisy.app.MusicRenderHost
import com.pokedaisy.app.RenderedGameSound
import com.pokedaisy.app.SongRenderer
import com.pokedaisy.app.SteadyMusic
import com.pokedaisy.app.SteadyMusicSource
import com.pokedaisy.app.companion.FfMusicMode
import com.pokedaisy.app.companion.data.InProcessReader
import com.pokedaisy.app.companion.data.Logs
import com.pokedaisy.app.companion.data.RomIdentityReader
import com.pokedaisy.app.core.openSoundRenderCore
import com.pokedaisy.app.game.GameViewController
import com.pokedaisy.app.game.steadyClockMillis
import kotlinx.atomicfu.atomic
import kotlinx.atomicfu.locks.SynchronizedObject
import kotlinx.atomicfu.locks.synchronized
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okio.Path
import okio.Path.Companion.toPath
import platform.Foundation.NSCachesDirectory
import platform.Foundation.NSFileManager
import platform.Foundation.NSFileSystemFreeSize
import platform.Foundation.NSNumber
import platform.Foundation.NSSearchPathForDirectoriesInDomains
import platform.Foundation.NSTemporaryDirectory
import platform.Foundation.NSUserDomainMask
import kotlin.concurrent.Volatile

/** Retires the worker with its game and supplies iOS storage and the native player's song observations. */
internal class IosSteadyMusic(
    private val game: GameViewController, private val rom: Path, private val crc: String, private val gba: Boolean,
    private val click: RenderedGameSound,
) {
    private class Active(val owner: SteadyMusic, val worker: SongRenderer, val source: SteadyMusicSource)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val lock = SynchronizedObject()
    private val initialized = atomic(false)
    @Volatile private var active: Active? = null
    @Volatile private var closed = false
    private val needsClick = gba && !click.hasOwn
    private var pauseStarted: Long? = null

    /** Emulator thread, after each frame. */
    fun frame(mode: FfMusicMode, wantsFf: Boolean, clickOn: Boolean) {
        if (closed) return
        val steady = mode == FfMusicMode.STEADY
        if ((steady || clickOn && needsClick) && initialized.compareAndSet(false, true)) {
            scope.launch {
                val prepared = withContext(Dispatchers.IO) {
                    runCatching { prepare(steady) }.onFailure { Logs.i("FF music: ${it.message}") }.getOrNull()
                }
                if (prepared == null) return@launch
                val started = synchronized(lock) {
                    if (closed) false else {
                        prepared.worker.start()
                        active = prepared
                        true
                    }
                }
                if (!started) prepared.worker.stop()
            }
        }
        val pipe = active ?: return
        val key = if (steady) pipe.source.current(InProcessReader) else null
        synchronized(lock) {
            if (closed || active !== pipe) return
            pipe.owner.observe(key, steady, wantsFf, pipe.worker::request, pipe.worker::willRender)
            game.steadyClip = pipe.owner.clip
            game.steadyAwaiting = pipe.owner.awaitingClip
        }
    }

    /** Main thread, on app resign/become-active. */
    fun pause(paused: Boolean) {
        synchronized(lock) {
            if (closed) return
            val now = steadyClockMillis()
            if (paused) pauseStarted = now else {
                pauseStarted?.let { active?.owner?.holdFor(now - it) }
                pauseStarted = null
            }
        }
    }

    /** Main thread, on game close. */
    fun close() {
        closed = true
        scope.cancel()
        val pipe = synchronized(lock) {
            val current = active
            active = null
            pauseStarted = null
            current
        }
        pipe?.worker?.stop()
        game.steadyClip = null
        game.steadyAwaiting = false
    }

    private fun prepare(prefetch: Boolean): Active? {
        val source = SteadyMusicSource.forCartridge(gba) { RomIdentityReader.forPath(rom).sha1() } ?: return null
        val caches = (NSSearchPathForDirectoriesInDomains(NSCachesDirectory, NSUserDomainMask, true)
            .firstOrNull() as? String ?: NSTemporaryDirectory()).toPath()
        val cache = FfMusicCache(caches / "PokeDaisy", crc, gameBoy = !gba,
            freeBytes = {
                val metadata = NSFileManager.defaultManager.attributesOfFileSystemForPath(caches.toString(), error = null)
                (metadata?.get(NSFileSystemFreeSize) as? NSNumber)?.longLongValue ?: 0L
            }, log = Logs::i)
        val host = MusicRenderHost(::openSoundRenderCore, report = { message, error ->
            Logs.i(if (error == null) message else "$message: ${error.message}")
        })
        val worker = source.renderer(rom, crc, cache, host, click = click, prefetch = prefetch)
        return Active(SteadyMusic(cache, ::steadyClockMillis), worker, source)
    }
}
