import { syncAttention, SyncProblem } from "./status";

const confirm = { count: 12, from: "this-machine" as const };

describe("syncAttention", () => {
  it("is silent when all is well or sync is off", () => {
    expect(syncAttention({ connected: true, lastSyncedAt: 1 })).toBeNull();
    expect(syncAttention({ connected: true, activity: "syncing" })).toBeNull();
    expect(syncAttention({ connected: false })).toBeNull();
  });

  it.each<SyncProblem>(["sign-in", "drive-full", "outdated"])("reports %s while connected", (problem) => {
    expect(syncAttention({ connected: true, problem })).toBe(problem);
    expect(syncAttention({ connected: true, problem, activity: "syncing" })).toBe(problem);
  });

  it.each<SyncProblem>(["offline", "busy", "unknown"])("is silent about %s, which is retried", (problem) => {
    expect(syncAttention({ connected: true, problem, failures: 3 })).toBeNull();
  });

  it("is silent when the user cancelled the first sign-in", () => {
    expect(syncAttention({ connected: false, problem: "sign-in" })).toBeNull();
  });

  it("reports a folder closed on another machine, although that disconnects this one", () => {
    expect(syncAttention({ connected: false, problem: "closed" })).toBe("closed");
  });

  it("reports the deletion question, but signing in comes first", () => {
    expect(syncAttention({ connected: true, confirm })).toBe("confirm-deletions");
    expect(syncAttention({ connected: true, confirm, problem: "offline" })).toBe("confirm-deletions");
    expect(syncAttention({ connected: true, confirm, problem: "sign-in" })).toBe("sign-in");
  });
});
