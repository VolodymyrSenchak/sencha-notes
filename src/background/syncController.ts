import { deleteSyncedNotes, syncOnce, SyncOptions } from "../sync/engine";
import { SyncError, SyncEvent, SyncProblem, SyncRequest, SyncStatus } from "../sync/status";
import { LocalNotes, Remote, SyncStore } from "../sync/types";

const DEBOUNCE_MS = 3000;
const SOON_MINUTES = 0.5;
const MAX_RETRY_MINUTES = 15;
const MAX_PASSES = 3;

export interface SyncControllerDeps {
  local: LocalNotes;
  store: SyncStore & { loadStatus(): Promise<SyncStatus>; saveStatus(status: SyncStatus): Promise<void> };
  remote: Remote & { account(): Promise<string | undefined> };
  /** Shows Google's window. Rejects when the user closes it. */
  signIn(): Promise<void>;
  signOut(): Promise<void>;
  alarms: { soon(minutes: number): void; cancelSoon(): void; startPeriodic(): void; stop(): void };
  /** Runs one task at a time, across all copies of the worker. */
  lock<T>(task: () => Promise<T>): Promise<T>;
  publish(event: SyncEvent): void;
}

/**
 * Decides when to sync and keeps the status. Chrome can stop the worker at any time, so everything that matters is
 * stored, and an alarm is always set before work that could be cut off.
 */
export const createSyncController = (deps: SyncControllerDeps) => {
  const { local, store, remote, alarms, lock } = deps;
  let activity: SyncStatus["activity"];
  let changes = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting: Promise<void> | null = null;

  const currentStatus = async (): Promise<SyncStatus> => ({
    ...(await store.loadStatus()),
    ...(activity ? { activity } : {}),
  });
  const publish = async (conflictCopies = 0) =>
    deps.publish({ status: await currentStatus(), ...(conflictCopies ? { conflictCopies } : {}) });

  const fail = async (error: unknown) => {
    const problem: SyncProblem = error instanceof SyncError ? error.problem : "unknown";
    console.error("Sync failed", error);
    const status = await store.loadStatus();
    const failures = (status.failures ?? 0) + 1;
    await store.saveStatus({ ...status, problem, failures });
    // Waiting doesn't help with these. The periodic alarm still notices when the user has fixed it.
    if (problem === "sign-in" || problem === "drive-full") alarms.cancelSoon();
    else if (status.connected) alarms.soon(Math.min(2 ** (failures - 1), MAX_RETRY_MINUTES));
  };

  const pass = async (options: SyncOptions) => {
    const { connected, account } = await store.loadStatus();
    if (!connected) return;
    const changesBefore = changes;
    let conflictCopies = 0;
    activity = "syncing";
    alarms.soon(1); // In case the worker is stopped halfway.
    await publish();
    try {
      let result = await syncOnce(local, store, remote, options);
      for (let i = 1; result.status === "synced"; i++) {
        conflictCopies += result.conflictCopies.length;
        if (!result.again || i >= MAX_PASSES) break;
        result = await syncOnce(local, store, remote);
      }

      if (result.status === "synced") {
        const unreadable = result.unreadable.length;
        const lastSyncedAt = Date.now();
        await store.saveStatus({ connected, account, lastSyncedAt, ...(unreadable ? { unreadable } : {}) });
        if (result.again || changes !== changesBefore) alarms.soon(SOON_MINUTES);
        else alarms.cancelSoon();
      } else if (result.status === "confirm-deletions") {
        const { count, from } = result;
        const { lastSyncedAt } = await store.loadStatus();
        await store.saveStatus({ connected, account, lastSyncedAt, confirm: { count, from } });
        alarms.cancelSoon();
      } else if (result.status === "closed") {
        await store.saveStatus({ connected: false, problem: "closed" });
        alarms.stop();
      } else {
        const { lastSyncedAt } = await store.loadStatus();
        await store.saveStatus({ connected, account, lastSyncedAt, problem: "outdated" });
        alarms.cancelSoon();
      }
    } catch (e) {
      await fail(e);
    } finally {
      activity = undefined;
      await publish(conflictCopies);
    }
  };

  const run = (options?: SyncOptions): Promise<void> => {
    clearTimeout(timer);
    timer = undefined;
    if (options) return lock(() => pass(options));
    // One pass that hasn't started yet covers every change made until it does.
    waiting ??= lock(() => {
      waiting = null;
      return pass({});
    });
    return waiting;
  };

  const disconnect = async () => {
    await store.reset(null);
    await store.saveStatus({ connected: false });
    alarms.stop();
    await deps.signOut();
  };

  const connect = async () => {
    const before = await store.loadStatus();
    activity = "connecting";
    await publish();
    try {
      await deps.signIn();
      await store.saveStatus({ connected: true, account: await remote.account() });
      alarms.startPeriodic();
    } catch (e) {
      await fail(e);
      return;
    } finally {
      activity = undefined;
      await publish();
    }
    // Signing in again must not reopen a folder that was closed on another machine in the meantime.
    await run({ connect: !before.connected });
  };

  const handle = async (request: SyncRequest): Promise<SyncStatus> => {
    switch (request.type) {
      case "status":
        break;
      case "connect":
        await connect();
        break;
      case "sync":
        await run();
        break;
      case "changed":
        changes++;
        if (timer || !(await store.loadStatus()).connected) break;
        alarms.soon(SOON_MINUTES);
        timer = setTimeout(run, DEBOUNCE_MS);
        break;
      case "resolve":
        await run({ deletions: request.deletions });
        break;
      case "disconnect":
        await lock(disconnect);
        await publish();
        break;
      case "delete-synced":
        try {
          await lock(async () => {
            await deleteSyncedNotes(store, remote);
            await disconnect();
          });
        } catch (e) {
          await fail(e);
        }
        await publish();
        break;
    }
    return currentStatus();
  };

  return {
    handle,
    onAlarm: () => run(),
    /** The browser started, or the extension was installed or updated. */
    onStart: async () => {
      if (!(await store.loadStatus()).connected) return;
      alarms.startPeriodic();
      await run();
    },
  };
};
