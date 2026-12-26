// Tests sync in two real Chrome profiles against a fake Drive. See "Testing" in docs/architecture.md.
// Usage: npm run build:extension:dev && npm run test:sync
//    or: npm run build:extension && npm run test:sync -- --release
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { launch, sleep } = require("./chrome");
const { createFakeDrive } = require("./fakeDrive");

const release = process.argv.includes("--release");
const build = path.join(__dirname, "../..", release ? "build" : "build-dev");

let failures = 0;
const check = (name, passed, details) => {
  if (!passed) failures++;
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${passed ? "" : ` → ${JSON.stringify(details)}`}`);
};
const checkEqual = (name, actual, expected) => check(name, actual === expected, { actual, expected });

const some = (notes, ...texts) => notes.some((note) => texts.every((text) => note.includes(text)));
const inBulk = (notes) => notes.filter((note) => note.startsWith("Bulk/")).length;
const checkSame = async (name, a, b, passes = () => true) => {
  const [here, there] = [await a.notes(), await b.notes()];
  check(name, JSON.stringify(here) === JSON.stringify(there) && passes(here), { here, there });
};

const connectWithMouse = async (app) => {
  await app.openSyncSettings();
  await app.click("Connect Google Drive");
  await app.click("Continue to Google");
  await app.untilSyncShows("Synced");
};

const GROUPS = {
  /** Connecting by keyboard, closing the popup, conflicts and focus. */
  connect: async ({ drive, chromeA, a, b }) => {
    const { machines, files } = drive;
    checkEqual("no sign while sync is off", await a.sign(), null);
    await a.openSyncSettings();
    await a.screenshot("off");

    await a.focusOn("Connect Google Drive");
    await a.press("Enter");
    await a.until(`!!document.querySelector(".vn-confirm")`);
    checkEqual("the explanation comes before Google", machines.A.asked, 0);
    checkEqual("the dialog starts on Cancel", await a.focused(), "Cancel");
    const link = `return document.querySelector(".vn-confirm a")?.href`;
    checkEqual("it links to the privacy policy", await a.run(link), "https://notes.vsen.app/privacy.html");
    await a.screenshot("explanation");
    const fits = `const r = document.querySelector(".vn-confirm").getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight`;
    check("the dialog fits the smallest popup", await a.run(fits));
    await a.press("Escape");
    check("Esc leaves Settings open", await a.run(`return !!document.querySelector(".vn-sheet")`));
    checkEqual("Esc returns focus", await a.focused(), "Connect Google Drive");

    machines.A.refuse = true;
    await a.press("Enter");
    await a.press("Tab");
    checkEqual("Tab reaches Continue", await a.focused(), "Continue to Google");
    await a.press("Enter");
    await a.untilSyncShows("sign-in didn’t finish");
    checkEqual("no sign after a cancelled sign-in", await a.sign(), null);

    Object.assign(machines.A, { refuse: false, slow: 1200 });
    await a.press("Enter");
    await a.press("Tab");
    await a.press("Enter");
    await a.untilSyncShows("Connecting…");
    checkEqual("focus stays while connecting", await a.focused(), "Connecting…");
    machines.A.slow = 0;
    await a.untilSyncShows("Synced");
    checkEqual("focus stays after connecting", await a.focused(), "Sync now");
    await a.screenshot("on");

    await connectWithMouse(b);
    await a.sync();
    await b.sync();
    await a.sync();
    const both = (notes) => some(notes, "Alpha/from A") && some(notes, "Beta/from B");
    await checkSame("both machines have both notes", a, b, both);
    checkEqual("no sign when all is well", (await a.sign()) ?? (await b.sign()), null);
    await a.press("Escape");
    await b.press("Escape");

    // From here on nothing asks A to sync, except the message sent while typing.
    await a.openNote("Alpha");
    await a.typeText(" plus closing");
    await sleep(400);
    await a.close();
    const uploaded = () => [...files.values()].some(({ content }) => content.includes("closing"));
    for (let i = 0; i < 40 && !uploaded(); i++) await sleep(250);
    check("text typed right before closing the popup is uploaded", uploaded());
    await b.sync();
    check("the other machine gets it", some(await b.notes(), "plus closing"), await b.notes());
    a = await chromeA.open();
    await a.sync();

    machines.A.signedIn = false;
    await a.sync();
    await a.untilSign(true);
    checkEqual("sign: signed out", await a.sign(), "Sign in to keep syncing");
    await a.screenshot("sign-signed-out");
    await a.openNote("Alpha");
    await b.openNote("Alpha");
    await a.typeText(" EDIT-A");
    await b.typeText(" EDIT-B");
    await sleep(700);
    await b.sync();
    const { asked } = machines.A;
    await a.run(`document.querySelector(".vn-sync-sign").focus()`);
    await a.press("Enter");
    await sleep(300);
    checkEqual("the sign opens Settings on its button", await a.focused(), "Sign in");
    const inView = `
      const group = document.querySelector(".vn-sync-group").getBoundingClientRect();
      const body = document.querySelector(".vn-sheet-body").getBoundingClientRect();
      const shifted = document.querySelector(".vn-app").scrollLeft;
      return group.top >= body.top - 1 && group.top < body.bottom - 120 && !shifted`;
    check("the Sync group is in view and the app hasn't shifted", await a.run(inView));
    await a.screenshot("settings-signed-out");
    await a.press("Enter");
    await a.untilSign(false);
    await a.until(`document.body.textContent.includes("Both versions kept")`);
    await a.screenshot("conflict-toast");
    checkEqual("signing in again goes straight to Google", machines.A.asked, asked + 1);
    await a.sync();
    await b.sync();
    await a.sync();
    const kept = (notes) => some(notes, "EDIT-A") && some(notes, "conflict copy", "EDIT-B");
    await checkSame("a conflict keeps both versions on both machines", a, b, kept);
    await a.press("Escape");

    await a.openNote("Alpha");
    await a.typeText("!");
    await a.openSyncSettings();
    await a.focusOn("Sync now");
    await b.openNote("Alpha");
    await b.typeText("?");
    await sleep(600);
    await b.sync();
    await a.sync();
    await sleep(1300); // Quill highlights code a second after an edit.
    check("synced text arrives in the open note", some(await a.notes(), "?"), await a.notes());
    checkEqual("it doesn't take focus", await a.focused(), "Sync now");
  },

  /** Everything that needs the user, and disconnecting. */
  problems: async ({ drive, chromeA, a, b }) => {
    const { machines, files } = drive;
    for (const app of [a, b]) {
      await connectWithMouse(app);
      await app.press("Escape");
    }
    await a.sync();
    await b.sync();
    const count = (await a.notes()).length;

    machines.A.full = true;
    await a.openNote("Beta");
    await a.typeText(" more");
    await sleep(600);
    await a.sync();
    await a.untilSign(true);
    checkEqual("sign: Drive full", await a.sign(), "Google Drive is full");
    await a.screenshot("sign-drive-full");
    machines.A.full = false;
    await a.sync();
    await a.untilSign(false);

    const vault = [...files.values()].find(({ name }) => name === "vault.json");
    const { content } = vault;
    vault.content = JSON.stringify({ ...JSON.parse(content), format: 99 });
    await a.sync();
    await a.untilSign(true);
    checkEqual("sign: newer version elsewhere", await a.sign(), "Update to keep syncing");
    await a.click("Update to keep syncing");
    await sleep(300);
    await a.screenshot("settings-outdated");
    await a.press("Escape");
    vault.content = content;
    await a.sync();
    await a.untilSign(false);

    await a.run(`
      const db = await new Promise((resolve) => {
        const request = indexedDB.open("notesDB");
        request.onsuccess = () => resolve(request.result);
      });
      const pages = Array.from({ length: 14 }, (_, i) => (
        { id: "bulk" + i, name: "B" + i, index: i, content: { text: "<p>bulk " + i + "</p>" } }
      ));
      const tx = db.transaction("sections", "readwrite");
      tx.objectStore("sections").put({ id: "bulk", name: "Bulk", createdAt: new Date(), displayOrder: 5, pages });
      await new Promise((resolve) => (tx.oncomplete = resolve));
      db.close()`);
    await a.sync();
    await b.sync();
    checkEqual("14 more notes reach the other machine", inBulk(await b.notes()), 14);
    await a.close();
    a = await chromeA.open();

    const deleteBulk = async () => {
      await a.click("Bulk options");
      await a.click("Delete section…");
      await a.click("Delete section");
      await sleep(400);
      await a.sync();
      await a.untilSign(true);
    };
    await deleteBulk();
    checkEqual("sign: many deletions", await a.sign(), "Sync needs your answer");
    await b.sync();
    checkEqual("nothing is deleted elsewhere before the answer", inBulk(await b.notes()), 14);
    await a.click("Sync needs your answer");
    await sleep(300);
    checkEqual("focus is on the safe answer", await a.focused(), "Restore them");
    await a.screenshot("deletions-here");
    await a.press("Enter");
    await a.untilSign(false);
    checkEqual("Restore brings them back", inBulk(await a.notes()), 14);
    checkEqual("focus stays in the group", await a.focused(), "Sync");
    await a.press("Escape");

    await deleteBulk();
    await a.click("Sync needs your answer");
    await a.click("Delete 14");
    await a.untilSign(false);
    await b.sync();
    await b.untilSign(true);
    checkEqual("the other machine asks too", inBulk(await b.notes()), 14);
    await b.click("Sync needs your answer");
    await sleep(300);
    await b.screenshot("deletions-elsewhere");
    await b.click("Delete 14");
    await b.untilSign(false);
    await b.press("Escape");
    await a.sync();
    await b.sync();
    await checkSame("deleted on both, other notes stay", a, b, (notes) => notes.length === count);

    const inDrive = files.size;
    await a.openSyncSettings();
    await a.click("Disconnect");
    await a.until(`!!${a.button("Connect Google Drive")}`);
    checkEqual("disconnecting keeps the notes here", (await a.notes()).length, count);
    checkEqual("and in Drive", files.size, inDrive);
    checkEqual("and shows no sign", await a.sign(), null);
    await connectWithMouse(a);
    await a.sync();
    checkEqual("reconnecting makes no duplicates", (await a.notes()).length, count);
    await a.press("Escape");

    await b.openSyncSettings();
    await b.click("Delete synced notes from Google Drive…");
    await b.screenshot("delete-synced");
    await b.click("Delete from Drive");
    await b.until(`!!${b.button("Connect Google Drive")}`);
    await a.sync();
    await a.untilSign(true);
    checkEqual("sign: closed on another machine", await a.sign(), "Sync was turned off");
    await checkSame("the notes stay on both", a, b, (notes) => notes.length === count);
    await a.click("Sync was turned off");
    await sleep(300);
    await a.screenshot("closed");
    await a.click("Keep sync off");
    await a.untilSign(false);
    await a.close();
    a = await chromeA.open();
    await sleep(300);
    checkEqual("the sign doesn't come back", await a.sign(), null);
  },

  /** The highlighter is changed in quill-modules.ts so that it never takes focus. */
  highlighting: async ({ a, b }) => {
    for (const [app, leaves] of [
      [a, false],
      [b, true],
    ]) {
      const when = leaves ? "after leaving the note" : "while writing";
      await app.typeText("");
      await app.press("Enter");
      await app.click("Code block");
      await app.run(`
        const language = document.querySelector(".ql-editor select");
        language.value = "javascript";
        language.dispatchEvent(new Event("change"))`);
      await sleep(100);
      await app.insert("const answer = 42;");
      if (leaves) await app.focusOn("Settings");
      await sleep(1400);
      check(`code is highlighted ${when}`, await app.run(`return !!document.querySelector(".ql-editor .ql-token")`));
      if (leaves) {
        checkEqual(`focus stays ${when}`, await app.focused(), "Settings");
      } else {
        await app.insert("//end");
        const code = await app.run(`return document.querySelector(".ql-code-block").textContent`);
        checkEqual(`the cursor stays ${when}`, code, "const answer = 42;//end");
      }
    }
  },
};

const runGroup = async (group, dir) => {
  const drive = await createFakeDrive();
  const chromes = [];
  try {
    const started = await Promise.allSettled(["A", "B"].map((who) => launch(build, who, drive.address, dir)));
    started.forEach(({ value }) => value && chromes.push(value));
    const problem = started.find(({ reason }) => reason);
    if (problem) throw problem.reason;
    const [a, b] = await Promise.all(chromes.map((chrome) => chrome.open()));
    await Promise.all([a.newNote("Alpha", "from A"), b.newNote("Beta", "from B")]);
    await GROUPS[group]({ drive, chromeA: chromes[0], a, b });
  } catch (e) {
    failures++;
    console.log(`FAIL ${e.message}`);
  } finally {
    await Promise.all(chromes.map((chrome) => chrome.stop()));
    drive.stop();
  }
  // Exits even if a Chrome that failed to load the extension is still attached.
  process.exit(failures ? 1 : 0);
};

/** The groups share nothing, so they run at the same time, each in its own process. */
const runAll = async () => {
  const manifest = path.join(build, "manifest.json");
  // build/ may also hold the website, which has no sync.
  if (!fs.existsSync(manifest) || !JSON.parse(fs.readFileSync(manifest, "utf8")).oauth2) {
    console.error(`Run npm run ${release ? "build:extension" : "build:extension:dev"} first.`);
    process.exit(1);
  }
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "sennotes-sync-"));
  const results = await Promise.all(
    Object.keys(GROUPS).map(async (group) => {
      const dir = path.join(out, group);
      fs.mkdirSync(dir);
      const args = [__filename, group, dir, ...(release ? ["--release"] : [])];
      const child = spawn(process.execPath, args, { timeout: 120000 });
      let output = "";
      child.stdout.on("data", (data) => (output += data));
      child.stderr.on("data", (data) => (output += data));
      const code = await new Promise((resolve) => child.once("close", resolve));
      console.log(`\n${group}\n${output.trimEnd()}`);
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith(".png")) fs.rmSync(path.join(dir, name), { recursive: true, force: true, maxRetries: 5 });
      }
      return code === 0;
    }),
  );
  const passed = results.every(Boolean);
  console.log(`\n${passed ? "All passed" : "FAILED"}. Screenshots in both themes: ${out}`);
  process.exit(passed ? 0 : 1);
};

const [group, dir] = process.argv.slice(2).filter((arg) => arg !== "--release");
if (group) runGroup(group, dir);
else runAll();
