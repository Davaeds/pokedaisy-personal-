#!/usr/bin/env python3
"""Writes website/src/lib/saves/ds-data.json: what the /cloud/ pages need to read a DS save (Diamond / Pearl /
Platinum / HeartGold / SoulSilver, Black / White / Black 2 / White 2) beyond the save itself. Numbers and the games'
own English names only (no art, no prose), read from the player's own carts, like scripts/gen_gen5_tables.py:

    python3 -I scripts/gen_web_ds_data.py <Black 2.nds> <Black.nds> <Platinum.nds> <HeartGold.nds>
                                          # (USA, Europe) / (USA) carts, rev 0 (Platinum rev 1)

Species are National Dex numbers (the saves keep them so). Gen 4's species, moves, items and abilities keep their ids in
Gen 5, so Black 2's lists (the last of them) serve every DS game:
  - Black 2 (IREO): text /a/0/0/2 (species 90, moves 403, items 64, abilities 374); personal /a/0/1/6 (0x4C-byte
    records: base stats +0..5 in the games' order HP / Atk / Def / Speed / Sp. Atk / Sp. Def, types +6 / +7, gender
    ratio +0x12, growth rate +0x15, abilities +0x18 / +0x19 / hidden +0x1A); moves /a/0/2/1 (type +0, category +2:
    0 status / 1 physical / 2 special, power +3, accuracy +4, PP +5); its Unova Dex (personal member 709);
  - Black (IRBO): the first Unova Dex (personal member 668), a u16 per species, 999 = not in it;
  - Platinum (CPUE rev 1): Sinnoh's numbers, /poketool/pl_pokezukan.narc member 0 (a u16 per species, 0 = not); Gen 4's
    moves, /poketool/waza/pl_waza_tbl.narc (category +2, power +3, type +4, accuracy +5, PP +6: Gen 5 changed some, as
    Petal Dance's PP and power), named by Black 2's list;
  - HeartGold (IPKE): Johto's, /a/1/3/8 member 0.
Gen 4's text characters come from the app's Gen4Charmap.kt (pret's charmap.txt), and its item names from the app's
Gen4TablesHeartGold.kt (Gen 5 kept the ids but renamed the mail and filled the unused ones). Type ids are the app's (Gen 3's):
Gen 5's skip ??? (9), so 9 and up move up by one.
"""
import importlib.util
import json
import os
import re
import struct
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "website/src/lib/saves/ds-data.json")
CHARMAP = os.path.join(ROOT, "shared/src/commonMain/kotlin/com/pokedaisy/app/companion/data/Gen4Charmap.kt")
DATA = os.path.join(ROOT, "shared/src/commonMain/kotlin/com/pokedaisy/app/companion/data")
GEN4_ITEMS = os.path.join(ROOT, "shared/src/commonMain/kotlin/com/pokedaisy/app/companion/data/Gen4TablesHeartGold.kt")

spec = importlib.util.spec_from_file_location("gen5", os.path.join(ROOT, "scripts/gen_gen5_tables.py"))
gen5 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gen5)
Rom, text5, gen3_type = gen5.Rom, gen5.text5, gen5.gen3_type


def u16(b, o):
    return struct.unpack_from("<H", b, o)[0]


def cart(rom, code, rev):
    assert rom.d[0xC:0x10] == code and rom.d[0x1E] == rev, f"not {code.decode()} rev {rev}"


def black2(rom):
    cart(rom, b"IREO", 0)
    texts = rom.narc("/a/0/0/2")
    species = text5(texts[90])
    moves = text5(texts[403])
    items = text5(texts[64])
    abilities = text5(texts[374])
    assert species[495] == "Snivy" and moves[1] == "Pound" and items[4] == "Poké Ball", "text banks"
    assert abilities[1] == "Stench" and abilities[164] == "Teravolt", (abilities[1], abilities[164:165])
    personal = rom.narc("/a/0/1/6")
    base, types, genders, growth, abil = [], [], [], [], []
    for i in range(650):
        p = personal[i]
        base += list(p[0:6])
        types.append([gen3_type(p[6]), gen3_type(p[7])])
        genders.append(p[0x12])
        growth.append(p[0x15])
        abil.append([p[0x18], p[0x19], p[0x1A]])
    assert base[6 * 6:6 * 6 + 6] == [78, 84, 78, 100, 109, 85], base[36:42]   # CHARIZARD: HP .. Sp. Def, Speed 4th
    assert types[635] == [17, 16] and growth[1] == 3 and abil[1][0] == 65, (types[635], growth[1], abil[1])
    move_data = rom.narc("/a/0/2/1")
    move_list = [None]
    for i in range(1, len(moves)):
        m = move_data[i]
        move_list.append({"name": moves[i], "type": gen3_type(m[0]), "category": m[2], "power": m[3], "accuracy": m[4], "pp": m[5]})
    assert move_list[1] == {"name": "Pound", "type": 0, "category": 1, "power": 40, "accuracy": 100, "pp": 35}, move_list[1]
    assert move_list[559]["name"] == "Fusion Bolt"
    regional = personal[709]
    unova2 = [0 if u16(regional, s * 2) == 999 else u16(regional, s * 2) + 1 for s in range(650)]
    return {
        "species": [s if i else "" for i, s in enumerate(species[:650])],
        "types": types, "baseStats": base, "genderRatios": genders, "growth": growth, "abilities": abil,
        "abilityNames": ["" if i == 0 else a for i, a in enumerate(abilities[:165])],
        "moves": move_list[:560],
        "items": ["" if (not n or n == "???") else n for n in items],
        "unova2": unova2,
    }


