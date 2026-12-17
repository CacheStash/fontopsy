import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ParsedFontResult } from '../types/font';
import {
  buildLayerPathAtOrigin,
  computeAutoGridLayout,
  exportLayeredShowcase,
  extractAlternatesForChar,
  getCroppedGlyphIconData,
  getShowcasePalette,
  type CharAlternateOverride,
  type ShowcaseDisplayMode,
  type ShowcaseLayerConfig,
} from '../utils/layeredShowcaseExporter';
import {
  Download,
  Eye,
  EyeOff,
  Grid2x2,
  GripVertical,
  Image as ImageIcon,
  Layers,
  Moon,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Sun,
  Tag,
  Trash2,
  X,
} from 'lucide-react';

interface LayeredShowcaseExporterProps {
  loadedFonts: ParsedFontResult[];
  activeFontIndex: number;
}

const LIGHT_DEFAULT_COLORS = [
  '#253B93',
  '#5B83EC',
  '#0B5FDD',
  '#2D58A0',
  '#FFFFFF',
  '#10095C',
  '#8B9AC5',
  '#1E293B',
];

const DARK_DEFAULT_COLORS = [
  '#E0ECFF',
  '#7BA3FF',
  '#3B6BFF',
  '#1E3A8A',
  '#0B0B0C',
  '#60A5FA',
  '#93C5FD',
  '#CBD5E1',
];

const SIZE_PRESETS = [
  { label: '2:1 Wide', w: 2400, h: 1200 },
  { label: '3:2 Standard', w: 2400, h: 1600 },
  { label: '16:9 HD', w: 1920, h: 1080 },
  { label: '1:1 Square', w: 1600, h: 1600 },
];

const CroppedGlyphIcon: React.FC<{
  font: ParsedFontResult['font'] | null;
  glyphIndex: number;
  className?: string;
}> = React.memo(({ font, glyphIndex, className = 'w-7 h-7' }) => {
  const iconData = useMemo(
    () => getCroppedGlyphIconData(font, glyphIndex),
    [font, glyphIndex]
  );

  if (!iconData) {
    return <span className="text-[10px] font-mono opacity-40">#{glyphIndex}</span>;
  }

  return (
    <svg
      viewBox={iconData.viewBox}
      className={className}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      <path d={iconData.pathD} fill="currentColor" />
    </svg>
  );
});

function deriveBaseTitle(loadedFonts: ParsedFontResult[]): string {
  const first = loadedFonts[0];
  if (!first) return 'Layered Typeface';
  const fam = (first.metadata.familyName || first.metadata.fullName || 'Layered Typeface')
    .replace(
      /\b(regular|bold|italic|outline|extrude|shadow|inner|highlight|contour|gradient|engraved|layer|base|solid|inline|bevel|fill|shade|drop|3d)\b/gi,
      ''
    )
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return fam || first.metadata.familyName || 'Layered Typeface';
}

/**
 * Extract ONLY the style name (without repeating the base font family name)
 * so bottom legend cards stay crisp and never truncate into "Rotten Banquet...".
 */
function cleanStyleOnlyLabel(fontRes: ParsedFontResult, baseTitle: string): string {
  const rawFull = (
    fontRes.metadata.fullName ||
    `${fontRes.metadata.familyName || ''} ${fontRes.metadata.styleName || ''}` ||
    fontRes.metadata.fileName.replace(/\.[^/.]+$/, '')
  )
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const escapedBase = baseTitle
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\s+/g, '[\\s_-]+');

  let stripped = rawFull;
  if (escapedBase) {
    stripped = rawFull.replace(new RegExp(`^${escapedBase}[\\s_-]*`, 'i'), '').trim();
  }

  if (!stripped) {
    const sub = (fontRes.metadata.styleName || '').trim();
    return sub || 'Regular';
  }
  return stripped;
}

