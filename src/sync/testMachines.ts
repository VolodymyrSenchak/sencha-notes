import { cloneDeep, orderBy } from "lodash";
import { orderPages } from "../common/utils/notes";
import { Section, SectionPage } from "../models";
import { syncOnce, SyncOptions } from "./engine";
import { LocalNotes, Remote, SyncRecord, SyncState, SyncStore } from "./types";

/** Runs before and after every outside operation. Tests use it to stop a pass or to do something in between. */
export type Hook = (operation: string) => Promise<void> | void;

const hash = (text: string) => {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
  return `${h}:${text.length}`;
};

/** An in-memory Drive folder with the same guarantees as the real one: no locks, and duplicate names are allowed. */
export class FakeDrive {
  files = new Map<string, { name: string; content: string }>();
  writes = 0;
  private lastId = 0;

  connect(hook: Hook = () => undefined): Remote {
    const run = async <T>(operation: string, action: () => T): Promise<T> => {
      await hook(operation);
      const result = action();
      await hook(`${operation} done`);
      return result;
    };
    const { files } = this;
    const write = (id: string, name: string, content: string) => {
      files.set(id, { name, content });
      this.writes++;
      return hash(content);
    };
    return {
      list: () =>
        run("list", () => Array.from(files, ([id, { name, content }]) => ({ id, name, md5: hash(content) }))),
      download: (id) => run("download", () => files.get(id)?.content ?? null),
      md5: (id) => run("md5", () => (files.has(id) ? hash(files.get(id)!.content) : null)),
      newIds: (count) =>
        run("newIds", () => Array.from({ length: count }, () => `f${String(++this.lastId).padStart(6, "0")}`)),
      create: (id, name, content) =>
        run("create", () => {
          if (files.has(id)) throw new Error("409: id already exists");
          return write(id, name, content);
        }),
      update: (id, content) =>
        run("update", () => {
          if (!files.has(id)) throw new Error("404");
          return write(id, files.get(id)!.name, content);
        }),
      remove: (id) => run("remove", () => void files.delete(id)),
    };
  }

  json(name: string) {
    const file = Array.from(this.files.values()).find((f) => f.name === name);
    return file && JSON.parse(file.content);
  }
}

export class Machine {
  sections: Section[] = [];
  records = new Map<string, SyncRecord>();
  state: SyncState | null = null;
  hook: Hook = () => undefined;
  localWrites = 0;

  constructor(readonly name: string, private readonly drive: FakeDrive) {}

  private readonly local: LocalNotes = {
    getSections: async () => {
      await this.hook("read notes");
      return cloneDeep(this.sections);
    },
    changeSections: async (ids, update) => {
      await this.hook("write notes");
      const before = cloneDeep(this.sections);
      const after = update(before);
      this.localWrites += after.filter((s) => !before.includes(s)).length;
      this.sections = cloneDeep(after);
      const result = cloneDeep(after);
      await this.hook("write notes done");
      return result;
    },
  };

  private readonly store: SyncStore = {
    load: async () => cloneDeep({ state: this.state, records: Array.from(this.records.values()) }),
    save: async (state, records) => {
      const copy = cloneDeep({ state, records });
      await this.hook("write state");
      if (copy.state) this.state = copy.state;
      copy.records.forEach((r) => this.records.set(r.id, r));
      await this.hook("write state done");
    },
    reset: async (state) => {
      await this.hook("reset");
      this.records.clear();
      this.state = cloneDeep(state);
    },
  };

  remote = () => this.drive.connect((operation) => this.hook(operation));
  syncStore = () => this.store;
  sync = (options?: SyncOptions) => syncOnce(this.local, this.store, this.remote(), options);

  // ----- what a user does -----
  addSection(id: string, noteIds: string[] = [], extra: Partial<Section> = {}) {
    const pages = noteIds.map((n, index) => ({ id: n, name: n, content: { text: `<p>${n}</p>` }, index }));
    this.sections.push({ id, name: id, createdAt: new Date(2026, 0, 1), pages, ...extra });
  }
  section = (id: string) => this.sections.find((s) => s.id === id);
  notes = () => this.sections.flatMap((s) => orderPages(s.pages).map((page) => ({ page, section: s })));
  note = (id: string): SectionPage | undefined => this.notes().find((n) => n.page.id === id)?.page;
  write(id: string, text: string) {
    this.note(id)!.content = { text };
  }
  deleteNote(id: string) {
    this.sections.forEach((s) => (s.pages = s.pages.filter((p) => p.id !== id)));
  }
  deleteSection(id: string) {
    this.sections = this.sections.filter((s) => s.id !== id);
  }
  moveNote(id: string, toSection: string) {
    const page = this.note(id)!;
    this.deleteNote(id);
    const { pages } = this.section(toSection)!;
    pages.push({ ...page, index: Math.max(-1, ...pages.map((p) => p.index)) + 1 });
  }

  /** Everything the user can see, in a form that is equal on machines with the same notes. */
  view() {
    return orderBy(this.sections, "id").map((s) => ({
      id: s.id,
      name: s.name,
      color: s.color,
      isInbox: !!s.isInbox,
      displayOrder: s.displayOrder,
      createdAt: new Date(s.createdAt).toISOString(),
      notes: orderBy(s.pages, "id").map(({ id, name, content, pinned, index }) => ({
        id,
        name,
        text: content.text,
        pinned: !!pinned,
        index,
      })),
    }));
  }
}
