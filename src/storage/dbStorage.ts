import { IDBPDatabase, openDB } from "idb";
import { uniq } from "lodash";

export function createDbFactory(
  dbName: string,
  ...storesNames: string[]
): Promise<IDBPDatabase<any>> {
  return openDB(dbName, 1, {
    upgrade(db) {
      for (const storeName of storesNames) {
        db.createObjectStore(storeName, { keyPath: "id" });
      }
    },
  });
}

export class DbStoreTable<T extends { id: string }> {
  constructor(
    private readonly tableName: string,
    private readonly dbPromise: Promise<IDBPDatabase<any>>
  ) {}

  async getAll(): Promise<T[]> {
    return (await this.dbPromise).getAll(this.tableName);
  }

  /**
   * Reads records, passes them to `update` and stores the result, all in one transaction: either everything is saved
   * or nothing is, and no other tab or popup can write in between.
   *
   * `keys` limits which records are read; null reads all. `update` must be synchronous and must return unchanged
   * records as the same objects. New or replaced objects are written, and records it leaves out are deleted.
   */
  async change(keys: string[] | null, update: (records: T[]) => T[]): Promise<T[]> {
    const tx = (await this.dbPromise).transaction(this.tableName, "readwrite");
    // A failure is reported by the catch below; this only stops a second, unhandled rejection.
    tx.done.catch(() => undefined);

    try {
      const before: T[] = keys
        ? (await Promise.all(uniq(keys).map((key) => tx.store.get(key)))).filter((record) => record !== undefined)
        : await tx.store.getAll();
      const after = update(before);

      const written = after.filter((record) => !before.includes(record));
      const removed = before.filter((record) => !after.some((kept) => kept.id === record.id));
      // A failed request aborts the transaction, so `tx.done` reports it for all of them.
      const ignore = () => undefined;
      written.forEach((record) => tx.store.put(record).catch(ignore));
      removed.forEach((record) => tx.store.delete(record.id).catch(ignore));
      await tx.done;
      return after;
    } catch (e) {
      try {
        tx.abort();
      } catch {
        // The transaction has already ended, so there is nothing to undo.
      }
      throw e;
    }
  }
}
