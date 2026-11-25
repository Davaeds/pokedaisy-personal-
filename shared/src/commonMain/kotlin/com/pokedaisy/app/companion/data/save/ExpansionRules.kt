package com.pokedaisy.app.companion.data.save

import com.pokedaisy.app.companion.data.Gen3Text
import com.pokedaisy.app.companion.data.gen3ExperienceTables

/**
 * Where a pokeemerald-expansion game keeps what its [ExpansionGen3Rules] read: gSpeciesInfo (one record per species:
 * base stats first, the gender ratio, growth rate, three u16 abilities, the inline name, the game's own Pokédex number
 * and pointers to its level-up list, teachable list and evolutions), gMovesInfo (a name pointer first, the PP at
 * [movePpOff]), gItemsInfo (inline names; [items] is item 0's name, the other fields counted from each name) and its
 * ability names. The offsets are Seaglass's (expansion 1.9 / 1.10), read off its ROM entry by entry; Lazarus has the same
 * fields in 0xD4-byte species and 0x50-byte item records.
 */
data class ExpansionTables(
    val family: String,
    val speciesInfo: Long,
    val speciesStride: Int,
    /** gSpeciesInfo's count: ids 1 until it are species (eggs keep theirs and carry the egg bit). */
    val speciesCount: Int,
    val nameOff: Int = 0x2C,
    val nameLength: Int = 13,
    val genderOff: Int = 0x12,
    val growthOff: Int = 0x15,
    val abilitiesOff: Int = 0x18,
    val natDexOff: Int = 0x3C,
    val levelUpOff: Int,
    val teachableOff: Int,
    val evolutionsOff: Int,
    /** The game's own Pokédex: how many numbers (the save's dex bits) and the regional list (dex numbers). */
    val nationalCount: Int,
    val regionalOrder: Long,
    val regionalCount: Int,
    val moves: Long,
    val moveStride: Int,
    val movePpOff: Int = 0x0E,
    val items: Long,
    val itemStride: Int,
    val itemNameLength: Int = 20,
    /** From each item's name: its pocket (vanilla's numbers) and its secondaryId (a TM's move). */
    val itemPocketOff: Int = 0x2D,
    val itemSecondaryOff: Int = -0x10,
    val abilityNames: Long,
    val abilityNameStride: Int,
    val abilityNameLength: Int,
)

/**
 * A pokeemerald-expansion game's [Gen3Rules] (Seaglass first), read once from its ROM: its own species numbering and
 * Pokédex, its moves and items, the moves each species learns by level and by TM / HM / tutor (its teachable list), and
 * its trade evolutions. Its records are packed ([Gen3BoxMon]) and keep the ability bits apart from the personality.
 */
class ExpansionGen3Rules(private val rom: ByteArray, private val t: ExpansionTables) : Gen3Rules {
    private fun off(addr: Long): Int = (addr - 0x08000000L).toInt()
    private fun inRom(addr: Long): Boolean = addr >= 0x08000000L && addr < 0x08000000L + rom.size
    private fun u8(addr: Long): Int = rom[off(addr)].toInt() and 0xFF
    private fun u16a(addr: Long): Int = u16(rom, off(addr))
    private fun u32a(addr: Long): Long = u32(rom, off(addr))
    private fun text(addr: Long, n: Int): String = Gen3Text.decode(rom, off(addr), n).trim()

    private fun info(species: Int): Long = t.speciesInfo + species.toLong() * t.speciesStride
    private fun isSpecies(species: Int): Boolean = species in 1 until t.speciesCount

    override val eggSpecies: Int get() = t.speciesCount
    override val family: String get() = t.family
    override val nationalCount: Int get() = t.nationalCount
    override val packedRecords: Boolean get() = true
    override val abilityFromPersonality: Boolean get() = false

    override fun speciesName(species: Int): String? =
        if (isSpecies(species)) text(info(species) + t.nameOff, t.nameLength).ifEmpty { null } else null

