import { v4 } from "uuid";
import { Section } from "../models";
import { conflictCopyId, includes, joinCounters, mergeRecord } from "./merge";
import {
  applyChanges,
  fileName,
  idOf,
  keyFromFileName,
  kindOf,
  LocalChange,
  parseVersion,
  recordKey,
  Records,
  repairIds,
  sameData,
  serializeVersion,
  toRecords,
} from "./records";
import { LocalNotes, RecordData, Remote, RemoteFile, SyncRecord, SyncStore, Version } from "./types";

const VAULT_FILE = "vault.json";
const FORMAT = 1;
const PARALLEL_REQUESTS = 4;

// More deletions than this, if they are also over half of all notes, need the user's confirmation.
const MAX_UNCONFIRMED_DELETIONS = 10;

export interface SyncOptions {
  /** The user pressed Connect, so a folder that was closed by "Delete synced notes" may be used again. */
  connect?: boolean;
  /** The user's answer to `confirm-deletions`. */
  deletions?: "allow" | "restore";
}

export type SyncResult =
  | {
      status: "synced";
      /** Something changed during the pass, so another one is needed. */
      again: boolean;
      /** Ids of notes created to keep a second version. */
      conflictCopies: string[];
      /** Files that couldn't be read. They are left alone. */
      unreadable: string[];
    }
  /** Nothing was changed. Sync again with `deletions` set. */
  | { status: "confirm-deletions"; count: number; from: "this-machine" | "another-machine" }
  /** The synced notes were deleted from Drive on another machine. This one is now disconnected. */
  | { status: "closed" }
  /** Drive was written by a newer version of the app. */
  | { status: "outdated" };

/** One section or note during a pass. */
interface Entry {
  key: string;
  local: RecordData | null;
  next: RecordData | null;
  record: SyncRecord;
  /** Whether either side changed it since the last sync. */
  changed: boolean;
  /** Downloaded in this pass, so `record` must be saved. */
  merged: boolean;
  /** Left for a later pass: not applied, saved or uploaded. */
  held: boolean;
  /** Its file couldn't be read, so it must not be overwritten either. Always held. */
  blocked: boolean;
  remoteRev?: string;
  conflicts: { text: string; rev: string }[];
}

const isRejected = (result: PromiseSettledResult<void>): result is PromiseRejectedResult =>
  result.status === "rejected";

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);

const inParallel = async <T>(items: T[], run: (item: T) => Promise<void>) => {
  for (let i = 0; i < items.length; i += PARALLEL_REQUESTS) {
    const results = await Promise.allSettled(items.slice(i, i + PARALLEL_REQUESTS).map(run));
    const failed = results.find(isRejected);
    if (failed) throw failed.reason;
  }
};

const liveData = (version: Version | undefined): RecordData | null =>
  version && !version.deleted ? version.data : null;

const isVault = (file: RemoteFile) => file.name === VAULT_FILE;

const vaultContent = (vaultId: string, closed = false) =>
  JSON.stringify({ format: FORMAT, vaultId, ...(closed ? { closed: true } : {}) });

const openVault = async (
  remote: Remote,
  files: RemoteFile[],
  connect: boolean,
): Promise<{ vaultId: string; files: RemoteFile[] } | "closed" | "outdated"> => {
  // Two machines connecting at once can both create one. All of them settle on the lowest id.
  const [vault, ...extra] = files.filter(isVault).sort(byId);
  const others = files.filter((file) => !isVault(file));

  if (!vault) {
    const [id] = await remote.newIds(1);
    const vaultId = v4();
    await remote.create(id, VAULT_FILE, vaultContent(vaultId));
    return { vaultId, files: others };
  }

  const content = JSON.parse((await remote.download(vault.id)) ?? "null");
  if (content?.format > FORMAT) return "outdated";
  if (typeof content?.vaultId !== "string") throw new Error("The sync folder can't be read");
  if (content.closed) {
    if (!connect) return "closed";
    await inParallel(others, (file) => remote.remove(file.id));
    const vaultId = v4();
    await remote.update(vault.id, vaultContent(vaultId));
    return { vaultId, files: [] };
  }
  await inParallel(extra, (file) => remote.remove(file.id));
  return { vaultId: content.vaultId, files: others };
};

