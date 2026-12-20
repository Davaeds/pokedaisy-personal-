#!/usr/bin/env python3
"""What works where: support/*.toml, checked against the code, written as website/src/data/support.json.

    python3 scripts/gen_support.py            # write the JSON (after the checks)
    python3 scripts/gen_support.py --check    # fail on a wrong or stale answer (make gen-check, CI)
    python3 scripts/gen_support.py --open     # the games nobody has tried on a build, and the cells nothing checks

support/README.md says how the two files are written. The checks, each naming what to change:
  - the tables are well formed, every build a feature's systems need has an answer, manual links point at a heading;
  - a build's code says the same as its answer where the feature names a flag (iOS's overrides, the C cores' host.*,
    the DS and 3DS cores' shell.has*);
  - every row of SETTINGS' groups and every NewFeatures id belongs to a feature, or is listed as not being one;
  - every column of docs/ROM_FEATURES.md has a feature, and every row all its cells;
  - every DOWNLOAD card has a device;
  - every GBA / Game Boy game of compat.json the C cores don't know is a [[limit]], and the DS carts match theirs.
It proves a feature is wired, not that it plays right, and it reads no ROM.
"""
import json
import re
import sys
import tomllib
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "website/src/data/support.json"
KOTLIN = ROOT / "shared-ui/src/commonMain/kotlin/com/pokedaisy/app/companion"
VERSION = re.compile(r"^\d+\.\d+\.\d+(\.\d+)?$")
STATES = {"none", "basic", "unchecked"}

problems = []


def bad(where, what):
    problems.append(f"{where}: {what}")


def read(path):
    return (ROOT / path).read_text(encoding="utf-8")


def answers(feature, build, cell, systems):
    """A cell as {system: {state, since?, note?}} over [systems], the ones this build plays and the feature has."""
    where = f"features.toml: {feature}, {build}"
    out = {s: {"state": "no"} for s in systems}
    for part in cell if isinstance(cell, list) else [cell]:
        if isinstance(part, str):
            part = {"since": part}
        extra = set(part) - {"since", "state", "systems", "note"}
        if extra:
            bad(where, f"unknown {', '.join(sorted(extra))}")
        since = part.get("since", "")
        if since not in ("yes", "no") and not VERSION.match(since):
            bad(where, f'"{since}" is not a version, "yes" or "no"')
        if part.get("state", "part") != "part":
            bad(where, f'state is "part" or left out, not "{part["state"]}"')
        if part.get("state") == "part" and not part.get("note"):
            bad(where, "a part needs a note saying which part")
        for s in part.get("systems", systems):
            if s not in out:
                bad(where, f"{s} is not a system this build plays the feature on")
                continue
            got = {"state": "no" if since == "no" else part.get("state", "yes")}
            if VERSION.match(since):
                got["since"] = since
            if part.get("note"):
                got["note"] = part["note"]
            out[s] = got
    return out


# ---- what the code says ------------------------------------------------------------------------------------------------

def strip_comments(text):
    return re.sub(r"/\*.*?\*/|//[^\n]*", "", text, flags=re.S)


def assigned(text, owner, name):
    """The values [owner].[name] is given, a chain (a = b = false) by its last one."""
    return [re.split(r"(?<![=!<>])=(?!=)", m.group(1))[-1].strip() for m in
            re.finditer(rf"\b{owner}(?:\.|->)(?:{name})\s*=(?!=)\s*([^;]+);", text)]


def is_off(value):
    return value in ("false", "0")


def code_says(kind, name, build, text, shell_header):
    """Whether the build's code switches [name] on, or None where it never mentions it and that settles nothing."""
    if kind == "app":
        m = re.search(rf"override va[lr] {name}\b([^\n]*)", text)
        return bool(m) and not re.search(r"^\s*(:[^=]+)?(get\(\) *)?= *(false|null|emptyList\(\))\s*$", m.group(1))
    if kind == "core":
        return any(not is_off(v) for v in assigned(text, "host", name))
    default = re.search(rf"\b{name}=(true|false)\b", shell_header)
    if not default:
        bad("features.toml", f"no shell flag {name} in linux/libretro-ds/companion_ui.h")
        return None
    values = assigned(text, "shell", name)
    return any(not is_off(v) for v in values) or (default.group(1) == "true" and not values)


FLAG_BUILDS = {
    "app": ["ios"], "core": ["desktop", "homebrew", "vita"], "ds": ["ds-melonds", "ds-dsperate", "desktop-3ds"],
}


