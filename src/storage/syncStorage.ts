import { IDBPDatabase } from "idb";
import { SyncRecord, SyncState, SyncStore } from "../sync/types";
import { createDbFactory } from "./dbStorage";

const STATE_ID = "state";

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
    tx.objectStore("state").clear().catch(ignore);
  }
  if (state) tx.objectStore("state").put({ ...state, id: STATE_ID }).catch(ignore);
  records.forEach((record) => tx.objectStore("records").put(record).catch(ignore));
  await tx.done;
};

export const syncStorage: SyncStore = {
  load: async () => {
    const tx = (await openSyncDb()).transaction(["records", "state"]);
    const [stored, records] = await Promise.all([
      tx.objectStore("state").get(STATE_ID),
      tx.objectStore("records").getAll(),
    ]);
    if (!stored) return { state: null, records };
    const { id, ...state } = stored;
    return { state, records };
  },
  save: (state, records) => write(false, state, records),
  reset: (state) => write(true, state, []),
};
