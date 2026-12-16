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
  viewMode: 'flat' | 'exploded';
  explodeAmount: number; // 0..1
  fontSize: number; // px in preview reference
  letterSpacing: number; // px
  width: number;
  height: number;
  scale: number; // 1 or 2
  shaping: ShowcaseShapingOptions;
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
  sequence: number[]; // glyph indices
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

  // Sort longest sequences first so e.g. 'ffi' matches before 'ff' or 'fi'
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

/**
 * Resolve the exact glyph sequence for a given layer font with liga/dlig + per-character overrides.
 * Matches manual alternates by glyphName first so chromatic layers stay 100% synchronized.
 */
export function resolveShapedGlyphs(
  font: opentype.Font,
  text: string,
  shaping: ShowcaseShapingOptions
): opentype.Glyph[] {
  const chars = Array.from(text || '');
  if (chars.length === 0) return [];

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

  const result: opentype.Glyph[] = [];
  let i = 0;

  while (i < chars.length) {
    const manual = shaping.charOverrides[i];
    if (manual) {
      const matched =
        findGlyphByName(font, manual.glyphName) ||
        (manual.glyphIndex < font.glyphs.length ? font.glyphs.get(manual.glyphIndex) : null);
      if (matched) {
        result.push(matched);
        i += 1;
        continue;
      }
    }

    // Try ligature match if none of the chars in the sequence have a manual override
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
      result.push(matchedLig);
      i += matchedLen;
    } else {
      const g = font.glyphs.get(baseGids[i]) || font.glyphs.get(0);
      if (g) result.push(g);
      i += 1;
    }
  }

  return result;
}

export interface ShapedLayerPath {
  pathD: string;
  advanceWidth: number;
  ascent: number;
  descent: number;
}

/**
 * Build a single SVG path string for a layer's shaped glyphs anchored at x=0, baseline y=0.
 */
export function buildLayerPathAtOrigin(
  font: opentype.Font,
  text: string,
  fontSize: number,
  letterSpacing: number,
  shaping: ShowcaseShapingOptions
): ShapedLayerPath {
  const glyphs = resolveShapedGlyphs(font, text, shaping);
  const upm = font.unitsPerEm || 1000;
  const scale = fontSize / upm;
  const ascent = (font.ascender || upm * 0.8) * scale;
  const descent = Math.abs(font.descender || upm * 0.2) * scale;

  let cursorX = 0;
  const parts: string[] = [];

  for (let i = 0; i < glyphs.length; i++) {
    const g = glyphs[i];
    if (i > 0) {
      const kern = font.getKerningValue(glyphs[i - 1], g) || 0;
      cursorX += kern * scale + letterSpacing;
    }
    try {
      const p = g.getPath(cursorX, 0, fontSize);
      const d = p.toPathData(2);
      if (d) parts.push(d);
    } catch {
      // Ignore empty glyph
    }
    cursorX += (g.advanceWidth || upm * 0.5) * scale;
  }

  return {
    pathD: parts.join(' '),
    advanceWidth: cursorX,
    ascent,
    descent,
  };
}

/**
 * Build a tightly-cropped SVG path + viewBox for a single glyph icon (used in Alternate & Glyph Pickers).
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

/**
 * Project a 3D point (x, y, z) rotated around X axis by rotateXDeg with perspective distance D.
 */
