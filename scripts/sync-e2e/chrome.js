// Starts Chrome with its own profile and a copy of build-dev/ that talks to the fake Drive, and drives the app in it.
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const BUILD = path.join(__dirname, "../../build-dev");
const CHROME = process.env.CHROME || "google-chrome";
const KEY_CODES = { Tab: 9, Enter: 13, Escape: 27 };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Copies the build with Google's address and sign-in replaced. Nothing else differs from the real build. */
const copyExtension = (who, driveAddress, target) => {
  fs.cpSync(BUILD, target, { recursive: true });
  const file = path.join(target, "background.js");
  const code = fs.readFileSync(file, "utf8");
  const call = "chrome.identity.getAuthToken(";
  if (code.split(call).length !== 2 || !code.includes("https://www.googleapis.com")) {
    throw new Error("The worker's Google calls look different. Update copyExtension() so none reach the real Google.");
  }
  const getToken = `self.__getToken = async ({ interactive }) => {
    const response = await fetch("${driveAddress}/token?who=${who}&interactive=" + !!interactive);
    if (!response.ok) throw new Error("not signed in");
    return response.json();
  };\n`;
  const patched = code.replaceAll("https://www.googleapis.com", driveAddress).replace(call, "self.__getToken(");
  fs.writeFileSync(file, getToken + patched);
};

