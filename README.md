# Cotorra 🦜

**Your news, out loud. And you can talk to it.**

Cotorra reads the latest from the groups you care about, so you can listen instead of scrolling. Tell it "next", "stop" or "who wrote this?", and open the original whenever you want to act on it.

Named after the *cotorra argentina*, a parrot that never shuts up.

> **Status:** early version. The AI and Crypto groups read real news. Ship BA uses **invented sample posts** until X is connected.

## Run it

You need [Node.js](https://nodejs.org) 24 or newer. No API keys.

```sh
npm install
npm start
```

Open http://localhost:4321 in Edge, Chrome or Safari, and press play.

## What you can say

Press **Talk**, turn on **Hands-free**, or type it.

| | |
|---|---|
| **Listen** | next, back, stop, continue, repeat, start over, faster, slower |
| **Ask** | who wrote this?, what's the source?, help |
| **Act** | open it, like it, repost it, save it, reply saying…, quote saying… |
| **Switch** | the name of a group, such as "Crypto" |

Cotorra never likes or posts by itself. It opens the original in a new tab and you confirm there. Liking, replying and quoting only work on posts from X.

In hands-free mode, use headphones. Without them it can hear itself; saying its name first helps: "Cotorra, next".

## Groups

Edit [`groups.json`](groups.json) to add groups and RSS or Atom news feeds, then restart.

## How it works

```
sources  →  time order  →  player  ←  decide()  ←  your voice
(server)     (server)     (browser)   (browser)
```

| File | What it does |
|---|---|
| `server/sources/` | Reads each source into the same format |
| `server/feed.ts` | Merges a group's sources and puts them in order |
| `public/player.js` | Plays, stops, repeats |
| `public/commands.js` | Turns what you say into one action |
| `public/voice.js` | The browser's voice and microphone |
| `public/links.js` | Links that open actions on X |

Run the tests with `npm test`, and check types with `npm run check`.

## Privacy

What you've heard is remembered only in your browser. Voice commands use the browser's own speech service, which may send audio to its maker.

## Working on this repo

Private files are encrypted with [kis](https://github.com/juanfraherrero/keep-in-secret). Run `kis unlock` after cloning and before committing, even without a key.

---

Cotorra is an independent project, not affiliated with X Corp.
