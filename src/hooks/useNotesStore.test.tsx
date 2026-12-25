import "fake-indexeddb/auto";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ReactNode } from "react";
import { orderPages } from "../common/utils/notes";
import { Section } from "../models";
import { sectionsService } from "../services/sectionsService";
import { sectionsStorage } from "../storage/sectionsStorage";
import { useNotesStore } from "./useNotesStore";

// A v1 record exactly as older versions stored it: no updatedAt, pinned, color or isInbox.
const legacySections = (): Section[] => [
  {
    id: "s-work",
    name: "Work",
    createdAt: new Date(2023, 1, 1),
    displayOrder: 1,
    pages: [
      { id: "p-1", name: "Plan", content: { text: "<p>Ship it</p>" }, index: 0 },
      { id: "p-2", name: "", content: { text: "<p>untitled body</p>" }, index: 1 },
    ],
  },
  {
    id: "s-inbox-named",
    name: "inbox",
    createdAt: new Date(2023, 2, 1),
    pages: [{ id: "p-3", name: "Loose", content: { text: "" }, index: 0 }],
  },
];

let outsideChange: () => void;
let changeSections: jest.SpyInstance;

const stored = async (id: string) => (await sectionsStorage.getAll()).find((s) => s.id === id);
const pageIds = async (id: string) => (await stored(id))?.pages.map((p) => p.id);

// What another tab or popup does: write to the same database, without this copy's cache knowing.
const writeFromOutside = (update: (sections: Section[]) => Section[]) => sectionsStorage.change(null, update);
const editPage = (pageId: string, text: string) => (all: Section[]) =>
  all.map((s) => ({ ...s, pages: s.pages.map((p) => (p.id === pageId ? { ...p, content: { text } } : p)) }));

const setup = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useNotesStore(), { wrapper });
};

const setupLoaded = async () => {
  const { result } = setup();
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  return result;
};

beforeEach(async () => {
  // First: a mocked `change` left over from the previous test would write nothing here.
  jest.restoreAllMocks();
  localStorage.clear();
  await sectionsStorage.change(null, () => []);
  await sectionsStorage.change(null, () => legacySections());
  changeSections = jest.spyOn(sectionsService, "changeSections");
  jest.spyOn(sectionsService, "onOutsideChange").mockImplementation((listener) => {
    outsideChange = listener;
    return () => undefined;
  });
});

it("loads v1 data without writing anything", async () => {
  const result = await setupLoaded();

  expect(result.current.sections).toEqual(legacySections());
  expect(result.current.current?.page.id).toBe("p-1");
  expect(changeSections).not.toHaveBeenCalled();
});

it("adopts an existing section named Inbox instead of creating a duplicate, keeping its notes", async () => {
  const result = await setupLoaded();
  await act(async () => {
    await result.current.createNote();
  });

  expect(await sectionsStorage.getAll()).toHaveLength(2);
  const inbox = (await stored("s-inbox-named"))!;
  expect(inbox.isInbox).toBe(true);
  expect(inbox.name).toBe("inbox");
  expect(inbox.pages).toHaveLength(2);
  expect(inbox.pages.map((p) => p.id)).toContain("p-3");
  expect(await stored("s-work")).toEqual(legacySections()[0]);
});

it("restores a deleted note exactly, in its original position", async () => {
  const result = await setupLoaded();

  let deleted: Awaited<ReturnType<typeof result.current.deletePage>> = null;
  await act(async () => {
    deleted = await result.current.deletePage("s-work", "p-1");
  });
  expect(await pageIds("s-work")).toEqual(["p-2"]);

  await act(async () => {
    await result.current.restore(deleted!);
  });
  expect((await stored("s-work"))!.pages).toEqual(legacySections()[0].pages);
});

it("restores a deleted section with all its notes", async () => {
  const result = await setupLoaded();

  let deleted: Awaited<ReturnType<typeof result.current.deleteSection>> = null;
  await act(async () => {
    deleted = await result.current.deleteSection("s-work");
  });
  expect(await stored("s-work")).toBeUndefined();

  await act(async () => {
    await result.current.restore(deleted!);
  });
  expect(await stored("s-work")).toEqual(legacySections()[0]);
});

