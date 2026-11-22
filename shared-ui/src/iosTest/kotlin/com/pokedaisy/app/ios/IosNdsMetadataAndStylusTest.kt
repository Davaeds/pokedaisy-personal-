package com.pokedaisy.app.ios

import com.pokedaisy.app.GbaControls
import com.pokedaisy.app.companion.FfMusicMode
import com.pokedaisy.app.companion.data.RomCategory
import com.pokedaisy.app.companion.data.RomIdentityReader
import okio.FileSystem
import okio.Path.Companion.toPath
import okio.SYSTEM
import platform.Foundation.NSTemporaryDirectory
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class IosNdsMetadataAndStylusTest {
    private fun syntheticNdsHeader(title: String = "POKEMON PL", code: String = "CPUE", revision: Int = 1): ByteArray {
        val bytes = ByteArray(0x200)
        title.encodeToByteArray().copyInto(bytes, 0x00)
        code.encodeToByteArray().copyInto(bytes, 0x0C)
        bytes[0x1E] = revision.toByte()
        bytes[0x15C] = 0x56.toByte()
        bytes[0x15D] = 0xCF.toByte()
        return bytes
    }

    private fun syntheticGbHeader(): ByteArray {
        val bytes = ByteArray(0x200)
        byteArrayOf(0xCE.toByte(), 0xED.toByte(), 0x66, 0x66).copyInto(bytes, 0x104)
        "POKEMON YELLOW".encodeToByteArray().copyInto(bytes, 0x134)
        return bytes
    }

    @Test
    fun ndsCategoryAndPlatformClassificationNeverTreatNdsAsGameBoy() {
        assertEquals(RomCategory.NDS, iosRomCategory("/Documents/roms/Pokemon Platinum.nds"))
        assertEquals(RomCategory.NDS, iosRomCategory("/Documents/roms/HEARTGOLD.NDS"))
        assertEquals(RomCategory.GBA, iosRomCategory("/Documents/roms/Emerald.gba"))
        assertEquals(RomCategory.GB, iosRomCategory("/Documents/roms/Yellow.gb"))
        assertEquals(RomCategory.GBC, iosRomCategory("/Documents/roms/Crystal.gbc"))

        val tmp = NSTemporaryDirectory().trimEnd('/').toPath()
        val ndsPath = tmp / "test-detect-platinum.nds"
        val gbPath = tmp / "test-detect-yellow.gb"
        val gbaPath = tmp / "test-detect-emerald.gba"
        try {
            FileSystem.SYSTEM.write(ndsPath) { write(syntheticNdsHeader()) }
            FileSystem.SYSTEM.write(gbPath) { write(syntheticGbHeader()) }
            FileSystem.SYSTEM.write(gbaPath) { write(ByteArray(0x200)) }

            assertEquals(IosRomPlatform.NDS, detectIosRomPlatform(ndsPath))
            assertEquals(IosRomPlatform.GB, detectIosRomPlatform(gbPath))
            assertEquals(IosRomPlatform.GBA, detectIosRomPlatform(gbaPath))

            val reader = RomIdentityReader.forPath(ndsPath)
            assertTrue(reader.isNds())
            assertFalse(reader.isGameBoy())
            assertEquals("POKEMON PL", reader.ndsHeaderTitle())
            assertEquals("CPUE", reader.ndsGameCode())
            assertEquals(1, reader.ndsRevision())
            assertEquals("CPUE" to 1, reader.header(nds = true))
        } finally {
            FileSystem.SYSTEM.delete(ndsPath, mustExist = false)
            FileSystem.SYSTEM.delete(gbPath, mustExist = false)
            FileSystem.SYSTEM.delete(gbaPath, mustExist = false)
        }
    }

    @Test
    fun iosGameInfoReadsNdsHeaderCodeRevisionAndBaseGame() {
        val tmp = NSTemporaryDirectory().trimEnd('/').toPath()
        val ndsPath = tmp / "test-info-platinum.nds"
        try {
            FileSystem.SYSTEM.write(ndsPath) { write(syntheticNdsHeader("POKEMON PL", "CPUE", 1)) }
            val info = readIosGameInfo(ndsPath.toString(), "Platinum", recent = 1)
            val gameRows = info.sections[0].rows.toMap()
            val romRows = info.sections[1].rows.toMap()
            assertEquals("Platinum", gameRows["NAME"])
            assertEquals("Pokémon Platinum", gameRows["GAME"])
            assertEquals("POKEMON PL", romRows["HEADER TITLE"])
            assertEquals("CPUE", romRows["GAME CODE"])
            assertEquals("1", romRows["REVISION"])
        } finally {
            FileSystem.SYSTEM.delete(ndsPath, mustExist = false)
        }
    }

    @Test
    fun stylusCoordinateMappingHandlesExactFitPillarboxLetterboxAndStretch() {
        // Exact 2x 4:3 box (512x384): corners and center map accurately, outside returns null.
        assertEquals(0 to 0, mapStylusToDs(0f, 0f, 512f, 384f))
        assertEquals(128 to 96, mapStylusToDs(256f, 192f, 512f, 384f))
        assertEquals(255 to 191, mapStylusToDs(511.9f, 383.9f, 512f, 384f))
        assertNull(mapStylusToDs(-0.1f, 10f, 512f, 384f))
        assertNull(mapStylusToDs(512f, 10f, 512f, 384f))
        assertNull(mapStylusToDs(10f, 384f, 512f, 384f))

        // Pillarboxed wide container (800x384): picture sits at x=[144, 656).
        val wideRect = dsBottomRect(800f, 384f)
        assertEquals(144f, wideRect.left)
        assertEquals(656f, wideRect.right)
        assertNull(mapStylusToDs(143.9f, 100f, 800f, 384f))
        assertEquals(0 to 0, mapStylusToDs(144f, 0f, 800f, 384f))
        assertEquals(255 to 191, mapStylusToDs(655.9f, 383.9f, 800f, 384f))
        assertNull(mapStylusToDs(656f, 100f, 800f, 384f))

        // Letterboxed tall container (512x600): top-aligned vs vertically centered.
        assertEquals(0 to 0, mapStylusToDs(0f, 0f, 512f, 600f, centerVertically = false))
        assertNull(mapStylusToDs(100f, 384f, 512f, 600f, centerVertically = false))
        assertNull(mapStylusToDs(100f, 107.9f, 512f, 600f, centerVertically = true))
        assertEquals(0 to 0, mapStylusToDs(0f, 108f, 512f, 600f, centerVertically = true))
        assertEquals(255 to 191, mapStylusToDs(511.9f, 491.9f, 512f, 600f, centerVertically = true))
        assertNull(mapStylusToDs(100f, 492f, 512f, 600f, centerVertically = true))

        // Stretched container fills all pixels.
        assertEquals(0 to 0, mapStylusToDs(0f, 0f, 800f, 600f, stretch = true))
        assertEquals(128 to 96, mapStylusToDs(400f, 300f, 800f, 600f, stretch = true))
        assertEquals(255 to 191, mapStylusToDs(799.9f, 599.9f, 800f, 600f, stretch = true))
    }

    @Test
    fun companionSettingsAndSkinsConfigureDsGroupRewindAndFfMusicModes() {
        val librarySettings = IosCompanionSettings(
            romPath = null, romCode = null, game = null,
            onClose = {}, onRestart = {}, onDisableResume = { true },
            onEditTouch = {}, readTouchStage = { null }, nds = false,
        )
        assertNull(librarySettings.buttonGroup)
        assertTrue(librarySettings.rewindSupported)

        val dsSettings = IosCompanionSettings(
            romPath = "/Documents/roms/Platinum.nds", romCode = "CPUE",
            game = com.pokedaisy.app.game.GameViewController("/Documents/roms/Platinum.nds", null),
            onClose = {}, onRestart = {}, onDisableResume = { true },
            onEditTouch = {}, readTouchStage = { null }, nds = true,
        )
        assertEquals(GbaControls.Group.DS, dsSettings.buttonGroup)
        assertFalse(dsSettings.rewindSupported)
        assertFalse(FfMusicMode.STEADY in dsSettings.ffMusicModes)
        assertTrue(FfMusicMode.SPED_UP in dsSettings.ffMusicModes)
        assertTrue(FfMusicMode.OFF in dsSettings.ffMusicModes)
        assertNull(IosTouchSkins.selected(gameBoy = false, ds = true))
    }
}
