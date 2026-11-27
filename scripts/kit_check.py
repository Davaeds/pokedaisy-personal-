#!/usr/bin/env python3
"""Checks a game kit on a computer before you share it (docs/game-kits/README.md; the app's own rules are
docs/plans/game-kits.md's).

    python3 scripts/kit_check.py <kit folder or .pdkit> [--rom <the game's ROM>]
    python3 scripts/kit_check.py --hash <ROM>           # what to put in [game] sha1 / crc32 / size / code

It reads the kit the way the app does: the same TOML (gen_gamedata.py's reader), every [config] field against
gamedata/schema/, the names a field may give against the values the app has (KitConfigsGen.kt), the number ranges, the
[wide] addresses against pk_wide.h, the pictures' names, sizes and PNG headers, and that nothing in it is a game's data.
With --rom it also checks the kit names that ROM. Exit 0 when the app would take it; else it says why, line by line.
This is a helper: the app checks again, and its word is the one that counts.
"""
import argparse
import hashlib
import io
import os
import re
import struct
import sys
import tempfile
import zipfile
import zlib

sys.path.insert(0, os.path.dirname(__file__))
import gen_gamedata as g  # noqa: E402

ROOT = g.ROOT
KIT_GEN = os.path.join(g.DATA, "KitConfigsGen.kt")
PK_WIDE_H = os.path.join(ROOT, "shared/src/commonMain/cpp/pk_wide.h")
LIMITS = {"package": 2 * 1024 * 1024, "unpacked": 4 * 1024 * 1024, "entries": 16, "toml": 256 * 1024,
          "picture": 256 * 1024, "side": 512, "pictures": 8, "label": 64}
PICTURE = re.compile(r"[a-z0-9_-]{1,32}\.png")
ID = re.compile(r"[a-z0-9][a-z0-9._-]{2,63}")
KINDS = {"FIRERED", "EMERALD", "UNBOUND", "GAIA", "RADICAL_RED", "ODYSSEY", "HEART_AND_SOUL", "LAZARUS", "ROWE",
         "EMERALD_ROGUE", "AMETHYST", "EMERALD_SEAGLASS", "CELIA", "TMT2", "SOULGOLD", "GLAZED", "IMPERIUM", "QUETZAL",
         "ORANGE_ISLANDS", "RECHARGED_YELLOW", "MARIOMON", "SWORD_SHIELD", "GS_CHRONICLES", "ELITE_REDUX", "TEAM_ROCKET",
         "WISHES", "DREAMSTONE", "MONOMYTH", "RHYTHM", "OOPS_ALL_EEVEES", "CERULEUM", "RECORDKEEPERS", "GEN3_EVOLVED",
         "HNS_LEGENDS"}
OFFICIAL = [False]   # --official: one of PokeDaisy's own kits (kits/official/), signed by scripts/sign_kit.py
LOGO = bytes([0x24, 0xFF, 0xAE, 0x51, 0x69, 0x9A, 0xA2, 0x21])


class Problems:
    def __init__(self):
        self.list = []

    def add(self, where, what):
        self.list.append(f"{where}: {what}")


# --- the ROM ---

def rom_facts(path):
    data = open(path, "rb").read()
    masked = bytearray(data)
    masked[0xC4:0xCA] = b"\0" * min(6, max(0, len(data) - 0xC4))
    plain = hashlib.sha1(data).hexdigest()
    game = hashlib.sha1(bytes(masked)).hexdigest()
    return {
        "sha1": plain, "game_sha1": game, "crc32": f"{zlib.crc32(data) & 0xFFFFFFFF:08x}", "size": len(data),
        "code": data[0xAC:0xB0].decode("ascii", "replace") if len(data) >= 0xB0 else "?",
        "title": data[0xA0:0xAC].decode("ascii", "replace").rstrip("\0"), "revision": data[0xBC] if len(data) > 0xBC else -1,
    }


