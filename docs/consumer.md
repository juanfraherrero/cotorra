# Consumer: playing posts

The consumer takes what the [producer](producer.md) saved and reads it out loud. It never talks to X or news sites by itself. See [architecture.md](architecture.md) for the whole picture.

Code: [`server/feed.ts`](../server/feed.ts) prepares the list, and [`public/`](../public) plays it in the browser.

## 1. The server prepares the list

`GET /api/groups/:id/items` returns the same list to everyone:

- posts from the group's current sources
- published in the last 3 days
- from oldest to newest, and only the latest 60

`arrange()` in `feed.ts` decides the order. It's only by time for now, and it's the place for a smarter one later.

The answer also has `failed`, the sources that couldn't be read, so the page can say so.

Without an X key, groups that have sample posts play those instead. They're invented and say so.

## 2. The browser decides what's new for you

The list is the same for everyone, but each person is at a different point. `memory.js` keeps that **only in the browser**: the last 500 posts heard in each group.

| Visit | What plays |
|---|---|
| **First** | The last 24 hours, or the latest 5 posts if there are fewer |
| **Later** | What you haven't heard since that first starting point |
| **Start over** | The whole list again |

A post counts as heard when it finishes or when you skip it. Another browser or device starts from zero.

## 3. Playing

```mermaid
stateDiagram-v2
  [*] --> idle: group opened
  idle --> playing: play
  playing --> paused: stop
  paused --> playing: continue
  playing --> playing: next, back, repeat
  playing --> done: nothing left
  done --> idle: new posts arrive
```

`script.js` turns each post into lines: first who wrote it, where and when, then the post **word for word**, without its links. The introduction is in English and the post is in its own language. The voices come from the browser, so they're free and differ between devices.

Nothing plays until the listener presses play or chooses a group.

While the page is open, it asks for the list every 5 minutes and adds new posts at the end. **This also happens when it's paused**, so a forgotten tab keeps the producer reading.

## 4. Listening to you

```mermaid
flowchart LR
  MIC[Talk button<br/>or hands-free] --> TXT[Text]
  TYPE[Typed command] --> TXT
  TXT --> D[decide<br/>commands.js]
  D --> PLAY[Player:<br/>next, stop, repeat]
  D --> ASK[Answer:<br/>who, source, help]
  D --> TAB[New tab on X:<br/>like, reply, quote]
  D --> GROUP[Another group]
```

- The browser turns speech into text. Some browsers send the audio to their maker.
- `decide()` picks one action from a fixed list, with simple rules and no AI.
- **Talk button:** reading stops while you speak, so it doesn't hear itself.
- **Hands-free:** the microphone stays open. It ignores phrases that match what's being read, unless you say "Cotorra" first, and anything that isn't a command.

Actions such as like or reply only open X's own page, already filled in. The user confirms there. If the browser blocks the tab, a link is shown.

## API

| Request | Who | What it does |
|---|---|---|
| `GET /api/groups` | Anyone | The groups |
| `GET /api/groups/:id/items` | Anyone | The list to play. Starts the producer if needed |
| `GET /api/groups/:id/accounts` | Anyone | Approved X accounts |
| `POST /api/groups/:id/accounts` | Anyone, 20 an hour | Requests an account |
| `GET /api/requests` | Owner | All requests, and this month's X spending |
| `POST /api/requests` | Owner | Approves, rejects or removes an account |

## Known limits

- It only opens on the same computer by default. Phones need it hosted with HTTPS for the microphone.
- What you've heard doesn't follow you to another device, because there are no user accounts.
- A post deleted on X can still play in a page that was already open.
