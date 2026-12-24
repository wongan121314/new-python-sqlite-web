/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  LineChart,
  PieChart,
  AreaChart,
  ScatterChart,
  Plus,
  Trash2,
  Pin,
  PinOff,
  Download,
  Pencil,
  ShieldCheck,
  Code2,
  LayoutDashboard,
  SlidersHorizontal,
  AlertCircle,
} from 'lucide-react';
import { CellValue, TableObj } from './RecordModals';
import {
  ChartAgg,
  ChartPoint,
  ChartType,
  COLOR_PALETTES,
  ScatterPoint,
  SvgChart,
} from './SvgChart';
import { ActivityEntry } from './SettingsView';

export interface ChartFilterRule {
  field: string;
  op: 'eq' | 'neq' | 'contains' | 'gt' | 'lt' | 'is_not_empty';
  value: string;
}

export interface SavedChartConfig {
  id: string;
  title: string;
  mode: 'visual' | 'sql';
  sourceTable: string;
  chartType: ChartType;
  xField: string;
  yField: string;
  groupField: string;
  aggregation: ChartAgg;
  filters: ChartFilterRule[];
  xLabel: string;
  yLabel: string;
  colorPalette: string;
  customColor: string;
  showLegend: boolean;
  showValues: boolean;
  sqlQuery: string;
  transformScript: string;
  onDashboard: boolean;
  updatedAt: string;
}

export interface ChartPreset {
  tableName: string;
  xField?: string;
  yField?: string;
  groupField?: string;
  chartType?: ChartType;
  aggregation?: ChartAgg;
  nonce: number;
}

interface ChartsViewProps {
  tables: TableObj[];
  savedCharts: SavedChartConfig[];
  initialPreset: ChartPreset | null;
  readOnly: boolean;
  onSaveChart: (chart: Omit<SavedChartConfig, 'id' | 'updatedAt'>, existingId?: string) => void;
  onToggleDashboard: (id: string) => void;
  onDeleteChart: (id: string) => void;
  onLogActivity: (entry: Omit<ActivityEntry, 'timestamp'>) => void;
}

