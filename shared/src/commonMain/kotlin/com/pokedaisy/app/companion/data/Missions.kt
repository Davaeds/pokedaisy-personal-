package com.pokedaisy.app.companion.data

import kotlinx.atomicfu.locks.SynchronizedObject
import kotlinx.atomicfu.locks.synchronized

/**
 * Where a game keeps a mission log of its own (the MISSIONS tab; Unbound's Mission Log, docs/plans/missions-tab.md).
 * Everything here is an address or an id (gamedata/gen3/records/missions.toml, by scripts/gen_unbound_missions.py);
 * the missions' words are read from the player's ROM ([RomMissionText]).
 */
data class MissionTable(
    // Pointers to the 16-byte mission records; a non-pointer ends it. Record 0 is the story.
    val table: Long,
    val maxCount: Int,
    // CFRU's expanded flags (flagsFirst ...) and vars (varsFirst ...): fixed EWRAM, not in the save blocks.
    val flagsAddr: Long,
    val flagsFirst: Int,
    val flagsCount: Int,
    val varsAddr: Long,
    val varsFirst: Int,
    val varsCount: Int,
    // SaveBlock1's flags / vars below those (FireRed's places) and game stats (u32 XOR the encryption key).
    val lowFlagsOff: Long,
    val lowVarsOff: Long,
    val gameStatsOff: Long,
    // SaveBlock1's owned flags by national dex number (CFRU_DEX_FLAGS): a checklist item that's a Pokémon to catch.
    val caughtOff: Long,
    // SaveBlock1.rivalName: what the game's texts print for {FD}06 (SaveBlock2's start is the player's, {FD}01).
    val rivalNameOff: Long,
    // The game's own "\nRemaining: " and "Return to {FD}02 to receive your reward!".
    val remainingText: Long,
    val rewardText: Long,
    // The start menu's story line: GetStory(u8 *mapsec, u16 *person, const u8 **text), run by [ThumbEval] with VarGet /
    // FlagGet answered from the save.
    val storyFn: Long,
    val varGet: Long,
    val flagGet: Long,
)

/** One record of the table, as the ROM has it. */
data class MissionRecord(
    val index: Int,
    val name: Long,
    val variable: Int,
    val activeAt: Int,
    val rewardAt: Int,
    val doneAt: Int,
    /** The overworld sprite the game shows by the text (not drawn yet). */
    val person: Int,
    val mapsec: Int,
    val kind: Int,
    /** Kind 0: the description; else the kind's block. */
    val data: Long,
) {
    /** The state the var [value] puts it in; null = not started (the game leaves it out). */
    fun stateAt(value: Int): MissionState? = when {
        value < activeAt -> null
        value >= doneAt -> MissionState.DONE
        rewardAt != 0 && value >= rewardAt -> MissionState.REWARD
        else -> MissionState.ACTIVE
    }

    val isStory get() = kind == KIND_STORY

    companion object {
        const val KIND_TEXT = 0
        const val KIND_STAGES = 1
        const val KIND_STAT = 2
        const val KIND_COUNT = 3
        const val KIND_CHECKLIST = 4
        const val KIND_STORY = 5
    }
}

/** A checklist mission's item: done once its flag is set, or its Pokémon caught. */
data class MissionItem(
    /** 0 = the item's Pokémon's name. */
    val name: Long,
    val text: Long,
    val key: Int,
    val icon: Int,
    val mapsec: Int,
    val iconIsSpecies: Boolean,
    val keyIsSpecies: Boolean,
)

enum class MissionState { ACTIVE, REWARD, DONE }

/** A started mission as the save has it now. */
data class Mission(
    val index: Int,
    val state: MissionState,
    /** Its var's value. */
    val value: Int,
    /** The description shown now (kind 1 picks one per stage). */
    val text: Long,
    /** What `{FD}02` reads in [text]: a stat mission's goal, a count mission's what's left; null = none. */
    val number: Long?,
    /** The "Remaining: N" the game adds under it (stat missions, checklists); null = none. */
    val remaining: Long?,
    /** A checklist's items, done or not, in order. */
    val items: List<Boolean> = emptyList(),
)

