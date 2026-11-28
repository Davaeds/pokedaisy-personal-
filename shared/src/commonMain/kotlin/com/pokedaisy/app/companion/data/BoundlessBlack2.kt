package com.pokedaisy.app.companion.data

import kotlin.concurrent.Volatile
import okio.Path

/**
 * Pokémon Boundless Black 2 (v1.0): US / Europe Black 2 (IREO rev 0) edited in place under a game code of its own,
 * **IMWE** (the header's title is still `POKEMON B2`). Its ARM9 is retail's with about 440 words of hooks and 167 KB of
 * code added past its end (loaded at 0x021FD0C0), every overlay at retail's RAM address: the save pointer, the
 * GameSystem, the field and the battle read as Black 2's ([GEN5_BLACK2]'s addresses, a new game played headless: the
 * `boundless_black2*` fixtures), PC anywhere calls retail's functions and EXPAND counts as retail's does.
 *
 * It runs as [GameKind.BLACK2] with [boundlessBlack2] set and its own tables, all read from the player's cart by
 * [NdsArt.readBoundless] ([data]): 1,085 species ids (retail's 1..649, the egg 650, then 710..1085 for the species
 * added, in no Pokédex order: [Data.national] has each one's number), 919 moves, 1,178 items, an 18th type (Fairy, Gen
 * 5's id 17, the app's 9: [gen5Type]) and Gen 6's chart. Where the added code keeps what retail's tables can't
 * (offsets into the unpacked ARM9, found by reading each hooked function):
 * - [CHART]: 18 x 18 bytes, 4 = 1x;
 * - [NEW_SPECIES]: a u16 for each of the [NEW_SPECIES_COUNT] species from [FIRST_NEW_SPECIES], its low 14 bits the
 *   National Dex number, its top 2 the party icon's palette (retail's species keep retail's byte table);
 * - [ITEM_ICON_GAPS]: the item ids past retail's last (638) with no icon of their own, sorted; the others' icons follow
 *   retail's in `/a/0/2/5` as (graphics, palette) pairs from member [NEW_ITEM_ICONS], after two for items 534 and 535;
 * - [NEW_MACHINES]: 6-byte records (item u16, move u16, number, flags) for the machines past TM95.
 * Its save is 1 MB (Black 2's is 512 KB) and a retail Black 2 save is erased as corrupted: it needs a new game.
 * Another build fails [matches] and is not supported.
 */
object BoundlessBlack2 {
    const val CODE = "IMWE"
    const val REV = 0
    const val V1_0_SHA1 = "1db491164c7d9475bfd19dfcf328a710489a1981"

    /** The header's ARM9 offset and size (0x20, 0x2C): the ARM9 was stored again at the cart's end, with its added code. */
    const val SIG_OFFSET = 0x20L
    const val SIG_ARM9_OFFSET = 0x1D0DA000L
    const val SIG_ARM9_SIZE = 0x900A4L
    private const val TITLE = "POKEMON B2"

    const val CHART = 0xADCB2
    const val CHART_TYPES = 18
    const val NEW_SPECIES = 0xA3DD2
    const val FIRST_NEW_SPECIES = 710
    const val NEW_SPECIES_COUNT = 376
    const val LAST_SPECIES = FIRST_NEW_SPECIES + NEW_SPECIES_COUNT - 1
    const val ITEM_ICON_GAPS = 0xB074A
    const val ITEM_ICON_GAP_COUNT = 288
    const val LAST_RETAIL_ITEM = 638
    const val LAST_ITEM = 1178
    /** `/a/0/2/5`'s first added member (retail's archive has 1025). */
    const val NEW_ITEM_ICONS = 0x401
    const val NEW_MACHINES = 0xB0ADA
    const val NEW_MACHINE_COUNT = 25

    /** Whether [read] (cart offset, length) is this build. */
    fun matches(read: (Long, Int) -> ByteArray?): Boolean {
        val head = read(0, 0x30)?.takeIf { it.size == 0x30 } ?: return false
        return asciiString(head, 0x0C, 4) == CODE && (head[0x1E].toInt() and 0xFF) == REV &&
            asciiString(head, 0, TITLE.length) == TITLE &&
            u32le(head, SIG_OFFSET.toInt()) == SIG_ARM9_OFFSET && u32le(head, 0x2C) == SIG_ARM9_SIZE
    }

    /** A species' party icon in `/a/0/0/7` (member 8 + 2 x this): retail's species their own id, the added ones theirs
     * + [NEW_ICON_SHIFT] (the game's own function: member (species - 710 + 755) x 2); forms' icons come after. */
    fun iconNumber(species: Int): Int = if (species >= FIRST_NEW_SPECIES) species + NEW_ICON_SHIFT else species
    const val NEW_ICON_SHIFT = 41

    /** [matches] on a plain ROM file. */
    fun matches(rom: Path): Boolean = runCatching { withRomFile(rom) { matches(it.cartReader()) } }.getOrDefault(false)

    /**
     * An added item's icon in `/a/0/2/5` as graphics shl 16 or palette, by the game's own rule ([gaps] = the cart's
     * [ITEM_ICON_GAPS]): items 534 and 535 take the first two added pairs, an item past retail's last the next ones in
     * id order with the listed ids skipped (those draw item 0's). Null for a retail item (retail's table) or a skipped one.
     */
    fun newItemIcon(item: Int, gaps: IntArray): Int? {
        val index = when {
            item == 534 -> 0
            item == 535 -> 1
            item !in LAST_RETAIL_ITEM + 1..LAST_ITEM || item in gaps -> return null
            else -> item - LAST_RETAIL_ITEM + 1 - gaps.count { it < item }
        }
        return ((NEW_ITEM_ICONS + index * 2) shl 16) or (NEW_ITEM_ICONS + 1 + index * 2)
    }

    /** Its tables from the player's cart ([NdsArt.readBoundless]); null until read, or for another game. */
    class Data(
        /** What the Redux hacks' carts give too: types, moves, categories, chart, retail's machines, icons, wild rates. */
        val tables: Black2Redux.Data,
        /** Each added species' National Dex number, by species id ([FIRST_NEW_SPECIES]..[LAST_SPECIES]). */
        val national: Map<Int, Int>,
        /** The machines past TM95: item id -> the move it teaches. */
        val newMachines: Map<Int, Int>,
        /** Each zone's place name line (the cart's zone table; the game has more than 255 places). */
        val zonePlaces: Map<Int, Int>,
    )

    @Volatile var data: Data? = null
}
