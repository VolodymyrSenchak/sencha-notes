import { IDBPDatabase } from "idb";
import { SyncStatus } from "../sync/status";
import { SyncRecord, SyncState } from "../sync/types";
import { createDbFactory } from "./dbStorage";

const STATE_ID = "state";
const STATUS_ID = "status";

// Opened on first use, so nothing is created for people who never turn sync on. Separate from `notesDB`, so that
// database keeps its version.
let dbPromise: Promise<IDBPDatabase<any>> | null = null;
const openSyncDb = () => (dbPromise ??= createDbFactory("syncDB", "records", "state"));

const write = async (clear: boolean, state: SyncState | null, records: SyncRecord[]) => {
  const tx = (await openSyncDb()).transaction(["records", "state"], "readwrite");
  // A failed request aborts the transaction, so `tx.done` reports it for all of them.
  const ignore = () => undefined;
  if (clear) {
    tx.objectStore("records").clear().catch(ignore);
    tx.objectStore("state").delete(STATE_ID).catch(ignore);
  }
  if (state) tx.objectStore("state").put({ ...state, id: STATE_ID }).catch(ignore);
  records.forEach((record) => tx.objectStore("records").put(record).catch(ignore));
  await tx.done;
};

export const syncStorage = {
  load: async (): Promise<{ state: SyncState | null; records: SyncRecord[] }> => {
    const tx = (await openSyncDb()).transaction(["records", "state"]);
    const [stored, records] = await Promise.all([
      tx.objectStore("state").get(STATE_ID),
      tx.objectStore("records").getAll(),
    ]);
    if (!stored) return { state: null, records };
    const { id, ...state } = stored;
    return { state, records };
  },
  save: (state: SyncState | null, records: SyncRecord[]) => write(false, state, records),
  reset: (state: SyncState | null) => write(true, state, []),

  // Kept by `reset`: being connected is the user's choice, not something learned from Drive.
  loadStatus: async (): Promise<SyncStatus> => {
    const stored = await (await openSyncDb()).get("state", STATUS_ID);
    if (!stored) return { connected: false };
    const { id, ...status } = stored;
    return status;
  },
  saveStatus: async (status: SyncStatus) => {
    await (await openSyncDb()).put("state", { ...status, id: STATUS_ID });
  },
};
