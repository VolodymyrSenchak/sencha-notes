import { useRef } from "react";
import { relativeTime } from "../../common/utils/notes";
import { SyncProblem } from "../../sync/status";
import { useNotes } from "../NotesApp/NotesContext";

const PROBLEMS: Record<SyncProblem, string> = {
  "sign-in": "Sign in again to keep syncing.",
  offline: "Can’t reach Google Drive. Your notes are saved here and will sync later.",
  "drive-full": "Google Drive is full. Free up space to keep syncing.",
  busy: "Google Drive is busy. Trying again soon.",
  outdated: "Another machine uses a newer version of SenNotes. Update this one to keep syncing.",
  closed: "The synced notes were deleted from Google Drive on another machine. Your notes are still here.",
  unknown: "Syncing didn’t work. Your notes are saved here. Trying again soon.",
};

const CONNECT_FAILED: Partial<Record<SyncProblem, string>> = {
  "sign-in": "Google sign-in didn’t finish.",
  offline: "Can’t reach Google Drive. Check your connection and try again.",
  busy: "Google Drive is busy. Try again in a moment.",
  unknown: "Connecting didn’t work. Try again.",
};

export const SyncSettings: React.FC = () => {
  const app = useNotes();
  const groupRef = useRef<HTMLDivElement>(null);
  const { available, status, unreachable, send, restart } = app.sync;
  if (!available) return null;

  if (!status) {
    if (!unreachable) return null;
    // After an update Chrome can keep running the previous version's worker, which knows nothing about sync.
    return (
      <div className="vn-data vn-sync-group" role="group" aria-label="Sync">
        <div className="vn-field-label">Sync</div>
        <p className="vn-data-warn" role="alert">
          Sync couldn’t start. Restarting SenNotes should fix it. Your notes are saved.
        </p>
        <div className="vn-data-actions">
          <button type="button" className="vn-btn" onClick={restart}>
            Restart SenNotes
          </button>
        </div>
      </div>
    );
  }

  const { connected, account, activity, problem, confirm, unreadable } = status;
  const synced = relativeTime(status.lastSyncedAt);
  const problemText = problem && (connected || problem === "closed" ? PROBLEMS[problem] : CONNECT_FAILED[problem]);

  const connectLabel = connected ? "Sign in" : problem === "closed" ? "Connect again" : "Connect Google Drive";

  // aria-disabled instead of disabled, which would drop keyboard focus each time a sync starts.
  const whenIdle = (action: () => void) => ({ "aria-disabled": !!activity, onClick: () => !activity && action() });

  const resolve = (deletions: "allow" | "restore") => {
    groupRef.current?.focus(); // The buttons are about to disappear.
    send({ type: "resolve", deletions });
  };

  const connect = () =>
    app.setConfirm({
      title: "Connect Google Drive?",
      body: (
        <>
          <ul>
            <li>Your notes are copied to a hidden folder in your Google Drive. SenNotes can’t see your other files.</li>
            <li>They are combined with notes already synced from your other machines. Nothing is deleted.</li>
            <li>The developer can’t see your notes. They aren’t end-to-end encrypted, so Google technically can.</li>
            <li>Google will ask you to sign in. Use the same account on every machine.</li>
          </ul>
          <a href="https://notes.vsen.app/privacy.html" target="_blank" rel="noreferrer">
            Privacy policy
          </a>
        </>
      ),
      confirmLabel: "Continue to Google",
      isSafe: true,
      onConfirm: () => {
        app.setConfirm(null);
        send({ type: "connect" });
      },
    });

  const deleteSynced = () =>
    app.setConfirm({
      title: "Delete synced notes from Google Drive?",
      body: "Syncing stops on all your machines. Notes already on each machine stay there.",
      confirmLabel: "Delete from Drive",
      onConfirm: () => {
        app.setConfirm(null);
        send({ type: "delete-synced" });
      },
    });

  return (
    <div ref={groupRef} className="vn-data vn-sync-group" role="group" aria-label="Sync" tabIndex={-1}>
      <div className="vn-field-label">Sync</div>
      {connected ? (
        <p role="status">
          {account && `${account} · `}
          {activity ? "Syncing…" : synced ? `Synced ${synced}` : "Not synced yet"}
        </p>
      ) : (
        <p>Sync your notes through your own Google Drive. They go into a hidden folder that only SenNotes can open.</p>
      )}

      {problemText && !activity && (
        <p className="vn-data-warn" role="alert">
          {problemText}
        </p>
      )}
      {!!unreadable && (
        <p className="vn-data-warn">
          {unreadable === 1 ? "1 note" : `${unreadable} notes`} in Google Drive can’t be read and won’t be synced.
        </p>
      )}

      {confirm && (
        <div className="vn-import" role="alert">
          <p>
            {confirm.from === "this-machine"
              ? `You deleted ${confirm.count} notes here. Delete them on all your machines?`
              : `${confirm.count} notes were deleted on another machine. Delete them here too?`}{" "}
            Syncing is paused until you choose.
          </p>
          <div className="vn-data-actions">
            <button type="button" className="vn-btn" {...whenIdle(() => resolve("restore"))}>
              Restore them
            </button>
            <button type="button" className="vn-btn is-danger" {...whenIdle(() => resolve("allow"))}>
              Delete {confirm.count}
            </button>
          </div>
        </div>
      )}

      <div className="vn-data-actions">
        {!connected || problem === "sign-in" ? (
          <button
            type="button"
            className="vn-btn is-primary"
            {...whenIdle(connected ? () => send({ type: "connect" }) : connect)}
          >
            {activity ? "Connecting…" : connectLabel}
          </button>
        ) : (
          <button type="button" className="vn-btn" {...whenIdle(() => send({ type: "sync" }))}>
            Sync now
          </button>
        )}
        {!connected && problem === "closed" && (
          <button type="button" className="vn-btn" {...whenIdle(() => send({ type: "disconnect" }))}>
            Keep sync off
          </button>
        )}
        {connected && (
          <button type="button" className="vn-btn" onClick={() => send({ type: "disconnect" })}>
            Disconnect
          </button>
        )}
      </div>
      {connected && (
        <button type="button" className="vn-data-link" onClick={deleteSynced}>
          Delete synced notes from Google Drive…
        </button>
      )}
    </div>
  );
};
