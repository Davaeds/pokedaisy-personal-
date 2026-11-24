#!/usr/bin/env node
// Writes src/lib/saves/gen3-data.json: what the /cloud/ pages need to read a Gen 3 save (Ruby / Sapphire / Emerald /
// FireRed / LeafGreen) beyond the save itself, from the app's generated Kotlin. Numbers and the games' English names only
// (no game art, no prose). Species are internal indexes (Treecko = 277), as in the save.
//
//   node scripts/gen-save-data.mjs          writes it
//   node scripts/gen-save-data.mjs --check  fails while it's stale (test/save-data.test.js runs build() too)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA = join(ROOT, 'shared/src/commonMain/kotlin/com/pokedaisy/app/companion/data');
const SAVE = join(DATA, 'save');
export const OUT = join(ROOT, 'website/src/lib/saves/gen3-data.json');

const read = (dir, f) => readFileSync(join(dir, f), 'utf8');

/** What's between the brackets after [decl] (a Kotlin call's arguments). */
function body(text, decl) {
  const start = text.indexOf(decl);
  if (start < 0) throw new Error(`no ${decl}`);
  const at = text.indexOf('(', start);
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(at + 1, i);
  }
  throw new Error(`no end to ${decl}`);
}
const ints = (text, decl) => [...body(text, decl).replace(/\/\/.*$/gm, '').matchAll(/-?\d+/g)].map((m) => Number(m[0]));
const strings = (text, decl) => [...body(text, decl).matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
/** `N to "name"` pairs -> an array indexed by N. */
function namesById(text, decl) {
  const out = [];
  for (const m of body(text, decl).matchAll(/(\d+) to "((?:[^"\\]|\\.)*)"/g)) out[Number(m[1])] = m[2];
  return out;
}
const titleCase = (s) => s.toLowerCase().replace(/(^|[\s-])([a-z])/g, (_, a, b) => a + b.toUpperCase());