/** The start menu's story line: its text and map section (-1 = none). */
data class StoryLine(val text: Long, val mapsec: Int)

/** The log as the save has it: the story (if started) and the missions started, in the game's order. */
data class MissionLog(
    val story: Mission?,
    val storyLine: StoryLine?,
    val missions: List<Mission>,
    /** The game's text buffers its missions print: 1 the player's name, 6 the rival's. */
    val names: Map<Int, String> = emptyMap(),
    /** Where it was read from (the game's "Remaining:" and reward lines, the checklists). */
    val table: MissionTable? = null,
) {
    val all get() = listOfNotNull(story) + missions
    val doneCount get() = missions.count { it.state == MissionState.DONE }
}

/** The flags / vars / stats a mission log reads, from the save in RAM. */
class MissionSave(
    private val t: MissionTable,
    private val lowFlags: ByteArray,
    private val lowVars: ByteArray,
    private val flags: ByteArray,
    private val vars: ByteArray,
    private val stats: ByteArray,
    private val key: Long,
    private val caught: ByteArray,
    /** The player's and the rival's names, as the texts' {FD}01 / {FD}06 print them. */
    val names: Map<Int, String> = emptyMap(),
) {
    fun flag(n: Int): Boolean {
        val i = n - t.flagsFirst
        if (i in 0 until t.flagsCount) return bit(flags, i)
        return n in 1 until lowFlags.size * 8 && bit(lowFlags, n)
    }

    fun variable(id: Int): Int {
        val i = id - t.varsFirst
        if (i in 0 until t.varsCount) return u16le(vars, i * 2)
        val j = id - 0x4000
        return if (j in 0 until lowVars.size / 2) u16le(lowVars, j * 2) else 0
    }

    fun stat(id: Int): Long = if (id * 4 + 4 <= stats.size) u32le(stats, id * 4) xor key else 0L

    /** Owned flag of national dex number [national] (1-based). */
    fun caught(national: Int): Boolean = national > 0 && bit(caught, national - 1)

    private fun bit(b: ByteArray, i: Int) = i / 8 < b.size && (b[i / 8].toInt() shr (i % 8)) and 1 != 0

    fun sameAs(o: MissionSave) = lowFlags.contentEquals(o.lowFlags) && lowVars.contentEquals(o.lowVars) &&
        flags.contentEquals(o.flags) && vars.contentEquals(o.vars) && stats.contentEquals(o.stats) && caught.contentEquals(o.caught) &&
        names == o.names
}

private const val LOW_FLAG_BYTES = 0x120
private const val LOW_VAR_COUNT = 0x100
private const val GAME_STAT_COUNT = 64
private const val CAUGHT_BYTES = 125
private const val NAME_BYTES = 8

fun readMissionSave(c: MemoryReader, cfg: NativeConfig, t: MissionTable): MissionSave? {
    val sb1 = saveBlock1(c, cfg)
    val sb2 = saveBlock2(c, cfg)
    if (sb1 !in 0x02000000L until 0x04000000L || sb2 !in 0x02000000L until 0x04000000L) return null
    val key = if (cfg.encryptionKeyOff < 0) 0L else u32le(c.readCoreMemory(sb2 + cfg.encryptionKeyOff, 4), 0)
    return MissionSave(
        t,
        c.readCoreMemory(sb1 + t.lowFlagsOff, LOW_FLAG_BYTES),
        c.readCoreMemory(sb1 + t.lowVarsOff, LOW_VAR_COUNT * 2),
        c.readCoreMemory(t.flagsAddr, (t.flagsCount + 7) / 8),
        c.readCoreMemory(t.varsAddr, t.varsCount * 2),
        c.readCoreMemory(sb1 + t.gameStatsOff, GAME_STAT_COUNT * 4),
        key,
        c.readCoreMemory(sb1 + t.caughtOff, CAUGHT_BYTES),
        mapOf(
            1 to Gen3Text.decode(c.readCoreMemory(sb2, NAME_BYTES)),
            6 to Gen3Text.decode(c.readCoreMemory(sb1 + t.rivalNameOff, NAME_BYTES)),
        ).filterValues { it.isNotBlank() },
    )
}

