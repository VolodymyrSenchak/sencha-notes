# Known issues

Found by reading the code in December 2026. Remove an entry when you fix it.

## Could lose or break data

- **An interrupted move can duplicate a note.** `movePage` saves the target section before the source, so if the second
  write never happens, the note is in both sections with the same id. This is deliberate: the other order loses it.
- **Most failed writes are silent.** Only title and body edits show an error. Creating, moving, deleting, reordering
  and importing leave the UI showing a change that wasn't saved.
- **Two open copies overwrite each other.** Each tab or popup caches all sections, and saves replace whole sections.

## Visible bugs

- **Lines don't wrap in notes downloaded as .html.** Quill's `getSemanticHTML()` writes every space as `&nbsp;`, and
  `download` in `Editor.tsx` exports that as is. Quill turns them back into spaces when a note is opened, so the app
  itself is fine.

## Traps

- `public/index.html` links `logo192.png`, which doesn't exist (the file is `logo.png`).
- Comments mention a `design/` folder that isn't in this repository.
- `build:extension` uses POSIX syntax for its variable, so it doesn't run in Windows cmd or PowerShell.
- `package.json` still has the CRA defaults for name and version (`my-app`, 0.1.0).
- `sectionsService.getSection` has no callers outside test mocks. `reportWebVitals` runs without a callback, so it
  does nothing.
- `src/models/appMode.ts` starts with a BOM, which causes the one existing ESLint warning. `.env` has one too, but it
  is parsed correctly.
