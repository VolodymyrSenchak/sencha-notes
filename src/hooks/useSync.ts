import { useCallback, useEffect, useRef, useState } from "react";
import { sectionsService } from "../services/sectionsService";
import { syncService } from "../services/syncService";
import { SyncRequest, SyncStatus } from "../sync/status";

/** Status and actions of Google Drive sync. `status` is null until the worker answers, and when there is no sync. */
export const useSync = (notify: (message: string) => void) => {
  const available = syncService.isAvailable();
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const connected = useRef(false);

  const update = useCallback((next: SyncStatus | undefined) => {
    if (!next) return;
    connected.current = next.connected;
    setStatus(next);
    setUnreachable(false);
  }, []);

  const send = useCallback(
    async (request: SyncRequest) => {
      try {
        update(await syncService.send(request));
      } catch (e) {
        console.error("The sync worker didn't answer", e);
        setUnreachable(true);
      }
    },
    [update],
  );

  useEffect(() => {
    if (!available) return;
    const stopEvents = syncService.onEvent(({ status: next, conflictCopies }) => {
      update(next);
      if (conflictCopies) notify("Edited on two machines. Both versions kept.");
    });
    // Sent for every save, not every few seconds: a popup can close right after the last one.
    const stopChanges = sectionsService.onLocalChange(() => {
      if (connected.current) send({ type: "changed" });
    });
    send({ type: "status" }).then(() => {
      if (connected.current) send({ type: "sync" });
    });
    return () => {
      stopEvents();
      stopChanges();
    };
  }, [available, notify, send, update]);

  return { available, status, unreachable, send, restart: syncService.restart };
};