/**
 * The records and checklists of a game's table, read from the ROM once per ROM; the log of a save from them
 * ([read]). Read through the sampler's reader (the ROM is part of its address space).
 */
object MissionLogs {
    /** The MISSIONS tab's flag (FlaggedFeatures.missions): off, the sample doesn't read the log. */
    @kotlin.concurrent.Volatile var enabled = false

    private class Rom(val records: List<MissionRecord>, val items: Map<Int, List<MissionItem>>, val stages: Map<Int, List<Long>>)

    private val roms = LockedMap<Long, Rom>()
    private val lock = SynchronizedObject()
    private var lastSave: MissionSave? = null
    private var lastLog: MissionLog? = null

    /** The table's records (record 0 the story), or empty when the ROM doesn't have it there. */
    fun records(c: MemoryReader, t: MissionTable): List<MissionRecord> = rom(c, t)?.records.orEmpty()

    /** A checklist mission's items (empty for other kinds). */
    fun items(c: MemoryReader, t: MissionTable, index: Int): List<MissionItem> = rom(c, t)?.items?.get(index).orEmpty()

    private fun rom(c: MemoryReader, t: MissionTable): Rom? {
        val head = runCatching { c.readCoreMemory(t.table, t.maxCount * 4) }.getOrNull() ?: return null
        val id = head.contentHashCode().toLong() shl 32 or (t.table and 0xFFFFFFFFL)
        roms[id]?.let { return it }
        val made = runCatching { readRom(c, t, head) }.getOrNull() ?: return null
        roms[id] = made
        return made
    }

    private fun readRom(c: MemoryReader, t: MissionTable, head: ByteArray): Rom {
        val records = mutableListOf<MissionRecord>()
        val items = HashMap<Int, List<MissionItem>>()
        val stages = HashMap<Int, List<Long>>()
        for (i in 0 until t.maxCount) {
            val p = u32le(head, i * 4)
            if (!Gfx.inRom(p)) break
            val b = c.readCoreMemory(p, 16)
            val rec = MissionRecord(
                index = i, name = u32le(b, 0), variable = u16le(b, 4),
                activeAt = b[6].toInt() and 0xFF, rewardAt = b[7].toInt() and 0xFF, doneAt = b[8].toInt() and 0xFF,
                person = b[9].toInt() and 0xFF, mapsec = b[10].toInt() and 0xFF, kind = b[11].toInt() and 0xFF,
                data = u32le(b, 12),
            )
            records += rec
            when (rec.kind) {
                MissionRecord.KIND_CHECKLIST -> if (Gfx.inRom(rec.data)) {
                    val list = mutableListOf<MissionItem>()
                    var at = rec.data + 4
                    while (list.size < MAX_ITEMS) {
                        val e = c.readCoreMemory(at, 16)
                        val text = u32le(e, 4)
                        if (!Gfx.inRom(text)) break
                        list += MissionItem(u32le(e, 0), text, u16le(e, 8), u16le(e, 10), u16le(e, 12), e[14].toInt() != 0, e[15].toInt() != 0)
                        at += 16
                    }
                    items[i] = list
                }
                MissionRecord.KIND_STAGES -> if (Gfx.inRom(rec.data)) {
                    val raw = c.readCoreMemory(rec.data, 4 * (rec.doneAt + 1).coerceAtMost(MAX_ITEMS))
                    stages[i] = (0 until raw.size / 4).map { u32le(raw, it * 4) }.takeWhile { Gfx.inRom(it) }
                }
            }
        }
        return Rom(records, items, stages)
    }

