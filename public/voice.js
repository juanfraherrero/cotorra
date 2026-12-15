// Browser voice and microphone. Both are free and need no keys. A local model
// or a paid voice can replace either class by keeping the same methods.

export class BrowserSpeech {
  rate = 1;
  #utterance = null; // Kept here because Chrome drops events of collected utterances.
  #finish = null;

  constructor({ onVoices = () => {} } = {}) {
    // Browsers load the voice list on the first request; ask early so it's ready.
    globalThis.speechSynthesis?.getVoices();
    globalThis.speechSynthesis?.addEventListener?.("voiceschanged", onVoices);
  }

  /** Languages that would be read with another language's accent. */
  missing(langs) {
    const voices = globalThis.speechSynthesis?.getVoices() ?? [];
    return voices.length ? langs.filter((lang) => !voices.some((v) => speaks(v, lang))) : [];
  }

  speak(text, lang) {
    return new Promise((resolve, reject) => {
      if (!("speechSynthesis" in window)) return reject(new Error("This browser can't speak. Try Edge, Chrome or Safari."));
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = lang === "en" ? "en-US" : lang;
      utterance.voice = pickVoice(lang);
      utterance.rate = this.rate;

      let timer;
      const done = (error) => {
        clearTimeout(timer);
        if (this.#utterance === utterance) this.#utterance = this.#finish = null;
        error ? reject(error) : resolve();
      };
      timer = setTimeout(() => {
        speechSynthesis.cancel();
        done(new Error("No voice answered. Check that your system has a text-to-speech voice installed."));
      }, 6000);
      utterance.onstart = () => clearTimeout(timer);
      utterance.onend = () => done();
      utterance.onerror = ({ error }) => {
        if (error === "interrupted" || error === "canceled") return done();
        done(new Error(error === "not-allowed" ? "The browser blocked the sound. Press play." : `The voice failed (${error}).`));
      };
      this.#utterance = utterance;
      this.#finish = done;
      speechSynthesis.speak(utterance);
    });
  }

  cancel() {
    if (!this.#utterance) return;
    const finish = this.#finish;
    speechSynthesis.cancel();
    finish?.();
  }
}

const speaks = (voice, lang) => voice.lang.toLowerCase().startsWith(lang);

function pickVoice(lang) {
  const voices = speechSynthesis.getVoices().filter((v) => speaks(v, lang));
  return voices.find((v) => /natural|online|premium|enhanced|google/i.test(v.name)) ?? voices.find((v) => v.default) ?? voices[0] ?? null;
}

const Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;

const MIC_ERRORS = {
  "not-allowed": "The microphone is blocked. Allow it in the browser's address bar.",
  "service-not-allowed": "This browser doesn't allow voice commands here.",
  "audio-capture": "No microphone was found.",
  network: "Voice commands need an internet connection in this browser.",
};

export class BrowserEar {
  static supported = Boolean(Recognition);
  #recognition = null;

  /** Listens until stop(), or for a single phrase when `once` is true. */
  start({ once, onPhrase, onEnd, onError }) {
    this.stop();
    const recognition = new Recognition();
    this.#recognition = recognition;
    recognition.lang = "en-US";
    recognition.continuous = !once;
    recognition.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const said = event.results[i].isFinal && event.results[i][0].transcript.trim();
        if (said && this.#recognition === recognition) onPhrase(said);
      }
    };
    recognition.onerror = ({ error }) => {
      if (this.#recognition !== recognition || !MIC_ERRORS[error]) return; // Silence isn't an error.
      this.#recognition = null;
      onError(MIC_ERRORS[error]);
    };
    recognition.onend = () => {
      if (this.#recognition !== recognition) return;
      if (once) {
        this.#recognition = null;
        return onEnd();
      }
      // Browsers close a long session on their own; hands-free opens it again.
      setTimeout(() => this.#recognition === recognition && recognition.start(), 300);
    };
    recognition.start();
  }

  stop() {
    const recognition = this.#recognition;
    this.#recognition = null;
    recognition?.abort();
  }
}
