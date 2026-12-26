import { SyncAttention, syncAttention } from "../../sync/status";
import { useNotes } from "../NotesApp/NotesContext";
import { Icon } from "../ui/Icon";

const LABELS: Record<SyncAttention, string> = {
  "confirm-deletions": "Sync needs your answer",
  "sign-in": "Sign in to keep syncing",
  "drive-full": "Google Drive is full",
  outdated: "Update to keep syncing",
  closed: "Sync was turned off",
};

/** Shown only while sync needs the user. Opens Settings, which explains the problem and has the buttons. */
export const SyncSign: React.FC = () => {
  const app = useNotes();
  const { available, status } = app.sync;
  if (!available) return null;
  const attention = status && syncAttention(status);

  // The empty region stays in the page, because screen readers only announce changes inside an existing one.
  return (
    <div role="status">
      {attention && (
        <button type="button" className="vn-sync-sign" onClick={() => app.setOverlay("sync")}>
          <Icon name="alert" size={14} stroke={2} />
          <span>{LABELS[attention]}</span>
          <Icon name="chevron" size={13} stroke={2} />
        </button>
      )}
    </div>
  );
};