    /**
     * The log [save] makes of [t]: started missions only (the game's own ALL), in the table's order, the story first.
     * [nationalOf] turns a species id into its national dex number (a checklist's Pokémon to catch).
     */
    fun read(c: MemoryReader, t: MissionTable, save: MissionSave, nationalOf: (Int) -> Int): MissionLog? {
        val rom = rom(c, t) ?: return null
        if (rom.records.isEmpty()) return null
        synchronized(lock) {
            val same = lastSave?.sameAs(save) == true
            if (same) lastLog?.let { return it }
        }
        val missions = mutableListOf<Mission>()
        var story: Mission? = null
        for (rec in rom.records) {
            val value = save.variable(rec.variable)
            val state = rec.stateAt(value) ?: continue
            val m = mission(c, rec, value, state, save, rom, nationalOf)
            if (rec.isStory) story = m else missions += m
        }
        val line = if (story != null) story(c, t, save) else null
        val log = MissionLog(story, line, missions, save.names, t)
        synchronized(lock) { lastSave = save; lastLog = log }
        return log
    }

    private fun mission(
        c: MemoryReader, rec: MissionRecord, value: Int, state: MissionState, save: MissionSave, rom: Rom,
        nationalOf: (Int) -> Int,
    ): Mission = when (rec.kind) {
        MissionRecord.KIND_STAGES -> {
            val list = rom.stages[rec.index].orEmpty()
            Mission(rec.index, state, value, list.getOrNull(value.coerceAtMost(list.size - 1)) ?: 0L, null, null)
        }
        MissionRecord.KIND_STAT -> {
            val b = c.readCoreMemory(rec.data, 12)
            val goal = u32le(b, 4)
            Mission(rec.index, state, value, u32le(b, 8), goal, (goal - save.stat(u32le(b, 0).toInt())).coerceAtLeast(0))
        }
        MissionRecord.KIND_COUNT -> {
            val b = c.readCoreMemory(rec.data, 12)
            val goal = u32le(b, 4)
            Mission(rec.index, state, value, u32le(b, 8), (goal - save.variable(u16le(b, 0))).coerceAtLeast(0), null)
        }
        MissionRecord.KIND_CHECKLIST -> {
            val list = rom.items[rec.index].orEmpty()
            val done = list.map { if (it.keyIsSpecies) save.caught(nationalOf(it.key)) else save.flag(it.key) }
            Mission(rec.index, state, value, u32le(c.readCoreMemory(rec.data, 4), 0), null, done.count { !it }.toLong(), done)
        }
        MissionRecord.KIND_STORY -> Mission(rec.index, state, value, 0L, null, null)
        else -> Mission(rec.index, state, value, rec.data, null, null)
    }

    /** The game's own GetStory run on the side ([ThumbEval]), its flags and vars from [save]. */
    fun story(c: MemoryReader, t: MissionTable, save: MissionSave): StoryLine? {
        val eval = ThumbEval(c, mapOf(
            (t.varGet and 1L.inv()) to { a: IntArray -> save.variable(a[0] and 0xFFFF) },
            (t.flagGet and 1L.inv()) to { a: IntArray -> if (save.flag(a[0] and 0xFFFF)) 1 else 0 },
        ))
        val out = ThumbEval.SCRATCH
        eval.call(t.storyFn, out.toInt(), (out + 4).toInt(), (out + 8).toInt()) ?: return null
        val text = (eval.read32(out + 8) ?: return null).toLong() and 0xFFFFFFFFL
        val mapsec = eval.read8(out) ?: -1
        // A line the game builds in code hands back a function instead: [RomMissionText] reads only what's text.
        if (!Gfx.inRom(text)) return null
        return StoryLine(text, mapsec)
    }

    private const val MAX_ITEMS = 64
}
