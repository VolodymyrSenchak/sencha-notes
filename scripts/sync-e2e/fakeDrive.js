// A stand-in for Google Drive and sign-in: one account, used by machines "A" and "B". The token is the machine's name.
const crypto = require("crypto");
const http = require("http");

const md5 = (text) => crypto.createHash("md5").update(text).digest("hex");
const error = (reason) => ({ error: { errors: [{ reason }] } });

const createFakeDrive = async () => {
  /** id → { name, content } */
  const files = new Map();
  /** Tests change these: `refuse` closes Google's window, `slow` delays it (ms), `full` rejects uploads. */
  const machines = { A: { signedIn: false, asked: 0 }, B: { signedIn: false, asked: 0 } };
  let nextId = 1;

  const answer = async (request, url, body) => {
    const { pathname, searchParams } = url;
    if (pathname === "/token") {
      const who = searchParams.get("who");
      const machine = machines[who];
      if (searchParams.get("interactive") === "true") {
        machine.asked++;
        if (machine.slow) await new Promise((resolve) => setTimeout(resolve, machine.slow));
        if (!machine.refuse) machine.signedIn = true;
      }
      return machine.signedIn ? [200, { token: who }] : [403];
    }

    const machine = machines[(request.headers.authorization || "").replace("Bearer ", "")];
    if (!machine?.signedIn) return [401, error("authError")];
    if (pathname === "/drive/v3/about") return [200, { user: { emailAddress: "test@example.com" } }];
    if (pathname === "/drive/v3/files/generateIds") {
      const count = Number(searchParams.get("count"));
      return [200, { ids: Array.from({ length: count }, () => `f${String(nextId++).padStart(6, "0")}`) }];
    }
    if (pathname === "/drive/v3/files") {
      const list = Array.from(files, ([id, { name, content }]) => ({ id, name, md5Checksum: md5(content) }));
      return [200, { files: list }];
    }

    const id = pathname.split("/").pop();
    if (pathname.startsWith("/upload/")) {
      if (machine.full) return [403, error("storageQuotaExceeded")];
      const boundary = request.headers["content-type"].split("boundary=")[1];
      const [metadata, content] = body
        .split(`--${boundary}`)
        .slice(1, 3)
        .map((part) => part.slice(part.indexOf("\r\n\r\n") + 4, -2));
      if (request.method === "POST") {
        const { id: newId, name } = JSON.parse(metadata);
        files.set(newId, { name, content });
      } else {
        files.get(id).content = content;
      }
      return [200, { md5Checksum: md5(content) }];
    }

    if (!files.has(id)) return [404];
    if (request.method === "DELETE") {
      files.delete(id);
      return [204];
    }
    const { content } = files.get(id);
    return [200, searchParams.get("alt") === "media" ? content : { md5Checksum: md5(content) }];
  };

  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    let status = 200;
    let data;
    if (request.method !== "OPTIONS") {
      try {
        const url = new URL(request.url, "http://localhost");
        [status, data] = await answer(request, url, Buffer.concat(chunks).toString());
      } catch (e) {
        console.error("Fake Drive failed", e);
        status = 500;
      }
    }
    response.writeHead(status, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "*, Authorization",
      "Access-Control-Allow-Methods": "*",
      "Content-Type": "application/json",
    });
    response.end(typeof data === "string" ? data : JSON.stringify(data ?? {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  return {
    files,
    machines,
    address: `http://127.0.0.1:${server.address().port}`,
    stop: () => {
      server.close();
      server.closeAllConnections();
    },
  };
};

module.exports = { createFakeDrive };
