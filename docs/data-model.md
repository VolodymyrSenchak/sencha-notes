# Data model

Types are in `src/models/`. Real users have data in these formats, some of it written by v1.

## IndexedDB: `notesDB`, version 1, store `sections` (key `id`)

**Section**

| Field | Notes |
| --- | --- |
| `id`, `name`, `pages`, `createdAt` | Always present. `createdAt` is a `Date`, but a string after a JSON import |
| `displayOrder?` | User's order; sections without it go last, by `createdAt` |
| `color?` | If missing, `sectionColor()` derives a stable one from the id |
| `isInbox?` | At most one section; always listed first, can't be deleted or renamed |

**SectionPage** (called a "note" in the UI)

| Field | Notes |
| --- | --- |
| `id`, `name`, `content.text` | `name` can be empty (shown as "Untitled"); `text` is Quill HTML |
| `index` | Sort order within the section. Can be negative: new Inbox notes go on top |
| `pinned?`, `createdAt?`, `updatedAt?` | Timestamps are epoch milliseconds, missing on v1 notes |

Array order in `pages` means nothing. Always sort with `orderPages()` and `orderSections()`.

`remoteRev?` on a page is set by sync when it saves downloaded text. It is only used on this machine.

## IndexedDB: `syncDB`, version 1

What this machine last synced: stores `records` and `state`, described in [sync-design.md](sync-design.md). `state` also
holds the connection status. Only builds with sync create it. It is safe to lose: the user connects again, and that counts
as a first connection. Never put notes only here.

## localStorage

| Key | Content |
| --- | --- |
| `app-settings-v2` | Current settings |
| `app-settings` | v1 settings; read once to migrate, never written or deleted |
| `active-section` | Open note: `{ sectionId, sectionPageId }`, same shape as v1 |
| `vn-open-sections` | Ids of expanded sections, and `inbox` if the Inbox is; absent until the user toggles one |

## Compatibility rules

1. Fields added after v1 are optional, and code must handle them being absent.
2. Loading never writes. A test checks this ("loads v1 data without writing anything").
3. Derive missing values when reading instead of backfilling records.
4. `createDbFactory` opens version 1 and its `upgrade` creates every store unconditionally. Adding a store means raising
   the version *and* making `upgrade` depend on the old version, or existing users will fail to open their notes.

## Inbox

Created on demand by `ensureInbox()`. If a section named "inbox" (any case) already exists, it is marked as the Inbox
instead of creating a second one.

## Import and export

The file is a JSON array of sections, unchanged since v1, so old backups must keep importing.

- `validateSectionsFile` rejects files with the wrong shape. `repairSection` then fills in missing ids, page names, text
  and `index`, so a stored record always has its required fields.
- A section with the same name (ignoring case and outer spaces) is **replaced**, not merged. The UI warns first.
- If the id already belongs to a different section, the import gets a new id.
- The whole import is one transaction, so a failure leaves the existing notes untouched.
- `isInbox` survives only if it wouldn't create a second Inbox.
- `mergeImport` works out the result, `sectionsService.changeSections` saves it, then `store.reload()` shows it.
