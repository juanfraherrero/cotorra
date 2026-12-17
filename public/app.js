import { decide, isEcho } from "./commands.js";
import { actionUrl } from "./links.js";
import { Memory } from "./memory.js";
import { Player } from "./player.js";
import { ago, credit } from "./script.js";
import { BrowserEar, BrowserSpeech } from "./voice.js";

const $ = (id) => document.getElementById(id);
const REFRESH_MS = 5 * 60_000;
const ICONS = { play: "M7 4v16l13-8z", pause: "M6 4h4.5v16H6zM13.5 4H18v16h-4.5z" };
const HELP =
  "You can say: next, back, stop, continue, repeat, who wrote this, open it, like it, " +
  "reply saying something, save it, faster, slower, or the name of a group.";

const speech = new BrowserSpeech({ onVoices: checkVoices });
const ear = new BrowserEar();
const player = new Player(speech, {
  onChange: render,
  onHeard: (item) => memory?.add(item),
  onError: (error) => notice(error.message),
});

let groups = [];
let group = null;
let memory = null;
let all = []; // Everything recent in the group, heard or not.
let loading = false;
let listening = false;

// Reading `localStorage` itself can fail when the browser blocks it. Doing it
// inside these calls lets us fall back to remembering this visit only.
const visit = new Map();
const storage = {
  getItem(key) {
    try {
      return localStorage.getItem(key) ?? visit.get(key) ?? null;
    } catch {
      return visit.get(key) ?? null;
    }
  },
  setItem(key, value) {
    visit.set(key, value);
    localStorage.setItem(key, value);
  },
};

// ---- Groups and items

