# Google Drive sync: design

**Status: design agreed 24 December 2026. Built, and part of both extension builds since version 2.1.0.0. Not published
yet. The checks against real Drive under "Testing" are still open.**

## Goal

Notes made in the Chrome extension on one machine appear on the user's other machines, through the user's own Google
Drive. No server, and the developer can never see anyone's notes.

**In scope:** the extension in Chrome. Sync is off until the user connects.
**Not in scope:** the website, Edge and Brave, sharing, live co-editing, syncing settings, end-to-end encryption.

## Principles

1. **When in doubt, keep both.** A duplicate is an annoyance; a missing note is permanent.
2. **IndexedDB stays the main copy.** Everything works offline, and a sync failure never blocks editing.
3. **Missing is not deleted.** Something absent from Drive is uploaded again. Only an explicit deletion record deletes.
4. **Clocks never decide a winner.** Machines disagree about the time, and `updatedAt` is missing on v1 notes.
5. **With sync off, nothing changes.** No network calls and no writes to existing records.

## Overview

```
popup (React) ──message: "changed" / "sync now"──▶ background worker ──▶ Drive appDataFolder
      ▲                                              │        │
      └────────BroadcastChannel: "notes updated"─────┘        └─ syncDB (what was last synced)
                         both read and write notesDB
```

Only the worker syncs, so there is one engine per machine. It holds a Web Lock for each pass.

A pass is: list Drive files → download the changed ones → merge → save locally → upload local changes.

## Prerequisite: safe local writes

**Built.** Before this, each open copy saved whole sections
from its cache, so the popup's next keystroke could have erased what the worker just saved.

- **Change notes inside a transaction.** Store operations re-read the section from IndexedDB, change only the affected
  note or field, and write it back in one transaction. The UI still updates the cache first.
- **Moves use one transaction** covering both sections. This also fixes the known duplicate-on-interrupted-move issue.
- **Import uses the same path**, replacing its direct `sectionsService` writes.
- **Other open copies refresh** through a `BroadcastChannel`. If a local write happens during a refresh, read again.

This is useful without sync: two open copies stop overwriting each other's *different* notes. If both edit the same
note, the last write still wins.

### The open editor

Quill is uncontrolled, so an open editor would keep showing old text and then save it over a synced change. Two parts:

- When a synced change arrives for the open note, load it into Quill with source `"api"` and restore the cursor. Update
  the title too, which is local state in `NoteEditor`.
- To cover a keystroke that lands first, sync sets a new optional field, `SectionPage.remoteRev`, whenever it saves
  downloaded text. The editor remembers the value it loaded and passes it with each save. If the stored value differs,
  the transaction keeps the stored text as a conflict copy, then saves what was typed.

`remoteRev` is local only. It is never uploaded or counted as a change.

## Files in Drive

Everything is in `appDataFolder`, which is hidden and readable only by this app.

| File | Content |
| --- | --- |
| `vault.json` | `format` (1), `vaultId`, `closed?` |
| `section-<id>.json` | `name`, `color`, `displayOrder`, `isInbox`, `createdAt`, `order` (note id → index) |
| `note-<id>.json` | `sectionId`, `name`, `content`, `pinned`, `createdAt`, `updatedAt` |

Section and note files also carry:

- `rev`: a new random id for every upload.
- `counters`: for each machine, the number of its latest upload that this version includes. This shows whether a version
  was built on ours or overwrote it. (A list of earlier `rev` values would run out after ten minutes of typing.)
- `deleted?`: marks a deletion record. Note content is blanked; a section keeps its name and colour so it can be revived.

Why this shape:

- **One file per note**, because Drive v3 documents no conditional writes. Two machines then only collide when they
  change the same note.
- **Order is in the section file**, because moving, duplicating and restoring renumber the whole section. That would
  otherwise upload every note in it.
- **Unknown fields are preserved** when merging. A `format` higher than the app supports stops sync and asks the user to
  update.

Drive allows duplicate names. If two files have the same name, merge them, save to the one with the lowest file id, then
delete the other.

## Local sync state

A separate database, `syncDB`. `notesDB` stays at version 1, so there is no upgrade risk to existing notes.

| Store | Content |
| --- | --- |
| `records` | Per file: `fileId`, `md5`, `rev`, `data` as last synced (the **base**), and `pending` during an upload |
| `state` | `machineId`, `uploads` (highest reserved number) and `vaultId`. Status and errors come with step 3 |

Local changes are found by comparing `notesDB` with the base:

| `notesDB` compared with base | Meaning |
| --- | --- |
| Present, not in base | Created |
| Different | Edited |
| Missing, but live in base | Deleted |
| Present, but deleted in base | Restored with Undo |

So `useNotesStore` doesn't need to track edits or deletions for sync, and a missed notification can't lose a change.
`updatedAt` is ignored in this comparison.

## Merge rules