function applySafeTransformScript(
  points: ChartPoint[],
  script: string
): { points: ChartPoint[]; error: string | null } {
  if (!script.trim()) return { points, error: null };
  const lines = script.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('//'));
  if (lines.length > 20) {
    return { points, error: 'Transform script exceeds 20-line safety limit.' };
  }
  let out = points.map((p) => ({ ...p }));
  for (const line of lines) {
    let m = line.match(/^filter_(gt|lt|min|max)\(\s*(-?\d+(?:\.\d+)?)\s*\)\s*;?$/);
    if (m) {
      const op = m[1];
      const thresh = Number(m[2]);
      if (op === 'gt') out = out.filter((p) => p.value > thresh);
      else if (op === 'lt') out = out.filter((p) => p.value < thresh);
      else if (op === 'min') out = out.filter((p) => p.value >= thresh);
      else out = out.filter((p) => p.value <= thresh);
      continue;
    }
    m = line.match(/^scale\(\s*(-?\d+(?:\.\d+)?)\s*\)\s*;?$/);
    if (m) {
      const factor = Number(m[1]);
      out = out.map((p) => ({ ...p, value: p.value * factor }));
      continue;
    }
    m = line.match(/^round\(\s*(\d{1,2})\s*\)\s*;?$/);
    if (m) {
      const dec = Math.min(6, Number(m[1]));
      const mul = Math.pow(10, dec);
      out = out.map((p) => ({ ...p, value: Math.round(p.value * mul) / mul }));
      continue;
    }
    m = line.match(/^limit\(\s*(\d{1,3})\s*\)\s*;?$/);
    if (m) {
      const lim = Math.max(1, Math.min(250, Number(m[1])));
      out = out.slice(0, lim);
      continue;
    }
    m = line.match(/^sort\(\s*["'](asc|desc|label)["']\s*\)\s*;?$/);
    if (m) {
      const dir = m[1];
      if (dir === 'asc') out.sort((a, b) => a.value - b.value);
      else if (dir === 'desc') out.sort((a, b) => b.value - a.value);
      else out.sort((a, b) => a.label.localeCompare(b.label));
      continue;
    }
    m = line.match(/^label_prefix\(\s*["']([^"']{0,24})["']\s*\)\s*;?$/);
    if (m) {
      const prefix = m[1];
      out = out.map((p) => ({ ...p, label: prefix + p.label }));
      continue;
    }
    m = line.match(/^label_suffix\(\s*["']([^"']{0,24})["']\s*\)\s*;?$/);
    if (m) {
      const suffix = m[1];
      out = out.map((p) => ({ ...p, label: p.label + suffix }));
      continue;
    }
    return { points, error: `Disallowed line in chart transform sandbox: ${line.slice(0, 60)}` };
  }
  return { points: out, error: null };
}

function rowMatchesFilters(row: Record<string, CellValue>, filters: ChartFilterRule[]): boolean {
  for (const f of filters) {
    if (!f.field) continue;
    const raw = row[f.field];
    const str = raw === null || raw === undefined ? '' : String(raw);
    if (f.op === 'is_not_empty') {
      if (raw === null || str.trim() === '') return false;
    } else if (f.op === 'eq') {
      if (str !== f.value) return false;
    } else if (f.op === 'neq') {
      if (str === f.value) return false;
    } else if (f.op === 'contains') {
      if (!str.toLowerCase().includes(f.value.toLowerCase())) return false;
    } else if (f.op === 'gt') {
      if (!(Number(str) > Number(f.value))) return false;
    } else if (f.op === 'lt') {
      if (!(Number(str) < Number(f.value))) return false;
    }
  }
  return true;
}

function computeChartData(
  cfg: Omit<SavedChartConfig, 'id' | 'updatedAt'>,
  tables: TableObj[]
): { points: ChartPoint[]; scatterPoints: ScatterPoint[]; seriesNames: string[]; error: string | null } {
  if (cfg.mode === 'sql') {
    const raw = cfg.sqlQuery.trim();
    if (!raw) return { points: [], scatterPoints: [], seriesNames: [], error: 'Enter a read-only SELECT query.' };
    if (/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|LOAD_EXTENSION|VACUUM)\b/i.test(raw)) {
      return { points: [], scatterPoints: [], seriesNames: [], error: 'Custom chart SQL must be strictly read-only (SELECT only).' };
    }
    const m = raw.match(/SELECT\s+(.+?)\s+FROM\s+["'`]?([A-Za-z0-9_]+)["'`]?(?:\s+LIMIT\s+(\d+))?/i);
    if (!m) {
      return {
        points: [],
        scatterPoints: [],
        seriesNames: [],
        error: 'Use a read-only query like: SELECT status, hours FROM tasks LIMIT 50 (full SQL runs in Python Flask server).',
      };
    }
    const tbl = tables.find((t) => t.name.toLowerCase() === m[2].toLowerCase());
    if (!tbl) {
      return { points: [], scatterPoints: [], seriesNames: [], error: `Table or view "${m[2]}" not found.` };
    }
    const limit = Math.min(250, m[3] ? Math.max(1, Number(m[3])) : 100);
    const cols = m[1]
      .split(',')
      .map((s) => s.trim().replace(/^["'`]|["'`]$/g, ''))
      .filter(Boolean);
    if (cols.length < 2) {
      return { points: [], scatterPoints: [], seriesNames: [], error: 'Return at least 2 columns: label, value [, group].' };
    }
    const lblCol = cols[0];
    const valCol = cols[1];
    const grpCol = cols[2];
    const rawPts: ChartPoint[] = tbl.rows.slice(0, limit).map((r) => ({
      label: r[lblCol] === null || r[lblCol] === undefined ? '(NULL)' : String(r[lblCol]),
      value: Number.isFinite(Number(r[valCol])) ? Number(r[valCol]) : 0,
      group: grpCol && r[grpCol] !== null && r[grpCol] !== undefined ? String(r[grpCol]) : valCol,
    }));
    const tx = applySafeTransformScript(rawPts, cfg.transformScript);
    if (tx.error) return { points: [], scatterPoints: [], seriesNames: [], error: tx.error };
    const sn = Array.from(new Set(tx.points.map((p) => p.group))).sort();
    return { points: tx.points, scatterPoints: [], seriesNames: sn.length ? sn : [valCol], error: null };
  }

  const tbl = tables.find((t) => t.name === cfg.sourceTable);
  if (!tbl) return { points: [], scatterPoints: [], seriesNames: [], error: 'Select a valid table or view.' };
  if (!cfg.xField) return { points: [], scatterPoints: [], seriesNames: [], error: 'Select an X-axis field.' };

  const filtered = tbl.rows.filter((r) => rowMatchesFilters(r, cfg.filters));

  if (cfg.chartType === 'scatter') {
    if (!cfg.yField) return { points: [], scatterPoints: [], seriesNames: [], error: 'Select a Y-axis value field for scatter plots.' };
    const scatter: ScatterPoint[] = [];
    filtered.slice(0, 250).forEach((r) => {
      const xv = Number(r[cfg.xField]);
      const yv = Number(r[cfg.yField]);
      if (!Number.isFinite(xv) || !Number.isFinite(yv)) return;
      const grp = cfg.groupField && r[cfg.groupField] !== null && r[cfg.groupField] !== undefined
        ? String(r[cfg.groupField])
        : cfg.yField;
      scatter.push({ x: xv, y: yv, label: `${xv}, ${yv}`, group: grp });
    });
    const sn = Array.from(new Set(scatter.map((p) => p.group))).sort();
    return { points: [], scatterPoints: scatter, seriesNames: sn.length ? sn : [cfg.yField], error: null };
  }

  if (cfg.aggregation !== 'count' && !cfg.yField) {
    return { points: [], scatterPoints: [], seriesNames: [], error: `Select a numeric value column for ${cfg.aggregation.toUpperCase()}.` };
  }

  const buckets = new Map<string, { label: string; group: string; values: number[]; count: number }>();
  filtered.forEach((r) => {
    const xRaw = r[cfg.xField];
    const lbl = xRaw === null || xRaw === undefined || String(xRaw) === '' ? '(NULL)' : String(xRaw);
    const defaultSeries = cfg.aggregation === 'count' ? 'Count' : cfg.yField;
    const gRaw = cfg.groupField ? r[cfg.groupField] : null;
    const grp = cfg.groupField ? (gRaw === null || gRaw === undefined || String(gRaw) === '' ? '(NULL)' : String(gRaw)) : defaultSeries;
    const key = `${lbl}|||${grp}`;
    const bucket = buckets.get(key) || { label: lbl, group: grp, values: [], count: 0 };
    bucket.count += 1;
    if (cfg.yField) {
      const num = Number(r[cfg.yField]);
      if (Number.isFinite(num)) bucket.values.push(num);
    }
    buckets.set(key, bucket);
  });

  const points: ChartPoint[] = Array.from(buckets.values()).map((b) => {
    let val = 0;
    if (cfg.aggregation === 'count') val = b.count;
    else if (b.values.length > 0) {
      if (cfg.aggregation === 'sum') val = b.values.reduce((a, c) => a + c, 0);
      else if (cfg.aggregation === 'avg') val = b.values.reduce((a, c) => a + c, 0) / b.values.length;
      else if (cfg.aggregation === 'min') val = Math.min(...b.values);
      else if (cfg.aggregation === 'max') val = Math.max(...b.values);
    }
    return { label: b.label, value: Math.round(val * 1000) / 1000, group: b.group };
  });

  points.sort((a, b) => a.label.localeCompare(b.label));
  const tx = applySafeTransformScript(points, cfg.transformScript);
  if (tx.error) return { points: [], scatterPoints: [], seriesNames: [], error: tx.error };
  const sn = Array.from(new Set(tx.points.map((p) => p.group))).sort();
  return { points: tx.points, scatterPoints: [], seriesNames: sn.length ? sn : ['Count'], error: null };
}

function downloadSvgElement(svgId: string, title: string) {
  const el = document.getElementById(svgId);
  if (!el) return;
  const xml = new XMLSerializer().serializeToString(el);
  const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${(title || 'chart').replace(/[^a-z0-9_-]+/gi, '_').toLowerCase()}.svg`;
  a.click();
  URL.revokeObjectURL(url);
}

const CHART_TYPE_OPTIONS: Array<{ key: ChartType; label: string; Icon: React.ComponentType<{ className?: string }> }> = [
  { key: 'bar', label: 'Bar', Icon: BarChart3 },
  { key: 'line', label: 'Line', Icon: LineChart },
  { key: 'pie', label: 'Pie', Icon: PieChart },
  { key: 'area', label: 'Area', Icon: AreaChart },
  { key: 'scatter', label: 'Scatter', Icon: ScatterChart },
];

export function ChartsView({
  tables,
  savedCharts,
  initialPreset,
  readOnly,
  onSaveChart,
  onToggleDashboard,
  onDeleteChart,
  onLogActivity,
}: ChartsViewProps) {
  const [subTab, setSubTab] = useState<'builder' | 'dashboard'>('builder');
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [authorizedSql, setAuthorizedSql] = useState(false);

  const defaultTable = tables.find((t) => t.kind === 'table') || tables[0];
  const [title, setTitle] = useState('Records by Category');
  const [mode, setMode] = useState<'visual' | 'sql'>('visual');
  const [sourceTable, setSourceTable] = useState(defaultTable?.name || '');
  const [chartType, setChartType] = useState<ChartType>('bar');
  const [xField, setXField] = useState(() => {
    const preferred = defaultTable?.columns.find((c) => ['status', 'sector', 'role', 'priority'].includes(c.name.toLowerCase()));
    return preferred?.name || defaultTable?.columns[1]?.name || defaultTable?.columns[0]?.name || '';
  });
  const [yField, setYField] = useState('');
  const [groupField, setGroupField] = useState('');
  const [aggregation, setAggregation] = useState<ChartAgg>('count');
  const [filters, setFilters] = useState<ChartFilterRule[]>([]);
  const [xLabel, setXLabel] = useState('');
  const [yLabel, setYLabel] = useState('');
  const [colorPalette, setColorPalette] = useState('fieldbase');
  const [customColor, setCustomColor] = useState('#2c4c86');
  const [showLegend, setShowLegend] = useState(true);
  const [showValues, setShowValues] = useState(true);
  const [sqlQuery, setSqlQuery] = useState('SELECT status, id FROM tasks LIMIT 50');
  const [transformScript, setTransformScript] = useState('');
  const [showScriptPanel, setShowScriptPanel] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!initialPreset) return;
    const tbl = tables.find((t) => t.name === initialPreset.tableName);
    if (!tbl) return;
    setSubTab('builder');
    setEditingId(undefined);
    setMode('visual');
    setSourceTable(tbl.name);
    setChartType(initialPreset.chartType || 'bar');
    setXField(initialPreset.xField || tbl.columns[0]?.name || '');
    setYField(initialPreset.yField || '');
    setGroupField(initialPreset.groupField || '');
    setAggregation(initialPreset.aggregation || (initialPreset.yField ? 'sum' : 'count'));
    setFilters([]);
    setTitle(`${tbl.name} visualization`);
    setXLabel('');
    setYLabel('');
  }, [initialPreset, tables]);

  const activeSourceObj = useMemo(
    () => tables.find((t) => t.name === sourceTable) || defaultTable,
    [tables, sourceTable, defaultTable]
  );

  const numericCols = useMemo(
    () => (activeSourceObj?.columns || []).filter((c) => c.affinity === 'INTEGER' || c.affinity === 'REAL' || c.affinity === 'NUMERIC'),
    [activeSourceObj]
  );

  const draftConfig: Omit<SavedChartConfig, 'id' | 'updatedAt'> = useMemo(
    () => ({
      title: title.trim() || 'Untitled Chart',
      mode,
      sourceTable,
      chartType,
      xField,
      yField,
      groupField,
      aggregation,
      filters,
      xLabel: xLabel || (mode === 'visual' ? xField : ''),
      yLabel: yLabel || (aggregation === 'count' ? 'Count' : `${aggregation.toUpperCase()}(${yField})`),
      colorPalette,
      customColor,
      showLegend,
      showValues,
      sqlQuery,
      transformScript,
      onDashboard: false,
    }),
    [title, mode, sourceTable, chartType, xField, yField, groupField, aggregation, filters, xLabel, yLabel, colorPalette, customColor, showLegend, showValues, sqlQuery, transformScript]
  );

  const preview = useMemo(() => {
    if (mode === 'sql' && !authorizedSql) {
      return {
        points: [],
        scatterPoints: [],
        seriesNames: [],
        error: 'Enable "Authorized Staff Mode" to preview Custom SQL charts.',
      };
    }
    return computeChartData(draftConfig, tables);
  }, [draftConfig, tables, mode, authorizedSql]);

  const loadForEdit = (ch: SavedChartConfig) => {
    setEditingId(ch.id);
    setTitle(ch.title);
    setMode(ch.mode);
    setSourceTable(ch.sourceTable);
    setChartType(ch.chartType);
    setXField(ch.xField);
    setYField(ch.yField);
    setGroupField(ch.groupField);
    setAggregation(ch.aggregation);
    setFilters(ch.filters || []);
    setXLabel(ch.xLabel);
    setYLabel(ch.yLabel);
    setColorPalette(ch.colorPalette || 'fieldbase');
    setCustomColor(ch.customColor || '#2c4c86');
    setShowLegend(ch.showLegend);
    setShowValues(ch.showValues);
    setSqlQuery(ch.sqlQuery || '');
    setTransformScript(ch.transformScript || '');
    if (ch.transformScript) setShowScriptPanel(true);
    setSubTab('builder');
  };

  const handleSave = (pinToDashboard: boolean) => {
    if (readOnly) return;
    if (preview.error) {
      setStatusMsg(preview.error);
      return;
    }
    onSaveChart({ ...draftConfig, onDashboard: pinToDashboard }, editingId);
    if (mode === 'sql') {
      onLogActivity({
        action: 'chart_sql_save',
        status: 'ok',
        detail: `Saved SQL chart "${draftConfig.title}": ${sqlQuery.slice(0, 120)}`,
        rowCount: preview.points.length,
      });
    }
    setStatusMsg(pinToDashboard ? `Saved "${draftConfig.title}" and added it to Dashboard.` : `Saved "${draftConfig.title}".`);
    setEditingId(undefined);
    if (pinToDashboard) setSubTab('dashboard');
  };

  const dashboardCharts = savedCharts.filter((c) => c.onDashboard);
  const libraryCharts = savedCharts.filter((c) => !c.onDashboard);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Charts &amp; Dashboard</h1>
          <p className="text-xs text-[#5b6270] mt-0.5">
            Build interactive bar, line, pie, area, and scatter charts visually — or use read-only Custom SQL and safe transform scripts.
          </p>
        </div>
        <div className="flex gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => setSubTab('builder')}
            className={`px-3 py-1.5 rounded border font-medium inline-flex items-center gap-1.5 cursor-pointer ${
              subTab === 'builder'
                ? 'bg-[#2c4c86] border-[#2c4c86] text-white'
                : 'bg-white border-[#cbc6bc] hover:bg-[#f0eee8]'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Chart Builder
          </button>
          <button
            type="button"
            onClick={() => setSubTab('dashboard')}
            className={`px-3 py-1.5 rounded border font-medium inline-flex items-center gap-1.5 cursor-pointer ${
              subTab === 'dashboard'
                ? 'bg-[#2c4c86] border-[#2c4c86] text-white'
                : 'bg-white border-[#cbc6bc] hover:bg-[#f0eee8]'
            }`}
          >
            <LayoutDashboard className="w-3.5 h-3.5" />
            Dashboard ({dashboardCharts.length})
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="px-3.5 py-2 rounded bg-[#e6f4f2] border border-[#b7dbd6] text-[#1d6b66] text-xs font-medium">
          {statusMsg}
        </div>
      )}

      {subTab === 'builder' && (
        <div className="grid xl:grid-cols-[430px_1fr] gap-4 items-start">
          {/* Controls */}
          <div className="bg-white border border-[#e1ded7] rounded-md p-4 space-y-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-sm">
                {editingId ? 'Edit Chart' : 'New Chart'}
              </span>
              <div className="inline-flex rounded border border-[#cbc6bc] overflow-hidden">
                <button
                  type="button"
                  onClick={() => setMode('visual')}
                  className={`px-2.5 py-1 cursor-pointer ${mode === 'visual' ? 'bg-[#eaf0fa] text-[#2c4c86] font-semibold' : 'bg-white'}`}
                >
                  Visual
                </button>
                <button
                  type="button"
                  onClick={() => setMode('sql')}
                  className={`px-2.5 py-1 border-l border-[#cbc6bc] cursor-pointer ${mode === 'sql' ? 'bg-[#eaf0fa] text-[#2c4c86] font-semibold' : 'bg-white'}`}
                >
                  Custom SQL
                </button>
              </div>
            </div>

            <div>
              <label className="block font-semibold text-[#5b6270] mb-1">Chart Title</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Tasks by Status"
                className="w-full px-2.5 py-1.5 border border-[#cbc6bc] rounded"
              />
            </div>

            <div>
              <label className="block font-semibold text-[#5b6270] mb-1">Chart Type</label>
              <div className="grid grid-cols-5 gap-1.5">
                {CHART_TYPE_OPTIONS.map(({ key, label, Icon }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setChartType(key)}
                    className={`flex flex-col items-center gap-1 py-2 px-1 rounded border text-[11px] cursor-pointer ${
                      chartType === key
                        ? 'bg-[#eaf0fa] border-[#2c4c86] text-[#2c4c86] font-semibold'
                        : 'bg-white border-[#cbc6bc] hover:bg-[#f0eee8]'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {mode === 'visual' ? (
              <>
                <div>
                  <label className="block font-semibold text-[#5b6270] mb-1">1. Table or View</label>
                  <select
                    value={sourceTable}
                    onChange={(e) => {
                      const nextName = e.target.value;
                      setSourceTable(nextName);
                      const t = tables.find((x) => x.name === nextName);
                      setXField(t?.columns[1]?.name || t?.columns[0]?.name || '');
                      setYField('');
                      setGroupField('');
                      setFilters([]);
                    }}
                    className="w-full px-2.5 py-1.5 border border-[#cbc6bc] rounded bg-white font-mono"
                  >
                    {tables.map((t) => (
                      <option key={t.name} value={t.name}>
                        {t.name} {t.kind === 'view' ? '(view)' : `(${t.rows.length} rows)`}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block font-semibold text-[#5b6270] mb-1">X-Axis / Category</label>
                    <select
                      value={xField}
                      onChange={(e) => setXField(e.target.value)}
                      className="w-full px-2 py-1.5 border border-[#cbc6bc] rounded bg-white font-mono"
                    >
                      {(activeSourceObj?.columns || []).map((c) => (
                        <option key={c.name} value={c.name}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-[#5b6270] mb-1">Aggregation</label>
                    <select
                      value={aggregation}
                      onChange={(e) => setAggregation(e.target.value as ChartAgg)}
                      disabled={chartType === 'scatter'}
                      className="w-full px-2 py-1.5 border border-[#cbc6bc] rounded bg-white disabled:bg-[#f0eee8]"
                    >
                      <option value="count">Count</option>
                      <option value="sum">Sum</option>
                      <option value="avg">Average</option>
                      <option value="min">Min</option>
                      <option value="max">Max</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-[#5b6270] mb-1">Values (Y-Axis)</label>
                    <select
                      value={yField}
                      onChange={(e) => setYField(e.target.value)}
                      className="w-full px-2 py-1.5 border border-[#cbc6bc] rounded bg-white font-mono"
                    >
                      <option value="">{aggregation === 'count' && chartType !== 'scatter' ? '(Count rows)' : '— select column —'}</option>
                      {(numericCols.length ? numericCols : activeSourceObj?.columns || []).map((c) => (
                        <option key={c.name} value={c.name}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-[#5b6270] mb-1">Group / Series</label>
                    <select
                      value={groupField}
                      onChange={(e) => setGroupField(e.target.value)}
                      className="w-full px-2 py-1.5 border border-[#cbc6bc] rounded bg-white font-mono"
                    >
                      <option value="">(None)</option>
                      {(activeSourceObj?.columns || []).map((c) => (
                        <option key={c.name} value={c.name}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="space-y-1.5 pt-2 border-t border-[#e1ded7]">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#5b6270]">Filters ({filters.length})</span>
                    <button
                      type="button"
                      onClick={() =>
                        setFilters((prev) => [
                          ...prev,
                          { field: activeSourceObj?.columns[0]?.name || '', op: 'eq', value: '' },
                        ])
                      }
                      className="text-[#2c4c86] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" /> Add filter
                    </button>
                  </div>
                  {filters.map((f, idx) => (
                    <div key={idx} className="grid grid-cols-[1fr_92px_1fr_auto] gap-1 items-center">
                      <select
                        value={f.field}
                        onChange={(e) =>
                          setFilters((prev) => prev.map((x, i) => (i === idx ? { ...x, field: e.target.value } : x)))
                        }
                        className="px-1.5 py-1 border border-[#cbc6bc] rounded bg-white font-mono text-[11px]"
                      >
                        {(activeSourceObj?.columns || []).map((c) => (
                          <option key={c.name} value={c.name}>{c.name}</option>
                        ))}
                      </select>
                      <select
                        value={f.op}
                        onChange={(e) =>
                          setFilters((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, op: e.target.value as ChartFilterRule['op'] } : x))
                          )
                        }
                        className="px-1.5 py-1 border border-[#cbc6bc] rounded bg-white text-[11px]"
                      >
                        <option value="eq">=</option>
                        <option value="neq">!=</option>
                        <option value="contains">contains</option>
                        <option value="gt">&gt;</option>
                        <option value="lt">&lt;</option>
                        <option value="is_not_empty">not empty</option>
                      </select>
                      {f.op !== 'is_not_empty' ? (
                        <input
                          type="text"
                          value={f.value}
                          onChange={(e) =>
                            setFilters((prev) => prev.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x)))
                          }
                          placeholder="value"
                          className="px-1.5 py-1 border border-[#cbc6bc] rounded text-[11px]"
                        />
                      ) : (
                        <span className="text-[11px] text-[#8f96a3] italic px-1">—</span>
                      )}
                      <button
                        type="button"
                        onClick={() => setFilters((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-1 text-[#9e2f2f] hover:bg-[#fbeaea] rounded cursor-pointer"
                        aria-label="Remove filter"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="space-y-2 p-2.5 rounded border border-[#e1ded7] bg-[#faf9f5]">
                <label className="inline-flex items-center gap-2 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={authorizedSql}
                    onChange={(e) => setAuthorizedSql(e.target.checked)}
                  />
                  <ShieldCheck className="w-3.5 h-3.5 text-[#2c4c86]" />
                  Authorized Staff Mode (read-only SQL)
                </label>
                <textarea
                  value={sqlQuery}
                  onChange={(e) => setSqlQuery(e.target.value)}
                  rows={4}
                  disabled={!authorizedSql}
                  className="w-full px-2.5 py-1.5 border border-[#cbc6bc] rounded font-mono text-xs bg-white disabled:bg-[#f0eee8]"
                  placeholder="SELECT status, hours FROM tasks LIMIT 50"
                />
                <p className="text-[11px] text-[#5b6270]">
                  Only read-only SELECT queries are permitted. Return <code className="font-mono">label, value[, group]</code>.
                </p>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5 pt-2 border-t border-[#e1ded7]">
              <div>
                <label className="block font-semibold text-[#5b6270] mb-1">X-Axis Label</label>
                <input
                  type="text"
                  value={xLabel}
                  onChange={(e) => setXLabel(e.target.value)}
                  placeholder={xField || 'Category'}
                  className="w-full px-2 py-1 border border-[#cbc6bc] rounded"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#5b6270] mb-1">Y-Axis Label</label>
                <input
                  type="text"
                  value={yLabel}
                  onChange={(e) => setYLabel(e.target.value)}
                  placeholder={aggregation === 'count' ? 'Count' : yField}
                  className="w-full px-2 py-1 border border-[#cbc6bc] rounded"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#5b6270] mb-1">Color Palette</label>
                <select
                  value={colorPalette}
                  onChange={(e) => setColorPalette(e.target.value)}
                  className="w-full px-2 py-1 border border-[#cbc6bc] rounded bg-white"
                >
                  {Object.keys(COLOR_PALETTES).map((p) => (
                    <option key={p} value={p}>{p.charAt(0).toUpperCase() + p.slice(1)}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[#5b6270] mb-1">Primary Color</label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="color"
                    value={customColor}
                    onChange={(e) => setCustomColor(e.target.value)}
                    className="h-7 w-10 border border-[#cbc6bc] rounded cursor-pointer"
                  />
                  <span className="font-mono text-[11px] text-[#5b6270]">{customColor}</span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-4 text-xs">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={showLegend} onChange={(e) => setShowLegend(e.target.checked)} />
                Show legend
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={showValues} onChange={(e) => setShowValues(e.target.checked)} />
                Show values
              </label>
            </div>

            <div className="pt-2 border-t border-[#e1ded7]">
              <button
                type="button"
                onClick={() => setShowScriptPanel((s) => !s)}
                className="inline-flex items-center gap-1.5 text-[#2c4c86] font-medium hover:underline cursor-pointer"
              >
                <Code2 className="w-3.5 h-3.5" />
                {showScriptPanel ? 'Hide Safe Transform Script' : 'Optional: Safe Transform Script'}
              </button>
              {showScriptPanel && (
                <div className="mt-2 space-y-1">
                  <textarea
                    value={transformScript}
                    onChange={(e) => setTransformScript(e.target.value)}
                    rows={3}
                    placeholder={'// Examples:\nsort("desc")\nlimit(8)\nround(1)'}
                    className="w-full px-2.5 py-1.5 border border-[#cbc6bc] rounded font-mono text-[11px]"
                  />
                  <p className="text-[10.5px] text-[#5b6270]">
                    Allowed: <code className="font-mono">filter_gt/lt/min/max(n)</code>, <code className="font-mono">scale(n)</code>, <code className="font-mono">round(n)</code>, <code className="font-mono">sort(&quot;asc&quot;|&quot;desc&quot;|&quot;label&quot;)</code>, <code className="font-mono">limit(n)</code>, <code className="font-mono">label_prefix(&quot;...&quot;)</code>, <code className="font-mono">label_suffix(&quot;...&quot;)</code>.
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Live Preview */}
          <div className="bg-white border border-[#e1ded7] rounded-md p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold">{draftConfig.title}</h2>
                <p className="text-[11px] text-[#5b6270] font-mono">
                  {mode === 'sql' ? 'Custom SQL (read-only)' : `${sourceTable} · ${aggregation.toUpperCase()}`} · {chartType.toUpperCase()}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => downloadSvgElement('fb-chart-preview-svg', draftConfig.title)}
                  className="px-2.5 py-1.5 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  SVG
                </button>
                {!readOnly && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleSave(false)}
                      className="px-2.5 py-1.5 rounded border border-[#2c4c86] text-[#2c4c86] bg-white hover:bg-[#eaf0fa] font-medium cursor-pointer"
                    >
                      Save Chart
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSave(true)}
                      className="px-3 py-1.5 rounded bg-[#1d6b66] hover:bg-[#165450] text-white font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Pin className="w-3.5 h-3.5" />
                      Save to Dashboard
                    </button>
                  </>
                )}
              </div>
            </div>

            {preview.error ? (
              <div className="px-3 py-2.5 rounded bg-[#fbeaea] border border-[#d6a4a4] text-[#9e2f2f] text-xs flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{preview.error}</span>
              </div>
            ) : (
              <SvgChart
                svgId="fb-chart-preview-svg"
                chartType={chartType}
                points={preview.points}
                scatterPoints={preview.scatterPoints}
                seriesNames={preview.seriesNames}
                xLabel={draftConfig.xLabel}
                yLabel={draftConfig.yLabel}
                palette={colorPalette}
                customColor={customColor}
                showLegend={showLegend}
                showValues={showValues}
                height={330}
              />
            )}
          </div>
        </div>
      )}

      {subTab === 'dashboard' && (
        <div className="space-y-4">
          {dashboardCharts.length === 0 ? (
            <div className="bg-white border border-dashed border-[#cbc6bc] rounded-md py-10 px-4 text-center text-xs text-[#5b6270] space-y-2">
              <p className="font-medium text-[#181c23]">No charts pinned to your dashboard yet.</p>
              <button
                type="button"
                onClick={() => setSubTab('builder')}
                className="px-3 py-1.5 rounded bg-[#2c4c86] text-white font-medium cursor-pointer"
              >
                Open Chart Builder
              </button>
            </div>
          ) : (
            <div className="grid lg:grid-cols-2 gap-4">
              {dashboardCharts.map((ch) => {
                const data = computeChartData(ch, tables);
                return (
                  <article key={ch.id} className="bg-white border border-[#e1ded7] rounded-md p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold">{ch.title}</h3>
                        <p className="text-[11px] font-mono text-[#5b6270]">
                          {ch.mode === 'sql' ? 'Custom SQL' : ch.sourceTable} · {ch.chartType}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 text-xs">
                        <button
                          type="button"
                          onClick={() => loadForEdit(ch)}
                          className="p-1.5 rounded border border-[#cbc6bc] hover:bg-[#f0eee8] cursor-pointer"
                          title="Edit chart"
                          aria-label={`Edit ${ch.title}`}
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        {!readOnly && (
                          <>
                            <button
                              type="button"
                              onClick={() => onToggleDashboard(ch.id)}
                              className="p-1.5 rounded border border-[#cbc6bc] hover:bg-[#f0eee8] cursor-pointer"
                              title="Unpin from dashboard"
                              aria-label={`Unpin ${ch.title}`}
                            >
                              <PinOff className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteChart(ch.id)}
                              className="p-1.5 rounded border border-[#d6a4a4] text-[#9e2f2f] hover:bg-[#fbeaea] cursor-pointer"
                              title="Delete chart"
                              aria-label={`Delete ${ch.title}`}
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                    <SvgChart
                      chartType={ch.chartType}
                      points={data.points}
                      scatterPoints={data.scatterPoints}
                      seriesNames={data.seriesNames}
                      xLabel={ch.xLabel}
                      yLabel={ch.yLabel}
                      palette={ch.colorPalette}
                      customColor={ch.customColor}
                      showLegend={ch.showLegend}
                      showValues={ch.showValues}
                      height={240}
                    />
                  </article>
                );
              })}
            </div>
          )}

          {libraryCharts.length > 0 && (
            <div className="bg-white border border-[#e1ded7] rounded-md p-4 space-y-2 text-xs">
              <h2 className="text-sm font-semibold">Saved Charts (not pinned)</h2>
              <div className="divide-y divide-[#e1ded7]">
                {libraryCharts.map((ch) => (
                  <div key={ch.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold">{ch.title}</span>{' '}
                      <span className="font-mono text-[#5b6270]">({ch.sourceTable || 'SQL'} · {ch.chartType})</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => loadForEdit(ch)}
                        className="px-2 py-1 rounded border border-[#cbc6bc] hover:bg-[#f0eee8] cursor-pointer"
                      >
                        Edit
                      </button>
                      {!readOnly && (
                        <>
                          <button
                            type="button"
                            onClick={() => onToggleDashboard(ch.id)}
                            className="px-2 py-1 rounded border border-[#1d6b66] text-[#1d6b66] hover:bg-[#e6f4f2] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Pin className="w-3 h-3" /> Pin
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteChart(ch.id)}
                            className="px-2 py-1 rounded border border-[#d6a4a4] text-[#9e2f2f] hover:bg-[#fbeaea] cursor-pointer"
                          >
                            Delete
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