def print_hash(path):
    f = rom_facts(path)
    print(f"title {f['title']!r}, code {f['code']}, revision {f['revision']}")
    sha1s = [f["sha1"]] + ([f["game_sha1"]] if f["game_sha1"] != f["sha1"] else [])
    print("[game]")
    print(f"code = '{f['code']}'")
    print("sha1 = [" + ", ".join(f"'{s}'" for s in sha1s) + "]")
    print(f"crc32 = '{f['crc32']}'")
    print(f"size = {f['size']}")
    if len(sha1s) > 1:
        print("# Two SHA-1s: the library hashes the file, the game the ROM with bytes 0xC4-0xC9 zeroed. List both.")


# --- what the app knows ---

def allowed_names():
    """{(class, field): {names}} and {class: {base names}} from KitConfigsGen.kt; and the config keys a kit may build on."""
    text = open(KIT_GEN, encoding="utf-8").read()
    names, bases = {}, {}
    # The generated functions are named kitRef<Class><Field>; read them with their names as written.
    for m in re.finditer(r"fun (kitRef\w+|kitBase\w+)\(name: String\)[^{]*= when \(name\) \{\n(.*?)\n    else ->", text, re.S):
        vals = set(re.findall(r'^\s+"((?:[^"\\]|\\.)*)" ->', m.group(2), re.M))
        (bases if m.group(1).startswith("kitBase") else names)[m.group(1)] = vals
    native = open(g.KOTLIN_OUT, encoding="utf-8").read()
    keys = set(re.findall(r'^    "([a-z0-9_]+)" -> NATIVE_', native.split("internal fun kitBaseConfig", 1)[1], re.M))
    return names, bases, keys


def wide_fields():
    text = open(PK_WIDE_H, encoding="utf-8").read()
    body = "    PK_WIDE_VMAP" + text.split("enum {\n    PK_WIDE_VMAP", 1)[1].split("    PK_WIDE_ADDRS,", 1)[0]
    return [n.lower() for n, c in re.findall(r"^\s+PK_WIDE_([A-Z0-9_]+),(.*)$", body, re.M) if "not an address" not in c]


def number_ok(v):
    return -0x10000 <= v <= 0x0E00FFFF


def address_ok(v):
    return v == 0 or 0x02000000 <= v <= 0x0203FFFF or 0x03000000 <= v <= 0x03007FFF or 0x08000000 <= v <= 0x09FFFFFF


# --- the kit ---

def load(path, p):
    """{name: bytes} of the kit (a folder or a .pdkit)."""
    files = {}
    if os.path.isdir(path):
        for n in sorted(os.listdir(path)):
            if n.startswith(".") or n == "README.md":
                continue
            fp = os.path.join(path, n)
            if os.path.isfile(fp):
                files[n] = open(fp, "rb").read()
    else:
        raw = open(path, "rb").read()
        if len(raw) > LIMITS["package"]:
            p.add(path, "bigger than 2 MB")
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            for info in z.infolist():
                if info.is_dir() or info.filename.startswith("__MACOSX/"):
                    continue
                if "/" in info.filename or "\\" in info.filename:
                    p.add(info.filename, "a kit's files sit at its top (no folders)")
                    continue
                files[info.filename] = z.read(info)
    return files


def check_files(files, p):
    if len(files) > LIMITS["entries"]:
        p.add("kit", f"{len(files)} files ({LIMITS['entries']} at most)")
    if sum(len(b) for b in files.values()) > LIMITS["unpacked"]:
        p.add("kit", "more than 4 MB unpacked")
    pictures = 0
    for n, b in files.items():
        if n not in ("kit.toml", "manifest.toml", "signature") and not PICTURE.fullmatch(n):
            p.add(n, "a kit holds kit.toml and PNGs named a-z 0-9 _ - only")
        if b[0x04:0x0C] == LOGO or b[0xC0:0xC8] == LOGO or b[0x104:0x10A] == bytes([0xCE, 0xED, 0x66, 0x66, 0xCC, 0x0D]):
            p.add(n, "holds a game cartridge's data: a kit never can")
        if PICTURE.fullmatch(n):
            pictures += 1
            if len(b) > LIMITS["picture"]:
                p.add(n, "bigger than 256 KB")
            if b[:8] != b"\x89PNG\r\n\x1a\n" or b[12:16] != b"IHDR":
                p.add(n, "isn't a PNG")
            else:
                w, h = struct.unpack(">II", b[16:24])
                if not (1 <= w <= LIMITS["side"] and 1 <= h <= LIMITS["side"]):
                    p.add(n, f"is {w} x {h} (512 x 512 at most)")
    if pictures > LIMITS["pictures"]:
        p.add("kit", f"{pictures} pictures ({LIMITS['pictures']} at most)")
    if "kit.toml" not in files:
        p.add("kit", "has no kit.toml")