def black(rom):
    cart(rom, b"IRBO", 0)
    regional = rom.narc("/a/0/1/6")[668]
    unova = [0 if u16(regional, s * 2) == 999 else u16(regional, s * 2) + 1 for s in range(650)]
    # The Unova Dex starts with VICTINI at 000 (stored 0), SNIVY 001: here 1 and 2, so a 0 means "not in it".
    assert unova[494] == 1 and unova[495] == 2, unova[494:496]
    return unova


def regional_member(rom, path, last):
    r = rom.narc(path)[0]
    return [u16(r, s * 2) if s * 2 + 2 <= len(r) else 0 for s in range(last + 1)]


def platinum(rom):
    cart(rom, b"CPUE", 1)
    sinnoh = regional_member(rom, "/poketool/pl_pokezukan.narc", 493)
    assert sinnoh[387] == 1 and sinnoh[25] > 0, (sinnoh[387], sinnoh[25])   # TURTWIG 001
    waza = rom.narc("/poketool/waza/pl_waza_tbl.narc")
    moves = [None] + [{"category": waza[i][2], "power": waza[i][3], "type": waza[i][4], "accuracy": waza[i][5], "pp": waza[i][6]} for i in range(1, 468)]
    assert moves[1] == {"category": 0, "power": 40, "type": 0, "accuracy": 100, "pp": 35}, moves[1]
    assert moves[80]["pp"] == 20 and moves[80]["power"] == 90, moves[80]   # PETAL DANCE in Gen 4
    return sinnoh, moves


def heartgold(rom):
    cart(rom, b"IPKE", 0)
    johto = regional_member(rom, "/a/1/3/8", 493)
    assert johto[152] == 1 and johto[1] == 231 and johto[387] == 0, (johto[152], johto[1])   # CHIKORITA 001, BULBASAUR 231, no TURTWIG
    return johto


def charmap():
    """GEN4_CHAR_CODES / VALUES (Kotlin string literals) -> {code: character} for the one-character ones."""
    text = open(CHARMAP, encoding="utf-8").read()

    def literal(name):
        body = re.search(name + r' = "((?:[^"\\]|\\.)*)"', text).group(1)
        return re.sub(r"\\u([0-9A-Fa-f]{4})", lambda m: chr(int(m.group(1), 16)), body)

    codes = literal("GEN4_CHAR_CODES")
    values = literal("GEN4_CHAR_VALUES").split("\u0000")
    out = {}
    for c, v in zip(codes, values):
        if len(v) == 1:
            out[str(ord(c))] = v
    assert out[str(0x0121)] == "0" and out[str(0x012B)] == "A" and out[str(0x0145)] == "a", "charmap"
    return out


def gen4_items():
    text = open(GEN4_ITEMS, encoding="utf-8").read()
    start = text.index("(", text.index("val itemNamesHeartGold"))
    pairs = {int(a): b for a, b in re.findall(r'(\d+) to "((?:[^"\\]|\\.)*)"', text[start:text.index("\n)", start)])}
    out = ["" if pairs.get(i, "???") == "???" else pairs[i] for i in range(max(pairs) + 1)]
    assert out[4] == "Poké Ball" and out[137] == "Grass Mail", (out[4], out[137])
    return out


def int_array(file, decl):
    """A Kotlin intArrayOf(...)'s numbers."""
    text = open(os.path.join(DATA, file), encoding="utf-8").read()
    start = text.index("(", text.index(decl))
    return [int(n) for n in re.findall(r"\d+", text[start:text.index(")", start)])]


def main():
    if len(sys.argv) != 5:
        sys.exit(__doc__)
    data = black2(Rom(sys.argv[1]))
    data["unova"] = black(Rom(sys.argv[2]))
    data["sinnoh"], gen4_moves = platinum(Rom(sys.argv[3]))
    data["gen4Moves"] = [None] + [{"name": data["moves"][i]["name"], **gen4_moves[i]} for i in range(1, 468)]
    data["johto"] = heartgold(Rom(sys.argv[4]))
    data["gen4Chars"] = charmap()
    data["gen4Items"] = gen4_items()
    # The move each machine teaches: Gen 4's TM01..TM92 + HM01..HM08 (items 328..427), Gen 5's TM01..TM95 + HM01..HM06
    # (items 328..419, 618..620, 420..425): the app's tables, each checked against its cart there.
    data["gen4Machines"] = int_array("Gen4TablesHeartGold.kt", "val tmMovesHeartGold")
    data["gen5Machines"] = int_array("Gen5DexBlack.kt", "val tmMovesBlack")
    assert len(data["gen4Machines"]) == 100 and len(data["gen5Machines"]) == 101
    data = {"_generated": "by scripts/gen_web_ds_data.py from the player's own carts - do not edit by hand", **data}
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        f.write("\n")
    print("wrote", OUT)


if __name__ == "__main__":
    main()
