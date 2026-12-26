/** Why syncing isn't working. Each one needs its own message in Settings. */
export type SyncProblem = "sign-in" | "offline" | "drive-full" | "busy" | "outdated" | "closed" | "unknown";

export class SyncError extends Error {
  constructor(readonly problem: SyncProblem, message: string) {
    super(message);
  }
}

export interface SyncStatus {
  connected: boolean;
  account?: string;
  lastSyncedAt?: number;
  problem?: SyncProblem;
  /** Failed passes in a row. */
  failures?: number;
  /** Nothing is synced until the user answers. */
  confirm?: { count: number; from: "this-machine" | "another-machine" };
  /** Number of files in Drive that can't be read. */
  unreadable?: number;
  /** What the worker is doing right now. Never stored. */
  activity?: "connecting" | "syncing";
}

export type SyncAttention =
  | "confirm-deletions"
  | Extract<SyncProblem, "sign-in" | "drive-full" | "outdated" | "closed">;

/** What only the user can solve, or null. Problems that go away by themselves are shown in Settings alone. */
export const syncAttention = ({ connected, problem, confirm }: SyncStatus): SyncAttention | null => {
  if (problem === "closed") return problem;
  // Without a connection, "sign-in" only means that the user closed Google's window.
  if (!connected) return null;
  if (problem === "sign-in" || problem === "drive-full" || problem === "outdated") return problem;
  return confirm ? "confirm-deletions" : null;
};

/** Messages from the app to the background worker. Each is answered with a `SyncStatus`. */
export type SyncRequest =
  | { type: "status" | "connect" | "sync" | "changed" | "disconnect" | "delete-synced" }
  | { type: "resolve"; deletions: "allow" | "restore" };

/** Messages from the worker to every open copy of the app. */
export interface SyncEvent {
  status: SyncStatus;
  /** Set when a sync kept second versions of notes that were edited on two machines. */
  conflictCopies?: number;
}

export const SYNC_CHANNEL = "sennotes-sync";
