package com.pokedaisy.app.companion.data

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * Explorers of Sky's reader over the headless new game (Shinx "Daisy", partner Chikorita, team "Poképals"): `pmd_sky` is the
 * save booted in front of the guild, `pmd_sky_dungeon` Beach Cave B2F with the leader on the stairs (both READMEs say how).
 */
class PmdSkyTest {
    private var before = GameKind.FIRERED

    @Before fun setUp() { before = activeGame; activeGame = GameKind.PMD_SKY }
    @After fun tearDown() { activeGame = before }

    @Test fun townTeamAndTeamInfo() {
        val t = readPmdSkyTelemetry(FixtureMemoryReader.load("pmd_sky"))
        val pmd = t.pmd!!
        assertEquals(listOf("Daisy", "Chikorita"), t.party.map { it.nickname })
        // Chikorita is the female form: the game's id 752, its species' name.
        assertEquals(listOf(438, 752), t.party.map { it.species })
        assertEquals(listOf("Shinx", "Chikorita"), t.party.map { speciesName(it.species) })
        assertEquals(listOf(5, 5), t.party.map { it.level })
        assertEquals(listOf("Tackle", "Leer", "Quick Attack"), t.party[0].moves.filter { it != 0 }.map { lookupMove(it).name })
        assertEquals(listOf("Tackle", "Growl"), t.party[1].moves.filter { it != 0 }.map { lookupMove(it).name })
        assertEquals(30, pmdMovePp(t.party[0].moves[0]))
        assertEquals("Poképals", pmd.teamName)
        assertTrue(!pmd.inDungeon)
        assertNull(t.mapSecName)
        assertEquals(703L * 60, t.frameCounter)
        assertTrue(t.items.isEmpty())
    }

    @Test fun dungeonFloorExplorersAndStairs() {
        val t = readPmdSkyTelemetry(FixtureMemoryReader.load("pmd_sky_dungeon"))
        val pmd = t.pmd!!
        assertTrue(pmd.inDungeon)
        assertEquals("Beach Cave B2F", t.mapSecName)
        assertEquals(listOf("Daisy", "Chikorita"), t.party.map { it.nickname })
        assertEquals(listOf("Shinx", "Chikorita"), t.party.map { speciesName(it.species) })
        // The leader walked onto the stairs: they're the leader's tile.
        assertEquals(pmd.leader, pmd.stairs)
        assertEquals(2, pmd.team.size)
        assertTrue(pmd.bellies.all { (now, max) -> max == 100 && now in 1..100 })
        // The floor's map: what the team has walked by, the stairs' tile among it.
        val map = pmd.map!!
        val (sx, sy) = pmd.stairs!!
        assertEquals(PMD_TILE_FLOOR, map[sy * PmdRed.MAP_W + sx])
        assertTrue(map.count { it == PMD_TILE_FLOOR } in 20..800)
    }

    @Test fun skyTablesFromTheCart() {
        assertEquals("Shinx", speciesNamesPmdSky[438])
        assertEquals(403, nationalDexPmdSky[438])
        assertEquals(SpeciesTypes(13, 13), speciesTypeDataPmdSky[438])   // Electric
        assertEquals("Beach Cave", dungeonNamesPmdSky[1])
        assertEquals("Iron Tail", moveDataPmdSky[1]?.name)
    }
}

/** Explorers of Sky's portraits rebuilt from the cart ([PmdArt]); skipped without the ROM. */
class PmdSkyArtTest {
    private val rom = java.io.File(java.io.File(RETAIL_ROM_DIR).parentFile, "nds/Pokemon Mystery Dungeon - Explorers of Sky (USA).nds")

    @Test fun portraitsFromTheCart() {
        org.junit.Assume.assumeTrue("no Explorers of Sky ROM at $rom", rom.isFile)
        val dir = okio.FileSystem.SYSTEM_TEMPORARY_DIRECTORY / "pmd-sky-art-test-${System.nanoTime()}"
        try {
            val wrote = PmdArt.extractSkyTo(okio.Path.Companion.run { rom.absolutePath.toPath() }, dir)
            // Nearly every species has a face in Sky (Red had 73).
            assertTrue("only ${wrote.size} portraits", wrote.size > 500)
            assertTrue(wrote.any { it.endsWith("/438.png") })
        } finally {
            okio.FileSystem.SYSTEM.deleteRecursively(dir)
        }
    }
}
