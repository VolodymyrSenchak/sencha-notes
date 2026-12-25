import { sectionsService } from "../services/sectionsService";
import { syncStorage } from "../storage/syncStorage";
import { createDriveClient } from "../sync/driveClient";
import { SYNC_CHANNEL, SyncError, SyncEvent, SyncRequest } from "../sync/status";
import { createSyncController } from "./syncController";

const SOON = "sync-soon";
const PERIODIC = "sync-periodic";
const PERIODIC_MINUTES = 15;

const getToken = async (interactive: boolean): Promise<string> => {
  try {
    const { token } = await chrome.identity.getAuthToken({ interactive });
    if (token) return token;
  } catch (e) {
    // Without a connection Chrome can't renew the token either, and asking the user to sign in would be wrong.
    if (!navigator.onLine) throw new SyncError("offline", String(e));
    throw new SyncError("sign-in", String(e));
  }
  throw new SyncError("sign-in", "No token");
};

const start = () => {
  const channel = new BroadcastChannel(SYNC_CHANNEL);
  const controller = createSyncController({
    local: sectionsService,
    store: syncStorage,
    remote: createDriveClient({
      getToken: () => getToken(false),
      forgetToken: (token) => chrome.identity.removeCachedAuthToken({ token }).then(() => undefined),
      fetch: (...args) => fetch(...args),
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    }),
    signIn: async () => void (await getToken(true)),
    // Only on this machine. Revoking access would sign out the user's other machines too.
    signOut: () => chrome.identity.clearAllCachedAuthTokens(),
    alarms: {
      soon: (delayInMinutes) => void chrome.alarms.create(SOON, { delayInMinutes }),
      cancelSoon: () => void chrome.alarms.clear(SOON),
      startPeriodic: () => void chrome.alarms.create(PERIODIC, { periodInMinutes: PERIODIC_MINUTES }),
      stop: () => void chrome.alarms.clearAll(),
    },
    lock: (task) => navigator.locks.request("sennotes-sync", task) as ReturnType<typeof task>,
    publish: (event: SyncEvent) => channel.postMessage(event),
  });

  chrome.runtime.onMessage.addListener((request: SyncRequest, _sender, respond) => {
    controller.handle(request).then(respond, (e) => {
      console.error("Sync request failed", e);
      respond(undefined);
    });
    return true; // The answer comes later.
  });
  chrome.alarms.onAlarm.addListener(() => void controller.onAlarm());
  chrome.runtime.onStartup.addListener(() => void controller.onStart());
  chrome.runtime.onInstalled.addListener(() => void controller.onStart());
};

// Sync exists only in builds whose manifest has a Google client id.
if (chrome.runtime.getManifest().oauth2) start();