def check_flags(features, builds):
    """Each flag against its answer. Returns how many pairs were compared."""
    text = {b: strip_comments("\n".join(read(p) for p in d["source"])) for b, d in builds.items()}
    header = strip_comments(read("linux/libretro-ds/companion_ui.h"))
    android_only = set(re.search(r"ANDROID_ONLY = setOf\(([^)]*)\)", read(KOTLIN / "SharedSetting.kt")).group(1).split(", "))
    compared, named_shared = 0, set()
    for f in features:
        for kind, name in f.get("flag", {}).items():
            if kind == "shared":
                named_shared.add(name)
                if (name in android_only) == (f["on"].get("ios", "no") != "no"):
                    bad(f"features.toml: {f['id']}, ios", f"SharedSetting.ANDROID_ONLY says otherwise ({name})")
                compared += 1
                continue
            if kind not in FLAG_BUILDS:
                bad(f"features.toml: {f['id']}", f'unknown flag kind "{kind}"')
                continue
            for build in FLAG_BUILDS[kind]:
                if build not in f["on"]:
                    continue
                said = code_says(kind, name, build, text[build], header)
                if said is None:
                    continue
                compared += 1
                got = answers(f["id"], build, f["on"][build], [s for s in builds[build]["systems"] if s in f["systems"]])
                has = any(a["state"] != "no" for a in got.values())
                if said != has:
                    bad(f"features.toml: {f['id']}, {build}",
                        f"says {'it has it' if has else 'no'}, but {builds[build]['source'][0]} "
                        f"{'switches ' + name + ' on' if said else 'never switches ' + name + ' on'}")
                elif kind == "core" and "gb" in got and got["gb"]["state"] != "no":
                    values = [v for v in assigned(text[build], "host", name) if not is_off(v)]
                    if values and all(re.match(r"PD_BE_IS_GBA\(\) *(&&|$)", v) for v in values):
                        bad(f"features.toml: {f['id']}, {build}", f"says gb too, but {name} is for GBA games only")
    for name in android_only - named_shared:
        bad("features.toml", f'no feature has flag shared = "{name}" (SharedSetting.ANDROID_ONLY)')
    return compared


def check_names(features, others):
    """Every settings row and NewFeatures id is a feature's, or listed as not one."""
    rows = read(KOTLIN / "ui/SettingRows.kt")
    consts = dict(re.findall(r'const val (\w+_PAGE) = "([^"]+)"', rows))
    labels = set()
    for start in ("val SETTINGS_GROUPS", "val SETTINGS_PAGES"):
        at = rows.index(start)
        block = strip_comments(rows[at:rows.index("\n)", at)])
        for body in re.findall(r"listOf\(((?:[^()])*)\)", block):
            labels |= {consts.get(x, x.strip('"')) for x in re.findall(r'"[^"]+"|\b\w+_PAGE\b', body)}
    ids = set(re.findall(r'const val (\w+) *= *"', read(KOTLIN / "NewFeatures.kt")))
    for what, known, key in (("settings row", labels, "labels"), ("NewFeatures id", ids, "new")):
        named = [n for f in features + others for n in f.get(key, [])]
        for n in sorted(known - set(named)):
            bad("features.toml", f"no feature names the {what} {n}: give it one, or list it under [[not-feature]]")
        for n in sorted(set(named) - known):
            bad("features.toml", f"{n} is not a {what} any more")
        for n in sorted({n for n in named if named.count(n) > 1}):
            bad("features.toml", f"the {what} {n} is named twice")


def check_games(features):
    """docs/ROM_FEATURES.md: every row has all its cells, every column a feature."""
    lines = read("docs/ROM_FEATURES.md").split("\n")
    head = next(i for i, line in enumerate(lines) if re.match(r"^\|\s*Game\s*\|\s*Version\s*\|", line))
    cells = lambda line: [c.strip() for c in line.strip().strip("|").split("|")]
    columns = cells(lines[head])[2:]
    for i in range(head + 2, len(lines)):
        if not lines[i].startswith("|"):
            break
        row = cells(lines[i])
        if len(row) != len(columns) + 2 or "" in row:
            bad(f"docs/ROM_FEATURES.md:{i + 1}", f"{row[0]} has {len(row) - 2} cells for {len(columns)} features")
    used = {f["column"] for f in features if "column" in f}
    for c in set(columns) - used:
        bad("features.toml", f'no feature has column = "{c}" (docs/ROM_FEATURES.md)')
    for c in used - set(columns):
        bad("features.toml", f'docs/ROM_FEATURES.md has no column "{c}"')


