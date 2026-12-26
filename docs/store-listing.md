# Chrome Web Store texts

For the first version with Google Drive sync (2.1.0.0). Paste these into the Developer Dashboard. The short description
comes from `scripts/release-manifest.json`.

## Description: what to replace

The current text says that notes are stored only in the browser and that the extension asks for no permissions. Neither
is true for everyone any more. Replace the "Private by design" paragraph with these two:

> • Private by design
> Your notes are stored in your browser, on your device. No SenNotes account, no ads, no tracking, and the developer can
> never see your notes. Export a backup file any time and import it on another computer.
>
> • Sync, if you want it
> Connect your own Google Drive in Settings and your notes appear in Chrome on your other computers. Sync is off until
> you turn it on. SenNotes can open only its own hidden folder in your Drive, never your other files. If you edit the
> same note on two computers, both versions are kept.

Under "Stay safe", add:

> • Optional sync through your own Google Drive

## Privacy tab

**Single purpose**

> SenNotes is a notes app in the browser toolbar: it lets the user write, organize and search their own notes.

**Why `identity` is needed**

> Used only when the user chooses to connect Google Drive in Settings. It opens Google's sign-in and gets access to the
> extension's own hidden app folder (the drive.appdata scope), where the user's notes are synced.

**Why `alarms` is needed**

> Used only while Google Drive sync is on. It syncs notes every 15 minutes, and finishes a sync if the popup was closed
> right after typing.

**Remote code:** No, I am not using remote code. Everything that runs is in the package.

**Data usage.** The form counts data that leaves the device, even when it goes only to the user's own Drive. No category
fits notes exactly. Suggested answers, on the side of telling too much:

| Category | Tick | Reason |
| --- | --- | --- |
| Personally identifiable information | Yes | The Google account's email address, shown in Settings |
| Website content | Yes | The closest match for notes: text, images and links |
| Everything else | No | Not handled. Chrome does the sign-in, so SenNotes never sees a password |

Tick all three statements: data is not sold, not used for unrelated purposes, and not used for creditworthiness.

**Privacy policy:** https://notes.vsen.app/privacy.html
