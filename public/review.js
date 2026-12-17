// The owner's page: approve, reject or remove accounts.

const $ = (id) => document.getElementById(id);
const SECTIONS = [
  ["pending", "Waiting", [["Approve", "approved"], ["Reject", "rejected"]]],
  ["approved", "In a group", [["Remove", "rejected"]]],
  ["rejected", "Rejected or removed", [["Approve", "approved"]]],
];
let key = "";
let groups = [];

async function call(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${key}`, ...(body && { "content-type": "application/json" }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

function notice(message) {
  $("notice").textContent = message;
  $("notice").hidden = !message;
}

function element(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function render(requests) {
  $("requests").replaceChildren(
    ...SECTIONS.flatMap(([status, title, actions]) => {
      const found = requests.filter((r) => r.status === status);
      if (!found.length && status !== "pending") return [];
      return [
        element("h2", { textContent: `${title} (${found.length})` }),
        element("ul", {}, ...found.map((request) => row(request, actions))),
      ];
    }),
  );
}

function row({ group, handle }, actions) {
  const name = groups.find((g) => g.id === group)?.name ?? group;
  return element(
    "li",
    {},
    element("a", { href: `https://x.com/${handle}`, target: "_blank", rel: "noopener", textContent: `@${handle}` }),
    element("span", { textContent: name }),
    ...actions.map(([label, status]) => {
      const button = element("button", { textContent: label, ariaLabel: `${label} @${handle} in ${name}` });
      button.addEventListener("click", async () => {
        button.disabled = true;
        notice("");
        try {
          render((await call("/api/requests", { group, handle, status })).requests);
        } catch (error) {
          button.disabled = false;
          notice(error.message);
        }
      });
      return button;
    }),
  );
}

$("login").addEventListener("submit", async (event) => {
  event.preventDefault();
  notice("");
  key = $("key").value.trim();
  try {
    groups = await call("/api/groups");
    const { requests, spending } = await call("/api/requests");
    $("login").hidden = true;
    $("key").value = "";
    $("spending").hidden = !spending;
    if (spending) $("spending").textContent = `Reading X this month: about $${spending.spent.toFixed(2)} of $${spending.budget.toFixed(2)}`;
    render(requests);
  } catch (error) {
    notice(error.message);
  }
});
