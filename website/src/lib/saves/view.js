// The /cloud/ pages' views of a save read by gen3.js: the trainer card, the party, the PC, the bag, the Pokédex and one
// Pokémon's details. Plain DOM: a Pokémon is its party icon from the player's own ROM (the app's CloudArt) on a plain
// square tile, or its Dex number in its first type's colour without one. Every string from a save goes in as text.
// A Pokémon carries its own names (moveList, itemName, placeName), filled in by the reader of its save (gen3.js, nds.js).
import { typeName, natureName, natureEffect, shownTypes } from './gen3.js';

export const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'style') n.setAttribute('style', v);
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k in n && typeof v !== 'string') n[k] = v;
    else n.setAttribute(k, v);
  }
  n.append(...kids.flat().filter((k) => k != null && k !== false));
  return n;
};

/** Each type's colour (ours, close to what players know). */
const TYPE_COLORS = [
  '#9fa19f', '#ff8000', '#81b9ef', '#9141cb', '#915121', '#afa981', '#91a119', '#704170', '#60a1b8', '#68a090',
  '#e62829', '#2980ef', '#3fa129', '#fac000', '#ef4179', '#3dcef3', '#5060e1', '#624d4e',
];
/** The same colours by name, for a ROM hack's own type ids (and the types the retail games don't have). */
const NAMED_COLORS = {
  Normal: TYPE_COLORS[0], Fighting: TYPE_COLORS[1], Flying: TYPE_COLORS[2], Poison: TYPE_COLORS[3], Ground: TYPE_COLORS[4],
  Rock: TYPE_COLORS[5], Bug: TYPE_COLORS[6], Ghost: TYPE_COLORS[7], Steel: TYPE_COLORS[8], Fire: TYPE_COLORS[10],
  Water: TYPE_COLORS[11], Grass: TYPE_COLORS[12], Electric: TYPE_COLORS[13], Psychic: TYPE_COLORS[14], Ice: TYPE_COLORS[15],
  Dragon: TYPE_COLORS[16], Dark: TYPE_COLORS[17], Fairy: '#ef70ef', Crystal: '#7fd8e6',
};
export const typeColor = (t) => (shownTypes() ? NAMED_COLORS[typeName(t)] ?? '#9fa19f' : TYPE_COLORS[t] ?? '#9fa19f');

// A ROM hack's save carries no types (its sheet has none): no chips then, and the plain colour.
export const typeChip = (t) => (t == null ? null : el('span', { class: 'type', style: `--t:${typeColor(t)}`, text: typeName(t) }));
export const types = (ts) => (ts?.length ? el('span', { class: 'types' }, typeChip(ts[0]), ts[1] !== ts[0] ? typeChip(ts[1]) : null) : null);

const pad = (n, w) => String(n).padStart(w, '0');
const STAT_LABELS = ['HP', 'Attack', 'Defense', 'Speed', 'Sp. Atk', 'Sp. Def'];
/** The summary screen's order (HP, Atk, Def, Sp. Atk, Sp. Def, Speed) as indexes into the game's. */
const STAT_ORDER = [0, 1, 2, 4, 5, 3];

/**
 * The game's sprite sheet (the app's CloudArt: its party icons, from the player's own ROM), or null: then a Pokémon is a
 * tile in its types' colours with its Dex number. Cell n is species n (Gen 3's internal ids, the DS games' National Dex
 * numbers, as each save keeps them); the egg's is [egg].
 */
let shown = null;
export function setSprites(s) { shown = s; }
const current = () => shown;

/** The sheet's cell for [species] (or the egg) as a sprite element, or null without one. */
function sprite(species, egg = false, sheet = current()) {
  if (!sheet) return null;
  const i = egg ? sheet.egg : species;
  if (!(i > 0 && i < sheet.count)) return null;
  const rows = Math.ceil(sheet.count / sheet.cols);
  const x = (i % sheet.cols) / (sheet.cols - 1) * 100;
  const y = rows > 1 ? Math.floor(i / sheet.cols) / (rows - 1) * 100 : 0;
  return el('i', {
    class: 'spr',
    style: `background-image:url("${sheet.url}");background-size:${sheet.cols * 100}% ${rows * 100}%;background-position:${x}% ${y}%`,
  });
}

