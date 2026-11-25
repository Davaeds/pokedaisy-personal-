// SAVE HISTORY's "what changed": two readings of one game's saves (gen3.js's readGen3 / nds.js's readNds, the same shape)
// compared, older to newer, in a few plain lines. Pure, so test/cloud-web.test.js runs it as it is.

const MAX_NAMES = 4;

/** A Pokémon's identity across saves: the game never changes these two. */
const idOf = (m) => `${m.personality}:${m.otId}`;
const monName = (m) => (m.nickname && m.nickname.toUpperCase() !== String(m.name).toUpperCase() ? `${m.nickname} (${m.name})` : m.name);
const minutesOf = (t) => (t?.hours ?? 0) * 60 + (t?.minutes ?? 0);
const hm = (minutes) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;

function list(names) {
  if (names.length <= MAX_NAMES) return names.join(', ');
  return `${names.slice(0, MAX_NAMES).join(', ')} and ${names.length - MAX_NAMES} more`;
}

/** Every real Pokémon in a reading (party first, then the boxes), eggs and bad eggs left out. */
function monsOf(r) {
  return [...(r.party ?? []), ...(r.boxes ?? []).flatMap((b) => b.mons)].filter((m) => m && !m.badEgg && !m.isEgg);
}

/**
 * What [newer] has that [older] didn't, as short lines ("Played 1:20 more", "Badge 5", "Caught 3: ..."). Empty when
 * nothing the page can read moved. Either reading may lack its Pokémon (a hack's: trainer only); then only the trainer's
 * lines.
 */
export function saveChanges(older, newer) {
  if (!older?.ok || !newer?.ok) return [];
  const out = [];
  const played = minutesOf(newer.trainer) - minutesOf(older.trainer);
  if (played > 0) out.push(`Played ${hm(played)} more`);
  else if (played < 0) out.push(`Play time went back ${hm(-played)}: an older save`);

  const money = (newer.trainer?.money ?? 0) - (older.trainer?.money ?? 0);
  if (money) out.push(`Money ${money > 0 ? '+' : '-'}$${Math.abs(money).toLocaleString('en-US')}`);

  const badges = (newer.badges ?? []).map((on, i) => (on && !older.badges?.[i] ? i + 1 : 0)).filter(Boolean);
  if (badges.length) out.push(badges.length === 1 ? `Badge ${badges[0]}` : `Badges ${badges.join(', ')}`);

  if (older.dex && newer.dex) {
    const had = new Set(older.dex.entries.filter((e) => e.caught).map((e) => e.national));
    const caught = newer.dex.entries.filter((e) => e.caught && !had.has(e.national)).map((e) => e.name);
    if (caught.length) out.push(`Pokédex: ${caught.length} new (${list(caught)})`);
  }

  if (older.party && newer.party) {
    const before = new Map(monsOf(older).map((m) => [idOf(m), m]));
    const after = new Map(monsOf(newer).map((m) => [idOf(m), m]));
    const evolved = [];
    const levels = [];
    for (const m of newer.party) {
      const was = m && before.get(idOf(m));
      if (!was || m.isEgg || m.badEgg) continue;
      if (was.species !== m.species) evolved.push(`${monName(was)} into ${m.name}`);
      else if (m.level > was.level) levels.push(`${monName(m)} Lv ${was.level} to ${m.level}`);
    }
    const joined = [...after.values()].filter((m) => !before.has(idOf(m))).map((m) => `${monName(m)} Lv ${m.level}`);
    const gone = [...before.values()].filter((m) => !after.has(idOf(m))).map(monName);
    if (joined.length) out.push(`New: ${list(joined)}`);
    if (evolved.length) out.push(`Evolved: ${list(evolved)}`);
    if (levels.length) out.push(`Levels: ${list(levels)}`);
    if (gone.length) out.push(`No longer here: ${list(gone)}`);
  }
  return out;
}
