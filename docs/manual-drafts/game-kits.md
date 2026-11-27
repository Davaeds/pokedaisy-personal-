---
title: Game kits
summary: Add support for a game the app doesn't know yet, from a file someone made for it.
section: player
order: 12
keywords: [game kit, kit, pdkit, unsupported game, rom hack, add support, official kit, community]
---

> DRAFT, not published. Game kits are behind `FeatureFlags.gameKits` (off by default, for 1.7.0). When the flag goes,
> move this page into `docs/manual/`, the `GAME KITS` words from `FLAGGED_SETTING_KEYWORDS` into `SETTING_KEYWORDS`, and
> delete this note. The format part at the end is for kit authors; docs/plans/game-kits.md has how it's built.

A game kit is a small file (it ends in `.pdkit`) that teaches PokéDaisy a game it doesn't support yet: a new ROM hack,
a new version of one, or a game in another language. With its kit, the game gets the companion (party, bag, battle,
Pokédex, map) like a game the app knows.

## Adding a kit

Open the library's `+` and pick `ADD A GAME KIT`, or go to Settings > LIBRARY > `GAME KITS` and tap `ADD A GAME KIT`.
Pick the `.pdkit` file. The app checks the whole file before it keeps it and tells you why if it can't. The kit's game
reads with it from the next time you start that game, and the library tags it `KIT`.

The first time, the app shows a notice. Kits are made by other people: PokéDaisy doesn't make, check, host or support
them, and isn't responsible for what they do or hold. Add only kits you trust and have the right to use. A game played
with a kit isn't a supported game, so report its problems to the kit's author, not to us.

## Official kits

Kits tagged `OFFICIAL KIT` are ours: we use them to add a game between app updates. The app knows them by a signature
only we can make, so nobody else can make a kit that shows as official. A kit someone changed after we signed it isn't
taken at all.

## Your kits

Settings > LIBRARY > `GAME KITS` lists every kit you added, with who made it and which game it's for. Tap one to turn it
off or on, or to delete it. Turned off or deleted, its game goes back to how PokéDaisy reads it without the kit.

If a game stopped soon after it started with its kit, the library asks the next time whether to turn that kit off.

A kit never replaces the app's own support: a game the app supports reads the app's way, whatever kit you add for it.
A kit can't hold a game, its pictures or its text. Those always come from your own ROM.

## Games removed at their makers' request

A kit can bring back the companion for a game that was removed from PokéDaisy at its developer's request. The first
time you play it, the app shows that developer's message, and the companion then reads the game with the kit's own data,
never with PokéDaisy's support. The game's other extras (`EXPAND`, the quick menu's game actions, `FLY`, the gameplay
switches) stay off for it.

## Making a kit

A kit is a zip with one text file, `kit.toml`, and up to 8 small PNG pictures you drew yourself. The text is TOML, the
same as the app's own game data, so a game the app knows can be your starting point:

```toml
format = 1

[kit]
id = 'yourname.my-hack'
name = 'My Hack'
author = 'Your Name'
version = 1

[game]
title = 'My Hack'
version = '1.0'
engine = 'emerald'
code = 'BPEE'
sha1 = ['0000000000000000000000000000000000000000']
size = 33554432

[config]
base = 'emerald'
moneyOff = 0x494
pokedex = 'POKEDEX_EMERALD'
```

- `[kit]`: the kit's own id (3 to 64 of `a` to `z`, `0` to `9`, `.`, `_`, `-`), its name, your name and its version.
  Ids that start with `official.` are kept for our signed kits.
- `[game]`: which game it's for. `sha1` (the ROM's SHA-1 as the app's INFO shows it) or `crc32`, or both, and
  optionally its size and header code. `engine` is `firered` or `emerald`, and `kind` can name the game the app reads
  it as (`UNBOUND`, `EMERALD`, ...).
- `[config]`: where the game keeps things. `base` names one of the app's own games, and the rest are only what your game
  changes. Every field and its meaning is in the app's `gamedata/schema/gen3_config.toml`. A field that names a value
  (a Pokédex's tables, a layout) can only name one the app already has, and a record can be spelled out as a table of
  its own (`[config.pokedex]`). Addresses must be the GBA's, and numbers keep to the ranges real games use.

- `[wide]` (optional): `EXPAND` and the field reads. `base` is the CRC32 of a game `EXPAND` already knows, and the rest
  move its addresses (`gmain`, `map_header`, `object_events` and the others named in the app's `pk_wide.h`). Only
  addresses: the engine's other values stay the base game's.
- Pictures: a PNG named after a picture the app rebuilds from a ROM, with `/` written as `-`
  (`partybg-firered.png` for the party screen's backdrop), takes its place while the kit's game runs.

The app refuses a kit with a field it doesn't know, a number out of range, a table it doesn't read, a file it can't
hold, or anything that looks like a game's data, and says which line.