/**
 * A Pokémon's tile: its sprite on a plain square (or its Dex number in its type's colour without a sheet), a star when
 * shiny. [sheet]: another game's sprites than the page's (the GAMES list draws every game's team).
 */
export function avatar(mon, size = 'md', sheet = current()) {
  if (!mon) return el('span', { class: `avatar ${size} empty` });
  if (mon.badEgg) return el('span', { class: `avatar ${size} bad`, text: '?' });
  if (mon.isEgg) {
    const s = sprite(0, true, sheet);
    return s ? el('span', { class: `avatar ${size} egg has-sprite`, title: 'Egg' }, s) : el('span', { class: `avatar ${size} egg`, text: 'Egg' });
  }
  const s = sprite(mon.species, false, sheet);
  return el('span', {
    class: `avatar ${size}${s ? ' has-sprite' : ''}`,
    style: `--t:${typeColor(mon.types?.[0])}`,
    title: mon.name,
  }, s ?? el('b', { text: mon.dex ? `#${pad(mon.dex, 3)}` : '' }), mon.shiny ? el('i', { class: 'shiny', text: '★', title: 'Shiny' }) : null);
}

export const genderMark = (g) => (g === 'male' ? el('span', { class: 'g male', text: '♂' }) : g === 'female' ? el('span', { class: 'g female', text: '♀' }) : null);

/** The nickname, unless it's just the species' name in the game's capitals. */
export function nickname(mon) {
  if (mon.isEgg || mon.badEgg || !mon.nickname) return null;
  return mon.nickname.toUpperCase() === mon.name.toUpperCase() ? null : mon.nickname;
}

export function hpBar(hp, max) {
  const f = max ? hp / max : 0;
  return el('span', { class: `hp ${f > 0.5 ? '' : f > 0.2 ? 'mid' : 'low'}` }, el('i', { style: `width:${Math.round(f * 100)}%` }));
}

// ---- the trainer ----

export function trainerCard(save) {
  const t = save.trainer;
  const badges = save.badges;
  const dex = save.dex;
  return el('div', { class: 'card trainer' },
    el('div', { class: 'trainer-top' },
      el('div', {},
        el('div', { class: 'eyebrow', text: 'Trainer' }),
        el('div', { class: 'trainer-name', text: t.name || 'No name yet' }),
        el('div', { class: 'muted small', text: `ID No. ${pad(t.id, 5)}` }),
      ),
      el('div', { class: 'trainer-time' },
        el('div', { class: 'eyebrow', text: 'Play time' }),
        el('div', { class: 'big', text: `${t.hours}:${pad(t.minutes, 2)}` }),
      ),
    ),
    el('div', { class: 'facts' },
      fact('Money', `$${t.money.toLocaleString('en-US')}`),
      t.coins ? fact('Coins', t.coins.toLocaleString('en-US')) : null,
      dex ? (dex.national || !dex.regionalSize
        ? fact('Pokédex (National)', `${dex.caught} caught · ${dex.seen} seen`)
        : fact(`Pokédex (${dex.regionName})`, `${dex.regionalCaught} caught · ${dex.regionalSeen} seen`)) : null,
      fact('Saved in game', `${t.saveCount.toLocaleString('en-US')} times`),
    ),
    badges ? el('div', { class: 'badges' },
      el('span', { class: 'eyebrow', text: `Badges ${badges.filter(Boolean).length} / ${badges.length}` }),
      el('span', { class: 'badge-row' }, badges.map((b, i) => el('span', { class: `badge-dot ${b ? 'on' : ''}`, title: `Badge ${i + 1}`, text: String(i + 1) }))),
    ) : null,
  );
}