it("moves a note between sections in one write, without losing its content", async () => {
  const result = await setupLoaded();
  await act(async () => {
    await result.current.movePage("p-1", "s-work", "s-inbox-named", null);
  });

  expect(changeSections).toHaveBeenCalledTimes(1);
  expect(await pageIds("s-work")).toEqual(["p-2"]);
  const moved = (await stored("s-inbox-named"))!.pages.find((p) => p.id === "p-1")!;
  expect(moved).toMatchObject({ name: "Plan", content: { text: "<p>Ship it</p>" } });
});

it("moves, duplicates and reorders without dropping anything", async () => {
  const result = await setupLoaded();
  await act(async () => {
    await result.current.movePage("p-2", "s-work", "s-work", "p-1");
    await result.current.duplicatePage("s-work", legacySections()[0].pages[0]);
    await result.current.reorderSections(["s-inbox-named", "s-work"]);
  });

  const work = (await stored("s-work"))!;
  expect(work.displayOrder).toBe(2);
  expect(work.pages.map((p) => p.name)).toEqual(["", "Plan", "Plan (copy)"]);
  expect(work.pages.map((p) => p.index)).toEqual([0, 1, 2]);
});

it("never deletes the Inbox", async () => {
  await writeFromOutside((all) => [
    ...all,
    { id: "s-inbox", name: "Inbox", isInbox: true, createdAt: new Date(), pages: [] },
  ]);
  const result = await setupLoaded();
  await act(async () => {
    expect(await result.current.deleteSection("s-inbox")).toBeNull();
  });
  expect(await stored("s-inbox")).toBeDefined();
});

it("keeps text whose save failed and stores it once saving works again", async () => {
  const result = await setupLoaded();
  jest.spyOn(sectionsStorage, "change").mockRejectedValueOnce(new Error("disk full"));
  await act(async () => {
    await expect(
      result.current.updatePage("s-work", "p-1", { content: { text: "<p>precious</p>" } }),
    ).rejects.toThrow("disk full");
  });
  expect(result.current.hasFailedSave("p-1")).toBe(true);

  // Neither a refresh nor switching to another note may drop it.
  await writeFromOutside(editPage("p-3", "<p>other</p>"));
  await act(async () => {
    outsideChange();
  });
  await waitFor(() => expect(result.current.latestPage("p-3")?.content.text).toBe("<p>other</p>"));
  expect(result.current.latestPage("p-1")?.content.text).toBe("<p>precious</p>");

  await act(async () => {
    await result.current.updatePage("s-inbox-named", "p-3", { name: "Loose 2" });
  });
  expect((await stored("s-work"))!.pages[0].content.text).toBe("<p>precious</p>");
  expect(result.current.hasFailedSave("p-1")).toBe(false);
});