def label(p, where, v):
    if not isinstance(v, str) or not v.strip() or len(v.strip()) > LIMITS["label"]:
        p.add(where, f"1 to {LIMITS['label']} characters")


def check_toml(text, p, rom):
    if len(text) > LIMITS["toml"]:
        p.add("kit.toml", "bigger than 256 KB")
    with tempfile.NamedTemporaryFile("w", suffix=".toml", delete=False, encoding="utf-8") as tf:
        tf.write(text)
    try:
        tables = g.read_toml(tf.name)
    except g.GameDataError as e:
        p.add("kit.toml", str(e).split(": ", 1)[-1])
        return
    finally:
        os.unlink(tf.name)
    by = {t["name"]: t for t in tables}
    ent = lambda name: {k: (v, line) for k, v, _, _, line in by[name]["entries"]} if name in by else {}
    builds = sorted({m.group(1) for n in by for m in [re.fullmatch(r"build\.([a-z0-9_-]{1,32})(\..*)?", n)] if m})
    for name in by:
        ok = name in ("", "kit", "game", "config", "wide", "names") or name.startswith("config.") or any(
            name == f"build.{b}" or name in (f"build.{b}.wide", f"build.{b}.names") or name == f"build.{b}.config"
            or name.startswith(f"build.{b}.config.") for b in builds)
        if not ok:
            p.add(f"[{name}]", "a kit has no such table")
    top = ent("")
    if top.get("format", (None,))[0] != 1:
        p.add("format", "must be 1")
    for k in top:
        if k != "format":
            p.add(k, "isn't a key the kit's top has")
    kit = ent("kit")
    if not kit:
        p.add("[kit]", "missing")
    kid = kit.get("id", ("",))[0]
    if not ID.fullmatch(str(kid)):
        p.add("kit.id", "3 to 64 of a-z, 0-9, . _ -")
    if str(kid).startswith("official.") != OFFICIAL[0]:
        p.add("kit.id", "official. ids are for kits PokeDaisy signs" if not OFFICIAL[0] else "an official kit's id starts with official.")
    label(p, "kit.name", kit.get("name", (None,))[0])
    label(p, "kit.author", kit.get("author", (None,))[0])
    if not isinstance(kit.get("version", (None,))[0], int) or not 1 <= kit["version"][0] <= 1_000_000:
        p.add("kit.version", "a number from 1")
    for k in kit:
        if k not in ("id", "name", "author", "version"):
            p.add(f"kit.{k}", "isn't something [kit] has")
    game = ent("game")
    if not game:
        p.add("[game]", "missing")
    label(p, "game.title", game.get("title", (None,))[0])
    if "version" in game:
        label(p, "game.version", game["version"][0])
    if game.get("engine", (None,))[0] not in ("firered", "emerald"):
        p.add("game.engine", "firered or emerald")
    if "kind" in game and game["kind"][0] not in KINDS:
        p.add("game.kind", f"one of {', '.join(sorted(KINDS))}")
    listed = lambda k: [game[k][0]] if isinstance(game.get(k, (None,))[0], (str, int)) else (game.get(k, ([],))[0] or [])
    sha1s = [s.lower() for s in listed("sha1")]
    crcs = [c.lower() for c in listed("crc32")]
    sizes = listed("size")
    if not sha1s and not crcs and not builds:
        p.add("game", "name the game by sha1 or crc32 (kit_check.py --hash <ROM> prints them)")
    for s in sha1s:
        if not re.fullmatch(r"[0-9a-f]{40}", s):
            p.add("game.sha1", f"{s!r} isn't 40 hex digits")
    for c in crcs:
        if not re.fullmatch(r"[0-9a-f]{8}", c):
            p.add("game.crc32", f"{c!r} isn't 8 hex digits")
    for k in game:
        if k not in ("title", "version", "engine", "kind", "code", "sha1", "crc32", "size"):
            p.add(f"game.{k}", "isn't something [game] has")
    for b in builds:
        bt = ent(f"build.{b}")
        for k in bt:
            if k not in ("title", "version", "engine", "kind", "code", "sha1", "crc32", "size"):
                p.add(f"build.{b}.{k}", "isn't something a build has")
        bl = lambda k: [bt[k][0]] if isinstance(bt.get(k, (None,))[0], str) else (bt.get(k, ([],))[0] or [])
        if not bl("sha1") and not bl("crc32"):
            p.add(f"[build.{b}]", "names its ROM by sha1 or crc32")
        sha1s += [x.lower() for x in bl("sha1")]
        crcs += [x.lower() for x in bl("crc32")]
        if f"build.{b}.config" in by and any(e[0] == "base" for e in by[f"build.{b}.config"]["entries"]):
            p.add(f"build.{b}.config.base", "a build's config builds on the kit's (no base)")
    if rom:
        f = rom_facts(rom)
        if not ({f["sha1"], f["game_sha1"]} & set(sha1s) or f["crc32"] in crcs):
            p.add("game", f"doesn't name {os.path.basename(rom)} (sha1 {f['sha1']}, crc32 {f['crc32']})")
        if sizes and f["size"] not in sizes:
            p.add("game.size", f"the ROM is {f['size']} bytes")
        if "code" in game and game["code"][0] != f["code"]:
            p.add("game.code", f"the ROM's is {f['code']}")
    check_config(by, p, "config")
    for b in builds:
        if f"build.{b}.config" in by:
            check_config(by, p, f"build.{b}.config", inherit=True)
    for t in ["names"] + [f"build.{b}.names" for b in builds]:
        if t in by:
            check_names(ent(t), p, t)
    if "wide" in by:
        fields = wide_fields()
        for k, (v, line) in ent("wide").items():
            if k == "base":
                if not re.fullmatch(r"[0-9a-f]{8}", str(v).lower()):
                    p.add(f"wide.base (line {line})", "the CRC32 of a game EXPAND knows, 8 hex digits")
            elif k not in fields:
                p.add(f"wide.{k} (line {line})", "isn't an address EXPAND has (pk_wide.h)")
            elif not isinstance(v, int) or not address_ok(v):
                p.add(f"wide.{k} (line {line})", "isn't in the GBA's RAM or ROM")
        if "base" not in ent("wide"):
            p.add("[wide]", "needs base")


