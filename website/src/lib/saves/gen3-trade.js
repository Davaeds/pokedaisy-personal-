// Trades between friends' Gen 3 saves on the /cloud/ pages: the app's Gen3Trade (shared/.../companion/data/save/) in
// JavaScript. Keep the two in step. The games' own rules (pret's trade.c CanTradeSelectedMon, link.c) decide what may
// go, and what a trade does after (UpdatePokedexForReceivedMon, trade evolutions, Ruby / Sapphire's National Dex) is
// what gen3-edit.js's receive() writes. Retail saves only: a ROM hack's species, moves and items are its own.
import DATA from './gen3-data.json' with { type: 'json' };

const T = DATA.trade;
const KANTO_COUNT = 151;

/**
 * One side of a trade, from its reading (gen3.js's readGen3): its family (RS / E / FRLG), whether its National Dex is on,
 * whether FireRed / LeafGreen may link with Hoenn yet, and [english]: only English games evolve a Pokémon on arrival
 * (EvolutionRenameMon compares English names).
 */
export function sideOf(reading, label, english) {
  return { label, family: reading.game.family, national: reading.dex?.national === true, linkRs: reading.game.linkRs !== false, english };
}

/** The retail English games, by the library's name the app put on the cloud save. */
export const englishRetail = (title) => /^Pokémon (FireRed|LeafGreen|Emerald|Ruby|Sapphire)$/.test(String(title ?? ''));

const speciesLabel = (id) => (DATA.species[id] || `#${id}`).toUpperCase();

export function inRegionalDex(species, family) {
  if (family === 'FRLG') return species >= 1 && species <= KANTO_COUNT;
  const h = DATA.hoenn[species] ?? 0;
  return h >= 1 && h <= T.hoennCount;
}

/** Why the two games can't link at all, or null. */
export function linkBlocker(a, b) {
  const frlg = [a, b].filter((s) => s.family === 'FRLG');
  if (frlg.length !== 1 || frlg[0].linkRs) return null;
  return `${frlg[0].label} links with Ruby, Sapphire and Emerald only after the Sevii Islands`;
}

/** Why [mon] (a reading's Pokémon) can't go from [from] to [to], or null if the games would trade it. */
export function tradeBlocker(mon, from, to) {
  if (!mon) return 'There\'s no Pokémon there';
  if (mon.badEgg) return "A Bad Egg can't be traded";
  const link = linkBlocker(from, to);
  if (link) return link;
  for (const side of [from, to]) {
    if (side.family === 'RS' || side.national) continue;
    if (mon.isEgg) return `${side.label} has no National Dex yet, so no eggs`;
    if (!inRegionalDex(mon.species, side.family)) return `${side.label} has no National Dex yet, so no ${speciesLabel(mon.species)}`;
  }
  if (T.eventOnly.includes(mon.species) && !mon.fateful) return `This ${speciesLabel(mon.species)} isn't from an event, so the games won't trade it`;
  if (T.staysWithSave.includes(mon.heldItem)) return 'Mail and Enigma Berries stay with their save: take it off in the game first';
  return null;
}

/** The trade evolution [mon] goes through arriving in [to]: { into, item } (the item used up), or null. */
export function tradeEvolution(mon, to) {
  if (!mon || mon.isEgg || mon.badEgg || !to.english || mon.heldItem === T.everstone) return null;
  const e = T.evolutions.find(([species, item]) => species === mon.species && (item === 0 || item === mon.heldItem));
  return e ? { into: e[2], item: e[1] } : null;
}
