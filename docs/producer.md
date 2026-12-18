# Producer: getting and saving posts

The producer's job is to leave the database up to date while asking for, and paying for, as little as possible. See [architecture.md](architecture.md) for the whole picture.

Code: [`server/sources/`](../server/sources) reads, [`server/store.ts`](../server/store.ts) saves, and [`server/feed.ts`](../server/feed.ts) starts it.

## 1. Deciding where to read from

When a group is opened, its sources are:

- **News:** the feeds listed for that group in `groups.json`.
- **X:** the accounts with status `approved` for that group.

```mermaid
flowchart TD
  A[Someone requests @name for a group] --> B[pending]
  B -->|owner approves| C[approved: it's a source]
  B -->|owner rejects| D[rejected]
  C -->|owner removes| D
  D -->|owner approves| C
  E[accounts in groups.json] --> C
```

Nobody picks posts by hand, and there's no search by keyword: **a post is in a group because its source is.** X Lists aren't used either.

## 2. Deciding whether to read

```mermaid
flowchart TD
  A[For each source of the group] --> B{Checked less than<br/>5 minutes ago?}
  B -->|yes| Z[Use what's saved]
  B -->|no| C{News or X?}
  C -->|news| N[Download the feed]
  C -->|X| F{Failed less than<br/>5 minutes ago?}
  F -->|yes| Z
  F -->|no| M{Money left<br/>this month?}
  M -->|no| Z
  M -->|yes| G{Read completely in<br/>the last 24 hours?}
  G -->|yes| I[Ask only for new posts]
  G -->|no| J[Ask for the last 3 days again]
```

The date belongs to the source, not the group. An account that's in two groups is read once for both.

If several people arrive together, X reads wait in line, and a news feed being downloaded is shared. Nobody triggers a second read.

## 3. Reading news

The feed is downloaded (10 seconds and 10 MB at most) and each story becomes a post with its title, summary, author and link. Both RSS and Atom work. Stories without a title, date or web link are skipped, and long summaries are cut at the end of a sentence.

## 4. Reading X

1. **Find the account.** Its id and name are looked up once and kept for 30 days. Accounts that don't exist are tried again the next day.
2. **Search for its posts.** Several accounts go in one search, up to the 512 characters X accepts:
   ```
   (from:shipbahackathon OR from:someone) -is:retweet -is:reply
   ```
   Reposts and replies are left out. Quote posts are included.
3. **Choose how far back to look:**

| Read | When | Asks for |
|---|---|---|
| **Full** | First time, then once 24 hours have passed | The last 3 days |
| **New only** | The rest of the time | Since the last check, plus 2 minutes in case X's search was late |

The daily full read is how deletions are noticed: **a saved post that doesn't come back is deleted here too.**

### Cost

X charges $0.005 for each post and $0.01 for each account it returns. An empty answer should cost nothing, because X charges for what it returns.

- Each read is added to `spending` as soon as it arrives. Before each call, Cotorra checks that there's money left.
- At the monthly limit ($10 by default) it stops reading X until the next month, in UTC. News keeps working.
- A full read pays again for posts that are still in the 3 days, so one post can cost about $0.02 over its life if the group is opened every day.
- This is Cotorra's own count. It can be higher than X's, which usually doesn't charge twice for the same post on the same day. **The limit in X's console is the one that protects your money.**

## 5. Saving

Everything from one read is saved together or not at all.

- **New post:** added, with `read_at` set to now.
- **Known post:** its text and `checked_at` are updated. `read_at` doesn't change.
- **Its id** is `x:<post id>` or `news:<link>`, so the same post can't be saved twice.

A post is linked to a group when the group is opened: the links are updated to match the group's current sources. That's why approving or removing an account works at once.

## 6. Deleting

This runs at startup, every hour, and each time a group is opened. It deletes:

- posts published more than 3 days ago
- X posts from accounts that haven't had a full read in 24 hours, since they may have been deleted on X
- X posts from accounts that aren't approved in any group

## When something fails

| Problem | What happens |
|---|---|
| A news site is down | Its saved stories still play. It's tried again the next time the group is opened |
| X fails | Saved posts still play until 24 hours after the last full read. It's tried again after 5 minutes |
| The monthly limit is reached | Same as above, with its own message |
| The X key is wrong | Same as when X fails. The server log says to check `X_BEARER_TOKEN` |

## Known limits

- **100 posts per search.** Accounts searched together share those 100, and older ones are missed. A full read also deletes saved posts that didn't fit. It's fine for a few accounts, but many busy ones will need more pages.
- **One server.** The line for X reads is in memory, so two servers with the same database could pay twice.
- **The first listener waits** while the sources answer.

## Adding a kind of source

1. Add its type in `server/types.ts`.
2. Write a reader in `server/sources/` that returns `Item` objects.
3. Call it from `Feed.items()` and save with `store.savePosts()`. A new `kind` also needs a step in `server/db.ts`.
