# Architecture

Cotorra has two halves that meet in a database:

- The **producer** gets posts from news feeds and X, and saves them. → [producer.md](producer.md)
- The **consumer** takes saved posts, puts them in order and reads them out loud. → [consumer.md](consumer.md)

```mermaid
flowchart LR
  subgraph Outside
    RSS[News feeds]
    XAPI[X API]
  end
  subgraph Producer
    NR[News reader<br/>sources/rss.ts]
    XR[X reader<br/>sources/x.ts]
  end
  DB[(SQLite<br/>data/cotorra.db)]
  subgraph Consumer
    FEED[Group feed<br/>feed.ts]
    WEB[Listener's browser<br/>public/]
  end
  OWNER[Owner page<br/>review.html]

  RSS --> NR --> DB
  XAPI --> XR --> DB
  DB --> FEED --> WEB
  OWNER -- approves accounts --> DB
```

It's one Node program and one database file. There's no queue, no separate worker and no build step.

## Words used here

| Word | Meaning |
|---|---|
| **Group** | A subject people listen to, such as AI or Ship BA. The database calls it a *topic* |
| **Source** | Where posts come from: one news feed, or one X account |
| **Post** | One thing to read out loud: a news story or an X post |

## What connects the two halves

**A listener opening a group is what starts the producer.** Nothing is read on a schedule.

```mermaid
sequenceDiagram
  participant B as Browser
  participant F as Feed (feed.ts)
  participant P as Producer
  participant D as Database
  participant S as News sites and X

  B->>F: GET /api/groups/ship-ba/items
  F->>P: make sure this group's sources are fresh
  P->>D: when was each source last checked?
  alt 5 minutes ago or more
    P->>S: what's new?
    S-->>P: posts
    P->>D: save them
  else less than 5 minutes ago
    Note over P: nothing to do
  end
  F->>D: posts of this group
  D-->>F: posts
  F-->>B: at most 60, oldest first
```

The first listener after a quiet time waits for the sources to answer. Others get what's saved. If a source fails, the group still plays what's saved and says which source couldn't be read.

The halves only share the database, so the producer could move to its own program later. `Feed.items()` is the one place that calls both.

## Database

```mermaid
erDiagram
  topics ||--o{ topic_accounts : "has accounts"
  topics ||--o{ topic_posts : "has posts"
  posts ||--o{ topic_posts : "is in"
  sources ||--o{ posts : "published"
```

| Table | One row for each | Written by |
|---|---|---|
| `topics` | Group in `groups.json` | Startup |
| `topic_accounts` | X account requested for a group: `pending`, `approved` or `rejected` | Requests and the owner |
| `sources` | News feed or X account, with the date it was last checked | Producer |
| `posts` | Post, saved once even if several groups play it | Producer |
| `topic_posts` | Post in a group, with the date it was added | Feed, when a group is opened |
| `spending` | Month, with what X cost | Producer |

Each post has these dates:

| Column | Meaning |
|---|---|
| `posts.created_at` | When its author published it |
| `posts.read_at` | When Cotorra first read it |
| `posts.checked_at` | When it was last seen at its source |
| `topic_posts.added_at` | When it was added to that group |

Tables are defined in [`server/db.ts`](../server/db.ts). To change them, add a step at the end of `STEPS`. Never edit an old step, because existing databases already ran it.

**What isn't in the database:** what each person has heard (only in their browser), sample posts, and who requested an account (not saved at all).

## Where settings live

| What | Where |
|---|---|
| Groups, news feeds, starting accounts | `groups.json`, then restart |
| More X accounts | The request form and the owner page, no restart |
| X key and monthly limit | `.env`: `X_BEARER_TOKEN`, `X_MONTHLY_BUDGET_USD` |
| Owner key | `.env.local`: `OWNER_KEY` |

## Main decisions

| Decision | Why |
|---|---|
| Read only when someone opens a group | X charges for each post, so nobody listening means no cost |
| One shared copy of each post | Cost depends on what's published, not on how many people listen |
| SQLite | It comes with Node and is a single file. Several servers would need something like Postgres |
| Likes and replies open X in a new tab | X doesn't let apps like this one do them, and the user stays in control |
| Posts are read word for word | X requires it |
