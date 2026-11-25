// Trades between friends' saves, the steps the /cloud/ page takes (functions/friends.js has the server's side of each):
// pure of the page, so test/e2e/ runs these very steps against the emulators. [io] is what the page gives them:
//   call(name, data)  a callable function (functions/cloud.js' tradeOffer / tradeStep)
//   save(o)           o.editor's bytes as o.h's next save (refused if a device synced a newer one since o was read)
// and [o] is one of the account's games opened for a trade (openSave). Each step writes only this account's own save,
// and a step that didn't finish (a page closed) is settled by looking at the save: the Pokémon is there or it isn't.
import { readGen3, decodeBoxMon, RETAIL } from '../saves/gen3.js';
import { editGen3 } from '../saves/gen3-edit.js';
import { sideOf, tradeEvolution, englishRetail } from '../saves/gen3-trade.js';

export const toB64 = (bytes) => btoa(String.fromCharCode(...bytes));
export const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** What an offer shows of a Pokémon (functions/friends.js' cleanMon keeps these). */
export const monFacts = (m) => ({
  species: m.species, dex: m.dex ?? 0, level: m.level, name: m.name, nickname: m.nickname || null, shiny: !!m.shiny, isEgg: !!m.isEgg,
  // A ROM hack's sheet has no types: the offer carries none (the DS games' way).
  types: m.types ?? [0, 0],
});

/**
 * [h] (a game's head) with its newest save [bytes], read and opened for editing: { h, bytes, sheet, reading, editor, side }.
 * [sheet]: a ROM hack's rules sheet (gen3.js), which its save reads and trades with.
 */
export function openSave(h, bytes, sheet = null) {
  const reading = readGen3(bytes, { sheet });
  if (!reading.ok || !reading.boxes) throw new TypeError(`${h.title}'s save can't be read here, so it can't trade.`);
  return { h, bytes, sheet, reading, editor: editGen3(bytes, { sheet }), side: sideOf(reading, String(h.title || 'This game').toUpperCase(), englishRetail(h.title)) };
}

/** A record from a friend's save as [o]'s game reads it (a hack's records are its own shape). */
export const recordOf = (o, record) => decodeBoxMon(record, 0, o.reading.rules ?? RETAIL);

/** What the other side's checks need of a game (functions/friends.js' cleanGame). */
export const gameFact = (o) => ({ key: o.h.key, title: o.h.title, family: o.side.family, national: o.side.national, linkRs: o.side.linkRs, english: o.side.english });
/**
 * An offer's game as a trade side (gen3-trade.js' sideOf, from what the offer carries). [own]: this account's game's side;
 * a hack of its family reads with its rules (the same hack's).
 */
export const sideOfGame = (g, own = null) => ({
  label: String(g.title || 'Their game').toUpperCase(), family: g.family, national: g.national === true, linkRs: g.linkRs !== false, english: g.english === true,
  rules: own?.rules && own.family === g.family ? own.rules : null,
});

const holds = (o, record) => { const r = recordOf(o, record); return !!r && o.editor.holds(r.personality, r.otId); };
const step = (io, id, state, extra = {}) => io.call('tradeStep', { id, state, ...extra });

/** OFFER: the Pokémon at PC [at] of [o] to friend [to]; it leaves the save at once and the cloud holds it. Returns the id. */
export async function sendOffer(io, to, o, at) {
  const mon = o.reading.boxes[at.box].mons[at.slot];
  const record = o.editor.pcRecord(at.box, at.slot);
  const { id } = await io.call('tradeOffer', { to, record: toB64(record), mon: monFacts(mon), game: gameFact(o) });
  try {
    o.editor.takeOut(at.box, at.slot);
    await io.save(o);
  } catch (e) {
    await step(io, id, 'returning').then(() => step(io, id, 'closed')).catch(() => {});
    throw e;
  }
  await step(io, id, 'offered');
  return id;
}

/** TAKE IT BACK: the offered Pokémon back into [o] (its own game), unless it's there already (a step that never finished). */
export async function takeBack(io, t, o) {
  if (t.state !== 'returning') await step(io, t.id, 'returning');
  const record = fromB64(t.offer.record);
  if (!holds(o, record)) {
    o.editor.receive(record, null);
    await io.save(o);
  }
  await step(io, t.id, 'closed');
}

/** ANSWER: the friend's Pokémon at PC [at] of [o] for the offer, both saves' rules checked by the page first. */
export async function accept(io, t, o, at) {
  const mine = o.reading.boxes[at.box].mons[at.slot];
  const record = o.editor.pcRecord(at.box, at.slot);
  const offered = recordOf(o, fromB64(t.offer.record));
  await step(io, t.id, 'accepting', { record: toB64(record), mon: monFacts(mine), game: gameFact(o) });
  try {
    o.editor.takeOut(at.box, at.slot);
    o.editor.receive(fromB64(t.offer.record), tradeEvolution(offered, o.side));
    o.editor.afterTrade(t.offer.game.family);
    await io.save(o);
  } catch (e) {
    await step(io, t.id, 'offered').catch(() => {});
    throw e;
  }
  await step(io, t.id, 'accepted');
}

/** TAKE YOURS IN: once the friend's side is done, their Pokémon into [o], evolved if the trade does that. */
export async function takeIn(io, t, o) {
  const record = fromB64(t.answer.record);
  if (!holds(o, record)) {
    o.editor.receive(record, tradeEvolution(recordOf(o, record), o.side));
    o.editor.afterTrade(t.answer.game.family);
    await io.save(o);
  }
  await step(io, t.id, 'done');
}

/** An answer whose page closed midway: done if [o] (the answering game) has the offer already, else back to waiting. */
export async function settleAnswer(io, t, o) {
  await step(io, t.id, o && holds(o, fromB64(t.offer.record)) ? 'accepted' : 'offered');
}