export const LayeredShowcaseExporter: React.FC<LayeredShowcaseExporterProps> = ({
  loadedFonts,
  activeFontIndex,
}) => {
  const primaryFont = loadedFonts[activeFontIndex] || loadedFonts[0] || null;

  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [title, setTitle] = useState<string>(() => deriveBaseTitle(loadedFonts));
  const [text, setText] = useState<string>(() => deriveBaseTitle(loadedFonts));
  const [fontSize, setFontSize] = useState<number>(156);
  const [letterSpacing, setLetterSpacing] = useState<number>(0);

  // OpenType Toggles (only liga & dlig; alternates are selected manually per glyph)
  const [enableLiga, setEnableLiga] = useState<boolean>(true);
  const [enableDlig, setEnableDlig] = useState<boolean>(false);

  // Per-glyph singular alternate overrides & floating popout state
  const [charOverrides, setCharOverrides] = useState<Record<number, CharAlternateOverride>>({});
  const [selectedCharIdx, setSelectedCharIdx] = useState<number | null>(null);
  const [hoveredCharIdx, setHoveredCharIdx] = useState<number | null>(null);
  const [popoutAnchor, setPopoutAnchor] = useState<{ xPct: number; yPx: number } | null>(null);
  const [showAllGlyphsInPicker, setShowAllGlyphsInPicker] = useState<boolean>(false);
  const [glyphSearch, setGlyphSearch] = useState<string>('');
  const stageRef = useRef<HTMLDivElement | null>(null);

  // Export dimensions (high-res default 3:2 Standard)
  const [exportWidth, setExportWidth] = useState<number>(2400);
  const [exportHeight, setExportHeight] = useState<number>(1600);
  const [exportScale, setExportScale] = useState<number>(2);
  const [exportingFormat, setExportingFormat] = useState<'svg' | 'png' | 'webp' | null>(null);

  // Display mode (Stacked Chromatic vs Separated Styles Grid) + Update Badge
  const [displayMode, setDisplayMode] = useState<ShowcaseDisplayMode>('stacked');
  const [gridSampleText, setGridSampleText] = useState<string>('B');
  const [gridUnifiedInk, setGridUnifiedInk] = useState<boolean>(true);
  const [showUpdateBadge, setShowUpdateBadge] = useState<boolean>(false);
  const [updateLabel, setUpdateLabel] = useState<string>('UPDATED');

  // Layer stack (top-to-bottom: #1 = frontmost, #N = backmost)
  const [layers, setLayers] = useState<ShowcaseLayerConfig[]>([]);
  const [soloLayerId, setSoloLayerId] = useState<string | null>(null);
  const [hoverSoloEnabled, setHoverSoloEnabled] = useState<boolean>(true);
  const [showAltGuides, setShowAltGuides] = useState<boolean>(false);
  const [draggedIdx, setDraggedIdx] = useState<number | null>(null);
  const [dropTargetIdx, setDropTargetIdx] = useState<number | null>(null);
  const [addLayerOpen, setAddLayerOpen] = useState<boolean>(false);

  const fontSignature = useMemo(
    () => loadedFonts.map((f) => `${f.metadata.fileName}:${f.metadata.numGlyphs}`).join('|'),
    [loadedFonts]
  );

  useEffect(() => {
    const baseTitle = deriveBaseTitle(loadedFonts);
    setTitle(baseTitle);
    setText(baseTitle);
    setCharOverrides({});
    setSelectedCharIdx(null);
    setPopoutAnchor(null);

    const palette = theme === 'dark' ? DARK_DEFAULT_COLORS : LIGHT_DEFAULT_COLORS;
    const initialLayers: ShowcaseLayerConfig[] = loadedFonts.map((f, idx) => ({
      id: `showcase-layer-${idx}-${f.metadata.fileName}`,
      fontIndex: idx,
      label: cleanStyleOnlyLabel(f, baseTitle),
      color: palette[idx % palette.length],
      visible: true,
    }));
    setLayers(initialLayers);
  }, [fontSignature]);

  useEffect(() => {
    const len = Array.from(text).length;
    setCharOverrides((prev) => {
      const next: Record<number, CharAlternateOverride> = {};
      let changed = false;
      Object.entries(prev).forEach(([k, v]) => {
        const idx = Number(k);
        if (idx < len) next[idx] = v;
        else changed = true;
      });
      return changed ? next : prev;
    });
    if (selectedCharIdx !== null && selectedCharIdx >= len) {
      setSelectedCharIdx(null);
      setPopoutAnchor(null);
    }
  }, [text]);

  // Close popout on Escape key
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedCharIdx(null);
        setPopoutAnchor(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Prioritize Regular / Base / Solid style as reference font for crisp Alternate Popout thumbnails
  const referenceFont = useMemo(() => {
    const EFFECT_RE = /(engraved|highlight|contour|outline|extrude|shadow|inline|bevel|shade|gradient|accent|3d|drop)/i;
    const REGULAR_RE = /\b(regular|base|solid|roman|normal|book)\b/i;

    const regularMatch = loadedFonts.find((f) => {
      const name = `${f.metadata.fullName || ''} ${f.metadata.styleName || ''} ${f.metadata.fileName || ''}`;
      return REGULAR_RE.test(name) && !EFFECT_RE.test(name);
    });
    if (regularMatch) return regularMatch;

    const nonEffectMatch = loadedFonts.find((f) => {
      const name = `${f.metadata.fullName || ''} ${f.metadata.styleName || ''} ${f.metadata.fileName || ''}`;
      return !EFFECT_RE.test(name);
    });
    if (nonEffectMatch) return nonEffectMatch;

    const firstVisible = layers.find((l) => l.visible && loadedFonts[l.fontIndex]);
    return (firstVisible ? loadedFonts[firstVisible.fontIndex] : primaryFont) || null;
  }, [layers, loadedFonts, primaryFont]);

  const chars = useMemo(() => Array.from(text), [text]);

  const charAlternatesMap = useMemo(() => {
    const map: Record<number, ReturnType<typeof extractAlternatesForChar>> = {};
    if (!referenceFont?.font) return map;
    chars.forEach((ch, idx) => {
      map[idx] = extractAlternatesForChar(referenceFont.font, ch);
    });
    return map;
  }, [chars, referenceFont]);

  const selectedAlternates = useMemo(() => {
    if (selectedCharIdx === null) return [];
    return charAlternatesMap[selectedCharIdx] || [];
  }, [selectedCharIdx, charAlternatesMap]);

  const filteredAllGlyphs = useMemo(() => {
    if (!showAllGlyphsInPicker || !referenceFont) return [];
    const q = glyphSearch.trim().toLowerCase();
    return referenceFont.glyphs
      .filter((g) => g.index > 0 && g.hasContours)
      .filter((g) => {
        if (!q) return true;
        return (
          (g.name && g.name.toLowerCase().includes(q)) ||
          (g.char && g.char.toLowerCase().includes(q)) ||
          (g.unicodeHex && g.unicodeHex.toLowerCase().includes(q)) ||
          String(g.index) === q
        );
      })
      .slice(0, 140);
  }, [showAllGlyphsInPicker, referenceFont, glyphSearch]);

  const shapingOptions = useMemo(
    () => ({ enableLiga, enableDlig, charOverrides }),
    [enableLiga, enableDlig, charOverrides]
  );

  // Build vector paths for live preview (back-to-front)
  const renderLayers = useMemo(() => [...layers].reverse(), [layers]);
  const sampleText = text.trim() ? text : title || 'Layered';

  const liveBuiltLayers = useMemo(() => {
    return renderLayers.map((layer) => {
      const f = loadedFonts[layer.fontIndex]?.font;
      const shaped = f
        ? buildLayerPathAtOrigin(f, sampleText, fontSize, letterSpacing, shapingOptions)
        : {
            pathD: '',
            advanceWidth: 0,
            ascent: fontSize * 0.75,
            descent: fontSize * 0.2,
            slots: [],
          };
      return { layer, shaped };
    });
  }, [renderLayers, loadedFonts, sampleText, fontSize, letterSpacing, shapingOptions]);

  // Pick the frontmost visible layer's slots for clickable glyph hit-zones
  const interactiveSlotsLayer = useMemo(() => {
    for (let i = liveBuiltLayers.length - 1; i >= 0; i--) {
      if (liveBuiltLayers[i].layer.visible && liveBuiltLayers[i].shaped.slots.length > 0) {
        return liveBuiltLayers[i];
      }
    }
    return liveBuiltLayers[liveBuiltLayers.length - 1] || null;
  }, [liveBuiltLayers]);

  const sharedMetrics = useMemo(() => {
    const maxWidth = Math.max(80, ...liveBuiltLayers.map((b) => b.shaped.advanceWidth));
    const maxAscent = Math.max(fontSize * 0.75, ...liveBuiltLayers.map((b) => b.shaped.ascent));
    const maxDescent = Math.max(fontSize * 0.22, ...liveBuiltLayers.map((b) => b.shaped.descent));
    return {
      width: maxWidth,
      ascent: maxAscent,
      descent: maxDescent,
      height: maxAscent + maxDescent,
    };
  }, [liveBuiltLayers, fontSize]);

  const isDark = theme === 'dark';
  const showcasePalette = useMemo(() => getShowcasePalette(theme), [theme]);

  const applyThemePalette = (targetTheme: 'light' | 'dark') => {
    setTheme(targetTheme);
    const pal = targetTheme === 'dark' ? DARK_DEFAULT_COLORS : LIGHT_DEFAULT_COLORS;
    setLayers((prev) =>
      prev.map((l, idx) => ({
        ...l,
        color: pal[idx % pal.length],
      }))
    );
  };

  const handleReorderLayer = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx) return;
    setLayers((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, moved);
      return copy;
    });
  };

  const handleAddLayer = (fontIdx: number) => {
    const f = loadedFonts[fontIdx];
    if (!f) return;
    const pal = isDark ? DARK_DEFAULT_COLORS : LIGHT_DEFAULT_COLORS;
    setLayers((prev) => [
      {
        id: `showcase-layer-${Date.now()}-${fontIdx}`,
        fontIndex: fontIdx,
        label: cleanStyleOnlyLabel(f, title || deriveBaseTitle(loadedFonts)),
        color: pal[prev.length % pal.length],
        visible: true,
      },
      ...prev,
    ]);
    setAddLayerOpen(false);
  };

  const handleExport = async (format: 'svg' | 'png' | 'webp') => {
    if (exportingFormat) return;
    setExportingFormat(format);
    try {
      await exportLayeredShowcase(format, {
        title,
        text: sampleText,
        loadedFonts,
        layers,
        theme,
        fontSize,
        letterSpacing,
        width: Math.max(400, Math.min(4800, exportWidth || 2400)),
        height: Math.max(300, Math.min(4800, exportHeight || 1600)),
        scale: exportScale,
        shaping: shapingOptions,
        displayMode,
        gridSampleText,
        gridUnifiedInk,
        showUpdateBadge,
        updateLabel,
      });
    } catch (err) {
      console.error('Layered Showcase export failed:', err);
      alert(`Export ${format.toUpperCase()} failed. Please try again.`);
    } finally {
      setExportingFormat(null);
    }
  };

  const handleGlyphHitClick = (
    e: React.MouseEvent<SVGRectElement>,
    charIndex: number
  ) => {
    e.stopPropagation();
    if (selectedCharIdx === charIndex) {
      setSelectedCharIdx(null);
      setPopoutAnchor(null);
      return;
    }
    setSelectedCharIdx(charIndex);
    setShowAllGlyphsInPicker(false);
    setGlyphSearch('');

    if (stageRef.current) {
      const stageRect = stageRef.current.getBoundingClientRect();
      const targetRect = e.currentTarget.getBoundingClientRect();
      const centerX = targetRect.left + targetRect.width / 2 - stageRect.left;
      const xPct = Math.max(12, Math.min(88, (centerX / Math.max(1, stageRect.width)) * 100));
      const yPx = Math.max(16, targetRect.bottom - stageRect.top + 10);
      setPopoutAnchor({ xPct, yPx });
    } else {
      setPopoutAnchor({ xPct: 50, yPx: 260 });
    }
  };

  const activeCutsCount = layers.filter((l) => l.visible).length;
  const primaryMeta = loadedFonts[layers[0]?.fontIndex ?? 0]?.metadata;
  const formatBadge =
    primaryMeta?.format && primaryMeta.format !== 'UNKNOWN' ? primaryMeta.format : 'OTF';

  // Dynamic SVG stage coordinate system synchronized with chosen canvas aspect ratio
  const STAGE_VB_W = 1360;
  const STAGE_VB_H = useMemo(() => {
    const w = Math.max(400, exportWidth || 2400);
    const h = Math.max(300, exportHeight || 1600);
    const ratio = w / h;
    // Account for header (+ footer in stacked mode) so stage matches exported proportions 1:1
    const stageFrac = displayMode === 'grid' ? 0.875 : 0.70;
    const rawH = Math.round((STAGE_VB_W / ratio) * stageFrac);
    return Math.max(340, Math.min(1100, rawH));
  }, [exportWidth, exportHeight, displayMode]);

  const liveFitFactor = useMemo(() => {
    const maxW = STAGE_VB_W * 0.88;
    const maxH = STAGE_VB_H * 0.82;
    const wf = sharedMetrics.width > maxW ? maxW / sharedMetrics.width : 1;
    const hf = sharedMetrics.height > maxH ? maxH / sharedMetrics.height : 1;
    return Math.min(1, wf, hf);
  }, [sharedMetrics.width, sharedMetrics.height, STAGE_VB_H]);

  const liveGridData = useMemo(() => {
    if (displayMode !== 'grid') return null;
    const visible = layers.filter((l) => l.visible && loadedFonts[l.fontIndex]);
    const gridText = (gridSampleText || 'B').trim() || 'B';
    const gridCharLen = Array.from(gridText).length;
    const grid = computeAutoGridLayout(visible.length, STAGE_VB_W, STAGE_VB_H, gridCharLen);
    const refSize = 180;
    const built = visible.map((layer) => {
      const f = loadedFonts[layer.fontIndex]?.font;
      const shaped = f
        ? buildLayerPathAtOrigin(
            f,
            gridText,
            refSize,
            gridCharLen > 1 ? letterSpacing * (refSize / Math.max(48, fontSize)) : 0,
            shapingOptions
          )
        : { pathD: '', advanceWidth: 0, ascent: refSize * 0.75, descent: refSize * 0.2, slots: [] };
      return { layer, shaped };
    });
    const maxAdv = Math.max(1, ...built.map((b) => b.shaped.advanceWidth));
    const maxGlyphH = Math.max(
      refSize * 0.82,
      ...built.map((b) => b.shaped.ascent + b.shaped.descent)
    );
    const labelBandH = Math.max(26, Math.min(42, Math.round(grid.cellH * 0.2)));
    const availW = grid.cellW * 0.86;
    const availH = Math.max(36, (grid.cellH - labelBandH) * 0.82);
    const uniformScale = Math.min(availW / maxAdv, availH / maxGlyphH);
    const labelFontSize = Math.max(11, Math.min(16, Math.round(grid.cellH * 0.072)));
    return { grid, built, labelBandH, uniformScale, labelFontSize };
  }, [displayMode, layers, loadedFonts, STAGE_VB_W, STAGE_VB_H, gridSampleText, letterSpacing, fontSize, shapingOptions]);

  return (
    <div className="space-y-5">
      {/* Studio Control Bar */}
      <div className="lab-card rounded-2xl p-4 sm:p-5 space-y-4">
        {/* Row 1: Studio Header, Theme, OpenType (liga/dlig), Export Buttons */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-2 pr-2 border-r border-zinc-800">
              <Layers size={16} className="text-cyan-400" />
              <span className="text-xs font-mono font-bold uppercase tracking-wider text-zinc-200">
                Layered Showcase Studio
              </span>
            </div>

            {/* Display Mode Toggle: Stacked Chromatic vs Separated Styles Grid */}
            <div className="inline-flex rounded-lg border border-zinc-800 overflow-hidden bg-zinc-900">
              <button
                type="button"
                onClick={() => setDisplayMode('stacked')}
                className={`px-2.5 py-1.5 text-[11px] font-mono flex items-center gap-1.5 transition-colors cursor-pointer ${
                  displayMode === 'stacked'
                    ? 'bg-cyan-500 text-zinc-950 font-bold'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
                title="Stack all visible layers on top of each other"
              >
                <Layers size={12} /> Stacked
              </button>
              <button
                type="button"
                onClick={() => setDisplayMode('grid')}
                className={`px-2.5 py-1.5 text-[11px] font-mono flex items-center gap-1.5 transition-colors cursor-pointer ${
                  displayMode === 'grid'
                    ? 'bg-cyan-500 text-zinc-950 font-bold'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
                title="Display each style separately in an auto-fit grid (non-stacking)"
              >
                <Grid2x2 size={12} /> Style Grid
              </button>
            </div>

            {displayMode === 'grid' && (
              <>
                <div className="inline-flex items-center gap-1.5">
                  <span className="text-[10px] font-mono uppercase text-zinc-400">Glyph:</span>
                  <input
                    type="text"
                    value={gridSampleText}
                    onChange={(e) => setGridSampleText(e.target.value)}
                    maxLength={12}
                    placeholder="B"
                    title="Single capital letter (e.g. B, R, A) or short word for Separated Styles Grid"
                    className="h-[30px] w-14 px-2 text-center rounded-lg bg-zinc-900 border border-zinc-700 focus:border-cyan-500 text-xs font-mono font-bold text-zinc-100 outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setGridUnifiedInk((v) => !v)}
                  className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-mono transition-colors cursor-pointer ${
                    gridUnifiedInk
                      ? 'bg-cyan-950 text-cyan-300 border-cyan-600/80 font-bold'
                      : 'bg-zinc-900 text-zinc-300 border-zinc-800 hover:text-zinc-100'
                  }`}
                  title="Toggle between clean single ink color or per-layer chromatic colors"
                >
                  {gridUnifiedInk ? 'Unified Ink' : 'Layer Colors'}
                </button>
              </>
            )}

            {/* Update Label Badge Toggle + Editable Text */}
            <div className="inline-flex items-center gap-1.5 pl-2 border-l border-zinc-800">
              <button
                type="button"
                onClick={() => setShowUpdateBadge((v) => !v)}
                className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-mono flex items-center gap-1.5 transition-colors cursor-pointer ${
                  showUpdateBadge
                    ? 'bg-emerald-950 text-emerald-300 border-emerald-600/80 font-bold'
                    : 'bg-zinc-900 text-zinc-400 border-zinc-800 hover:text-zinc-200'
                }`}
                title="Show an editorial Update badge on the showcase header"
              >
                <Tag size={11} /> Update Label {showUpdateBadge ? 'ON' : 'OFF'}
              </button>
              {showUpdateBadge && (
                <input
                  type="text"
                  value={updateLabel}
                  onChange={(e) => setUpdateLabel(e.target.value)}
                  maxLength={24}
                  placeholder="UPDATED"
                  className="h-[30px] w-28 px-2 rounded-lg bg-zinc-900 border border-emerald-700/70 focus:border-emerald-400 text-[11px] font-mono uppercase text-emerald-200 outline-none"
                />
              )}
            </div>

            {/* Theme Toggle (Exact Subqi Light / Dark) */}
            <div className="inline-flex rounded-lg border border-zinc-800 overflow-hidden bg-zinc-900">
              <button
                type="button"
                onClick={() => setTheme('light')}
                className={`px-2.5 py-1.5 text-[11px] font-mono flex items-center gap-1.5 transition-colors cursor-pointer ${
                  theme === 'light'
                    ? 'bg-cyan-500 text-zinc-950 font-bold'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Sun size={12} /> Light
              </button>
              <button
                type="button"
                onClick={() => setTheme('dark')}
                className={`px-2.5 py-1.5 text-[11px] font-mono flex items-center gap-1.5 transition-colors cursor-pointer ${
                  theme === 'dark'
                    ? 'bg-cyan-500 text-zinc-950 font-bold'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Moon size={12} /> Dark
              </button>
            </div>

            <button
              type="button"
              onClick={() => applyThemePalette(theme)}
              className="px-2.5 py-1.5 rounded-lg border border-zinc-800 bg-zinc-900 hover:border-cyan-500/60 text-[11px] font-mono text-zinc-300 hover:text-cyan-300 transition-colors cursor-pointer"
              title="Apply balanced chromatic colors for current Light/Dark mode"
            >
              Auto Palette
            </button>

            {/* OpenType Ligature Toggles: liga & dlig only */}
            <div className="flex items-center gap-1.5 pl-2 border-l border-zinc-800">
              <button
                type="button"
                onClick={() => setEnableLiga((v) => !v)}
                className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-mono uppercase transition-colors cursor-pointer ${
                  enableLiga
                    ? 'bg-cyan-950 text-cyan-300 border-cyan-600/80 font-bold'
                    : 'bg-zinc-900 text-zinc-500 border-zinc-800 hover:text-zinc-300'
                }`}
                title="Standard Ligatures (liga)"
              >
                liga {enableLiga ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                onClick={() => setEnableDlig((v) => !v)}
                className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-mono uppercase transition-colors cursor-pointer ${
                  enableDlig
                    ? 'bg-cyan-950 text-cyan-300 border-cyan-600/80 font-bold'
                    : 'bg-zinc-900 text-zinc-500 border-zinc-800 hover:text-zinc-300'
                }`}
                title="Discretionary Ligatures (dlig)"
              >
                dlig {enableDlig ? 'ON' : 'OFF'}
              </button>
            </div>
          </div>

          {/* Export Action Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            {(['png', 'webp', 'svg'] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                disabled={Boolean(exportingFormat) || layers.length === 0}
                onClick={() => handleExport(fmt)}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 ${
                  fmt === 'png'
                    ? 'bg-cyan-500 text-zinc-950 hover:bg-cyan-400'
                    : 'bg-zinc-900 text-zinc-100 border border-zinc-700 hover:border-cyan-500 hover:text-cyan-300'
                }`}
              >
                {fmt === 'svg' ? <Download size={13} /> : <ImageIcon size={13} />}
                <span>
                  {exportingFormat === fmt ? `Exporting ${fmt}...` : `Export ${fmt.toUpperCase()}`}
                </span>
              </button>
            ))}
          </div>
        </div>

        {/* Row 2: Specimen Text, Header Title, Font Size, Tracking, Export Dimensions */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-3 border-t border-zinc-800/80 items-end">
          <div className="md:col-span-3 space-y-1">
            <label className="text-[10px] font-mono uppercase tracking-wider text-zinc-400">
              Specimen Text
            </label>
            <input
              type="text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Type specimen..."
              className="w-full h-9 px-3 rounded-lg bg-zinc-900 border border-zinc-800 focus:border-cyan-500 text-xs font-mono text-zinc-100 outline-none"
            />
          </div>

          <div className="md:col-span-2 space-y-1">
            <label className="text-[10px] font-mono uppercase tracking-wider text-zinc-400">
              Header Font Title
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Font Name..."
              className="w-full h-9 px-3 rounded-lg bg-zinc-900 border border-zinc-800 focus:border-cyan-500 text-xs font-mono text-zinc-100 outline-none"
            />
          </div>

          <div className="md:col-span-2 space-y-1">
            <div className="flex justify-between text-[10px] font-mono text-zinc-400">
              <span>FONT SIZE</span>
              <span className="text-cyan-400">{fontSize}px</span>
            </div>
            <input
              type="range"
              min={48}
              max={280}
              value={fontSize}
              onChange={(e) => setFontSize(Number(e.target.value))}
              className="w-full accent-cyan-400 cursor-pointer"
            />
          </div>

          <div className="md:col-span-1 space-y-1">
            <div className="flex justify-between text-[10px] font-mono text-zinc-400">
              <span>TRACK</span>
              <span className="text-cyan-400">{letterSpacing}</span>
            </div>
            <input
              type="range"
              min={-20}
              max={40}
              value={letterSpacing}
              onChange={(e) => setLetterSpacing(Number(e.target.value))}
              className="w-full accent-cyan-400 cursor-pointer"
            />
          </div>

          <div className="md:col-span-4 space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-mono text-zinc-400">
              <span>EXPORT SIZE</span>
              <div className="flex flex-wrap items-center gap-1">
                {SIZE_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      setExportWidth(p.w);
                      setExportHeight(p.h);
                    }}
                    className={`px-1.5 py-0.5 rounded border text-[9px] cursor-pointer transition-colors ${
                      exportWidth === p.w && exportHeight === p.h
                        ? 'border-cyan-500 text-cyan-300 bg-cyan-950/60'
                        : 'border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                min={400}
                max={4096}
                value={exportWidth}
                onChange={(e) => setExportWidth(Number(e.target.value))}
                className="w-20 h-9 px-2 rounded-lg bg-zinc-900 border border-zinc-800 focus:border-cyan-500 text-xs font-mono text-zinc-100 outline-none"
                aria-label="Export width"
              />
              <span className="text-xs font-mono text-zinc-500">×</span>
              <input
                type="number"
                min={300}
                max={4096}
                value={exportHeight}
                onChange={(e) => setExportHeight(Number(e.target.value))}
                className="w-20 h-9 px-2 rounded-lg bg-zinc-900 border border-zinc-800 focus:border-cyan-500 text-xs font-mono text-zinc-100 outline-none"
                aria-label="Export height"
              />
              <select
                value={exportScale}
                onChange={(e) => setExportScale(Number(e.target.value))}
                className="h-9 px-2 rounded-lg bg-zinc-900 border border-zinc-800 text-xs font-mono text-zinc-200 outline-none cursor-pointer"
                title="Raster Export Resolution Scale"
              >
                <option value={1}>1x</option>
                <option value={2}>2x HiDPI</option>
              </select>
            </div>
          </div>
        </div>

        {/* Helper Hint + Reset Alternates */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800/60 text-[11px] font-mono text-zinc-400">
          <div className="flex items-center gap-2">
            <Sparkles size={13} className="text-cyan-400 shrink-0" />
            <span>
              Click any letter <strong className="text-zinc-200">directly on the preview canvas</strong> to open the Alternate &amp; Cropped Glyph popout (just like TypeTester).
            </span>
          </div>
          {Object.keys(charOverrides).length > 0 && (
            <button
              type="button"
              onClick={() => {
                setCharOverrides({});
                setSelectedCharIdx(null);
                setPopoutAnchor(null);
              }}
              className="inline-flex items-center gap-1 text-[11px] font-mono text-amber-400 hover:text-amber-300 cursor-pointer"
            >
              <RotateCcw size={11} /> Reset Alternates ({Object.keys(charOverrides).length})
            </button>
          )}
        </div>
      </div>

      {/* EXACT SUBQI LAYERED SHOWCASE UI PREVIEW (1:1 Match with Export!) */}
      <div
        className="p-4 sm:p-6 rounded-2xl transition-colors"
        style={{ backgroundColor: showcasePalette.outerBg }}
      >
        <div
          className="transition-colors relative"
          style={{
            backgroundColor: showcasePalette.cardBg,
            border: `1px solid ${showcasePalette.rule}`,
            color: showcasePalette.ink,
          }}
        >
          {/* Header Row (Exact Match to Export: Left Title + Right Swiss Metadata Pills) */}
          <div
            className="flex flex-wrap items-center justify-between gap-4 px-6 sm:px-8 py-5"
            style={{ borderBottom: `1px solid ${showcasePalette.rule}` }}
          >
            <div className="flex items-center gap-3">
              <Layers size={16} style={{ color: showcasePalette.accent }} />
              <div>
                <span
                  className="font-mono text-[10px] uppercase tracking-[0.22em] block font-semibold"
                  style={{ color: showcasePalette.accent }}
                >
                  {displayMode === 'grid'
                    ? `${activeCutsCount} Separated Typeface Styles`
                    : `${activeCutsCount} Registered Chromatic Cuts Active`}
                </span>
                <h2
                  className="text-2xl sm:text-3xl font-medium tracking-[-0.03em] leading-tight"
                  style={{ color: showcasePalette.ink }}
                >
                  {title || 'Layered Typeface'}{' '}
                  <span
                    className="italic font-normal"
                    style={{
                      fontFamily: "'Instrument Serif', Georgia, serif",
                      color: showcasePalette.accent,
                    }}
                  >
                    {displayMode === 'grid' ? 'Styles' : 'Layered'}
                  </span>
                </h2>
              </div>
            </div>

            {/* Top-Right Swiss Technical Pills (Matches Export 1:1) */}
            <div className="flex flex-wrap items-center gap-2 font-mono text-[10.5px] tracking-[0.12em] uppercase select-none">
              {showUpdateBadge && updateLabel.trim() && (
                <span
                  className="h-[30px] px-3 inline-flex items-center justify-center gap-1.5 font-bold"
                  style={{
                    backgroundColor: '#059669',
                    border: '1px solid #059669',
                    color: '#FFFFFF',
                  }}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-200" />
                  {updateLabel.trim().toUpperCase()}
                </span>
              )}
              <span
                className="h-[30px] px-3 inline-flex items-center justify-center font-medium"
                style={{
                  backgroundColor: showcasePalette.outerBg,
                  border: `1px solid ${showcasePalette.rule}`,
                  color: showcasePalette.inkMuted,
                }}
              >
                {formatBadge} · SPEC
              </span>
              <span
                className="h-[30px] px-3.5 inline-flex items-center justify-center font-medium"
                style={{
                  backgroundColor: showcasePalette.pillBg,
                  border: `1px solid ${showcasePalette.rule}`,
                  color: showcasePalette.ink,
                }}
              >
                {activeCutsCount}{' '}
                {displayMode === 'grid'
                  ? activeCutsCount === 1
                    ? 'STYLE'
                    : 'STYLES'
                  : activeCutsCount === 1
                    ? 'LAYER'
                    : 'LAYERS'}
              </span>
              <span
                className="h-[30px] px-3 inline-flex items-center justify-center font-semibold"
                style={{
                  backgroundColor: showcasePalette.accent,
                  border: `1px solid ${showcasePalette.accent}`,
                  color: '#FFFFFF',
                }}
              >
                {displayMode === 'grid' ? 'STYLE GRID' : 'CHROMATIC'}
              </span>
            </div>
          </div>

          {/* Flat Dotted Stage with Aspect-Ratio Aware ViewBox + Direct Clickable Glyph Hit-Zones */}
          <div
            ref={stageRef}
            onClick={() => {
              setSelectedCharIdx(null);
              setPopoutAnchor(null);
            }}
            className="relative w-full flex items-center justify-center select-none overflow-hidden"
            style={{
              aspectRatio: `${STAGE_VB_W} / ${STAGE_VB_H}`,
              maxHeight: '640px',
              backgroundImage: `radial-gradient(circle, ${showcasePalette.dotColor} 1.25px, transparent 1.25px)`,
              backgroundSize: '22px 22px',
            }}
          >
            {/* Stable Fixed-ViewBox SVG (zero GPU tile corruption while scaling + 1:1 framing with export) */}
            <svg
              viewBox={`0 0 ${STAGE_VB_W} ${STAGE_VB_H}`}
              preserveAspectRatio="xMidYMid meet"
              className="w-full h-full block"
            >
              {displayMode === 'grid' && liveGridData ? (
                <>
                  {/* Edge-to-edge Horizontal Hairline Row Dividers matching canvas UI border */}
                  {Array.from({ length: Math.max(0, liveGridData.grid.rows - 1) }).map((_, rIdx) => {
                    const r = rIdx + 1;
                    const divY =
                      liveGridData.grid.padY +
                      r * liveGridData.grid.cellH +
                      (r - 0.5) * liveGridData.grid.gapY;
                    return (
                      <line
                        key={`row-div-${r}`}
                        x1={0}
                        y1={divY}
                        x2={STAGE_VB_W}
                        y2={divY}
                        stroke={showcasePalette.rule}
                        strokeWidth={1}
                        vectorEffect="non-scaling-stroke"
                      />
                    );
                  })}

                  {/* Separated Styles Grid Cells */}
                  {liveGridData.built.map(({ layer, shaped }, idx) => {
                    const { grid, labelBandH, uniformScale, labelFontSize } = liveGridData;
                    const col = idx % grid.cols;
                    const row = Math.floor(idx / grid.cols);
                    const itemsInRow =
                      row === grid.rows - 1 ? liveGridData.built.length - row * grid.cols : grid.cols;
                    const rowTotalW = itemsInRow * grid.cellW + (itemsInRow - 1) * grid.gapX;
                    const rowStartX = (STAGE_VB_W - rowTotalW) / 2;

                    const cellX = rowStartX + col * (grid.cellW + grid.gapX);
                    const cellY = grid.padY + row * (grid.cellH + grid.gapY);
                    const cellCx = cellX + grid.cellW / 2;
                    const glyphZoneCy = cellY + (grid.cellH - labelBandH) / 2;

                    const tx = cellCx - (shaped.advanceWidth * uniformScale) / 2;
                    const baselineY =
                      glyphZoneCy + (shaped.ascent - shaped.descent) * 0.45 * uniformScale;
                    const unifiedFill = isDark ? '#E2ECFF' : '#162863';
                    const fill = gridUnifiedInk ? unifiedFill : layer.color;
                    const labelY = cellY + grid.cellH - Math.round(labelBandH * 0.28);
                    const isDimmed = soloLayerId !== null && soloLayerId !== layer.id;

                    return (
                      <g
                        key={`grid-cell-${layer.id}`}
                        style={{
                          opacity: isDimmed ? 0.22 : 1,
                          transition: 'opacity 150ms ease',
                        }}
                      >
                        {shaped.pathD && (
                          <path
                            d={shaped.pathD}
                            fill={fill}
                            transform={`translate(${tx.toFixed(2)}, ${baselineY.toFixed(2)}) scale(${uniformScale.toFixed(4)})`}
                          />
                        )}
                        <text
                          x={cellCx}
                          y={labelY}
                          textAnchor="middle"
                          fill={showcasePalette.inkMuted}
                          fontFamily="'JetBrains Mono', monospace"
                          fontSize={labelFontSize}
                          fontWeight={600}
                          letterSpacing="1.6"
                        >
                          {layer.label.toUpperCase()}
                        </text>
                      </g>
                    );
                  })}
                </>
              ) : (
                <>
                  {/* Stacked Chromatic Vector Layers (Back-to-Front) */}
                  {liveBuiltLayers.map(({ layer, shaped }) => {
                    const isDimmed = soloLayerId !== null && soloLayerId !== layer.id;
                    const tx = STAGE_VB_W / 2 - (shaped.advanceWidth * liveFitFactor) / 2;
                    const baselineY =
                      STAGE_VB_H / 2 + (shaped.ascent - shaped.descent) * 0.45 * liveFitFactor;

                    return (
                      <g
                        key={layer.id}
                        style={{
                          opacity: !layer.visible ? 0 : isDimmed ? 0.16 : 1,
                          transition: 'opacity 150ms ease',
                        }}
                        className="pointer-events-none"
                      >
                        {shaped.pathD && (
                          <path
                            d={shaped.pathD}
                            fill={layer.color}
                            transform={`translate(${tx.toFixed(2)}, ${baselineY.toFixed(2)}) scale(${liveFitFactor.toFixed(4)})`}
                          />
                        )}
                      </g>
                    );
                  })}

                  {/* Interactive Per-Glyph Hit-Zones Directly on Top of the Letters */}
                  {interactiveSlotsLayer &&
                    interactiveSlotsLayer.shaped.slots.map((slot) => {
                      if (slot.rawText.trim() === '') return null;
                      const layerShaped = interactiveSlotsLayer.shaped;
                      const baseTx = STAGE_VB_W / 2 - (layerShaped.advanceWidth * liveFitFactor) / 2;
                      const baseTy =
                        STAGE_VB_H / 2 +
                        (layerShaped.ascent - layerShaped.descent) * 0.45 * liveFitFactor;

                      const rectX = baseTx + slot.x * liveFitFactor;
                      const rectY = baseTy - (sharedMetrics.ascent + 6) * liveFitFactor;
                      const rectW = Math.max(14, slot.advanceWidth * liveFitFactor);
                      const rectH = (sharedMetrics.height + 12) * liveFitFactor;

                      const isSelected = selectedCharIdx === slot.charIndex;
                      const isHovered = hoveredCharIdx === slot.charIndex;
                      const hasAlts = (charAlternatesMap[slot.charIndex] || []).length > 0;
                      const hasOverride = Boolean(charOverrides[slot.charIndex]);
                      const showGuide = showAltGuides && hasOverride;

                      return (
                        <g key={`hit-${slot.charIndex}`}>
                          <rect
                            x={rectX}
                            y={rectY}
                            width={rectW}
                            height={rectH}
                            rx={4}
                            fill={
                              isSelected
                                ? 'rgba(43, 92, 255, 0.14)'
                                : isHovered
                                  ? 'rgba(43, 92, 255, 0.08)'
                                  : 'transparent'
                            }
                            stroke={
                              isSelected
                                ? showcasePalette.accent
                                : isHovered
                                  ? 'rgba(43, 92, 255, 0.55)'
                                  : showGuide
                                    ? 'rgba(43, 92, 255, 0.4)'
                                    : 'transparent'
                            }
                            strokeWidth={isSelected ? 1.5 : 1}
                            strokeDasharray={showGuide && !isSelected && !isHovered ? '4 3' : undefined}
                            className="cursor-pointer transition-all"
                            onMouseEnter={() => setHoveredCharIdx(slot.charIndex)}
                            onMouseLeave={() =>
                              setHoveredCharIdx((prev) => (prev === slot.charIndex ? null : prev))
                            }
                            onClick={(e) => handleGlyphHitClick(e, slot.charIndex)}
                          />
                          {/* Alternate indicator dot */}
                          {(isHovered || isSelected || showGuide) && (hasAlts || hasOverride) && (
                            <circle
                              cx={rectX + rectW / 2}
                              cy={rectY - 6}
                              r={3.5}
                              fill={showcasePalette.accent}
                              className="pointer-events-none"
                            />
                          )}
                        </g>
                      );
                    })}
                </>
              )}
            </svg>

            {/* FLOATING TYPE-TESTER STYLE ALTERNATE & CROPPED GLYPH POPOUT */}
            {selectedCharIdx !== null &&
              popoutAnchor &&
              chars[selectedCharIdx] !== undefined &&
              referenceFont?.font && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    left: `${popoutAnchor.xPct}%`,
                    top: `${Math.min(popoutAnchor.yPx, 360)}px`,
                    transform: 'translateX(-50%)',
                    backgroundColor: isDark ? '#18181C' : '#FFFFFF',
                    border: `1px solid ${showcasePalette.rule}`,
                    color: showcasePalette.ink,
                  }}
                  className="absolute z-40 w-[340px] sm:w-[420px] max-w-[92%] shadow-2xl p-3.5 space-y-3"
                >
                  <div
                    className="flex items-center justify-between gap-2 pb-2"
                    style={{ borderBottom: `1px solid ${showcasePalette.rule}` }}
                  >
                    <div className="flex items-center gap-2 text-[11px] font-mono">
                      <span
                        className="px-1.5 py-0.5 font-bold"
                        style={{
                          backgroundColor: showcasePalette.accent,
                          color: '#FFFFFF',
                        }}
                      >
                        "{chars[selectedCharIdx]}"
                      </span>
                      <span style={{ color: showcasePalette.inkMuted }}>
                        {selectedAlternates.length} alternate
                        {selectedAlternates.length === 1 ? '' : 's'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setShowAllGlyphsInPicker((v) => !v)}
                        className="px-2 py-1 text-[10px] font-mono uppercase tracking-wider cursor-pointer transition-colors"
                        style={{
                          backgroundColor: showAllGlyphsInPicker
                            ? showcasePalette.accent
                            : showcasePalette.outerBg,
                          color: showAllGlyphsInPicker ? '#FFFFFF' : showcasePalette.ink,
                          border: `1px solid ${
                            showAllGlyphsInPicker
                              ? showcasePalette.accent
                              : showcasePalette.rule
                          }`,
                        }}
                      >
                        {showAllGlyphsInPicker ? 'Alternates' : 'All Glyphs'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedCharIdx(null);
                          setPopoutAnchor(null);
                        }}
                        className="p-1 cursor-pointer opacity-70 hover:opacity-100"
                        aria-label="Close popout"
                      >
                        <X size={14} />
                      </button>
                    </div>
                  </div>

                  {!showAllGlyphsInPicker ? (
                    <div className="flex flex-wrap items-center gap-2 max-h-52 overflow-y-auto">
                      {/* Default Base Glyph */}
                      <button
                        type="button"
                        onClick={() => {
                          setCharOverrides((prev) => {
                            const copy = { ...prev };
                            delete copy[selectedCharIdx];
                            return copy;
                          });
                        }}
                        className="p-2 flex flex-col items-center gap-1 min-w-[64px] cursor-pointer transition-colors"
                        style={{
                          backgroundColor: !charOverrides[selectedCharIdx]
                            ? isDark
                              ? 'rgba(59,107,255,0.22)'
                              : 'rgba(43,92,255,0.10)'
                            : showcasePalette.outerBg,
                          border: `1px solid ${
                            !charOverrides[selectedCharIdx]
                              ? showcasePalette.accent
                              : showcasePalette.rule
                          }`,
                        }}
                      >
                        <CroppedGlyphIcon
                          font={referenceFont.font}
                          glyphIndex={referenceFont.font.charToGlyphIndex(chars[selectedCharIdx])}
                          className="w-8 h-8"
                        />
                        <span
                          className="text-[9px] font-mono uppercase tracking-wider"
                          style={{ color: showcasePalette.inkMuted }}
                        >
                          Default
                        </span>
                      </button>

                      {selectedAlternates.map((alt) => {
                        const isActive =
                          charOverrides[selectedCharIdx]?.glyphIndex === alt.glyphIndex;
                        return (
                          <button
                            key={alt.glyphIndex}
                            type="button"
                            onClick={() => {
                              setCharOverrides((prev) => ({
                                ...prev,
                                [selectedCharIdx]: {
                                  glyphIndex: alt.glyphIndex,
                                  glyphName: alt.glyphName,
                                  featureTag: alt.featureTag,
                                },
                              }));
                            }}
                            title={`${alt.glyphName} (${alt.featureTag})`}
                            className="p-2 flex flex-col items-center gap-1 min-w-[64px] cursor-pointer transition-colors"
                            style={{
                              backgroundColor: isActive
                                ? isDark
                                  ? 'rgba(59,107,255,0.22)'
                                  : 'rgba(43,92,255,0.10)'
                                : showcasePalette.outerBg,
                              border: `1px solid ${
                                isActive ? showcasePalette.accent : showcasePalette.rule
                              }`,
                            }}
                          >
                            <CroppedGlyphIcon
                              font={referenceFont.font}
                              glyphIndex={alt.glyphIndex}
                              className="w-8 h-8"
                            />
                            <span
                              className="text-[9px] font-mono uppercase tracking-wider"
                              style={{ color: showcasePalette.accent }}
                            >
                              {alt.featureTag}
                            </span>
                          </button>
                        );
                      })}

                      {selectedAlternates.length === 0 && (
                        <span
                          className="text-[11px] font-mono py-2"
                          style={{ color: showcasePalette.inkMuted }}
                        >
                          No GSUB alternates for this glyph. Click "All Glyphs" to pick manually.
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="relative">
                        <Search
                          size={12}
                          className="absolute left-2.5 top-1/2 -translate-y-1/2 opacity-50"
                        />
                        <input
                          type="text"
                          value={glyphSearch}
                          onChange={(e) => setGlyphSearch(e.target.value)}
                          placeholder="Search glyph name, char, or GID..."
                          className="w-full h-8 pl-7 pr-2.5 text-xs font-mono outline-none"
                          style={{
                            backgroundColor: showcasePalette.outerBg,
                            border: `1px solid ${showcasePalette.rule}`,
                            color: showcasePalette.ink,
                          }}
                        />
                      </div>
                      <div className="grid grid-cols-5 sm:grid-cols-6 gap-1.5 max-h-48 overflow-y-auto pr-1">
                        {filteredAllGlyphs.map((g) => {
                          const isActive =
                            charOverrides[selectedCharIdx]?.glyphIndex === g.index;
                          return (
                            <button
                              key={g.index}
                              type="button"
                              onClick={() => {
                                setCharOverrides((prev) => ({
                                  ...prev,
                                  [selectedCharIdx]: {
                                    glyphIndex: g.index,
                                    glyphName: g.name || `gid${g.index}`,
                                    featureTag: 'manual',
                                  },
                                }));
                              }}
                              title={g.name || `GID ${g.index}`}
                              className="p-1.5 flex flex-col items-center justify-center gap-1 cursor-pointer transition-colors"
                              style={{
                                backgroundColor: isActive
                                  ? isDark
                                    ? 'rgba(59,107,255,0.22)'
                                    : 'rgba(43,92,255,0.10)'
                                  : showcasePalette.outerBg,
                                border: `1px solid ${
                                  isActive ? showcasePalette.accent : showcasePalette.rule
                                }`,
                              }}
                            >
                              <CroppedGlyphIcon
                                font={referenceFont.font}
                                glyphIndex={g.index}
                                className="w-7 h-7"
                              />
                              <span
                                className="text-[8px] font-mono truncate w-full text-center"
                                style={{ color: showcasePalette.inkMuted }}
                              >
                                {g.name || g.index}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
          </div>

          {/* Bottom Plate Legend Cards (Darker Footer Bg + Style-Only Names + Crisp 1px Divider) */}
          <div
            className="p-4 sm:p-5 space-y-3"
            style={{
              backgroundColor: showcasePalette.footerBg,
              borderTop: `1px solid ${showcasePalette.rule}`,
            }}
          >
            <div
              className="grid gap-2.5"
              style={{ gridTemplateColumns: `repeat(auto-fit, minmax(135px, 1fr))` }}
            >
              {layers.map((layer, idx) => {
                const isSolo = soloLayerId === layer.id;
                const isDropTarget = dropTargetIdx === idx && draggedIdx !== idx;
                return (
                  <div
                    key={layer.id}
                    draggable
                    onDragStart={() => setDraggedIdx(idx)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDropTargetIdx(idx);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (draggedIdx !== null) handleReorderLayer(draggedIdx, idx);
                      setDraggedIdx(null);
                      setDropTargetIdx(null);
                    }}
                    onDragEnd={() => {
                      setDraggedIdx(null);
                      setDropTargetIdx(null);
                    }}
                    onMouseEnter={() => hoverSoloEnabled && setSoloLayerId(layer.id)}
                    onMouseLeave={() => setSoloLayerId(null)}
                    className="p-3 text-left transition-all flex flex-col justify-between gap-2 relative group"
                    style={{
                      backgroundColor: layer.visible ? showcasePalette.pillBg : 'transparent',
                      border: `1px solid ${
                        isDropTarget || isSolo ? showcasePalette.accent : showcasePalette.rule
                      }`,
                      opacity: layer.visible ? 1 : 0.42,
                    }}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="inline-flex items-center gap-1.5 font-mono text-[10px]">
                        <GripVertical
                          size={11}
                          className="cursor-grab opacity-45 hover:opacity-90"
                          style={{ color: showcasePalette.inkMuted }}
                        />
                        <label
                          className="w-3.5 h-3.5 shrink-0 cursor-pointer relative block"
                          style={{
                            backgroundColor: layer.color,
                            border: `1px solid ${showcasePalette.rule}`,
                          }}
                          title="Change layer color"
                        >
                          <input
                            type="color"
                            value={layer.color}
                            onChange={(e) => {
                              const nextColor = e.target.value;
                              setLayers((prev) =>
                                prev.map((l) =>
                                  l.id === layer.id ? { ...l, color: nextColor } : l
                                )
                              );
                            }}
                            className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
                          />
                        </label>
                        <span style={{ color: showcasePalette.inkMuted }}>#{idx + 1}</span>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            setLayers((prev) =>
                              prev.map((l) =>
                                l.id === layer.id ? { ...l, visible: !l.visible } : l
                              )
                            )
                          }
                          className="p-0.5 cursor-pointer hover:opacity-100 opacity-70"
                          style={{ color: showcasePalette.inkMuted }}
                          title={layer.visible ? 'Hide layer' : 'Show layer'}
                        >
                          {layer.visible ? <Eye size={12} /> : <EyeOff size={12} />}
                        </button>
                        {layers.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              setLayers((prev) => prev.filter((l) => l.id !== layer.id))
                            }
                            className="p-0.5 cursor-pointer opacity-0 group-hover:opacity-75 hover:!opacity-100 text-rose-500 transition-opacity"
                            title="Remove layer"
                          >
                            <Trash2 size={11} />
                          </button>
                        )}
                      </div>
                    </div>

                    <div>
                      <div
                        className="text-xs font-medium truncate"
                        style={{ color: showcasePalette.ink }}
                        title={layer.label}
                      >
                        {layer.label}
                      </div>
                      <div
                        className="font-mono text-[10px] uppercase mt-0.5"
                        style={{ color: showcasePalette.inkMuted }}
                      >
                        {layer.color}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Footer Utility Row (Not exported in SVG/PNG/WebP) */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] font-mono">
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setAddLayerOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 transition-colors cursor-pointer"
                  style={{
                    backgroundColor: showcasePalette.pillBg,
                    border: `1px solid ${showcasePalette.rule}`,
                    color: showcasePalette.ink,
                  }}
                >
                  <Plus size={12} /> Add Layer
                </button>
                {addLayerOpen && (
                  <div
                    className="absolute left-0 bottom-full mb-1.5 w-64 max-h-56 overflow-y-auto shadow-xl z-30 p-1"
                    style={{
                      backgroundColor: showcasePalette.cardBg,
                      border: `1px solid ${showcasePalette.rule}`,
                    }}
                  >
                    {loadedFonts.map((f, fIdx) => (
                      <button
                        key={fIdx}
                        type="button"
                        onClick={() => handleAddLayer(fIdx)}
                        className="w-full text-left px-2.5 py-1.5 text-xs truncate hover:opacity-80 cursor-pointer"
                        style={{ color: showcasePalette.ink }}
                      >
                        {cleanStyleOnlyLabel(f, title || deriveBaseTitle(loadedFonts))}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-4">
                <label
                  className="inline-flex items-center gap-1.5 cursor-pointer select-none"
                  style={{ color: showcasePalette.inkMuted }}
                >
                  <input
                    type="checkbox"
                    checked={showAltGuides}
                    onChange={(e) => setShowAltGuides(e.target.checked)}
                    className="accent-blue-600"
                  />
                  <span>Show alternate guides</span>
                </label>

                <label
                  className="inline-flex items-center gap-1.5 cursor-pointer select-none"
                  style={{ color: showcasePalette.inkMuted }}
                >
                  <input
                    type="checkbox"
                    checked={hoverSoloEnabled}
                    onChange={(e) => {
                      setHoverSoloEnabled(e.target.checked);
                      if (!e.target.checked) setSoloLayerId(null);
                    }}
                    className="accent-blue-600"
                  />
                  <span>Hover card to solo-isolate layer</span>
                </label>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default LayeredShowcaseExporter;
