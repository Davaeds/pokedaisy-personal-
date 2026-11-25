// SHARE CARD on the /cloud/ page: one game's progress as a picture to post anywhere (1200 x 630, a link preview's
// shape). What's on it comes from the save the page reads; the look is PokeDaisy's own (its blue, its pixel font, drawn
// here). cardModel is pure, so test/cloud-web.test.js runs it; drawCard paints it on a canvas in the browser.

/**
 * The switch for the games' own art on the card. On: the party is drawn with its sprites, from the player's own sheet
 * (cloud/CloudArt.kt: built from their own ROM, never ours). Off: our own tiles, a Dex number on the type's colour,
 * whatever the player picks. Badges are always drawn as our own pips.
 */
export const GAME_ART = true;

const minutes = (t) => (t?.hours ?? 0) * 60 + (t?.minutes ?? 0);

/** What the card shows of [save] (a reading of [head]'s save), with the party's pictures only when [gameArt] allows. */
export function cardModel(head, save, { gameArt = GAME_ART, pictures = true } = {}) {
  const t = save?.trainer ?? {};
  const dex = save?.dex;
  const badges = Array.isArray(save?.badges) ? save.badges : [];
  const total = minutes(t);
  return {
    title: String(head?.title || 'A game').slice(0, 60),
    trainer: String(t.name || '').slice(0, 16),
    playTime: `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`,
    badges: { got: badges.filter(Boolean).length, total: badges.length, each: badges.map(Boolean) },
    dex: dex ? (dex.national || !dex.regionalSize
      ? { label: 'National Pokédex', caught: dex.caught }
      : { label: `${dex.regionName} Pokédex`, caught: dex.regionalCaught }) : null,
    party: (save?.party ?? []).filter((m) => m && !m.badEgg).slice(0, 6).map((m) => ({
      species: m.species, dex: m.dex ?? 0, name: m.isEgg ? 'Egg' : String(m.nickname || m.name || '').slice(0, 12),
      level: m.isEgg ? null : m.level, types: m.types ?? [0, 0], shiny: !!m.shiny, isEgg: !!m.isEgg,
    })),
    pictures: gameArt && pictures,
  };
}

const BLUE = '#3D6FE0';
const INK = '#1C2440';
const MUTED = '#6B7491';
const PAPER = '#FFFFFF';
const FONT = "'Pixel Operator', monospace";

/**
 * Paints [model] (cardModel's) on [canvas] (1200 x 630). [sheet]: the game's sprite sheet ({ image, cols, cell, count, egg })
 * when the model has pictures; [logo]: PokeDaisy's flower (an image); [typeColor]: a type's colour (view.js').
 */
export function drawCard(canvas, model, { sheet = null, logo = null, typeColor = () => '#9fa19f' } = {}) {
  canvas.width = 1200;
  canvas.height = 630;
  const g = canvas.getContext('2d');
  g.imageSmoothingEnabled = false;
  // The backdrop: PokeDaisy's blue, a lighter band, whole-pixel squares.
  g.fillStyle = BLUE;
  g.fillRect(0, 0, 1200, 630);
  g.fillStyle = 'rgba(255,255,255,0.08)';
  for (let y = 0; y < 630; y += 40) for (let x = (y / 40) % 2 ? 0 : 40; x < 1200; x += 80) g.fillRect(x, y, 40, 40);
  const panel = (x, y, w, h) => {
    g.fillStyle = 'rgba(0,0,0,0.18)';
    g.fillRect(x + 8, y + 8, w, h);
    g.fillStyle = PAPER;
    g.fillRect(x, y, w, h);
    g.fillStyle = INK;
    g.fillRect(x, y, w, 6);
  };
  const text = (s, x, y, size, color = INK, align = 'left') => {
    g.font = `${size}px ${FONT}`;
    g.fillStyle = color;
    g.textAlign = align;
    g.textBaseline = 'alphabetic';
    g.fillText(s, x, y);
  };
  const fit = (s, size, max) => {
    g.font = `${size}px ${FONT}`;
    while (size > 16 && g.measureText(s).width > max) { size -= 2; g.font = `${size}px ${FONT}`; }
    return size;
  };

  // Header: the flower and the name, the game.
  if (logo) g.drawImage(logo, 48, 36, 56, 56);
  text('PokeDaisy', logo ? 120 : 48, 80, 40, PAPER);
  text('pokedaisy.com', 1152, 80, 28, 'rgba(255,255,255,0.8)', 'right');

  panel(48, 120, 1104, 200);
  text(model.title, 80, 186, fit(model.title, 56, 1040));
  if (model.trainer) text(model.trainer, 80, 248, 40, BLUE);
  const facts = [
    ['PLAY TIME', model.playTime],
    model.badges.total ? ['BADGES', `${model.badges.got} / ${model.badges.total}`] : null,
    model.dex ? [model.dex.label.toUpperCase(), `${model.dex.caught} caught`] : null,
  ].filter(Boolean);
  facts.forEach(([label, value], i) => {
    const x = 80 + i * 340;
    text(label, x, 284, 20, MUTED);
    text(value, x, 306, 24);
  });
  // Badges: our own pips, lit for each one won.
  model.badges.each.forEach((on, i) => {
    const x = 1110 - (model.badges.each.length - i) * 34;
    g.fillStyle = on ? '#F2B53C' : '#D9DEEA';
    g.fillRect(x, 222, 26, 26);
    g.fillStyle = on ? '#B97E10' : '#BFC6D8';
    g.fillRect(x, 244, 26, 4);
  });

  // The party: six slots.
  panel(48, 340, 1104, 262);
  text('PARTY', 80, 378, 22, MUTED);
  model.party.forEach((m, i) => {
    const x = 80 + i * 178;
    const y = 394;
    const tile = 120;
    g.fillStyle = typeColor(m.types[0]);
    g.globalAlpha = model.pictures ? 0.18 : 1;
    g.fillRect(x, y, tile, tile);
    g.globalAlpha = 1;
    const cell = model.pictures && sheet ? (m.isEgg ? sheet.egg : m.species) : -1;
    if (cell > 0 && cell < sheet.count) {
      const c = sheet.cell ?? 32;
      g.drawImage(sheet.image, (cell % sheet.cols) * c, Math.floor(cell / sheet.cols) * c, c, c, x + (tile - 96) / 2, y + (tile - 96) / 2, 96, 96);
    } else {
      text(m.isEgg ? 'EGG' : `#${String(m.dex).padStart(3, '0')}`, x + tile / 2, y + tile / 2 + 12, 32, PAPER, 'center');
    }
    if (m.shiny) text('★', x + tile - 8, y + 30, 28, '#F2B53C', 'right');
    text(m.name, x + tile / 2, y + tile + 32, fit(m.name, 24, 168), INK, 'center');
    if (m.level != null) text(`Lv. ${m.level}`, x + tile / 2, y + tile + 58, 22, MUTED, 'center');
  });
  if (!model.party.length) text('No Pokémon yet', 80, 480, 28, MUTED);
  return canvas;
}
