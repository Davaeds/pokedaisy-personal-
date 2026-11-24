---
title: Mystery Dungeon games
summary: What the companion shows while you play Pokémon Mystery Dungeon: your team, the floor you're on, your jobs and your items.
section: player
order: 21
keywords: [mystery dungeon, pmd, rescue team, explorers, dungeon, floor, belly, iq, jobs, job list, bulletin board, outlaw, toolbox, treasure bag]
---

> DRAFT, not published. Mystery Dungeon support is behind `FeatureFlags.mysteryDungeon` (off by default), so this page
> lives in `docs/manual-drafts/` and the manual doesn't list it. When the flag goes: move this file into `docs/manual/`,
> set `order` to one after the Playing section's last page, add the four games to the supported games page and README's
> table, add the search words to `synonyms.yml`, and add `Shot`s to `ui-preview/src/render/DocsShots.kt` for TEAM, DUNGEON
> and JOBS. Those shots need an invented team (the invented creatures, no faces from a cart, invented dungeon names): the
> real screens show the game's own names and faces, which the manual never does. No shots exist yet, so this page
> references none. Delete this note when it moves.

The Mystery Dungeon games aren't played like the main series: you lead a small rescue or exploration team through
dungeons whose floors change every visit. The companion follows that. Instead of a party and battles it shows your team,
the floor you're on, the jobs you've taken and your items, each in the game's own window colours.

## Which games

- Pokémon Mystery Dungeon: Red Rescue Team (Game Boy Advance, the US and European carts)
- Pokémon Mystery Dungeon: Explorers of Sky (Nintendo DS, the US cart)
- Pokémon Mystery Dungeon: Explorers of Time and Explorers of Darkness (Nintendo DS, the US and European carts)

The European carts show the game in the language you pick (Red Rescue Team asks when it starts; the DS games follow your
DS). The companion's names stay in English.

## The tabs

The bar holds `TEAM`, `DUNGEON`, `JOBS` and `ITEMS`. `STATES` and `CHEEVOS` wait under `MORE`; to keep one on the bar,
pick it in the companion's SETTINGS under `TAB BAR`.

### TEAM

One window per team member: their face, their name and level, HP with the bar from the game's floor line, their belly,
IQ, what they're holding and their moves with PP. Out of a dungeon the game keeps no PP, so the moves show full: that's
what each member has on the way in.

The faces come from your own game file, read once when the game first starts. Red Rescue Team only has faces for some
Pokémon (the ones its story uses); the others get an empty frame.

### DUNGEON

In a dungeon, the floor's name the way the game's banner writes it (`B3F` going down, `3F` in a dungeon whose stairs
go up), a map of the floor and a window with each member's HP and belly, your money and your play time.

The map only shows what the game's own map would: the tiles your team has walked by or seen, tiles an item showed you
in a darker shade, and the stairs once you've found them. Your leader is the yellow square, partners are green.

Out of a dungeon the tab shows your team's name, your savings and money, play time, and in Red Rescue Team your rank
points.

### JOBS

The jobs you've taken (`JOB LIST`) and what's posted on the board (`BULLETIN BOARD`), each in two lines: who asks and where (the
dungeon and floor), then what they want and the reward. Rewards read the way the game words them, including `Money + ??`:
the extra stays a surprise, as in the game. Explorers of Sky adds its Outlaw Notice Board as a third list, `OUTLAW BOARD`.

`JOBS` is there in Red Rescue Team and Explorers of Sky. Explorers of Time and Darkness don't have it yet.

### ITEMS

Your toolbox or treasure bag. Tap an item to read its description: the game's own text, read from your game file the
first time it starts.
