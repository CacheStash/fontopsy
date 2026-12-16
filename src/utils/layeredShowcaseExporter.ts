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
  } = params;

  const palette = getShowcasePalette(theme);

  const pad = Math.round(Math.min(width, height) * 0.032);
  const cardX = pad;
  const cardY = pad;
  const cardW = width - pad * 2;
  const cardH = height - pad * 2;

  const headerH = Math.max(82, Math.round(cardH * 0.125));
  const footerH = Math.max(112, Math.round(cardH * 0.175));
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

  const layersSvg = builtLayers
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

  // Bottom legend cards (#1..#N)
  const legendCount = Math.max(1, layers.length);
  const footerPadX = Math.round(cardW * 0.018);
  const footerPadY = Math.round(footerH * 0.16);
  const gap = Math.max(8, Math.round(cardW * 0.008));
  const cardItemW = (cardW - footerPadX * 2 - gap * (legendCount - 1)) / legendCount;
  const cardItemH = footerH - footerPadY * 2;
  const footerY = cardY + headerH + stageH;

  const legendCardsSvg = layers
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

  // Top-right Swiss technical specimen pills (matching the 3 badges in user's layout)
  const displayTitle = title.trim() || 'Layered Typeface';
  const activeCount = layers.filter((l) => l.visible).length;
  const primaryMeta = loadedFonts[layers[0]?.fontIndex ?? 0]?.metadata;
  const formatBadge = primaryMeta?.format && primaryMeta.format !== 'UNKNOWN' ? primaryMeta.format : 'OTF';
  const pillH = 30;
  const pillY = cardY + Math.round((headerH - pillH) / 2);
  const pillGap = 8;
  const p3W = 86;
  const p2W = 114;
  const p1W = 94;
  const p3X = cardX + cardW - 26 - p3W;
  const p2X = p3X - pillGap - p2W;
  const p1X = p2X - pillGap - p1W;

  const headerPillsSvg = `
    <g font-family="'JetBrains Mono', monospace" font-size="10.5" letter-spacing="1.2" text-anchor="middle">
      <rect x="${p1X}" y="${pillY}" width="${p1W}" height="${pillH}" fill="${palette.outerBg}" stroke="${palette.rule}" stroke-width="1" />
      <text x="${p1X + p1W / 2}" y="${pillY + 19}" fill="${palette.inkMuted}" font-weight="500">${escapeXml(formatBadge)} · SPEC</text>

      <rect x="${p2X}" y="${pillY}" width="${p2W}" height="${pillH}" fill="${palette.pillBg}" stroke="${palette.rule}" stroke-width="1" />
      <text x="${p2X + p2W / 2}" y="${pillY + 19}" fill="${palette.ink}" font-weight="500">${activeCount} ${activeCount === 1 ? 'LAYER' : 'LAYERS'}</text>

      <rect x="${p3X}" y="${pillY}" width="${p3W}" height="${pillH}" fill="${palette.accent}" stroke="${palette.accent}" stroke-width="1" />
      <text x="${p3X + p3W / 2}" y="${pillY + 19}" fill="#FFFFFF" font-weight="600">CHROMATIC</text>
    </g>
  `;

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
  <text x="${cardX + 54}" y="${cardY + headerH / 2 - 8}" fill="${palette.accent}" font-family="'JetBrains Mono', monospace" font-size="10.5" letter-spacing="2.2" font-weight="600">${activeCount} REGISTERED CHROMATIC CUTS ACTIVE</text>
  <text x="${cardX + 54}" y="${cardY + headerH / 2 + 20}" fill="${palette.ink}" font-family="'Inter', system-ui, sans-serif" font-size="28" font-weight="600" letter-spacing="-0.6">${escapeXml(displayTitle)} <tspan fill="${palette.accent}" font-family="'Instrument Serif', Georgia, serif" font-style="italic" font-weight="400">Layered</tspan></text>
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
    ${layersSvg}
  </g>

  <!-- Footer Layer Legend (Darker subtle contrast + crisp 1px top divider) -->
  <rect x="${cardX + 1}" y="${footerY + 1}" width="${cardW - 2}" height="${footerH - 2}" fill="${palette.footerBg}" />
  <line x1="${cardX}" y1="${footerY + 0.5}" x2="${cardX + cardW}" y2="${footerY + 0.5}" stroke="${palette.rule}" stroke-width="1" />
  ${legendCardsSvg}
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
  const filename = `${safeBase}_Layered_${params.theme}_${params.width}x${params.height}.${format}`;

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
