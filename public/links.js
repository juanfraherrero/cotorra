// Cotorra never acts on X itself: it opens X's own page and the user confirms
// there. https://docs.x.com/x-for-websites/web-intents/overview

const INTENT = "https://x.com/intent";

/** @returns {string | null} null when the action isn't possible for this item. */
export function actionUrl(action, item, text = "") {
  if (action === "open") return item.url;
  if (!item.postId) return null;
  const id = encodeURIComponent(item.postId);
  const words = text ? `&text=${encodeURIComponent(text)}` : "";
  switch (action) {
    case "like":
      return `${INTENT}/like?tweet_id=${id}`;
    case "repost":
      return `${INTENT}/retweet?tweet_id=${id}`;
    case "reply":
      return `${INTENT}/tweet?in_reply_to=${id}${words}`;
    case "quote":
      return `${INTENT}/tweet?url=${encodeURIComponent(item.url)}${words}`;
    case "save": // X has no link for bookmarks, so the post itself is opened.
      return item.url;
    default:
      return null;
  }
}
