# SenNotes

Unlimited notes, organized into sections, with instant search. Everything stays on your device.

SenNotes runs as a website and as a Chrome extension popup, built from the same code.

## Features

- Sections with colours, drag-and-drop ordering and pinned notes
- Rich text: headings, lists, checklists, links, quotes and highlighted code blocks
- Search across every note (Ctrl K)
- Light, dark and system themes with five accents
- JSON backup and restore, and single notes as HTML

Notes are stored in the browser. Clearing browsing data deletes them, so export a backup first (Settings → Export all).

## Development

```bash
npm install
npm start
```

| Command | Result |
| --- | --- |
| `npm start` | Site at http://localhost:3000 |
| `npm test` | Tests in watch mode |
| `npm run build` | Site in `build/` |
| `npm run build:extension` | Extension in `build/` (Linux and macOS shells) |

To try the extension, build it, open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and select
`build/`.

## Documentation

- [Architecture](docs/architecture.md)
- [Data model](docs/data-model.md)
- [UI and styling](docs/ui-and-styling.md)
- [Known issues](docs/known-issues.md)

[CLAUDE.md](CLAUDE.md) and `.claude/` hold instructions for Claude Code.
