// The /cloud/ save editor's Gen 3 writer (src/lib/saves/gen3-edit.js) over the synthetic saves: every edit reads back
// in the new slot, the old slot still loads, nothing outside the new slot moves, and anything the game couldn't hold is
// refused before a byte changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readGen3, parseSave, FORMATS, statsFor } from '../src/lib/saves/gen3.js';
import { editGen3, Refused, stackMax } from '../src/lib/saves/gen3-edit.js';
import { saveFile, blocks, CHARIZARD } from './gen3-synthetic.js';

const fileOf = (id, opts) => { const f = FORMATS[id]; const b = blocks(f); return saveFile(f, b.sb2, b.sb1, b.storage, opts); };

for (const id of ['FRLG', 'E', 'RS']) {
  test(`${FORMATS[id].label}: money, coins, a stack, IVs, EVs and a nickname, saved the game's way`, () => {
    const file = fileOf(id, { slot: 0, counter: 7, rotation: 3 });
    const e = editGen3(file);
    assert.equal(e.changed, false);
    e.setMoney(999999);
    e.setCoins(1234);
    e.setQuantity('items', 0, 42);
    e.setIvs({ party: 0 }, [31, 31, 31, 31, 31, 31]);
    e.setEvs({ party: 0 }, [252, 252, 6, 0, 0, 0]);
    assert.ok(e.canRename({ party: 0 }));
    e.setNickname({ party: 0 }, 'Ember');
    assert.ok(!e.canRename({ box: 1, slot: 3 }), "MAY's Treecko isn't this trainer's");
    e.setIvs({ box: 1, slot: 3 }, [1, 2, 3, 4, 5, 6]);
    const out = e.bytes();

    const p = parseSave(out);
    assert.equal(p.slot, 1, 'the other slot');
    assert.equal(p.counter, 8, 'counter + 1');
    assert.equal(p.rotation, 4, 'rotation + 1');
    assert.equal(p.other, 'ok', 'the old save still loads');
    for (let i = 0; i < 14 * 0x1000; i++) assert.equal(out[i], file[i], 'the old slot is untouched');

    const r = readGen3(out);
    assert.equal(r.trainer.money, 999999);
    assert.equal(r.trainer.coins, 1234);
    assert.equal(r.bag[0].items[0].quantity, 42);
    const zard = r.party[0];
    assert.equal(zard.checksumOk, true);
    assert.equal(zard.nickname, 'Ember');
    assert.deepEqual(zard.ivs, [31, 31, 31, 31, 31, 31]);
    assert.deepEqual(zard.evs, [252, 252, 6, 0, 0, 0]);
    // A party Pokémon's stats follow (CalculateMonStats), its HP moved by as much as its max.
    const stats = statsFor(CHARIZARD, 50, zard.ivs, zard.evs, zard.nature);
    assert.deepEqual(zard.stats, stats);
    assert.equal(zard.hp, 120 + stats[0] - 153);
    assert.equal(zard.isEgg, false);
    assert.equal(r.party[1].isEgg, true, 'the egg is as it was');
    assert.deepEqual(r.boxes[1].mons[3].ivs, [1, 2, 3, 4, 5, 6]);
    assert.equal(r.boxes[1].mons[3].checksumOk, true);
  });
}

test('the game would load the edited slot even past the counter wrap, and a second edit goes back to the first slot', () => {
  const file = fileOf('E', { slot: 0, counter: 0xFFFFFFFF, rotation: 13 });
  const e = editGen3(file);
  e.setMoney(5);
  const once = e.bytes();
  assert.equal(parseSave(once).counter, 0);
  assert.equal(parseSave(once).slot, 1);
  const again = editGen3(once);
  again.setMoney(6);
  const twice = again.bytes();
  assert.equal(parseSave(twice).slot, 0);
  assert.equal(readGen3(twice).trainer.money, 6);
});

test("what the game couldn't hold is refused, and nothing changes", () => {
  const file = fileOf('E');
  const e = editGen3(file);
  const no = (fn) => assert.throws(fn, Refused);
  no(() => e.setMoney(1_000_000));
  no(() => e.setMoney(-1));
  no(() => e.setMoney(1.5));
  no(() => e.setCoins(10_000));
  no(() => e.setQuantity('items', 0, 100));
  no(() => e.setQuantity('items', 0, 0));
  no(() => e.setQuantity('items', 5, 1));
  no(() => e.setQuantity('key', 0, 1));
  no(() => e.setIvs({ party: 0 }, [32, 0, 0, 0, 0, 0]));
  no(() => e.setEvs({ party: 0 }, [256, 0, 0, 0, 0, 0]));
  no(() => e.setEvs({ party: 0 }, [255, 255, 1, 0, 0, 0]));
  no(() => e.setIvs({ party: 1 }, [0, 0, 0, 0, 0, 0]));
  no(() => e.setNickname({ party: 0 }, 'Twelve chars'));
  no(() => e.setNickname({ party: 0 }, 'Zap⚡'));
  no(() => e.setNickname({ party: 0 }, '   '));
  no(() => e.setNickname({ box: 1, slot: 3 }, 'Mine'));
  no(() => e.setIvs({ box: 0, slot: 0 }, [0, 0, 0, 0, 0, 0]));
  no(() => e.setIvs({ party: 5 }, [0, 0, 0, 0, 0, 0]));
  assert.equal(e.changed, false);
  assert.equal(readGen3(e.bytes()).trainer.money, 246468, 'a save with nothing edited still reads the same');
});

test('stacks hold what the games let them', () => {
  assert.equal(stackMax(FORMATS.E, 'items', 13), 99);
  assert.equal(stackMax(FORMATS.FRLG, 'items', 13), 999);
  assert.equal(stackMax(FORMATS.E, 'berries', 133), 999);
  assert.equal(stackMax(FORMATS.E, 'tmhm', 339), 1, 'an HM');
  assert.equal(stackMax(FORMATS.E, 'tmhm', 289), 99, 'a TM');
});
