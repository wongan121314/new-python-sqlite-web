/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';

export type ChartType = 'bar' | 'line' | 'pie' | 'area' | 'scatter';
export type ChartAgg = 'count' | 'sum' | 'avg' | 'min' | 'max';

export interface ChartPoint {
  label: string;
  value: number;
  group: string;
}

export interface ScatterPoint {
  x: number;
  y: number;
  label: string;
  group: string;
}

export const COLOR_PALETTES: Record<string, string[]> = {
  fieldbase: ['#2c4c86', '#1d6b66', '#c2801a', '#a63a3a', '#6b3e82', '#3a7d52'],
  ocean: ['#1d4e89', '#007ea7', '#00a896', '#4ea8de', '#5e60ce', '#74c69d'],
  earth: ['#5f6f52', '#a98467', '#b5654d', '#d4a373', '#6c584c', '#8f9b78'],
  warm: ['#9e2f2f', '#c95d28', '#d8973c', '#5c4d7d', '#2c4c86', '#3d7a64'],
};

interface SvgChartProps {
  chartType: ChartType;
  points: ChartPoint[];
  scatterPoints: ScatterPoint[];
  seriesNames: string[];
  xLabel?: string;
  yLabel?: string;
  palette?: string;
  customColor?: string;
  showLegend?: boolean;
  showValues?: boolean;
  height?: number;
  svgId?: string;
}

function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n) >= 1000) return n.toLocaleString(undefined, { maximumFractionDigits: 1 });
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, '');
}

function niceMax(val: number): number {
  if (val <= 0) return 10;
  const pow = Math.pow(10, Math.floor(Math.log10(val)));
  const frac = val / pow;
  const mult = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10;
  return mult * pow;
}

