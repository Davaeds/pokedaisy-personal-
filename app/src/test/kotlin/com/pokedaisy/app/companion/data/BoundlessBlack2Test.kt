package com.pokedaisy.app.companion.data

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import okio.Path.Companion.toOkioPath

/**
 * Boundless Black 2 v1.0 ([BoundlessBlack2]): Black 2's reader on its RAM (a new game played headless: the
 * boundless_black2* fixtures' READMEs) and its tables read from the cart (skips without the ROM: `-DromDir=`'s ../nds/).
 */
class BoundlessBlack2Test {
    private val nds = File(File(RETAIL_ROM_DIR).parentFile, "nds")
    private val rom = File(nds, "Pokemon Boundless Black 2 (v1.0).nds")

    private fun read(fixture: String): Telemetry {
        activeGame = GameKind.BLACK2
        boundlessBlack2 = true
        romLanguage = 'E'
        romGameCode = ""
        return readGen5Telemetry(FixtureMemoryReader.load(fixture), gen5ConfigFor(GameKind.BLACK2)!!)
    }

    @After
    fun reset() {
        boundlessBlack2 = false
        BoundlessBlack2.data = null
        NdsArt.names = null
        NdsArt.dir = null
    }

    @Test
    fun `the config - Black 2's addresses, no DEX and no Town Map`() {
        boundlessBlack2 = true
        assertEquals(GEN5_BLACK2_BOUNDLESS, gen5ConfigFor(GameKind.BLACK2))
        assertEquals(GEN5_BLACK2.saveControlPtr, GEN5_BLACK2_BOUNDLESS.saveControlPtr)
        assertEquals(GEN5_BLACK2.gameSystemPtr, GEN5_BLACK2_BOUNDLESS.gameSystemPtr)
        assertEquals(GEN5_BLACK2.battle, GEN5_BLACK2_BOUNDLESS.battle)
        assertNull(GEN5_BLACK2_BOUNDLESS.pokedexTables)
        assertTrue(GEN5_BLACK2_BOUNDLESS.townMapPlaces.isEmpty())
        assertNull(guideId(GameKind.BLACK2, null))
        boundlessBlack2 = false
        assertEquals(GEN5_BLACK2, gen5ConfigFor(GameKind.BLACK2))
    }

    @Test
    fun `the field - a new game with its first Pokemon`() {
        val t = read("boundless_black2")
        assertFalse(t.inBattle)
        assertEquals(listOf(498), t.party.map { it.species })
        val lead = t.party[0]
        assertEquals(5 to (22 to 22), lead.level to (lead.hp to lead.maxHp))
        assertEquals(listOf(33, 39, 0, 0), lead.moves.toList())
        assertEquals(listOf(621, 437), t.items.map { it.itemId })             // the two key items a new game starts with
        assertEquals(3000L, t.money)
        assertEquals(427, t.mapNum)
        assertEquals("Aspertia City", t.mapSecName)
        assertNull(t.pokedex)
    }

    @Test
    fun `the first trainer battle - both sides at the command menu`() {
        val t = read("boundless_black2_battle")
        assertTrue(t.inBattle)
        assertEquals(true, t.isTrainerBattle)
        val me = t.battleMons[BATTLE_POS_PLAYER_LEFT]
        val foe = t.battleMons[BATTLE_POS_OPPONENT_LEFT]
        assertEquals(498 to 5, me.species to me.level)
        assertEquals(18 to 22, me.hp to me.maxHp)                             // as the game's own box read
        assertEquals(10 to 10, me.type1 to me.type2)
        assertEquals(listOf(33, 39, 0, 0), me.moves.toList())
        assertEquals(listOf(34, 30, 0, 0), me.pp.toList())
        assertEquals(501 to 5, foe.species to foe.level)
        assertEquals(15 to 20, foe.hp to foe.maxHp)
        assertEquals(11 to 11, foe.type1 to foe.type2)
        assertEquals(listOf(501), t.battleFoes.map { it.species })
        assertEquals(BATTLE_INPUT_ACTION_SELECT, t.battleInputState)
    }

    @Test
    fun `an added item's icon follows the game's own rule`() {
        val gaps = intArrayOf(700, 701, 824)
        assertEquals((0x401 shl 16) or 0x402, BoundlessBlack2.newItemIcon(534, gaps))
        assertEquals((0x403 shl 16) or 0x404, BoundlessBlack2.newItemIcon(535, gaps))
        assertEquals((0x405 shl 16) or 0x406, BoundlessBlack2.newItemIcon(639, gaps))   // the first added item: pair 2
        assertNull(BoundlessBlack2.newItemIcon(700, gaps))                               // listed: no icon of its own
        assertEquals(0x401 + 2 * (702 - 637 - 2), BoundlessBlack2.newItemIcon(702, gaps)!! ushr 16)
        assertNull(BoundlessBlack2.newItemIcon(638, gaps))                               // retail's last: retail's table
        assertNull(BoundlessBlack2.newItemIcon(1179, gaps))
        assertEquals(498, BoundlessBlack2.iconNumber(498))
        assertEquals(710 + 41, BoundlessBlack2.iconNumber(710))
    }

