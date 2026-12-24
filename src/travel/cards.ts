/**
 * The cards a store can draw next to the assistant's answer: a row of plans after a search, and one plan in
 * detail. They follow the open MCP Apps standard (https://modelcontextprotocol.io/docs/extensions/apps), so the
 * page is one self-contained document that receives the tool's result from its host over postMessage.
 *
 * The host may keep the page for an hour and stores it under its address. After a change that would not work
 * with older results, change CARDS_URI too.
 */
import { SITE, type Destination } from "./catalogue";

export const CARDS_URI = "ui://roamify/plans-v1.html";
export const CARDS_MIME = "text/html;profile=mcp-app";

/** Key in a tool result's _meta that only the cards read. The assistant does not see it. */
export const CARDS_META = "roamify/cards";

/** The most plans a row of cards holds, from ChatGPT's UI guidelines. */
export const MAX_CARDS = 8;

/** Where getroamify.com keeps its own round flags: 512 px PNG, by the destination's slug. */
const IMAGES = "https://imagedelivery.net";
const FLAGS = `${IMAGES}/uUE6LNs_ci8SFBH4_n66dQ/countries/flags`;
export const flagUrl = (destination: Destination) => `${FLAGS}/${destination.slug}/public`;

export const CARDS_RESOURCE = {
  uri: CARDS_URI,
  name: "roamify-plans",
  title: "Roamify plan cards",
  description: "Roamify travel eSIM plans as cards.",
  mimeType: CARDS_MIME,
};

/** `domain` is the address the store ties the page to. */
export const cardsResourceMeta = (domain: string) => ({
  ui: {
    prefersBorder: false,
    domain,
    csp: { connectDomains: [], resourceDomains: [IMAGES] },
  },
  "openai/widgetDescription":
    "Shows the Roamify plans as cards with data, days, price and a View on Roamify button. Do not list the same plans again in text. " +
    "Say which one fits the trip best and why.",
  "openai/widgetCSP": { connect_domains: [], resource_domains: [IMAGES], redirect_domains: [SITE] },
});

/** Ties a tool to the cards. The second key is ChatGPT's older name for the first. */
export const cardsToolMeta = (doing: string, done: string) => ({
  ui: { resourceUri: CARDS_URI },
  "openai/outputTemplate": CARDS_URI,
  "openai/toolInvocation/invoking": doing,
  "openai/toolInvocation/invoked": done,
});

const STYLE = `
:root {
  --bg: var(--color-background-primary, #ffffff);
  --text: var(--color-text-primary, #0d0d0d);
  --muted: var(--color-text-secondary, #5d5d5d);
  --line: var(--color-border-primary, rgba(13, 13, 13, .12));
  --top: #e6f3fe;
  --ring: #42a5f5;
  --cta: #14376c;
  --cta-text: #ffffff;
  --badge: #ffffff;
  --badge-text: #14376c;
  color-scheme: light;
}
:root[data-theme="dark"] {
  --bg: var(--color-background-primary, #212121);
  --text: var(--color-text-primary, #ffffff);
  --muted: var(--color-text-secondary, #b4b4b4);
  --line: var(--color-border-primary, rgba(255, 255, 255, .15));
  --top: #14376c;
  --cta: #42a5f5;
  --cta-text: #0c1930;
  --badge: #0c1930;
  --badge-text: #ffffff;
  color-scheme: dark;
}
* { box-sizing: border-box; }
html, body { margin: 0; background: transparent; }
body { font: 400 14px/1.4 var(--font-sans, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif); color: var(--text); -webkit-font-smoothing: antialiased; }
#root:empty { display: none; }
.row { display: flex; gap: 12px; overflow-x: auto; padding: 2px 2px 10px; margin: 0; list-style: none; scroll-snap-type: x proximity; scrollbar-width: thin; }
.card { flex: 0 0 216px; display: flex; flex-direction: column; overflow: hidden; background: var(--bg); border: 1px solid var(--line); border-radius: 16px; scroll-snap-align: start; }
.top { position: relative; height: 116px; overflow: hidden; background: var(--top); }
.top svg { position: absolute; top: 0; right: 0; width: 440px; height: 116px; }
.flag { position: absolute; right: 24px; top: 26px; width: 64px; height: 64px; border-radius: 50%; object-fit: cover; background: #ffffff; box-shadow: 0 0 0 3px #ffffff; }
.badge { position: absolute; left: 10px; top: 10px; padding: 3px 8px; border-radius: 99px; background: var(--badge); color: var(--badge-text); font-size: 12px; font-weight: 600; }
.body { display: flex; flex: 1; flex-direction: column; padding: 12px 14px 14px; }
h2, h3, p, dl, dd { margin: 0; }
h2, h3 { font-size: 16px; line-height: 1.3; font-weight: 600; }
.sub { color: var(--muted); font-size: 13px; }
.price { margin-top: auto; padding-top: 12px; font-size: 16px; font-weight: 600; }
.price span { color: var(--muted); font-size: 12px; font-weight: 400; }
.cta { display: block; width: 100%; margin-top: 10px; padding: 9px 12px; border: 0; border-radius: 99px; background: var(--cta); color: var(--cta-text); font: inherit; font-weight: 600; text-align: center; text-decoration: none; cursor: pointer; }
.cta:hover { opacity: .9; }
.cta:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
.one { max-width: 440px; border: 1px solid var(--line); border-radius: 16px; overflow: hidden; background: var(--bg); }
.facts { display: grid; grid-template-columns: auto 1fr; gap: 6px 16px; margin-top: 12px; }
.facts dt { color: var(--muted); }
.facts dd { text-align: end; overflow-wrap: anywhere; }
.one .price { padding-top: 14px; }
`;

