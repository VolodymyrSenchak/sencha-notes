# UI and styling

## Styles

Plain SCSS with global class names, prefixed `vn-`. State classes are `is-*` (`is-primary`, `is-danger`, `is-error`).
Each component has its own `.scss`; controls used in several places (`vn-ib` icon button, `vn-btn`, `vn-dot`, `vn-group`,
`vn-scrim`, `vn-sr` for screen-reader-only text) are in `styles/global.scss`.

`styles/tokens.scss` holds colours, type sizes, spacing, radii, shadows, layout sizes and motion as `--vn-*` variables.

## Themes

`App.tsx` sets these on `<html>`:

| Setting | Effect |
| --- | --- |
| `theme` | `data-theme="light"` or `"dark"`; removed for "system" |
| `accent` | `data-accent` |
| `size` | `data-size`: 650×500, 700×550 or 780×600 px. Extension only |
| `textSize` | `--vn-text-zoom`, applied to the note area only |

**Dark values are written twice** in `tokens.scss`: once under `prefers-color-scheme` (for "system") and once under
`data-theme="dark"`. Change both. Accents are also repeated in `ACCENTS` in `services/themes.ts`, for the swatches.

Code highlighting colours are at the top of `Editor.scss`.

## Layers

| z-index | Element |
| --- | --- |
| 10 | Scrim |
| 11 | Search palette, settings sheet |
| 20 | Confirm dialog |
| 30 | Menu |
| 40 | Toast |

## Menus

There is one menu at a time. Open it with `app.openMenu({ anchor, items, label })`, using `anchorFromElement()` for a
button or the pointer position for a right-click. Items can be actions, dividers, nested lists (`children`) or `custom`
content. A custom item must call `app.closeMenu()` itself. The menu closes when the open note changes.

## Keyboard

| Keys | Action | Where |
| --- | --- | --- |
| Ctrl/Cmd K | Toggle search | `notesApp.tsx` |
| Alt N | New note (Chrome reserves Ctrl N) | `notesApp.tsx` |
| Esc | Close the overlay | `notesApp.tsx` |
| Ctrl/Cmd Enter | In search: create a note from the query | `SearchPalette.tsx` |
| Alt Shift N | Open the extension (user can change it) | `public/manifest.json` |

Global shortcuts listen in the capture phase, so they run before component handlers, and `stopPropagation()` in a
component can't block them.

## Accessibility

Existing patterns to keep: `aria-label` on icon buttons, `aria-pressed` on toggles, arrow keys in menus and search,
focus placed in dialogs when they open and returned when a confirmation closes, `role="alert"` for errors, and
reduced-motion support in `global.scss`. The toast timer pauses on hover and focus so that Undo stays reachable.
Buttons that are briefly unavailable while focused, such as "Sync now", use `aria-disabled`: `disabled` would drop the
focus.
