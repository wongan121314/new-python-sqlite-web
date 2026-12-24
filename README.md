# Fieldbase — Local-First Database & Library Workspace (Pure Node + Browser SQLite)

Fieldbase is a local-first database workspace and Progressive Web App (PWA) built with **React**, **TypeScript**, **Vite**, **Tailwind CSS**, and an internal **browser-based SQLite engine (`sql.js` WebAssembly + IndexedDB)**.

No Python, external server, or manually provided `.sql` file is required. Fieldbase automatically creates and maintains its own internal SQLite database inside your browser, and lets you query, export, and import real `.sqlite` files directly from the app.

## Features

- **Internal Browser SQLite**: Powered by `sql.js` (WebAssembly) and automatically persisted to IndexedDB. Existing `localStorage` data is migrated automatically on first load.
- **Libraries & Custom Field Designer**: Build libraries with 30+ field types (text, numbers, currency, range sliders, ratings, choices, dates, durations, GPS, contact cards, camera/audio/video/signature media, formulas, and linked records).
- **Multiple Views**: Table, Kanban Board, Gallery Cards, Calendar, and Charts.
- **Live SQLite Query Console**: Open **Settings → SQL Console** to run real read-only SQLite queries (`SELECT`, `WITH`, `JOIN`, `GROUP BY`, `PRAGMA table_info`, `sqlite_master`) against live mirrored library tables.
- **Events & Triggers Builder**: Create visual rules or safe JS-style scripts that automatically run on record create/update/delete events.
- **`.sqlite` Export & Import + JSON Backups**: Export your internal SQLite database (`fieldbase.sqlite`) or import any Fieldbase or standard `.sqlite` / `.db` file (auto-converting tables to libraries).
- **Google Drive Sync & Backup**: Optional sign-in to back up and restore workspace data or send the project archive to Google Drive.
- **Installable Offline PWA**: Pre-caches the app shell and SQLite WebAssembly engine so it works offline and installs on desktop and mobile.

## Quick Start

Requires **Node.js** (v18+ recommended).

```bash
npm install
npm run dev
```

Then open **`http://localhost:3000`** in your browser.

### Production Build & Preview

```bash
npm run build
npm run preview
```

### Type Check & Tests

```bash
npm run lint
npx tsx --test src/utils/sqliteStore.test.ts
npx tsx --test src/utils/triggerEngine.test.ts
npx tsx --test src/utils/googleDrive.test.ts
```

## Notes

- Your data is stored locally in your browser's IndexedDB (`fieldbase_sqlite_db`). Use **Settings → Backup & Restore → Export .sqlite** (or Google Drive backup) regularly to save external copies.
- Clearing site data in your browser will erase the internal database unless you exported a backup first.
- All user-facing SQL in the SQL Console is restricted to safe read-only queries; destructive DDL statements (`DROP`, `ALTER`, `DELETE`, `INSERT`, `UPDATE`) are blocked in the browser console.
