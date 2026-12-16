import React, { useEffect, useMemo, useState } from 'react';
import type { ParsedFontResult } from '../types/font';
import {
  buildLayerPathAtOrigin,
  exportLayeredShowcase,
  extractAlternatesForChar,
  getCroppedGlyphIconData,
  type CharAlternateOverride,
  type ShowcaseLayerConfig,
} from '../utils/layeredShowcaseExporter';
import {
  Download,
  Eye,
  EyeOff,
  GripVertical,
  Image as ImageIcon,
  Layers,
  Moon,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Sun,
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
  { label: '3:2 Preview', w: 1600, h: 1066 },
  { label: '16:9 HD', w: 1920, h: 1080 },
  { label: '16:10 Web', w: 1440, h: 900 },
  { label: '1:1 Square', w: 1200, h: 1200 },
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
    return (
      <span className="text-[10px] font-mono opacity-40">
        #{glyphIndex}
      </span>
    );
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

function cleanLayerLabel(fontRes: ParsedFontResult): string {
  const full = fontRes.metadata.fullName?.trim();
  if (full) return full;
  const fam = fontRes.metadata.familyName?.trim() || 'Layer';
  const style = fontRes.metadata.styleName?.trim();
  return style ? `${fam} ${style}` : fam;
}

function deriveBaseTitle(loadedFonts: ParsedFontResult[]): string {
  const first = loadedFonts[0];
  if (!first) return 'Layered Typeface';
  const fam = (first.metadata.familyName || first.metadata.fullName || 'Layered Typeface')
    .replace(/\b(regular|bold|italic|outline|extrude|shadow|inner|highlight|contour|gradient|engraved|layer|base)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return fam || first.metadata.familyName || 'Layered Typeface';
}

export const LayeredShowcaseExporter: React.FC<LayeredShowcaseExporterProps> = ({
  loadedFonts,
  activeFontIndex,
}) => {
  const primaryFont = loadedFonts[activeFontIndex] || loadedFonts[0] || null;

  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [viewMode, setViewMode] = useState<'flat' | 'exploded'>('flat');
  const [explodeAmount, setExplodeAmount] = useState<number>(1);
  const [title, setTitle] = useState<string>(() => deriveBaseTitle(loadedFonts));
  const [text, setText] = useState<string>(() => deriveBaseTitle(loadedFonts));
  const [fontSize, setFontSize] = useState<number>(126);
  const [letterSpacing, setLetterSpacing] = useState<number>(0);

  // OpenType Toggles (only liga & dlig as requested; alternates are picked manually per character)
  const [enableLiga, setEnableLiga] = useState<boolean>(true);
  const [enableDlig, setEnableDlig] = useState<boolean>(false);

  // Per-character singular alternate overrides
  const [charOverrides, setCharOverrides] = useState<Record<number, CharAlternateOverride>>({});
  const [selectedCharIdx, setSelectedCharIdx] = useState<number | null>(null);
  const [showAllGlyphsInPicker, setShowAllGlyphsInPicker] = useState<boolean>(false);
  const [glyphSearch, setGlyphSearch] = useState<string>('');

  // Export dimensions
  const [exportWidth, setExportWidth] = useState<number>(1600);
  const [exportHeight, setExportHeight] = useState<number>(1066);
  const [exportScale, setExportScale] = useState<number>(2);
  const [exportingFormat, setExportingFormat] = useState<'svg' | 'png' | 'webp' | null>(null);

  // Layer stack (top-to-bottom: #1 = frontmost, #N = backmost)
  const [layers, setLayers] = useState<ShowcaseLayerConfig[]>([]);
  const [soloLayerId, setSoloLayerId] = useState<string | null>(null);
  const [hoverSoloEnabled, setHoverSoloEnabled] = useState<boolean>(true);
  const [draggedIdx, setDraggedIdx] = useState<number | null>(null);
  const [dropTargetIdx, setDropTargetIdx] = useState<number | null>(null);
  const [addLayerOpen, setAddLayerOpen] = useState<boolean>(false);

  // Re-initialize layers & title whenever dropped fonts change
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

    const palette = theme === 'dark' ? DARK_DEFAULT_COLORS : LIGHT_DEFAULT_COLORS;
    const initialLayers: ShowcaseLayerConfig[] = loadedFonts.map((f, idx) => ({
      id: `showcase-layer-${idx}-${f.metadata.fileName}`,
      fontIndex: idx,
      label: cleanLayerLabel(f),
      color: palette[idx % palette.length],
      visible: true,
    }));
    setLayers(initialLayers);
  }, [fontSignature]);

  // Keep charOverrides pruned if text gets shorter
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
    }
  }, [text]);

  // Reference font for alternate lookup (first visible layer or active font)
  const referenceFont = useMemo(() => {
    const firstVisible = layers.find((l) => l.visible && loadedFonts[l.fontIndex]);
    return (firstVisible ? loadedFonts[firstVisible.fontIndex] : primaryFont) || null;
  }, [layers, loadedFonts, primaryFont]);

  const chars = useMemo(() => Array.from(text), [text]);

  // Map which character positions have available GSUB alternates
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

  // Filtered full-glyph list when user opens "All Glyphs" inside the picker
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

  // Build vector SVG paths for live preview (reverse order = back-to-front)
  const renderLayers = useMemo(() => [...layers].reverse(), [layers]);
  const sampleText = text.trim() ? text : title || 'Layered';

  const liveBuiltLayers = useMemo(() => {
    return renderLayers.map((layer) => {
      const f = loadedFonts[layer.fontIndex]?.font;
      const shaped = f
        ? buildLayerPathAtOrigin(f, sampleText, fontSize, letterSpacing, shapingOptions)
        : { pathD: '', advanceWidth: 0, ascent: fontSize * 0.75, descent: fontSize * 0.2 };
      return { layer, shaped };
    });
  }, [renderLayers, loadedFonts, sampleText, fontSize, letterSpacing, shapingOptions]);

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

  // 3D Explode geometry (exact 1:1 with Subqi FontDetailSmartShowcase)
  const rawExplode = viewMode === 'exploded' || soloLayerId !== null ? explodeAmount : 0;
  const eased = rawExplode * rawExplode * (3 - 2 * rawExplode);
  const rotateX = Number((eased * 44).toFixed(2));
  const layerCount = Math.max(1, renderLayers.length);
  const mid = (layerCount - 1) / 2;
  const verticalStepPx = eased * (layerCount >= 5 ? 26 : layerCount >= 3 ? 32 : 38);
  const depthStepPx = eased * 28;

  // Exact Subqi Light & Dark Showcase Palette
  const isDark = theme === 'dark';
  const showcasePalette = isDark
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
      };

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
        label: cleanLayerLabel(f),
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
        viewMode,
        explodeAmount,
        fontSize,
        letterSpacing,
        width: Math.max(400, Math.min(4096, exportWidth || 1600)),
        height: Math.max(300, Math.min(4096, exportHeight || 1066)),
        scale: exportScale,
        shaping: shapingOptions,
      });
    } catch (err) {
      console.error('Layered Showcase export failed:', err);
      alert(`Export ${format.toUpperCase()} failed. Please try again.`);
    } finally {
      setExportingFormat(null);
    }
  };

  const activeCutsCount = layers.filter((l) => l.visible).length;

  return (
    <div className="space-y-5">
      {/* Studio Control Bar */}
      <div className="lab-card rounded-2xl p-4 sm:p-5 space-y-4">
        {/* Row 1: Title, Theme, OpenType (liga/dlig), Export Size & Export Buttons */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-2 pr-2 border-r border-zinc-800">
              <Layers size={16} className="text-cyan-400" />
              <span className="text-xs font-mono font-bold uppercase tracking-wider text-zinc-200">
                Layered Showcase Studio
              </span>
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
                <span>{exportingFormat === fmt ? `Exporting ${fmt}...` : `Export ${fmt.toUpperCase()}`}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Row 2: Header Title, Typography Sliders, Export Dimensions */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-3 border-t border-zinc-800/80 items-end">
          <div className="md:col-span-3 space-y-1">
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
              min={42}
              max={220}
              value={fontSize}
              onChange={(e) => setFontSize(Number(e.target.value))}
              className="w-full accent-cyan-400 cursor-pointer"
            />
          </div>

          <div className="md:col-span-2 space-y-1">
            <div className="flex justify-between text-[10px] font-mono text-zinc-400">
              <span>TRACKING</span>
              <span className="text-cyan-400">{letterSpacing}px</span>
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

          <div className="md:col-span-5 space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-zinc-400">
              <span>EXPORT DIMENSIONS (PX)</span>
              <div className="flex flex-wrap items-center gap-1">
                {SIZE_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      setExportWidth(p.w);
                      setExportHeight(p.h);
                    }}
                    className={`px-1.5 py-0.5 rounded border text-[10px] cursor-pointer transition-colors ${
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
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={400}
                max={4096}
                value={exportWidth}
                onChange={(e) => setExportWidth(Number(e.target.value))}
                className="w-24 h-9 px-2.5 rounded-lg bg-zinc-900 border border-zinc-800 focus:border-cyan-500 text-xs font-mono text-zinc-100 outline-none"
                aria-label="Export width"
              />
              <span className="text-xs font-mono text-zinc-500">×</span>
              <input
                type="number"
                min={300}
                max={4096}
                value={exportHeight}
                onChange={(e) => setExportHeight(Number(e.target.value))}
                className="w-24 h-9 px-2.5 rounded-lg bg-zinc-900 border border-zinc-800 focus:border-cyan-500 text-xs font-mono text-zinc-100 outline-none"
                aria-label="Export height"
              />
              <select
                value={exportScale}
                onChange={(e) => setExportScale(Number(e.target.value))}
                className="h-9 px-2.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs font-mono text-zinc-200 outline-none cursor-pointer"
                title="Raster Export Resolution Scale"
              >
                <option value={1}>1x</option>
                <option value={2}>2x HiDPI</option>
              </select>
              {viewMode === 'exploded' && (
                <div className="flex items-center gap-1.5 ml-auto">
                  <span className="text-[10px] font-mono text-zinc-400">3D</span>
                  <input
                    type="range"
                    min={0.2}
                    max={1}
                    step={0.05}
                    value={explodeAmount}
                    onChange={(e) => setExplodeAmount(Number(e.target.value))}
                    className="w-20 accent-cyan-400 cursor-pointer"
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Row 3: Interactive Character Strip for Singular Alternate & Cropped Glyph Selection */}
        <div className="pt-3 border-t border-zinc-800/80 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[11px] font-mono text-zinc-400">
              <Sparkles size={13} className="text-cyan-400" />
              <span>
                Click any character below to pick a <strong className="text-zinc-200">singular alternate</strong> or cropped glyph icon:
              </span>
            </div>
            {Object.keys(charOverrides).length > 0 && (
              <button
                type="button"
                onClick={() => setCharOverrides({})}
                className="inline-flex items-center gap-1 text-[11px] font-mono text-amber-400 hover:text-amber-300 cursor-pointer"
              >
                <RotateCcw size={11} /> Reset All Alternates ({Object.keys(charOverrides).length})
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {chars.map((ch, idx) => {
              const hasAlts = (charAlternatesMap[idx] || []).length > 0;
              const override = charOverrides[idx];
              const isSelected = selectedCharIdx === idx;
              const baseGid = referenceFont?.font ? referenceFont.font.charToGlyphIndex(ch) : 0;
              const displayGid = override ? override.glyphIndex : baseGid;

              return (
                <button
                  key={`${idx}-${ch}`}
                  type="button"
                  onClick={() => {
                    setSelectedCharIdx(isSelected ? null : idx);
                    setShowAllGlyphsInPicker(false);
                    setGlyphSearch('');
                  }}
                  className={`relative min-w-[40px] h-11 px-2 rounded-lg border flex flex-col items-center justify-center transition-all cursor-pointer ${
                    isSelected
                      ? 'border-cyan-400 bg-cyan-950/80 text-cyan-200 ring-1 ring-cyan-400/50'
                      : override
                        ? 'border-blue-500/80 bg-blue-950/50 text-blue-200'
                        : 'border-zinc-800 bg-zinc-900/90 text-zinc-200 hover:border-zinc-600'
                  }`}
                  title={
                    override
                      ? `Character "${ch}" → ${override.glyphName} (${override.featureTag})`
                      : hasAlts
                        ? `Character "${ch}" (${charAlternatesMap[idx].length} alternates available)`
                        : `Click to pick any glyph for "${ch}"`
                  }
                >
                  {ch === ' ' ? (
                    <span className="text-[10px] font-mono text-zinc-500">␣</span>
                  ) : displayGid > 0 && referenceFont?.font ? (
                    <CroppedGlyphIcon
                      font={referenceFont.font}
                      glyphIndex={displayGid}
                      className="w-6 h-6"
                    />
                  ) : (
                    <span className="text-sm font-mono">{ch}</span>
                  )}
                  {hasAlts && (
                    <span
                      className={`absolute top-1 right-1 w-1.5 h-1.5 rounded-full ${
                        override ? 'bg-blue-400' : 'bg-cyan-400'
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </div>

          {/* Singular Alternate & Cropped Glyph Picker Panel */}
          {selectedCharIdx !== null && chars[selectedCharIdx] !== undefined && referenceFont?.font && (
            <div className="p-3.5 rounded-xl bg-zinc-900/95 border border-cyan-700/60 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-mono text-zinc-200">
                  <span>
                    Slot #{selectedCharIdx + 1}: <strong className="text-cyan-300">"{chars[selectedCharIdx]}"</strong>
                  </span>
                  <span className="text-zinc-500">·</span>
                  <span className="text-zinc-400">
                    {selectedAlternates.length} GSUB alternate{selectedAlternates.length === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAllGlyphsInPicker((v) => !v)}
                    className={`px-2.5 py-1 rounded-md border text-[11px] font-mono transition-colors cursor-pointer ${
                      showAllGlyphsInPicker
                        ? 'border-cyan-500 bg-cyan-950 text-cyan-300'
                        : 'border-zinc-700 text-zinc-300 hover:border-cyan-500'
                    }`}
                  >
                    {showAllGlyphsInPicker ? 'Back to Alternates' : 'Browse All Glyphs'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedCharIdx(null)}
                    className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                    aria-label="Close alternate picker"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>

              {!showAllGlyphsInPicker ? (
                <div className="flex flex-wrap items-center gap-2">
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
                    className={`p-2 rounded-lg border flex flex-col items-center gap-1 min-w-[68px] transition-colors cursor-pointer ${
                      !charOverrides[selectedCharIdx]
                        ? 'border-cyan-400 bg-cyan-950/70 text-cyan-200'
                        : 'border-zinc-700 bg-zinc-950 text-zinc-300 hover:border-zinc-500'
                    }`}
                  >
                    <CroppedGlyphIcon
                      font={referenceFont.font}
                      glyphIndex={referenceFont.font.charToGlyphIndex(chars[selectedCharIdx])}
                      className="w-8 h-8"
                    />
                    <span className="text-[9px] font-mono uppercase tracking-wider opacity-75">
                      Default
                    </span>
                  </button>

                  {selectedAlternates.map((alt) => {
                    const isActive = charOverrides[selectedCharIdx]?.glyphIndex === alt.glyphIndex;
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
                        className={`p-2 rounded-lg border flex flex-col items-center gap-1 min-w-[68px] transition-colors cursor-pointer ${
                          isActive
                            ? 'border-cyan-400 bg-cyan-950/70 text-cyan-200'
                            : 'border-zinc-700 bg-zinc-950 text-zinc-200 hover:border-cyan-500/70'
                        }`}
                        title={`${alt.glyphName} (${alt.featureTag})`}
                      >
                        <CroppedGlyphIcon
                          font={referenceFont.font}
                          glyphIndex={alt.glyphIndex}
                          className="w-8 h-8"
                        />
                        <span className="text-[9px] font-mono uppercase tracking-wider text-cyan-400/90">
                          {alt.featureTag}
                        </span>
                      </button>
                    );
                  })}

                  {selectedAlternates.length === 0 && (
                    <span className="text-xs font-mono text-zinc-500 pl-2">
                      No GSUB alternates for this character. Click "Browse All Glyphs" to pick any glyph manually.
                    </span>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="relative max-w-xs">
                    <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
                    <input
                      type="text"
                      value={glyphSearch}
                      onChange={(e) => setGlyphSearch(e.target.value)}
                      placeholder="Filter by name, char, or GID..."
                      className="w-full h-8 pl-8 pr-3 rounded-lg bg-zinc-950 border border-zinc-700 focus:border-cyan-500 text-xs font-mono text-zinc-100 outline-none"
                    />
                  </div>
                  <div className="grid grid-cols-6 sm:grid-cols-10 md:grid-cols-12 gap-1.5 max-h-56 overflow-y-auto pr-1">
                    {filteredAllGlyphs.map((g) => {
                      const isActive = charOverrides[selectedCharIdx]?.glyphIndex === g.index;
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
                          title={`${g.name || `GID ${g.index}`}`}
                          className={`p-1.5 rounded-lg border flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
                            isActive
                              ? 'border-cyan-400 bg-cyan-950/70 text-cyan-200'
                              : 'border-zinc-800 bg-zinc-950 text-zinc-200 hover:border-cyan-500/70'
                          }`}
                        >
                          <CroppedGlyphIcon
                            font={referenceFont.font}
                            glyphIndex={g.index}
                            className="w-7 h-7"
                          />
                          <span className="text-[8px] font-mono text-zinc-500 truncate w-full text-center">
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
      </div>

      {/* EXACT SUBQI LAYERED SHOWCASE UI PREVIEW (What You See = What Exports!) */}
      <div
        className="p-4 sm:p-6 rounded-2xl transition-colors"
        style={{ backgroundColor: showcasePalette.outerBg }}
      >
        <div
          className="overflow-hidden transition-colors"
          style={{
            backgroundColor: showcasePalette.cardBg,
            border: `1px solid ${showcasePalette.rule}`,
            color: showcasePalette.ink,
          }}
        >
          {/* Header Row (Exact Match to Subqi FontDetail Layered Showcase) */}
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
                  {activeCutsCount} Registered Chromatic Cuts Active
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
                    Layered
                  </span>
                </h2>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
              <input
                type="text"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Edit specimen..."
                aria-label="Layered showcase preview text"
                className="h-8 px-3 text-xs outline-none w-44 sm:w-52"
                style={{
                  backgroundColor: showcasePalette.outerBg,
                  border: `1px solid ${showcasePalette.rule}`,
                  color: showcasePalette.ink,
                }}
              />
              {(['exploded', 'flat'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setViewMode(m)}
                  className="h-8 px-3 uppercase tracking-wider transition-colors cursor-pointer"
                  style={{
                    backgroundColor:
                      viewMode === m ? showcasePalette.accent : showcasePalette.pillBg,
                    color: viewMode === m ? '#FFFFFF' : showcasePalette.inkMuted,
                    border: `1px solid ${viewMode === m ? showcasePalette.accent : showcasePalette.rule}`,
                    fontWeight: viewMode === m ? 600 : 400,
                  }}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          {/* 3D Perspective Stage with Tilting Dot Grid */}
          <div
            className="relative w-full h-[360px] sm:h-[440px] lg:h-[490px] flex items-center justify-center overflow-hidden px-6 pb-8 select-none"
            style={{ perspective: '900px' }}
          >
            {/* Perspective Dot Grid */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -inset-24 transition-transform duration-200 ease-out will-change-transform"
              style={{
                transformStyle: 'preserve-3d',
                backgroundImage: `radial-gradient(circle, ${showcasePalette.dotColor} 1.25px, transparent 1.25px)`,
                backgroundSize: '22px 22px',
                transform: `rotateX(${rotateX}deg) translateZ(${(-depthStepPx * 3.4).toFixed(1)}px)`,
              }}
            />

            {/* Stacked Vector Chromatic Plates */}
            <div
              className="relative inline-grid place-items-center -translate-y-2 transition-transform duration-200 ease-out max-w-full"
              style={{
                transformStyle: 'preserve-3d',
                transform: `rotateX(${rotateX}deg)`,
              }}
            >
              {liveBuiltLayers.map(({ layer, shaped }, rIdx) => {
                const isDimmed = soloLayerId !== null && soloLayerId !== layer.id;
                const depth = rIdx - mid;
                const ty = -depth * verticalStepPx;
                const tz = depth * depthStepPx;

                const vbMinY = -sharedMetrics.ascent - 16;
                const vbHeight = sharedMetrics.height + 32;
                const xOffset = (sharedMetrics.width - shaped.advanceWidth) / 2;

                return (
                  <svg
                    key={layer.id}
                    viewBox={`0 ${vbMinY.toFixed(1)} ${sharedMetrics.width.toFixed(1)} ${vbHeight.toFixed(1)}`}
                    style={{
                      gridArea: '1 / 1',
                      width: `min(100%, ${Math.round(sharedMetrics.width)}px)`,
                      height: 'auto',
                      maxHeight: '360px',
                      opacity: !layer.visible ? 0 : isDimmed ? 0.16 : 1,
                      transform: `translate3d(0, ${ty.toFixed(1)}px, ${tz.toFixed(1)}px)`,
                    }}
                    className="transition-[transform,opacity] duration-150 ease-out will-change-transform pointer-events-none overflow-visible"
                  >
                    {shaped.pathD && (
                      <path
                        d={shaped.pathD}
                        fill={layer.color}
                        transform={`translate(${xOffset.toFixed(2)}, 0)`}
                      />
                    )}
                  </svg>
                );
              })}
            </div>
          </div>

          {/* Bottom Plate Legend Cards (Drag to Reorder, Color Swatch Picker, Eye Toggle) */}
          <div
            className="p-4 sm:p-5 space-y-3"
            style={{
              backgroundColor: showcasePalette.footerBg,
              borderTop: `1px solid ${showcasePalette.rule}`,
            }}
          >
            <div
              className="grid gap-2.5"
              style={{ gridTemplateColumns: `repeat(auto-fit, minmax(150px, 1fr))` }}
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
                                prev.map((l) => (l.id === layer.id ? { ...l, color: nextColor } : l))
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

            {/* Footer Mini Utility Row (Not exported in SVG/PNG/WebP) */}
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
                        {cleanLayerLabel(f)}
                      </button>
                    ))}
                  </div>
                )}
              </div>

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
  );
};

export default LayeredShowcaseExporter;