function truncateLabel(s: string, max = 14): string {
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

export function SvgChart({
  chartType,
  points,
  scatterPoints,
  seriesNames,
  xLabel,
  yLabel,
  palette = 'fieldbase',
  customColor,
  showLegend = true,
  showValues = false,
  height = 290,
  svgId,
}: SvgChartProps) {
  const [hoverInfo, setHoverInfo] = useState<{ text: string; x: number; y: number } | null>(null);

  const colors = useMemo(() => {
    const base = COLOR_PALETTES[palette] || COLOR_PALETTES.fieldbase;
    if (customColor && /^#[0-9a-fA-F]{6}$/.test(customColor)) {
      return [customColor, ...base.filter((c) => c.toLowerCase() !== customColor.toLowerCase())];
    }
    return base;
  }, [palette, customColor]);

  const width = 680;
  const padL = 58;
  const padR = 24;
  const padT = 22;
  const padB = xLabel ? 62 : 46;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const isEmpty =
    chartType === 'scatter' ? scatterPoints.length === 0 : points.length === 0;

  const categories = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    points.forEach((p) => {
      if (!seen.has(p.label)) {
        seen.add(p.label);
        out.push(p.label);
      }
    });
    return out;
  }, [points]);

  if (isEmpty) {
    return (
      <div
        className="w-full flex items-center justify-center rounded border border-dashed border-[#cbc6bc] bg-[#faf9f5] text-xs text-[#5b6270]"
        style={{ height }}
      >
        No matching data points for this chart configuration.
      </div>
    );
  }

  return (
    <div className="w-full space-y-2 relative">
      <div className="w-full overflow-x-auto">
        <svg
          id={svgId}
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-auto block select-none"
          role="img"
          aria-label={`${chartType} chart`}
          onMouseLeave={() => setHoverInfo(null)}
        >
          {chartType === 'pie' ? (
            (() => {
              const totals = new Map<string, number>();
              points.forEach((p) => {
                totals.set(p.label, (totals.get(p.label) || 0) + Math.max(0, p.value));
              });
              const entries = Array.from(totals.entries());
              const grand = entries.reduce((a, b) => a + b[1], 0) || 1;
              const cx = width * 0.36;
              const cy = height * 0.5;
              const r = Math.min(cx - 28, height * 0.41);
              let angle = -Math.PI / 2;

              return (
                <g>
                  {entries.map(([lbl, val], idx) => {
                    const frac = val / grand;
                    const sliceAngle = frac * Math.PI * 2;
                    const end = angle + sliceAngle;
                    const x1 = cx + r * Math.cos(angle);
                    const y1 = cy + r * Math.sin(angle);
                    const x2 = cx + r * Math.cos(end);
                    const y2 = cy + r * Math.sin(end);
                    const largeArc = sliceAngle > Math.PI ? 1 : 0;
                    const mid = angle + sliceAngle / 2;
                    const color = colors[idx % colors.length];
                    const path =
                      entries.length === 1
                        ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r} Z`
                        : `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`;
                    const lx = cx + r * 0.65 * Math.cos(mid);
                    const ly = cy + r * 0.65 * Math.sin(mid);
                    angle = end;
                    return (
                      <g key={`${lbl}-${idx}`}>
                        <path
                          d={path}
                          fill={color}
                          stroke="#ffffff"
                          strokeWidth="2"
                          className="cursor-pointer transition-opacity hover:opacity-85"
                          onMouseMove={(e) => {
                            const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                            if (!rect) return;
                            setHoverInfo({
                              text: `${lbl}: ${fmtNum(val)} (${(frac * 100).toFixed(1)}%)`,
                              x: e.clientX - rect.left,
                              y: e.clientY - rect.top,
                            });
                          }}
                        />
                        {showValues && frac >= 0.07 && (
                          <text
                            x={lx}
                            y={ly}
                            textAnchor="middle"
                            dominantBaseline="middle"
                            fontSize="10"
                            fontWeight="600"
                            fill="#ffffff"
                            pointerEvents="none"
                          >
                            {(frac * 100).toFixed(0)}%
                          </text>
                        )}
                      </g>
                    );
                  })}
                  {/* Inner donut ring for clarity */}
                  <circle cx={cx} cy={cy} r={r * 0.4} fill="#ffffff" />
                  <text
                    x={cx}
                    y={cy - 4}
                    textAnchor="middle"
                    fontSize="10"
                    fill="#5b6270"
                  >
                    Total
                  </text>
                  <text
                    x={cx}
                    y={cy + 12}
                    textAnchor="middle"
                    fontSize="13"
                    fontWeight="700"
                    fill="#181c23"
                  >
                    {fmtNum(grand)}
                  </text>
                  {/* Side legend inside SVG for crisp export */}
                  {entries.slice(0, 9).map(([lbl, val], idx) => {
                    const frac = (val / grand) * 100;
                    const ly = 36 + idx * 24;
                    const lx = width * 0.66;
                    return (
                      <g key={`leg-${lbl}-${idx}`}>
                        <rect x={lx} y={ly - 7} width="10" height="10" rx="2" fill={colors[idx % colors.length]} />
                        <text x={lx + 16} y={ly + 1} fontSize="11" fill="#181c23">
                          {truncateLabel(lbl, 16)} ({fmtNum(val)} · {frac.toFixed(0)}%)
                        </text>
                      </g>
                    );
                  })}
                </g>
              );
            })()
          ) : chartType === 'scatter' ? (
            (() => {
              const xs = scatterPoints.map((p) => p.x);
              const ys = scatterPoints.map((p) => p.y);
              const minX = Math.min(...xs);
              const maxX = Math.max(...xs);
              const minY = Math.min(...ys);
              const maxY = Math.max(...ys);
              const spanX = maxX - minX || 1;
              const spanY = maxY - minY || 1;
              const ticks = 4;

              return (
                <g>
                  {Array.from({ length: ticks + 1 }).map((_, i) => {
                    const ty = padT + plotH - (i / ticks) * plotH;
                    const tv = minY + (i / ticks) * spanY;
                    const tx = padL + (i / ticks) * plotW;
                    const tvx = minX + (i / ticks) * spanX;
                    return (
                      <g key={i}>
                        <line x1={padL} y1={ty} x2={padL + plotW} y2={ty} stroke="#ebe8e0" strokeWidth="1" />
                        <text x={padL - 8} y={ty + 3} textAnchor="end" fontSize="10" fill="#5b6270">
                          {fmtNum(tv)}
                        </text>
                        <line x1={tx} y1={padT} x2={tx} y2={padT + plotH} stroke="#f3f1eb" strokeWidth="1" />
                        <text x={tx} y={padT + plotH + 16} textAnchor="middle" fontSize="10" fill="#5b6270">
                          {fmtNum(tvx)}
                        </text>
                      </g>
                    );
                  })}
                  <line x1={padL} y1={padT + plotH} x2={padL + plotW} y2={padT + plotH} stroke="#cbc6bc" />
                  <line x1={padL} y1={padT} x2={padL} y2={padT + plotH} stroke="#cbc6bc" />
                  {scatterPoints.map((pt, idx) => {
                    const sIdx = Math.max(0, seriesNames.indexOf(pt.group));
                    const cx = padL + ((pt.x - minX) / spanX) * plotW;
                    const cy = padT + plotH - ((pt.y - minY) / spanY) * plotH;
                    const color = colors[sIdx % colors.length];
                    return (
                      <circle
                        key={idx}
                        cx={cx}
                        cy={cy}
                        r={5}
                        fill={color}
                        fillOpacity={0.82}
                        stroke="#ffffff"
                        strokeWidth={1.2}
                        className="cursor-pointer"
                        onMouseMove={(e) => {
                          const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                          if (!rect) return;
                          setHoverInfo({
                            text: `${pt.group} · (${fmtNum(pt.x)}, ${fmtNum(pt.y)})`,
                            x: e.clientX - rect.left,
                            y: e.clientY - rect.top,
                          });
                        }}
                      />
                    );
                  })}
                  {yLabel && (
                    <text
                      x={15}
                      y={padT + plotH / 2}
                      textAnchor="middle"
                      fontSize="11"
                      fill="#5b6270"
                      transform={`rotate(-90 15 ${padT + plotH / 2})`}
                    >
                      {yLabel}
                    </text>
                  )}
                  {xLabel && (
                    <text x={padL + plotW / 2} y={height - 10} textAnchor="middle" fontSize="11" fill="#5b6270">
                      {xLabel}
                    </text>
                  )}
                </g>
              );
            })()
          ) : (
            (() => {
              const rawMax = Math.max(...points.map((p) => p.value), 0);
              const yMax = niceMax(rawMax);
              const ticks = 4;
              const lookup = new Map<string, number>();
              points.forEach((p) => lookup.set(`${p.label}|||${p.group}`, p.value));
              const slotW = plotW / Math.max(1, categories.length);
              const activeSeries = seriesNames.length ? seriesNames : ['Series 1'];
              const maxBarW = Math.min(48, (slotW * 0.72) / Math.max(1, activeSeries.length));
              const showEveryX = categories.length > 12 ? Math.ceil(categories.length / 10) : 1;

              return (
                <g>
                  {/* Gridlines & Y ticks */}
                  {Array.from({ length: ticks + 1 }).map((_, i) => {
                    const y = padT + plotH - (i / ticks) * plotH;
                    const v = (i / ticks) * yMax;
                    return (
                      <g key={i}>
                        <line x1={padL} y1={y} x2={padL + plotW} y2={y} stroke="#ebe8e0" strokeWidth="1" />
                        <text x={padL - 8} y={y + 3} textAnchor="end" fontSize="10" fill="#5b6270">
                          {fmtNum(v)}
                        </text>
                      </g>
                    );
                  })}
                  <line x1={padL} y1={padT + plotH} x2={padL + plotW} y2={padT + plotH} stroke="#cbc6bc" />
                  <line x1={padL} y1={padT} x2={padL} y2={padT + plotH} stroke="#cbc6bc" />

                  {chartType === 'bar' &&
                    categories.map((cat, ci) => {
                      const groupTotalW = maxBarW * activeSeries.length;
                      const startX = padL + ci * slotW + (slotW - groupTotalW) / 2;
                      return (
                        <g key={`cat-${cat}-${ci}`}>
                          {activeSeries.map((sn, si) => {
                            const val = lookup.get(`${cat}|||${sn}`) || 0;
                            const h = Math.max(0, (val / yMax) * plotH);
                            const x = startX + si * maxBarW;
                            const y = padT + plotH - h;
                            const color = colors[si % colors.length];
                            return (
                              <g key={`${cat}-${sn}`}>
                                <rect
                                  x={x + 1}
                                  y={y}
                                  width={Math.max(2, maxBarW - 2)}
                                  height={h}
                                  rx="2"
                                  fill={color}
                                  className="cursor-pointer transition-opacity hover:opacity-80"
                                  onMouseMove={(e) => {
                                    const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                                    if (!rect) return;
                                    setHoverInfo({
                                      text: `${cat}${activeSeries.length > 1 ? ` · ${sn}` : ''}: ${fmtNum(val)}`,
                                      x: e.clientX - rect.left,
                                      y: e.clientY - rect.top,
                                    });
                                  }}
                                />
                                {showValues && h > 10 && (
                                  <text
                                    x={x + maxBarW / 2}
                                    y={y - 4}
                                    textAnchor="middle"
                                    fontSize="9"
                                    fontWeight="600"
                                    fill="#181c23"
                                  >
                                    {fmtNum(val)}
                                  </text>
                                )}
                              </g>
                            );
                          })}
                        </g>
                      );
                    })}

                  {(chartType === 'line' || chartType === 'area') &&
                    activeSeries.map((sn, si) => {
                      const color = colors[si % colors.length];
                      const coords = categories.map((cat, ci) => {
                        const val = lookup.get(`${cat}|||${sn}`) || 0;
                        const x =
                          categories.length === 1
                            ? padL + plotW / 2
                            : padL + ci * slotW + slotW / 2;
                        const y = padT + plotH - (val / yMax) * plotH;
                        return { x, y, val, cat };
                      });
                      const linePath = coords
                        .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x} ${c.y}`)
                        .join(' ');
                      const areaPath =
                        coords.length > 0
                          ? `${linePath} L ${coords[coords.length - 1].x} ${padT + plotH} L ${coords[0].x} ${padT + plotH} Z`
                          : '';
                      return (
                        <g key={`series-${sn}`}>
                          {chartType === 'area' && (
                            <path d={areaPath} fill={color} fillOpacity={0.18} />
                          )}
                          <path
                            d={linePath}
                            fill="none"
                            stroke={color}
                            strokeWidth="2.2"
                            strokeLinejoin="round"
                            strokeLinecap="round"
                          />
                          {coords.map((c, idx) => (
                            <g key={idx}>
                              <circle
                                cx={c.x}
                                cy={c.y}
                                r={3.8}
                                fill={color}
                                stroke="#ffffff"
                                strokeWidth="1.5"
                                className="cursor-pointer"
                                onMouseMove={(e) => {
                                  const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                                  if (!rect) return;
                                  setHoverInfo({
                                    text: `${c.cat}${activeSeries.length > 1 ? ` · ${sn}` : ''}: ${fmtNum(c.val)}`,
                                    x: e.clientX - rect.left,
                                    y: e.clientY - rect.top,
                                  });
                                }}
                              />
                              {showValues && (
                                <text
                                  x={c.x}
                                  y={c.y - 8}
                                  textAnchor="middle"
                                  fontSize="9"
                                  fontWeight="600"
                                  fill="#181c23"
                                >
                                  {fmtNum(c.val)}
                                </text>
                              )}
                            </g>
                          ))}
                        </g>
                      );
                    })}

                  {/* X ticks */}
                  {categories.map((cat, ci) =>
                    ci % showEveryX === 0 ? (
                      <text
                        key={`xt-${cat}-${ci}`}
                        x={padL + ci * slotW + slotW / 2}
                        y={padT + plotH + 16}
                        textAnchor="middle"
                        fontSize="10"
                        fill="#5b6270"
                      >
                        {truncateLabel(cat, 11)}
                      </text>
                    ) : null
                  )}

                  {yLabel && (
                    <text
                      x={15}
                      y={padT + plotH / 2}
                      textAnchor="middle"
                      fontSize="11"
                      fill="#5b6270"
                      transform={`rotate(-90 15 ${padT + plotH / 2})`}
                    >
                      {yLabel}
                    </text>
                  )}
                  {xLabel && (
                    <text x={padL + plotW / 2} y={height - 10} textAnchor="middle" fontSize="11" fill="#5b6270">
                      {xLabel}
                    </text>
                  )}
                </g>
              );
            })()
          )}
        </svg>
      </div>

      {hoverInfo && (
        <div
          className="pointer-events-none absolute z-20 px-2.5 py-1 rounded bg-[#1c222d] text-white text-[11px] font-mono shadow-md whitespace-nowrap"
          style={{
            left: Math.min(Math.max(8, hoverInfo.x + 12), 460),
            top: Math.max(4, hoverInfo.y - 28),
          }}
        >
          {hoverInfo.text}
        </div>
      )}

      {showLegend && chartType !== 'pie' && seriesNames.length > 0 && (
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] text-[#5b6270]">
          {seriesNames.map((sn, idx) => (
            <span key={sn} className="inline-flex items-center gap-1.5">
              <span
                className="inline-block w-2.5 h-2.5 rounded-sm shrink-0"
                style={{ backgroundColor: colors[idx % colors.length] }}
              />
              <span className="font-mono">{sn}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
