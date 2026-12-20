# What works where

Which device has which feature, in two files, checked against the code. A game's own features stay in
`docs/ROM_FEATURES.md` and README's "Supported games"; an answer for a player is the weakest of three:

1. does the device play that system (`platforms.toml`: `[device]`),
2. is the feature built there (`features.toml`: `[feature.on]`, by build: one codebase, every device that runs it),
3. does the game have it (a feature's `column` in ROM_FEATURES, and `platforms.toml`'s `[[limit]]`s for the games one build
   can't read).

`python3 scripts/gen_support.py` checks them and writes `website/src/data/support.json`. `make gen-check` runs it with
`--check`, so `make test-quick` and CI do too.

| When you... | Change |
| --- | --- |
| add a feature | a `[[feature]]`: its label as the app draws it, one plain line of what it does, its systems, its manual link, an answer for every build, and the code's `flag` if it has one |
| bring a feature to another build | that build's line: the version it ships in |
| turn one off, or find it half working | `"no"`, or `{ since, state = "part", note = "..." }` with a note a player understands |
| add a settings row or a `NewFeatures` id | name it in its feature's `labels` / `new`, or under `[[not-feature]]` |
| add a game or a version | its ROM_FEATURES row; if the C cores (`3ds/core/pd_game.c`) don't know it, a `[[limit]]` |
| add a device | a `[device]`, and its DOWNLOAD card |

A version is the first *stable* release that has it: something new in `1.7.2-beta.3` is `"1.7.2"`. `"yes"` is for things older
than this table. Notes and `says` follow the manual's writing rules: plain words, no dashes, no Pokémon names.

A flag proves the feature is wired, not that it plays right. `python3 scripts/gen_support.py --open` lists the features no flag
covers and the games nobody has tried on a build yet. A blocked game is never named here: the check fails on one, since
`compat.json` leaves them out.