const fact = (label, value) => el('div', { class: 'fact' }, el('span', { class: 'label', text: label }), el('span', { class: 'value', text: value }));

// ---- the party ----

export function partyCard(mon, onOpen) {
  const nick = nickname(mon);
  const max = mon.stats[0];
  return el('button', { class: 'card mon-card', style: mon.isEgg || mon.badEgg ? null : `--t:${typeColor(mon.types?.[0])}`, onclick: () => onOpen(mon) },
    el('div', { class: 'mon-head' },
      avatar(mon, 'lg'),
      el('div', { class: 'grow' },
        el('div', { class: 'mon-name' }, el('span', { text: nick ?? mon.name }), genderMark(mon.gender)),
        el('div', { class: 'muted small', text: [nick ? mon.name : null, mon.isEgg ? null : `Lv. ${mon.level}`].filter(Boolean).join(' · ') }),
        mon.isEgg || mon.badEgg ? null : types(mon.types),
      ),
      mon.status ? el('span', { class: `status ${mon.status.toLowerCase()}`, text: mon.status }) : null,
    ),
    mon.isEgg || mon.badEgg ? null : el('div', { class: 'hp-row' }, hpBar(mon.hp, max), el('span', { class: 'small num', text: `${mon.hp} / ${max}` })),
    mon.isEgg || mon.badEgg ? null : el('ul', { class: 'moves' }, mon.moveList.filter(Boolean).map(moveLine)),
    mon.isEgg || mon.badEgg ? null : el('div', { class: 'mon-foot small muted' },
      el('span', { text: mon.heldItem ? `Holds ${mon.itemName}` : 'No item' }),
      el('span', { text: `${natureName(mon.nature)} · ${mon.ability.name}` }),
    ),
  );
}

function moveLine(m) {
  return el('li', {},
    el('span', { class: 'dot', style: `--t:${typeColor(m.type)}` }),
    el('span', { class: 'grow', text: m.name }),
    el('span', { class: 'muted num', text: `${m.pp}/${m.maxPp}` }),
  );
}

// ---- the PC ----

export function boxGrid(box, onOpen) {
  return el('div', { class: 'box-grid' }, box.mons.map((mon) => (mon
    ? el('button', { class: 'box-cell', title: mon.isEgg ? 'Egg' : `${mon.name}, Lv. ${mon.level}`, onclick: () => onOpen(mon) },
      avatar(mon, 'lg'),
      el('span', { class: 'cell-name', text: mon.badEgg ? 'Bad Egg' : mon.isEgg ? 'Egg' : nickname(mon) ?? mon.name }),
      mon.isEgg || mon.badEgg ? null : el('span', { class: 'cell-lv', text: `Lv. ${mon.level}` }))
    : el('span', { class: 'box-cell empty' }))));
}

/** One row of a search over the party and every box. */
export function monRow(mon, where, onOpen) {
  return el('button', { class: 'item mon-row', onclick: () => onOpen(mon) },
    avatar(mon, 'md'),
    el('div', { class: 'grow' },
      el('div', { class: 'title' }, el('span', { text: nickname(mon) ?? mon.name }), genderMark(mon.gender)),
      el('div', { class: 'meta', text: [nickname(mon) ? mon.name : null, mon.isEgg ? null : `Lv. ${mon.level}`, where].filter(Boolean).join(' · ') }),
    ),
    mon.isEgg || mon.badEgg ? null : types(mon.types),
  );
}

// ---- the bag ----

export function pocketTable(pocket) {
  if (!pocket.items.length) return el('p', { class: 'empty', text: 'Nothing in this pocket.' });
  return el('table', { class: 'table' },
    el('thead', {}, el('tr', {}, el('th', { text: 'Item' }), el('th', { class: 'num', text: 'Quantity' }))),
    el('tbody', {}, pocket.items.map((i) => el('tr', {},
      el('td', {}, el('span', { class: 'strong', text: i.name }), i.teaches ? el('span', { class: 'muted', text: `  ${i.teaches}` }) : null),
      el('td', { class: 'num', text: `× ${i.quantity}` })))),
  );
}

