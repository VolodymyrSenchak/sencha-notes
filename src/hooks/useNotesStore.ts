import { useQuery, useQueryClient } from "@tanstack/react-query";
import { max, min } from "lodash";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { v4 } from "uuid";
import { orderPages, orderSections } from "../common/utils/notes";
import { Section, SectionColor, SectionPage } from "../models";
import { queryKeys } from "../services/queryKeys";
import { sectionsService } from "../services/sectionsService";
import { conflictCopyId } from "../sync/merge";
import { useActiveSectionData } from "./useSectionSelection";

export interface DeletedPage {
  kind: "page";
  sectionId: string;
  page: SectionPage;
  position: number;
}

export interface DeletedSection {
  kind: "section";
  section: Section;
}

export type Deleted = DeletedPage | DeletedSection;

const SECTIONS_KEY = [queryKeys.sections];

type Update = (sections: Section[]) => Section[];

const newPage = (index: number, name = ""): SectionPage => {
  const now = Date.now();
  return { id: v4(), name, content: { text: "" }, index, createdAt: now, updatedAt: now };
};

const replaceSection = (sections: Section[], next: Section) => sections.map((s) => (s.id === next.id ? next : s));

const hasPage = (section: Section, pageId: string) => section.pages.some((p) => p.id === pageId);

const renumber = (pages: SectionPage[]) => pages.map((p, i) => ({ ...p, index: i }));

/**
 * Changes fields of one note. If sync replaced the text after the editor loaded it (`remoteRev` differs), saving would
 * erase the synced version unseen, so that is kept as a separate note first.
 */
const patchPage = (section: Section, pageId: string, fields: Partial<SectionPage>): Section => {
  const pages: SectionPage[] = [];
  for (const page of section.pages) {
    if (page.id !== pageId) {
      pages.push(page);
      continue;
    }
    const { remoteRev, ...patched } = { ...page, ...fields };
    pages.push(remoteRev ? { ...patched, remoteRev } : patched);

    const unseen = fields.content && page.remoteRev && page.remoteRev !== fields.remoteRev ? page.remoteRev : null;
    if (!unseen || page.content.text === fields.content?.text) continue;
    const id = conflictCopyId(pageId, unseen);
    if (hasPage(section, id)) continue;
    const { remoteRev: _, pinned, ...copy } = page;
    pages.push({ ...copy, id, name: `${page.name.trim() || "Untitled"} (conflict copy)`, index: page.index + 0.5 });
  }
  return { ...section, pages };
};

/**
 * Every change is a function from old sections to new ones, run twice: on the query cache (instant UI), then on the
 * stored records inside a transaction. The stored ones may be newer, because another tab or popup can write too.
 * Only fields the user changed are written; existing records are never rewritten on load.
 */
