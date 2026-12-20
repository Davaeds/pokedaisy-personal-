# What works where

Which device has which feature, in two files, checked against the code. A game's own features stay in
`docs/ROM_FEATURES.md` and README's "Supported games"; an answer for a player is the weakest of three:

1. does the device play that system (`platforms.toml`: `[device]`),
2. is the feature built there (`features.toml`: `[feature.on]`, by build: one codebase, every device that runs it),
3. does the game have it (a feature's `column` in ROM_FEATURES, and `platforms.toml`'s `[[limit]]`s for the games one build
   can't read).

`python3 scripts/gen_support.py` checks them and writes `website/src/data/support.json` (the website's What works page,
`website/README.md`) and `docs/manual/what-works.md` (the same in the manual and the app's HELP, in English). `make gen-check` runs it with
`--check`, so `make test-quick` and CI do too.

| When you... | Change |
| --- | --- |
| add a feature | a `[[feature]]`: its label as the app draws it, one plain line of what it does, its systems, its manual link, how it depends on the game (below), an answer for every build, and the code's `flag` if it has one |
| bring a feature to another build | that build's line: the version it ships in |
| turn one off, or find it half working | `"no"`, or `{ since, state = "part", note = "..." }` with a note a player understands |
| add a settings row or a `NewFeatures` id | name it in its feature's `labels` / `new`, or under `[[not-feature]]` |
| add a game or a version | its ROM_FEATURES row; its name in the `games` lists of the features it has that aren't in that table; if the C cores (`3ds/core/pd_game.c`) don't know it, a `[[limit]]` |
| add a device | a `[device]` with the release it came in (`since`), and its DOWNLOAD card |
| change any `label`, `says`, `note` or name | its text in `website/src/i18n/*.json`: `npm test` in `website/` lists what's missing |

A bug changes nothing here. Published in the project hub with where it happens (`device:windows`, `feature:save-states`, `system:ds`,
`game:unbound`), it's marked beside those answers on the site until it's closed (`website/README.md`'s "What works").

`python3 scripts/support_changes.py 1.7.3` lists what a version brought to each device, its new games and what the old ones gained:
the start of its release notes. `--since v1.7.3-beta.1` lists only what changed since a tag.

How a feature depends on the game, exactly one of:

- `needs = "nothing"`: works in any game. `needs = "companion"`: in every game the companion reads.
- `tab = "Party"`: as that tab does in README's "Supported games". `column = "EXPAND"`: as ROM_FEATURES says.
- `others = "varies"` with `games` (have it), `some` (in some versions or languages) and `without` (don't), for what neither table has:
  the manual's own list. The page says "may work, see the manual" for the rest; `"no"` or `"yes"` where the list is complete.

Games go by README's name without the system's bracket, or by a family from `platforms.toml`'s `[families]`.

A version is the first *stable* release that has it: something new in `1.7.2-beta.3` is `"1.7.2"`. `"yes"` is for things older
than this table. Notes and `says` follow the manual's writing rules: plain words, no dashes, no Pokémon names.

A flag proves the feature is wired, not that it plays right. `python3 scripts/gen_support.py --open` lists the features no flag
covers and the games nobody has tried on a build yet. A blocked game is never named here: the check fails on one, since
`compat.json` leaves them out.