def check_manual(features, devices):
    def headings(page):
        out = set()
        for line in read(f"docs/manual/{page}").split("\n"):
            m = re.match(r"^#{2,6}\s+(.+?)\s*$", line)
            if m:  # github-slugger's way, which the site uses: letters, digits, "-" and "_" kept, each space a dash
                text = re.sub(r"[`*]", "", m.group(1)).lower()
                out.add("".join(c for c in text if c in " -_" or unicodedata.category(c)[0] in "LNM").replace(" ", "-"))
        return out
    seen = {}
    links = [(f"features.toml: {f['id']}", f["manual"]) for f in features]
    links += [(f"platforms.toml: {d}", v["guide"]) for d, v in devices.items()]
    for where, link in links:
        page, _, anchor = link.partition("#")
        if not (ROOT / "docs/manual" / page).exists():
            bad(where, f"docs/manual/{page} doesn't exist")
            continue
        seen.setdefault(page, headings(page) if anchor else None)
        if anchor:
            if seen[page] is None:
                seen[page] = headings(page)
            if anchor not in seen[page]:
                bad(where, f"docs/manual/{page} has no heading for #{anchor}")


def game_key(game):
    return game["title"], game.get("version") or ""


def check_limits(limits, compat, builds):
    """The C cores' own list (3ds/core/pd_game.c) against the [[limit]]s: all three of its builds read games by it."""
    core = read("3ds/core/pd_game.c").lower()
    games = compat["hacks"] + compat["gameBoy"]
    unread = {game_key(g) for g in games if g["sha1"] not in core}
    listed = {}
    for limit in limits:
        if limit["state"] not in STATES:
            bad("platforms.toml", f'a limit\'s state is one of {", ".join(sorted(STATES))}, not "{limit["state"]}"')
        for b in limit["builds"]:
            if b not in builds:
                bad("platforms.toml", f"a limit names an unknown build, {b}")
        for name in limit["games"]:
            title, _, version = name.partition("|")
            keys = {game_key(g) for g in games if g["title"] == title and (not version or g.get("version") == version)}
            if not keys:
                bad("platforms.toml", f"limit: compat.json has no {name} (renamed, removed or blocked?)")
            if keys - unread:
                bad("platforms.toml", f"limit: the C cores read {name} now (3ds/core/pd_game.c): take it out")
            for k in keys:
                if k in listed:
                    bad("platforms.toml", f"limit: {name} is listed twice")
                listed[k] = limit["state"]
    for title, version in sorted(unread - set(listed)):
        bad("platforms.toml", f"the C cores don't know {title} {version}".rstrip() +
            ": add it to their list (gamedata/targets/3ds.toml, 3ds/core/pd_game.c) or to a [[limit]]")


def check_ds(ds):
    """The DS carts the desktop's companion reads: the seven US bases and the language ports it was generated with."""
    ports = re.search(r"Port ports\[\] = \{(.*?)\};", read("linux/dsperate/data_gen.h"), re.S).group(1)
    known = {"CPUE", "IPKE", "IPGE", "IRBO", "IRAO", "IREO", "IRDO"} | set(re.findall(r'"([A-Z0-9]{4})"', ports))
    if known != set(ds["carts"]):
        bad("platforms.toml", f"ds-companion's carts are {sorted(known)} in linux/dsperate (data_gen.h), not {sorted(ds['carts'])}")


def check_downloads(devices):
    cards = set(re.findall(r"^\s*id: '([\w-]+)', name:", read("website/src/lib/downloads.js"), re.M))
    used = {d["download"] for d in devices.values()}
    for c in cards - used:
        bad("platforms.toml", f"no device has the DOWNLOAD card {c} (website/src/lib/downloads.js)")
    for c in used - cards:
        bad("platforms.toml", f"website/src/lib/downloads.js has no DOWNLOAD card {c}")


# ---- the tables --------------------------------------------------------------------------------------------------------

def load():
    with open(ROOT / "support/platforms.toml", "rb") as f:
        platforms = tomllib.load(f)
    with open(ROOT / "support/features.toml", "rb") as f:
        features = tomllib.load(f)
    return platforms, features


