import type opentype from 'opentype.js';
import type { ParsedFontResult } from '../types/font';

export interface ShowcaseAlternateGlyph {
  glyphIndex: number;
  glyphName: string;
  featureTag: string;
  unicode?: number;
}

export interface CharAlternateOverride {
  glyphIndex: number;
  glyphName: string;
  featureTag: string;
}

export interface ShowcaseLayerConfig {
  id: string;
  fontIndex: number;
  label: string;
  color: string;
  visible: boolean;
}

export interface ShowcaseShapingOptions {
  enableLiga: boolean;
  enableDlig: boolean;
  charOverrides: Record<number, CharAlternateOverride>;
}

export type ShowcaseDisplayMode = 'stacked' | 'grid';

export interface ShowcaseExportParams {
  title: string;
  text: string;
  loadedFonts: ParsedFontResult[];
  layers: ShowcaseLayerConfig[]; // top-to-bottom (#1 = frontmost, #N = backmost)
  theme: 'light' | 'dark';
  fontSize: number; // px in reference canvas
  letterSpacing: number; // px
  width: number;
  height: number;
  scale: number; // 1 or 2
  shaping: ShowcaseShapingOptions;
  displayMode?: ShowcaseDisplayMode;
  gridSampleText?: string;
  gridUnifiedInk?: boolean;
  showUpdateBadge?: boolean;
  updateLabel?: string;
}

export interface AutoGridLayout {
  cols: number;
  rows: number;
  padX: number;
  padY: number;
  gapX: number;
  gapY: number;
  cellW: number;
  cellH: number;
}

/**
 * Computes a balanced grid layout (cols x rows) that auto-adjusts to any canvas aspect ratio
 * (2:1 Wide, 3:2 Standard, 16:9, 1:1), number of visible styles, and specimen length
 * (single capital glyph like "B" -> near-square tall cells for maximum detail).
 */
export function computeAutoGridLayout(
  count: number,
  stageW: number,
  stageH: number,
  charCount = 1
): AutoGridLayout {
  const n = Math.max(1, count);
  const isCompactGlyph = charCount <= 2;
  const padX = Math.round(stageW * (isCompactGlyph ? 0.032 : 0.045));
  const padY = Math.round(stageH * (isCompactGlyph ? 0.048 : 0.065));
  const gapX = Math.max(14, Math.round(stageW * (isCompactGlyph ? 0.018 : 0.025)));
  const gapY = Math.max(18, Math.round(stageH * (isCompactGlyph ? 0.05 : 0.055)));
  const availW = Math.max(120, stageW - padX * 2);
  const availH = Math.max(100, stageH - padY * 2);

  let bestCols = 1;
  let bestScore = -Infinity;
  // Single capital glyph (e.g. "B") looks largest & sharpest in near-square/slightly portrait cells (~0.92)
  const targetRatio = isCompactGlyph ? 0.92 : charCount <= 5 ? 1.65 : 2.55;

  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const cellW = (availW - gapX * (cols - 1)) / cols;
    const cellH = (availH - gapY * (rows - 1)) / rows;
    if (cellW <= 20 || cellH <= 20) continue;
    const ratio = cellW / cellH;
    const ratioPenalty = Math.abs(Math.log(ratio / targetRatio));
    const emptySlots = cols * rows - n;
    const areaScore = Math.log(cellW * cellH);
    const score = areaScore - ratioPenalty * 1.45 - emptySlots * 0.16;
    if (score > bestScore) {
      bestScore = score;
      bestCols = cols;
    }
  }

  const rows = Math.ceil(n / bestCols);
  const cellW = (availW - gapX * (bestCols - 1)) / bestCols;
  const cellH = (availH - gapY * (rows - 1)) / rows;

  return { cols: bestCols, rows, padX, padY, gapX, gapY, cellW, cellH };
}

export interface ShapedGlyphSlot {
  glyph: opentype.Glyph;
  charIndex: number; // start character index in text
  charLength: number; // 1 for normal char, 2+ for ligature
  rawText: string;
  x: number;
  advanceWidth: number;
}

const ALLOWED_ALT_TAGS = new Set([
  'aalt',
  'salt',
  'swsh',
  'titl',
  'calt',
  ...Array.from({ length: 20 }, (_, i) => `ss${String(i + 1).padStart(2, '0')}`),
]);

