package com.pokedaisy.app.companion.data.save

import com.pokedaisy.app.companion.data.Gen3Text

/**
 * A CFRU game's tables (Unbound, Radical Red): where FireRed rev 0's code points for each (CFRU repoints them and keeps
 * the code), plus what no FireRed pointer leads to - gTMHMMoves (found by its HM moves: Cut, Fly,
 * Surf, Strength in a row after the TMs) and gExperienceTables (256 levels a row) - and the counts its Pokédex config
 * gives.
 */
data class CfruTables(
    val family: String,
    val speciesInfo: Long,
    val speciesNames: Long,
    val moveNames: Long,
    val battleMoves: Long,
    val items: Long,
    val abilityNames: Long,
    val learnsets: Long,
    val tmhmLearnsets: Long,
    val evolutions: Long,
    val speciesToNational: Long,
    val tmMoves: Long,
    val expTables: Long,
    val speciesCount: Int,
    val nationalCount: Int,
    /** The regional dex as species ids ([regionalCount] of them); 0 = none, every species counts. */
    val regionalSpecies: Long = 0,
    val regionalCount: Int = 0,
    val tms: Int = 120,
)

/**
 * A CFRU game's [Gen3Rules]: gBaseStats (28 bytes: the hidden ability at +0x1A), level-up moves ({u16 move, u8 level}
 * to level 0xFF), TM / HM compatibility (128 bits a species, the TM's number from its item name), 16 evolutions a
 * species, gItems with FireRed's pocket numbers. Its records keep the hidden ability as the IV word's top bit and are
 * stored unencrypted, the substructs in one order, the checksum 0 (the party's as the game's RAM shows them).
 */
class CfruGen3Rules(private val rom: ByteArray, private val t: CfruTables) : Gen3Rules {
    private fun off(addr: Long): Int = (addr - 0x08000000L).toInt()
    private fun inRom(addr: Long, n: Int = 1): Boolean = addr >= 0x08000000L && addr + n <= 0x08000000L + rom.size
    private fun u8(addr: Long): Int = rom[off(addr)].toInt() and 0xFF
    private fun u16a(addr: Long): Int = u16(rom, off(addr))
    private fun u32a(addr: Long): Long = u32(rom, off(addr))
    private fun text(addr: Long, n: Int): String = if (inRom(addr, n)) Gen3Text.decode(rom, off(addr), n).trim() else ""
    private fun isSpecies(s: Int) = s in 1 until t.speciesCount
    private fun info(s: Int): Long = t.speciesInfo + s * 28L

    override val eggSpecies: Int get() = t.speciesCount
    override val family: String get() = t.family
    override val nationalCount: Int get() = t.nationalCount
    override val hiddenAbilityBit: Boolean get() = true
    override val plainRecords: Boolean get() = true

    override fun speciesName(species: Int): String? =
        if (isSpecies(species)) text(t.speciesNames + species * 11L, 11).ifEmpty { null }?.takeIf { !it.all { c -> c == '?' } } else null

    override val lastMove: Int by lazy {
        var last = 0
        for (m in 1 until 1024) {
            val name = text(t.moveNames + m * 13L, 13)
            if (name.isEmpty() || name.all { it == '?' } || u8(t.battleMoves + m * 12L + 4) == 0) break
            last = m
        }
        last
    }
    override fun moveName(move: Int): String? = if (move in 1..lastMove) text(t.moveNames + move * 13L, 13).ifEmpty { null } else null
    override fun basePp(move: Int): Int = if (move in 1..lastMove) u8(t.battleMoves + move * 12L + 4) else 0

    private class Item(val name: String, val pocket: BagPocket?)
    private val itemTable: List<Item?> by lazy {
        val out = ArrayList<Item?>()
        for (i in 0 until 2048) {
            val base = t.items + i * 44L
            // By slot: CFRU's itemId field is often another item's (or junk); the table ends in 0xFF fill.
            if (!inRom(base, 44) || u8(base + 0x1A) > 5) break
            out += Item(text(base, 14), ItemLayout.FIRERED.pockets[u8(base + 0x1A)])
        }
        while (out.isNotEmpty() && out.last() == null) out.removeAt(out.size - 1)
        out
    }
    private fun item(i: Int): Item? = itemTable.getOrNull(i)?.takeIf { i > 0 && it.name.isNotEmpty() && !it.name.all { c -> c == '?' } }
    override fun itemName(item: Int): String? = item(item)?.name
    override fun isMail(item: Int): Boolean = item(item)?.name?.endsWith("Mail") == true
    override fun bagItems(pocket: BagPocket): List<Int> =
        if (pocket == BagPocket.KEY) emptyList() else itemTable.indices.filter { item(it)?.pocket == pocket && it != ITEM_ENIGMA_BERRY }
    override fun pocketOf(item: Int): BagPocket? = item(item)?.pocket?.takeIf { it != BagPocket.KEY }

    /** A TM / HM item's place in gTMHMMoves and the TM bits: TMnn is nn - 1, HMnn the TMs' count + nn - 1. */
    private fun machine(item: Int): Int? {
        val i = item(item)?.takeIf { it.pocket == BagPocket.TMHM } ?: return null
        val n = i.name.drop(2).toIntOrNull() ?: return null
        return when {
            i.name.startsWith("TM") -> (n - 1).takeIf { it in 0 until t.tms }
            i.name.startsWith("HM") -> (t.tms + n - 1).takeIf { n in 1..8 }
            else -> null
        }
    }
    override fun tmHmMove(item: Int): Int? = machine(item)?.let { u16a(t.tmMoves + it * 2L) }?.takeIf { it in 1..lastMove }
    override fun isHm(item: Int): Boolean = item(item)?.let { it.pocket == BagPocket.TMHM && it.name.startsWith("HM") } == true