    /** The moves with a name, from Pound on: the last of them. */
    override val lastMove: Int by lazy {
        var last = 0
        for (m in 1 until 2048) {
            val p = u32a(t.moves + m.toLong() * t.moveStride)
            if (!inRom(p + 16) || text(p, 16).isEmpty()) break
            last = m
        }
        last
    }

    override fun moveName(move: Int): String? =
        if (move in 1..lastMove) text(u32a(t.moves + move.toLong() * t.moveStride), 16).ifEmpty { null } else null
    override fun basePp(move: Int): Int = if (move in 1..lastMove) u8(t.moves + move.toLong() * t.moveStride + t.movePpOff) else 0

    /** gItemsInfo by id: name and pocket (null = none of the bag's: an unused record). The table ends at the first empty
     * name past item 0. */
    private class Item(val name: String, val pocket: BagPocket?)
    private val itemTable: List<Item> by lazy {
        val out = ArrayList<Item>()
        for (i in 0 until 2048) {
            val name = t.items + i.toLong() * t.itemStride
            if (!inRom(name + t.itemStride)) break
            val n = text(name, t.itemNameLength)
            if (i > 0 && n.isEmpty()) break
            out += Item(n, BagPocket.entries.firstOrNull { it.id == u8(name + t.itemPocketOff) })
        }
        out
    }
    private fun realItem(item: Int): Item? =
        itemTable.getOrNull(item)?.takeIf { item > 0 && it.name.isNotEmpty() && !it.name.all { c -> c == '?' } }

    override fun itemName(item: Int): String? = realItem(item)?.name
    override fun isMail(item: Int): Boolean = realItem(item)?.name?.endsWith(" Mail") == true
    override fun bagItems(pocket: BagPocket): List<Int> =
        if (pocket == BagPocket.KEY) emptyList() else itemTable.indices.filter { realItem(it)?.pocket == pocket }
    override fun pocketOf(item: Int): BagPocket? = realItem(item)?.pocket?.takeIf { it != BagPocket.KEY }
    override fun tmHmMove(item: Int): Int? =
        if (realItem(item)?.pocket != BagPocket.TMHM) null
        else u16a(t.items + item.toLong() * t.itemStride + t.itemSecondaryOff).takeIf { it in 1..lastMove }
    override fun isHm(item: Int): Boolean = realItem(item)?.let { it.pocket == BagPocket.TMHM && it.name.startsWith("HM") } == true

    override fun abilityName(ability: Int): String = text(t.abilityNames + ability.toLong() * t.abilityNameStride, t.abilityNameLength)
    override fun nationalDex(species: Int): Int? =
        if (isSpecies(species)) u16a(info(species) + t.natDexOff).takeIf { it in 1..t.nationalCount } else null

    /** The three ability slots (a missing one is the first's): an [abilityNum] of 2 is the hidden one. */
    override fun abilities(species: Int): List<Int> {
        if (!isSpecies(species)) return listOf(0)
        val a = IntArray(3) { u16a(info(species) + t.abilitiesOff + it * 2L) }
        val first = a[0]
        val second = a[1].takeIf { it != 0 } ?: first
        return if (a[2] == 0) (if (second == first) listOf(first) else listOf(first, second)) else listOf(first, second, a[2])
    }
    override fun genderRatio(species: Int): Int = if (isSpecies(species)) u8(info(species) + t.genderOff) else 255
    override fun baseStats(species: Int): IntArray = if (isSpecies(species)) IntArray(6) { u8(info(species) + it) } else IntArray(6)
    override fun expForLevel(species: Int, level: Int): Long {
        if (!isSpecies(species)) return 0
        val rate = u8(info(species) + t.growthOff)
        return gen3ExperienceTables.getOrNull(rate)?.getOrNull(level)?.toLong() ?: 0
    }
    // Expansion's species are National Dex ids.
    override val unown: Int get() = 201
    override val wurmpleLine: IntRange get() = 265..269
    override val shedinja: Int get() = 292