def build_json(platforms, table):
    systems, builds, devices = platforms["systems"], platforms["build"], platforms["device"]
    features, groups = table["feature"], {g["id"] for g in table["group"]}
    ids = [f["id"] for f in features]
    for i in sorted({i for i in ids if ids.count(i) > 1}):
        bad("features.toml", f"two features are called {i}")
    allowed = {"id", "group", "label", "says", "systems", "manual", "column", "needs", "labels", "new", "flag", "device", "on"}
    for name, d in devices.items():
        for s, b in d["plays"].items():
            if b not in builds or s not in builds[b]["systems"]:
                bad(f"platforms.toml: {name}", f"plays {s} on {b}, which doesn't")
    out = []
    for f in features:
        where = f"features.toml: {f['id']}"
        for k in {"id", "group", "label", "says", "systems", "manual", "on"} - set(f):
            bad(where, f"needs {k}")
        if set(f) - allowed:
            bad(where, f"unknown {', '.join(sorted(set(f) - allowed))}")
        if f["group"] not in groups:
            bad(where, f"no group {f['group']}")
        if f.get("needs", "nothing") != "nothing":
            bad(where, 'needs is "nothing" or left out')
        if not set(f["systems"]) <= set(systems):
            bad(where, "unknown system")
        need = {b for b, d in builds.items() if set(d["systems"]) & set(f["systems"])}
        for b in sorted(need - set(f["on"])):
            bad(where, f"no answer for {b}")
        for b in sorted(set(f["on"]) - need):
            bad(where, f"an answer for {b}, which plays none of its systems")
        for d in set(f.get("device", {})) - set(devices):
            bad(where, f"no device {d}")
        for text in (f["says"], *(p.get("note", "") for c in f["on"].values() for p in (c if isinstance(c, list) else [c]) if isinstance(p, dict))):
            if re.search(r"[–—]| - ", text):
                bad(where, f'a dash in "{text}" (the manual\'s writing rules)')
        by_build = {b: answers(f["id"], b, f["on"][b], [s for s in builds[b]["systems"] if s in f["systems"]])
                    for b in need if b in f["on"]}
        on = {}
        for name, d in devices.items():
            cells = {}
            for s, b in d["plays"].items():
                if s not in f["systems"] or b not in by_build:
                    continue
                own = f.get("device", {}).get(name)
                cells[s] = answers(f["id"], name, own, [s])[s] if own is not None else by_build[b][s]
            if cells:
                on[name] = cells
        out.append({k: f[k] for k in ("id", "group", "label", "says", "systems", "manual", "column", "needs") if k in f} | {"on": on})

    def on_devices(names):
        return {d: [s for s, b in v["plays"].items() if b in names] for d, v in devices.items() if set(v["plays"].values()) & set(names)}
    return {
        "_generated": "by scripts/gen_support.py from support/*.toml: don't edit",
        "systems": [{"id": i, "name": n} for i, n in systems.items()],
        "devices": [{"id": i} | {k: d[k] for k in ("name", "says", "download", "guide", "preview", "note") if k in d} |
                    {"plays": list(d["plays"])} for i, d in devices.items()],
        "groups": table["group"],
        "features": out,
        "limits": [{"devices": on_devices(x["builds"]), "state": x["state"], "games": x["games"]} for x in platforms["limit"]],
        "dsCompanion": {"devices": list(on_devices(platforms["ds-companion"]["builds"])),
                        **{k: platforms["ds-companion"][k] for k in ("carts", "hacks", "note")}},
    }


def main():
    platforms, table = load()
    features, builds = table["feature"], platforms["build"]
    data = build_json(platforms, table)
    compared = check_flags(features, builds)
    check_names(features, table["not-feature"])
    check_games(features)
    check_manual(features, platforms["device"])
    compat = json.loads(read("website/src/data/compat.json"))
    check_limits(platforms["limit"], compat, builds)
    check_ds(platforms["ds-companion"])
    check_downloads(platforms["device"])
    text = json.dumps(data, ensure_ascii=False, indent=1) + "\n"

    if "--open" in sys.argv:
        for x in platforms["limit"]:
            if x["state"] == "unchecked":
                print(f"Never tried on {', '.join(x['builds'])}:", *x["games"], sep="\n  ")
        loose = [f["id"] for f in features if not f.get("flag")]
        print(f"{len(loose)} features have no flag, so only their names are checked:\n  " + ", ".join(loose))
        return 0
    if problems:
        print("\n".join(problems), file=sys.stderr)
        print(f"support/: {len(problems)} to fix (support/README.md says how)", file=sys.stderr)
        return 1
    if "--check" in sys.argv:
        if not OUT.exists() or OUT.read_text(encoding="utf-8") != text:
            print(f"{OUT.relative_to(ROOT)} is stale: python3 scripts/gen_support.py", file=sys.stderr)
            return 1
    else:
        OUT.write_text(text, encoding="utf-8")
    print(f"support: {len(features)} features, {len(platforms['device'])} devices, {compared} answers match the code")
    return 0


if __name__ == "__main__":
    sys.exit(main())
