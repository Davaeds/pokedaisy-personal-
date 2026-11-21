@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.pokedaisy.app.game

import com.pokedaisy.app.core.PkApiCore
import com.pokedaisy.app.game.GameSession.FrameWork
import kotlinx.atomicfu.atomic
import kotlinx.atomicfu.locks.SynchronizedObject
import kotlinx.atomicfu.locks.synchronized
import kotlinx.cinterop.toKString
import platform.Foundation.NSThread
import platform.MetalKit.MTKView
import platform.posix.getenv
import platform.posix.unlink
import kotlin.test.*

class GameViewControllerTest {
    @Test fun nativeFramesResumeAfterHoldPauseAndRewindOnDedicatedEmuThread() {
        val dir = assertNotNull(getenv("PK_DIAGNOSTIC_DIR")?.toKString()).trimEnd('/')
        val path = "$dir/view-controller-resume.ss"
        val save = "$dir/view-controller-resume.sav"
        unlink(path)
        unlink(save)
        val controller = GameViewController("$dir/diagnostic.gb", save) { error("Diagnostic ROM failed to open") }
        val session = GameSession(PkApiCore, PkApiCore::callSafe) { _, e -> throw e }
        val lock = SynchronizedObject()
        val events = mutableListOf<String>()
        val passes = mutableListOf<FrameWork>()
        val threads = mutableSetOf<NSThread>()
        var sawMainThreadOnCore = false
        val runningFrames = atomic(0)
        val suspends = atomic(0)
        val held = atomic(true)
        var coreStartedThread: NSThread? = null
        var coreStoppedThread: NSThread? = null

        fun recordThread() {
            val current = NSThread.currentThread
            synchronized(lock) {
                threads += current
                if (NSThread.isMainThread) sawMainThreadOnCore = true
            }
        }
        fun addEvent(event: String) = synchronized(lock) { events += event }
        fun snapshotEvents() = synchronized(lock) { events.toList() }
        fun snapshotPasses() = synchronized(lock) { passes.toList() }

        controller.speed = 0.0
        controller.rewindEnabled = true
        controller.onCoreStarted = {
            recordThread()
            coreStartedThread = NSThread.currentThread
            // Re-entrant withState from the emulator thread must run inline without deadlocking.
            assertTrue(controller.withState {
                recordThread()
                true
            })
        }
        controller.beforeCoreStop = {
            recordThread()
            coreStoppedThread = NSThread.currentThread
        }
        controller.frameGate = { keys ->
            recordThread()
            keys.takeUnless { held.value }
        }
        controller.beforeFrame = { work ->
            recordThread()
            synchronized(lock) { passes += work }
            session.servicePending(work, gba = false, gbOnField = { true })
        }
        controller.afterFrame = {
            recordThread()
            runningFrames.incrementAndGet()
        }
        controller.onForeground = {
            assertTrue(NSThread.isMainThread)
            addEvent("foreground")
        }
        controller.beforeSuspend = {
            assertTrue(NSThread.isMainThread)
            assertFalse(controller.playingForward)
            suspends.incrementAndGet()
            controller.withState {
                recordThread()
                assertTrue(controller.isEmuThread)
                PkApiCore.saveState(path)
            }
        }

        try {
            controller.loadViewIfNeeded()
            assertTrue(controller.isRunning)
            assertTrue(controller.awaitStarted(), "Emulator thread did not finish startup")
            val view = controller.view as MTKView
            val delegate = assertNotNull(view.delegate)
            fun refreshAndWait() {
                assertTrue(NSThread.isMainThread)
                delegate.drawInMTKView(view)
                assertTrue(controller.awaitVsync(), "Emulator thread did not process vsync")
            }

            session.postForward { addEvent("forward patch") }
            session.post { addEvent("held callback") }
            session.requestField(false, delayFrames = 1) { _, _ -> addEvent("field job") }

            repeat(3) { refreshAndWait() }
            assertEquals(List(3) { FrameWork.HELD }, snapshotPasses())
            assertEquals(listOf("held callback"), snapshotEvents())
            assertEquals(0, runningFrames.value)

            assertTrue(controller.pause())
            assertTrue(view.paused)
            assertEquals(1, suspends.value)
            delegate.drawInMTKView(view)
            assertEquals(3, snapshotPasses().size)
            assertEquals(0, runningFrames.value)

            // Thumbnail capture while paused still runs safely on the emulator thread.
            val pausedThumb = controller.captureThumbnail()
            assertNotNull(pausedThumb)
            assertTrue(pausedThumb.isNotEmpty())

            held.value = false
            controller.speed = 1.0
            controller.resume()
            assertFalse(view.paused)
            refreshAndWait()
            assertEquals(FrameWork.ADVANCING, snapshotPasses().last())
            assertEquals(listOf("held callback", "foreground", "forward patch"), snapshotEvents())
            assertEquals(1, runningFrames.value)
            assertTrue(controller.stagedFrameCount >= 1L)

            controller.speed = 0.0
            refreshAndWait()
            assertEquals("field job", snapshotEvents().last())
            assertTrue(runningFrames.value > 1)

            // Synchronous state save/load transactions and runBetweenFrames while running execute on the emu thread.
            var saveRan = false
            var saveResult = false
            val saveTxOk = controller.withState {
                saveRan = true
                recordThread()
                assertTrue(controller.isEmuThread)
                PkApiCore.saveState(path).also { saveResult = it }
            }
            assertTrue(saveTxOk, "save withState failed: saveRan=$saveRan saveResult=$saveResult isRunning=${controller.isRunning}")
            refreshAndWait()
            var loadRan = false
            var loadResult = false
            val loadTxOk = controller.withState {
                loadRan = true
                recordThread()
                assertTrue(controller.isEmuThread)
                PkApiCore.loadState(path).also { loadResult = it }
            }
            assertTrue(loadTxOk, "load withState failed: loadRan=$loadRan loadResult=$loadResult isRunning=${controller.isRunning}")
            assertTrue(controller.runBetweenFrames(2_000L) {
                recordThread()
                assertTrue(controller.isEmuThread)
            })

            session.postForward { addEvent("after rewind") }
            session.post { addEvent("rewind callback") }
            assertTrue(controller.canRewind)
            controller.rewindHold.update(RewindHold.Source.TOUCH, true)
            controller.applyRewindHold()
            refreshAndWait()
            assertEquals(FrameWork.REWINDING, snapshotPasses().last())
            assertEquals("rewind callback", snapshotEvents().last())
            assertFalse(controller.playingForward)

            controller.rewindHold.update(RewindHold.Source.TOUCH, false)
            controller.applyRewindHold()
            refreshAndWait()
            assertTrue(controller.playingForward)
            assertEquals(FrameWork.ADVANCING, snapshotPasses().last())
            assertEquals("after rewind", snapshotEvents().last())

            controller.close()
            assertEquals(2, suspends.value)
            assertFalse(controller.isRunning)
            assertNull(PkApiCore.readBytes(0xC000, 1))
            val framesAtClose = runningFrames.value
            delegate.drawInMTKView(view)
            assertEquals(framesAtClose, runningFrames.value)

            // Every core lifecycle, frame, and state callback ran on the exact same dedicated non-main thread.
            assertFalse(sawMainThreadOnCore, "Core callback unexpectedly ran on the main thread")
            assertNotNull(coreStartedThread)
            assertEquals(coreStartedThread, coreStoppedThread)
            assertEquals(setOf(coreStartedThread), synchronized(lock) { threads.toSet() })
        } finally {
            controller.close()
            session.close()
            unlink(path)
            unlink(save)
        }
    }
}
