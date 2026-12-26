# Architecture

## Layers

```
IndexedDB "notesDB"
  └ storage/dbStorage.ts, sectionsStorage.ts    generic table wrapper over idb
      └ services/sectionsService.ts             reads, transactional writes, change messages
          └ hooks/useNotesStore.ts              all note operations + React Query cache
              └ NotesApp/NotesContext.tsx       store + UI state, exposed as useNotes()
                  └ components
```

Settings follow a shorter path: `localStorage` → `appSettingsService` → `useAppSettingsData()`. `App.tsx` turns them
into attributes on `<html>` (see [ui-and-styling.md](ui-and-styling.md)).

`index.tsx` mounts `App` inside `StrictMode` and `QueryClientProvider`. There is no router.

## How a write works

React Query is used as an in-memory store, not for fetching: queries have `staleTime: Infinity` and there are no
mutations. Each operation in `useNotesStore` is a function from old sections to new ones, passed to `change(ids, update)`:

1. `update` runs on the query cache, so the UI changes at once;
2. `update` runs again on the stored records, inside one IndexedDB transaction. Either everything is saved or nothing is;
3. other open copies (tabs, popups) get a `BroadcastChannel` message and re-read the notes.

`update` runs twice and on possibly different data, so create ids and timestamps outside it, return unchanged sections as
the same objects, and find notes by id inside it. `ids` lists the sections it may touch; null means any.

Consequences:

- The unit of storage is a whole section. Editing one note rewrites its section record, including all its notes.
- Never build a write from render-time `sections` or the cache: another copy may have saved something newer.
- If step 2 fails, the cache is not rolled back. Only title and body edits report this ("Couldn't save"); other callers
  don't handle the rejection. The store keeps unsaved note edits and includes them in later saves.
- Every keystroke saves. There is no debounce, which suits a popup that can close at any moment.

## Selection

`useSectionSelection.ts` keeps the open note's ids in `localStorage`. It writes synchronously so that the editor
switches in the same render as the click. `store.current` finds the note by its own id
if another copy moved it to a different section, and falls back to the first note.

## App state (`useNotes()`)

| Member | Purpose |
| --- | --- |
| `store` | Everything from `useNotesStore` |
| `overlay`, `setOverlay` | `"search"`, `"settings"`, `"sync"` (Settings, opened at its Sync group) or `null`; one at a time |
| `openMenu`, `closeMenu` | The single shared context/dropdown menu |
| `notify(message, undo?)` | Toast, with Undo when a callback is given |
| `setConfirm` | Confirmation dialog. The button is red unless `isSafe` is set |
| `openNote`, `newNote`, `deleteNote`, `deleteSection` | Store operations plus the UI effects around them |
| `focusNextTitle` | Ref: set to `true` before creating a note so its title gets focus |

Prefer these over the raw store versions in components: `app.deleteNote` offers Undo, `store.deletePage` does not.
`NotesLayout` in `notesApp.tsx` renders the overlays and owns startup behaviour and global shortcuts.

## Editor

- `NoteEditor` is keyed by page id, so it remounts for each note and Quill always starts clean.
- Quill is uncontrolled (`defaultValue`). An effect in `NoteEditor` loads changes made by another open copy, by comparing
  the store with what this editor last loaded or saved. It uses source `"api"`, so they aren't saved again.
- `onChange` saves only when `source === "user"`. Pass `"user"` to Quill calls that should be saved.
- The toolbar is custom (`Toolbar.tsx`); Quill's own is off. Its buttons call `preventDefault` on mouse down to keep the
  text selection.
- `quill-modules.ts` sets `window.hljs` before Quill mounts, for code highlighting. It also stops the highlighter from
  taking focus. `quill.setSelection()` always moves focus to the note, so check `quill.hasFocus()` before restoring one.

## Sync

`src/sync/` merges notes between machines. **Only the extension includes it**, not the website. The design and its
reasons are in [sync-design.md](sync-design.md).

- `merge.ts`: rules for one record. `records.ts`: converts sections to records and back. `engine.ts`: one pass.
- The engine only knows the interfaces in `types.ts`, so tests run it on an in-memory Drive (`testMachines.ts`).
- `simulation.test.ts` runs random edits on three machines with overlapping and interrupted syncs. After changing the
  engine, run it with more seeds, for example `SYNC_SEEDS=2000 CI=true npm test -- simulation`. A failure names its seed;
  set `SYNC_FIRST_SEED` to it to start there.