function getCoverageIndex(cov: any, glyphIndex: number): number {
  if (!cov) return -1;
  if (cov.format === 2 && Array.isArray(cov.ranges)) {
    const range = cov.ranges.find((r: any) => glyphIndex >= r.start && glyphIndex <= r.end);
    if (range) return range.index + (glyphIndex - range.start);
  } else if (Array.isArray(cov.glyphs)) {
    return cov.glyphs.indexOf(glyphIndex);
  } else if (Array.isArray(cov)) {
    return cov.indexOf(glyphIndex);
  }
  return -1;
}

/**
 * Extract all singular alternate glyphs for a character from GSUB lookup types 1 & 3.
 */
export function extractAlternatesForChar(
  font: opentype.Font | null,
  targetChar: string
): ShowcaseAlternateGlyph[] {
  if (!font || !targetChar || targetChar.trim() === '') return [];

  let baseGid = 0;
  try {
    baseGid = font.charToGlyphIndex(targetChar);
  } catch {
    baseGid = 0;
  }
  if (!baseGid) return [];

  const alternates: ShowcaseAlternateGlyph[] = [];
  const gsub = (font.tables as any)?.gsub;
  if (!gsub || !Array.isArray(gsub.features) || !Array.isArray(gsub.lookups)) {
    return alternates;
  }

  gsub.features.forEach((featureRecord: any) => {
    const tag = String(featureRecord?.tag || '');
    if (!ALLOWED_ALT_TAGS.has(tag)) return;

    const lookupIndices: number[] = featureRecord?.feature?.lookupListIndexes || [];
    lookupIndices.forEach((lookupIdx) => {
      const lookup = gsub.lookups[lookupIdx];
      if (!lookup || !Array.isArray(lookup.subtables)) return;

      lookup.subtables.forEach((subtable: any) => {
        try {
          const covIdx = getCoverageIndex(subtable.coverage, baseGid);
          if (covIdx === -1) return;

          const extracted: number[] = [];
          if (lookup.lookupType === 1) {
            if (subtable.deltaGlyphId !== undefined) {
              extracted.push((baseGid + subtable.deltaGlyphId) & 0xffff);
            } else if (Array.isArray(subtable.substitute)) {
              const sub = subtable.substitute[covIdx];
              if (sub !== undefined) extracted.push(sub);
            }
          } else if (lookup.lookupType === 3) {
            const altSets =
              subtable.alternateSets || subtable.alternateSet || subtable.alternates || [];
            const set = altSets[covIdx];
            if (set) {
              if (Array.isArray(set)) extracted.push(...set);
              else if (Array.isArray(set.alternateGlyphs)) extracted.push(...set.alternateGlyphs);
              else if (Array.isArray(set.alternates)) extracted.push(...set.alternates);
              else if (Array.isArray(set.glyphs)) extracted.push(...set.glyphs);
            }
          }

          extracted.forEach((altGid, idxInFeature) => {
            const gid = Number(altGid);
            if (!gid || gid === baseGid || Number.isNaN(gid)) return;
            const g = font.glyphs.get(gid);
            if (!g) return;
            if (!alternates.some((a) => a.glyphIndex === gid)) {
              const rawTag = tag === 'aalt' ? 'salt' : tag;
              alternates.push({
                glyphIndex: gid,
                glyphName: g.name || `gid${gid}`,
                featureTag:
                  rawTag === 'salt' || rawTag === 'swsh'
                    ? `${rawTag} #${idxInFeature + 1}`
                    : rawTag,
                unicode: g.unicode,
              });
            }
          });
        } catch {
          // Skip malformed subtable
        }
      });
    });
  });

  return alternates;
}

interface LigatureRule {
  sequence: number[];
  ligGlyph: number;
}

