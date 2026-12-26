# SenNotes

Unlimited notes, organized into sections, with instant search. Notes stay on your device, and the Chrome extension can
sync them through your own Google Drive if you turn that on.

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
| `npm run build:extension` | Extension in `build/` |
| `npm run build:extension:dev` | Extension for testing in `build-dev/`, with its own storage and Google project |

To try the extension, build it, open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and select
`build/`.

## Documentation

- [Architecture](docs/architecture.md)
- [Data model](docs/data-model.md)
- [UI and styling](docs/ui-and-styling.md)
- [Known issues](docs/known-issues.md)

[CLAUDE.md](CLAUDE.md) and `.claude/` hold instructions for Claude Code.