Drive reports an `md5Checksum` per file, so only changed files are downloaded. Each is compared with base and local:

| Remote | Local | Result |
| --- | --- | --- |
| Unchanged | Changed | Upload |
| Changed, includes our version | Unchanged | Take remote |
| Changed, includes our version | Changed | Merge field by field |
| Changed, **doesn't** include our version | Any | Our upload was overwritten: merge with no base |
| Same data as local | Any | Update base only |

**Merging fields.** A field changed on one side takes that value. If both changed it, local wins, except for note text.
`order` merges per note id. `updatedAt` takes the later value, for display only.

**Text changed on both sides.** The local text stays in the note, so nothing changes under someone who is typing. The
remote text becomes a new note beside it, "Title (conflict copy)". The copy is saved first, and its id is derived from
the note id and remote `rev`, so a retry can't create a second one.

**Deleted on one side, edited on the other.** The edit wins. If its section was deleted, the section is revived.
Reordering sections or notes doesn't count as an edit. If a section is deleted but its notes are unchanged, the other
machine is probably still deleting them, so the section stays until the next pass.

**Two Inboxes.** Every machine has its own, so this happens on almost every first sync. The oldest one is kept (`id`
breaks ties), notes from the other move into it, and the other is marked deleted. The saved selection
names the old section, and the worker can't change it (`localStorage` isn't available there). So `store.current`
finds the note by its id alone.

**Two sections with the same name.** Both are kept. They may be unrelated, and the user can combine them.

**The same note id in two local sections**, left by an old interrupted move. If base shows where it was, keep the new
location, provided the content is identical. Otherwise give the second one a new id.

**A note whose section hasn't arrived.** Leave it, and its base, for the next pass.

## Surviving interruption

The worker can be stopped at any point, so every step must be safe to repeat.

1. **Saving locally:** in the transaction, check that the note still matches what was merged. If not, skip it until the
   next pass. Update base only after the local save succeeds.
2. **Uploading:** store `pending` (`rev` and data) first, and check `md5` again just before uploading. Afterwards, turn
   `pending` into base. If a later pass finds the `pending` revision in Drive, that upload had succeeded.
3. **Order:** sections, new notes (including conflict copies), changed notes, deleted notes, deleted sections.
4. **Upload numbers** are reserved and saved before a pass's first upload. If one were used twice, another machine's
   version would look like our own and its text could be lost.

**Remaining gap:** two machines can upload the same note within the same moment. The overwritten machine still has its
version, notices on its next sync and makes a conflict copy. If it never syncs again, that version stays only there.

## Safeguards

- **Large deletions pause sync.** If a pass would delete more than 10 notes *and* over half of them, on either side, ask
  first: "Delete 42 notes on all your machines?" with the option to restore them.
- **First connection is a union.** With no base, nothing can be read as a deletion.
- **A different `vaultId`** (another Google account, or a recreated folder) discards base and starts as a first
  connection.
- **A copied or restored browser profile** takes a new machine id when Drive has a higher upload number than it remembers.
- **Downloaded files are untrusted.** Validate and repair them like imports. Skip and report bad ones; never delete them.

## When sync runs

| Trigger | How |
| --- | --- |
| Popup opens | Message to the worker, immediately |
| Note changes | A message for every save, because the popup may close right after it. The worker waits 3 seconds |
| Popup closes early | A 30-second alarm, set on the first unsynced change |
| Nothing open | Alarm every 15 minutes, so notes are usually current when the popup opens |

Chrome stops an idle worker after 30 seconds, so the timer is only an optimisation; the alarm is the guarantee. State
lives in `syncDB`, never in worker variables.

Rate limits and server errors retry with increasing delays. Pasted images are stored inside notes, so large notes need
Drive's resumable upload.

## Sign-in

- `chrome.identity.getAuthToken` with one scope: `https://www.googleapis.com/auth/drive.appdata`.
- The worker makes the interactive call, because the popup may close when the Google window opens.
- Later calls are non-interactive. On a 401, remove the cached token and retry once, then show "Reconnect".
- Tokens are never stored or logged by the app.
- Settings shows the connected address, from Drive's `about` request. It needs no extra permission.

Manifest changes: `identity` and `alarms` permissions, an `oauth2` section, and a new description, because "keep it all
on your device" would no longer be true for everyone.

Use a **separate Google Cloud project and extension ID for development**, so test builds can't touch real notes.

## User interface

A "Sync" group in Settings:

| State | Shows |
| --- | --- |
| Off | What sync is, in two sentences. **Connect** first explains what happens, then opens Google's window |
| On | "Synced 2 min ago" and the account address, **Sync now**, **Disconnect** |
| Problem | Plain reason and one action: "Google Drive is full", "Sign in again to keep syncing" |
| Worker doesn't answer | **Restart SenNotes**, which reloads the extension |

