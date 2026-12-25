import { createDriveClient } from "./driveClient";

const reply = (status: number, body: unknown = {}, headers: Record<string, string> = {}) => ({
  ok: status < 400,
  status,
  headers: { get: (name: string) => headers[name] ?? null },
  json: async () => body,
  text: async () => JSON.stringify(body),
});
const failure = (status: number, reason: string) => reply(status, { error: { errors: [{ reason }] } });

const setup = (...replies: (ReturnType<typeof reply> | Error)[]) => {
  const calls: { url: string; init: any }[] = [];
  const tokens = ["t1", "t2"];
  const wait = jest.fn(async () => undefined);
  const client = createDriveClient({
    getToken: async () => tokens[0],
    forgetToken: async (token) => void tokens.splice(tokens.indexOf(token), 1),
    fetch: (async (url: string, init: any) => {
      calls.push({ url, init });
      const next = replies.shift();
      if (!next) throw new Error("unexpected request");
      if (next instanceof Error) throw next;
      return next;
    }) as unknown as typeof fetch,
    wait,
  });
  return { client, calls, wait };
};

it("reads every page of the file list", async () => {
  const { client, calls } = setup(
    reply(200, { files: [{ id: "1", name: "a", md5Checksum: "x" }], nextPageToken: "next" }),
    reply(200, { files: [{ id: "2", name: "b", md5Checksum: "y" }] }),
  );
  expect(await client.list()).toEqual([{ id: "1", name: "a", md5: "x" }, { id: "2", name: "b", md5: "y" }]);
  expect(calls[0].url).toContain("spaces=appDataFolder");
  expect(calls[1].url).toContain("pageToken=next");
});

it("creates a file in the app folder with the given id", async () => {
  const { client, calls } = setup(reply(200, { md5Checksum: "m" }));
  expect(await client.create("id1", "note-1.json", "{\"text\":\"ї 📝\"}")).toBe("m");
  const { init } = calls[0];
  expect(init.method).toBe("POST");
  expect(init.body).toContain(JSON.stringify({ id: "id1", name: "note-1.json", parents: ["appDataFolder"] }));
  expect(init.body).toContain("ї 📝");
  expect(init.headers.Authorization).toBe("Bearer t1");
});

it("uploads large notes in a separate session", async () => {
  const { client, calls } = setup(reply(200, {}, { Location: "https://session" }), reply(200, { md5Checksum: "m" }));
  expect(await client.update("id1", "x".repeat(5 * 1024 * 1024))).toBe("m");
  expect(calls[0]).toMatchObject({ url: expect.stringContaining("uploadType=resumable"), init: { method: "PATCH" } });
  expect(calls[1]).toMatchObject({ url: "https://session", init: { method: "PUT" } });
});

it("gets a new token when Google rejects the old one, but only once", async () => {
  const good = setup(reply(401), reply(200, { user: { emailAddress: "a@b.c" } }));
  expect(await good.client.account()).toBe("a@b.c");
  expect(good.calls[1].init.headers.Authorization).toBe("Bearer t2");

  const bad = setup(reply(401), reply(401));
  await expect(bad.client.account()).rejects.toMatchObject({ problem: "sign-in" });
});

it("retries when Google is busy or can't be reached", async () => {
  const { client, wait: pauses } = setup(
    failure(403, "userRateLimitExceeded"),
    reply(503),
    new TypeError("x"),
    reply(200, { ids: ["1"] }),
  );
  expect(await client.newIds(1)).toEqual(["1"]);
  expect(pauses).toHaveBeenCalledTimes(3);
});

it.each([
  ["busy", Array(4).fill(reply(500))],
  ["offline", Array(4).fill(new TypeError("Failed to fetch"))],
  ["drive-full", [failure(403, "storageQuotaExceeded")]],
  ["unknown", [failure(403, "accessNotConfigured")]],
])("reports %s", async (problem, replies) => {
  await expect(setup(...replies).client.list()).rejects.toMatchObject({ problem });
});

it("treats a missing file as an answer when reading or deleting, and as a failure when writing", async () => {
  const { client } = setup(reply(404), reply(404), reply(404), reply(404));
  expect(await client.download("x")).toBeNull();
  expect(await client.md5("x")).toBeNull();
  await client.remove("x");
  await expect(client.update("x", "{}")).rejects.toMatchObject({ problem: "busy" });
});