NAME_KEYS = {"species": "rom", "speciesCount": "count", "speciesNameLength": "len", "baseStats": "rom", "moves": "rom",
             "moveCount": "count", "moveNameLength": "len", "battleMoves": "rom", "items": "rom", "itemCount": "count",
             "itemStride": "stride", "typeChart": "rom", "mixedCase": "bool"}


def check_names(t, p, where):
    for k, (v, line) in t.items():
        kind = NAME_KEYS.get(k)
        w = f"{where}.{k} (line {line})"
        if kind is None:
            p.add(w, "isn't something [names] has")
        elif kind == "bool":
            if not isinstance(v, bool):
                p.add(w, "true or false")
        elif not isinstance(v, int) or isinstance(v, bool):
            p.add(w, "a number")
        elif kind == "rom" and v != 0 and not 0x08000000 <= v <= 0x09FFFFFF:
            p.add(w, "isn't in the ROM")
        elif kind == "count" and not 0 <= v <= 4096:
            p.add(w, "0 to 4096")
        elif kind == "len" and not 4 <= v <= 32:
            p.add(w, "4 to 32")
        elif kind == "stride" and not 16 <= v <= 64:
            p.add(w, "16 to 64")
    for table, count in (("species", "speciesCount"), ("baseStats", "speciesCount"), ("moves", "moveCount"),
                         ("battleMoves", "moveCount"), ("items", "itemCount")):
        if t.get(table, (0,))[0] and not t.get(count, (0,))[0]:
            p.add(f"{where}.{count}", f"is needed with {table}")