const SCRIPT = `
(function () {
  "use strict";
  var root = document.getElementById("root");
  var pending = {}, nextId = 1;

  function send(message) { window.parent.postMessage(Object.assign({ jsonrpc: "2.0" }, message), "*"); }
  function ask(method, params) {
    var id = nextId++;
    return new Promise(function (resolve, reject) {
      pending[id] = { resolve: resolve, reject: reject };
      send({ id: id, method: method, params: params });
    });
  }

  function el(tag, props, children) {
    var node = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (k === "text") node.textContent = props[k]; else node.setAttribute(k, props[k]);
    });
    (children || []).forEach(function (c) { if (c) node.appendChild(c); });
    return node;
  }

  /** Only pages on getroamify.com open from a card. */
  function safeLink(value) {
    try { var u = new URL(value); return u.protocol === "https:" && u.hostname === "www.getroamify.com" ? u.href : ""; } catch (e) { return ""; }
  }
  function safeFlag(value) {
    try { var u = new URL(value); return u.protocol === "https:" && u.hostname === "imagedelivery.net" ? u.href : ""; } catch (e) { return ""; }
  }

  function open(event) {
    var url = event.currentTarget.href;
    event.preventDefault();
    ask("ui/open-link", { url: url }).then(function (r) { if (r && r.isError) throw new Error("refused"); }).catch(function () {
      if (window.openai && window.openai.openExternal) window.openai.openExternal({ href: url });
      else window.open(url, "_blank", "noopener");
    });
  }

  function button(plan, place) {
    var href = safeLink(plan.link);
    if (!href) return null;
    var a = el("a", { class: "cta", href: href, target: "_blank", rel: "noopener", text: "View on Roamify", "aria-label": "View on Roamify: " + place + ", " + size(plan) });
    a.addEventListener("click", open);
    return a;
  }

  var SVG = "http://www.w3.org/2000/svg";
  /** The signal rings from Roamify's plan pictures, with the destination's flag in the middle. */
  function picture(flag, badge) {
    var svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 440 116");
    svg.setAttribute("aria-hidden", "true");
    [48, 70, 98, 132, 172, 218].forEach(function (r, i) {
      var c = document.createElementNS(SVG, "circle");
      c.setAttribute("cx", "384"); c.setAttribute("cy", "58"); c.setAttribute("r", String(r));
      c.setAttribute("fill", "none"); c.setAttribute("stroke", "#42a5f5"); c.setAttribute("stroke-width", "1.5");
      c.setAttribute("stroke-opacity", String(.55 - i * .08));
      svg.appendChild(c);
    });
    var top = el("div", { class: "top" });
    top.appendChild(svg);
    var src = safeFlag(flag);
    if (src) {
      // Decorative: the place is named in the text right below.
      var img = el("img", { class: "flag", src: src, alt: "", width: "64", height: "64" });
      img.addEventListener("error", function () { img.remove(); });
      top.appendChild(img);
    }
    if (badge) top.appendChild(el("span", { class: "badge", text: badge }));
    return top;
  }

  function days(n) { return n + (n === 1 ? " day" : " days"); }
  function size(plan) { return (plan.data === "Unlimited" ? "Unlimited data" : plan.data) + ", " + days(plan.days); }

  function money(plan) {
    var code = "USD", amount = plan.price_usd;
    Object.keys(plan).forEach(function (k) {
      var m = /^price_([a-z]{3})$/.exec(k);
      if (m && m[1] !== "usd" && typeof plan[k] === "number") { code = m[1].toUpperCase(); amount = plan[k]; }
    });
    var shown;
    try { shown = new Intl.NumberFormat(document.documentElement.lang || "en", { style: "currency", currency: code, currencyDisplay: "narrowSymbol" }).format(amount); }
    catch (e) { shown = String(amount); }
    return el("p", { class: "price", text: shown + " " }, [el("span", { text: code })]);
  }

  /** "Asia (31 countries and territories)" as a name and a count. */
  function where(plan, trip) {
    var m = /^(.*) \\((\\d+ countries and territories)\\)$/.exec(plan.covers || "");
    return m ? { name: m[1], count: m[2] } : { name: plan.covers || trip, count: "" };
  }
  function sub(text) { return text ? el("p", { class: "sub", text: text }) : null; }

  function features(plan) {
    var out = [];
    if (plan.calls) out.push("Calls");
    if (plan.texts) out.push("Texts");
    if (plan.hotspot) out.push("Hotspot");
    if (plan.can_top_up) out.push("Top-ups");
    return out.join(" \\u00b7 ") || "Data only";
  }

  var BADGES = { price: "Lowest price", price_per_gb: "Lowest price per GB", most_data: "Most data", longest: "Longest" };

  function list(data, flags) {
    var row = el("ul", { class: "row", "aria-label": "Roamify plans for " + data.trip });
    data.plans.forEach(function (plan, i) {
      var place = where(plan, data.trip);
      row.appendChild(el("li", { class: "card" }, [
        picture(flags[plan.plan_id], i === 0 && data.plans.length > 1 ? BADGES[data.sorted_by] : ""),
        el("div", { class: "body" }, [
          el("h3", { text: size(plan) }),
          sub(place.name),
          sub(place.count),
          sub(features(plan)),
          money(plan),
          button(plan, place.name)
        ])
      ]));
    });
    return row;
  }

  function detail(plan, flags) {
    var place = where(plan, "");
    var facts = el("dl", { class: "facts" });
    function fact(name, value) { if (value) { facts.appendChild(el("dt", { text: name })); facts.appendChild(el("dd", { text: String(value) })); } }
    fact("Data", plan.data);
    fact("Lasts", days(plan.days));
    fact("Calls", plan.calls || "Not included");
    fact("Texts", plan.texts || "Not included");
    fact("Hotspot", plan.hotspot ? "Yes" : "No");
    fact("Top-ups", plan.can_top_up ? "Yes" : "No");
    if (plan.id_check_required) fact("ID check", "Required");
    var places = plan.coverage || [];
    fact(places.length === 1 ? "Networks" : "Works in", places.length === 1 ? places[0].split(": ").slice(1).join(": ") : places.length ? places.length + " countries and territories" : "");
    return el("section", { class: "one", "aria-label": plan.name }, [
      picture(flags[plan.plan_id], ""),
      el("div", { class: "body" }, [el("h2", { text: size(plan) }), sub(place.name), facts, money(plan), button(plan, place.name)])
    ]);
  }

  function draw(result) {
    var data = result && result.structuredContent;
    var own = result && result._meta && result._meta["${CARDS_META}"];
    var flags = (own && own.flags) || {};
    root.textContent = "";
    if (data && !result.isError) {
      if (Array.isArray(data.plans) && data.plans.length) root.appendChild(list(data, flags));
      else if (data.plan_id) root.appendChild(detail(data, flags));
    }
    resize();
  }

  function look(context) {
    if (!context) return;
    var html = document.documentElement;
    if (context.theme) html.dataset.theme = context.theme;
    if (context.locale) html.lang = context.locale;
    var vars = context.styles && context.styles.variables;
    if (vars) Object.keys(vars).forEach(function (k) { if (/^--/.test(k) && vars[k]) html.style.setProperty(k, vars[k]); });
  }

  var last = -1;
  function resize() {
    var height = Math.ceil(root.getBoundingClientRect().height);
    if (height === last) return;
    last = height;
    send({ method: "ui/notifications/size-changed", params: { height: height } });
  }

  window.addEventListener("message", function (event) {
    var m = event.data;
    if (event.source !== window.parent || !m || m.jsonrpc !== "2.0") return;
    if (m.id !== undefined && !m.method) {
      var p = pending[m.id];
      delete pending[m.id];
      if (p) { if (m.error) p.reject(m.error); else p.resolve(m.result); }
      return;
    }
    if (m.method === "ui/notifications/tool-result") draw(m.params);
    else if (m.method === "ui/notifications/host-context-changed") look(m.params);
    else if (m.method === "ui/resource-teardown" || m.method === "ping") send({ id: m.id, result: {} });
  });

  if (window.ResizeObserver) new ResizeObserver(resize).observe(root);
  ask("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "roamify-plans", version: "1" }, appCapabilities: { availableDisplayModes: ["inline"] } })
    .then(function (r) { look(r && r.hostContext); send({ method: "ui/notifications/initialized", params: {} }); })
    .catch(function () {});
})();
`;

export const CARDS_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Roamify plans</title>
<style>${STYLE}</style>
</head>
<body>
<main id="root"></main>
<script>${SCRIPT}</script>
</body>
</html>
`;