- The editor's "Saved" keeps meaning saved on this machine.
- Outside Settings, show sync only when it needs the user. A sign above the sidebar's footer covers: sign in again, Drive
  full, outdated version, closed on another machine, and the mass-deletion question. It opens Settings at the Sync
  group. Problems that are retried by themselves (offline, busy, unknown) appear only in Settings.
- After a close on another machine, **Keep sync off** clears the message, so the sign doesn't stay for good.
- A conflict shows a toast: "Edited on two machines. Both versions kept."

**Disconnect** keeps notes on this machine and in Drive, and clears `syncDB`. It must not revoke Google access: access
belongs to the account, so revoking it is expected to sign out the user's other machines too (not tested). Reconnecting is a first connection, so
notes deleted in between come back.

**Delete synced notes from Drive** is a separate, confirmed action. It leaves `vault.json` with `closed: true`, which
tells other machines to disconnect. Without that marker they would upload everything again. Offer it when disconnecting,
because removing the app's access does not delete the files.

## Privacy

- The privacy policy (`public/privacy.html`) and store disclosure must say that notes go to the user's own Drive and
  never to the developer.
- Notes are not end-to-end encrypted: Google can technically read them, as with any Drive file.
- Drive may keep earlier versions of a file for a while, so deleted text might not disappear at once.

## Code layout

| Path | Purpose |
| --- | --- |
| `src/sync/merge.ts` | Pure merge rules: no network, no database |
| `src/sync/records.ts` | Converts sections to and from sync records |
| `src/sync/engine.ts` | One pass, given a local store and a remote |
| `src/sync/driveClient.ts` | Drive requests, retries, uploads |
| `src/storage/syncStorage.ts` | `syncDB` |
| `src/background/index.ts` | Messages, alarms, lock, sign-in |
| `src/hooks/useSync.ts` | Status and actions for the UI |
| `src/background/syncController.ts` | When to sync, retries and status. No Chrome APIs, so it can be tested |
| `src/sync/status.ts` | Messages between the app and the worker |

`public/background.js` is copied as is, and CRA can't bundle a second entry point. `scripts/build-extension.js` runs
`esbuild` after CRA to replace it, and adds the permissions and the Google client id to the manifest. Both the app and
the worker turn sync on only if the manifest has `oauth2`, so the website has none.

## Testing

- **Merge rules:** one unit test per table row and rule above.
- **Simulation:** several virtual machines and an in-memory Drive, with random edits, moves, deletions, overlapping
  passes and a stop after any step. Once all have synced, they must match, and no text may vanish unless a later edit or
  a deletion that had seen it replaced it.
- **Storage:** transactions tested with `fake-indexeddb` (new dev dependency), including v1 data.
- **In Chrome:** `npm run test:sync` runs two profiles against a fake Drive: connecting, conflicts, closing the popup
  after typing, everything that shows a sign, and disconnecting.
- **Updating from a version without sync:** tested by replacing the files of an unpacked extension. While Chrome runs,
  the new worker takes over. If the files change while Chrome is closed, Chrome keeps the old worker until the extension
  is reloaded, hence the restart button. Store updates work differently and couldn't be tested here.
- **By hand, against real Drive:** first connection, the same note edited offline on both, a note over 5 MB, and closing
  the popup during sign-in. The fake Drive can't answer for Google.

## Plan

| Step | Result | Ships alone |
| --- | --- | --- |
| 0. Spike | Answers the questions below, throwaway code | No |
| 1. Safe local writes | Transactions, refresh between copies | Yes |
| 2. Merge and engine | Fully tested against an in-memory Drive | No |
| 3. Drive and worker | Real sync, development build only | No |
| 4. UI and own use | Two weeks on your own machines, with exported backups | No |
| 5. Release | Policy, disclosure, OAuth set to production, store review | Yes |

### Spike results

Run in Chrome against real Google on 25 December 2026, using a throwaway extension:

| Question | Result |
| --- | --- |
| Does interactive `getAuthToken` work from the worker? | Yes. The popup stayed open, so closing it midway is untested |
| Do Drive requests work without host permissions? | Yes: create, update, list, download and delete |
| Do ids chosen in advance work in `appDataFolder`? | Yes, so a repeated create can't make a duplicate |
| Does `md5Checksum` change on update, and does the list show it at once? | Yes |
| Does revoking access delete the app folder? | No, the file was still there after signing in again |
| Can the account address be shown without `identity.email`? | Yes |

If the popup closes during sign-in and the worker is stopped, the next popup should check for a token without prompting
before it shows "Connect" again.

## Sources

- [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth): `drive.appdata` is
  non-sensitive
- [Drive app data folder](https://developers.google.com/workspace/drive/api/guides/appdata)
- [Drive files resource](https://developers.google.com/workspace/drive/api/reference/rest/v3/files)
- [chrome.identity](https://developer.chrome.com/docs/extensions/reference/api/identity)
- [Service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)
