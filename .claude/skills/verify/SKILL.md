---
name: verify
description: Check a SenNotes change before calling it done. Runs tests, type check, lint and a production build in parallel, then says what to try in the app. Use after editing anything in src/ or public/, or package.json.
---

# Verify a change

1. Run `bash .claude/skills/verify/check.sh`. It runs all four checks at once, prints the output of any that fail and
   leaves `build/` untouched. Add `--extension` to build the extension variant instead of the site.
2. No component is covered by tests, so for a UI change also run the app (`npm start`) and try the change:
   - light and dark theme
   - a 650 × 500 window, the smallest popup size
   - keyboard only, including Esc
   - after a reload, that the data is still there
3. If the change touches sync, its UI or the editor, run `npm run build:extension:dev && npm run test:sync`, and look at
   the screenshots it saves.
4. If the change touches storage, the store, or import/export, use the `data-safety-reviewer` agent when the user has
   asked for agent reviews; otherwise go through the checklist in `.claude/agents/data-safety-reviewer.md` yourself.

Use test notes only. `localhost:3000` has its own storage, separate from the installed extension.

One ESLint warning (BOM in `src/models/appMode.ts`) was there before; anything else is new.
