import { cloneDeep } from "lodash";
import { deleteSyncedNotes } from "./engine";
import { FakeDrive, Machine } from "./testMachines";

let drive: FakeDrive;
let a: Machine;
let b: Machine;

const texts = (m: Machine) => m.notes().map((n) => n.page.content.text);
const names = (m: Machine) => m.notes().map((n) => n.page.name);

beforeEach(() => {
  drive = new FakeDrive();
  a = new Machine("a", drive);
  b = new Machine("b", drive);
});

/** Both machines have section "work" with notes n1, n2 and n3. */
const inSync = async () => {
  a.addSection("work", ["n1", "n2", "n3"]);
  await a.sync();
  await b.sync();
};
const settle = async () => {
  for (const m of [a, b, a, b]) await m.sync();
  expect(b.view()).toEqual(a.view());
};

describe("basics", () => {
  it("copies notes to another machine unchanged, including fields it doesn't know", async () => {
    a.addSection("work", ["n1"], { color: "blue", displayOrder: 3 });
    Object.assign(a.section("work")!, { future: { x: 1 } });
    Object.assign(a.note("n1")!, { pinned: true, updatedAt: 5, futureField: "y" });
    await a.sync();
    await b.sync();

    const expected = cloneDeep(a.sections);
    expected[0].pages[0].remoteRev = expect.any(String) as unknown as string;
    expect(b.sections).toEqual(expected);
  });

  it("writes nothing when nothing changed", async () => {
    await inSync();
    const [driveWrites, localWrites] = [drive.writes, a.localWrites + b.localWrites];
    await a.sync();
    await b.sync();
    expect(drive.writes).toBe(driveWrites);
    expect(a.localWrites + b.localWrites).toBe(localWrites);
  });

  it("doesn't rewrite local notes when it only uploads", async () => {
    a.addSection("work", ["n1"]);
    a.sections[0].createdAt = "2023-01-01T00:00:00.000Z" as unknown as Date;
    const before = cloneDeep(a.sections);
    await a.sync();
    expect(a.localWrites).toBe(0);
    expect(a.sections).toEqual(before);
  });

  it("uploads one file for an edit, and only the section when notes are reordered", async () => {
    await inSync();
    const before = drive.writes;
    a.write("n1", "<p>new</p>");
    await a.sync();
    expect(drive.writes).toBe(before + 1);
    a.section("work")!.pages.forEach((p) => (p.index = 10 - p.index));
    await a.sync();
    expect(drive.writes).toBe(before + 2);
    await settle();
    expect(names(b)).toEqual(["n3", "n2", "n1"]);
  });

  it("syncs moves, deletions and new notes", async () => {
    await inSync();
    a.addSection("home", ["n4"]);
    a.moveNote("n1", "home");
    a.deleteNote("n2");
    await settle();
    expect(b.section("home")!.pages.map((p) => p.id).sort()).toEqual(["n1", "n4"]);
    expect(b.section("work")!.pages.map((p) => p.id)).toEqual(["n3"]);
  });

  it("removes the text of a deleted note from Drive", async () => {
    await inSync();
    a.deleteNote("n1");
    await a.sync();
    expect(drive.json("note-n1.json")).toMatchObject({ deleted: true, data: {} });
  });

  it("brings a note back everywhere after Undo", async () => {
    await inSync();
    const page = a.note("n1")!;
    a.deleteNote("n1");
    await settle();
    expect(b.note("n1")).toBeUndefined();
    a.section("work")!.pages.push(page);
    await settle();
    expect(b.note("n1")!.content.text).toBe("<p>n1</p>");
  });
});