    /** Every species' evolutions: {u16 method, u16 param, u16 target, u16 ...} records ending at method 0xFFFF. */
    private class Evo(val method: Int, val param: Int, val target: Int)
    private val evolutions: Array<List<Evo>> by lazy {
        Array(t.speciesCount) { s ->
            val p = if (s > 0) u32a(info(s) + t.evolutionsOff) else 0L
            if (!inRom(p)) emptyList() else buildList {
                for (i in 0 until 16) {
                    val r = p + i * EVO_RECORD
                    val method = u16a(r)
                    if (method == 0xFFFF || method == 0) break
                    add(Evo(method, u16a(r + 2), u16a(r + 4)))
                }
            }
        }
    }
    private val preEvolution: IntArray by lazy {
        IntArray(t.speciesCount).also { pre ->
            evolutions.forEachIndexed { s, list -> list.forEach { e -> if (isSpecies(e.target) && pre[e.target] == 0) pre[e.target] = s } }
        }
    }

    /** EVO_TRADE (5) and EVO_TRADE_ITEM (6): the trade evolutions the games' trade code goes through. */
    override val tradeEvolutions: List<TradeEvolution> by lazy {
        evolutions.withIndex().flatMap { (s, list) ->
            list.filter { (it.method == EVO_TRADE || it.method == EVO_TRADE_ITEM) && isSpecies(it.target) }
                .map { TradeEvolution(s, if (it.method == EVO_TRADE_ITEM) it.param else 0, it.target) }
        }
    }

    /** A u16 list from [p] to 0xFFFF (at most [max]). */
    private fun list(p: Long, step: Int, max: Int, each: (Long) -> Unit) {
        if (!inRom(p)) return
        for (i in 0 until max) {
            val a = p + i.toLong() * step
            if (!inRom(a + step) || u16a(a) == 0xFFFF) return
            each(a)
        }
    }

    /** Its level-up moves up to [level], its teachable list's (TMs, HMs, tutors), and its pre-evolutions'. */
    override fun learnable(species: Int, level: Int): Set<Int> {
        val out = HashSet<Int>()
        var s = species
        var guard = 0
        while (isSpecies(s) && guard++ < 4) {
            list(u32a(info(s) + t.levelUpOff), 4, 128) { a ->
                if (u16a(a + 2) <= level) u16a(a).takeIf { it in 1..lastMove }?.let { out += it }
            }
            list(u32a(info(s) + t.teachableOff), 2, 512) { a -> u16a(a).takeIf { it in 1..lastMove }?.let { out += it } }
            s = preEvolution[s]
        }
        return out
    }

    private val regional: Set<Int> by lazy { (0 until t.regionalCount).map { u16a(t.regionalOrder + it * 2L) }.toSet() }
    override fun inRegionalDex(species: Int): Boolean = nationalDex(species)?.let { it in regional } == true

    private companion object {
        const val EVO_RECORD = 8
        const val EVO_TRADE = 5
        const val EVO_TRADE_ITEM = 6
    }
}

/** [cfg]'s expansion tables (its pokedex's gSpeciesInfo, its items), with its gMovesInfo, which configs don't carry. */
fun expansionTables(cfg: com.pokedaisy.app.companion.data.NativeConfig, family: String, moves: Long, moveStride: Int): ExpansionTables? {
    val dex = cfg.pokedex ?: return null
    val info = dex.expansion ?: return null
    val items = cfg.itemDescs ?: return null
    if (dex.regionalOrder == 0L || info.levelUpOff < 0 || info.teachableOff < 0 || info.evolutionsOff < 0) return null
    return ExpansionTables(
        family = family, speciesInfo = dex.speciesInfo, speciesStride = info.stride, speciesCount = dex.speciesCount,
        genderOff = info.genderOff, abilitiesOff = info.abilitiesOff, natDexOff = info.natDexOff,
        levelUpOff = info.levelUpOff, teachableOff = info.teachableOff, evolutionsOff = info.evolutionsOff,
        nationalCount = dex.nationalCount, regionalOrder = dex.regionalOrder, regionalCount = dex.regionalCount,
        moves = moves, moveStride = moveStride, items = items.base, itemStride = items.stride,
        abilityNames = dex.abilityNames, abilityNameStride = dex.abilityNameStride, abilityNameLength = dex.abilityNameLength,
    )
}
