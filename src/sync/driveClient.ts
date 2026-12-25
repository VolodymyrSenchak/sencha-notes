import { SyncError } from "./status";
import { Remote, RemoteFile } from "./types";

const FILES = "https://www.googleapis.com/drive/v3/files";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const ABOUT = "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)";

const JSON_TYPE = "application/json; charset=UTF-8";
const ATTEMPTS = 4;
// Drive accepts up to 5 MB in one request. Leaves room for the metadata.
const MAX_SIMPLE_UPLOAD = 4.5 * 1024 * 1024;

export interface DriveOptions {
  getToken: () => Promise<string>;
  /** Called with a token that Google rejected, so the next `getToken` returns a new one. */
  forgetToken: (token: string) => Promise<void>;
  fetch: typeof fetch;
  wait: (ms: number) => Promise<void>;
}

export interface DriveClient extends Remote {
  account(): Promise<string | undefined>;
}

const errorReason = async (response: Response): Promise<string> => {
  try {
    const { error } = await response.json();
    return error?.errors?.[0]?.reason ?? error?.status ?? "";
  } catch {
    return "";
  }
};

const toError = async (response: Response): Promise<SyncError> => {
  const { status } = response;
  const reason = await errorReason(response);
  const message = `Drive answered ${status} ${reason}`.trim();
  if (status === 401) return new SyncError("sign-in", message);
  if (reason === "storageQuotaExceeded") return new SyncError("drive-full", message);
  if (reason === "insufficientPermissions") return new SyncError("sign-in", message);
  if (status === 429 || status >= 500 || /rateLimitExceeded/i.test(reason)) return new SyncError("busy", message);
  return new SyncError("unknown", message);
};

export const createDriveClient = ({ getToken, forgetToken, fetch, wait }: DriveOptions): DriveClient => {
  /** Retries what may work a moment later. A 404 is returned, because a missing file is a normal answer. */
  const request = async (url: string, init: RequestInit = {}): Promise<Response> => {
    let renewedToken = false;
    for (let attempt = 1; ; attempt++) {
      const token = await getToken();
      let error: SyncError;
      try {
        const response = await fetch(url, {
          ...init,
          headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` },
        });
        if (response.ok || response.status === 404) return response;
        error = await toError(response);
        if (response.status === 401 && !renewedToken) {
          renewedToken = true;
          await forgetToken(token);
          continue;
        }
      } catch (e) {
        error = new SyncError("offline", String(e));
      }
      if (attempt >= ATTEMPTS || (error.problem !== "busy" && error.problem !== "offline")) throw error;
      await wait(1000 * 2 ** (attempt - 1) * (1 + Math.random() / 2));
    }
  };

  const json = async (url: string, init?: RequestInit) => {
    const response = await request(url, init);
    if (response.status === 404) throw new SyncError("busy", "The file was removed during the sync");
    return response.json();
  };

  const upload = async (method: "POST" | "PATCH", url: string, metadata: object, content: string): Promise<string> => {
    const body = new Blob([content], { type: JSON_TYPE });
    let result;
    if (body.size <= MAX_SIMPLE_UPLOAD) {
      const boundary = `sennotes-${crypto.randomUUID()}`;
      const part = (text: string) => `--${boundary}\r\nContent-Type: ${JSON_TYPE}\r\n\r\n${text}\r\n`;
      result = await json(`${url}?uploadType=multipart&fields=md5Checksum`, {
        method,
        headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
        body: `${part(JSON.stringify(metadata))}${part(content)}--${boundary}--`,
      });
    } else {
      const session = await request(`${url}?uploadType=resumable&fields=md5Checksum`, {
        method,
        headers: { "Content-Type": JSON_TYPE },
        body: JSON.stringify(metadata),
      });
      const location = session.headers.get("Location");
      if (!location) throw new SyncError("unknown", "Drive didn't accept a large note");
      result = await json(location, { method: "PUT", body });
    }
    if (!result.md5Checksum) throw new SyncError("unknown", "Drive didn't confirm an upload");
    return result.md5Checksum;
  };

  return {
    list: async () => {
      const files: RemoteFile[] = [];
      let pageToken: string | undefined;
      do {
        const query = new URLSearchParams({
          spaces: "appDataFolder",
          pageSize: "1000",
          fields: "nextPageToken,files(id,name,md5Checksum)",
          ...(pageToken ? { pageToken } : {}),
        });
        const page = await json(`${FILES}?${query}`);
        for (const { id, name, md5Checksum } of page.files) files.push({ id, name, md5: md5Checksum });
        pageToken = page.nextPageToken;
      } while (pageToken);
      return files;
    },
    download: async (id) => {
      const response = await request(`${FILES}/${id}?alt=media`);
      return response.status === 404 ? null : response.text();
    },
    md5: async (id) => {
      const response = await request(`${FILES}/${id}?fields=md5Checksum`);
      return response.status === 404 ? null : (await response.json()).md5Checksum;
    },
    newIds: async (count) => (await json(`${FILES}/generateIds?space=appDataFolder&count=${count}`)).ids,
    create: (id, name, content) => upload("POST", UPLOAD, { id, name, parents: ["appDataFolder"] }, content),
    update: (id, content) => upload("PATCH", `${UPLOAD}/${id}`, {}, content),
    remove: async (id) => void (await request(`${FILES}/${id}`, { method: "DELETE" })),
    account: async () => (await json(ABOUT)).user?.emailAddress,
  };
};