// ---- the Pokédex ----

export function dexGrid(entries, regional) {
  return el('div', { class: 'dex-grid' }, entries.map((e) => {
    const n = regional ? e.regional : e.national;
    const state = e.caught ? 'caught' : e.seen ? 'seen' : 'unseen';
    return el('div', { class: `dex-cell ${state}`, style: e.seen ? `--a:${typeColor(e.types?.[0])};--b:${typeColor(e.types?.[1])}` : null },
      e.seen ? sprite(e.species) : null,
      el('span', { class: 'dex-no', text: pad(n, 3) }),
      el('span', { class: 'dex-name', text: e.seen ? e.name : '???' }),
      el('span', { class: 'dex-state', text: e.caught ? 'Caught' : e.seen ? 'Seen' : '' }),
    );
  }));
}

// ---- one Pokémon ----

export function monDetail(mon) {
  if (mon.badEgg) return [el('p', { class: 'muted', text: "This record doesn't read correctly (the game shows it as a Bad Egg)." })];
  if (mon.isEgg) {
    return [section('Egg', el('p', { class: 'muted', text: `Still an egg: about ${mon.friendship} egg cycles to go before it hatches.` }))];
  }
  const nature = natureEffect(mon.nature);
  const max = mon.stats[0];
  const statRows = STAT_ORDER.map((i) => el('tr', {},
    el('td', {}, el('span', { text: STAT_LABELS[i] }), nature?.up === i ? el('span', { class: 'up', text: ' ▲' }) : nature?.down === i ? el('span', { class: 'down', text: ' ▼' }) : null),
    el('td', { class: 'num strong', text: String(mon.stats[i]) }),
    el('td', { class: 'num' }, el('span', { class: `iv ${mon.ivs[i] === 31 ? 'max' : ''}`, text: String(mon.ivs[i]) })),
    el('td', {}, el('span', { class: 'ev' }, el('span', { class: 'bar' }, el('i', { style: `width:${Math.round(mon.evs[i] / 255 * 100)}%` })), el('span', { class: 'num small', text: String(mon.evs[i]) }))),
  ));
  const evTotal = mon.evs.reduce((a, b) => a + b, 0);
  return [
    el('div', { class: 'detail-head' },
      avatar(mon, 'xl'),
      el('div', { class: 'grow' },
        el('div', { class: 'detail-name' }, el('span', { text: nickname(mon) ?? mon.name }), genderMark(mon.gender), mon.shiny ? el('span', { class: 'shiny-tag', text: '★ Shiny' }) : null),
        el('div', { class: 'muted', text: `${nickname(mon) ? `${mon.name} · ` : ''}No. ${pad(mon.dex, 3)} · Lv. ${mon.level}` }),
        types(mon.types),
      ),
    ),
    el('div', { class: 'detail-facts' },
      fact('HP', `${mon.hp} / ${max}`),
      fact('Nature', natureName(mon.nature)),
      fact('Ability', mon.hiddenAbility ? `${mon.ability.name} (hidden)` : mon.ability.name),
      fact('Held item', mon.heldItem ? mon.itemName : 'None'),
      mon.hiddenPower ? fact('Hidden Power', `${typeName(mon.hiddenPower.type)} ${mon.hiddenPower.power}`) : null,
      fact('Friendship', String(mon.friendship)),
    ),
    section('Experience', el('div', { class: 'exp' },
      el('div', { class: 'bar' }, el('i', { style: `width:${Math.round(mon.progress.fraction * 100)}%` })),
      el('span', { class: 'small muted', text: mon.level >= 100 ? `${mon.exp.toLocaleString('en-US')} EXP, the most there is` : `${mon.exp.toLocaleString('en-US')} EXP · ${mon.progress.toNext.toLocaleString('en-US')} to Lv. ${mon.level + 1}` }),
    )),
    section('Moves', el('table', { class: 'table compact' },
      el('thead', {}, el('tr', {}, el('th', { text: 'Move' }), el('th', { text: 'Type' }),
        mon.moveList.some((m) => m?.category != null) ? el('th', { text: 'Kind' }) : null,
        el('th', { class: 'num', text: 'Power' }), el('th', { class: 'num', text: 'Acc.' }), el('th', { class: 'num', text: 'PP' }))),
      el('tbody', {}, mon.moveList.map((m) => (m ? el('tr', {}, el('td', { class: 'strong', text: m.name }), el('td', {}, typeChip(m.type)),
        m.category != null ? el('td', { class: 'small', text: ['Status', 'Physical', 'Special'][m.category] ?? '' }) : null,
        el('td', { class: 'num', text: m.power > 1 ? String(m.power) : '-' }), el('td', { class: 'num', text: m.accuracy ? String(m.accuracy) : '-' }),
        el('td', { class: 'num', text: `${m.pp} / ${m.maxPp}` })) : null))),
    )),
    section('Stats', el('table', { class: 'table compact stats' },
      el('thead', {}, el('tr', {}, el('th', { text: 'Stat' }), el('th', { class: 'num', text: 'Value' }), el('th', { class: 'num', text: 'IV' }), el('th', { text: `EV (${evTotal} / 510)` }))),
      el('tbody', {}, statRows),
    ), nature ? el('p', { class: 'small muted', text: `${natureName(mon.nature)} raises ${STAT_LABELS[nature.up]} and lowers ${STAT_LABELS[nature.down]}.` }) : null),
    section('Where it\'s from', el('div', { class: 'detail-facts' },
      fact('Trainer', `${mon.otName || '?'} (${mon.otGender === 'female' ? '♀' : '♂'}) · ID ${pad(mon.tid, 5)}`),
      fact('Met', [mon.placeName, mon.metLevel ? `at Lv. ${mon.metLevel}` : 'hatched from an egg'].filter(Boolean).join(', ')),
      mon.metDate ? fact('Met on', mon.metDate) : null,
      fact('Game', mon.metGame || '?'),
      fact('Ball', mon.ball || '?'),
      mon.language && mon.language !== 'English' ? fact('Language', mon.language) : null,
      mon.ribbons ? fact('Ribbons', String(mon.ribbons)) : null,
      mon.pokerus ? fact('Pokérus', (mon.pokerus & 0xF) ? 'Has it now' : 'Had it (cured)') : null,
    )),
  ];
}

