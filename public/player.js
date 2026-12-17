import { script } from "./script.js";

/** Plays items one after another. `speech` only needs speak() and cancel(). */
export class Player {
  items = [];
  index = 0;
  line = 0;
  /** @type {"idle" | "playing" | "paused" | "done"} */
  state = "idle";
  /** What is being said right now, used to ignore our own echo. */
  saying = "";
  #turn = 0;

  constructor(speech, { onChange = () => {}, onHeard = () => {}, onError = () => {} } = {}) {
    this.speech = speech;
    this.events = { onChange, onHeard, onError };
  }

  get current() {
    return this.items[this.index] ?? null;
  }

  load(items) {
    this.#interrupt();
    this.items = items;
    this.index = 0;
    this.line = 0;
    this.#set(items.length ? "idle" : "done");
  }

  /** Adds newer items without disturbing what's playing. */
  append(items) {
    if (!items.length) return;
    this.items = [...this.items, ...items];
    if (this.state === "done") this.state = "idle";
    this.events.onChange();
  }

  async play() {
    const turn = this.#interrupt();
    if (!this.current) return this.#set("done");
    this.#set("playing");
    while (this.current) {
      const lines = script(this.current);
      while (this.line < lines.length) {
        if (!(await this.#speak(lines[this.line], turn))) return;
        this.line++;
      }
      this.events.onHeard(this.current);
      this.index++;
      this.line = 0;
      this.events.onChange();
    }
    this.#set("done");
  }

  pause() {
    this.#interrupt();
    if (this.state === "playing") this.#set("paused");
  }

  next() {
    if (this.current) this.events.onHeard(this.current);
    return this.goTo(this.index + 1);
  }

  previous() {
    return this.goTo(this.index - 1);
  }

  repeat() {
    // Once everything was read, "repeat" means the last item.
    return this.goTo(this.current ? this.index : this.items.length - 1);
  }

  goTo(index) {
    this.index = Math.min(Math.max(index, 0), this.items.length);
    this.line = 0;
    return this.play();
  }

  /** Says something that isn't an item, then goes back to reading if asked. */
  async say(text, { resume = false } = {}) {
    const turn = this.#interrupt();
    if (this.state === "playing") this.#set("paused");
    const finished = await this.#speak({ text, lang: "en" }, turn);
    if (finished && resume) return this.play();
  }

  /** @returns {Promise<boolean>} false when something else took over. */
  async #speak(line, turn) {
    this.saying = line.text;
    try {
      await this.speech.speak(line.text, line.lang);
    } catch (error) {
      if (turn !== this.#turn) return false;
      this.saying = "";
      this.#set("paused");
      this.events.onError(error);
      return false;
    }
    if (turn !== this.#turn) return false;
    this.saying = "";
    return true;
  }

  #interrupt() {
    this.saying = "";
    this.speech.cancel();
    return ++this.#turn;
  }

  #set(state) {
    this.state = state;
    this.events.onChange();
  }
}
