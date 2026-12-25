import "fake-indexeddb/auto";
import { createDbFactory, DbStoreTable } from "./dbStorage";

interface Item {
  id: string;
  value?: unknown;
}

let table: DbStoreTable<Item>;
let dbCount = 0;

beforeEach(async () => {
  table = new DbStoreTable<Item>("items", createDbFactory(`test-${dbCount++}`, "items"));
  await table.change(null, () => [{ id: "a", value: 1 }, { id: "b", value: 2 }]);
});

it("writes new and replaced records and deletes the ones left out", async () => {
  await table.change(null, ([a]) => [{ ...a, value: 10 }, { id: "c" }]);
  expect(await table.getAll()).toEqual([{ id: "a", value: 10 }, { id: "c" }]);
});

it("leaves records outside the given keys alone", async () => {
  const update = jest.fn(() => []);
  await table.change(["a", "a", "missing"], update);
  expect(update).toHaveBeenCalledWith([{ id: "a", value: 1 }]);
  expect(await table.getAll()).toEqual([{ id: "b", value: 2 }]);
});

it("saves nothing when one of several writes fails", async () => {
  const notStorable = () => undefined;
  await expect(
    table.change(null, ([a, b]) => [{ ...a, value: 10 }, { ...b, value: notStorable }]),
  ).rejects.toThrow();
  expect(await table.getAll()).toEqual([{ id: "a", value: 1 }, { id: "b", value: 2 }]);
});

it("saves nothing when the update throws", async () => {
  await expect(
    table.change(null, () => {
      throw new Error("no");
    }),
  ).rejects.toThrow("no");
  expect(await table.getAll()).toHaveLength(2);
});

it("runs simultaneous changes one after another", async () => {
  const add = () => table.change(["a"], ([a]) => [{ ...a, value: (a.value as number) + 1 }]);
  await Promise.all([add(), add(), add()]);
  expect((await table.getAll())[0].value).toBe(4);
});