const section = (title, ...kids) => el('section', { class: 'section' }, el('h3', { text: title }), ...kids);

/** The card for a game the page can't read yet: what the app said about the save when it sent it. */
export function summaryCard(summary) {
  const s = summary ?? {};
  const h = s.playMinutes == null ? null : `${Math.floor(s.playMinutes / 60)}:${pad(s.playMinutes % 60, 2)}`;
  return el('div', { class: 'card trainer' },
    el('div', { class: 'trainer-top' },
      el('div', {},
        el('div', { class: 'eyebrow', text: 'Trainer' }),
        el('div', { class: 'trainer-name', text: s.trainer || 'Unknown' }),
        s.trainerId != null ? el('div', { class: 'muted small', text: `ID No. ${pad(s.trainerId & 0xFFFF, 5)}` }) : null,
      ),
      h ? el('div', { class: 'trainer-time' }, el('div', { class: 'eyebrow', text: 'Play time' }), el('div', { class: 'big', text: h })) : null,
    ),
    el('div', { class: 'facts' },
      s.badges != null ? fact('Badges', `${s.badges} / 8`) : null,
      s.dexCaught != null ? fact('Pokédex', `${s.dexCaught} caught · ${s.dexSeen} seen`) : null,
      s.saveCounter != null ? fact('Saved in game', `${s.saveCounter.toLocaleString('en-US')} times`) : null,
    ),
  );
}
