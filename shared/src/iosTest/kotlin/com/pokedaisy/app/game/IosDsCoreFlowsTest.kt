package com.pokedaisy.app.game

import com.pokedaisy.app.NdsBattleTaps
import com.pokedaisy.app.companion.data.CoreKey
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
}
