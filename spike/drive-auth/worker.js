// Throwaway test for docs/sync-design.md. Everything runs in the worker, as the real sync would.
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const TEST_FILE = "spike-test.json";

let logging = Promise.resolve();
const log = (result, text) => {
  // One at a time, so quick entries don't overwrite each other.
  logging = logging.then(async () => {
    const { lines = [] } = await chrome.storage.local.get("lines");
    lines.push(`${new Date().toLocaleTimeString()} ${result} ${text}`);
    await chrome.storage.local.set({ lines });
  });
  return logging;
};

const getToken = async (interactive) => (await chrome.identity.getAuthToken({ interactive })).token;

const request = async (url, options = {}) => {
  const token = await getToken(false);
  const response = await fetch(url, {
    ...options,
    headers: { ...options.headers, Authorization: `Bearer ${token}` },
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${body.slice(0, 300)}`);
  return body ? JSON.parse(body) : null;
};

const upload = (url, method, metadata, content) => {
  const boundary = crypto.randomUUID();
  const part = (json) => `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${json}\r\n`;
  return request(`${url}?uploadType=multipart&fields=id,name,md5Checksum`, {
    method,
    headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
    body: `${part(JSON.stringify(metadata))}${part(JSON.stringify(content))}--${boundary}--`,
  });
};

const list = async () => {
  const query = "spaces=appDataFolder&pageSize=1000&fields=nextPageToken,files(id,name,md5Checksum)";
  return (await request(`${API}/files?${query}`)).files;
};

const step = async (name, run) => {
  try {
    const detail = await run();
    await log("PASS", detail ? `${name}: ${detail}` : name);
    return true;
  } catch (e) {
    await log("FAIL", `${name}: ${e.message}`);
    return false;
  }
};

const actions = {
  async signIn() {
    await log("....", "Sign-in started from the worker");
    await step("Sign-in finished in the worker", async () => {
      await getToken(true);
      const popups = await chrome.runtime.getContexts({ contextTypes: ["POPUP"] });
      return popups.length ? "popup was still open" : "popup had closed";
    });
  },

  async drive() {
    if (!(await step("Token without a prompt", async () => void (await getToken(false))))) return;

    await step("Account address without identity.email", async () => {
      const { user } = await request(`${API}/about?fields=user(emailAddress)`);
      if (!user?.emailAddress) throw new Error("no address returned");
      // Hidden, so the results can be shared.
      return user.emailAddress.replace(/^(.).*@/, "$1***@");
    });

    let file;
    const created = await step("Create a file using an id chosen in advance", async () => {
      const { ids } = await request(`${API}/files/generateIds?count=1&space=appDataFolder`);
      const metadata = { id: ids[0], name: TEST_FILE, parents: ["appDataFolder"] };
      file = await upload(UPLOAD, "POST", metadata, { text: "first ї 📝" });
      if (file.id !== ids[0]) throw new Error("Drive used a different id");
      return `md5 ${file.md5Checksum ? "returned" : "MISSING"}`;
    });
    if (!created) return;

    await step("Update changes the md5", async () => {
      const updated = await upload(`${UPLOAD}/${file.id}`, "PATCH", {}, { text: "second ї 📝" });
      if (updated.md5Checksum === file.md5Checksum) throw new Error("md5 is the same");
      file = updated;
    });

    await step("List shows the update", async () => {
      const found = (await list()).find((f) => f.id === file.id);
      if (!found) throw new Error("file isn't listed");
      if (found.md5Checksum !== file.md5Checksum) throw new Error("list shows an older md5");
    });

    await step("Download matches", async () => {
      const content = await request(`${API}/files/${file.id}?alt=media`);
      if (content.text !== "second ї 📝") throw new Error("content differs");
    });
  },

  async listFiles() {
    await step("Files in the app folder", async () => `${(await list()).length}`);
  },

  async deleteFiles() {
    await step("Deleted test files", async () => {
      const files = (await list()).filter((f) => f.name === TEST_FILE);
      for (const f of files) await request(`${API}/files/${f.id}`, { method: "DELETE" });
      return `${files.length}`;
    });
  },

  async disconnect() {
    await step("Access removed", async () => {
      const token = await getToken(false);
      const response = await fetch("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        body: new URLSearchParams({ token }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      await chrome.identity.clearAllCachedAuthTokens();
    });
  },
};

chrome.runtime.onMessage.addListener((name, sender, sendResponse) => {
  if (!Object.hasOwn(actions, name)) return false;
  actions[name]().finally(() => sendResponse(true));
  return true;
});
