import { SyncError, SyncEvent, SyncStatus } from "../sync/status";
import { FakeDrive, Machine } from "../sync/testMachines";
import { createSyncController } from "./syncController";

let drive: FakeDrive;
let machine: Machine;
let other: Machine;
let events: SyncEvent[];
let stored: SyncStatus;
let alarms: Record<"soon" | "cancelSoon" | "startPeriodic" | "stop", jest.Mock>;
let signIn: jest.Mock;
let controller: ReturnType<typeof createSyncController>;

const start = () => {
  let queue: Promise<unknown> = Promise.resolve();
  controller = createSyncController({
    local: machine.local,
    store: Object.assign(machine.syncStore(), {
      loadStatus: async () => stored,
      saveStatus: async (status: SyncStatus) => void (stored = status),
    }),
    remote: Object.assign(machine.remote(), { account: async () => "me@example.com" }),
    signIn,
    signOut: async () => undefined,
    alarms,
    lock: (task) => {
      const result = queue.then(task);
      queue = result.catch(() => undefined);
      return result;
    },
    publish: (event) => events.push(event),
  });
};

beforeEach(() => {
  drive = new FakeDrive();
  machine = new Machine("this", drive);
  other = new Machine("other", drive);
  events = [];
  stored = { connected: false };
  alarms = { soon: jest.fn(), cancelSoon: jest.fn(), startPeriodic: jest.fn(), stop: jest.fn() };
  signIn = jest.fn(async () => undefined);
  jest.spyOn(console, "error").mockImplementation(() => undefined);
  start();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const connected = async () => {
  machine.addSection("work", ["n1", "n2"]);
  await controller.handle({ type: "connect" });
};

it("does nothing until the user connects", async () => {
  machine.addSection("work", ["n1"]);
  await controller.handle({ type: "changed" });
  await controller.handle({ type: "sync" });
  await controller.onAlarm();
  await controller.onStart();
  expect(drive.files.size).toBe(0);
  expect(alarms.soon).not.toHaveBeenCalled();
  expect(alarms.startPeriodic).not.toHaveBeenCalled();
});

it("connects, syncs and reports it", async () => {
  await connected();
  expect(stored).toEqual({ connected: true, account: "me@example.com", lastSyncedAt: expect.any(Number) });
  expect(events.map((e) => e.status.activity)).toEqual(["connecting", undefined, "syncing", undefined]);
  await other.sync();
  expect(other.notes()).toHaveLength(2);
});

it("stays disconnected when sign-in is cancelled", async () => {
  signIn.mockRejectedValue(new SyncError("sign-in", "closed"));
  await connected();
  expect(stored).toMatchObject({ connected: false, problem: "sign-in" });
  expect(drive.files.size).toBe(0);
});

it("syncs once for a burst of changes, with an alarm in case the worker is stopped first", async () => {
  await connected();
  jest.useFakeTimers();
  machine.write("n1", "<p>new</p>");
  alarms.soon.mockClear();
  for (let i = 0; i < 5; i++) await controller.handle({ type: "changed" });
  expect(alarms.soon).toHaveBeenCalledTimes(1);
  const writes = drive.writes;
  jest.advanceTimersByTime(3000);
  jest.useRealTimers();
  await controller.handle({ type: "sync" });
  expect(drive.writes).toBe(writes + 1);
  expect(alarms.cancelSoon).toHaveBeenCalled();
});

it("keeps the alarm for a change made during a pass", async () => {
  await connected();
  alarms.cancelSoon.mockClear();
  machine.hook = async (operation) => {
    machine.hook = () => undefined;
    if (operation === "list") await controller.handle({ type: "changed" });
  };
  await controller.handle({ type: "sync" });
  expect(alarms.cancelSoon).not.toHaveBeenCalled();
});

it("retries less and less often, and recovers", async () => {
  await connected();
  machine.hook = () => {
    throw new SyncError("offline", "x");
  };
  alarms.soon.mockClear();
  for (let i = 0; i < 6; i++) await controller.onAlarm();
  // Each pass first sets a one-minute alarm in case it is cut off.
  expect(alarms.soon.mock.calls.map(([minutes]) => minutes).filter((_, i) => i % 2)).toEqual([1, 2, 4, 8, 15, 15]);
  expect(stored).toMatchObject({ connected: true, problem: "offline", failures: 6 });
  machine.hook = () => undefined;
  await controller.onAlarm();
  expect(stored.problem).toBeUndefined();
});

it("stops for a newer version of the app, but still knows when it last synced", async () => {
  await connected();
  const { lastSyncedAt } = stored;
  const vault = Array.from(drive.files.values()).find((f) => f.name === "vault.json")!;
  vault.content = JSON.stringify({ ...JSON.parse(vault.content), format: 99 });
  await controller.handle({ type: "sync" });
  expect(stored).toEqual({ connected: true, account: "me@example.com", lastSyncedAt, problem: "outdated" });
});

it("tells the app about conflict copies", async () => {
  await connected();
  await other.sync();
  other.write("n1", "<p>theirs</p>");
  await other.sync();
  machine.write("n1", "<p>mine</p>");
  await controller.handle({ type: "sync" });
  expect(events[events.length - 1].conflictCopies).toBe(1);
});

it("waits for an answer before deleting most notes", async () => {
  machine.addSection("big", Array.from({ length: 20 }, (_, i) => `m${i}`));
  await controller.handle({ type: "connect" });
  await other.sync();
  other.deleteSection("big");
  await other.sync({ deletions: "allow" });

  const status = await controller.handle({ type: "sync" });
  expect(status.confirm).toEqual({ count: 20, from: "another-machine" });
  expect(machine.notes()).toHaveLength(20);
  expect((await controller.handle({ type: "resolve", deletions: "restore" })).confirm).toBeUndefined();
  await other.sync();
  expect(other.notes()).toHaveLength(20);
});

it("disconnects without touching notes here or in Drive", async () => {
  await connected();
  const files = drive.files.size;
  expect(await controller.handle({ type: "disconnect" })).toEqual({ connected: false });
  expect(alarms.stop).toHaveBeenCalled();
  expect([drive.files.size, machine.notes().length]).toEqual([files, 2]);
});

it("disconnects everywhere after deleting the synced notes, until connected again", async () => {
  await connected();
  await other.sync();
  await other.syncStore().reset(null);
  const { deleteSyncedNotes } = await import("../sync/engine");
  await deleteSyncedNotes(other.syncStore(), other.remote());
  await controller.handle({ type: "sync" });
  expect(stored).toEqual({ connected: false, problem: "closed" });
  await controller.handle({ type: "connect" });
  expect(stored).toMatchObject({ connected: true });
  expect(stored.problem).toBeUndefined();
  expect(machine.notes()).toHaveLength(2);
});