describe("both machines changed something", () => {
  it("merges different fields of the same note without a copy", async () => {
    await inSync();
    a.write("n1", "<p>a</p>");
    b.note("n1")!.name = "Renamed";
    b.note("n1")!.pinned = true;
    await settle();
    expect(a.note("n1")).toMatchObject({ name: "Renamed", pinned: true, content: { text: "<p>a</p>" } });
    expect(a.notes()).toHaveLength(3);
  });

  it("keeps both texts, with the copy right after the original", async () => {
    await inSync();
    a.write("n1", "<p>from a</p>");
    b.write("n1", "<p>from b</p>");
    await a.sync();
    const result = await b.sync();
    expect(result).toMatchObject({ conflictCopies: [expect.any(String)] });
    // The one being typed on this machine stays where it is.
    expect(b.note("n1")!.content.text).toBe("<p>from b</p>");
    await settle();
    expect(names(a)).toEqual(["n1", "n1 (conflict copy)", "n2", "n3"]);
    expect(texts(a).slice(0, 2)).toEqual(["<p>from b</p>", "<p>from a</p>"]);
  });

  it("makes no copy when both wrote the same, or when one side is blank", async () => {
    await inSync();
    a.write("n1", "<p>same</p>");
    b.write("n1", "<p>same</p>");
    a.write("n2", "<p><br></p>");
    b.write("n2", "<p>text</p>");
    await settle();
    expect(a.notes()).toHaveLength(3);
    expect(a.note("n2")!.content.text).toBe("<p>text</p>");
  });

  it.each([true, false])("lets an edit win over a deletion (deletion synced first: %s)", async (deletionFirst) => {
    await inSync();
    a.deleteNote("n1");
    b.write("n1", "<p>edited</p>");
    for (const m of deletionFirst ? [a, b] : [b, a]) await m.sync();
    await settle();
    expect(a.note("n1")!.content.text).toBe("<p>edited</p>");
  });

  it.each([true, false])("keeps a section that got a new note (deletion synced first: %s)", async (deletionFirst) => {
    await inSync();
    a.deleteSection("work");
    b.section("work")!.pages.push({ id: "new", name: "new", content: { text: "<p>new</p>" }, index: 9 });
    for (const m of deletionFirst ? [a, b] : [b, a]) await m.sync();
    await settle();
    expect(a.view()).toMatchObject([{ id: "work", name: "work", notes: [{ id: "new" }] }]);
  });

  it("deletes a section even if the other machine only reordered sections", async () => {
    await inSync();
    a.deleteSection("work");
    b.section("work")!.displayOrder = 7;
    await settle();
    expect(a.sections).toEqual([]);
  });

  it("recovers when one upload overwrites another", async () => {
    await inSync();
    a.write("n1", "<p>from a</p>");
    b.write("n1", "<p>from b</p>");
    // A uploads right after B checked that nobody else had.
    b.hook = async (operation) => {
      if (operation !== "update") return;
      b.hook = () => undefined;
      await a.sync();
    };
    await b.sync();
    expect(drive.json("note-n1.json").data.content.text).toBe("<p>from b</p>");
    await settle();
    expect(texts(a)).toEqual(expect.arrayContaining(["<p>from a</p>", "<p>from b</p>"]));
  });

  it("recognises its own upload when it was stopped right after it", async () => {
    await inSync();
    a.write("n1", "<p>one</p>");
    a.hook = (operation) => {
      if (operation === "update done") throw new Error("stopped");
    };
    await expect(a.sync()).rejects.toThrow("stopped");
    a.hook = () => undefined;
    a.write("n1", "<p>two</p>");
    await settle();
    expect(texts(b)).toEqual(["<p>two</p>", "<p>n2</p>", "<p>n3</p>"]);
  });

  it("doesn't mistake a long time offline for a conflict", async () => {
    await inSync();
    for (let i = 0; i < 150; i++) {
      a.write("n1", `<p>${i}</p>`);
      await a.sync();
    }
    await settle();
    expect(b.notes()).toHaveLength(3);
  });

  it("skips a note edited while the pass was running, and merges it next time", async () => {
    await inSync();
    a.write("n1", "<p>from a</p>");
    await a.sync();
    b.hook = (operation) => {
      if (operation === "write notes") b.write("n1", "<p>typed</p>");
    };
    expect(await b.sync()).toMatchObject({ again: true });
    expect(b.note("n1")!.content.text).toBe("<p>typed</p>");
    b.hook = () => undefined;
    await settle();
    expect(texts(a)).toEqual(expect.arrayContaining(["<p>from a</p>", "<p>typed</p>"]));
  });
});

describe("first connection", () => {
  const inbox = (createdAt: Date) => ({ name: "Inbox", isInbox: true, createdAt });

  it("joins the Inboxes into the oldest one and keeps other sections", async () => {
    a.addSection("inbox-a", ["n1"], inbox(new Date(2026, 5, 1)));
    b.addSection("inbox-b", ["n2"], inbox(new Date(2026, 1, 1)));
    a.addSection("w1", ["n3"], { name: "Work" });
    b.addSection("w2", ["n4"], { name: "Work" });
    await settle();
    expect(a.sections.map((s) => s.id).sort()).toEqual(["inbox-b", "w1", "w2"]);
    expect(a.section("inbox-b")!.pages.map((p) => p.id).sort()).toEqual(["n1", "n2"]);
  });

  it("doesn't delete anything after reconnecting", async () => {
    await inSync();
    a.deleteNote("n1");
    await a.sync();
    await b.syncStore().reset(null);
    await settle();
    expect(a.notes()).toHaveLength(3);
  });

  it("starts over when the Drive folder is gone", async () => {
    await inSync();
    drive.files.clear();
    b.write("n1", "<p>edited</p>");
    await settle();
    expect(texts(a)).toEqual(expect.arrayContaining(["<p>edited</p>", "<p>n2</p>", "<p>n3</p>"]));
  });

  it("uploads again when single files disappear", async () => {
    await inSync();
    drive.files.forEach((file, id) => file.name.startsWith("note") && drive.files.delete(id));
    await settle();
    expect(a.notes()).toHaveLength(3);
    expect(drive.json("note-n1.json")).toBeDefined();
  });

  it("joins the same notes imported on both machines", async () => {
    a.addSection("work", ["n1", "n2"]);
    b.addSection("work", ["n1", "n2"]);
    b.write("n2", "<p>different</p>");
    await Promise.all([a.sync(), b.sync()]);
    await settle();
    // Connecting at the same moment may leave an extra copy of the differing note, but never fewer texts.
    expect(Array.from(new Set(texts(a))).sort()).toEqual(["<p>different</p>", "<p>n1</p>", "<p>n2</p>"]);
    expect(Array.from(drive.files.values()).filter((f) => f.name === "note-n1.json")).toHaveLength(1);
  });

  it("repairs a note that an old version stored in two sections", async () => {
    a.addSection("x", ["n1"]);
    a.addSection("y", ["n1"]);
    a.section("y")!.pages[0].content.text = "<p>other</p>";
    await settle();
    expect(texts(b).sort()).toEqual(["<p>n1</p>", "<p>other</p>"]);
  });
});