export const useNotesStore = () => {
  const queryClient = useQueryClient();
  const { activeSection, setActiveSection } = useActiveSectionData();

  const sectionsQuery = useQuery({
    queryKey: SECTIONS_KEY,
    queryFn: sectionsService.getSections,
    staleTime: Infinity,
  });

  const sections = useMemo(() => orderSections(sectionsQuery.data ?? []), [sectionsQuery.data]);

  const latest = useCallback(() => queryClient.getQueryData<Section[]>(SECTIONS_KEY) ?? [], [queryClient]);

  const latestPage = useCallback(
    (pageId: string) =>
      latest()
        .flatMap((s) => s.pages)
        .find((p) => p.id === pageId),
    [latest],
  );

  const writesStarted = useRef(0);

  // Note edits not confirmed as stored, by note id. Later saves include them, so one failed write loses nothing.
  const unsaved = useRef(new Map<string, Partial<SectionPage>>());
  const failed = useRef(new Set<string>());
  const hasFailedSave = useCallback((pageId: string) => failed.current.has(pageId), []);

  // `ids` are the sections `update` may touch; null means any. Returns those sections as stored.
  const change = useCallback(
    (ids: string[] | null, update: Update): Promise<Section[]> => {
      queryClient.setQueryData<Section[]>(SECTIONS_KEY, update(latest()));
      writesStarted.current++;
      return sectionsService.changeSections(ids, update);
    },
    [latest, queryClient],
  );

  // Picks up changes made by another open copy.
  useEffect(() => {
    let running = false;
    let again = false;
    let stopped = false;

    // An edit that couldn't be saved exists only here, so reading the stored notes must not remove it.
    const withUnsaved = (section: Section): Section => ({
      ...section,
      pages: section.pages.map((p) => ({ ...p, ...unsaved.current.get(p.id) })),
    });

    const refresh = async () => {
      again = true;
      if (running) return;
      running = true;
      try {
        // Joins a first load that is still in progress, so its older result can't replace a newer one.
        await queryClient.fetchQuery({
          queryKey: SECTIONS_KEY,
          queryFn: sectionsService.getSections,
          staleTime: Infinity,
        });
        while (again && !stopped) {
          again = false;
          const writesBefore = writesStarted.current;
          const stored = await sectionsService.getSections();
          // A write that started during the read may be missing from it, so read again.
          if (writesStarted.current !== writesBefore) again = true;
          else if (!again && !stopped) queryClient.setQueryData<Section[]>(SECTIONS_KEY, stored.map(withUnsaved));
        }
      } catch (e) {
        console.error("Failed to refresh notes", e);
      } finally {
        running = false;
      }
    };

    const unsubscribe = sectionsService.onOutsideChange(refresh);
    return () => {
      stopped = true;
      unsubscribe();
    };
  }, [queryClient]);

  const select = useCallback(
    (sectionId: string, pageId: string) => setActiveSection({ sectionId, sectionPageId: pageId }),
    [setActiveSection],
  );

  // The active selection, falling back to the first note when the stored one no longer exists.
  const current = useMemo(() => {
    const pageId = activeSection?.sectionPageId;
    if (pageId) {
      // Another open copy may have moved the note, so the stored section is only the first place to look.
      const section =
        sections.find((s) => s.id === activeSection.sectionId && hasPage(s, pageId)) ??
        sections.find((s) => hasPage(s, pageId));
      const page = section?.pages.find((p) => p.id === pageId);
      if (section && page) return { section, page };
    }

    for (const s of sections) {
      const [first] = orderPages(s.pages);
      if (first) return { section: s, page: first };
    }
    return null;
  }, [sections, activeSection]);

  const createNote = useCallback(
    async (sectionId?: string, name = ""): Promise<{ sectionId: string; page: SectionPage }> => {
      const page = newPage(0, name);
      const newInbox: Section = {
        id: v4(),
        name: "Inbox",
        color: "gray",
        isInbox: true,
        pages: [],
        createdAt: new Date(),
      };

      const add: Update = (all) => {
        // An existing user section called "Inbox" becomes the inbox instead of creating a duplicate name.
        const existing = sectionId
          ? all.find((s) => s.id === sectionId)
          : (all.find((s) => s.isInbox) ?? all.find((s) => s.name.trim().toLowerCase() === "inbox"));
        if (sectionId && !existing) throw new Error("Section not found");
        const target: Section = existing ?? newInbox;
        const isInbox = target.isInbox || !sectionId;

        // New Inbox notes go on top (newest first); elsewhere they are appended, as before.
        const indexes = target.pages.map((p) => p.index);
        const index = isInbox ? (min(indexes) ?? 1) - 1 : (max(indexes) ?? -1) + 1;
        const next: Section = {
          ...target,
          ...(isInbox ? { isInbox: true } : {}),
          pages: [...target.pages, { ...page, index }],
        };
        return existing ? replaceSection(all, next) : [...all, next];
      };

      const stored = await change(sectionId ? [sectionId] : null, add);
      const section = stored.find((s) => hasPage(s, page.id))!;
      select(section.id, page.id);
      return { sectionId: section.id, page: section.pages.find((p) => p.id === page.id)! };
    },
    [change, select],
  );

  const updatePage = useCallback(
    async (sectionId: string, pageId: string, patch: Partial<SectionPage>, touch = true) => {
      const fields = { ...unsaved.current.get(pageId), ...patch, ...(touch ? { updatedAt: Date.now() } : {}) };
      unsaved.current.set(pageId, fields);
      const settle = () => {
        failed.current.delete(pageId);
        if (unsaved.current.get(pageId) === fields) unsaved.current.delete(pageId);
      };
      const update: Update = (all) => {
        const section =
          all.find((s) => s.id === sectionId && hasPage(s, pageId)) ?? all.find((s) => hasPage(s, pageId));
        if (!section) return all;
        return replaceSection(all, patchPage(section, pageId, fields));
      };

      let found: boolean;
      try {
        found = (await change([sectionId], update)).some((s) => hasPage(s, pageId));
        // Another open copy may have moved the note to a different section, so look in all of them.
        if (!found) found = (await change(null, update)).some((s) => hasPage(s, pageId));
      } catch (e) {
        failed.current.add(pageId);
        throw e;
      }
      settle();
      if (!found) throw new Error("Note not found");

      // Writing works again, so retry notes whose last save failed.
      const retry = Array.from(failed.current);
      if (!retry.length) return;
      failed.current.clear();
      await change(null, (all) =>
        all.map((s) =>
          retry
            .filter((id) => hasPage(s, id))
            .reduce((section, id) => patchPage(section, id, unsaved.current.get(id) ?? {}), s),
        ),
      ).then(
        () => retry.forEach((id) => unsaved.current.delete(id)),
        () => retry.forEach((id) => failed.current.add(id)),
      );
    },
    [change],
  );

  const togglePin = useCallback(
    (sectionId: string, page: SectionPage) => updatePage(sectionId, page.id, { pinned: !page.pinned }, false),
    [updatePage],
  );

  const deletePage = useCallback(
    async (sectionId: string, pageId: string): Promise<DeletedPage | null> => {
      const before = latest().find((s) => s.id === sectionId);
      if (!before || !hasPage(before, pageId)) return null;

      // Set by each run, so it ends up as the stored note, which is what Undo must bring back.
      let deleted: DeletedPage | null = null;
      await change([sectionId], (all) => {
        deleted = null;
        const section = all.find((s) => s.id === sectionId);
        if (!section) return all;
        const ordered = orderPages(section.pages);
        const position = ordered.findIndex((p) => p.id === pageId);
        if (position < 0) return all;
        const page = { ...ordered[position], ...unsaved.current.get(pageId) };
        deleted = { kind: "page", sectionId, page, position };
        return replaceSection(all, { ...section, pages: section.pages.filter((p) => p.id !== pageId) });
      });

      if (current?.page.id === pageId) {
        const ordered = orderPages(before.pages);
        const position = ordered.findIndex((p) => p.id === pageId);
        const next = ordered[position + 1] ?? ordered[position - 1];
        if (next) select(sectionId, next.id);
      }
      return deleted;
    },
    [change, current, latest, select],
  );

  const duplicatePage = useCallback(
    async (sectionId: string, page: SectionPage) => {
      const blank = newPage(0);
      const stored = await change([sectionId], (all) => {
        const section = all.find((s) => s.id === sectionId);
        if (!section) return all;
        const ordered = orderPages(section.pages);
        const at = ordered.findIndex((p) => p.id === page.id);
        const source = ordered[at] ?? page;
        const copy: SectionPage = {
          ...blank,
          name: source.name ? `${source.name} (copy)` : "",
          content: { ...source.content },
        };
        ordered.splice(at < 0 ? ordered.length : at + 1, 0, copy);
        return replaceSection(all, { ...section, pages: renumber(ordered) });
      });
      if (stored.some((s) => hasPage(s, blank.id))) select(sectionId, blank.id);
    },
    [change, select],
  );

  // Moves a note to another section (or position). `beforePageId` null = end of the list.
  const movePage = useCallback(
    async (pageId: string, fromSectionId: string, toSectionId: string, beforePageId: string | null = null) => {
      if (pageId === beforePageId) return;

      const written = change([fromSectionId, toSectionId], (all) => {
        const from = all.find((s) => s.id === fromSectionId);
        const to = all.find((s) => s.id === toSectionId);
        const page = from?.pages.find((p) => p.id === pageId);
        if (!from || !to || !page) return all;

        const targetPages = orderPages(to.pages).filter((p) => p.id !== pageId);
        const at = beforePageId ? targetPages.findIndex((p) => p.id === beforePageId) : -1;
        targetPages.splice(at < 0 ? targetPages.length : at, 0, page);
        const target = { ...to, pages: renumber(targetPages) };
        if (from.id === to.id) return replaceSection(all, target);

        const source = { ...from, pages: from.pages.filter((p) => p.id !== pageId) };
        return replaceSection(replaceSection(all, source), target);
      });

      const moved = latest().some((s) => s.id === toSectionId && hasPage(s, pageId));
      if (moved && current?.page.id === pageId) select(toSectionId, pageId);
      await written;
    },
    [change, current, latest, select],
  );

  const createSection = useCallback(
    async (name: string) => {
      const page = newPage(0);
      const section: Section = {
        id: v4(),
        name: name.trim(),
        pages: [page],
        createdAt: new Date(),
        displayOrder: (max(latest().map((s) => s.displayOrder ?? 0)) ?? 0) + 1,
      };
      await change([section.id], (all) => [...all, section]);
      select(section.id, page.id);
      return section;
    },
    [change, latest, select],
  );

  const patchSection = useCallback(
    async (sectionId: string, patch: Partial<Section>) => {
      await change([sectionId], (all) => all.map((s) => (s.id === sectionId ? { ...s, ...patch } : s)));
    },
    [change],
  );

  const renameSection = useCallback(
    (sectionId: string, name: string) => patchSection(sectionId, { name: name.trim() }),
    [patchSection],
  );

  const setSectionColor = useCallback(
    (sectionId: string, color: SectionColor) => patchSection(sectionId, { color }),
    [patchSection],
  );

  const reorderSections = useCallback(
    async (orderedIds: string[]) => {
      await change(orderedIds, (all) =>
        all.map((s) => {
          const at = orderedIds.indexOf(s.id);
          return at < 0 || s.displayOrder === at + 1 ? s : { ...s, displayOrder: at + 1 };
        }),
      );
    },
    [change],
  );

  const deleteSection = useCallback(
    async (sectionId: string): Promise<DeletedSection | null> => {
      const before = latest().find((s) => s.id === sectionId);
      if (!before || before.isInbox) return null;

      let deleted: DeletedSection | null = null;
      await change([sectionId], (all) => {
        const section = all.find((s) => s.id === sectionId);
        deleted = section && !section.isInbox ? { kind: "section", section } : null;
        return deleted ? all.filter((s) => s.id !== sectionId) : all;
      });

      if (current?.section.id === sectionId) {
        const next = orderSections(latest()).find((s) => s.pages.length > 0);
        const [first] = next ? orderPages(next.pages) : [];
        if (next && first) select(next.id, first.id);
      }
      return deleted;
    },
    [change, current, latest, select],
  );

  const restore = useCallback(
    async (deleted: Deleted) => {
      if (deleted.kind === "section") {
        const { section } = deleted;
        await change([section.id], (all) => (all.some((s) => s.id === section.id) ? all : [...all, section]));
        return;
      }
      const { sectionId, page, position } = deleted;
      const stored = await change([sectionId], (all) => {
        const section = all.find((s) => s.id === sectionId);
        if (!section || hasPage(section, page.id)) return all;
        const pages = orderPages(section.pages);
        pages.splice(position, 0, page);
        return replaceSection(all, { ...section, pages: renumber(pages) });
      });
      if (stored.some((s) => hasPage(s, page.id))) select(sectionId, page.id);
    },
    [change, select],
  );

  const reload = useCallback(() => queryClient.resetQueries({ queryKey: SECTIONS_KEY, exact: true }), [queryClient]);

  return {
    sections,
    isLoading: sectionsQuery.isLoading,
    isError: sectionsQuery.isError,
    current,
    latestPage,
    hasFailedSave,
    select,
    createNote,
    updatePage,
    togglePin,
    deletePage,
    duplicatePage,
    movePage,
    createSection,
    renameSection,
    setSectionColor,
    reorderSections,
    deleteSection,
    restore,
    reload,
  };
};

export type NotesStore = ReturnType<typeof useNotesStore>;
