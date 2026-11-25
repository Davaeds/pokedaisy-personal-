#!/usr/bin/env python3
"""The MISSIONS tab for Odyssey (Missions.kt's LAYOUT_FLAG_QUESTS): writes gamedata/gen3/records/missions_odyssey.toml from
the player's Odyssey v4.1.1 ROM - addresses only, never the game's text.

Odyssey's START > QUESTS lists side quests from a table of 16-byte records: name, text, the flag that puts the quest on
the list, the flag that marks it done, the person shown beside it. Its first page shows the open ones (unlock flag set,
done flag not), SELECT's red page the done ones (checked headless on the user's save: the odyssey_quests fixture). The
table is found by its first record ("Talk to me!") and checked record by record; flags 0x900 and up are CFRU's at
0x0202652C (the game's GetFlagPointer, 0x0806E5C1, asked headless), the rest SaveBlock1's (+0xEE0).

  python3 scripts/gen_odyssey_missions.py "<Odyssey (v4.1.1).gba>"           # writes the record
  python3 scripts/gen_odyssey_missions.py "<Odyssey (v4.1.1).gba>" --check   # fails if it's stale
"""
import os
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "gamedata", "gen3", "records", "missions_odyssey.toml")
ROM = 0x08000000
FIRST = bytes([0xCE, 0xD5, 0xE0, 0xDF, 0x00, 0xE8, 0xE3, 0x00, 0xE1, 0xD9, 0xAB, 0xFF])  # "Talk to me!"
FLAGS_ADDR, FLAGS_FIRST, FLAGS_COUNT = 0x0202652C, 0x900, 0x1000
LOW_FLAGS_OFF = 0xEE0


def u32(b, o): return struct.unpack_from("<I", b, o)[0]
def fail(msg): sys.exit(f"gen_odyssey_missions: {msg}")


def main():
    if len(sys.argv) < 2:
        fail(__doc__)
    rom = open(sys.argv[1], "rb").read()
    n = len(rom)
    def in_rom(p): return ROM <= p < ROM + n
    s = rom.find(FIRST)
    if s < 0:
        fail("no quest named Talk to me!")
    p = struct.pack("<I", ROM + s)
    table = rom.find(p)
    while table != -1 and (table % 4 or not in_rom(u32(rom, table + 4))):
        table = rom.find(p, table + 1)
    if table < 0:
        fail("no table starts with Talk to me!")
    count = 0
    while in_rom(u32(rom, table + 16 * count)) and in_rom(u32(rom, table + 16 * count + 4)) \
            and u32(rom, table + 16 * count + 12) < 0x400:
        count += 1
    if count < 30:
        fail(f"only {count} records")
    text = "\n".join([
        "# The MISSIONS tab's Odyssey table (Missions.kt's LAYOUT_FLAG_QUESTS, docs/plans/missions-tab.md): written by",
        "# scripts/gen_odyssey_missions.py from the Odyssey v4.1.1 ROM - addresses only, the text is read from the ROM.",
        "",
        "[record.MISSIONS_ODYSSEY]",
        "schema = 'gen3_missions'",
        f"table = 0x{ROM + table:08X}",
        f"maxCount = {count}",
        "layout = 2",
        f"flagsAddr = 0x{FLAGS_ADDR:08X}",
        f"flagsFirst = 0x{FLAGS_FIRST:X}",
        f"flagsCount = 0x{FLAGS_COUNT:X}",
        f"lowFlagsOff = 0x{LOW_FLAGS_OFF:X}",
        "",
    ])
    if "--check" in sys.argv:
        if not os.path.exists(OUT) or open(OUT, encoding="utf-8").read() != text:
            fail(f"{OUT} is stale: rerun without --check")
        return
    open(OUT, "w", encoding="utf-8").write(text)
    print(f"wrote {OUT}: {count} quests")


if __name__ == "__main__":
    main()
