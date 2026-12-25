import { pageTitle, searchNotes } from "../../common/utils/notes";
import { Section } from "../../models";
import { mergeImport, repairSection, validateSectionsFile } from "./ImportExport";

jest.mock("../../services/sectionsService", () => ({ sectionsService: {} }));

describe("validateSectionsFile", () => {
  it.each([
    ["not an array", {}],
    ["a section name that isn't text", [{ name: ["A"], pages: [] }]],
    ["a section without pages", [{ name: "A" }]],
    ["a page without content", [{ name: "A", pages: [{ name: "x" }] }]],
  ])("rejects %s", (_, data) => expect(validateSectionsFile(data)).toBe(false));
});

describe("repairSection", () => {
  it("fills in missing required fields so the section can be shown and searched", () => {
    const data: unknown = [{ name: "A", pages: [{ content: { text: "<p>hello</p>" } }, { content: {} }] }];
    if (!validateSectionsFile(data)) throw new Error("should be accepted");

    const section = repairSection(data[0]);
    expect(section.id).toBeTruthy();
    expect(section.pages[0].id).toBeTruthy();
    expect(section.pages[0].id).not.toBe(section.pages[1].id);
    expect(section.pages.map((p) => p.index)).toEqual([0, 1]);
    expect(section.pages[1].content.text).toBe("");
    expect(section.pages.map(pageTitle)).toEqual(["Untitled", "Untitled"]);
    expect(searchNotes([section], "hello")).toHaveLength(1);
  });

  it("leaves a complete v1 section unchanged", () => {
    const section: Section = {
      id: "s",
      name: "Work",
      createdAt: "2023-01-01T00:00:00.000Z" as unknown as Date,
      displayOrder: 1,
      pages: [{ id: "p", name: "Plan", content: { text: "<p>Ship it</p>" }, index: -2 }],
    };
    expect(repairSection(section)).toEqual(section);
  });
});

describe("mergeImport", () => {
  const section = (id: string, name: string, extra: Partial<Section> = {}): Section => ({
    id,
    name,
    createdAt: new Date(2023, 1, 1),
    pages: [],
    ...extra,
  });
  const ids = (sections: Section[]) => sections.map((s) => s.id);

  it("replaces the section with the same name and keeps the others", () => {
    const other = section("other", "Home");
    const result = mergeImport([section("old", "Work"), other], [section("new", " work ")]);
    expect(ids(result)).toEqual(["other", "new"]);
    expect(result[0]).toBe(other);
  });

  it("gives an import a new id when a different section has it", () => {
    const result = mergeImport([section("x", "Home")], [section("x", "Work")]);
    expect(result.map((s) => s.name)).toEqual(["Home", "Work"]);
    expect(result[1].id).not.toBe("x");
  });

  it("keeps two imported sections with the same name", () => {
    const result = mergeImport([section("1", "Work")], [section("1", "Work"), section("2", "Work")]);
    expect(ids(result)).toEqual(["1", "2"]);
  });

  it("never ends up with two Inboxes", () => {
    const inbox = { isInbox: true };
    const added = mergeImport([section("1", "Inbox", inbox)], [section("2", "Notes", inbox)]);
    expect(added.filter((s) => s.isInbox)).toHaveLength(1);
    const replaced = mergeImport([section("1", "Inbox", inbox)], [section("2", "Inbox", inbox)]);
    expect(replaced).toMatchObject([{ id: "2", isInbox: true }]);
  });
});