export function build() {
  const species = namesById(read(DATA, 'SpeciesNames.kt'), 'val speciesNames');
  const items = namesById(read(DATA, 'ItemNames.kt'), 'val itemNames');
  const moves = [];
  for (const m of body(read(DATA, 'MoveData.kt'), 'val moveData').matchAll(/(\d+) to MoveInfo\("((?:[^"\\]|\\.)*)", (\d+), (\d+)\)/g)) {
    moves[Number(m[1])] = { name: m[2], type: Number(m[3]), power: Number(m[4]) };
  }
  const stats = [...body(read(DATA, 'MoveStatsGen.kt'), 'val vanillaMoveStats').matchAll(/MoveStats\("[^"]*", (\d+), (\d+), \d+, -?\d+\)/g)];
  stats.forEach((m, id) => { if (moves[id]) Object.assign(moves[id], { accuracy: Number(m[1]), pp: Number(m[2]) }); });
  const typesText = read(DATA, 'SpeciesTypes.kt');
  const types = [];
  for (const m of body(typesText, 'val speciesTypeData').matchAll(/(\d+) to SpeciesTypes\((\d+), (\d+)\)/g)) {
    types[Number(m[1])] = [Number(m[2]), Number(m[3])];
  }
  const typeNames = namesById(read(DATA, 'TypeChartUtil.kt'), 'val typeNames');
  const natures = strings(read(DATA, 'MonStats.kt'), 'val natureNames');

  const exp = read(DATA, 'ExpTables.kt');
  const growth = ints(exp, 'val gen3GrowthRates');
  const expBody = body(exp, 'val gen3ExperienceTables');
  const expTables = [...expBody.matchAll(/intArrayOf\(([^)]*)\)/g)].map((m) => [...m[1].matchAll(/\d+/g)].map((n) => Number(n[0])));

  const mon = read(DATA, 'Gen3Mon.kt');
  const orderFlat = ints(mon, 'val gen3SubstructOrder');

  const dex = read(SAVE, 'SpeciesDexGen.kt');
  const national = ints(dex, 'val speciesNationalDex');
  const hoenn = ints(dex, 'val speciesHoennDex');
  const sp = read(SAVE, 'SaveSpeciesGen.kt');
  const baseStats = ints(sp, 'val saveBaseStats');
  const abilities = ints(sp, 'val saveAbilities');
  const genderRatios = ints(sp, 'val saveGenderRatios');
  const abilityNames = strings(sp, 'val saveAbilityNames').map((n, i) => (i === 0 ? '' : titleCase(n)));
  const tmHmMoves = ints(read(SAVE, 'SaveTablesGen.kt'), 'val tmHmMoves');
  // What a trade between two saves follows (Gen3Trade.kt): trade evolutions [species, item held (0 none), into], the
  // two event-only species, the items that stay with their save, the Everstone, Hoenn's regional dex size.
  const tradeEvolutions = [...body(dex, 'val tradeEvolutions').matchAll(/TradeEvolution\((\d+), (\d+), (\d+)\)/g)].map((m) => m.slice(1, 4).map(Number));
  const constant = (name) => {
    const m = dex.match(new RegExp(`const val ${name} = (\\d+)`));
    if (!m) throw new Error(`no ${name}`);
    return Number(m[1]);
  };
  const mail = dex.match(/val MAIL_ITEMS = (\d+)\.\.(\d+)/);
  const trade = {
    evolutions: tradeEvolutions,
    eventOnly: [constant('SPECIES_MEW'), constant('SPECIES_DEOXYS')],
    staysWithSave: [...Array.from({ length: Number(mail[2]) - Number(mail[1]) + 1 }, (_, i) => Number(mail[1]) + i), constant('ITEM_ENIGMA_BERRY')],
    everstone: constant('ITEM_EVERSTONE'),
    hoennCount: constant('HOENN_DEX_COUNT'),
  };
  if (tradeEvolutions.length !== 12) throw new Error(`trade evolutions: ${tradeEvolutions.length}`);

  // Where a Pokémon was met: Emerald's Hoenn names and its own sections past Kanto, FireRed's Kanto (0x58..0xC4).
  const places = [];
  const secs = (text, decl) => {
    for (const m of body(text, decl).matchAll(/(\d+) to MapSecInfo\("((?:[^"\\]|\\.)*)"/g)) places[Number(m[1])] ??= m[2];
  };
  secs(read(DATA, 'MapSecData.kt'), 'val mapSecData');
  secs(read(DATA, 'MapSecDataEmerald.kt'), 'val mapSecDataEmerald');

  const n = 412;
  for (const [what, arr, want] of [['national', national, n], ['hoenn', hoenn, n], ['growth', growth, n], ['genders', genderRatios, n],
    ['base stats', baseStats, n * 6], ['abilities', abilities, n * 2], ['natures', natures, 25], ['substruct order', orderFlat, 96], ['TM / HM moves', tmHmMoves, 58]]) {
    if (arr.length !== want) throw new Error(`${what}: ${arr.length}, wanted ${want}`);
  }
  if (expTables.length !== 6 || expTables.some((t) => t.length !== 101)) throw new Error('experience tables');
  if (species[277] !== 'Treecko' || moves[354]?.name !== 'Psycho Boost' || !items[1]) throw new Error('names');

  const fill = (arr, len, v) => Array.from({ length: len }, (_, i) => arr[i] ?? v);
  return {
    _generated: 'by website/scripts/gen-save-data.mjs from the app\'s generated Kotlin - do not edit by hand',
    species: fill(species, n, ''),
    national,
    hoenn,
    types: fill(types, n, [0, 0]),
    baseStats,
    abilities,
    abilityNames,
    genderRatios,
    growth,
    expTables,
    tmHmMoves,
    substructOrder: Array.from({ length: 24 }, (_, i) => orderFlat.slice(i * 4, i * 4 + 4)),
    moves: fill(moves, 355, null),
    items: fill(items, 377, ''),
    typeNames: fill(typeNames, 18, ''),
    natures,
    places: fill(places, 256, ''),
    trade,
  };
}

const text = () => `${JSON.stringify(build())}\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    if (readFileSync(OUT, 'utf8') !== text()) {
      console.error(`${OUT} is stale: run node scripts/gen-save-data.mjs`);
      process.exit(1);
    }
  } else {
    writeFileSync(OUT, text());
    console.log(`wrote ${OUT}`);
  }
}

export { text };
