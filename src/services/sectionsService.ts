import { Section } from "../models";
import { sectionsStorage } from "../storage/sectionsStorage";

// Tells other open copies of the app (tabs, popups) that stored notes changed.
// A channel never receives its own messages.
const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("sennotes-sections");

export const sectionsService = {
  getSections: (): Promise<Section[]> => sectionsStorage.getAll(),

  /** The only way to write notes. See `DbStoreTable.change` for what `update` must do. */
  changeSections: async (ids: string[] | null, update: (sections: Section[]) => Section[]): Promise<Section[]> => {
    const sections = await sectionsStorage.change(ids, update);
    channel?.postMessage("changed");
    return sections;
  },

  /** Calls `listener` when another open copy has changed notes. Returns a function that stops listening. */
  onOutsideChange: (listener: () => void): (() => void) => {
    channel?.addEventListener("message", listener);
    return () => channel?.removeEventListener("message", listener);
  },
};
