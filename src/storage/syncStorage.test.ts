import "fake-indexeddb/auto";
import { sectionsService } from "../services/sectionsService";
import { syncOnce } from "../sync/engine";
import { FakeDrive, Machine } from "../sync/testMachines";
import { SyncRecord, SyncState } from "../sync/types";
import { sectionsStorage } from "./sectionsStorage";
import { syncStorage } from "./syncStorage";

const state: SyncState = { machineId: "m", uploads: 2, vaultId: "v" };
const record = (id: string): SyncRecord => ({ id, base: { rev: "r", counters: { m: 1 }, data: {} } });

beforeEach(() => syncStorage.reset(null));

it("saves, updates and forgets", async () => {
  expect(await syncStorage.load()).toEqual({ state: null, records: [] });
  await syncStorage.save(state, [record("a")]);
  await syncStorage.save(null, [record("b"), { id: "a" }]);
  expect(await syncStorage.load()).toEqual({ state, records: [{ id: "a" }, record("b")] });
  await syncStorage.reset({ ...state, vaultId: "other" });
  expect(await syncStorage.load()).toEqual({ state: { ...state, vaultId: "other" }, records: [] });
});

it("syncs the app's real storage with another machine, without rewriting v1 records", async () => {
  const v1 = {
    id: "work",
    name: "Work",
    createdAt: new Date(2023, 1, 1),
    pages: [{ id: "p1", name: "", content: { text: "<p>old</p>" }, index: 0 }],
  };
  await sectionsStorage.change(null, () => [v1]);
  const drive = new FakeDrive();
  const other = new Machine("other", drive);

  await syncOnce(sectionsService, syncStorage, drive.connect());
  expect(await sectionsStorage.getAll()).toEqual([v1]);

  await other.sync();
  other.write("p1", "<p>new</p>");
  other.addSection("home", ["p2"]);
  await other.sync();
  await syncOnce(sectionsService, syncStorage, drive.connect());

  const stored = await sectionsStorage.getAll();
  expect(stored.map((s) => s.id)).toEqual(["home", "work"]);
  expect(stored[1].createdAt).toEqual(v1.createdAt);
  expect(stored[1].pages[0].content.text).toBe("<p>new</p>");
});
