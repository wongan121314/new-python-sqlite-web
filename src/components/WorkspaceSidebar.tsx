/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  LayoutGrid,
  CalendarDays,
  BarChart3,
  Settings,
  Plus,
  Search,
  Lock,
  Moon,
  Sun,
  X,
  ChevronDown,
  ChevronRight,
  Database,
  HardDrive,
} from 'lucide-react';
import { LibraryDef, RecordRow } from '../types/database';
import { LibraryIcon } from './LibraryIcon';
import { PWAInstallButton } from './PWAControls';

export type WorkspacePage = 'home' | 'library' | 'calendar' | 'charts' | 'drive' | 'settings';

interface WorkspaceSidebarProps {
  libraries: LibraryDef[];
  recordsByLibrary: Record<string, RecordRow[]>;
  activePage: WorkspacePage;
  activeLibraryId: string | null;
  darkMode: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onNavigate: (page: WorkspacePage) => void;
  onSelectLibrary: (libraryId: string) => void;
  onOpenNewLibrary: () => void;
  onToggleDarkMode: () => void;
}

export function WorkspaceSidebar({
  libraries,
  recordsByLibrary,
  activePage,
  activeLibraryId,
  darkMode,
  mobileOpen,
  onCloseMobile,
  onNavigate,
  onSelectLibrary,
  onOpenNewLibrary,
  onToggleDarkMode,
}: WorkspaceSidebarProps) {
  const [query, setQuery] = useState('');
  const [customOpen, setCustomOpen] = useState(true);
  const [starterOpen, setStarterOpen] = useState(true);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return libraries;
    return libraries.filter(
      (l) =>
        l.name.toLowerCase().includes(q) ||
        l.group.toLowerCase().includes(q) ||
        l.description.toLowerCase().includes(q)
    );
  }, [libraries, query]);

  const myLibraries = useMemo(() => filtered.filter((l) => !l.isStarter), [filtered]);
  const starterLibraries = useMemo(() => filtered.filter((l) => Boolean(l.isStarter)), [filtered]);

  const navItemClass = (isActive: boolean) =>
    `w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
      isActive
        ? 'bg-[#eef4ff] text-[#1d5ce0] dark:bg-[#172642] dark:text-[#699cff]'
        : 'text-[#475467] hover:bg-[#f1f3f6] hover:text-[#101828] dark:text-[#94a3b8] dark:hover:bg-[#1b2333] dark:hover:text-[#f1f5f9]'
    }`;

  const renderLibraryRow = (lib: LibraryDef) => {
    const isActive = activePage === 'library' && activeLibraryId === lib.id;
    const count = (recordsByLibrary[lib.id] || []).length;
    return (
      <button
        key={lib.id}
        type="button"
        onClick={() => {
          onSelectLibrary(lib.id);
          onCloseMobile();
        }}
        className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[13px] transition-colors cursor-pointer group ${
          isActive
            ? 'bg-[#eef4ff] text-[#1d5ce0] font-semibold dark:bg-[#172642] dark:text-[#699cff]'
            : 'text-[#344054] hover:bg-[#f1f3f6] font-medium dark:text-[#cbd5e1] dark:hover:bg-[#1b2333]'
        }`}
      >
        <span
          className="w-6 h-6 rounded-md flex items-center justify-center shrink-0 text-white"
          style={{ backgroundColor: lib.color || '#1d5ce0' }}
          aria-hidden="true"
        >
          <LibraryIcon name={lib.icon} className="w-3.5 h-3.5" />
        </span>
        <span className="truncate flex-1 text-left">{lib.name}</span>
        {lib.locked && (
          <Lock
            className="w-3 h-3 text-[#667085] dark:text-[#64748b] shrink-0"
            aria-label="Locked against deletion"
          />
        )}
        <span className="text-[11px] font-mono tabular-nums text-[#667085] dark:text-[#64748b] shrink-0">
          {count}
        </span>
      </button>
    );
  };

  const sidebarBody = (
    <div className="flex flex-col h-full bg-[#ffffff] dark:bg-[#131926] border-r border-[#e4e7ec] dark:border-[#232c3f]">
      {/* Brand header */}
      <div className="h-14 px-4 flex items-center justify-between border-b border-[#e4e7ec] dark:border-[#232c3f] shrink-0">
        <button
          type="button"
          onClick={() => {
            onNavigate('home');
            onCloseMobile();
          }}
          className="flex items-center gap-2 text-[15px] font-bold tracking-tight text-[#101828] dark:text-[#f1f5f9] whitespace-nowrap cursor-pointer"
        >
          <span className="w-7 h-7 rounded-lg bg-[#1d5ce0] text-white flex items-center justify-center shrink-0">
            <Database className="w-4 h-4" />
          </span>
          <span>Fieldbase</span>
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          className="lg:hidden p-1.5 rounded-md text-[#667085] hover:bg-[#f1f3f6] dark:hover:bg-[#1b2333] cursor-pointer"
          aria-label="Close sidebar"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Quick search */}
      <div className="px-3 pt-3 pb-2 shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[#667085] dark:text-[#64748b]" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find library..."
            aria-label="Find library"
            className="w-full pl-8 pr-3 py-1.5 text-[12.5px] rounded-lg bg-[#f7f8fa] dark:bg-[#0b0f17] border border-[#e4e7ec] dark:border-[#232c3f] text-[#101828] dark:text-[#f1f5f9] placeholder:text-[#667085] focus:outline-none focus:border-[#1d5ce0] dark:focus:border-[#4f8bff]"
          />
        </div>
      </div>

      {/* Scrollable navigation */}
      <nav className="flex-1 overflow-y-auto px-3 py-2 space-y-5" aria-label="Workspace navigation">
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => {
              onNavigate('home');
              onCloseMobile();
            }}
            className={navItemClass(activePage === 'home')}
          >
            <LayoutGrid className="w-4 h-4 shrink-0" />
            <span>All Libraries</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onNavigate('calendar');
              onCloseMobile();
            }}
            className={navItemClass(activePage === 'calendar')}
          >
            <CalendarDays className="w-4 h-4 shrink-0" />
            <span>Calendar</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onNavigate('charts');
              onCloseMobile();
            }}
            className={navItemClass(activePage === 'charts')}
          >
            <BarChart3 className="w-4 h-4 shrink-0" />
            <span>Charts</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onNavigate('drive');
              onCloseMobile();
            }}
            className={navItemClass(activePage === 'drive')}
          >
            <HardDrive className="w-4 h-4 shrink-0" />
            <span>Google Drive</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onNavigate('settings');
              onCloseMobile();
            }}
            className={navItemClass(activePage === 'settings')}
          >
            <Settings className="w-4 h-4 shrink-0" />
            <span>Settings</span>
          </button>
        </div>

        {/* My Libraries (User-created) */}
        <div className="space-y-1">
          <div className="flex items-center justify-between px-1">
            <button
              type="button"
              onClick={() => setCustomOpen((o) => !o)}
              className="flex items-center gap-1 text-[11.5px] font-semibold text-[#667085] dark:text-[#94a3b8] hover:text-[#101828] dark:hover:text-[#f1f5f9] cursor-pointer"
            >
              {customOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              <span>My Libraries</span>
              <span className="font-mono text-[10.5px] ml-1 text-[#98a2b3]">{myLibraries.length}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onOpenNewLibrary();
                onCloseMobile();
              }}
              className="p-1 rounded hover:bg-[#f1f3f6] dark:hover:bg-[#1b2333] text-[#475467] dark:text-[#94a3b8] cursor-pointer"
              title="Create new library"
              aria-label="Create new library"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
          {customOpen && (
            <div className="space-y-0.5 pt-0.5">
              {myLibraries.length > 0 ? (
                myLibraries.map(renderLibraryRow)
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onOpenNewLibrary();
                    onCloseMobile();
                  }}
                  className="w-full text-left px-2.5 py-2 rounded-lg border border-dashed border-[#d0d5dd] dark:border-[#323e56] text-[12px] text-[#667085] dark:text-[#94a3b8] hover:border-[#1d5ce0] hover:text-[#1d5ce0] transition-colors cursor-pointer"
                >
                  + Create your first library
                </button>
              )}
            </div>
          )}
        </div>

        {/* Starter Libraries */}
        <div className="space-y-1">
          <button
            type="button"
            onClick={() => setStarterOpen((o) => !o)}
            className="flex items-center gap-1 px-1 text-[11.5px] font-semibold text-[#667085] dark:text-[#94a3b8] hover:text-[#101828] dark:hover:text-[#f1f5f9] cursor-pointer"
          >
            {starterOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <span>Starter Libraries</span>
            <span className="font-mono text-[10.5px] ml-1 text-[#98a2b3]">{starterLibraries.length}</span>
          </button>
          {starterOpen && (
            <div className="space-y-0.5 pt-0.5">
              {starterLibraries.map(renderLibraryRow)}
            </div>
          )}
        </div>
      </nav>

      {/* Bottom actions */}
      <div className="p-3 border-t border-[#e4e7ec] dark:border-[#232c3f] space-y-2 shrink-0">
        <PWAInstallButton variant="sidebar" />
        <button
          type="button"
          onClick={() => {
            onOpenNewLibrary();
            onCloseMobile();
          }}
          className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#1d5ce0] hover:bg-[#1649b5] dark:bg-[#4f8bff] dark:hover:bg-[#699cff] text-white text-[13px] font-medium transition-colors cursor-pointer whitespace-nowrap"
        >
          <Plus className="w-4 h-4" />
          <span>New Library</span>
        </button>
        <button
          type="button"
          onClick={onToggleDarkMode}
          className="w-full flex items-center justify-center gap-2 px-3 py-1.5 rounded-lg border border-[#e4e7ec] dark:border-[#232c3f] text-[12px] font-medium text-[#475467] dark:text-[#cbd5e1] hover:bg-[#f1f3f6] dark:hover:bg-[#1b2333] transition-colors cursor-pointer whitespace-nowrap"
        >
          {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          <span>{darkMode ? 'Light appearance' : 'Dark appearance'}</span>
        </button>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block w-[256px] shrink-0 h-full">{sidebarBody}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative w-[272px] max-w-[85vw] h-full shadow-xl">{sidebarBody}</aside>
        </div>
      )}
    </>
  );
}