/** DevTools protocol over a pipe. `Extensions.loadUnpacked` isn't available over a port. */
const connect = (chrome) => {
  const pending = new Map();
  let lastId = 0;
  let buffer = "";
  let stopped = null;
  const stop = (message) => {
    stopped ??= new Error(message);
    pending.forEach(({ reject }) => reject(stopped));
    pending.clear();
  };
  chrome.once("error", (e) => stop(`Can't start Chrome. Set CHROME to its path. ${e.message}`));
  chrome.once("exit", () => stop("Chrome stopped"));
  // Writing to a Chrome that is gone. The events above say why.
  chrome.stdio[3].on("error", () => undefined);
  chrome.stdio[4].setEncoding("utf8").on("data", (data) => {
    const messages = (buffer + data).split("\0");
    buffer = messages.pop();
    for (const { id, error, result } of messages.map((message) => JSON.parse(message))) {
      const request = pending.get(id);
      pending.delete(id);
      if (error) request?.reject(new Error(error.message));
      else request?.resolve(result);
    }
  });
  return (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      if (stopped) return reject(stopped);
      const id = ++lastId;
      pending.set(id, { resolve, reject });
      chrome.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
};

const launch = async (who, driveAddress, dir) => {
  const extension = path.join(dir, `extension-${who}`);
  copyExtension(who, driveAddress, extension);
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      "--remote-debugging-pipe",
      "--enable-unsafe-extension-debugging",
      "--no-first-run",
      // Otherwise Chrome asks before the extension may reach the fake Drive on this machine.
      "--disable-features=LocalNetworkAccessChecks",
      `--user-data-dir=${path.join(dir, `profile-${who}`)}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
  );
  const exited = new Promise((resolve) => chrome.once("close", resolve));
  const send = connect(chrome);
  const { id } = await send("Extensions.loadUnpacked", { path: extension }).catch((e) => {
    chrome.kill();
    throw e;
  });

  /** Opens the app at the smallest popup size. Closing it stands for closing the popup. */
  const open = async () => {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const page = (method, params) => send(method, params, sessionId);
    await page("Page.enable");
    await page("Emulation.setFocusEmulationEnabled", { enabled: true });
    await page("Emulation.setDeviceMetricsOverride", { width: 650, height: 500, deviceScaleFactor: 1, mobile: false });
    const settings = JSON.stringify({ theme: "light", accent: "tea", size: "compact", textSize: 100, openOn: "last" });
    await page("Page.addScriptToEvaluateOnNewDocument", {
      source: `localStorage.setItem("app-settings-v2", ${JSON.stringify(settings)})`,
    });
    await page("Page.navigate", { url: `chrome-extension://${id}/index.html` });

    /** Runs statements in the page and returns what they `return`. */
    const run = async (code) => {
      const { result, exceptionDetails } = await page("Runtime.evaluate", {
        expression: `(async () => { ${code} })()`,
        awaitPromise: true,
        returnByValue: true,
      });
      if (exceptionDetails) throw new Error(`${who}: ${exceptionDetails.exception?.description} in ${code}`);
      return result.value;
    };
    const until = async (condition, ms = 10000) => {
      const end = Date.now() + ms;
      for (;;) {
        // The page may still be loading.
        const value = await run(`return ${condition}`).catch(() => false);
        if (value) return;
        if (Date.now() > end) {
          await screenshot(`timeout-${who}`);
          throw new Error(`${who}: waited too long for ${condition}`);
        }
        await sleep(50);
      }
    };
    /** Saves the page in both themes. */
    const screenshot = async (name) => {
      for (const theme of ["light", "dark"]) {
        await run(`document.documentElement.dataset.theme = "${theme}"`);
        await sleep(250); // Transitions
        const { data } = await page("Page.captureScreenshot", { format: "png" });
        fs.writeFileSync(path.join(dir, `${name}-${theme}.png`), Buffer.from(data, "base64"));
      }
      await run(`document.documentElement.dataset.theme = "light"`);
    };

    const press = async (key) => {
      const event = { key, code: key, windowsVirtualKeyCode: KEY_CODES[key] };
      await page("Input.dispatchKeyEvent", { type: "keyDown", ...event, ...(key === "Enter" ? { text: "\r" } : {}) });
      await page("Input.dispatchKeyEvent", { type: "keyUp", ...event });
      await sleep(60);
    };
    const insert = (text) => page("Input.insertText", { text });
    /** Types into the open note: over its title, or at the end of its text. */
    const typeTitle = async (text) => {
      await run(`const input = document.querySelector("#vn-note-title"); input.focus(); input.select()`);
      await insert(text);
    };
    const typeText = async (text) => {
      await run(`
        const editor = document.querySelector(".ql-editor");
        editor.focus();
        getSelection().selectAllChildren(editor);
        getSelection().collapseToEnd()`);
      await insert(text);
    };

    /** A button, by its label or text. */
    const button = (label) =>
      `[...document.querySelectorAll("button")]
        .find((b) => (b.getAttribute("aria-label") || b.textContent.trim()) === ${JSON.stringify(label)})`;
    const click = async (label) => {
      await until(`!!${button(label)}`);
      await run(`${button(label)}.click()`);
      await sleep(60);
    };

    await until(`!!document.querySelector(".vn-sidebar")`);
    return {
      run,
      until,
      screenshot,
      press,
      insert,
      typeTitle,
      typeText,
      button,
      click,
      focusOn: (label) => run(`${button(label)}.focus()`),
      focused: () =>
        run(`const e = document.activeElement; return e.getAttribute("aria-label") || e.textContent.trim()`),
      openNote: async (name) => {
        const rows = `[...document.querySelectorAll(".vn-row.is-note")]`;
        await run(`${rows}.find((row) => row.textContent === ${JSON.stringify(name)}).click()`);
        await sleep(100);
      },
      newNote: async (title, text) => {
        await click("New note");
        await until(`document.activeElement?.id === "vn-note-title"`);
        await typeTitle(title);
        await typeText(text);
        await sleep(700);
      },
      /** What is stored, as "section/title/text". */
      notes: () =>
        run(`
          const db = await new Promise((resolve, reject) => {
            const request = indexedDB.open("notesDB");
            request.onsuccess = () => resolve(request.result);
            request.onerror = reject;
          });
          const sections = await new Promise((resolve) => {
            const request = db.transaction("sections").objectStore("sections").getAll();
            request.onsuccess = () => resolve(request.result);
          });
          db.close();
          const plain = (html) => html.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ");
          const line = (section, page) => [section.name, page.name, plain(page.content.text)].join("/");
          return sections.flatMap((section) => section.pages.map((page) => line(section, page))).sort()`),
      /** Runs a whole sync. */
      sync: () => run(`await chrome.runtime.sendMessage({ type: "sync" })`),
      /** The sign above the sidebar's footer, or null. */
      sign: () => run(`return document.querySelector(".vn-sync-sign")?.textContent ?? null`),
      untilSign: (shown) => until(`${shown ? "!!" : "!"}document.querySelector(".vn-sync-sign")`),
      openSyncSettings: async () => {
        if (!(await run(`return !!document.querySelector(".vn-sheet")`))) await click("Settings");
        // scrollIntoView() would also move the app, which can't be scrolled back by hand.
        await run(`
          const body = document.querySelector(".vn-sheet-body");
          body.scrollTop = document.querySelector(".vn-sync-group").offsetTop - body.offsetTop`);
      },
      untilSyncShows: (text) =>
        until(`document.querySelector(".vn-sync-group").textContent.includes(${JSON.stringify(text)})`),
      close: () => send("Target.closeTarget", { targetId }),
    };
  };

  return {
    open,
    stop: async () => {
      chrome.kill();
      await exited;
    },
  };
};

module.exports = { launch, sleep };
