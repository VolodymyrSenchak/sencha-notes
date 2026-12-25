import { isEqual, max, omit } from "lodash";
import { v4 } from "uuid";
import { Section, SectionPage } from "../models";
import { RecordData, RecordKind, SyncRecord, Version } from "./types";

export type Records = Map<string, RecordData>;

export const recordKey = (kind: RecordKind, id: string) => `${kind}-${id}`;
export const kindOf = (key: string): RecordKind => (key.startsWith("note-") ? "note" : "section");
export const idOf = (key: string) => key.slice(key.indexOf("-") + 1);
export const fileName = (key: string) => `${key}.json`;

export const keyFromFileName = (name: string): string | null => {
  const match = /^((?:section|note)-.+)\.json$/.exec(name);
  return match ? match[1] : null;
};

const toJson = (value: unknown): RecordData => JSON.parse(JSON.stringify(value));

// v1 imports can hold a string, and a broken one must not stop the sync.
const isoDate = (value: unknown): string => {
  const date = new Date(value as string);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
};

/** `updatedAt` is only for display, so a difference in it alone isn't a change. */
export const sameData = (a: RecordData | null, b: RecordData | null): boolean =>
  a === b || (!!a && !!b && isEqual(omit(a, "updatedAt"), omit(b, "updatedAt")));

const noteData = (page: SectionPage, sectionId: string): RecordData => ({
  ...toJson(omit(page, "id", "index", "remoteRev")),
  sectionId,
});

const baseOrder = (records: Map<string, SyncRecord>, key: string): Record<string, number> =>
  records.get(key)?.base?.data.order ?? {};

/** Splits sections into sync records. */
export const toRecords = (sections: Section[], known: Map<string, SyncRecord>): Records => {
  const result: Records = new Map();
  for (const section of sections) {
    const key = recordKey("section", section.id);
    const order: Record<string, number> = {};
    section.pages.forEach((page, i) => {
      order[page.id] = Number.isFinite(page.index) ? page.index : i;
      result.set(recordKey("note", page.id), noteData(page, section.id));
    });
    result.set(key, {
      ...toJson(omit(section, "id", "pages")),
      createdAt: isoDate(section.createdAt),
      // Keeps entries of notes that aren't here. A note may simply not have arrived yet, and dropping its entry would
      // look like a local change.
      order: { ...baseOrder(known, key), ...order },
    });
  }
  return result;
};

/**
 * Notes are synced by id, so ids must be unique strings. An interrupted move in older versions could store a note in
 * two sections. Returns the same array when there is nothing to fix.
 */
export const repairIds = (sections: Section[], known: Map<string, SyncRecord>): Section[] => {
  const uses = new Map<string, { sectionId: string; page: SectionPage }[]>();
  let broken = false;
  for (const section of sections) {
    if (typeof section.id !== "string") broken = true;
    for (const page of section.pages) {
      const list = uses.get(page.id) ?? [];
      list.push({ sectionId: section.id, page });
      uses.set(page.id, list);
      if (list.length > 1 || typeof page.id !== "string") broken = true;
    }
  }
  if (!broken) return sections;

  const drop = new Set<SectionPage>();
  const rename = new Set<SectionPage>();
  uses.forEach((list, id) => {
    if (typeof id !== "string") {
      list.forEach((use) => rename.add(use.page));
      return;
    }
    if (list.length < 2) return;
    // An exact copy still in the section it was moved from is the leftover of that move.
    const from = known.get(recordKey("note", id))?.base?.data.sectionId;
    const old = list.find((use) => use.sectionId === from);
    const [other] = list.filter((use) => use !== old);
    if (list.length === 2 && old && sameData(noteData(old.page, ""), noteData(other.page, ""))) drop.add(old.page);
    else list.slice(1).forEach((use) => rename.add(use.page));
  });

  return sections.map((section) => {
    const id = typeof section.id === "string" ? section.id : v4();
    if (id === section.id && !section.pages.some((p) => drop.has(p) || rename.has(p))) return section;
    const pages = section.pages
      .filter((page) => !drop.has(page))
      .map((page) => (rename.has(page) ? { ...page, id: v4() } : page));
    return { ...section, id, pages };
  });
};

export interface LocalChange {
  key: string;
  /** The local record this change was worked out from. If it is different by now, the change is skipped. */
  expected: RecordData | null;
  next: RecordData | null;
  /** Set when `next` has text that was downloaded. */
  remoteRev?: string;
  /** Another change that must be applied together with this one, or not at all. */
  requires?: string;
}

