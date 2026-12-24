/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import { Link2, Plus, Trash2, AlertCircle } from 'lucide-react';
import { TableObj } from './RecordModals';

export interface RelationConfig {
  sourceTable: string;
  sourceColumn: string;
  targetTable: string;
  targetColumn: string;
  required: boolean;
  onDelete: 'RESTRICT' | 'CASCADE' | 'SET NULL' | 'NO ACTION';
}

interface RelationshipsPanelProps {
  activeTable: TableObj;
  allTables: TableObj[];
  canModify: boolean;
  onAddOneToMany: (rel: RelationConfig) => string | null;
  onCreateManyToMany: (payload: {
    tableA: string;
    colA: string;
    tableB: string;
    colB: string;
    junctionName: string;
    onDeleteA: 'CASCADE' | 'RESTRICT';
    onDeleteB: 'CASCADE' | 'RESTRICT';
  }) => string | null;
  onRemoveFk?: (sourceColumn: string) => void;
}

export function RelationshipsPanel({
  activeTable,
  allTables,
  canModify,
  onAddOneToMany,
  onCreateManyToMany,
  onRemoveFk,
}: RelationshipsPanelProps) {
  const userTables = useMemo(() => allTables.filter((t) => t.kind === 'table'), [allTables]);
  const [relMode, setRelMode] = useState<'one_to_many' | 'many_to_many'>('one_to_many');
  const [error, setError] = useState<string | null>(null);

  // 1:N state
  const [fkColName, setFkColName] = useState('');
  const [targetTable, setTargetTable] = useState(() => userTables[0]?.name || '');
  const [targetColumn, setTargetColumn] = useState('id');
  const [required, setRequired] = useState(false);
  const [onDelete, setOnDelete] = useState<'RESTRICT' | 'CASCADE' | 'SET NULL' | 'NO ACTION'>('RESTRICT');

  // N:M state
  const [leftCol, setLeftCol] = useState(() => activeTable.pk_names[0] || activeTable.columns[0]?.name || 'id');
  const [rightTable, setRightTable] = useState(() => userTables.find((t) => t.name !== activeTable.name)?.name || userTables[0]?.name || '');
  const [rightCol, setRightCol] = useState('id');
  const [junctionName, setJunctionName] = useState('');
  const [onDeleteA, setOnDeleteA] = useState<'CASCADE' | 'RESTRICT'>('CASCADE');
  const [onDeleteB, setOnDeleteB] = useState<'CASCADE' | 'RESTRICT'>('CASCADE');

  const selectedTargetObj = userTables.find((t) => t.name === targetTable);
  const selectedRightObj = userTables.find((t) => t.name === rightTable);

  const handleAdd1N = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const err = onAddOneToMany({
      sourceTable: activeTable.name,
      sourceColumn: fkColName.trim(),
      targetTable,
      targetColumn,
      required,
      onDelete,
    });
    if (err) {
      setError(err);
      return;
    }
    setFkColName('');
    setRequired(false);
  };

  const handleAddNM = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const err = onCreateManyToMany({
      tableA: activeTable.name,
      colA: leftCol,
      tableB: rightTable,
      colB: rightCol,
      junctionName: junctionName.trim(),
      onDeleteA,
      onDeleteB,
    });
    if (err) {
      setError(err);
      return;
    }
    setJunctionName('');
  };

  return (
    <div className="bg-white border border-[#e1ded7] rounded-md p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold inline-flex items-center gap-1.5">
            <Link2 className="w-4 h-4 text-[#2c4c86]" />
            Table Relationships (FOREIGN KEY)
          </h2>
          <p className="text-xs text-[#5b6270] mt-0.5">
            Define one-to-many foreign-key links or many-to-many junction tables with SQLite <span className="font-mono">PRAGMA foreign_keys = ON</span>.
          </p>
        </div>
      </div>

      {activeTable.foreign_keys.length > 0 ? (
        <div className="overflow-x-auto border border-[#e1ded7] rounded-md">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-[#f0eee8] text-left text-[#5b6270]">
                <th className="px-3 py-2 border-b border-[#e1ded7]">Local Column</th>
                <th className="px-3 py-2 border-b border-[#e1ded7]">Target Table.Column</th>
                <th className="px-3 py-2 border-b border-[#e1ded7]">Required</th>
                <th className="px-3 py-2 border-b border-[#e1ded7]">ON DELETE</th>
                {canModify && onRemoveFk && <th className="px-3 py-2 border-b border-[#e1ded7]">Action</th>}
              </tr>
            </thead>
            <tbody>
              {activeTable.foreign_keys.map((fk, idx) => {
                const colMeta = activeTable.columns.find((c) => c.name === fk.from_column);
                return (
                  <tr key={`${fk.from_column}-${idx}`} className="border-b border-[#e1ded7] last:border-b-0">
                    <td className="px-3 py-2 font-mono font-semibold">{fk.from_column}</td>
                    <td className="px-3 py-2 font-mono text-[#2c4c86]">
                      {fk.target_table}.{fk.to_column}
                    </td>
                    <td className="px-3 py-2">{colMeta?.notnull ? 'Yes (NOT NULL)' : 'Optional'}</td>
                    <td className="px-3 py-2 font-mono">{fk.on_delete || 'RESTRICT'}</td>
                    {canModify && onRemoveFk && (
                      <td className="px-3 py-2">
                        <button
                          type="button"
                          onClick={() => onRemoveFk(fk.from_column)}
                          className="text-[#9e2f2f] hover:underline inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                          Remove link
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-xs text-[#5b6270]">No foreign-key relationships on this table yet.</p>
      )}

      {canModify && (
        <div className="pt-3 border-t border-[#e1ded7] space-y-3">
          <div className="flex gap-2 text-xs">
            <button
              type="button"
              onClick={() => {
                setRelMode('one_to_many');
                setError(null);
              }}
              className={`px-2.5 py-1 rounded border cursor-pointer font-medium ${
                relMode === 'one_to_many'
                  ? 'bg-[#eaf0fa] border-[#2c4c86] text-[#2c4c86]'
                  : 'border-[#cbc6bc] hover:bg-[#f0eee8]'
              }`}
            >
              One-to-Many (FK Column)
            </button>
            <button
              type="button"
              onClick={() => {
                setRelMode('many_to_many');
                setError(null);
              }}
              className={`px-2.5 py-1 rounded border cursor-pointer font-medium ${
                relMode === 'many_to_many'
                  ? 'bg-[#eaf0fa] border-[#2c4c86] text-[#2c4c86]'
                  : 'border-[#cbc6bc] hover:bg-[#f0eee8]'
              }`}
            >
              Many-to-Many (Junction Table)
            </button>
          </div>

          {error && (
            <div className="px-3 py-2 rounded bg-[#fbeaea] border border-[#d6a4a4] text-[#9e2f2f] text-xs flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {relMode === 'one_to_many' ? (
            <form onSubmit={handleAdd1N} className="grid sm:grid-cols-2 lg:grid-cols-5 gap-2.5 text-xs items-end">
              <div>
                <label className="block font-medium text-[#5b6270] mb-1">New FK Column Name</label>
                <input
                  type="text"
                  value={fkColName}
                  onChange={(e) => setFkColName(e.target.value)}
                  placeholder="e.g. organization_id"
                  className="w-full px-2 py-1.5 border border-[#cbc6bc] rounded font-mono"
                  required
                />
              </div>
              <div>
                <label className="block font-medium text-[#5b6270] mb-1">Target Table</label>
                <select
                  value={targetTable}
                  onChange={(e) => {
                    const nextT = e.target.value;
                    setTargetTable(nextT);
                    const obj = userTables.find((t) => t.name === nextT);
                    setTargetColumn(obj?.pk_names[0] || obj?.columns[0]?.name || 'id');
                  }}
                  className="w-full px-2 py-1.5 border border-[#cbc6bc] rounded bg-white font-mono"
                >
                  {userTables.map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#5b6270] mb-1">Target Column</label>
                <select
                  value={targetColumn}
                  onChange={(e) => setTargetColumn(e.target.value)}
                  className="w-full px-2 py-1.5 border border-[#cbc6bc] rounded bg-white font-mono"
                >
                  {(selectedTargetObj?.columns || []).map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#5b6270] mb-1">ON DELETE</label>
                <select
                  value={onDelete}
                  onChange={(e) => setOnDelete(e.target.value as RelationConfig['onDelete'])}
                  className="w-full px-2 py-1.5 border border-[#cbc6bc] rounded bg-white font-mono"
                >
                  <option value="RESTRICT">RESTRICT</option>
                  <option value="CASCADE">CASCADE</option>
                  <option value="SET NULL">SET NULL</option>
                  <option value="NO ACTION">NO ACTION</option>
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={required}
                    onChange={(e) => setRequired(e.target.checked)}
                  />
                  Required (NOT NULL)
                </label>
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded bg-[#2c4c86] hover:bg-[#223c6c] text-white font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add FK Link
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleAddNM} className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs items-end">
              <div>
                <label className="block font-medium text-[#5b6270] mb-1">{activeTable.name} Key</label>
                <select
                  value={leftCol}
                  onChange={(e) => setLeftCol(e.target.value)}
                  className="w-full px-2 py-1.5 border border-[#cbc6bc] rounded bg-white font-mono"
                >
                  {activeTable.columns.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#5b6270] mb-1">Link With Table</label>
                <select
                  value={rightTable}
                  onChange={(e) => {
                    const nextT = e.target.value;
                    setRightTable(nextT);
                    const obj = userTables.find((t) => t.name === nextT);
                    setRightCol(obj?.pk_names[0] || obj?.columns[0]?.name || 'id');
                  }}
                  className="w-full px-2 py-1.5 border border-[#cbc6bc] rounded bg-white font-mono"
                >
                  {userTables.map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#5b6270] mb-1">Other Table Key</label>
                <select
                  value={rightCol}
                  onChange={(e) => setRightCol(e.target.value)}
                  className="w-full px-2 py-1.5 border border-[#cbc6bc] rounded bg-white font-mono"
                >
                  {(selectedRightObj?.columns || []).map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#5b6270] mb-1">Junction Table Name (optional)</label>
                <input
                  type="text"
                  value={junctionName}
                  onChange={(e) => setJunctionName(e.target.value)}
                  placeholder="auto-generated if blank"
                  className="w-full px-2 py-1.5 border border-[#cbc6bc] rounded font-mono"
                />
              </div>
              <div className="flex gap-2">
                <select
                  value={onDeleteA}
                  onChange={(e) => setOnDeleteA(e.target.value as 'CASCADE' | 'RESTRICT')}
                  className="flex-1 px-2 py-1.5 border border-[#cbc6bc] rounded bg-white font-mono"
                >
                  <option value="CASCADE">Left: CASCADE</option>
                  <option value="RESTRICT">Left: RESTRICT</option>
                </select>
                <select
                  value={onDeleteB}
                  onChange={(e) => setOnDeleteB(e.target.value as 'CASCADE' | 'RESTRICT')}
                  className="flex-1 px-2 py-1.5 border border-[#cbc6bc] rounded bg-white font-mono"
                >
                  <option value="CASCADE">Right: CASCADE</option>
                  <option value="RESTRICT">Right: RESTRICT</option>
                </select>
              </div>
              <button
                type="submit"
                className="px-3 py-1.5 rounded bg-[#1d6b66] hover:bg-[#165450] text-white font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Create Junction Table
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
