package com.pokedaisy.app.game

import com.pokedaisy.app.DsFieldStateTracker
import com.pokedaisy.app.GbaControls
import com.pokedaisy.app.Hotkeys
import com.pokedaisy.app.NdsBattleTaps
import com.pokedaisy.app.companion.data.BATTLE_INPUT_ACTION_SELECT
import com.pokedaisy.app.companion.data.CoreKey
import com.pokedaisy.app.companion.data.GameField
import com.pokedaisy.app.companion.data.KeyCodes
import okio.FileSystem
import okio.SYSTEM
import platform.GameController.*
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** iOS core-layer tests for DS frame snapshot capture, battle-tap layout routing, and GameViewController DS flows. */
class IosDsCoreFlowsTest {
    @Test
    fun frameBufferSnapshotSurvivesConsumeAndClearsOnReset() {
        val fb = IosFrameBuffer()
        assertNull(fb.snapshotLatestCpuFrame())

        val frame1 = ByteArray(256 * 192 * 4) { 0x2A }
        assertTrue(fb.publishCpuBytes(frame1, logicalW = 256, logicalH = 192))
        val snap1 = assertNotNull(fb.snapshotLatestCpuFrame())
        assertEquals(256, snap1.width)
        assertEquals(192, snap1.height)
        assertEquals(0x2A.toByte(), snap1.pixels[0])

        // Consume into presentSlot: snapshot still returns the presented CPU frame.
        assertTrue(fb.consumeCpu { _, lw, lh, _, _, _ -> lw == 256 && lh == 192 })
        val snapPresented = assertNotNull(fb.snapshotLatestCpuFrame())
        assertEquals(256, snapPresented.width)
        assertEquals(0x2A.toByte(), snapPresented.pixels[0])

        // Publish a newer frame into readySlot: snapshot returns the newer ready frame before present.
        val frame2 = ByteArray(320 * 192 * 4) { 0x6B }
        assertTrue(fb.publishCpuBytes(frame2, logicalW = 320, logicalH = 192))
        val snap2 = assertNotNull(fb.snapshotLatestCpuFrame())
        assertEquals(320, snap2.width)
        assertEquals(192, snap2.height)
        assertEquals(0x6B.toByte(), snap2.pixels[0])

        // Clear both slots -> snapshot returns null.
        fb.clearReady()
        fb.clearPresented()
        assertNull(fb.snapshotLatestCpuFrame())
    }

    @Test
    fun gameViewControllerInitializesDsFlowsAndUpdatesNdsBattleTapsLayout() {
        val gvc = GameViewController("/Documents/roms/Black2.nds", null)
        assertFalse(gvc.dsTouchWanted.value)
        assertFalse(gvc.dsMenuScreen.value)
        assertFalse(gvc.dsMenuApp.value)
        assertTrue(gvc.dsWideScene.value)
        assertFalse(gvc.dsDark.value)
        assertFalse(gvc.dsTouchBlank.value)
        assertFalse(gvc.dsHolding.value)
        assertFalse(gvc.dsHeld)
        assertFalse(gvc.dsHeldFast)
        assertNull(gvc.captureTopFrameSnapshot())

        gvc.ndsGameCode = "IREO"
        assertEquals(NdsBattleTaps.GEN5, gvc.ndsTaps.layout)
        gvc.ndsGameCode = "IPKE"
        assertEquals(NdsBattleTaps.GEN4, gvc.ndsTaps.layout)
        gvc.ndsGameCode = "CPUE"
        assertEquals(NdsBattleTaps.GEN4, gvc.ndsTaps.layout)

        // dsBattleMenuCaptured toggles cleanly without leaking keys.
        assertFalse(gvc.dsBattleMenuCaptured)
        gvc.dsBattleMenuCaptured = true
        assertTrue(gvc.dsBattleMenuCaptured)
        gvc.dsBattleMenuCaptured = false
        assertFalse(gvc.dsBattleMenuCaptured)
        assertEquals(0, gvc.controllerButtons and CoreKey.A)
        gvc.close()
    }