/** Applies changes to stored sections. Returns untouched ones as the same objects, so they aren't rewritten. */
export const applyChanges = (
  sections: Section[],
  changes: LocalChange[],
  known: Map<string, SyncRecord>,
): { sections: Section[]; skipped: Set<string> } => {
  const current = toRecords(sections, known);
  const skipped = new Set<string>();
  changes.forEach((c) => {
    if (!sameData(current.get(c.key) ?? null, c.expected)) skipped.add(c.key);
  });

  const withChanges = (): Records => {
    const records = new Map(current);
    for (const c of changes) {
      if (skipped.has(c.key)) continue;
      if (c.next) records.set(c.key, c.next);
      else records.delete(c.key);
    }
    return records;
  };
  const skipImpossible = () => {
    for (const c of changes) {
      if (c.requires && skipped.has(c.requires)) skipped.add(c.key);
      if (c.requires && skipped.has(c.key)) skipped.add(c.requires);
    }
    const records = withChanges();
    // No note may end up without a section: skip both moving it there and deleting that section.
    const homeless = new Set<string>();
    records.forEach((data, key) => {
      if (kindOf(key) !== "note" || records.has(recordKey("section", data.sectionId))) return;
      homeless.add(key);
      homeless.add(recordKey("section", data.sectionId));
    });
    changes.forEach((c) => homeless.has(c.key) && skipped.add(c.key));
  };
  // Skipping one change can make another impossible, so repeat until nothing more has to be skipped.
  let before: number;
  do {
    before = skipped.size;
    skipImpossible();
  } while (skipped.size !== before);
  const result = withChanges();

  const applied = changes.filter((c) => !skipped.has(c.key));
  if (!applied.length) return { sections, skipped };

  const touched = new Set<string>();
  const touch = (key: string, data: RecordData | null | undefined) => {
    if (kindOf(key) === "section") touched.add(idOf(key));
    else if (data) touched.add(data.sectionId);
  };
  applied.forEach((c) => {
    touch(c.key, c.next);
    touch(c.key, current.get(c.key));
  });

  const pages = new Map<string, SectionPage>();
  const originals = new Map<string, Section>();
  for (const section of sections) {
    originals.set(section.id, section);
    section.pages.forEach((page) => pages.set(page.id, page));
  }
  const changedNotes = new Map(applied.map((c) => [c.key, c] as const));
  const notesBySection = new Map<string, string[]>();
  result.forEach((data, key) => {
    if (kindOf(key) !== "note") return;
    const list = notesBySection.get(data.sectionId) ?? [];
    list.push(idOf(key));
    notesBySection.set(data.sectionId, list);
  });

  const build = (id: string): Section => {
    const key = recordKey("section", id);
    const { order, ...fields } = result.get(key)!;
    const original = originals.get(id);
    const noteIds = notesBySection.get(id) ?? [];
    let last = max(noteIds.map((noteId) => order[noteId]).filter((n) => n !== undefined)) ?? -1;

    const built = noteIds.map((noteId): SectionPage => {
      const index = order[noteId] ?? ++last;
      const change = changedNotes.get(recordKey("note", noteId));
      const page = pages.get(noteId);
      if (!change && page) return page.index === index ? page : { ...page, index };
      const { sectionId, ...data } = result.get(recordKey("note", noteId))!;
      const remoteRev = change?.remoteRev ?? page?.remoteRev;
      return { ...data, ...(remoteRev ? { remoteRev } : {}), id: noteId, index } as SectionPage;
    });
    if (original && !changedNotes.has(key)) return { ...original, pages: built };
    return { ...fields, id, createdAt: new Date(fields.createdAt), pages: built } as Section;
  };

  const kept = sections.filter((s) => result.has(recordKey("section", s.id)));
  const added = Array.from(touched).filter((id) => !originals.has(id) && result.has(recordKey("section", id)));
  return {
    sections: [...kept.map((s) => (touched.has(s.id) ? build(s.id) : s)), ...added.map(build)],
    skipped,
  };
};

const isObject = (value: unknown): value is Record<string, any> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const numbersOnly = (value: Record<string, unknown>): Record<string, number> =>
  Object.fromEntries(Object.entries(value).filter((e): e is [string, number] => Number.isFinite(e[1])));

export const serializeVersion = (key: string, version: Version): string =>
  JSON.stringify({ kind: kindOf(key), id: idOf(key), ...version });

/** Reads a downloaded file. Null means it can't be trusted, and must be neither used nor overwritten. */
export const parseVersion = (key: string, content: string): Version | null => {
  let file: unknown;
  try {
    file = JSON.parse(content);
  } catch {
    return null;
  }
  if (!isObject(file) || file.kind !== kindOf(key) || file.id !== idOf(key)) return null;
  if (typeof file.rev !== "string" || !isObject(file.counters) || !isObject(file.data)) return null;

  const { rev, data } = file;
  const counters = numbersOnly(file.counters);
  if (file.deleted === true && file.kind === "note") return { rev, counters, deleted: true, data: {} };
  if (typeof data.name !== "string") return null;

  if (file.kind === "note") {
    if (typeof data.sectionId !== "string" || !isObject(data.content) || typeof data.content.text !== "string") {
      return null;
    }
    const wrongDates = ["createdAt", "updatedAt"].filter((field) => !Number.isFinite(data[field]));
    return { rev, counters, data: omit(data, wrongDates) };
  }

  const section: RecordData = {
    ...(Number.isFinite(data.displayOrder) ? data : omit(data, "displayOrder")),
    createdAt: isoDate(data.createdAt),
    order: isObject(data.order) ? numbersOnly(data.order) : {},
  };
  return { rev, counters, ...(file.deleted === true ? { deleted: true } : {}), data: section };
};
