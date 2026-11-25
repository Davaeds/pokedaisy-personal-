// Trades between friends' saves on the /cloud/ pages (src/lib/saves/gen3-trade.js + gen3-edit.js's trade writes), the
// app's Gen3Trade rules, over the synthetic saves: what the games refuse, the Pokédex told, a trade evolution with its
// rename, Ruby / Sapphire's National Dex, and each save still written the game's way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readGen3, FORMATS } from '../src/lib/saves/gen3.js';
import { editGen3, Refused } from '../src/lib/saves/gen3-edit.js';
import { sideOf, tradeBlocker, tradeEvolution, englishRetail } from '../src/lib/saves/gen3-trade.js';
import { saveFile, blocks, boxMon, DATA } from './gen3-synthetic.js';

const KADABRA = 64;
const ALAKAZAM = 65;
const TREECKO = 277;

function save(id, { linkRs = false, kadabra = false } = {}) {
  const f = FORMATS[id];
  const b = blocks(f);
  if (linkRs) b.sb1[f.flags + (f.linkRsFlag >> 3)] |= 1 << (f.linkRsFlag & 7);
  if (kadabra) {
    const exp = DATA.expTables[DATA.growth[KADABRA]][20];
    b.storage.set(boxMon({ personality: 0x2222, otId: 0x3333, species: KADABRA, exp, moves: [93, 0, 0, 0], pp: [25, 0, 0, 0], ivs: [1, 1, 1, 1, 1, 1], nickname: 'KADABRA', ot: 'ASH' }), 4);
  }
  return saveFile(f, b.sb2, b.sb1, b.storage);
}
const sideFor = (bytes, label, english = true) => sideOf(readGen3(bytes), label, english);
const dexOf = (bytes, national) => readGen3(bytes).dex.entries.find((e) => e.national === national);

test('the games refuse what they would: no link before the Sevii Islands, no Pokémon outside a regional dex', () => {
  const emerald = save('E', { kadabra: true });
  const red = save('FRLG');
  const r = readGen3(emerald);
  const kadabra = r.boxes[0].mons[0];
  assert.match(tradeBlocker(kadabra, sideFor(emerald, 'EMERALD'), sideFor(red, 'FIRERED')), /only after the Sevii Islands/);
  const redLinked = save('FRLG', { linkRs: true });
  assert.equal(tradeBlocker(kadabra, sideFor(emerald, 'EMERALD'), sideFor(redLinked, 'FIRERED')), null);
  const treecko = r.boxes[1].mons[3];
  assert.equal(treecko.species, TREECKO);
  assert.match(tradeBlocker(treecko, sideFor(emerald, 'EMERALD'), sideFor(redLinked, 'FIRERED')), /FIRERED has no National Dex yet, so no TREECKO/);
  assert.match(tradeBlocker(r.party[1], sideFor(emerald, 'EMERALD'), sideFor(save('E'), 'EMERALD 2')), /no eggs/);
  assert.ok(englishRetail('Pokémon Emerald') && !englishRetail('Pokémon Edición Esmeralda') && !englishRetail('Pokémon Emerald (Randomized)'));
});

test('a traded Pokémon leaves one save and lands in the other, evolved and renamed, the Pokédex told', () => {
  const emerald = save('E', { kadabra: true });
  const red = save('FRLG', { linkRs: true });
  const from = editGen3(emerald);
  const to = editGen3(red);
  const reading = readGen3(emerald);
  const mon = reading.boxes[0].mons[0];
  const evo = tradeEvolution(mon, sideFor(red, 'FIRERED'));
  assert.deepEqual(evo, { into: ALAKAZAM, item: 0 });
  assert.equal(tradeEvolution(mon, sideFor(red, 'FIRERED', false)), null, 'only English games evolve on arrival');

  const record = from.pcRecord(0, 0);
  from.takeOut(0, 0);
  from.afterTrade('FRLG');
  const at = to.receive(record, evo);
  to.afterTrade('E');
  assert.throws(() => to.receive(record, null), Refused, 'the same Pokémon twice');

  const sent = readGen3(from.bytes());
  assert.equal(sent.boxes[0].mons[0], null, 'gone from Emerald');
  const got = readGen3(to.bytes());
  const landed = got.boxes[at.box].mons[at.slot];
  assert.equal(landed.species, ALAKAZAM);
  assert.equal(landed.nickname, 'ALAKAZAM', 'its name was the species\' own, so it follows');
  assert.equal(landed.checksumOk, true);
  assert.equal(landed.personality, 0x2222);
  for (const species of [KADABRA, ALAKAZAM]) {
    const e = got.dex.entries.find((x) => x.national === DATA.national[species]);
    assert.ok(e.seen && e.caught, `${species} in the Pokédex`);
  }
});

test('Ruby / Sapphire get their National Dex from a trade with Emerald, and keep a nickname that isn\'t the species\'', () => {
  const ruby = save('RS');
  assert.equal(readGen3(ruby).dex.national, false);
  const e = editGen3(ruby);
  e.afterTrade('E');
  assert.equal(readGen3(e.bytes()).dex.national, true);
  const e2 = editGen3(save('RS'));
  e2.afterTrade('RS');
  assert.equal(e2.changed, false, 'Ruby with Sapphire gives nothing');

  const emerald = save('E');
  const blaze = editGen3(emerald);
  const treecko = blaze.pcRecord(1, 3);
  const red = editGen3(save('E'));
  red.takeOut(1, 3);
  const at = red.receive(treecko, null);
  assert.equal(readGen3(red.bytes()).boxes[at.box].mons[at.slot].nickname, 'TREECKO');
  assert.ok(dexOf(red.bytes(), DATA.national[TREECKO]).caught);
});
