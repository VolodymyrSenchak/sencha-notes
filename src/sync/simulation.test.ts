import { FakeDrive, Machine } from "./testMachines";

/**
 * Several machines edit, move and delete at random while their syncs overlap and get cut off at random points.
 * Afterwards all of them must show the same notes, and no text may be gone unless someone who saw it changed or
 * deleted it.
 */

// For a longer run set SYNC_SEEDS, for example to 2000. SYNC_FIRST_SEED lets several runs share the work.
const SEEDS = Number(process.env.SYNC_SEEDS ?? 150);
const FIRST_SEED = Number(process.env.SYNC_FIRST_SEED ?? 1);
const STEPS = 60;

const randomFrom = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const STOPPED = "stopped";

const simulate = async (seed: number) => {
  const random = randomFrom(seed);
  const pick = <T,>(list: T[]): T => list[Math.floor(random() * list.length)];
  const drive = new FakeDrive();
  const machines = ["a", "b", "c"].map((name) => new Machine(name, drive));
  const written = new Set<string>();
  const replaced = new Set<string>();
  let lastId = 0;
  const newId = () => `id${++lastId}`;

  const newText = () => {
    const text = `<p>text ${++lastId}</p>`;
    written.add(text);
    return text;
  };
  const undo = new Map<Machine, () => void>();

  const act = (m: Machine) => {
    const notes = m.notes();
    const note = notes.length ? pick(notes) : null;
    const section = m.sections.length ? pick(m.sections) : null;
    const roll = random();

    if (!section || roll < 0.06) {
      const isInbox = random() < 0.4 && !m.sections.some((s) => s.isInbox);
      m.addSection(newId(), [], { isInbox: isInbox || undefined, createdAt: new Date(2026, 0, 1 + (lastId % 300)) });
    } else if (!note || roll < 0.25) {
      const index = random() < 0.5 ? -section.pages.length - 1 : section.pages.length;
      section.pages.push({ id: newId(), name: "note", content: { text: newText() }, index });
    } else if (roll < 0.6) {
      replaced.add(note.page.content.text);
      note.page.content = { text: newText() };
    } else if (roll < 0.72) {
      m.moveNote(note.page.id, section.id);
    } else if (roll < 0.8) {
      const { page } = note;
      replaced.add(page.content.text);
      m.deleteNote(page.id);
      undo.set(m, () => m.section(section.id) && !m.note(page.id) && m.section(section.id)!.pages.push(page));
    } else if (roll < 0.84 && !section.isInbox) {
      section.pages.forEach((p) => replaced.add(p.content.text));
      m.deleteSection(section.id);
      undo.set(m, () => m.section(section.id) || m.sections.push(section));
    } else if (roll < 0.88) {
      undo.get(m)?.();
      undo.delete(m);
    } else if (roll < 0.92) {
      note.page.pinned = !note.page.pinned;
    } else if (roll < 0.95) {
      section.name = newId();
    } else if (roll < 0.98) {
      section.pages.forEach((p, i) => (p.index = section.pages.length - i));
    } else {
      m.state = null;
      m.records.clear();
    }
  };

  let faults = true;
  const running = new Map<Machine, Promise<void>>();
  machines.forEach((m) => {
    m.hook = async () => {
      // Lets other machines run in between.
      for (let i = Math.floor(random() * 4); i > 0; i--) await Promise.resolve();
      if (!faults) return;
      if (random() < 0.02) act(m);
      if (random() < 0.015) throw new Error(STOPPED);
    };
  });
  const sync = (m: Machine) =>
    m.sync({ deletions: "allow" }).then(
      () => undefined,
      (e: Error) => {
        // A create that arrived although its machine was stopped is found on the next pass.
        if (e.message !== STOPPED) throw e;
      },
    );

  for (let step = 0; step < STEPS; step++) {
    const m = pick(machines);
    if (random() < 0.65) act(m);
    // As in the app, one pass at a time per machine, but machines overlap.
    else if (!running.has(m)) running.set(m, sync(m).finally(() => running.delete(m)));
    if (random() < 0.4) await Promise.all(Array.from(running.values()).slice(0, 1));
  }
  await Promise.all(Array.from(running.values()));

  faults = false;
  let quiet = 0;
  for (let round = 0; quiet < machines.length; round++) {
    if (round > 60) throw new Error("never settles");
    const m = machines[round % machines.length];
    const before = drive.writes + m.localWrites;
    await sync(m);
    quiet = drive.writes + m.localWrites === before ? quiet + 1 : 0;
  }

  const [first, ...others] = machines;
  others.forEach((m) => expect(m.view()).toEqual(first.view()));
  const visible = new Set(first.notes().map((n) => n.page.content.text));
  const lost = Array.from(written).filter((text) => !visible.has(text) && !replaced.has(text));
  expect(lost).toEqual([]);
  expect(first.sections.filter((s) => s.isInbox).length).toBeLessThanOrEqual(1);
};

it(`loses nothing and ends up the same everywhere (${SEEDS} random runs)`, async () => {
  for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed++) {
    try {
      await simulate(seed);
    } catch (e) {
      (e as Error).message = `Seed ${seed}: ${(e as Error).message}`;
      throw e;
    }
  }
}, 600000);