function extractLigatureRules(
  font: opentype.Font,
  enabledTags: Set<string>
): LigatureRule[] {
  const rules: LigatureRule[] = [];
  if (enabledTags.size === 0) return rules;
  const gsub = (font.tables as any)?.gsub;
  if (!gsub || !Array.isArray(gsub.features) || !Array.isArray(gsub.lookups)) return rules;

  const visitedLookups = new Set<number>();
  gsub.features.forEach((featureRecord: any) => {
    const tag = String(featureRecord?.tag || '');
    if (!enabledTags.has(tag)) return;
    const lookupIndices: number[] = featureRecord?.feature?.lookupListIndexes || [];
    lookupIndices.forEach((lookupIdx) => {
      if (visitedLookups.has(lookupIdx)) return;
      visitedLookups.add(lookupIdx);
      const lookup = gsub.lookups[lookupIdx];
      if (!lookup || lookup.lookupType !== 4 || !Array.isArray(lookup.subtables)) return;

      lookup.subtables.forEach((subtable: any) => {
        try {
          const cov = subtable.coverage;
          const ligSets = subtable.ligatureSets || [];
          if (!cov || !Array.isArray(ligSets)) return;

          const firstGlyphs: number[] = [];
          if (cov.format === 2 && Array.isArray(cov.ranges)) {
            cov.ranges.forEach((r: any) => {
              for (let g = r.start; g <= r.end; g++) firstGlyphs.push(g);
            });
          } else if (Array.isArray(cov.glyphs)) {
            firstGlyphs.push(...cov.glyphs);
          }

          firstGlyphs.forEach((firstGid, idx) => {
            const ligSet = ligSets[idx];
            if (!Array.isArray(ligSet)) return;
            ligSet.forEach((lig: any) => {
              const comps: number[] = Array.isArray(lig.components) ? lig.components : [];
              const ligGlyph = Number(lig.ligGlyph);
              if (comps.length > 0 && ligGlyph > 0) {
                rules.push({
                  sequence: [firstGid, ...comps.map(Number)],
                  ligGlyph,
                });
              }
            });
          });
        } catch {
          // Ignore malformed subtable
        }
      });
    });
  });

  rules.sort((a, b) => b.sequence.length - a.sequence.length);
  return rules;
}

function findGlyphByName(font: opentype.Font, glyphName: string): opentype.Glyph | null {
  if (!glyphName) return null;
  const total = font.glyphs.length;
  for (let i = 0; i < total; i++) {
    const g = font.glyphs.get(i);
    if (g && g.name === glyphName) return g;
  }
  return null;
}

export interface ShapedLayerPath {
  pathD: string;
  advanceWidth: number;
  ascent: number;
  descent: number;
  slots: ShapedGlyphSlot[];
}

/**
 * Resolve shaped glyphs + exact X hit-box coordinates for direct on-canvas glyph selection.
 */
export function buildLayerPathAtOrigin(
  font: opentype.Font,
  text: string,
  fontSize: number,
  letterSpacing: number,
  shaping: ShowcaseShapingOptions
): ShapedLayerPath {
  const chars = Array.from(text || '');
  const upm = font.unitsPerEm || 1000;
  const scale = fontSize / upm;
  const ascent = (font.ascender || upm * 0.8) * scale;
  const descent = Math.abs(font.descender || upm * 0.2) * scale;

  if (chars.length === 0) {
    return { pathD: '', advanceWidth: 0, ascent, descent, slots: [] };
  }

  const baseGids = chars.map((ch) => {
    try {
      return font.charToGlyphIndex(ch);
    } catch {
      return 0;
    }
  });

  const enabledTags = new Set<string>();
  if (shaping.enableLiga) enabledTags.add('liga');
  if (shaping.enableDlig) enabledTags.add('dlig');
  const ligRules = extractLigatureRules(font, enabledTags);

  const rawSlots: Array<{ glyph: opentype.Glyph; charIndex: number; charLength: number; rawText: string }> = [];
  let i = 0;

  while (i < chars.length) {
    const manual = shaping.charOverrides[i];
    if (manual) {
      const matched =
        findGlyphByName(font, manual.glyphName) ||
        (manual.glyphIndex < font.glyphs.length ? font.glyphs.get(manual.glyphIndex) : null);
      if (matched) {
        rawSlots.push({ glyph: matched, charIndex: i, charLength: 1, rawText: chars[i] });
        i += 1;
        continue;
      }
    }

    let matchedLig: opentype.Glyph | null = null;
    let matchedLen = 0;

    if (ligRules.length > 0) {
      for (const rule of ligRules) {
        const len = rule.sequence.length;
        if (i + len > chars.length) continue;

        let ok = true;
        for (let k = 0; k < len; k++) {
          if (shaping.charOverrides[i + k] || baseGids[i + k] !== rule.sequence[k]) {
            ok = false;
            break;
          }
        }
        if (ok) {
          const lg = font.glyphs.get(rule.ligGlyph);
          if (lg) {
            matchedLig = lg;
            matchedLen = len;
            break;
          }
        }
      }
    }

    if (matchedLig && matchedLen > 0) {
      rawSlots.push({
        glyph: matchedLig,
        charIndex: i,
        charLength: matchedLen,
        rawText: chars.slice(i, i + matchedLen).join(''),
      });
      i += matchedLen;
    } else {
      const g = font.glyphs.get(baseGids[i]) || font.glyphs.get(0);
      if (g) {
        rawSlots.push({ glyph: g, charIndex: i, charLength: 1, rawText: chars[i] });
      }
      i += 1;
    }
  }

  let cursorX = 0;
  const parts: string[] = [];
  const slots: ShapedGlyphSlot[] = [];

  for (let idx = 0; idx < rawSlots.length; idx++) {
    const item = rawSlots[idx];
    if (idx > 0) {
      const kern = font.getKerningValue(rawSlots[idx - 1].glyph, item.glyph) || 0;
      cursorX += kern * scale + letterSpacing;
    }
    const adv = (item.glyph.advanceWidth || upm * 0.5) * scale;
    try {
      const p = item.glyph.getPath(cursorX, 0, fontSize);
      const d = p.toPathData(2);
      if (d) parts.push(d);
    } catch {
      // Ignore empty glyph
    }
    slots.push({
      glyph: item.glyph,
      charIndex: item.charIndex,
      charLength: item.charLength,
      rawText: item.rawText,
      x: cursorX,
      advanceWidth: adv,
    });
    cursorX += adv;
  }

  return {
    pathD: parts.join(' '),
    advanceWidth: cursorX,
    ascent,
    descent,
    slots,
  };
}

