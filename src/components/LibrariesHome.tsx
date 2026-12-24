/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  Plus,
  Search,
  Wrench,
  Lock,
  ArrowRight,
  Clock,
} from 'lucide-react';
import {
  LibraryDef,
  RecordRow,
  summarizeRecordTitle,
} from '../types/database';
import { LIBRARY_TEMPLATES, LibraryTemplate } from '../data/libraryTemplates';
import { LibraryIcon } from './LibraryIcon';

interface LibrariesHomeProps {
  libraries: LibraryDef[];
  recordsByLibrary: Record<string, RecordRow[]>;
  onSelectLibrary: (libraryId: string) => void;
  onOpenDesigner: (libraryId: string) => void;
  onOpenRecord: (libraryId: string, recordId: string) => void;
  onOpenNewLibrary: () => void;
  onCreateFromTemplate: (template: LibraryTemplate) => void;
}

const VIEW_LABEL: Record<string, string> = {
  table: 'Table',
  kanban: 'Board',
  gallery: 'Cards',
  calendar: 'Calendar',
  charts: 'Charts',
};

export function LibrariesHome({
  libraries,
  recordsByLibrary,
  onSelectLibrary,
  onOpenDesigner,
  onOpenRecord,
  onOpenNewLibrary,
  onCreateFromTemplate,
}: LibrariesHomeProps) {
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState<string>('All');

  const groups = useMemo(() => {
    const set = new Set<string>(['All']);
    libraries.forEach((l) => set.add(l.group || 'General'));
    return Array.from(set);
  }, [libraries]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return libraries.filter((lib) => {
      if (groupFilter !== 'All' && (lib.group || 'General') !== groupFilter) return false;
      if (!q) return true;
      return (
        lib.name.toLowerCase().includes(q) ||
        lib.description.toLowerCase().includes(q) ||
        lib.group.toLowerCase().includes(q)
      );
    });
  }, [libraries, search, groupFilter]);

  const totalRecords = useMemo(
    () =>
      Object.values(recordsByLibrary).reduce(
        (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
        0
      ),
    [recordsByLibrary]
  );

  const recentEntries = useMemo(() => {
    const items: Array<{ lib: LibraryDef; row: RecordRow; title: string; updatedAt: string }> = [];
    libraries.forEach((lib) => {
      const rows = recordsByLibrary[lib.id] || [];
      rows.forEach((row) => {
        items.push({
          lib,
          row,
          title: summarizeRecordTitle(lib, row),
          updatedAt: String(row.__updatedAt || row.__createdAt || ''),
        });
      });
    });
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 8);
  }, [libraries, recordsByLibrary]);

  return (
    <div className="max-w-[1200px] mx-auto px-4 sm:px-8 py-5 sm:py-7 space-y-8 pb-10">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-[24px] sm:text-[26px] font-bold tracking-tight text-[#101828] dark:text-[#f1f5f9]">
            Libraries
          </h1>
          <p className="text-[13px] sm:text-[13.5px] text-[#667085] dark:text-[#94a3b8]">
            {libraries.length} libraries
            <span className="mx-2" aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{totalRecords}</span> records
            <span className="mx-2" aria-hidden="true">·</span>
            Stored locally in your browser
          </p>
        </div>
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full sm:w-auto">
          <div className="relative flex-1 sm:flex-initial">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[#667085]" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search libraries..."
              aria-label="Search libraries"
              className="pl-8 pr-3 py-2.5 sm:py-2 w-full sm:w-52 text-[13px] rounded-lg bg-white dark:bg-[#131926] border border-[#e4e7ec] dark:border-[#232c3f] text-[#101828] dark:text-[#f1f5f9] focus:outline-none focus:border-[#1d5ce0]"
            />
          </div>
          <button
            type="button"
            onClick={onOpenNewLibrary}
            className="px-4 py-2.5 sm:py-2 rounded-lg bg-[#1d5ce0] hover:bg-[#1649b5] dark:bg-[#4f8bff] dark:hover:bg-[#699cff] text-white text-[13px] font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <Plus className="w-4 h-4" />
            New Library
          </button>
        </div>
      </div>

      {/* Group filter segmented buttons */}
      {groups.length > 2 && (
        <div className="flex items-center gap-1 p-1 bg-[#eef0f3] dark:bg-[#131926] rounded-lg max-w-full w-fit overflow-x-auto flex-nowrap border border-transparent dark:border-[#232c3f]">
          {groups.map((grp) => (
            <button
              key={grp}
              type="button"
              onClick={() => setGroupFilter(grp)}
              className={`px-3 py-1.5 text-[12.5px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                groupFilter === grp
                  ? 'bg-white dark:bg-[#1b2333] text-[#101828] dark:text-[#f1f5f9] shadow-xs'
                  : 'text-[#475467] dark:text-[#94a3b8] hover:text-[#101828] dark:hover:text-[#f1f5f9]'
              }`}
            >
              {grp}
            </button>
          ))}
        </div>
      )}

      {/* Library Grid */}
      <section aria-label="Workspace libraries">
        {filtered.length === 0 ? (
          <div className="bg-white dark:bg-[#131926] border border-[#e4e7ec] dark:border-[#232c3f] rounded-xl p-10 text-center space-y-3">
            <p className="text-[14px] font-medium text-[#101828] dark:text-[#f1f5f9]">
              No matching libraries
            </p>
            <p className="text-[13px] text-[#667085] dark:text-[#94a3b8]">
              Try another search term or create a new custom library.
            </p>
            <button
              type="button"
              onClick={onOpenNewLibrary}
              className="px-4 py-2 rounded-lg bg-[#1d5ce0] text-white text-[13px] font-medium cursor-pointer"
            >
              Create Library
            </button>
          </div>
        ) : (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filtered.map((lib) => {
              const count = (recordsByLibrary[lib.id] || []).length;
              return (
                <div
                  key={lib.id}
                  onClick={() => onSelectLibrary(lib.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectLibrary(lib.id);
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  className="group bg-white dark:bg-[#131926] border border-[#e4e7ec] dark:border-[#232c3f] hover:border-[#1d5ce0]/60 dark:hover:border-[#4f8bff]/60 rounded-xl p-5 flex flex-col justify-between gap-4 transition-colors cursor-pointer text-left focus-visible:outline-2 focus-visible:outline-[#1d5ce0]"
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <span
                        className="w-10 h-10 rounded-lg flex items-center justify-center text-white shrink-0"
                        style={{ backgroundColor: lib.color || '#1d5ce0' }}
                        aria-hidden="true"
                      >
                        <LibraryIcon name={lib.icon} className="w-5 h-5" />
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenDesigner(lib.id);
                        }}
                        className="opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 px-2.5 py-1.5 sm:px-2 sm:py-1 rounded-md text-[12px] font-medium text-[#475467] dark:text-[#cbd5e1] hover:bg-[#f1f3f6] dark:hover:bg-[#1b2333] inline-flex items-center gap-1 transition-opacity cursor-pointer"
                        aria-label={`Design fields for ${lib.name}`}
                      >
                        <Wrench className="w-3.5 h-3.5" />
                        <span>Design</span>
                      </button>
                    </div>
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5">
                        <h2 className="text-[15.5px] font-semibold text-[#101828] dark:text-[#f1f5f9] truncate">
                          {lib.name}
                        </h2>
                        {lib.locked && (
                          <Lock
                            className="w-3.5 h-3.5 text-[#667085] shrink-0"
                            aria-label="Locked"
                          />
                        )}
                      </div>
                      <p className="text-[13px] text-[#667085] dark:text-[#94a3b8] line-clamp-2 leading-relaxed">
                        {lib.description || `Manage ${lib.name.toLowerCase()} records and linked views.`}
                      </p>
                    </div>
                  </div>
                  <div className="pt-3 border-t border-[#f1f3f6] dark:border-[#1b2333] flex items-center justify-between text-[12px] text-[#667085] dark:text-[#94a3b8]">
                    <div className="flex items-center gap-1.5 truncate">
                      <span className="font-mono tabular-nums text-[#344054] dark:text-[#cbd5e1]">
                        {count}
                      </span>
                      <span>{count === 1 ? 'record' : 'records'}</span>
                      <span aria-hidden="true">·</span>
                      <span>{lib.fields.length} fields</span>
                      <span aria-hidden="true">·</span>
                      <span>{VIEW_LABEL[lib.defaultView] || 'Table'}</span>
                    </div>
                    <ArrowRight className="w-3.5 h-3.5 text-[#98a2b3] group-hover:text-[#1d5ce0] dark:group-hover:text-[#4f8bff] shrink-0 transition-transform group-hover:translate-x-0.5" />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Starter Templates */}
      <section className="space-y-3.5" aria-label="Create from template">
        <div className="flex items-baseline justify-between">
          <h2 className="text-[16px] font-semibold text-[#101828] dark:text-[#f1f5f9]">
            Start from a template
          </h2>
          <span className="text-[12.5px] text-[#667085] dark:text-[#94a3b8]">
            One click creates a configured library
          </span>
        </div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {LIBRARY_TEMPLATES.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              onClick={() => onCreateFromTemplate(tpl)}
              className="group bg-white dark:bg-[#131926] border border-[#e4e7ec] dark:border-[#232c3f] hover:border-[#1d5ce0]/60 dark:hover:border-[#4f8bff]/60 rounded-xl p-4 flex items-start gap-3 text-left transition-colors cursor-pointer"
            >
              <span
                className="w-8 h-8 rounded-lg flex items-center justify-center text-white shrink-0 mt-0.5"
                style={{ backgroundColor: tpl.color }}
                aria-hidden="true"
              >
                <LibraryIcon name={tpl.icon} className="w-4 h-4" />
              </span>
              <div className="min-w-0 space-y-0.5">
                <div className="text-[13.5px] font-semibold text-[#101828] dark:text-[#f1f5f9] group-hover:text-[#1d5ce0] dark:group-hover:text-[#699cff]">
                  {tpl.name}
                </div>
                <p className="text-[12px] text-[#667085] dark:text-[#94a3b8] line-clamp-2">
                  {tpl.description}
                </p>
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* Recent Records */}
      {recentEntries.length > 0 && (
        <section className="space-y-3" aria-label="Recent records">
          <div className="flex items-center gap-1.5 text-[16px] font-semibold text-[#101828] dark:text-[#f1f5f9]">
            <Clock className="w-4 h-4 text-[#667085]" />
            <h2>Recently updated</h2>
          </div>
          <div className="bg-white dark:bg-[#131926] border border-[#e4e7ec] dark:border-[#232c3f] rounded-xl overflow-hidden">
            <div className="divide-y divide-[#f1f3f6] dark:divide-[#1b2333]">
              {recentEntries.map(({ lib, row, title, updatedAt }) => (
                <button
                  key={`${lib.id}_${row.__id}`}
                  type="button"
                  onClick={() => onOpenRecord(lib.id, row.__id)}
                  className="w-full px-4 py-3 flex items-center justify-between gap-4 hover:bg-[#f7f8fa] dark:hover:bg-[#1b2333] text-left transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className="w-6 h-6 rounded-md flex items-center justify-center text-white shrink-0"
                      style={{ backgroundColor: lib.color }}
                      aria-hidden="true"
                    >
                      <LibraryIcon name={lib.icon} className="w-3.5 h-3.5" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-medium text-[#101828] dark:text-[#f1f5f9] truncate">
                        {title}
                      </div>
                      <div className="text-[12px] text-[#667085] dark:text-[#94a3b8]">
                        {lib.name}
                      </div>
                    </div>
                  </div>
                  <span className="text-[12px] font-mono tabular-nums text-[#667085] dark:text-[#94a3b8] shrink-0">
                    {updatedAt || '—'}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
