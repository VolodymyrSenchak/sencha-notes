# Known issues

Found by reading the code in December 2026. Remove an entry when you fix it.

## Could lose or break data

- **Most failed writes are silent.** Only title and body edits show an error. Creating, moving, deleting, reordering
  and importing leave the UI showing a change that wasn't saved.
- **Two open copies editing the same note at once: the last write wins.** Edits to different notes are both kept.
- **Older versions could store a note in two sections** with the same id, after an interrupted move. This no longer
  happens, but such records may still exist.

## Visible bugs

- **Lines don't wrap in notes downloaded as .html.** Quill's `getSemanticHTML()` writes every space as `&nbsp;`, and
  `download` in `Editor.tsx` exports that as is. Quill turns them back into spaces when a note is opened, so the app
  itself is fine.

## Traps

- `public/index.html` links `logo192.png`, which doesn't exist (the file is `logo.png`).
- Comments mention a `design/` folder that isn't in this repository.
- `build:extension` uses POSIX syntax for its variable, so it doesn't run in Windows cmd or PowerShell.
- `package.json` still has the CRA defaults for name and version (`my-app`, 0.1.0).
- `reportWebVitals` runs without a callback, so it does nothing.
- Chrome slows timers in background tabs, so a hidden tab can take a second to show a change.
- `src/models/appMode.ts` starts with a BOM, which causes the one existing ESLint warning. `.env` has one too, but it
  is parsed correctly.
