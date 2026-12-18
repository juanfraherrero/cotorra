# Cotorra 🦜

**Your news, out loud. And you can talk to it.**

Cotorra reads the latest from the groups you care about, so you can listen instead of scrolling. Tell it "next", "stop" or "who wrote this?", and open the original whenever you want to act on it.

Named after the *cotorra argentina*, a parrot that never shuts up.

> **Status:** early version. The AI and Crypto groups read real news. Ship BA reads real posts if you [connect X](#connect-x), and **invented sample posts** if you don't.

## Run it

You need [Node.js](https://nodejs.org) 24 or newer. No API keys needed.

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
| **Suggest** | add @name to Ship BA |

Cotorra never likes or posts by itself. It opens the original in a new tab and you confirm there. Liking, replying and quoting only work on posts from X.

In hands-free mode, use headphones. Without them it can hear itself; saying its name first helps: "Cotorra, next".

## Groups

Edit [`groups.json`](groups.json) to add groups and RSS or Atom news feeds, then restart.

Anyone can request an X account for a group, at the bottom of the page. Nothing is added until the owner approves it.

To review requests, set `OWNER_KEY` in a file named `.env.local` to a long random text (at least 20 characters), restart, and open http://localhost:4321/review.html. Requests are saved in the database, which isn't part of the repo.

## Connect X

Get a Bearer Token from the [X developer console](https://console.x.com), add it to `.env` as `X_BEARER_TOKEN=...`, and restart. Posts from each group's approved accounts then play with the news, without reposts and replies.

X charges for each post read. Cotorra stops at $10 a month; change it with `X_MONTHLY_BUDGET_USD`. Set a limit in X's console too, since that's the one that decides what you pay. Posts are read only when somebody opens a group, and shared by all listeners.

Posts are kept for up to 3 days, and read again every day so the ones deleted on X disappear here too.

## How it works

The details are in [docs/architecture.md](docs/architecture.md), split into the [producer](docs/producer.md), which gets and saves posts, and the [consumer](docs/consumer.md), which plays them.

```
sources  →  database  →  time order  →  player  ←  decide()  ←  your voice
(server)     (server)     (server)      (browser)   (browser)
```

| File | What it does |
|---|---|
| `server/sources/` | Reads each source into the same format |
| `server/feed.ts` | Saves what's new, then puts a group's posts in order |
| `server/db.ts` | The database tables |
| `server/store.ts` | Saves, finds and deletes posts |
| `server/accounts.ts` | Keeps the requested and approved X accounts |
| `server/app.ts` | The web server and its API |
| `public/review.js` | The owner's review page |
| `public/player.js` | Plays, stops, repeats |
| `public/commands.js` | Turns what you say into one action |
| `public/voice.js` | The browser's voice and microphone |
| `public/links.js` | Links that open actions on X |

Opening a group reads what's new from its sources, at most every 5 minutes, and saves it in one SQLite file, `data/cotorra.db`. Everyone is served from there. Each post keeps the date it was published, first read and last checked, and the date it was added to each group.

Run the tests with `npm test`, and check types with `npm run check`.

## Privacy

What you've heard is remembered only in your browser. Account requests are saved without who asked. Voice commands use the browser's own speech service, which may send audio to its maker.

## Working on this repo

Private files are encrypted with [kis](https://github.com/juanfraherrero/keep-in-secret). Run `kis unlock` after cloning and before committing, even without a key.

---

Cotorra is an independent project, not affiliated with X Corp.