/**
 * Build a tightly-cropped SVG path + viewBox for a single glyph icon (Alternate & Glyph Pickers).
 */
export function getCroppedGlyphIconData(
  font: opentype.Font | null,
  glyphIndex: number
): { pathD: string; viewBox: string } | null {
  if (!font) return null;
  const glyph = font.glyphs?.get(glyphIndex);
  if (!glyph) return null;

  try {
    const path = glyph.getPath(0, 0, 100);
    const bbox = path.getBoundingBox();
    const d = path.toPathData(2);
    if (!d) return null;

    const w = Math.max(1, bbox.x2 - bbox.x1);
    const h = Math.max(1, bbox.y2 - bbox.y1);
    const pad = Math.max(w, h) * 0.14;
    const vx = (bbox.x1 - pad).toFixed(1);
    const vy = (bbox.y1 - pad).toFixed(1);
    const vw = (w + pad * 2).toFixed(1);
    const vh = (h + pad * 2).toFixed(1);

    return { pathD: d, viewBox: `${vx} ${vy} ${vw} ${vh}` };
  } catch {
    return null;
  }
}

function escapeXml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function getShowcasePalette(theme: 'light' | 'dark') {
  return theme === 'dark'
    ? {
        outerBg: '#0B0B0C',
        cardBg: '#141416',
        footerBg: '#0E0E10',
        pillBg: '#1B1B1F',
        rule: '#32323A',
        ink: '#F2F2F2',
        inkMuted: '#8B8B94',
        accent: '#3B6BFF',
        dotColor: 'rgba(255,255,255,0.16)',
        eyeStroke: '#8B8B94',
      }
    : {
        outerBg: '#F4F3EE',
        cardBg: '#FFFFFF',
        footerBg: '#EAE8E0',
        pillBg: '#FFFFFF',
        rule: '#C9C6BC',
        ink: '#0D0D0D',
        inkMuted: '#686762',
        accent: '#2B5CFF',
        dotColor: 'rgba(17,17,16,0.16)',
        eyeStroke: '#686762',
      };
}

/**
 * Generate a 100% standalone, crisp SVG matching the exact Subqi Layered Showcase UI card
 * (Header bar with right-side Swiss technical pills, Dotted stage, Stacked vector layers, Darker Footer #1..#N cards).
 */