    @Test
    fun dsBattleMenuAllowsHotkeyChordsWithABAndMasksUnclaimedNavigationFromCore() {
        val pad = assertNotNull(GCController.controllerWithExtendedGamepad().extendedGamepad)
        val input = GameInput(
            pads = { listOf(pad) },
            loadControls = {
                GbaControls.KeyMaps(
                    gba = mapOf(
                        KeyCodes.BUTTON_A to CoreKey.A,
                        KeyCodes.BUTTON_B to CoreKey.B,
                        KeyCodes.BUTTON_SELECT to CoreKey.SELECT,
                        KeyCodes.BUTTON_R2 to 0,
                    ),
                    ds = mapOf(
                        KeyCodes.BUTTON_A to CoreKey.A,
                        KeyCodes.BUTTON_B to CoreKey.B,
                        KeyCodes.BUTTON_SELECT to CoreKey.SELECT,
                        KeyCodes.BUTTON_R2 to 0,
                    ),
                )
            },
        )
        val dir = FileSystem.SYSTEM_TEMPORARY_DIRECTORY / "ds-battle-hotkeys-${Random.nextLong().toULong()}"
        FileSystem.SYSTEM.createDirectories(dir)
        try {
            Hotkeys.setBindingNamed(dir, Hotkeys.Action.SAVE_STATE, listOf("BUTTON_SELECT", "BUTTON_A"))
            Hotkeys.setBindingNamed(dir, Hotkeys.Action.FF_HOLD, listOf("BUTTON_R2"))
            input.setHotkeys(Hotkeys.load(dir).forActions(listOf(Hotkeys.Action.SAVE_STATE, Hotkeys.Action.FF_HOLD)))

            val hotkeysFired = mutableListOf<Hotkeys.Event>()
            val battleBitsSeen = mutableListOf<Int>()
            input.onHotkey = { hotkeysFired += it }
            input.onDsBattleButtons = { battleBitsSeen += it }
            input.dsBattleMenuCaptured = true

            // Chord containing BUTTON_A (SELECT+A) fires SAVE_STATE without sending A to the DS battle strip or core.
            pad.buttonOptions?.setValue(1f)
            input.poll()
            pad.buttonA.setValue(1f)
            input.poll()
            assertTrue(Hotkeys.Event(Hotkeys.Action.SAVE_STATE, true) in hotkeysFired)
            assertTrue(battleBitsSeen.all { it and CoreKey.A == 0 }, "Chorded A must not trigger DS battle strip")
            assertEquals(0, input.keys() and CoreKey.A, "Chorded A must not leak to core")

            // Release SELECT+A cleanly.
            pad.buttonA.setValue(0f)
            pad.buttonOptions?.setValue(0f)
            input.poll()
            battleBitsSeen.clear()

            // Unclaimed A and D-pad route to DS battle strip and stay masked from core.
            pad.buttonA.setValue(1f)
            pad.dpad.setValueForXAxis(1f, yAxis = 0f)
            input.poll()
            assertEquals(CoreKey.A or CoreKey.RIGHT, battleBitsSeen.last())
            assertEquals(0, input.keys() and (CoreKey.A or CoreKey.RIGHT))

            // Hold FF_HOLD while releasing dsBattleMenuCaptured: FF_HOLD stays active and held A stays quarantined.
            pad.rightTrigger.setValue(1f)
            input.poll()
            assertTrue(Hotkeys.Event(Hotkeys.Action.FF_HOLD, true) in hotkeysFired)
            hotkeysFired.clear()

            input.dsBattleMenuCaptured = false
            input.poll()
            assertTrue(hotkeysFired.none { it.action == Hotkeys.Action.FF_HOLD && !it.pressed }, "Releasing battle strip must not cancel FF_HOLD")
            assertEquals(0, input.keys() and CoreKey.A, "Held A must remain quarantined until released")

            // After physically releasing and pressing A again, core receives A.
            pad.buttonA.setValue(0f)
            pad.dpad.setValueForXAxis(0f, yAxis = 0f)
            input.poll()
            pad.buttonA.setValue(1f)
            input.poll()
            assertEquals(CoreKey.A, input.keys() and CoreKey.A)
        } finally {
            FileSystem.SYSTEM.deleteRecursively(dir)
        }
    }

