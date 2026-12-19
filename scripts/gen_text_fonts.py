#!/usr/bin/env python3
"""Writes fonts/PixelOperatorText.ttf and fonts/PixelSmallText.ttf: the app's two pixel fonts for use as ordinary text
fonts (a page, a picture, a design tool), from the ones in app/src/main/assets/fonts.

The app's own files stay on a 16-pixel em, which the Japanese, Korean and Game Boy fonts share with them, so their capitals
are only 9/16 and 8/16 of the font size where most fonts' are about 0.71. Here both fonts' capitals are 0.711 of it, like
Roboto's, Open Sans' and Arial's. They are plain vector fonts: one drawing a letter, scaled to any size, so every size has
the same shapes and strokes (the user's call: a font pixel needn't be a whole number of screen pixels). Pixel Operator's
strokes are an eighth thicker than its font pixel (the user's call too: it read light beside other fonts).

    python3 scripts/gen_text_fonts.py          (needs fonttools; rerun after changing either font)
"""
from collections import Counter
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
PX = 100                # a font pixel in the source fonts
FINE = 16               # a font pixel is cut this fine here, to thicken strokes by part of one
UNIT = 25               # font units to such a part
CAP = 0.711             # capitals over font size in Roboto, Open Sans, Arial
FONTS = [
    # source, output, family, rows of a capital, of an x, sixteenths of a font pixel added on every side of a stroke
    ("PixelOperator.ttf", "PixelOperatorText.ttf", "Pixel Operator Text", 9, 7, 1),
    ("PixelSmall.ttf", "PixelSmallText.ttf", "PokeDaisy Pixel Small Text", 8, 6, 0),
]


def bitmap(glyph_set, name):
    """The lit (column, row) cells of a glyph drawn on the pixel grid, row 0 on the baseline."""
    pen = DecomposingRecordingPen(glyph_set)
    glyph_set[name].draw(pen)
    edges, start, last = [], None, None
    for op, args in pen.value:
        if op == "moveTo":
            start = last = args[0]
        elif op == "lineTo":
            edges.append((last, args[0]))
            last = args[0]
        elif op == "closePath":
            edges.append((last, start))
        else:
            raise SystemExit(f"{name}: {op} in a pixel font")
    winding = Counter()
    for (x0, y0), (x1, y1) in edges:
        x0, y0, x1, y1 = int(x0), int(y0), int(x1), int(y1)
        if any(v % PX for v in (x0, y0, x1, y1)) or (x0 != x1 and y0 != y1):
            raise SystemExit(f"{name}: off the pixel grid")
        if x0 == x1:
            step = 1 if y1 > y0 else -1
            for row in range(min(y0, y1) // PX, max(y0, y1) // PX):
                winding[x0 // PX, row] += step
    cells = set()
    for row in {r for _, r in winding}:
        n = 0
        cols = [c for c, r in winding if r == row]
        for c in range(min(cols), max(cols)):
            n += winding[c, row]
            if n:
                cells.add((c, row))
    return cells


def thickened(cells, grow):
    """The cells cut FINE times finer, each grown by [grow] on every side; the whole moved up by as much, so letters still
    stand on the baseline."""
    return {(x, y + grow) for c, r in cells for x in range(c * FINE - grow, (c + 1) * FINE + grow)
            for y in range(r * FINE - grow, (r + 1) * FINE + grow)}


def contours(cells):
    """The outlines round the lit cells as corner lists, the lit side on the right: one outline a shape, with no seams
    between its cells."""
    ways = {}
    for c, r in cells:
        for a, b, beside in (((c, r), (c, r + 1), (c - 1, r)), ((c, r + 1), (c + 1, r + 1), (c, r + 1)),
                             ((c + 1, r + 1), (c + 1, r), (c + 1, r)), ((c + 1, r), (c, r), (c, r - 1))):
            if beside not in cells:
                ways.setdefault(a, []).append(b)
    out = []
    while ways:
        start = at = min(ways)
        path, way = [], None
        while True:
            # Where two cells touch by a corner, turn right: each keeps an outline of its own.
            right = way and (at[0] + way[1], at[1] - way[0])
            to = right if right in ways[at] else ways[at][0]
            ways[at].remove(to)
            if not ways[at]:
                del ways[at]
            if (to[0] - at[0], to[1] - at[1]) != way:
                path.append(at)
            way, at = (to[0] - at[0], to[1] - at[1]), to
            if at == start:
                break
        out.append(path)
    return out


def build(source, output, family, cap_rows, x_rows, grow):
    src = TTFont(ROOT / "app/src/main/assets/fonts" / source)
    glyph_set, cmap, order = src.getGlyphSet(), src.getBestCmap(), src.getGlyphOrder()
    cells = {g: thickened(bitmap(glyph_set, g), grow) for g in order}
    cap, x_height = (cap_rows * FINE + 2 * grow) * UNIT, (x_rows * FINE + 2 * grow) * UNIT
    rows = {r for g in order for _, r in cells[g]}
    glyf = {}
    for g in order:
        pen = TTGlyphPen(None)
        for path in contours(cells[g]):
            pen.moveTo((path[0][0] * UNIT, path[0][1] * UNIT))
            for c, r in path[1:]:
                pen.lineTo((c * UNIT, r * UNIT))
            pen.closePath()
        glyf[g] = pen.glyph()

    fb = FontBuilder(round(cap / CAP), isTTF=True)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyf)
    fb.setupHorizontalMetrics({g: (src["hmtx"][g][0] * FINE * UNIT // PX, min((c for c, _ in cells[g]), default=0) * UNIT) for g in order})
    # A line as tall as other fonts' (about 1.2 of the size), with room for an accented capital.
    ascent, descent = (max(rows) + 1) * UNIT, min(rows) * UNIT
    fb.setupHorizontalHeader(ascent=ascent, descent=descent, lineGap=0)
    fb.setupNameTable({"familyName": family, "styleName": "Regular", "uniqueFontIdentifier": f"{family} 1.0",
                       "fullName": family, "psName": family.replace(" ", "") + "-Regular", "version": "Version 1.000"})
    fb.setupOS2(version=4, sTypoAscender=ascent, sTypoDescender=descent, sTypoLineGap=0, usWinAscent=ascent, usWinDescent=-descent,
                sxHeight=x_height, sCapHeight=cap, fsSelection=0x40 | 0x80, achVendID="PKDY")
    fb.setupPost()
    fb.font["head"].created = fb.font["head"].modified = 3_849_984_000     # fixed, so a rerun writes the same file
    fb.font.recalcTimestamp = False
    out = ROOT / "fonts" / output
    out.parent.mkdir(exist_ok=True)
    fb.save(out)
    upm = fb.font["head"].unitsPerEm
    print(f"wrote fonts/{output}: {len(cmap)} characters, {out.stat().st_size // 1024} KB, capitals {cap / upm:.4f} of the size")


if __name__ == "__main__":
    for spec in FONTS:
        build(*spec)