- The background worker (`src/background/`) runs it and saves through `sectionsService`, so open copies refresh as they
  do for any other copy. The app talks to it through `services/syncService.ts` and `useSync()` (`app.sync`).
- `syncAttention()` in `sync/status.ts` decides which problems need the user. `SyncSign` in the sidebar shows them.
- If synced text arrives for the note being typed in, `patchPage` in `useNotesStore` keeps it as a conflict copy.

To try it, run `npm run build:extension:dev` and load `build-dev/` as an unpacked extension. It has its own extension id,
storage and Google project, separate from the published extension. Only accounts listed as test users there can sign in.

## Site and extension

`REACT_APP_MODE` is read in `services/environmentConfig.ts`. `.env` sets `SITE`; the extension builds override it. The
differences are the root size (popup or full window), the "Popup size" setting and sync. `public/` is shared, so
`manifest.json` ships with both builds.

`scripts/build-extension.js` makes both extension builds. It bundles the worker and adds to `public/manifest.json`:

- `sync-manifest.json`: permissions and minimum Chrome version, for both builds.
- `release-manifest.json`: store description and production Google client id, which works only with the published
  extension id.
- `dev-manifest.json`: name, `key` (fixes the extension id) and test client id, for `--dev`.

`public/privacy.html` is the privacy policy, for https://notes.vsen.app/privacy.html. Update it, and its date, **before**
releasing anything that changes what is stored, sent or requested. The Chrome Web Store and Google link to that address,
so don't move it.

To release the extension:

1. Raise `version` in `public/manifest.json` (not the one in `package.json`).
2. Run `npm run build:extension`.
3. Run `npm run test:sync -- --release`.
4. Load `build/` through `chrome://extensions` → Developer mode → Load unpacked, and try it with imported notes. Google
   sign-in fails there, because an unpacked copy has another id. Try real sign-in in the development build.
5. Zip the contents of `build/` for the store. Texts for the listing are in [store-listing.md](store-listing.md).

A site build overwrites `build/`, so don't run one between steps 2 and 5.

## Recipes

**Add a setting:** field in `models/appSettings.ts` → default in `services/themes.ts` → control in `SettingsSheet.tsx`
(`segmented()` covers simple choices). Saved settings are merged over the defaults, so no migration is needed.

**Add a note action:** operation in `useNotesStore.ts` → export it from the hook's return → menu items in both
`Sidebar.tsx` (`noteMenu`) and `Editor.tsx` (`moreItems`) → test in `useNotesStore.test.tsx`.

**Add an icon:** a 24px-grid path in `PATHS` in `ui/Icon.tsx`. The `IconName` type follows from it.

**Add a section colour:** `SectionColor` in `models/section.ts`, `SECTION_COLORS` in `services/themes.ts`, and
`--vn-section-<name>` in `tokens.scss`. Leave `AUTO_COLORS` in `notes.ts` alone: changing it recolours users' existing
sections.

## Testing

Tests sit beside the code and cover pure helpers, settings migration, import checks and the store (on
`fake-indexeddb`). There are no component rendering tests, for two reasons that affect any new test:

- Importing `Editor` fails, because `react-quill-new` ships ES modules that Jest doesn't transform. Mock it, or extend
  `transformIgnorePatterns` in `package.json`.
- Importing anything that reaches `sectionsStorage` fails, because jsdom has no `indexedDB` and the database opens on
  import. Import `fake-indexeddb/auto` first, as `useNotesStore.test.tsx` does, or mock `services/sectionsService`.

`npm run test:sync` (`scripts/sync-e2e/`) tests an extension build in real Chrome, about 20 seconds. Build it first
with `npm run build:extension:dev`, or add `-- --release` to test `build/`. It starts two profiles against a fake
Drive, never contacts Google, and saves screenshots in both themes at 650 × 500. It needs Chrome installed; set
`CHROME` if it isn't `google-chrome`. It finds buttons by their text, so changing sync UI copy means changing the
script.