    @Test
    fun dsTransitionHoldPreservesSmartFfSpeedAndMutesUncappedHoldImmediatelyOnEntry() {
        val gvc = GameViewController("/Documents/roms/HeartGold.nds", null)
        gvc.setNdsActiveForTest(true)
        gvc.dsQuickLoads = true
        gvc.ndsTouchSink = { _, _, _ -> }

        // Establish active DS touch menu flow (2 frames of TOUCH).
        repeat(DsFieldStateTracker.TOUCH_ON_FRAMES) {
            gvc.stepDsFrameStateOnEmuThread(fade = 0, bits = GameField.SCREEN or GameField.TOUCH)
        }
        assertTrue(gvc.dsTouchWanted.value)

        // Case 1: SMART FF on (pre-SMART requested 2.0x, SMART menu clamp 1.0x), FF music SPED_UP (not muted at 2x).
        gvc.frameSpeed = { 1.0 }
        gvc.requestedFrameSpeed = { 2.0 }
        gvc.muteAudioAtSpeed = { false }
        assertEquals(1.0, gvc.effectiveSpeed())

        // Enter fast hold (top + bottom fade): keeps requested 2.0x speed and unmuted FF music!
        gvc.stepDsFrameStateOnEmuThread(fade = 0x0404, bits = GameField.SCREEN or GameField.TOUCH)
        assertTrue(gvc.dsHeld)
        assertTrue(gvc.dsHeldFast)
        assertEquals(2.0, gvc.effectiveSpeed())
        assertFalse(gvc.audioSilent)

        // When FF music policy is OFF (mutes > 1x), audioSilent reflects it.
        gvc.muteAudioAtSpeed = { it > 1.0 }
        assertTrue(gvc.audioSilent)

        // Case 2: FF off (requested 1.0x) during fast hold -> immediately uncapped (0.0) and muted on entry edge.
        gvc.requestedFrameSpeed = { 1.0 }
        gvc.muteAudioAtSpeed = { false }
        assertEquals(0.0, gvc.effectiveSpeed())
        assertTrue(gvc.audioSilent)

        // Case 3: FF off + touch-only fade (Black X menu: dsHeld true, dsHeldFast false) -> keeps 1.0x and sound.
        gvc.dsQuickLoads = false
        gvc.stepDsFrameStateOnEmuThread(fade = 0, bits = GameField.SCREEN or GameField.TOUCH)
        assertFalse(gvc.dsHeld)
        gvc.dsQuickLoads = true
        gvc.stepDsFrameStateOnEmuThread(fade = 0x0400, bits = GameField.SCREEN or GameField.TOUCH)
        assertTrue(gvc.dsHeld)
        assertFalse(gvc.dsHeldFast)
        assertEquals(1.0, gvc.effectiveSpeed())
        assertFalse(gvc.audioSilent)
        gvc.close()
    }

    @Test
    fun dsTransitionHoldImmediatelyLiftsPenOnEmuThreadAndBlocksNdsBattleTaps() {
        val gvc = GameViewController("/Documents/roms/HeartGold.nds", null)
        val touchLog = mutableListOf<Triple<Boolean, Int, Int>>()
        gvc.ndsTouchSink = { down, x, y -> touchLog += Triple(down, x, y) }
        gvc.setNdsActiveForTest(true)
        gvc.dsQuickLoads = true

        // Establish active menu flow and queue a stylus tap via NdsBattleTaps so pen is actively down.
        repeat(DsFieldStateTracker.TOUCH_ON_FRAMES) {
            gvc.stepDsFrameStateOnEmuThread(fade = 0, bits = GameField.SCREEN or GameField.TOUCH)
        }
        gvc.ndsTaps.onState(BATTLE_INPUT_ACTION_SELECT)
        gvc.ndsTaps.selectAction(0)
        gvc.tickNdsTapsOnEmuThread()
        assertEquals(Triple(true, 128, 90), touchLog.last())
        assertTrue(gvc.ndsTaps.busy)

        // Hold entry on the emu thread must immediately lift native pen, freeze bottom buffer, and cancel NdsBattleTaps.
        touchLog.clear()
        gvc.stepDsFrameStateOnEmuThread(fade = 0x0404, bits = GameField.SCREEN or GameField.TOUCH)
        assertTrue(gvc.dsHeld)
        assertTrue(gvc.ndsBottomBuffer.held)
        assertFalse(gvc.ndsTaps.busy)
        assertTrue(Triple(false, 0, 0) in touchLog, "Hold entry must immediately send pen-up on emu thread")

        // Attempting to re-queue and tick NdsBattleTaps while held must NOT assert touch.
        touchLog.clear()
        gvc.ndsTaps.onState(BATTLE_INPUT_ACTION_SELECT)
        gvc.ndsTaps.selectAction(1)
        repeat(5) { gvc.tickNdsTapsOnEmuThread() }
        assertTrue(touchLog.isEmpty(), "NdsBattleTaps must not reassert touch while transition hold is active")
        gvc.close()
    }
}