    override fun abilityName(ability: Int): String = text(t.abilityNames + ability * 17L, 17)
    override fun nationalDex(species: Int): Int? =
        if (isSpecies(species)) u16a(t.speciesToNational + (species - 1) * 2L).takeIf { it in 1..t.nationalCount } else null
    /** The two abilities, then the hidden one where the species has one (an [abilityNum] of 2). */
    override fun abilities(species: Int): List<Int> {
        if (!isSpecies(species)) return listOf(0)
        val a = u8(info(species) + 22)
        val b = u8(info(species) + 23).takeIf { it != 0 } ?: a
        val h = u8(info(species) + 0x1A)
        return if (h != 0) listOf(a, b, h) else if (b == a) listOf(a) else listOf(a, b)
    }
    override fun genderRatio(species: Int): Int = if (isSpecies(species)) u8(info(species) + 16) else 255
    override fun baseStats(species: Int): IntArray = if (isSpecies(species)) IntArray(6) { u8(info(species) + it) } else IntArray(6)
    /** gExperienceTables: a row of 256 levels per growth rate. */
    override fun expForLevel(species: Int, level: Int): Long {
        if (!isSpecies(species) || level !in 0..100) return 0
        val rate = u8(info(species) + 19)
        return if (rate > 5) 0 else u32a(t.expTables + (rate * 256L + level) * 4)
    }
    override val unown: Int get() = 201
    override val wurmpleLine: IntRange get() = 265..269
    override val shedinja: Int get() = 303

    private class Evo(val method: Int, val param: Int, val target: Int)
    private val evolutions: Array<List<Evo>> by lazy {
        Array(t.speciesCount) { s ->
            if (s == 0) emptyList() else (0 until 16).mapNotNull { i ->
                val r = t.evolutions + (s * 16L + i) * 8
                if (!inRom(r, 8)) null else Evo(u16a(r), u16a(r + 2), u16a(r + 4)).takeIf { it.method != 0 && isSpecies(it.target) }
            }
        }
    }
    private val preEvolution: IntArray by lazy {
        IntArray(t.speciesCount).also { pre -> evolutions.forEachIndexed { s, l -> l.forEach { if (pre[it.target] == 0) pre[it.target] = s } } }
    }
    /** EVO_TRADE (5) and EVO_TRADE_ITEM (6), CFRU's as FireRed's. */
    override val tradeEvolutions: List<TradeEvolution> by lazy {
        evolutions.withIndex().flatMap { (s, l) ->
            l.filter { it.method == 5 || it.method == 6 }.map { TradeEvolution(s, if (it.method == 6) it.param else 0, it.target) }
        }
    }

    /** Its level-up moves up to [level], the TMs / HMs its bits allow, and its pre-evolutions'. */
    override fun learnable(species: Int, level: Int): Set<Int> {
        val out = HashSet<Int>()
        var s = species
        var guard = 0
        while (isSpecies(s) && guard++ < 4) {
            val p = u32a(t.learnsets + s * 4L)
            if (inRom(p)) for (i in 0 until 128) {
                val e = p + i * 3L
                if (!inRom(e, 3)) break
                val lv = u8(e + 2)
                if (lv == 0xFF) break
                if (lv <= level) u16a(e).takeIf { it in 1..lastMove }?.let { out += it }
            }
            val bits = t.tmhmLearnsets + s * 16L
            if (inRom(bits, 16)) for (b in 0 until t.tms + 8) {
                if ((u8(bits + b / 8) shr (b % 8)) and 1 == 1) u16a(t.tmMoves + b * 2L).takeIf { it in 1..lastMove }?.let { out += it }
            }
            s = preEvolution[s]
        }
        return out
    }

    private val regional: Set<Int>? by lazy {
        if (t.regionalSpecies == 0L) null else (0 until t.regionalCount).map { u16a(t.regionalSpecies + it * 2L) }.toSet()
    }
    override fun inRegionalDex(species: Int): Boolean = regional?.contains(species) ?: (nationalDex(species) != null)

    private companion object { const val ITEM_ENIGMA_BERRY = 175 }
}

/** Unbound v2.1.1.1 (English): its tables, each found where FireRed rev 0's code points in the ROM (CFRU repoints
 * them), its Pokédex's counts and Borrius list (POKEDEX_UNBOUND). */
val CFRU_UNBOUND = CfruTables(
    family = "unbound", speciesInfo = 0x099E0C9CL, speciesNames = 0x0966A98CL, moveNames = 0x08A40A10L,
    battleMoves = 0x08A769AFL, items = 0x08876200L, abilityNames = 0x08A36398L, learnsets = 0x09A2457CL,
    tmhmLearnsets = 0x09650484L, evolutions = 0x099F3A7AL, speciesToNational = 0x09A41FECL,
    tmMoves = 0x09A42B2AL, expTables = 0x08A79560L, speciesCount = 1294, nationalCount = 905,
    regionalSpecies = 0x09A3F398L, regionalCount = 498,
)

/** Radical Red v4.1: the same way (POKEDEX_RADICAL_RED); one Pokédex, every species counts. */
val CFRU_RADICAL_RED = CfruTables(
    family = "radical-red", speciesInfo = 0x097B98ECL, speciesNames = 0x094042CCL, moveNames = 0x090F3188L,
    battleMoves = 0x091521D0L, items = 0x093C0000L, abilityNames = 0x090E32C0L, learnsets = 0x0980175CL,
    tmhmLearnsets = 0x093E6DB4L, evolutions = 0x097CD9B0L, speciesToNational = 0x098218F0L,
    tmMoves = 0x098224B8L, expTables = 0x0915514CL, speciesCount = 1376, nationalCount = 1025,
)
