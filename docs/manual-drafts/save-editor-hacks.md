---
title: ROM hacks in the save editor
summary: Which ROM hacks' saves the save editor, save trades and cloud sync read, and by whose rules.
section: player
order: 9
keywords: [rom hack, hack save, unbound, radical red, soulgold, lazarus, renegade platinum, heartfelt gold, sacred gold]
---

> DRAFT, not published. ROM hacks' saves in the save editor are behind `FeatureFlags.saveEditorHacks` (off by default,
> 2026-11-27: until they've been played more), so this text lives in `docs/manual-drafts/` and the manual doesn't say it.
> When the flag goes: put the save editor part back into `docs/manual/save-trade.md` in place of its "Randomized games"
> section (the randomized sentence was its last; the [ROM hacks](#rom-hacks) link in its first paragraph and "the hacks
> Renegade Platinum, Sacred Gold and Storm Silver" after "the US carts of Diamond, Pearl and Platinum" go back too), the
> cloud parts into `docs/manual/cloud-sync.md` (the first after the paragraph ending "reads one from your computer
> without sending it anywhere.", with ", and a ROM hack's from that list" back after "Emerald save right there" and "(a
> hack's own limits, like its bigger stacks)" after "what the game itself could hold is allowed"; the second before "DS
> games trade too", with "A ROM hack trades only with saves of the same hack." back before "The web page lists DS
> trades"). Delete this note and this file when it moves.

## Save editor

The editor also opens saves of these ROM hacks: Unbound (and its French, Italian and Spanish translations), Radical Red, Amethyst, GS Chronicles, Sword and Shield Ultimate Plus, Gaia, Let's Go, Elysium, Clover, SoulGold (v1.1.4 and v1.2), Lazarus, Heart and Soul, Wishes of Tomorrow, Dreamstone Mysteries, Too Many Types 2, Emerald Legacy, Emerald Kaizo, Emerald Seaglass, Recharged Emerald (Rebalanced too), Glazed, Orange Islands, Ultra Violet, Ash Gray and FireRed Rocket Edition, and a randomized FireRed or Emerald. It reads each one's own rules from the ROM it's played with (its Pokémon, moves, items and who learns what), so it only offers what that hack could really have. A hack's save trades only with another save of the same hack, its `MISSING` follows the hack's own Pokédex, and Pal Park only takes Pokémon from the five original games. A randomized game is still the original game underneath, so it trades with the others as before.

A hack's `BAG` has the pockets the hack has: Medicine in Recharged Emerald and Heart and Soul, Medicine and Battle Items in Dreamstone Mysteries and Too Many Types 2, Medicine, Held Items and Mega Stones in SoulGold. In the newer hacks a Pokémon's page also offers its hidden ability where the species has one, and the Pokédex is the hack's own. Unbound, Radical Red, Amethyst, GS Chronicles and Sword and Shield Ultimate Plus show all 25 of their PC boxes. Their boxes keep less than a party Pokémon does, so a Pokémon you put in a box loses its contest stats and ribbons and comes back with full PP, as it does in the game. Emerald Imperium, Team Rocket Edition 2026 and Generation 3 Evolved keep their whole save in one block with no backup copy, so the editor leaves them alone for now, and so do hacks that keep their Pokémon their own way (Elite Redux, Emerald Rogue and the like) and SoulGold v1.2.1.

On the DS, Renegade Platinum, Sacred Gold, Storm Silver and the Redux games trade only with a save of the same hack (Sacred Gold with Storm Silver, Blaze Black 2 with Volt White 2), and Pal Park and Poké Transfer are for the original games. Heartfelt Gold and Origin HeartGold open too, with their bigger PC (30 and 24 boxes) and the newer Pokémon they add, and each trades only with another save of the same game.

## Cloud sync

ROM hacks the app's save editor knows show the same way, with their own Pokémon, moves and items: Unbound, Radical Red,
Lazarus, Seaglass, Glazed, Emerald Legacy, Recharged Emerald and the others it opens. The website has no copy of your
game, so the app sends what it read from yours (names, items, how each Pokémon grows, never the game itself) the next
time it syncs that game. Until it has, a hack's save shows its trainer only. Types are the hack's own (its new ones too);
a move's type and Hidden Power show only where the hack keeps them the way the original games do.

ROM hacks trade too, a save only with saves of the same hack (Unbound with Unbound, Lazarus with Lazarus), by that
hack's own Pokédex, items and trade evolutions. On the web a hack trades once the app has synced it (it sends what the
page needs to read your save); in the app, make each step on a device that has the hack in its library.
