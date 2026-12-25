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

export const SyncSettings: React.FC = () => {
  const app = useNotes();
  const { available, status, send } = app.sync;
  if (!available || !status) return null;

  const { connected, account, activity, problem, confirm, unreadable } = status;
  const synced = relativeTime(status.lastSyncedAt);
  const problemText =
    !connected && problem === "sign-in" ? "Google sign-in didn’t finish." : problem && PROBLEMS[problem];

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
    <div className="vn-data">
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
            <button
              type="button"
              className="vn-btn"
              disabled={!!activity}
              onClick={() => send({ type: "resolve", deletions: "restore" })}
            >
              Restore them
            </button>
            <button
              type="button"
              className="vn-btn is-danger"
              disabled={!!activity}
              onClick={() => send({ type: "resolve", deletions: "allow" })}
            >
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
            disabled={!!activity}
            onClick={() => send({ type: "connect" })}
          >
            {activity ? "Connecting…" : connected ? "Sign in" : "Connect Google Drive"}
          </button>
        ) : (
          <button type="button" className="vn-btn" disabled={!!activity} onClick={() => send({ type: "sync" })}>
            Sync now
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
