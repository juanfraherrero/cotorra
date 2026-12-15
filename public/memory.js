// Remembers, in this browser only, what was already heard in each group.

const DAY = 24 * 60 * 60_000;
const KEEP = 500;

export class Memory {
  constructor(storage, group, now = Date.now()) {
    this.storage = storage;
    this.key = `cotorra:${group}`;
    let saved = null;
    try {
      saved = JSON.parse(storage.getItem(this.key));
    } catch {
      // Unreadable or blocked storage: start fresh.
    }
    /** The first visit starts with the last 24 hours. */
    this.since = saved?.since ?? now - DAY;
    this.heard = new Set(saved?.heard ?? []);
    this.#save();
  }

  add(item) {
    this.heard.add(item.id);
    this.#save();
  }

  /** In order, from the oldest one not heard yet up to the latest. */
  pending(items) {
    return items.filter((item) => !this.heard.has(item.id) && Date.parse(item.publishedAt) >= this.since);
  }

  #save() {
    try {
      this.storage.setItem(this.key, JSON.stringify({ since: this.since, heard: [...this.heard].slice(-KEEP) }));
    } catch {
      // Private mode or full storage: it still works for this visit.
    }
  }
}
