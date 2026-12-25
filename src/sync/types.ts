import { Section } from "../models";

export type RecordKind = "section" | "note";

/** A section or note as it is synced: plain JSON, so fields added by newer versions of the app survive a round trip. */
export type RecordData = Record<string, any>;

/** How many uploads of each machine a version includes. Shows whether one version was built on another. */
export type Counters = Record<string, number>;

export interface Version {
  rev: string;
  counters: Counters;
  deleted?: boolean;
  /** Empty for a deleted note. A deleted section keeps its data, so it can be brought back. */
  data: RecordData;
}

/** What this machine knows about one file. */
export interface SyncRecord {
  id: string;
  fileId?: string;
  md5?: string;
  /** The last version this machine and Drive agreed on. */
  base?: Version;
  /** An upload that was started. If this is still here on the next pass, it may or may not have arrived. */
  pending?: { fileId: string; version: Version };
}

export interface SyncState {
  machineId: string;
  /** Number of uploads this machine has started. Never goes down, so no two uploads share a number. */
  uploads: number;
  vaultId: string;
}

export interface RemoteFile {
  id: string;
  name: string;
  md5: string;
}

export interface Remote {
  list(): Promise<RemoteFile[]>;
  /** Null when the file no longer exists. */
  download(id: string): Promise<string | null>;
  md5(id: string): Promise<string | null>;
  newIds(count: number): Promise<string[]>;
  /** Both return the md5 of what was stored. */
  create(id: string, name: string, content: string): Promise<string>;
  update(id: string, content: string): Promise<string>;
  remove(id: string): Promise<void>;
}

export interface LocalNotes {
  getSections(): Promise<Section[]>;
  changeSections(ids: string[] | null, update: (sections: Section[]) => Section[]): Promise<Section[]>;
}

export interface SyncStore {
  load(): Promise<{ state: SyncState | null; records: SyncRecord[] }>;
  /** Saves everything it is given in one transaction. */
  save(state: SyncState | null, records: SyncRecord[]): Promise<void>;
  /** Forgets all records. With null, also forgets the state. */
  reset(state: SyncState | null): Promise<void>;
}