/** Merges one downloaded version into an entry. */
const mergeVersion = (entry: Entry, remote: Version, keepCounters: boolean) => {
  const { base, pending } = entry.record;
  const started = pending?.version;

  let ancestor: Version | undefined;
  if (started && includes(remote, started)) ancestor = started;
  else if (base && includes(remote, base)) ancestor = base;
  // Older than what this machine already has. Nothing to learn from it, and it will be uploaded over.
  else if (base && includes(base, remote)) return;

  // Without an ancestor, Drive's version was not built on ours: it overwrote it, or this is the first connection.
  const before = ancestor && liveData(ancestor);
  const theirs = liveData(remote);
  const previousText = entry.next?.content?.text;
  const { data, conflictText } = mergeRecord(kindOf(entry.key), entry.next, theirs, before);

  if (conflictText !== undefined) entry.conflicts.push({ text: conflictText, rev: remote.rev });
  if (data && data.content?.text !== previousText) entry.remoteRev = remote.rev;
  if (before === undefined || !sameData(theirs, before)) entry.changed = true;
  entry.next = data;
  entry.merged = true;
  entry.record = {
    ...entry.record,
    pending: undefined,
    base: {
      ...remote,
      // If the result differs it will be uploaded, and must then count as built on everything this machine has seen.
      counters:
        sameData(data, theirs) && !keepCounters
          ? remote.counters
          : joinCounters(base?.counters, started?.counters, remote.counters),
    },
  };
};

const undoDeletions = (entries: Map<string, Entry>) =>
  entries.forEach((entry) => {
    const lost = entry.next ? null : (entry.local ?? liveData(entry.record.base));
    if (!lost) return;
    entry.next = lost;
    entry.changed = true;
  });

// A note edited on one machine can be in a section that was deleted on another.
const keepSectionsOfNotes = (entries: Map<string, Entry>) => {
  const needed = new Map<Entry, boolean>();
  entries.forEach((note) => {
    if (kindOf(note.key) !== "note" || !note.next || note.held) return;
    const section = entries.get(recordKey("section", note.next.sectionId));
    // Its section hasn't arrived yet, or can't be read.
    if (!section || (section.blocked && !section.local)) note.held = true;
    else if (!section.next) needed.set(section, needed.get(section) || note.changed);
  });
  needed.forEach((changed, section) => {
    const data = section.local ?? section.record.base?.data ?? null;
    if (!data) return;
    section.next = data;
    // If no note was changed, the machine that deleted the section is probably still deleting its notes. Wait for it.
    if (!changed && section.local) section.held = true;
    else section.changed = true;
  });
};

// Every machine creates its own Inbox, so the first sync always finds two.
const joinInboxes = (entries: Map<string, Entry>) => {
  const inboxes = Array.from(entries.values())
    .filter((e) => kindOf(e.key) === "section" && e.next?.isInbox && !e.blocked)
    .sort((a, b) => {
      const [x, y] = [a.next!.createdAt, b.next!.createdAt];
      return x === y ? (a.key < b.key ? -1 : 1) : x < y ? -1 : 1;
    });
  const [kept, ...others] = inboxes;

  for (const other of others) {
    const order = { ...kept.next!.order };
    entries.forEach((note) => {
      if (kindOf(note.key) !== "note" || note.next?.sectionId !== idOf(other.key)) return;
      note.next = { ...note.next, sectionId: idOf(kept.key) };
      note.changed = true;
      const index = other.next!.order[idOf(note.key)];
      if (index !== undefined) order[idOf(note.key)] = index;
    });
    kept.next = { ...kept.next, order };
    kept.held = false;
    other.next = null;
    other.held = false;
  }
};

const conflictCopies = (entries: Map<string, Entry>): LocalChange[] => {
  const copies: LocalChange[] = [];
  entries.forEach((note) => {
    if (!note.next || note.held) return;
    const { pinned, ...data } = note.next;
    for (const { text, rev } of note.conflicts) {
      const id = conflictCopyId(idOf(note.key), rev);
      const key = recordKey("note", id);
      // An earlier pass that was interrupted already made it.
      if (entries.has(key) || copies.some((c) => c.key === key)) continue;
      const name = `${data.name.trim() || "Untitled"} (conflict copy)`;
      copies.push({
        key,
        expected: null,
        next: { ...data, name, content: { ...data.content, text } },
        requires: note.key,
      });

      // Right after the original.
      const section = entries.get(recordKey("section", data.sectionId))!;
      const order = section.next!.order;
      section.next = { ...section.next, order: { ...order, [id]: (order[idOf(note.key)] ?? 0) + 0.5 } };
    }
  });
  return copies;
};

const findMassDeletion = (entries: Map<string, Entry>): SyncResult | null => {
  const notes = Array.from(entries.values()).filter((e) => kindOf(e.key) === "note" && !e.held);
  const check = (existing: Entry[], from: "this-machine" | "another-machine"): SyncResult | null => {
    const count = existing.filter((e) => !e.next).length;
    if (count <= MAX_UNCONFIRMED_DELETIONS || count * 2 <= existing.length) return null;
    return { status: "confirm-deletions", count, from };
  };
  return (
    check(notes.filter((e) => e.local), "another-machine") ??
    check(notes.filter((e) => liveData(e.record.base)), "this-machine")
  );
};

