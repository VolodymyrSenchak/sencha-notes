import { SYNC_CHANNEL, SyncEvent, SyncRequest, SyncStatus } from "../sync/status";

/** The app's connection to the background worker, which does the syncing. */
export const syncService = {
  /** False on the website and in extension builds without a Google client id. */
  isAvailable: (): boolean => typeof chrome !== "undefined" && !!chrome.runtime?.getManifest?.().oauth2,

  send: (request: SyncRequest): Promise<SyncStatus | undefined> => chrome.runtime.sendMessage(request),

  /** Restarts the whole extension, which closes the popup. Notes are already saved. */
  restart: () => chrome.runtime.reload(),

  onEvent: (listener: (event: SyncEvent) => void): (() => void) => {
    const channel = new BroadcastChannel(SYNC_CHANNEL);
    channel.addEventListener("message", (e) => listener(e.data));
    return () => channel.close();
  },
};
