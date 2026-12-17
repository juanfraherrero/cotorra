// Turns what the user said into one action from a fixed list.
// This is the "decision" step: a model such as Jev can later sit behind
// decide() for anything these rules don't recognize.

const RULES = [
  ["next", /^(?:next(?: one| post| story)?|skip(?: it| this(?: one)?)?)$/],
  ["previous", /^(?:previous(?: one| post| story)?|(?:go )?back)$/],
  ["stop", /^(?:stop(?: it| reading)?|pause|wait|quiet|shut up|hold on)$/],
  ["continue", /^(?:continue|resume|play|start|go on|keep going|go)$/],
  ["repeat", /^(?:repeat(?: it| that| this)?|again|say (?:it|that) again|replay|one more time)$/],
  ["who", /^(?:who (?:wrote|posted|said|made|is) (?:it|this|that)|who is (?:the author|it)|who's (?:this|that)|author)$/],
  ["source", /^(?:(?:what's|what is) the source|source|where (?:is|was) (?:it|this|that)(?: from| posted)?|when was (?:it|this|that)(?: posted| published)?)$/],
  ["like", /^(?:like(?: it| this| that)?(?: post| one)?|give it a like)$/],
  ["repost", /^(?:repost|retweet|share)(?: it| this| that)?$/],
  ["save", /^(?:save|bookmark|store)(?: it| this| that)?(?: post)?$/],
  ["open", /^(?:open|show(?: me)?)(?: it| this| that)?(?: ?(?:the )?(?:post|link|article|video|story))?$/],
  ["restart", /^(?:start over|restart|from the (?:beginning|start|top))$/],
  ["faster", /^(?:(?:go |speak |read )?faster|speed up)$/],
  ["slower", /^(?:(?:go |speak |read )?slower|slow down)$/],
  ["help", /^(?:help|what can (?:i|you) (?:say|do))$/],
];

const WAKE = /^(?:(?:hey|ok|okay|che)[ ,]+)?(?:cotorra|parrot)\b[ ,.!]*/i;
const POLITE = /^(?:please|can you|could you|and|ok|okay)[ ,]+|[ ,]+(?:please|now|thanks|thank you)$/gi;

export function normalize(text) {
  return text.toLowerCase().replace(/’/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/g, " ").trim();
}

const findGroup = (name, groups) => groups.find((g) => [g.name, g.id, ...g.aliases].some((n) => normalize(n) === normalize(name)));

/**
 * @returns {{action: string, text?: string, group?: string, addressed: boolean}}
 * `addressed` is true when the user said the name: "Cotorra, next".
 */
export function decide(said, groups = []) {
  const addressed = WAKE.test(said);
  const request = said.replace(WAKE, "").trim().replace(/[.?!]+$/, "").replace(POLITE, "").trim();

  // Dictated text keeps the user's own words, so it's matched before normalizing.
  const dictated = request.match(/^(reply|respond|answer|quote)\b(?: (?:to )?(?:it|this|that)\b)?(?: (?:saying|with)\b)?[ ,:]*(.*)$/is);
  if (dictated) {
    const action = dictated[1].toLowerCase() === "quote" ? "quote" : "reply";
    return { action, text: dictated[2].trim(), addressed };
  }

  // "Add @name to Ship BA". The "@" or "an account" keeps ordinary talk out.
  const suggested = request.match(/^(?:add|request|suggest) (?:an account|@(\w{1,15}))(?: to (.+))?$/i);
  if (suggested) {
    const to = suggested[2] && findGroup(suggested[2], groups);
    if (suggested[2] && !to) return { action: "unknown", addressed };
    return { action: "suggest", text: suggested[1] ?? "", ...(to && { group: to.id }), addressed };
  }

  const phrase = normalize(request);
  const rule = RULES.find(([, pattern]) => pattern.test(phrase));
  if (rule) return { action: rule[0], addressed };

  // The full name goes first: "World News" is a name, not "World" plus an extra word.
  const name = phrase.replace(/^(?:switch to|change to|go to|open|play|what's new in|what's happening (?:in|with|at)) /, "");
  const short = name.replace(/^the | (?:group|radio|news)$/g, "");
  const group = findGroup(phrase, groups) ?? findGroup(name, groups) ?? findGroup(short, groups);
  if (group) return { action: "group", group: group.id, addressed };

  return { action: "unknown", addressed };
}

/**
 * With the microphone open, Cotorra also hears itself. A phrase that is part
 * of what's being read is treated as an echo, unless the user said the name.
 */
export function isEcho(said, reading) {
  if (!reading || WAKE.test(said)) return false;
  return ` ${normalize(reading)} `.includes(` ${normalize(said)} `);
}