function project3D(x: number, y: number, z: number, rotateXDeg: number, perspective = 900) {
  const rad = (rotateXDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  // Rotate around X axis
  const y1 = y * cos - z * sin;
  const z1 = y * sin + z * cos;
  const factor = perspective / Math.max(180, perspective - z1);
  return {
    x: x * factor,
    y: y1 * factor,
    scale: factor,
  };
}

/**
 * Generate a 100% standalone, crisp SVG matching the exact Subqi Layered Showcase UI card
 * (Header bar, Dotted stage with optional 3D perspective, Stacked vector layers, Bottom #1..#N cards).
 */
export function buildShowcaseSvgString(params: ShowcaseExportParams): string {
  const {
    title,
    text,
    loadedFonts,
    layers,
    theme,
    viewMode,
    explodeAmount,
    fontSize,
    letterSpacing,
    width,
    height,
    shaping,
  } = params;

  const isDark = theme === 'dark';
  const palette = isDark
    ? {
        outerBg: '#0B0B0C',
        cardBg: '#141416',
        footerBg: '#111113',
        pillBg: '#19191C',
        rule: '#26262A',
        ink: '#F2F2F2',
        inkMuted: '#8B8B94',
        accent: '#3B6BFF',
        dotColor: 'rgba(255,255,255,0.16)',
        eyeStroke: '#8B8B94',
      }
    : {
        outerBg: '#F5F4F0',
        cardBg: '#FFFFFF',
        footerBg: '#F4F3EE',
        pillBg: '#FFFFFF',
        rule: '#E4E2DC',
        ink: '#0D0D0D',
        inkMuted: '#72716C',
        accent: '#2B5CFF',
        dotColor: 'rgba(17,17,16,0.16)',
        eyeStroke: '#72716C',
      };

  const pad = Math.round(Math.min(width, height) * 0.032);
  const cardX = pad;
  const cardY = pad;
  const cardW = width - pad * 2;
  const cardH = height - pad * 2;

  const headerH = Math.max(76, Math.round(cardH * 0.125));
  const footerH = Math.max(106, Math.round(cardH * 0.175));
  const stageY = cardY + headerH;
  const stageH = Math.max(160, cardH - headerH - footerH);
  const stageCx = cardX + cardW / 2;
  const stageCy = stageY + stageH / 2;

  const activeLayers = layers.filter((l) => l.visible && loadedFonts[l.fontIndex]);
  const renderOrder = [...activeLayers].reverse(); // back-to-front

  const rawExplode = viewMode === 'exploded' ? Math.max(0, Math.min(1, explodeAmount)) : 0;
  const eased = rawExplode * rawExplode * (3 - 2 * rawExplode);
  const rotateX = eased * 44;

  // Build vector paths for each visible layer
  const sampleText = text.trim() ? text : title || 'Layered';
  // Scale fontSize proportionally to stage width relative to 1360px reference
  const stageScale = Math.min(cardW / 1360, stageH / 480);
  const scaledFontSize = Math.max(24, fontSize * Math.max(0.55, stageScale));
  const scaledLetterSpacing = letterSpacing * Math.max(0.55, stageScale);

  const builtLayers = renderOrder.map((layer) => {
    const f = loadedFonts[layer.fontIndex]?.font;
    const shaped = f
      ? buildLayerPathAtOrigin(f, sampleText, scaledFontSize, scaledLetterSpacing, shaping)
      : { pathD: '', advanceWidth: 0, ascent: scaledFontSize * 0.75, descent: scaledFontSize * 0.2 };
    return { layer, shaped };
  });

  // Auto-fit if text overflows card width
  const maxAdvance = Math.max(1, ...builtLayers.map((b) => b.shaped.advanceWidth));
  const maxAllowedW = cardW * 0.86;
  const fitFactor = maxAdvance > maxAllowedW ? maxAllowedW / maxAdvance : 1;

  // Compute dot grid SVG elements (flat pattern or 3D perspective dots)
  let dotGridSvg = '';
  if (eased < 0.01) {
    dotGridSvg = `
      <defs>
        <pattern id="bt-dots" width="22" height="22" patternUnits="userSpaceOnUse">
          <circle cx="11" cy="11" r="1.25" fill="${palette.dotColor}" />
        </pattern>
      </defs>
      <rect x="${cardX}" y="${stageY}" width="${cardW}" height="${stageH}" fill="url(#bt-dots)" />
    `;
  } else {
    const dotStep = 26;
    const cols = Math.ceil((cardW * 1.4) / dotStep);
    const rows = Math.ceil((stageH * 1.7) / dotStep);
    const zFloor = -eased * 95;
    const dots: string[] = [];
    for (let r = -Math.floor(rows / 2); r <= Math.floor(rows / 2); r++) {
      for (let c = -Math.floor(cols / 2); c <= Math.floor(cols / 2); c++) {
        const pt = project3D(c * dotStep, r * dotStep, zFloor, rotateX, 900);
        const sx = stageCx + pt.x;
        const sy = stageCy + pt.y;
        if (sx >= cardX - 4 && sx <= cardX + cardW + 4 && sy >= stageY - 4 && sy <= stageY + stageH + 4) {
          dots.push(
            `<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="${(1.25 * pt.scale).toFixed(2)}" fill="${palette.dotColor}" />`
          );
        }
      }
    }
    dotGridSvg = `<g>${dots.join('')}</g>`;
  }

  // Build stacked layers SVG (with 3D explode vertical + depth scale projection)
  const layerCount = Math.max(1, builtLayers.length);
  const mid = (layerCount - 1) / 2;
  const verticalStep = eased * (layerCount >= 5 ? 26 : layerCount >= 3 ? 32 : 38) * Math.max(0.65, stageScale);
  const depthStep = eased * 28 * Math.max(0.65, stageScale);

  const layersSvg = builtLayers
    .map(({ layer, shaped }, rIdx) => {
      if (!shaped.pathD) return '';
      const depth = rIdx - mid;
      const ty = -depth * verticalStep;
      const tz = depth * depthStep;
      const proj = project3D(0, ty, tz, rotateX, 900);
      const sx = fitFactor * proj.scale;
      const sy = fitFactor * proj.scale * Math.cos((rotateX * Math.PI) / 180);
      const tx = stageCx - (shaped.advanceWidth * sx) / 2;
      const baselineOffset = (shaped.ascent - shaped.descent) * 0.45 * sy;
      const finalY = stageCy + proj.y + baselineOffset;

      return `<path d="${shaped.pathD}" fill="${escapeXml(layer.color)}" transform="translate(${tx.toFixed(2)}, ${finalY.toFixed(2)}) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})" />`;
    })
    .join('\n');

  // Build bottom legend cards (#1..#N)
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

  const displayTitle = title.trim() || 'Layered Typeface';
  const activeCount = layers.filter((l) => l.visible).length;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect x="0" y="0" width="${width}" height="${height}" fill="${palette.outerBg}" />

  <!-- Main Showcase Card -->
  <rect x="${cardX}" y="${cardY}" width="${cardW}" height="${cardH}" fill="${palette.cardBg}" stroke="${palette.rule}" stroke-width="1" />

  <!-- Header Section -->
  <line x1="${cardX}" y1="${stageY}" x2="${cardX + cardW}" y2="${stageY}" stroke="${palette.rule}" stroke-width="1" />
  <g transform="translate(${cardX + 26}, ${cardY + headerH / 2 - 12})" fill="none" stroke="${palette.accent}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
    <polygon points="9 2 17 6 9 10 1 6 9 2" />
    <polyline points="1 10 9 14 17 10" />
    <polyline points="1 14 9 18 17 14" />
  </g>
  <text x="${cardX + 54}" y="${cardY + headerH / 2 - 8}" fill="${palette.accent}" font-family="'JetBrains Mono', monospace" font-size="10.5" letter-spacing="2.2" font-weight="600">${activeCount} REGISTERED CHROMATIC CUTS ACTIVE</text>
  <text x="${cardX + 54}" y="${cardY + headerH / 2 + 20}" fill="${palette.ink}" font-family="'Inter', system-ui, sans-serif" font-size="28" font-weight="600" letter-spacing="-0.6">${escapeXml(displayTitle)} <tspan fill="${palette.accent}" font-family="'Instrument Serif', Georgia, serif" font-style="italic" font-weight="400">Layered</tspan></text>

  <!-- Stage (Clipped) -->
  <defs>
    <clipPath id="stage-clip">
      <rect x="${cardX + 1}" y="${stageY + 1}" width="${cardW - 2}" height="${stageH - 2}" />
    </clipPath>
  </defs>
  <g clip-path="url(#stage-clip)">
    ${dotGridSvg}
    ${layersSvg}
  </g>

  <!-- Footer Layer Legend -->
  <rect x="${cardX + 1}" y="${footerY}" width="${cardW - 2}" height="${footerH - 1}" fill="${palette.footerBg}" />
  <line x1="${cardX}" y1="${footerY}" x2="${cardX + cardW}" y2="${footerY}" stroke="${palette.rule}" stroke-width="1" />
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
  const safeBase = (params.title || 'layered-showcase')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'layered-showcase';
  const modeTag = params.viewMode === 'exploded' ? 'exploded' : 'flat';
  const filename = `${safeBase}_Layered_${modeTag}_${params.theme}_${params.width}x${params.height}.${format}`;

  const svgString = buildShowcaseSvgString(params);

  if (format === 'svg') {
    const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    triggerDownload(blob, filename);
    return;
  }

  // Rasterize SVG onto high-resolution offscreen canvas for crisp PNG / WebP export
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
