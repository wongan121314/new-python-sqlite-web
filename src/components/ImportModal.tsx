/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { Upload, X, CheckCircle2, AlertCircle } from 'lucide-react';
import { CellValue, TableObj } from './RecordModals';

interface ImportModalProps {
  table: TableObj;
  onImport: (rows: Record<string, CellValue>[], sourceFormat: 'csv' | 'json') => void;
  onClose: () => void;
}

function parseCsvRows(text: string): { headers: string[]; rows: string[][] } {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter((l) => l.length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };
  const splitLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out;
  };
  const headers = splitLine(lines[0]).map((h, i) => h.trim() || `column_${i + 1}`);
  const rows = lines.slice(1).map(splitLine);
  return { headers, rows };
}

export function ImportModal({ table, onImport, onClose }: ImportModalProps) {
  const [format, setFormat] = useState<'csv' | 'json'>('csv');
  const [headers, setHeaders] = useState<string[]>([]);
  const [rawRecords, setRawRecords] = useState<Record<string, unknown>[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [validationReport, setValidationReport] = useState<{
    validRows: Record<string, CellValue>[];
    errors: string[];
  } | null>(null);

  const writableCols = table.columns.filter((c) => !c.is_auto_pk && c.affinity !== 'BLOB');

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    setValidationReport(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      if (file.name.toLowerCase().endsWith('.json') || format === 'json') {
        setFormat('json');
        const parsed = JSON.parse(text);
        const list = Array.isArray(parsed)
          ? parsed
          : parsed && Array.isArray(parsed.records)
            ? parsed.records
            : null;
        if (!list) {
          setError('JSON must be an array of objects or a Fieldbase export object containing "records".');
          return;
        }
        const keySet = new Set<string>();
        list.slice(0, 100).forEach((item: unknown) => {
          if (item && typeof item === 'object') {
            Object.keys(item as Record<string, unknown>).forEach((k) => keySet.add(k));
          }
        });
        const keys = Array.from(keySet);
        setHeaders(keys);
        setRawRecords(list.filter((r: unknown): r is Record<string, unknown> => typeof r === 'object' && r !== null));
        const auto: Record<string, string> = {};
        keys.forEach((k) => {
          const hit = writableCols.find((c) => c.name.toLowerCase() === k.toLowerCase());
          if (hit) auto[k] = hit.name;
        });
        setMapping(auto);
      } else {
        setFormat('csv');
        const { headers: hdrs, rows } = parseCsvRows(text);
        if (hdrs.length === 0) {
          setError('CSV file appears empty.');
          return;
        }
        setHeaders(hdrs);
        setRawRecords(
          rows.map((r) => {
            const rec: Record<string, unknown> = {};
            hdrs.forEach((h, i) => {
              rec[h] = r[i] ?? '';
            });
            return rec;
          })
        );
        const auto: Record<string, string> = {};
        hdrs.forEach((h) => {
          const hit = writableCols.find((c) => c.name.toLowerCase() === h.toLowerCase());
          if (hit) auto[h] = hit.name;
        });
        setMapping(auto);
      }
    } catch (err) {
      setError(`Could not parse file: ${err instanceof Error ? err.message : 'invalid format'}`);
    }
  };

  const runValidation = () => {
    const errors: string[] = [];
    const validRows: Record<string, CellValue>[] = [];
    const activeEntries = Object.entries(mapping).filter(([, target]) => target);
    if (activeEntries.length === 0) {
      setError('Map at least one source column to a target table column.');
      return;
    }
    setError(null);
    rawRecords.forEach((src, idx) => {
      const rowNum = idx + 1;
      const out: Record<string, CellValue> = {};
      table.columns.forEach((c) => {
        if (c.is_auto_pk) {
          out[c.name] = null;
        } else {
          out[c.name] = null;
        }
      });
      let bad = false;
      activeEntries.forEach(([srcKey, targetCol]) => {
        const colMeta = table.columns.find((c) => c.name === targetCol);
        if (!colMeta) return;
        const raw = src[srcKey];
        if (raw === null || raw === undefined || raw === '') {
          if (colMeta.notnull && colMeta.default_value === null && !colMeta.is_auto_pk) {
            errors.push(`Row ${rowNum}: required column "${targetCol}" is empty.`);
            bad = true;
          }
          out[targetCol] = null;
          return;
        }
        if (colMeta.affinity === 'INTEGER') {
          const n = Number(String(raw).trim());
          if (!Number.isInteger(n)) {
            errors.push(`Row ${rowNum}: "${targetCol}" expects an integer (got "${String(raw)}").`);
            bad = true;
            return;
          }
          out[targetCol] = n;
        } else if (colMeta.affinity === 'REAL') {
          const n = Number(String(raw).trim());
          if (!Number.isFinite(n)) {
            errors.push(`Row ${rowNum}: "${targetCol}" expects a number (got "${String(raw)}").`);
            bad = true;
            return;
          }
          out[targetCol] = n;
        } else if (typeof raw === 'object') {
          out[targetCol] = JSON.stringify(raw);
        } else {
          out[targetCol] = String(raw);
        }
      });
      if (!bad) validRows.push(out);
    });
    setValidationReport({ validRows, errors });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Import into ${table.name}`}
      onClick={onClose}
    >
      <div
        className="bg-white border border-[#cbc6bc] rounded-md shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-[#e1ded7] flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold inline-flex items-center gap-1.5">
              <Upload className="w-4 h-4 text-[#2c4c86]" />
              Import CSV / JSON into <span className="font-mono">{table.name}</span>
            </h2>
            <p className="text-[11px] text-[#5b6270]">Map columns and validate all rows before applying changes.</p>
          </div>
          <button type="button" onClick={onClose} className="p-1 hover:bg-[#f0eee8] rounded cursor-pointer" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-4 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={format}
              onChange={(e) => setFormat(e.target.value as 'csv' | 'json')}
              className="px-2 py-1.5 border border-[#cbc6bc] rounded bg-white"
            >
              <option value="csv">CSV file (.csv)</option>
              <option value="json">JSON file (.json)</option>
            </select>
            <input
              type="file"
              accept={format === 'csv' ? '.csv,.txt,text/csv' : '.json,application/json'}
              onChange={handleFile}
              className="text-xs"
            />
          </div>

          {error && (
            <div className="px-3 py-2 rounded bg-[#fbeaea] border border-[#d6a4a4] text-[#9e2f2f] flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {headers.length > 0 && (
            <>
              <div className="border border-[#e1ded7] rounded-md overflow-hidden">
                <div className="px-3 py-2 bg-[#f0eee8] font-semibold">
                  Column Mapping ({rawRecords.length} record{rawRecords.length === 1 ? '' : 's'} detected)
                </div>
                <div className="p-3 grid sm:grid-cols-2 gap-2">
                  {headers.map((h) => (
                    <div key={h} className="flex items-center gap-2">
                      <span className="font-mono text-[#5b6270] truncate w-28" title={h}>
                        {h}
                      </span>
                      <span className="text-[#8f96a3]">→</span>
                      <select
                        value={mapping[h] || ''}
                        onChange={(e) => {
                          setValidationReport(null);
                          setMapping((prev) => ({ ...prev, [h]: e.target.value }));
                        }}
                        className="flex-1 px-2 py-1 border border-[#cbc6bc] rounded bg-white font-mono"
                      >
                        <option value="">(skip)</option>
                        {writableCols.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name} ({c.affinity})
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>

              {validationReport && (
                <div
                  className={`px-3 py-2.5 rounded border ${
                    validationReport.errors.length === 0
                      ? 'bg-[#e6f4f2] border-[#b7dbd6] text-[#1d6b66]'
                      : 'bg-[#fbeaea] border-[#d6a4a4] text-[#9e2f2f]'
                  }`}
                >
                  {validationReport.errors.length === 0 ? (
                    <div className="inline-flex items-center gap-1.5 font-medium">
                      <CheckCircle2 className="w-4 h-4" />
                      All {validationReport.validRows.length} row(s) passed validation and are ready to import.
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <div className="font-semibold">
                        Found {validationReport.errors.length} validation error(s). Fix before importing:
                      </div>
                      <ul className="list-disc pl-5 space-y-0.5 max-h-28 overflow-y-auto">
                        {validationReport.errors.slice(0, 15).map((err, i) => (
                          <li key={i}>{err}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="px-4 py-3 border-t border-[#e1ded7] bg-[#faf9f5] flex items-center justify-end gap-2 text-xs">
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] cursor-pointer">
            Cancel
          </button>
          {headers.length > 0 && (
            <button
              type="button"
              onClick={runValidation}
              className="px-3 py-1.5 rounded border border-[#2c4c86] text-[#2c4c86] bg-white hover:bg-[#eaf0fa] font-medium cursor-pointer"
            >
              Validate Rows
            </button>
          )}
          <button
            type="button"
            disabled={!validationReport || validationReport.errors.length > 0 || validationReport.validRows.length === 0}
            onClick={() => validationReport && onImport(validationReport.validRows, format)}
            className="px-3 py-1.5 rounded bg-[#2c4c86] hover:bg-[#223c6c] text-white font-medium disabled:opacity-45 cursor-pointer"
          >
            Apply Import
          </button>
        </div>
      </div>
    </div>
  );
}
