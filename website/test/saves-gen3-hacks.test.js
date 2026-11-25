// ROM hacks' saves read and edited in the browser with their sheets (gen3.js / gen3-edit.js with the app's Gen3WebSheet),
// checked against the app's own reading of each: GEN3_HACKS_DIR=<dir> written by the app's Gen3WebSheetTest
// (WEB_SHEET_OUT=<dir>) from the player's own ROMs and saves, never committed. Skipped without it. Each save's edit is
// written back as <name>.web.sav (+ .web.json, what was changed) for the app's test to read with its reader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { readGen3, sheetRules } from '../src/lib/saves/gen3.js';
import { editGen3 } from '../src/lib/saves/gen3-edit.js';

const DIR = process.env.GEN3_HACKS_DIR;
const names = DIR && existsSync(DIR) ? readdirSync(DIR).filter((f) => f.endsWith('.sheet.json')).map((f) => f.slice(0, -'.sheet.json'.length)) : [];

test('hack saves are here to check', { skip: !DIR && 'GEN3_HACKS_DIR not set' }, () => {
  assert.ok(names.length > 0, `no sheets in ${DIR}`);
});

for (const name of names) {
  const sheet = JSON.parse(readFileSync(join(DIR, `${name}.sheet.json`), 'utf8'));
  const bytes = new Uint8Array(readFileSync(join(DIR, `${name}.sav`)));
  const want = JSON.parse(readFileSync(join(DIR, `${name}.expect.json`), 'utf8'));

  test(`${name}: read as the app reads it`, () => {
    const r = readGen3(bytes, { sheet });
    assert.ok(r.ok, `${name} doesn't read: ${r.why}`);
    assert.equal(r.trainer.name, want.trainer);
    assert.equal(r.trainer.money, want.money);
    assert.equal(r.trainer.coins, want.coins);
    const rules = sheetRules(sheet);
    const same = (got, exp, where) => {
      assert.equal(got.species, exp.species, `${where} species`);
      assert.equal(got.personality, exp.personality, `${where} personality`);
      assert.equal(got.otId, exp.otId, `${where} OT`);
      assert.equal(got.badEgg, exp.badEgg, `${where} bad egg`);
      if (exp.badEgg) return;
      assert.equal(got.exp, exp.exp, `${where} exp`);
      assert.equal(got.heldItem, exp.heldItem, `${where} item`);
      assert.deepEqual(got.moves, exp.moves, `${where} moves`);
      assert.deepEqual(got.pp, exp.pp, `${where} PP`);
      assert.deepEqual(got.ivs, exp.ivs, `${where} IVs`);
      assert.deepEqual(got.evs, exp.evs, `${where} EVs`);
      assert.equal(got.nature, exp.nature, `${where} nature`);
      assert.equal(got.shiny, exp.shiny, `${where} shiny`);
      assert.equal(got.isEgg, exp.isEgg, `${where} egg`);
      assert.equal(got.abilityNum, exp.abilityNum, `${where} ability slot`);
      assert.equal(got.ability.id, exp.ability, `${where} ability`);
      assert.equal(got.nickname ?? null, exp.nickname, `${where} nickname`);
      assert.equal(got.friendship, exp.friendship, `${where} friendship`);
      if (exp.name != null && !exp.isEgg) assert.equal(got.name, exp.name, `${where} name`);
    };
    assert.equal(r.party.length, want.party.length, 'party size');
    want.party.forEach((exp, i) => {
      const got = r.party[i];
      same(got, exp, `party ${i}`);
      assert.equal(got.level, exp.partyLevel, `party ${i} level`);
      assert.equal(got.hp, exp.hp, `party ${i} HP`);
      assert.deepEqual(got.stats, exp.stats, `party ${i} stats`);
    });
    const inBoxes = r.boxes.flatMap((b, box) => b.mons.map((m, slot) => m && { ...m, box, slot })).filter(Boolean);
    assert.equal(inBoxes.length, want.boxes.length, 'PC Pokémon');
    want.boxes.forEach((exp, i) => {
      const got = inBoxes[i];
      assert.equal(`${got.box}:${got.slot}`, `${exp.box}:${exp.slot}`, `PC ${i} place`);
      same(got, exp, `box ${exp.box + 1} slot ${exp.slot + 1}`);
      if (!exp.badEgg) assert.equal(got.level, exp.level, `box ${exp.box + 1} slot ${exp.slot + 1} level`);
    });
    for (const [pocket, stacks] of Object.entries(want.bag)) {
      const got = r.bag.find((p) => p.pocket === pocket);
      assert.ok(got, `pocket ${pocket}`);
      assert.deepEqual(got.items.map((s) => [s.id, s.quantity]), stacks, `pocket ${pocket}`);
    }
    assert.equal(r.dex.seen, want.dex.seen, 'seen');
    assert.equal(r.dex.caught, want.dex.caught, 'caught');
    assert.equal(r.dex.national, want.dex.national, 'National Pokédex');
    assert.ok([...Array(rules.egg).keys()].some((s) => rules.species(s)), 'the sheet names its Pokémon');
  });

  test(`${name}: an edit writes the game's way and reads back`, () => {
    const ed = editGen3(bytes, { sheet });
    ed.setMoney(4321);
    const change = { money: 4321 };
    const lead = readGen3(bytes, { sheet }).party[0];
    if (lead && !lead.isEgg && !lead.badEgg) {
      change.ivs = [31, 30, 29, 28, 27, 26];
      ed.setIvs({ party: 0 }, change.ivs);
      change.evs = [4, 0, 252, 0, 0, 252];
      ed.setEvs({ party: 0 }, change.evs);
      if (ed.canRename({ party: 0 })) { change.nickname = 'WebTest'; ed.setNickname({ party: 0 }, change.nickname); }
    }
    const out = ed.bytes();
    const again = readGen3(out, { sheet });
    assert.ok(again.ok);
    assert.equal(again.trainer.money, 4321);
    if (change.ivs) {
      assert.deepEqual(again.party[0].ivs, change.ivs);
      assert.deepEqual(again.party[0].evs, change.evs);
      if (change.nickname) assert.equal(again.party[0].nickname, change.nickname);
      // Everything else of the record as it was.
      assert.equal(again.party[0].species, lead.species);
      assert.equal(again.party[0].exp, lead.exp);
      assert.deepEqual(again.party[0].moves, lead.moves);
      assert.equal(again.party[0].abilityNum, lead.abilityNum);
      assert.equal(again.party[0].shiny, lead.shiny);
    }
    // The PC unchanged, Pokémon for Pokémon.
    const pc = (r) => r.boxes.flatMap((b) => b.mons.map((m) => m && `${m.personality}:${m.species}:${m.exp}:${m.moves}`));
    assert.deepEqual(pc(again), pc(readGen3(bytes, { sheet })));
    writeFileSync(join(DIR, `${name}.web.sav`), out);
    writeFileSync(join(DIR, `${name}.web.json`), JSON.stringify(change));
  });
}