def check_config(by, p, root="config", inherit=False):
    if root not in by:
        p.add(f"[{root}]", "missing")
        return
    names, bases, keys = allowed_names()
    schema = g.load_schema(g.CONFIG_SCHEMA)

    def walk(tname, s, cls):
        t = by[tname]
        entries = [e for e in t["entries"] if e[0] != "base"]
        base = next((e[1] for e in t["entries"] if e[0] == "base"), None)
        if tname == root and inherit:
            pass
        elif tname == "config":
            if base is not None and base not in keys:
                p.add("config.base", f"{base!r} isn't a game the app has (or it's a blocked one)")
        elif base is not None and base not in bases.get(f"kitBase{cls}", set()):
            p.add(f"{tname}.base", f"{base!r} isn't a {cls} the app has")
        for name, value, _, _, line in entries:
            where = f"{tname}.{name} (line {line})"
            f = s["fields"].get(name)
            if f is None:
                p.add(where, f"isn't a {cls} field (gamedata/schema/{s['name']}.toml)")
                continue
            try:
                g.check_value(value, f["type"], f["nullable"], where, name)
            except g.GameDataError as e:
                p.add(where, str(e).split(": ", 1)[-1])
                continue
            fn = f"kitRef{cls}{name[:1].upper()}{name[1:]}"
            named = value.get("ref") or value.get("kotlin") if isinstance(value, dict) else \
                value if f["type"] == "ref" and isinstance(value, str) and value != g.NONE else None
            if named is not None and named not in names.get(fn, set()):
                p.add(where, f"{named[:60]!r} isn't a value the app has for it")
            if isinstance(value, dict) and "from" in value and value["from"] not in keys:
                p.add(where, f"from {value['from']!r} isn't a game the app has")
            nums = [value] if isinstance(value, int) and not isinstance(value, bool) else \
                [x for x in value if isinstance(x, int)] if isinstance(value, list) else []
            for n in nums:
                if not number_ok(n):
                    p.add(where, f"{n:#x} is out of range")
        for sub in sorted(by):
            if sub.startswith(tname + ".") and sub.count(".") == tname.count(".") + 1:
                field = sub.rsplit(".", 1)[1]
                f = s["fields"].get(field)
                if f is None or "record" not in f:
                    p.add(f"[{sub}]", "isn't a record a config spells out")
                    continue
                rs = g.load_schema(f["record"])
                walk(sub, rs, rs["class"])

    walk(root, schema, schema["class"])
    if not inherit and next((e[1] for e in by[root]["entries"] if e[0] == "base"), None) is None:
        missing = [n for n, f in schema["fields"].items() if f["required"] and n not in {e[0] for e in by["config"]["entries"]}]
        if missing:
            p.add("config", f"has no base, so it must set {', '.join(missing)}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("kit", nargs="?")
    ap.add_argument("--rom")
    ap.add_argument("--hash", metavar="ROM")
    ap.add_argument("--official", action="store_true", help="one of PokeDaisy's own kits (kits/official/)")
    a = ap.parse_args()
    OFFICIAL[0] = a.official
    if a.hash:
        print_hash(a.hash)
        return
    if not a.kit:
        ap.print_help()
        return
    p = Problems()
    files = load(a.kit, p)
    check_files(files, p)
    if "kit.toml" in files:
        try:
            text = files["kit.toml"].decode("utf-8")
        except UnicodeDecodeError:
            p.add("kit.toml", "isn't UTF-8 text")
        else:
            check_toml(text, p, a.rom)
    if p.list:
        print(f"kit_check: {len(p.list)} problem(s)")
        for line in p.list:
            print("  " + line)
        sys.exit(1)
    print("kit_check: the app would take it" + (f" for {os.path.basename(a.rom)}" if a.rom else ""))


if __name__ == "__main__":
    main()
