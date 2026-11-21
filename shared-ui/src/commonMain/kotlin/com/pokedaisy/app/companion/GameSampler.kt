package com.pokedaisy.app.companion

import com.pokedaisy.app.companion.data.*
import kotlinx.atomicfu.atomic
import kotlinx.coroutines.*

/** Captures on [game] (the emulator thread between frames), decodes one immutable RAM image at a time on [worker],
 * then delivers to [deliver] (UI/main thread or [game]). A burst of requests is coalesced into one follow-up;
 * closing discards pending delivery. */
class GameSampler(
    private val prepare: () -> (() -> SnapshotView?)?,
    private val current: () -> Boolean,
    private val game: CoroutineDispatcher,
    private val after: (SnapshotView) -> Unit,
    private val asynchronous: Boolean = true,
    worker: CoroutineDispatcher = Dispatchers.Default,
    private val deliver: CoroutineDispatcher = game,
) {
    private val scope = CoroutineScope(SupervisorJob() + worker)
    private val closed = atomic(false)
    private val dispatchQueued = atomic(false)
    private val reading = atomic(false)
    private val again = atomic(false)
    private var timer: Job? = null

    /** Safe from any thread (UI, timer, or emulator thread). Coalesces pending dispatches onto [game]. */
    fun requestOnGame() {
        if (closed.value) return
        if (!dispatchQueued.compareAndSet(false, true)) return
        scope.launch(game) {
            dispatchQueued.value = false
            request()
        }
    }

    fun request() {
        if (closed.value || !current()) return
        if (!reading.compareAndSet(false, true)) { again.value = true; return }
        val work = runCatching(prepare).onFailure { Logs.i("sample capture failed: $it") }.getOrNull()
        if (work == null) { reading.value = false; return }
        fun decode(): SnapshotView? = try {
            if (closed.value) null else work()
        } catch (t: Throwable) {
            Logs.i("sample failed: $t"); null
        }
        if (!asynchronous) {
            val value = decode()
            if (deliver === game) {
                finish(value)
            } else {
                var scheduled = false
                try {
                    scope.launch(deliver) { finish(value) }
                    scheduled = true
                } finally {
                    if (!scheduled) reading.value = false
                }
            }
        } else {
            var scheduled = false
            try {
                scope.launch {
                    val value = decode()
                    if (closed.value) {
                        reading.value = false
                        return@launch
                    }
                    var delivered = false
                    try {
                        scope.launch(deliver) { finish(value) }
                        delivered = true
                    } finally {
                        if (!delivered) reading.value = false
                    }
                }
                scheduled = true
            } finally {
                if (!scheduled) reading.value = false
            }
        }
    }

    private fun finish(value: SnapshotView?) {
        val runAgain = try {
            if (closed.value || !current()) false
            else {
                value?.let(after)
                again.getAndSet(false)
            }
        } finally {
            reading.value = false
        }
        if (runAgain && !closed.value) {
            if (deliver === game) request() else requestOnGame()
        }
    }

    /** Hosts with a frame-based cadence call [request] themselves; iOS uses this foreground-safe timer. */
    fun startPeriodic(millis: Long) {
        require(millis > 0)
        timer?.cancel()
        timer = scope.launch {
            while (isActive) { delay(millis); requestOnGame() }
        }
    }

    fun close() { closed.value = true; timer?.cancel(); scope.cancel() }

    companion object {
        fun forGame(
            telemetry: TelemetryStore,
            gameBoy: Boolean,
            nds: Boolean = false,
            game: CoroutineDispatcher,
            current: () -> Boolean,
            after: (SnapshotView) -> Unit,
            deliver: CoroutineDispatcher = game,
        ): GameSampler {
            val buffers = if (gameBoy) null else RamSnapshot.Buffers(nds)
            return GameSampler(prepare = {
                if (gameBoy) { { telemetry.refresh() } }
                else RamSnapshot.capture(buffers!!)?.let(telemetry::deferredRefresh)
            }, current, game, after, asynchronous = !gameBoy, deliver = deliver)
        }
    }
}
