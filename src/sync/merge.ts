import { isEqual, omit, union } from "lodash";
import { v5 } from "uuid";
import { sameData } from "./records";
import { Counters, RecordData, RecordKind, Version } from "./types";

/**
 * What a record looked like before the two sides changed it: its data, null if it didn't exist or was deleted, or
 * undefined if that isn't known.
 */
export type Ancestor = RecordData | null | undefined;

export interface MergeResult {
  data: RecordData | null;
  /** Remote text that lost to different local text. It must be kept as a separate note. */
  conflictText?: string;
}

/** Whether version `a` was built on `b`, directly or through other versions. */
export const includes = (a: Version, b: Version): boolean => {
  if (!Object.keys(b.counters).every((machine) => (a.counters[machine] ?? 0) >= b.counters[machine])) return false;
  // Equal counters with another `rev` mean two machines share an id, for example after copying a browser profile.
  return !isEqual(a.counters, b.counters) || a.rev === b.rev;
};

export const joinCounters = (...all: (Counters | undefined)[]): Counters => {
  const result: Counters = {};
  for (const counters of all) {
    for (const machine of Object.keys(counters ?? {})) {
      result[machine] = Math.max(result[machine] ?? 0, counters![machine]);
    }
  }
  return result;
};

const isBlank = (html: string) => !/<(img|video|iframe)\b/i.test(html) && !html.replace(/<[^>]*>|&nbsp;|\s/g, "");

const mergeOrder = (local: Counters = {}, remote: Counters = {}, before: Counters = {}): Counters => {
  const result: Counters = {};
  for (const id of union(Object.keys(local), Object.keys(remote))) {
    const index = local[id] === before[id] ? remote[id] : local[id];
    if (index !== undefined) result[id] = index;
  }
  return result;
};

const mergeFields = (local: RecordData, remote: RecordData, before: RecordData): MergeResult => {
  const data: RecordData = {};
  let conflictText: string | undefined;

  for (const field of union(Object.keys(local), Object.keys(remote))) {
    const [l, r, b] = [local[field], remote[field], before[field]];
    let value = l;
    if (field === "updatedAt") value = Math.max(l ?? 0, r ?? 0);
    else if (field === "order") value = mergeOrder(l, r, b);
    else if (isEqual(l, b)) value = r;
    else if (field === "content" && !isEqual(r, b) && l.text !== r.text) {
      if (isBlank(l.text)) value = r;
      else if (!isBlank(r.text)) conflictText = r.text;
    }
    if (value !== undefined) data[field] = value;
  }
  return conflictText === undefined ? { data } : { data, conflictText };
};

// Adding, moving or removing notes changes a section's `order`, and dragging any section changes `displayOrder` of the
// rest. Neither is a reason to bring back a section that was deleted elsewhere.
const isEdited = (kind: RecordKind, data: RecordData, before: Ancestor) => {
  if (!before) return true;
  if (kind === "note") return !sameData(data, before);
  return !isEqual(omit(data, "order", "displayOrder"), omit(before, "order", "displayOrder"));
};

/** Combines a local and a remote record. Null means it doesn't exist or was deleted. */
export const mergeRecord = (
  kind: RecordKind,
  local: RecordData | null,
  remote: RecordData | null,
  before: Ancestor,
): MergeResult => {
  if (local && remote) {
    if (before && sameData(local, before)) return { data: remote };
    if (before && sameData(remote, before)) return { data: local };
    return mergeFields(local, remote, before ?? {});
  }
  // Deleted on one side: an edit on the other side wins.
  const live = local ?? remote;
  return { data: live && isEdited(kind, live, before) ? live : null };
};

const CONFLICT_NAMESPACE = "b4a3c1de-8f0b-4c59-9a53-6f0f3f3d0f5e";

/** Always the same for the same conflict, so repeating an interrupted sync doesn't add another copy. */
export const conflictCopyId = (noteId: string, remoteRev: string) => v5(`${noteId}/${remoteRev}`, CONFLICT_NAMESPACE);