describe("safeguards", () => {
  const many = Array.from({ length: 20 }, (_, i) => `m${i}`);
  const bigSync = async () => {
    a.addSection("big", many);
    await a.sync();
    await b.sync();
  };

  it("asks before deleting most notes, on either side, and changes nothing until then", async () => {
    await bigSync();
    a.deleteSection("big");
    const writes = drive.writes;
    expect(await a.sync()).toEqual({ status: "confirm-deletions", count: 20, from: "this-machine" });
    expect(drive.writes).toBe(writes);

    await a.sync({ deletions: "allow" });
    expect(await b.sync()).toEqual({ status: "confirm-deletions", count: 20, from: "another-machine" });
    expect(b.notes()).toHaveLength(20);
  });

  it("can restore the notes instead, on both machines", async () => {
    await bigSync();
    const before = b.view();
    a.deleteSection("big");
    await a.sync({ deletions: "allow" });
    await b.sync({ deletions: "restore" });
    await settle();
    expect(a.view()).toEqual(before);

    a.deleteSection("big");
    await a.sync({ deletions: "restore" });
    expect(a.view()).toEqual(before);
  });

  it("neither uses nor overwrites a file it can't read", async () => {
    await inSync();
    const file = Array.from(drive.files.values()).find((f) => f.name === "note-n1.json")!;
    file.content = "{ broken";
    a.write("n1", "<p>edited</p>");
    a.write("n2", "<p>fine</p>");
    expect(await a.sync()).toMatchObject({ status: "synced", unreadable: ["note-n1.json"] });
    await b.sync();
    expect(file.content).toBe("{ broken");
    expect(a.note("n1")!.content.text).toBe("<p>edited</p>");
    expect(b.note("n1")!.content.text).toBe("<p>n1</p>");
    expect(b.note("n2")!.content.text).toBe("<p>fine</p>");
  });

  it("notices that a browser profile was restored from a backup", async () => {
    await inSync();
    const backup = cloneDeep({ sections: a.sections, state: a.state, records: a.records });
    a.write("n1", "<p>before restoring</p>");
    await a.sync();
    await b.sync();
    Object.assign(a, backup);
    a.write("n1", "<p>after restoring</p>");
    await settle();
    expect(texts(b)).toEqual(expect.arrayContaining(["<p>before restoring</p>", "<p>after restoring</p>"]));
    expect(a.state!.machineId).not.toBe(backup.state!.machineId);
  });

  it("stops when Drive has a newer format", async () => {
    await inSync();
    const vault = Array.from(drive.files.values()).find((f) => f.name === "vault.json")!;
    vault.content = JSON.stringify({ format: 2, vaultId: "x" });
    a.write("n1", "<p>edited</p>");
    const writes = drive.writes;
    expect(await a.sync()).toEqual({ status: "outdated" });
    expect(drive.writes).toBe(writes);
  });

  it("deletes synced notes from Drive but from no machine, until someone connects again", async () => {
    await inSync();
    await deleteSyncedNotes(a.syncStore(), a.remote());
    expect(Array.from(drive.files.values()).map((f) => f.name)).toEqual(["vault.json"]);
    expect(await b.sync()).toEqual({ status: "closed" });
    expect(await b.sync()).toEqual({ status: "closed" });
    expect(drive.files.size).toBe(1);
    expect([a.notes().length, b.notes().length]).toEqual([3, 3]);

    await a.sync({ connect: true });
    await settle();
    expect(b.notes()).toHaveLength(3);
  });
});