    @Test
    fun `the battle touch panels are Black 2's`() {
        assertEquals(com.pokedaisy.app.NdsBattleTaps.GEN5, com.pokedaisy.app.NdsBattleTaps.layoutFor(BoundlessBlack2.CODE))
        assertTrue(WideTables.ndsKnows(BoundlessBlack2.CODE, 0))
        assertNull(DsWildRates.resolver(null, BoundlessBlack2.CODE))              // WILD ENCOUNTERS: not tried on it
        assertEquals(DsCartFeatures(), DsWildRates.cartFeatures(null, BoundlessBlack2.CODE, 0))
    }

    @Test
    fun `the cart - detection, names and its own tables`() {
        assumeTrue("no Boundless Black 2 ROM at $rom", rom.isFile)
        val path = rom.toOkioPath()
        assertTrue(BoundlessBlack2.matches(path))
        assertFalse(Black2Redux.matches(path))
        for (other in listOf("Pokemon - Black Version 2 (USA, Europe) (NDSi Enhanced) [b].nds", "Pokemon Blaze Black 2 Redux (v1.4.1).nds")) {
            val f = File(nds, other)
            if (f.isFile) assertFalse(other, BoundlessBlack2.matches(f.toOkioPath()))
        }
        val names = NdsArt.readNames(path)!!
        assertEquals('E', names.language)
        assertEquals("Cutiefly", names.species(721))
        assertEquals("Moonblast", names.move(585))
        assertEquals("Gengarite", names.item(639))
        val d = NdsArt.readBoundless(path)!!
        val t = d.tables
        assertEquals(BoundlessBlack2.LAST_SPECIES, t.speciesTypes.keys.max())
        assertEquals(SpeciesTypes(9, 9), t.speciesTypes[35])                  // Fairy is the app's 9
        assertEquals(SpeciesTypes(6, 9), t.speciesTypes[721])                 // an added species: Bug / Fairy
        assertEquals(SpeciesTypes(10, 10), t.speciesTypes[498])
        assertEquals(919, t.moveData.keys.max())
        assertEquals(Triple("Moonblast", 9, 95), t.moveData.getValue(585).let { Triple(it.name, it.type, it.power) })
        assertEquals(1, t.moveCategories[585])                                // special
        assertEquals(0, t.moveCategories[33])                                 // Tackle: physical
        // Gen 6's chart, from the code the hack added.
        assertEquals(200, t.typeChart[9 * 100 + 16])
        assertEquals(0, t.typeChart[16 * 100 + 9])
        assertEquals(200, t.typeChart[3 * 100 + 9])
        assertEquals(0, t.typeChart[0 * 100 + 7])
        assertNull(t.typeChart[7 * 100 + 8])                                  // Ghost on Steel: 1x since Gen 6
        // Retail's machines kept, 25 more past TM95 by item.
        assertEquals(tmMovesBlack.toList(), t.machines.toList())
        assertEquals(BoundlessBlack2.NEW_MACHINE_COUNT, d.newMachines.size)
        assertEquals(581, d.newMachines[1024])                                // TM96
        assertEquals(431, d.newMachines[1178])                                // HM07
        // The added species: their National Dex numbers and icon palettes from one table.
        assertEquals(656, d.national[710])
        assertEquals(742, d.national[721])
        assertEquals(BoundlessBlack2.NEW_SPECIES_COUNT, d.national.size)
        assertTrue(d.national.values.all { it in 650..1025 })
        assertEquals(1, t.iconPalettes[721].toInt())
        assertEquals(iconPalettesBlack2[498], t.iconPalettes[498])
        // Item icons: retail's table, items 534 / 535 redrawn, the added items' pairs after retail's 1025 members.
        assertEquals(itemIconsBlack2[1], t.itemIcons[1])
        assertEquals((0x401 shl 16) or 0x402, t.itemIcons[534])
        assertEquals((0x405 shl 16) or 0x406, t.itemIcons[639])
        // Places: nine bits a zone (the game has 326), Johto's past 255.
        assertEquals("Aspertia City", names.place(d.zonePlaces.getValue(427)))
        assertEquals("Ecruteak City", names.place(d.zonePlaces.getValue(1100)))
        assertEquals(4, t.wildRates.size)
        assertTrue(t.wildRates.all { it.size % 3 == 0 && it.isNotEmpty() })
    }

    @Test
    fun `the cart - its icons, the added species' and items' too`() {
        assumeTrue("no Boundless Black 2 ROM at $rom", rom.isFile)
        val out = File("build/boundless-art").apply { deleteRecursively() }
        assertTrue(NdsArt.extractTo(rom.toOkioPath(), out.toOkioPath()))
        assertFalse("built once", NdsArt.extractTo(rom.toOkioPath(), out.toOkioPath()))
        val icons = File(out, NdsArt.BOUNDLESS_ICONS)
        for (species in listOf(1, 498, 649, 650, 710, 721, 1000, 1085)) assertTrue("$species", File(icons, "$species.png").length() > 100)
        assertFalse(File(icons, "700.png").exists())                          // between the egg and the added species: none
        val items = File(out, NdsArt.BOUNDLESS_ITEMS)
        for (item in listOf(1, 534, 639, 1024)) assertTrue("$item", File(items, "$item.png").length() > 100)
        assertFalse(File(out, NdsArt.BLACK2_ICONS).exists())                  // nothing of a retail Black 2's written
        assertFalse(File(out, "regionmap").exists())
    }
}