export function buildShowcaseSvgString(params: ShowcaseExportParams): string {
  const {
    title,
    text,
    loadedFonts,
    layers,
    theme,
    fontSize,
    letterSpacing,
    width,
    height,
    shaping,
    displayMode = 'stacked',
    gridSampleText = 'B',
    gridUnifiedInk = true,
    showUpdateBadge = false,
    updateLabel = 'UPDATED',
  } = params;

  const palette = getShowcasePalette(theme);
  const isGridMode = displayMode === 'grid';

  const pad = Math.round(Math.min(width, height) * 0.032);
  const cardX = pad;
  const cardY = pad;
  const cardW = width - pad * 2;
  const cardH = height - pad * 2;

  const headerH = Math.max(82, Math.round(cardH * 0.125));
  const footerH = isGridMode ? 0 : Math.max(112, Math.round(cardH * 0.175));
  const stageY = cardY + headerH;
  const stageH = Math.max(160, cardH - headerH - footerH);
  const stageCx = cardX + cardW / 2;
  const stageCy = stageY + stageH / 2;

  const activeLayers = layers.filter((l) => l.visible && loadedFonts[l.fontIndex]);
  const renderOrder = [...activeLayers].reverse(); // back-to-front

  const sampleText = text.trim() ? text : title || 'Layered';
  const stageScale = Math.min(cardW / 1360, stageH / 480);
  const scaledFontSize = Math.max(24, fontSize * Math.max(0.55, stageScale));
  const scaledLetterSpacing = letterSpacing * Math.max(0.55, stageScale);

  let stageContentSvg = '';

  if (isGridMode) {
    // Non-Stacking Separated Styles Grid (default single capital glyph "B" for crystal-clear micro-detail)
    const gridText = (gridSampleText || 'B').trim() || 'B';
    const gridCharLen = Array.from(gridText).length;
    const grid = computeAutoGridLayout(activeLayers.length, cardW, stageH, gridCharLen);
    const refSize = 180;
    const gridBuilt = activeLayers.map((layer) => {
      const f = loadedFonts[layer.fontIndex]?.font;
      const shaped = f
        ? buildLayerPathAtOrigin(
            f,
            gridText,
            refSize,
            gridCharLen > 1 ? letterSpacing * (refSize / Math.max(48, fontSize)) : 0,
            shaping
          )
        : { pathD: '', advanceWidth: 0, ascent: refSize * 0.75, descent: refSize * 0.2, slots: [] };
      return { layer, shaped };
    });

    const maxAdv = Math.max(1, ...gridBuilt.map((b) => b.shaped.advanceWidth));
    const maxGlyphH = Math.max(
      refSize * 0.82,
      ...gridBuilt.map((b) => b.shaped.ascent + b.shaped.descent)
    );
    const labelBandH = Math.max(30, Math.min(48, Math.round(grid.cellH * 0.2)));
    const availCellW = grid.cellW * 0.86;
    const availCellH = Math.max(40, (grid.cellH - labelBandH) * 0.82);
    const uniformScale = Math.min(availCellW / maxAdv, availCellH / maxGlyphH);
    const labelFontSize = Math.max(12, Math.min(18, Math.round(grid.cellH * 0.072)));
    const unifiedFill = theme === 'dark' ? '#E2ECFF' : '#162863';

    // Edge-to-edge horizontal divider lines matching the exact canvas UI border color & 1px stroke
    const rowDividers: string[] = [];
    for (let r = 1; r < grid.rows; r++) {
      const divY = Math.round(stageY + grid.padY + r * grid.cellH + (r - 0.5) * grid.gapY) + 0.5;
      rowDividers.push(
        `<line x1="${cardX}" y1="${divY.toFixed(1)}" x2="${cardX + cardW}" y2="${divY.toFixed(1)}" stroke="${palette.rule}" stroke-width="1" />`
      );
    }

    const cellsSvg = gridBuilt
      .map(({ layer, shaped }, idx) => {
        const col = idx % grid.cols;
        const row = Math.floor(idx / grid.cols);
        const itemsInRow =
          row === grid.rows - 1 ? activeLayers.length - row * grid.cols : grid.cols;
        const rowTotalW = itemsInRow * grid.cellW + (itemsInRow - 1) * grid.gapX;
        const rowStartX = cardX + (cardW - rowTotalW) / 2;

        const cellX = rowStartX + col * (grid.cellW + grid.gapX);
        const cellY = stageY + grid.padY + row * (grid.cellH + grid.gapY);
        const cellCx = cellX + grid.cellW / 2;
        const glyphZoneCy = cellY + (grid.cellH - labelBandH) / 2;

        const tx = cellCx - (shaped.advanceWidth * uniformScale) / 2;
        const baselineY = glyphZoneCy + (shaped.ascent - shaped.descent) * 0.45 * uniformScale;
        const fill = gridUnifiedInk ? unifiedFill : layer.color;
        const labelY = cellY + grid.cellH - Math.round(labelBandH * 0.28);

        return `
          <g>
            ${
              shaped.pathD
                ? `<path d="${shaped.pathD}" fill="${escapeXml(fill)}" transform="translate(${tx.toFixed(2)}, ${baselineY.toFixed(2)}) scale(${uniformScale.toFixed(4)})" />`
                : ''
            }
            <text x="${cellCx.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="middle" fill="${palette.inkMuted}" font-family="'JetBrains Mono', monospace" font-size="${labelFontSize}" font-weight="600" letter-spacing="1.6">${escapeXml(layer.label.toUpperCase())}</text>
          </g>
        `;
      })
      .join('\n');

    stageContentSvg = `${rowDividers.join('\n')}\n${cellsSvg}`;
  } else {
    const builtLayers = renderOrder.map((layer) => {
      const f = loadedFonts[layer.fontIndex]?.font;
      const shaped = f
        ? buildLayerPathAtOrigin(f, sampleText, scaledFontSize, scaledLetterSpacing, shaping)
        : { pathD: '', advanceWidth: 0, ascent: scaledFontSize * 0.75, descent: scaledFontSize * 0.2, slots: [] };
      return { layer, shaped };
    });

    const maxAdvance = Math.max(1, ...builtLayers.map((b) => b.shaped.advanceWidth));
    const maxAllowedW = cardW * 0.88;
    const fitFactor = maxAdvance > maxAllowedW ? maxAllowedW / maxAdvance : 1;

    stageContentSvg = builtLayers
      .map(({ layer, shaped }) => {
        if (!shaped.pathD) return '';
        const sx = fitFactor;
        const sy = fitFactor;
        const tx = stageCx - (shaped.advanceWidth * sx) / 2;
        const baselineOffset = (shaped.ascent - shaped.descent) * 0.45 * sy;
        const finalY = stageCy + baselineOffset;

        return `<path d="${shaped.pathD}" fill="${escapeXml(layer.color)}" transform="translate(${tx.toFixed(2)}, ${finalY.toFixed(2)}) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})" />`;
      })
      .join('\n');
  }

  // Bottom legend cards (#1..#N) — shown in Stacked mode
  const legendCount = Math.max(1, layers.length);
  const footerPadX = Math.round(cardW * 0.018);
  const footerPadY = Math.round(footerH * 0.16);
  const gap = Math.max(8, Math.round(cardW * 0.008));
  const cardItemW = (cardW - footerPadX * 2 - gap * (legendCount - 1)) / legendCount;
  const cardItemH = Math.max(0, footerH - footerPadY * 2);
  const footerY = cardY + headerH + stageH;

  const legendCardsSvg = isGridMode
    ? ''
    : layers
        .map((layer, idx) => {
          const x = cardX + footerPadX + idx * (cardItemW + gap);
          const y = footerY + footerPadY;
          const opacity = layer.visible ? 1 : 0.4;
          const maxChars = Math.max(10, Math.floor((cardItemW - 24) / 7.2));
          const cleanLabel =
            layer.label.length > maxChars ? `${layer.label.slice(0, maxChars - 1)}…` : layer.label;

          return `
        <g opacity="${opacity}">
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${cardItemW.toFixed(1)}" height="${cardItemH.toFixed(1)}" fill="${palette.pillBg}" stroke="${palette.rule}" stroke-width="1" />
          <rect x="${(x + 12).toFixed(1)}" y="${(y + 12).toFixed(1)}" width="10" height="10" fill="${escapeXml(layer.color)}" stroke="${palette.rule}" stroke-width="1" />
          <text x="${(x + 28).toFixed(1)}" y="${(y + 20.5).toFixed(1)}" fill="${palette.inkMuted}" font-family="'JetBrains Mono', monospace" font-size="10.5" font-weight="500">#${idx + 1}</text>
          <g transform="translate(${(x + cardItemW - 22).toFixed(1)}, ${(y + 11.5).toFixed(1)})" fill="none" stroke="${palette.eyeStroke}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">
            <path d="M1 5.5s2-3.5 5-3.5 5 3.5 5 3.5-2 3.5-5 3.5-5-3.5-5-3.5z" />
            <circle cx="6" cy="5.5" r="1.4" />
            ${layer.visible ? '' : '<line x1="1" y1="10" x2="11" y2="1" />'}
          </g>
          <text x="${(x + 12).toFixed(1)}" y="${(y + cardItemH - 24).toFixed(1)}" fill="${palette.ink}" font-family="'Inter', system-ui, sans-serif" font-size="12" font-weight="500">${escapeXml(cleanLabel)}</text>
          <text x="${(x + 12).toFixed(1)}" y="${(y + cardItemH - 10).toFixed(1)}" fill="${palette.inkMuted}" font-family="'JetBrains Mono', monospace" font-size="10" letter-spacing="0.04em">${escapeXml(layer.color.toUpperCase())}</text>
        </g>
      `;
        })
        .join('\n');

  // Top-right Swiss technical specimen pills (+ optional Update Badge)
  const displayTitle = title.trim() || 'Layered Typeface';
  const activeCount = layers.filter((l) => l.visible).length;
  const primaryMeta = loadedFonts[layers[0]?.fontIndex ?? 0]?.metadata;
  const formatBadge = primaryMeta?.format && primaryMeta.format !== 'UNKNOWN' ? primaryMeta.format : 'OTF';
  const pillH = Math.max(30, Math.round(headerH * 0.30));
  const pillY = cardY + Math.round((headerH - pillH) / 2);
  const pillFontSize = Math.max(10.5, Math.round(pillH * 0.35));
  const pillTextY = pillY + Math.round(pillH * 0.64);
  const pillGap = 8;

  const cleanUpdateText = (updateLabel || 'UPDATED').trim().toUpperCase();
  const modePillLabel = isGridMode ? 'STYLE GRID' : 'CHROMATIC';
  const p3W = Math.max(96, Math.round(modePillLabel.length * pillFontSize * 0.78 + 26));
  const p2Text = `${activeCount} ${isGridMode ? (activeCount === 1 ? 'STYLE' : 'STYLES') : (activeCount === 1 ? 'LAYER' : 'LAYERS')}`;
  const p2W = Math.max(108, Math.round(p2Text.length * pillFontSize * 0.76 + 26));
  const p1Text = `${formatBadge} · SPEC`;
  const p1W = Math.max(96, Math.round(p1Text.length * pillFontSize * 0.76 + 24));
  const pUpdW = showUpdateBadge && cleanUpdateText
    ? Math.max(96, Math.round(cleanUpdateText.length * pillFontSize * 0.78 + 34))
    : 0;

  const p3X = cardX + cardW - 26 - p3W;
  const p2X = p3X - pillGap - p2W;
  const p1X = p2X - pillGap - p1W;
  const pUpdX = p1X - pillGap - pUpdW;

  const updatePillSvg =
    showUpdateBadge && cleanUpdateText
      ? `
      <rect x="${pUpdX}" y="${pillY}" width="${pUpdW}" height="${pillH}" fill="#059669" stroke="#059669" stroke-width="1" />
      <circle cx="${pUpdX + 13}" cy="${pillY + pillH / 2}" r="3.2" fill="#A7F3D0" />
      <text x="${pUpdX + pUpdW / 2 + 5}" y="${pillTextY}" fill="#FFFFFF" font-weight="700">${escapeXml(cleanUpdateText)}</text>
    `
      : '';

  const headerPillsSvg = `
    <g font-family="'JetBrains Mono', monospace" font-size="${pillFontSize}" letter-spacing="1.2" text-anchor="middle">
      ${updatePillSvg}
      <rect x="${p1X}" y="${pillY}" width="${p1W}" height="${pillH}" fill="${palette.outerBg}" stroke="${palette.rule}" stroke-width="1" />
      <text x="${p1X + p1W / 2}" y="${pillTextY}" fill="${palette.inkMuted}" font-weight="500">${escapeXml(p1Text)}</text>

      <rect x="${p2X}" y="${pillY}" width="${p2W}" height="${pillH}" fill="${palette.pillBg}" stroke="${palette.rule}" stroke-width="1" />
      <text x="${p2X + p2W / 2}" y="${pillTextY}" fill="${palette.ink}" font-weight="500">${escapeXml(p2Text)}</text>

      <rect x="${p3X}" y="${pillY}" width="${p3W}" height="${pillH}" fill="${palette.accent}" stroke="${palette.accent}" stroke-width="1" />
      <text x="${p3X + p3W / 2}" y="${pillTextY}" fill="#FFFFFF" font-weight="600">${escapeXml(modePillLabel)}</text>
    </g>
  `;

  const eyebrowText = isGridMode
    ? `${activeCount} SEPARATED TYPEFACE STYLES`
    : `${activeCount} REGISTERED CHROMATIC CUTS ACTIVE`;
  const titleSuffix = isGridMode ? 'Styles' : 'Layered';
  const titleFontSize = Math.max(26, Math.round(headerH * 0.28));
  const eyebrowFontSize = Math.max(10.5, Math.round(headerH * 0.11));

  const footerBlockSvg = isGridMode
    ? ''
    : `
  <!-- Footer Layer Legend (Darker subtle contrast + crisp 1px top divider) -->
  <rect x="${cardX + 1}" y="${footerY + 1}" width="${cardW - 2}" height="${footerH - 2}" fill="${palette.footerBg}" />
  <line x1="${cardX}" y1="${footerY + 0.5}" x2="${cardX + cardW}" y2="${footerY + 0.5}" stroke="${palette.rule}" stroke-width="1" />
  ${legendCardsSvg}`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect x="0" y="0" width="${width}" height="${height}" fill="${palette.outerBg}" />

  <!-- Main Showcase Card with crisp 1px hairline border -->
  <rect x="${cardX + 0.5}" y="${cardY + 0.5}" width="${cardW - 1}" height="${cardH - 1}" fill="${palette.cardBg}" stroke="${palette.rule}" stroke-width="1" />

  <!-- Header Section -->
  <g transform="translate(${cardX + 26}, ${cardY + headerH / 2 - 12})" fill="none" stroke="${palette.accent}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
    <polygon points="9 2 17 6 9 10 1 6 9 2" />
    <polyline points="1 10 9 14 17 10" />
    <polyline points="1 14 9 18 17 14" />
  </g>
  <text x="${cardX + 54}" y="${cardY + headerH / 2 - Math.round(headerH * 0.08)}" fill="${palette.accent}" font-family="'JetBrains Mono', monospace" font-size="${eyebrowFontSize}" letter-spacing="2.2" font-weight="600">${escapeXml(eyebrowText)}</text>
  <text x="${cardX + 54}" y="${cardY + headerH / 2 + Math.round(headerH * 0.21)}" fill="${palette.ink}" font-family="'Inter', system-ui, sans-serif" font-size="${titleFontSize}" font-weight="600" letter-spacing="-0.6">${escapeXml(displayTitle)} <tspan fill="${palette.accent}" font-family="'Instrument Serif', Georgia, serif" font-style="italic" font-weight="400">${escapeXml(titleSuffix)}</tspan></text>
  ${headerPillsSvg}
  <line x1="${cardX}" y1="${stageY + 0.5}" x2="${cardX + cardW}" y2="${stageY + 0.5}" stroke="${palette.rule}" stroke-width="1" />

  <!-- Stage (Clipped) -->
  <defs>
    <pattern id="bt-dots" width="22" height="22" patternUnits="userSpaceOnUse">
      <circle cx="11" cy="11" r="1.25" fill="${palette.dotColor}" />
    </pattern>
    <clipPath id="stage-clip">
      <rect x="${cardX + 1}" y="${stageY + 1}" width="${cardW - 2}" height="${stageH - 2}" />
    </clipPath>
  </defs>
  <g clip-path="url(#stage-clip)">
    <rect x="${cardX}" y="${stageY}" width="${cardW}" height="${stageH}" fill="url(#bt-dots)" />
    ${stageContentSvg}
  </g>
  ${footerBlockSvg}
</svg>`;
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Export the Layered Showcase card as SVG, PNG, or WebP.
 */
export async function exportLayeredShowcase(
  format: 'svg' | 'png' | 'webp',
  params: ShowcaseExportParams
): Promise<void> {
  const safeBase =
    (params.title || 'layered-showcase')
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'layered-showcase';
  const modeSlug = params.displayMode === 'grid' ? 'StylesGrid' : 'Layered';
  const filename = `${safeBase}_${modeSlug}_${params.theme}_${params.width}x${params.height}.${format}`;

  const svgString = buildShowcaseSvgString(params);

  if (format === 'svg') {
    const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    triggerDownload(blob, filename);
    return;
  }

  const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  const svgUrl = URL.createObjectURL(svgBlob);

  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to rasterize showcase SVG'));
      img.src = svgUrl;
    });

    const scale = Math.max(1, Math.min(3, params.scale || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(params.width * scale);
    canvas.height = Math.round(params.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, params.width, params.height);

    const mime = format === 'webp' ? 'image/webp' : 'image/png';
    const quality = format === 'webp' ? 0.95 : undefined;

    const outBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error(`Failed to encode ${format.toUpperCase()}`))),
        mime,
        quality
      );
    });

    triggerDownload(outBlob, filename);
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}