async function getJson(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function openGroup(id, { autoplay }) {
  group = groups.find((g) => g.id === id);
  memory = new Memory(storage, id);
  all = [];
  loading = true;
  player.load([]);
  notice("");
  $("accounts-list").textContent = "";
  $("request-result").textContent = "";
  const opened = group;
  try {
    const { items, failed } = await getJson(`/api/groups/${id}/items`);
    if (opened !== group) return; // The user moved on to another group.
    all = items;
    if (failed.length) notice(`Couldn't read ${failed.join(" and ")} right now.`);
  } catch {
    if (opened !== group) return;
    loading = false;
    render();
    return notice("Couldn't load the news. Check that Cotorra is running.");
  }
  loading = false;
  player.load(memory.pending(all));
  checkVoices();
  showAccounts();
  if (!autoplay) return;
  if (player.items.length) return player.play();
  player.say(`You're up to date with ${group.name}.`);
}

/** Adds what was published since the group was opened. */
async function refresh() {
  if (!group || loading) return;
  const opened = group;
  try {
    const { items } = await getJson(`/api/groups/${group.id}/items`);
    if (opened !== group) return;
    const known = new Set([...all, ...player.items].map((i) => i.id));
    const fresh = memory.pending(items).filter((i) => !known.has(i.id));
    all = items;
    player.append(fresh);
  } catch {
    // Keep what we have and try again on the next round.
  }
}

// ---- X accounts

async function showAccounts() {
  const opened = group;
  try {
    const { accounts, playing } = await getJson(`/api/groups/${opened.id}/accounts`);
    if (opened !== group) return;
    $("not-playing").hidden = playing;
    const links = accounts.map((handle) => {
      const link = document.createElement("a");
      link.href = `https://x.com/${handle}`;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = `@${handle}`;
      return link;
    });
    $("accounts-list").replaceChildren(...(links.length ? links.flatMap((link, i) => (i ? [", ", link] : [link])) : ["None yet. Request the first one."]));
  } catch {
    if (opened === group) $("accounts-list").textContent = "Couldn't load the accounts right now.";
  }
}

async function requestAccount() {
  const opened = group;
  const button = $("request").querySelector("button");
  button.disabled = true;
  let result;
  try {
    const res = await fetch(`/api/groups/${opened.id}/accounts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ handle: $("handle").value }),
    });
    const data = await res.json();
    if (!res.ok) result = data.error;
    else {
      result = data.approved ? `@${data.handle} is already in ${opened.name}.` : `Thanks. @${data.handle} is waiting for review.`;
      $("handle").value = "";
    }
  } catch {
    result = "Couldn't send the request. Check that Cotorra is running.";
  }
  button.disabled = false;
  if (opened === group) $("request-result").textContent = result;
}

/** Fills in the form. The user checks the name and sends it: voice mishears names. */
async function suggest({ text, group: id }) {
  player.pause();
  if (id && id !== group.id) await openGroup(id, { autoplay: false });
  $("handle").value = text && `@${text}`;
  $("request").scrollIntoView({ block: "center" });
  $("handle").focus({ preventScroll: true });
}

// ---- Commands

/** The item a command refers to: the current one, or the last one read. */
const subject = () => player.current ?? player.items.at(-1) ?? null;

function run(command, { resume = player.state === "playing" } = {}) {
  hideBlocked();
  const item = subject();
  const reply = (text) => player.say(text, { resume });

  switch (command.action) {
    case "next":
      return player.next();
    case "previous":
      return player.previous();
    case "stop":
      return player.pause();
    case "continue":
      return player.play();
    case "repeat":
      return player.repeat();
    case "restart":
      player.load(all);
      return player.play();
    case "group":
      return openGroup(command.group, { autoplay: true });
    case "suggest":
      return suggest(command);
    case "faster":
    case "slower":
      speech.rate = Math.min(2, Math.max(0.6, speech.rate + (command.action === "faster" ? 0.2 : -0.2)));
      return reply(command.action === "faster" ? "Faster." : "Slower.");
    case "help":
      return reply(HELP);
    case "who":
    case "source":
      return reply(item ? describe(item) : "Nothing has been read yet.");
    case "open":
    case "like":
    case "repost":
    case "reply":
    case "quote":
    case "save":
      return item ? act(command, item, reply) : reply("Nothing has been read yet.");
    default:
      return reply("I didn't get that. Say help to hear what I can do.");
  }
}

function describe(item) {
  const by = item.source.kind === "news" && item.author ? `Written by ${item.author.name}. ` : "";
  const sample = item.sample ? " This is a sample post." : "";
  return `${by}From ${credit(item)}, ${ago(item.publishedAt)}.${sample}`;
}

function act(command, item, reply) {
  if (item.sample) return reply("This is a sample post, so there's nothing to open on X.");
  const url = actionUrl(command.action, item, command.text);
  if (!url) return reply(`This is from ${item.source.name}, so you can open it, but you can't ${command.action} it.`);
  player.pause();
  // Browsers may block tabs opened by voice, since nobody clicked. Then we offer a link.
  const tab = window.open(url, "_blank");
  if (tab) {
    tab.opener = null;
    return;
  }
  const label = command.action === "open" || command.action === "save" ? "Open the post" : `${command.action[0].toUpperCase()}${command.action.slice(1)} on X`;
  $("blocked").href = url;
  $("blocked").textContent = `${label} ↗`;
  $("blocked").hidden = false;
  player.say("Your browser blocked the new tab. Tap the link to open it.");
}

// ---- Microphone

function talk() {
  const resume = player.state === "playing";
  if (listening) return stopTalking(false);
  player.pause(); // So it doesn't hear itself.
  listening = true;
  let answered = false;
  ear.start({
    once: true,
    onPhrase(said) {
      if (answered) return;
      answered = true;
      heard(said);
      stopTalking(false);
      run(decide(said, groups), { resume });
    },
    onEnd: () => stopTalking(resume),
    onError(message) {
      stopTalking(resume);
      notice(message);
    },
  });
  render();
}

function stopTalking(resume) {
  listening = false;
  ear.stop();
  render();
  if (resume) player.play();
}

function setHandsFree(on) {
  notice("");
  listening = false;
  if (!on) {
    ear.stop();
    return render();
  }
  ear.start({
    once: false,
    onPhrase(said) {
      if (isEcho(said, player.saying)) return;
      const command = decide(said, groups);
      // With the microphone always open, other talk is expected: ignore it.
      if (command.action === "unknown" && !command.addressed) return;
      heard(said);
      run(command);
    },
    onEnd() {},
    onError(message) {
      $("handsfree").checked = false;
      render();
      notice(message);
    },
  });
  render();
}

// ---- Screen

function notice(message) {
  $("notice").textContent = message;
  $("notice").hidden = !message;
}

function checkVoices() {
  const langs = [...new Set(["en", ...player.items.map((item) => item.lang)])];
  const names = speech.missing(langs).map((lang) => new Intl.DisplayNames("en", { type: "language" }).of(lang));
  $("voices").hidden = !names.length;
  $("voices").textContent = `No ${names.join(" or ")} voice found, so the accent will be wrong. Add one in your system's speech settings.`;
}

function hideBlocked() {
  $("blocked").hidden = true;
  $("blocked").removeAttribute("href");
}

const heard = (said) => ($("heard").textContent = `You said: “${said}”`);

function status() {
  if (loading) return "Loading…";
  if (listening) return "Listening…";
  if (player.state === "done") return "You're up to date";
  const place = `${player.index + 1} of ${player.items.length}`;
  return { playing: `Reading ${place}`, paused: `Paused at ${place}`, idle: `${player.items.length - player.index} to hear` }[player.state];
}

function render() {
  for (const button of $("groups").children) button.setAttribute("aria-pressed", String(button.dataset.group === group?.id));

  const item = loading ? null : subject();
  const done = player.state === "done";
  $("status").textContent = status();
  $("credit").textContent = item ? `${item.source.kind === "x" ? `${item.author.name} @${item.author.handle} on X` : item.source.name} · ${ago(item.publishedAt)}${item.sample ? " · sample post" : ""}` : "";
  $("title").textContent = item?.title ?? "";
  $("text").textContent = item?.text ?? (done && !loading ? "Nothing new since your last visit. Press “Start over” to hear recent news again." : "");
  $("title").lang = $("text").lang = item?.lang ?? "en";
  $("actions").hidden = !item;
  for (const button of $("actions").querySelectorAll("[data-x]")) button.hidden = item?.source.kind !== "x";

  const playing = player.state === "playing";
  $("toggle").setAttribute("aria-label", playing ? "Stop" : "Play");
  $("toggle-icon").setAttribute("d", playing ? ICONS.pause : ICONS.play);
  $("talk").hidden = !BrowserEar.supported || $("handsfree").checked;
  $("talk").textContent = listening ? "Listening…" : "Talk";
  $("talk").classList.toggle("listening", listening);

  $("list").replaceChildren(...player.items.map(row));
}

function row(item, index) {
  const li = document.createElement("li");
  li.classList.toggle("heard", index < player.index);
  if (index === player.index) li.setAttribute("aria-current", "true");
  const play = document.createElement("button");
  play.dataset.index = index;
  const meta = document.createElement("span");
  meta.textContent = `${item.source.kind === "x" ? `@${item.author.handle} on X` : item.source.name} · ${ago(item.publishedAt)}`;
  const title = document.createElement("b");
  title.textContent = item.title ?? item.text;
  title.lang = item.lang;
  play.append(title, meta);
  li.append(play);
  if (item.url) {
    const link = document.createElement("a");
    link.href = item.url;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "Open";
    link.setAttribute("aria-label", `Open: ${item.title ?? item.text}`);
    li.append(link);
  }
  return li;
}

// ---- Start

document.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.do) run({ action: button.dataset.do });
  else if (button.dataset.index) player.goTo(Number(button.dataset.index));
  else if (button.dataset.group) openGroup(button.dataset.group, { autoplay: true });
});
$("toggle").addEventListener("click", () => run({ action: player.state === "playing" ? "stop" : "continue" }));
$("talk").addEventListener("click", talk);
$("handsfree").addEventListener("change", (event) => setHandsFree(event.target.checked));
$("command").addEventListener("submit", (event) => {
  event.preventDefault();
  const said = $("typed").value.trim();
  if (!said) return;
  $("typed").value = "";
  heard(said);
  run(decide(said, groups));
});

$("request").addEventListener("submit", (event) => {
  event.preventDefault();
  requestAccount();
});

if (!BrowserEar.supported) {
  $("handsfree").closest("label").hidden = true;
  notice("This browser can't listen to voice commands. Use the buttons or type, or try Edge, Chrome or Safari.");
}

try {
  groups = await getJson("/api/groups");
  $("groups").replaceChildren(
    ...groups.map((g) => {
      const button = document.createElement("button");
      button.dataset.group = g.id;
      button.textContent = g.name;
      return button;
    }),
  );
  await openGroup(groups[0].id, { autoplay: false });
  setInterval(refresh, REFRESH_MS);
} catch {
  notice("Couldn't load the groups. Check that Cotorra is running.");
}