const uploadOrder = (key: string, live: boolean, exists: boolean) => {
  // A section goes before its notes and is deleted after them, so other machines never see a note without one. New
  // notes go before changed ones: a conflict copy must be safe before the version it came from is overwritten.
  if (kindOf(key) === "section") return live ? 0 : 4;
  if (!live) return 3;
  return exists ? 2 : 1;
};

// Drops order entries of notes that are known to be deleted or in another section. Unknown ones may still arrive.
const pruneOrder = (key: string, data: RecordData, current: Records, known: Map<string, SyncRecord>): RecordData => ({
  ...data,
  order: Object.fromEntries(
    Object.entries(data.order).filter(([noteId]) => {
      const noteKey = recordKey("note", noteId);
      const note = current.get(noteKey);
      return note ? note.sectionId === idOf(key) : !known.has(noteKey);
    }),
  ),
});

/**
 * Runs one sync pass: list, download, merge, save locally, upload. It can stop at any point and be run again.
 * The caller must make sure that only one pass runs at a time on this machine.
 */
export const syncOnce = async (
  local: LocalNotes,
  store: SyncStore,
  remote: Remote,
  options: SyncOptions = {},
): Promise<SyncResult> => {
  const vault = await openVault(remote, await remote.list(), !!options.connect);
  if (vault === "outdated") return { status: "outdated" };
  if (vault === "closed") {
    await store.reset(null);
    return { status: "closed" };
  }

  let { state, records } = await store.load();
  if (state?.vaultId !== vault.vaultId) {
    // First connection, another account, or a recreated folder. What was synced before says nothing about this one.
    state = { machineId: v4(), uploads: 0, vaultId: vault.vaultId };
    records = [];
    await store.reset(state);
  }
  const known = new Map(records.map((record) => [record.id, record] as const));

  // ----- download -----
  const files = new Map<string, RemoteFile[]>();
  vault.files.forEach((file) => {
    const key = keyFromFileName(file.name);
    if (key) files.set(key, [...(files.get(key) ?? []), file].sort(byId));
  });
  const versions = new Map<string, Version[]>();
  const unreadable = new Set<string>();
  const vanished = new Set<string>();
  const toDownload = Array.from(files.entries()).filter(([key, list]) => {
    const record = known.get(key);
    return list.length > 1 || record?.fileId !== list[0].id || record.md5 !== list[0].md5;
  });
  await inParallel(toDownload, async ([key, list]) => {
    const found: Version[] = [];
    for (const file of list) {
      const content = await remote.download(file.id);
      const version = content === null ? null : parseVersion(key, content);
      if (version) found.push(version);
      else (content === null ? vanished : unreadable).add(key);
    }
    versions.set(key, found);
  });

  // Drive has an upload this machine doesn't remember: its browser profile was copied or restored from a backup. Take a
  // new identity, or new uploads would reuse numbers and look like versions other machines already have.
  const { machineId, uploads: started } = state;
  if (Array.from(versions.values()).some((list) => list.some((v) => (v.counters[machineId] ?? 0) > started))) {
    state = { ...state, machineId: v4(), uploads: 0 };
  }

  // ----- merge -----
  let sections = await local.getSections();
  if (repairIds(sections, known) !== sections) {
    sections = await local.changeSections(null, (all) => repairIds(all, known));
  }
  const localRecords = toRecords(sections, known);
  const entries = new Map<string, Entry>();
  const keys = new Set([...Array.from(localRecords.keys()), ...Array.from(known.keys()), ...Array.from(files.keys())]);
  keys.forEach((key) => {
    const data = localRecords.get(key) ?? null;
    const record = known.get(key) ?? { id: key };
    const blocked = unreadable.has(key) || vanished.has(key);
    if (blocked && !data && !record.base) return;
    const entry: Entry = {
      key,
      local: data,
      next: data,
      record,
      changed: !sameData(data, liveData(record.base)),
      merged: false,
      held: blocked,
      blocked,
      conflicts: [],
    };
    entries.set(key, entry);
    if (blocked) return;
    const found = versions.get(key) ?? [];
    found.forEach((version) => mergeVersion(entry, version, found.length > 1));
    if (entry.merged) entry.record = { ...entry.record, fileId: files.get(key)![0].id, md5: files.get(key)![0].md5 };
  });

  if (options.deletions === "restore") undoDeletions(entries);
  keepSectionsOfNotes(entries);
  joinInboxes(entries);
  if (!options.deletions) {
    const massDeletion = findMassDeletion(entries);
    if (massDeletion) return massDeletion;
  }

  // ----- save locally -----
  const copies = conflictCopies(entries);
  const changes: LocalChange[] = [...copies];
  entries.forEach(({ key, local: expected, next, held, remoteRev }) => {
    if (!held && !sameData(expected, next)) changes.push({ key, expected, next, remoteRev });
  });
  let skipped = new Set<string>();
  if (changes.length) {
    sections = await local.changeSections(null, (all: Section[]) => {
      const result = applyChanges(all, changes, known);
      skipped = result.skipped;
      return result.sections;
    });
  }

  // Only now: if this didn't run, the next pass would merge again and find the same result already saved.
  const left = new Set(skipped);
  const mergedRecords: SyncRecord[] = [];
  entries.forEach((entry) => {
    if (entry.held) left.add(entry.key);
    else if (entry.merged && !skipped.has(entry.key)) mergedRecords.push(entry.record);
  });
  if (mergedRecords.length) await store.save(null, mergedRecords);
  mergedRecords.forEach((record) => known.set(record.id, record));

  // ----- upload -----
  const current = toRecords(sections, known);
  const uploads: { key: string; data: RecordData | null; order: number }[] = [];
  new Set([...Array.from(current.keys()), ...Array.from(known.keys())]).forEach((key) => {
    if (left.has(key)) return;
    const data = current.get(key) ?? null;
    const record = known.get(key);
    const list = files.get(key) ?? [];
    const outdated = list.length > 1 || (list.length === 1 && list[0].md5 !== record?.md5);
    const missing = !!data && !list.length;
    const edited = !sameData(data, liveData(record?.base));
    if (edited || missing || outdated) uploads.push({ key, data, order: uploadOrder(key, !!data, !!list.length) });
  });

  let again = skipped.size > 0 || vanished.size > 0;
  const newIds = await (async () => {
    const count = uploads.filter(({ key }) => !files.has(key) && !known.get(key)?.pending).length;
    const ids: string[] = [];
    while (ids.length < count) ids.push(...(await remote.newIds(Math.min(count - ids.length, 1000))));
    return ids;
  })();

  // Reserved together and before the first upload, so a number can't be used twice even if the pass is stopped.
  const machine = state;
  let number = machine.uploads;
  if (uploads.length) await store.save({ ...machine, uploads: number + uploads.length }, []);

  const upload = async ({ key, data }: { key: string; data: RecordData | null }) => {
    const [file, ...extra] = files.get(key) ?? [];
    const record = known.get(key) ?? { id: key };
    // Another machine may have uploaded since the list was made. Merge that first.
    if (file && (await remote.md5(file.id)) !== file.md5) {
      again = true;
      return;
    }

    const isSection = kindOf(key) === "section";
    const version: Version = {
      rev: v4(),
      counters: joinCounters(record.base?.counters, record.pending?.version.counters, {
        [machine.machineId]: ++number,
      }),
      ...(data ? {} : { deleted: true }),
      data: data ? (isSection ? pruneOrder(key, data, current, known) : data) : isSection ? record.base!.data : {},
    };
    const fileId = file?.id ?? record.pending?.fileId ?? newIds.pop()!;
    await store.save(null, [{ ...record, pending: { fileId, version } }]);

    const content = serializeVersion(key, version);
    const md5 = file ? await remote.update(fileId, content) : await remote.create(fileId, fileName(key), content);
    const done: SyncRecord = { id: key, fileId, md5, base: version };
    await store.save(null, [done]);
    known.set(key, done);
    for (const duplicate of extra) await remote.remove(duplicate.id);
  };
  for (let order = 0; order <= 4; order++) {
    await inParallel(uploads.filter((u) => u.order === order), upload);
  }

  return {
    status: "synced",
    again,
    conflictCopies: copies.filter((c) => !skipped.has(c.key)).map((c) => idOf(c.key)),
    unreadable: Array.from(unreadable, fileName),
  };
};

/** Deletes the synced notes from Drive and tells other machines to disconnect. Local notes stay everywhere. */
export const deleteSyncedNotes = async (store: SyncStore, remote: Remote): Promise<void> => {
  const files = await remote.list();
  const [vault] = files.filter(isVault).sort(byId);
  // First, or another machine would upload everything again.
  if (vault) await remote.update(vault.id, vaultContent(v4(), true));
  else await remote.create((await remote.newIds(1))[0], VAULT_FILE, vaultContent(v4(), true));
  await inParallel(files.filter((file) => file !== vault), (file) => remote.remove(file.id));
  await store.reset(null);
};