describe("with another copy of the app open", () => {
  it("keeps its edit to a different note in the same section", async () => {
    const result = await setupLoaded();
    await writeFromOutside(editPage("p-2", "<p>from the other tab</p>"));

    await act(async () => {
      await result.current.updatePage("s-work", "p-1", { content: { text: "<p>mine</p>" } });
    });

    const texts = (await stored("s-work"))!.pages.map((p) => p.content.text);
    expect(texts).toEqual(["<p>mine</p>", "<p>from the other tab</p>"]);
  });

  describe("when sync replaced the text of the open note", () => {
    const syncText = (text: string, remoteRev: string) => (all: Section[]) =>
      editPage("p-1", text)(all).map((s) => ({
        ...s,
        pages: s.pages.map((p) => (p.id === "p-1" ? { ...p, remoteRev } : p)),
      }));
    const type = (result: Awaited<ReturnType<typeof setupLoaded>>, text: string, remoteRev?: string) =>
      act(async () => {
        await result.current.updatePage("s-work", "p-1", { content: { text }, remoteRev });
      });
    const notes = async () =>
      orderPages((await stored("s-work"))!.pages).map((p) => [p.name, p.content.text]);

    it("keeps the synced text in one copy when typing continues on the old text", async () => {
      const result = await setupLoaded();
      await writeFromOutside(syncText("<p>synced</p>", "r1"));
      await type(result, "<p>t</p>");
      await type(result, "<p>ty</p>");
      expect(await notes()).toEqual([
        ["Plan", "<p>ty</p>"],
        ["Plan (conflict copy)", "<p>synced</p>"],
        ["", "<p>untitled body</p>"],
      ]);
    });

    it("makes no copy once the editor has loaded the synced text", async () => {
      const result = await setupLoaded();
      await writeFromOutside(syncText("<p>synced</p>", "r1"));
      await type(result, "<p>synced!</p>", "r1");
      expect(await notes()).toHaveLength(2);
    });

    it("also keeps it when the typed text is saved by a retry", async () => {
      const result = await setupLoaded();
      jest.spyOn(sectionsStorage, "change").mockRejectedValueOnce(new Error("disk full"));
      await act(async () => {
        const patch = { content: { text: "<p>typed</p>" }, remoteRev: undefined };
        await expect(result.current.updatePage("s-work", "p-1", patch)).rejects.toThrow("disk full");
      });
      await writeFromOutside(syncText("<p>synced</p>", "r1"));
      await act(async () => {
        await result.current.updatePage("s-inbox-named", "p-3", { name: "Loose 2" });
      });
      expect((await notes()).map(([, text]) => text)).toEqual(expect.arrayContaining([
        "<p>typed</p>",
        "<p>synced</p>",
      ]));
    });
  });

  it("saves an edit to a note that was moved to another section", async () => {
    const result = await setupLoaded();
    await writeFromOutside(([a, b]) => {
      const work = a.id === "s-work" ? a : b;
      const inbox = a.id === "s-work" ? b : a;
      return [
        { ...work, pages: work.pages.filter((p) => p.id !== "p-1") },
        { ...inbox, pages: [...inbox.pages, work.pages[0]] },
      ];
    });

    await act(async () => {
      await result.current.updatePage("s-work", "p-1", { name: "Renamed" });
    });

    expect(await pageIds("s-work")).toEqual(["p-2"]);
    expect((await stored("s-inbox-named"))!.pages.find((p) => p.id === "p-1")!.name).toBe("Renamed");
  });

  it("reports an edit to a note that was deleted", async () => {
    const result = await setupLoaded();
    await writeFromOutside((all) => all.filter((s) => s.id !== "s-work"));
    await act(async () => {
      await expect(result.current.updatePage("s-work", "p-1", { name: "x" })).rejects.toThrow("Note not found");
    });
  });

  it("brings back its latest text with Undo", async () => {
    const result = await setupLoaded();
    await writeFromOutside(editPage("p-1", "<p>newer</p>"));
    await act(async () => {
      const deleted = await result.current.deletePage("s-work", "p-1");
      await result.current.restore(deleted!);
    });
    expect((await stored("s-work"))!.pages[0].content.text).toBe("<p>newer</p>");
  });

  it("uses the Inbox it created instead of adding a second one", async () => {
    await writeFromOutside(() => []);
    const result = await setupLoaded();
    await writeFromOutside(() => [{ id: "theirs", name: "Inbox", isInbox: true, createdAt: new Date(), pages: [] }]);

    await act(async () => {
      expect((await result.current.createNote()).sectionId).toBe("theirs");
    });
    expect((await sectionsStorage.getAll()).map((s) => s.id)).toEqual(["theirs"]);
  });

  it("shows its changes, and follows the open note when it moves", async () => {
    const result = await setupLoaded();
    await act(async () => result.current.select("s-work", "p-2"));
    await writeFromOutside((all) => {
      const page = all.flatMap((s) => s.pages).find((p) => p.id === "p-2")!;
      return all.map((s) => ({
        ...s,
        pages: [...s.pages.filter((p) => p.id !== "p-2"), ...(s.id === "s-inbox-named" ? [page] : [])],
      }));
    });

    act(() => {
      outsideChange();
    });
    await waitFor(() => expect(result.current.current?.section.id).toBe("s-inbox-named"));
    expect(result.current.current?.page.id).toBe("p-2");
  });

  it("doesn't let a refresh hide an edit made while it was reading", async () => {
    const result = await setupLoaded();
    const old = await sectionsStorage.getAll();
    let finishRead: (sections: Section[]) => void = () => undefined;
    const getSections = jest
      .spyOn(sectionsService, "getSections")
      .mockImplementationOnce(() => new Promise((resolve) => (finishRead = resolve)));

    act(() => {
      outsideChange();
    });
    await waitFor(() => expect(getSections).toHaveBeenCalledTimes(1));
    await act(async () => {
      await result.current.updatePage("s-work", "p-1", { name: "Typed" });
      finishRead(old);
    });

    await waitFor(() => expect(getSections).toHaveBeenCalledTimes(2));
    expect(result.current.latestPage("p-1")?.name).toBe("Typed");
  });
});
