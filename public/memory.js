// Remembers, in this browser only, what was already heard in each group.

const DAY = 24 * 60 * 60_000;
const KEEP = 500;

export class Memory {
  constructor(storage, group, now = Date.now()) {
    this.storage = storage;
    this.key = `cotorra:${group}`;
    const saved = this.#read();
    /** The first visit starts with the last 24 hours. */
    this.since = saved?.since ?? now - DAY;
    this.heard = new Set(saved?.heard ?? []);
    this.#save();
  }

  add(item) {
    // Another tab may have saved since we last looked, so add to what's there.
    this.heard = new Set([...this.heard, ...(this.#read()?.heard ?? [])]);
    this.heard.delete(item.id); // Goes last: the oldest ones are forgotten first.
    this.heard.add(item.id);
    this.#save();
  }

  /** In order, from the oldest one not heard yet up to the latest. */
  pending(items) {
    return items.filter((item) => !this.heard.has(item.id) && Date.parse(item.publishedAt) >= this.since);
  }

  #read() {
    try {
      return JSON.parse(this.storage.getItem(this.key));
    } catch {
      return null; // Unreadable or blocked storage: start fresh.
    }
  }

  #save() {
    try {
      this.storage.setItem(this.key, JSON.stringify({ since: this.since, heard: [...this.heard].slice(-KEEP) }));
    } catch {
      // Private mode or full storage: it still works for this visit.
    }
  }
}
