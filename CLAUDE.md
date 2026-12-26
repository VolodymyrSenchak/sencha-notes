# SenNotes

Local-only notes app: React 19 + TypeScript on Create React App 5. One codebase ships as a website (`SITE`) and a
Chrome MV3 popup extension (`EXTENSION`). There is no backend; notes live only in the user's browser, so **a storage
bug means permanent data loss**.

## Commands

| Task | Command |
| --- | --- |
| Check everything (tests, types, lint, build in parallel) | `bash .claude/skills/verify/check.sh` |
| One test file | `CI=true npm test -- notes.test` (without `CI=true` it stays in watch mode) |
| Dev server | `npm start` → http://localhost:3000 |
| Site / extension build | `npm run build` / `npm run build:extension` (both write to `build/`) |
| Extension for testing, with its own id and Google project | `npm run build:extension:dev` (writes to `build-dev/`) |
| Sync in two real Chrome profiles, against a fake Drive | `npm run test:sync`, after the build above |

## Map

- `src/hooks/useNotesStore.ts`: every read and write of notes and sections. Start here for behaviour changes.
- `src/components/NotesApp/NotesContext.tsx`: `useNotes()`, i.e. the store plus UI state (overlay, menu, toast, confirm).
- `src/common/utils/notes.ts`: pure helpers for ordering, search, snippets and dates.
- `src/components/`: `Sidebar`, `Editor`, `SearchPalette`, `Settings`; shared pieces in `ui/`.
- `src/storage/` → `src/services/` → `src/hooks/`: IndexedDB layers, lowest first.
- `src/sync/`: Google Drive sync, run by the worker in `src/background/`. Extension only. See
  [docs/sync-design.md](docs/sync-design.md).
- `src/styles/tokens.scss`: all design tokens.

More detail, read when relevant:
- [docs/architecture.md](docs/architecture.md): data flow, app state, editor, how to add things
- [docs/data-model.md](docs/data-model.md): stored formats, compatibility rules, import/export
- [docs/ui-and-styling.md](docs/ui-and-styling.md): tokens, themes, overlays, keyboard, accessibility
- [docs/store-listing.md](docs/store-listing.md): texts and answers for the Chrome Web Store
- [docs/known-issues.md](docs/known-issues.md): verified traps and gaps; check before debugging something odd

## Rules

**Data**
- New fields on `Section` or `SectionPage` must be optional. Old records are never rewritten on load.
- Never rename or delete existing storage keys, the `notesDB` database or its `sections` store.
- Change notes through `useNotesStore`. Inside it, write with `change()`, never from cached or render-time data.
- Destructive actions need Undo (`notify(message, undo)`). The Inbox can't be deleted.
- Only write editor changes when Quill's `source === "user"`.
- Never inject note HTML into the page. Use `htmlToText`, which parses it in an inert document.

**UI**
- Use `--vn-*` tokens rather than new raw colours, and check light and dark. CSS classes start with `vn-`.
- The layout must fit the smallest popup, 650 × 500 px.
- Icon-only buttons need an `aria-label`. UI copy uses British "colour"; code uses `color`.

**Code**
- Double quotes and max 120 columns (ESLint errors). Named exports, `React.FC` components.
- Comments explain why, not what.
- Don't upgrade `react-scripts` or remove the `overrides` in `package.json`: they make TypeScript 6 work with CRA 5.

Update these docs in the same change when you alter something they describe.
