// Hireling on your phone: shows the encrypted copy Hireling sends after each
// game session (guild dues, what your characters know, your items, your
// characters). The copy is decrypted here, with the key from the pairing link
// (the part after "#", which browsers never send anywhere). The relay only
// holds the encrypted bytes. See crates/core/src/phone.rs for the format.
"use strict";
(() => {
  const PAIR_KEY = "hireling.phone.v1";
  const COPY_KEY = "hireling.phone.copy";
  const VERSION = 1;
  const WEEK = 7 * 86400;
  const SHOW = 100;
  const LINK = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;
  // In the iPhone / Android app (phone-app/) this page is built in, and the app
  // adds a QR scanner; on the website none of that is there.
  const APP = !!(window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke);
  const native = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args || {});
  if (APP) document.documentElement.classList.add("in-app");

  // ---------- helpers ----------
  const $ = (id) => document.getElementById(id);
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
  const gp = (n) => Math.round(n || 0).toLocaleString();
  const nowS = () => Date.now() / 1000;
  const plural = (n, one, many = one + "s") => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  const fmtDay = (secs) => new Date(secs * 1000).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  const fmtWhen = (secs) => new Date(secs * 1000).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  function since(ms) {
    if (!ms) return "";
    const d = (Date.now() - ms) / 1000;
    if (d < 90) return "just now";
    if (d < 3600) return `${Math.round(d / 60)} min ago`;
    if (d < 86400) return `${Math.round(d / 3600)} h ago`;
    if (d < 86400 * 45) return `${Math.round(d / 86400)} d ago`;
    if (d < 86400 * 365) return `${Math.round(d / (86400 * 30))} mo ago`;
    return `${(d / (86400 * 365)).toFixed(1).replace(/\.0$/, "")} y ago`;
  }
  const inTime = (sec) => (sec < 3600 ? `${Math.max(1, Math.round(sec / 60))} min` : sec < 48 * 3600 ? `${Math.round(sec / 3600)} h` : `${Math.round(sec / 86400)} days`);
  function leftText(secs) {
    if (secs <= 0) return "ended";
    const h = Math.floor(secs / 3600);
    if (h >= 48) return `${Math.round(h / 24)} days left`;
    if (h >= 1) return `${h} h ${Math.floor((secs % 3600) / 60)} min left`;
    return `${Math.max(1, Math.round(secs / 60))} min left`;
  }
  const words = (q) => q.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (hay, ws) => ws.every((w) => hay.includes(w));

  const store = {
    get(k) {
      try {
        return JSON.parse(localStorage.getItem(k));
      } catch (_) {
        return null;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(k, JSON.stringify(v));
        return true;
      } catch (_) {
        return false;
      }
    },
    del(k) {
      try {
        localStorage.removeItem(k);
      } catch (_) {}
    },
  };

  // ---------- pairing ----------
  function parseLink(s) {
    const t = String(s || "").trim();
    const m = LINK.exec(t.includes("#") ? t.slice(t.lastIndexOf("#") + 1) : t);
    return m ? { id: m[1], key: m[2] } : null;
  }
  function savePairing(p) {
    const old = store.get(PAIR_KEY);
    if (old && old.id === p.id && old.key === p.key) return;
    store.set(PAIR_KEY, { id: p.id, key: p.key });
    store.del(COPY_KEY); // the old pairing's copy
  }
  function takeLinkFromAddress() {
    if (!location.hash) return;
    const p = parseLink(location.hash);
    // The key must not stay in the address bar or the history.
    history.replaceState(null, "", location.pathname + location.search);
    if (p) savePairing(p);
  }
  function pairing() {
    const p = store.get(PAIR_KEY);
    return p && typeof p.id === "string" && typeof p.key === "string" && LINK.test(`${p.id}.${p.key}`) ? p : null;
  }

  /** The relay: config.js, or ?relay= for one on this computer (development). */
  function relayBase() {
    const q = new URLSearchParams(location.search).get("relay");
    if (q) {
      try {
        const u = new URL(q);
        if ((u.hostname === "localhost" || u.hostname === "127.0.0.1") && (u.protocol === "http:" || u.protocol === "https:")) return (u.origin + u.pathname).replace(/\/+$/, "");
      } catch (_) {}
    }
    const r = window.HIRELING_PHONE && window.HIRELING_PHONE.relay;
    return r ? String(r).replace(/\/+$/, "") : null;
  }

  // ---------- the copy: HRL1 + nonce + AES-256-GCM(gzip(JSON)), id as associated data ----------
  function fromB64(s) {
    const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
    const out = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
    return out;
  }
  function toB64(u8) {
    let s = "";
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  class CopyError extends Error {
    constructor(kind) {
      super(kind);
      this.kind = kind;
    }
  }
  async function openCopy(p, bytes) {
    if (bytes.length < 4 + 12 + 16 || bytes[0] !== 0x48 || bytes[1] !== 0x52 || bytes[2] !== 0x4c || bytes[3] !== 0x31) throw new CopyError("notCopy");
    let gz;
    try {
      const key = await crypto.subtle.importKey("raw", fromB64(p.key), "AES-GCM", false, ["decrypt"]);
      gz = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(4, 16), additionalData: new TextEncoder().encode(p.id) }, key, bytes.subarray(16));
    } catch (_) {
      throw new CopyError("badKey");
    }
    let json;
    try {
      const text = await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
      json = JSON.parse(text);
    } catch (_) {
      throw new CopyError("notCopy");
    }
    if (!json || typeof json !== "object") throw new CopyError("notCopy");
    if (Number(json.v) > VERSION) throw new CopyError("newer");
    return json;
  }

  // ---------- state ----------
  const S = {
    pairing: null,
    snap: null,
    fetchedMs: null,
    /** loading, ok, offline, failed, missing, badKey, newer, notCopy, off, unpaired */
    state: "loading",
    httpStatus: null,
    busy: false,
    seq: 0,
    lastTry: 0,
    tab: "dues",
    built: {},
    scroll: {},
  };
  const ui = {
    knows: { q: "", cat: "", missing: false },
    items: { q: "" },
    officer: {}, // guildId -> { open, week, q }
  };

  function setSnap(snap) {
    // Search strings once per copy, so typing stays quick on big lists.
    for (const k of snap.knowledge || []) k._s = String(k.name || "").toLowerCase();
    for (const i of snap.items || []) i._s = String(i.name || "").toLowerCase();
    S.snap = snap;
    S.built = {};
  }

  async function showCached() {
    const c = store.get(COPY_KEY);
    if (!c || !S.pairing || c.id !== S.pairing.id || typeof c.b64 !== "string") return false;
    try {
      setSnap(await openCopy(S.pairing, fromB64(c.b64)));
      S.fetchedMs = c.fetchedMs || null;
      return true;
    } catch (_) {
      store.del(COPY_KEY);
      return false;
    }
  }

  async function refresh() {
    if (S.state === "example") return render();
    S.pairing = pairing();
    if (!S.pairing) {
      S.snap = null;
      S.state = "unpaired";
      return render();
    }
    const relay = relayBase();
    if (!relay) {
      S.state = "off";
      return render();
    }
    const seq = ++S.seq;
    const p = S.pairing;
    S.busy = true;
    S.lastTry = Date.now();
    render();
    let res;
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 20000);
      try {
        res = await fetch(`${relay}/v1/s/${encodeURIComponent(p.id)}`, { cache: "no-store", signal: ctl.signal, credentials: "omit", referrerPolicy: "no-referrer" });
      } finally {
        clearTimeout(timer);
      }
    } catch (_) {
      res = null;
    }
    if (seq !== S.seq) return;
    S.busy = false;
    if (!res) {
      S.state = "offline";
    } else if (res.status === 404) {
      // Nothing there (never sent, unpaired on the PC, or expired): don't keep showing an old copy.
      store.del(COPY_KEY);
      S.snap = null;
      S.built = {};
      S.state = "missing";
    } else if (!res.ok) {
      S.state = "failed";
      S.httpStatus = res.status;
    } else {
      try {
        const bytes = new Uint8Array(await res.arrayBuffer());
        const snap = await openCopy(p, bytes);
        if (seq !== S.seq) return;
        const b64 = toB64(bytes);
        const old = store.get(COPY_KEY);
        const same = old && old.id === p.id && old.b64 === b64 && S.snap;
        S.fetchedMs = Date.now();
        store.set(COPY_KEY, { id: p.id, b64, fetchedMs: S.fetchedMs });
        if (same) {
          // Same copy: only the parts that count down need redrawing.
          delete S.built.dues;
          delete S.built.chars;
        } else {
          setSnap(snap);
          // The widgets and reminders follow the new copy.
          if (APP) native("plugin:hireling|refresh").catch(() => {});
        }
        S.state = "ok";
      } catch (e) {
        if (seq !== S.seq) return;
        S.state = e instanceof CopyError ? e.kind : "offline";
        if (S.state === "badKey" || S.state === "notCopy") {
          S.snap = null;
          S.built = {};
        }
      }
    }
    render();
  }

  // ---------- page frame ----------
  const MESSAGES = {
    unpaired: () => ({
      title: "Pair this phone",
      body: `<p>Open Hireling on your PC → <b>Phone</b>, and scan the QR code.</p><p class="faint">Your guild dues, what your characters know, where your items are and your characters then show here, updated after each game session.</p>`,
      scan: APP,
      paste: true,
      example: true,
    }),
    off: () => ({ title: "Not switched on yet", body: `<p>The phone service isn't switched on yet.</p><p class="faint">Hireling's relay for the phone page hasn't been set up. This page will work once it is; your pairing is kept.</p>` }),
    loading: () => ({ title: "", body: `<p class="faint">Fetching your copy…</p>` }),
    missing: () => ({ title: "Nothing here yet", body: `<p>Nothing sent yet — play a session or press <b>Send now</b> in Hireling.</p><p class="faint">If you stopped sending to this phone in Hireling, pair it again there.</p>`, retry: true }),
    badKey: () => ({ title: "Pair again", body: `<p>This link's key doesn't match; scan the QR code again.</p><p class="faint">Hireling → Phone shows the current code. Pairing a new phone there makes a new key.</p>`, scan: APP, paste: true }),
    notCopy: () => ({ title: "Can't read this copy", body: `<p>What the phone service sent isn't a Hireling copy this page can read. Send it again from Hireling, or scan the QR code again.</p>`, retry: true, paste: true }),
    newer: () =>
      APP
        ? { title: "Update this app", body: `<p>Made by a newer Hireling — update this app to read it.</p>` }
        : { title: "Update this page", body: `<p>Made by a newer Hireling — reload this page.</p>`, reload: true },
    offline: () => ({ title: "Can't connect", body: `<p>Can't reach Hireling's phone service. Check your connection and try again.</p>`, retry: true }),
    failed: () => ({ title: "Can't fetch your copy", body: `<p>The phone service answered ${esc(S.httpStatus)}. Try again in a minute.</p>`, retry: true }),
  };

  function messageHtml(m) {
    return `<div class="msg">
      <svg class="msg-logo" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 21 7v10l-9 5-9-5V7z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M12 7v8m-3.5-3.5L12 15l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
      ${m.title ? `<h1>${esc(m.title)}</h1>` : ""}
      ${m.body}
      ${m.retry ? `<button class="btn primary" type="button" data-act="retry">Try again</button>` : ""}
      ${m.reload ? `<button class="btn primary" type="button" data-act="reload">Reload</button>` : ""}
      ${m.scan ? `<button class="btn primary" type="button" data-act="scan">Scan the QR code</button><p class="faint small" id="scan-msg" role="status"></p>` : ""}
      ${m.example ? `<p class="example-row"><button class="link" type="button" data-act="example">See an example first</button></p>` : ""}
      ${m.paste ? `<div class="paste"><label for="paste-link" class="faint">Or paste the link from Hireling</label><div class="paste-row"><input id="paste-link" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://…#…"><button class="btn" type="button" data-act="paste">Use it</button></div><p class="faint small" id="paste-msg"></p></div>` : ""}
    </div>`;
  }

  function bannerText() {
    const when = S.fetchedMs ? fmtWhen(S.fetchedMs / 1000) : "earlier";
    switch (S.state) {
      case "offline":
        return ["warn", `Offline — showing the copy from ${when}`];
      case "failed":
        return ["warn", `Couldn't refresh (the phone service answered ${S.httpStatus}) — showing the copy from ${when}`];
      case "newer":
        return ["warn", APP ? "Made by a newer Hireling — update this app" : "Made by a newer Hireling — reload this page"];
      case "off":
        return ["warn", "The phone service isn't switched on yet"];
      case "example":
        return ["info", "An example, with made-up characters."];
      default:
        return null;
    }
  }

  function render() {
    document.body.dataset.state = S.state;
    $("refresh").classList.toggle("spin", S.busy);
    $("refresh").hidden = !S.pairing;
    const snap = S.snap;
    const showData = !!snap && !["unpaired", "missing", "badKey", "notCopy"].includes(S.state);
    $("from").textContent = !showData ? "" : S.state === "example" ? "Example" : `From ${snap.machineName || "your PC"} · ${since(snap.madeMs)}`;
    const b = showData ? bannerText() : null;
    const banner = $("banner");
    banner.hidden = !b;
    if (b) {
      banner.className = `banner ${b[0]}`;
      banner.textContent = b[1];
      if (S.state === "example") banner.insertAdjacentHTML("beforeend", ` <button class="link" type="button" data-act="example-end">Pair this phone</button>`);
    }
    $("tabs").hidden = !showData;
    document.body.classList.toggle("has-tabs", showData);
    const msg = $("v-msg");
    if (!showData) {
      for (const v of document.querySelectorAll(".view[data-tab]")) v.hidden = true;
      const state = S.busy && S.state !== "unpaired" ? "loading" : S.state;
      const key = `${state}:${S.httpStatus}`;
      if (msg.dataset.key !== key || msg.hidden) {
        msg.innerHTML = messageHtml((MESSAGES[state] || MESSAGES.offline)());
        msg.dataset.key = key;
      }
      msg.hidden = false;
      return;
    }
    msg.hidden = true;
    msg.dataset.key = "";
    showTab(S.tab, true);
  }

  function showTab(tab, keepScroll) {
    if (!keepScroll && S.tab !== tab) S.scroll[S.tab] = window.scrollY;
    const changed = S.tab !== tab;
    S.tab = tab;
    document.body.dataset.tab = tab;
    for (const b of document.querySelectorAll("#tabs [data-tab]")) {
      if (b.dataset.tab === tab) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    }
    for (const v of document.querySelectorAll(".view[data-tab]")) v.hidden = v.dataset.tab !== tab;
    if (!S.built[tab]) {
      VIEWS[tab]($(`v-${tab}`));
      S.built[tab] = true;
    }
    if (changed) window.scrollTo(0, S.scroll[tab] || 0);
    if (S.focus) focusCard();
  }

  // ---------- opened from a widget ----------
  // A widget's tap opens the app with hireling://open?tab=…&char=…, which the
  // native side keeps until it's taken: at start, on coming back, and when the
  // native side nudges (window.hirelingOpened).
  async function takeOpened() {
    if (!APP) return;
    const url = await native("plugin:hireling|opened").catch(() => null);
    if (typeof url !== "string") return;
    let q;
    try {
      q = new URL(url).searchParams;
    } catch {
      return;
    }
    const tab = q.get("tab");
    if (!VIEWS[tab]) return;
    const char = tab === "chars" ? q.get("char") || null : null;
    S.focus = char;
    if (S.tab !== tab) S.scroll[S.tab] = window.scrollY;
    S.scroll[tab] = 0;
    S.tab = tab;
    closeAbout();
    render();
    // The page from its top (with a character, at its card: focusCard).
    if (!char) window.scrollTo(0, 0);
  }
  window.hirelingOpened = takeOpened;

  /** Scrolls to the character a widget was showing, and marks it a moment. */
  function focusCard() {
    if (S.tab !== "chars") return void (S.focus = null);
    const card = [...document.querySelectorAll("#v-chars .ch[data-char]")].find((c) => c.dataset.char === S.focus);
    if (!card) {
      // Built and not there (renamed, or gone): the top of the page.
      if (S.built.chars) {
        S.focus = null;
        window.scrollTo(0, 0);
      }
      return;
    }
    S.focus = null;
    // Just below the header (taller with the example's banner).
    const top = document.querySelector(".top").getBoundingClientRect().bottom;
    window.scrollTo(0, Math.max(0, window.scrollY + card.getBoundingClientRect().top - top - 12));
    card.classList.remove("flash");
    void card.offsetWidth; // restart the animation
    card.classList.add("flash");
  }

  const setWidths = (root) => {
    // Bar widths go through the CSSOM: the page's CSP allows no inline styles.
    for (const e of root.querySelectorAll("[data-w]")) e.style.width = `${Math.max(0, Math.min(100, Number(e.dataset.w) || 0))}%`;
  };
  const more = (total, shown) => (total > shown ? `<p class="more faint">${(total - shown).toLocaleString()} more — type to narrow down</p>` : "");

  // ---------- Dues ----------
  const DUES_STATUS = {
    met: ["ok", "Dues met"],
    onTrack: ["ok", "On track"],
    behind: ["upd", "Behind pace"],
    atRisk: ["bad", "At risk"],
    noGoal: ["none", "No goal set"],
  };
  const weekLabel = (start) => {
    const w = Math.max(0, Math.floor((nowS() - start) / WEEK));
    return w === 0 ? "This week" : w === 1 ? "Last week" : `${w} weeks ago`;
  };
  const stat = (label, value, sub = "") => `<div class="stat"><div class="stat-v">${value}</div><div class="stat-l">${label}</div>${sub ? `<div class="stat-s faint">${sub}</div>` : ""}</div>`;

  function guildCardHtml(g, d) {
    const rule = g.rule;
    const [cls, label] = DUES_STATUS[g.status] || DUES_STATUS.noGoal;
    const goal = rule?.goal || 0;
    const pct = goal ? (g.counted / goal) * 100 : g.met ? 100 : 0;
    const alt = rule?.payInstead && !rule.paymentsTopUp ? rule.payInstead : 0;
    const lw = g.lastWeek;
    const parts = rule && (rule.countPurchases || rule.paymentsTopUp) ? ` <span class="faint">(${["sales", rule.countPurchases ? "purchases" : "", rule.paymentsTopUp ? "payments" : ""].filter(Boolean).join(" + ")})</span>` : "";
    const progress = rule
      ? `<div class="bar"><div class="fill ${g.met ? "met" : g.status === "atRisk" ? "risk" : ""}" data-w="${pct}"></div></div>
         <p class="line">${goal ? `<b>${gp(g.counted)}</b> of ${gp(goal)} gold${parts}` : ""}${alt ? `${goal ? " · or " : ""}pay ${gp(alt)} <span class="faint">(${gp(g.paid)} paid)</span>` : ""}${g.met ? ` <span class="c-ok">✓ done for this week</span>` : goal && g.remaining ? `<span class="faint"> · </span><b>${gp(g.remaining)}</b> <span class="faint">to go</span>` : ""}</p>`
      : `<p class="faint line">No weekly goal set for this guild. Set one in Hireling on your PC to see your progress here.</p>`;
    const stale = !g.dataUntil || g.dataUntil < d.weekStart;
    const lwText = lw ? `${gp(lw.counted)}${lw.met === true ? ` <span class="c-ok">✓</span>` : lw.met === false ? ` <span class="c-bad">✗</span>` : ""}` : "–";
    const lwSub = lw ? (lw.met === true ? "met" : lw.met === false ? "not met" : `week of ${esc(fmtDay(lw.start))}`) : "";
    return `<section class="card" data-guild="${esc(g.guildId ?? "")}">
      <div class="card-head"><span class="dot ${cls}"></span><h2>${esc(g.guild)}</h2><span class="status c-${cls}">${label}</span></div>
      ${progress}
      <div class="stats">
        ${stat("Sold", gp(g.sold), plural(g.soldCount || 0, "sale"))}
        ${stat("Bought", gp(g.bought))}
        ${stat("Paid", gp(g.paid))}
        ${stat("Last week", lwText, lwSub)}
      </div>
      ${stale ? `<p class="faint note">Hireling hasn't seen any of this week's guild history yet${g.dataUntil ? ` (newest sale it knows of: ${esc(fmtDay(g.dataUntil))})` : ""}. The game saves it when you log out.</p>` : ""}
      ${g.guildId != null ? officerHtml(g.guildId) : ""}
    </section>`;
  }

  const officerReports = (gid) => (S.snap.officer || []).filter((r) => r.guildId === gid).sort((a, b) => b.weekStart - a.weekStart);

  function officerHtml(gid) {
    const reps = officerReports(gid);
    if (!reps.length) return "";
    const o = (ui.officer[gid] ||= { open: false, week: null, q: "" });
    if (!o.open) return `<button class="btn quiet wide" type="button" data-act="officer" data-gid="${gid}">Guild members</button>`;
    const r = reps.find((x) => x.weekStart === o.week) || reps[0];
    o.week = r.weekStart;
    const seg = reps.map((x) => `<button type="button" data-act="week" data-gid="${gid}" data-week="${x.weekStart}" ${x === r ? `aria-pressed="true"` : `aria-pressed="false"`}>${esc(weekLabel(x.weekStart))}</button>`).join("");
    const goal = r.rule?.goal || 0;
    const met = r.members.filter((m) => m.met === true).length;
    const summary = r.rule
      ? `<b>${met} of ${r.members.length}</b> met ${goal ? `the ${gp(goal)} gold goal` : "dues"} · guild sold ${gp(r.guildSold)} gold`
      : `${plural(r.members.length, "member")} sold or deposited · guild sold ${gp(r.guildSold)} gold <span class="faint">· set a goal in Hireling to see who's short</span>`;
    return `<div class="officer" data-gid="${gid}">
      <div class="officer-head"><h3>Guild members</h3><button class="link" type="button" data-act="officer" data-gid="${gid}">Hide</button></div>
      <div class="seg" role="group" aria-label="Week">${seg}</div>
      ${freshHtml(r)}
      <p class="line">${summary}</p>
      <p class="faint small">Week of ${esc(fmtDay(r.weekStart))}. Members with no sales or deposits that week aren't in the game's history, so they aren't listed.</p>
      <input class="search" type="search" data-oq="${gid}" placeholder="Find a member" value="${esc(o.q)}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Find a member">
      <div class="list members" id="members-${gid}">${membersHtml(r, o.q)}</div>
    </div>`;
  }

  function freshHtml(r) {
    const savedS = r.savedMs ? r.savedMs / 1000 : null;
    const age = savedS ? nowS() - savedS : Infinity;
    const cls = age < 6 * 3600 ? "ok" : age < 24 * 3600 ? "upd" : "bad";
    const src = r.sources || [];
    const top = src[0];
    const where = top ? ` on <b>${esc(top.machine)}</b>` : "";
    const merged = src.length > 1 ? ` Combined from ${src.map((x) => `${esc(x.machine)} (${esc(x.savedMs ? since(x.savedMs) : "?")})`).join(" and ")}.` : "";
    const gap = savedS && savedS < r.weekEnd && savedS >= r.weekStart ? ` Sales and deposits after that aren't included.` : !savedS || savedS < r.weekStart ? ` Nothing from this week yet.` : ` Covers the whole week.`;
    return `<p class="fresh small"><span class="dot ${cls}"></span><span>${savedS ? `Updated ${esc(fmtWhen(savedS))} <span class="faint">(${esc(since(r.savedMs))})</span>${where}, when the game last saved the guild's history.` : "Not saved yet."}<span class="faint">${gap}${merged}</span></span></p>`;
  }

  function membersHtml(r, q) {
    const ws = words(q || "");
    const goal = r.rule?.goal || 0;
    const sorted = r.members.slice().sort((a, b) => b.counted - a.counted || b.sold - a.sold || String(a.account).localeCompare(String(b.account)));
    const rank = new Map(sorted.map((m, i) => [m, i + 1]));
    const hits = ws.length ? sorted.filter((m) => matches(String(m.account).toLowerCase(), ws)) : sorted;
    if (!r.members.length) return `<p class="faint empty">No sales or deposits in the game's history for this week yet.</p>`;
    if (!hits.length) return `<p class="faint empty">No member matches “${esc(q)}”.</p>`;
    const rows = hits.slice(0, SHOW).map((m) => {
      const bits = [plural(m.sales || 0, "sale"), m.sold !== m.counted ? `sold ${gp(m.sold)}` : "", m.deposited ? `deposited ${gp(m.deposited)}` : "", m.bought ? `bought ${gp(m.bought)}` : ""].filter(Boolean);
      const dues = m.met == null ? "" : m.met ? `<div class="c-ok small">met</div>` : `<div class="c-bad small">${goal ? `${gp(m.remaining)} short` : "short"}</div>`;
      return `<div class="row m-row${m.you ? " you" : ""}"><span class="rank faint">${rank.get(m)}</span><div class="grow"><div class="name">${esc(m.account)}${m.you ? ` <span class="faint">(you)</span>` : ""}</div><div class="faint small">${bits.join(" · ")}</div></div><div class="right"><div class="num">${gp(m.counted)}</div>${dues}</div></div>`;
    });
    return rows.join("") + more(hits.length, Math.min(hits.length, SHOW));
  }

  function renderDues(el) {
    const d = S.snap.dues || { guilds: [] };
    const now = nowS();
    const head = d.weekEnd
      ? now < d.weekEnd
        ? `<p class="lead">Week ends <b>${esc(fmtWhen(d.weekEnd))}</b> <span class="faint">· ${esc(leftText(d.weekEnd - now))}</span></p>`
        : `<p class="lead">This copy's trader week ended ${esc(fmtWhen(d.weekEnd))}. <span class="faint">Hireling sends the new week after your next session.</span></p>`
      : "";
    const sub = `<p class="faint small">When trader bids close${d.server ? ` on ${esc(d.server)}` : ""}. Sales come from the game's own guild history${d.mmFound ? " and Master Merchant" : ""}, as of your last logout${d.savedMs ? ` (${esc(since(d.savedMs))})` : ""}.</p>`;
    const seen = new Set(d.guilds.map((g) => g.guildId));
    const extra = [];
    for (const r of S.snap.officer || []) {
      if (seen.has(r.guildId)) continue;
      seen.add(r.guildId);
      extra.push(r);
    }
    const cards = d.guilds.map((g) => guildCardHtml(g, d)).join("") + extra.map((r) => `<section class="card" data-guild="${r.guildId}"><div class="card-head"><span class="dot none"></span><h2>${esc(r.guild)}</h2></div>${officerHtml(r.guildId)}</section>`).join("");
    el.innerHTML =
      notifyCardHtml() +
      head +
      sub +
      (cards ||
        `<section class="card"><h2>No guild trading found</h2><p class="faint">Hireling reads your sales from the guild history the game saves on your PC. Log in, open a guild's store or history once, log out, and it shows up here after your next session.</p></section>`);
    setWidths(el);
  }

  // ---------- Knowledge ----------
  const CAT_LABEL = { recipes: "Recipe", plans: "Furnishing plan", motifs: "Motif" };
  const CAT_CHIP = { recipes: "Recipes", plans: "Furnishing plans", motifs: "Motifs" };
  const catLabel = (c) => CAT_LABEL[c] || String(c || "").replace(/^./, (x) => x.toUpperCase());

  // The characters whose knowledge you care about (your crafters), kept on
  // this phone. Until you choose, whoever knows the most motifs. None chosen:
  // everyone, as before there was a choice.
  const CRAFTERS = "hireling.phone.crafters";
  function crafters() {
    const chars = S.snap.knowledgeCharacters || [];
    if (chars.length < 2) return [];
    const names = chars.map((c) => c.name);
    const saved = store.get(CRAFTERS);
    if (Array.isArray(saved)) return saved.filter((n) => names.includes(n));
    const n = (c, k) => Number(c.known && c.known[k]) || 0;
    const most = [...chars].sort((a, b) => n(b, "motifs") - n(a, "motifs") || n(b, "recipes") + n(b, "plans") - n(a, "recipes") - n(a, "plans"))[0];
    return [most.name];
  }

  function renderKnows(el) {
    const list = S.snap.knowledge || [];
    const k = ui.knows;
    const cats = [...new Set(list.map((i) => i.category))].filter(Boolean).sort((a, b) => (CAT_CHIP[a] ? 0 : 1) - (CAT_CHIP[b] ? 0 : 1) || a.localeCompare(b));
    if (k.cat && !cats.includes(k.cat)) k.cat = "";
    const chars = S.snap.knowledgeCharacters || [];
    const mine = crafters();
    const missLabel = mine.length === 1 ? `Only ones ${esc(mine[0])} doesn't know` : mine.length ? "Only ones one of your crafters doesn't know" : "Only ones someone doesn't know";
    el.innerHTML = `
      ${chars.length > 1 ? `<div class="crafters"><p class="faint small">Your crafters</p><div class="chips" role="group" aria-label="Your crafters">${chars.map((c) => `<button type="button" data-act="crafter" data-name="${esc(c.name)}" aria-pressed="${mine.includes(c.name)}">${esc(c.name)}</button>`).join("")}</div></div>` : ""}
      <input class="search" type="search" id="kq" placeholder="Search motifs, recipes and plans" value="${esc(k.q)}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Search motifs, recipes and plans">
      <div class="chips" role="group" aria-label="Category">${[["", "All"], ...cats.map((c) => [c, CAT_CHIP[c] || catLabel(c)])].map(([c, l]) => `<button type="button" data-act="cat" data-cat="${esc(c)}" aria-pressed="${k.cat === c}">${esc(l)}</button>`).join("")}</div>
      <label class="toggle"><input type="checkbox" id="kmiss" ${k.missing ? "checked" : ""}><span>${missLabel}</span></label>
      <div class="list" id="klist"></div>
      ${chars.length ? `<p class="faint small foot">${plural(chars.length, "character")} · from Character Knowledge, as of each one's last logout.</p>` : ""}`;
    knowsList();
  }
  function knowsList() {
    const el = $("klist");
    if (!el) return;
    const list = S.snap.knowledge || [];
    const k = ui.knows;
    const ws = words(k.q);
    const mine = crafters();
    const lacks = (i) => (mine.length ? mine.some((n) => (i.unknownBy || []).includes(n)) : !!(i.unknownBy && i.unknownBy.length));
    const out = [];
    let total = 0;
    for (const i of list) {
      if (k.cat && i.category !== k.cat) continue;
      if (k.missing && !lacks(i)) continue;
      if (ws.length && !matches(i._s, ws)) continue;
      total++;
      if (out.length < SHOW) out.push(i);
    }
    if (!list.length) {
      el.innerHTML = `<p class="faint empty">Nothing from Character Knowledge yet. With the Character Knowledge addon, log in to each character once, and it shows up after your next session.</p>`;
      return;
    }
    const filtered = ws.length || k.cat || k.missing;
    const head = `<p class="count faint small">${filtered ? `${plural(total, "match", "matches")}` : `${list.length.toLocaleString()} motifs, recipes and plans`}</p>`;
    if (!total) {
      el.innerHTML = head + `<p class="faint empty">Nothing with that name among the ones Hireling can name.</p>`;
      return;
    }
    el.innerHTML =
      head +
      out
        .map((i) => {
          const kb = i.knownBy || [];
          const ub = i.unknownBy || [];
          if (mine.length) {
            // Your crafters first; anyone else who knows it, quietly.
            const have = mine.filter((n) => kb.includes(n));
            const lack = mine.filter((n) => ub.includes(n));
            const others = kb.filter((n) => !mine.includes(n));
            return `<div class="row k-row"><div class="grow"><div class="name">${esc(i.name)}</div>
            ${have.length ? `<div class="who"><span class="faint">Known by</span> ${esc(have.join(", "))}</div>` : ""}
            ${lack.length ? `<div class="who"><span class="faint">Not known by</span> <span class="c-upd">${esc(lack.join(", "))}</span></div>` : ""}
            ${others.length ? `<div class="who faint">Also known by ${esc(others.join(", "))}</div>` : ""}</div>
            <span class="tag">${esc(catLabel(i.category))}</span></div>`;
          }
          return `<div class="row k-row"><div class="grow"><div class="name">${esc(i.name)}</div>
            <div class="who">${kb.length ? `<span class="faint">Known by</span> ${esc(kb.join(", "))}` : `<span class="c-upd">No character knows this</span>`}</div>
            ${ub.length && kb.length ? `<div class="who"><span class="faint">Not known by</span> <span class="c-upd">${esc(ub.join(", "))}</span></div>` : ""}
            ${!ub.length && kb.length ? `<div class="who faint">Every character knows this</div>` : ""}</div>
            <span class="tag">${esc(catLabel(i.category))}</span></div>`;
        })
        .join("") +
      more(total, out.length);
  }

  // ---------- Items ----------
  function renderItems(el) {
    el.innerHTML = `
      <input class="search" type="search" id="iq" placeholder="Search everything you own" value="${esc(ui.items.q)}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Search everything you own">
      <div class="list" id="ilist"></div>`;
    itemsList();
  }
  function itemsList() {
    const el = $("ilist");
    if (!el) return;
    const list = S.snap.items || [];
    if (!list.length) {
      el.innerHTML = `<p class="faint empty">No items yet. With Inventory Insight, log in to each character once, and your items show up after your next session.</p>`;
      return;
    }
    const ws = words(ui.items.q);
    const out = [];
    let total = 0;
    for (const i of list) {
      if (ws.length && !matches(i._s, ws)) continue;
      total++;
      if (out.length < SHOW) out.push(i);
    }
    const head = `<p class="count faint small">${ws.length ? plural(total, "match", "matches") : `${list.length.toLocaleString()} different items`}</p>`;
    if (!total) {
      el.innerHTML = head + `<p class="faint empty">You don't have anything called that.</p>`;
      return;
    }
    el.innerHTML =
      head +
      out
        .map((i) => {
          const q = Math.max(0, Math.min(6, Number(i.quality) || 0));
          return `<div class="row i-row"><div class="grow"><div class="name q${q}">${esc(i.name)}</div>
            <div class="locs">${(i.locations || []).map((l) => `<span class="loc k-${esc(l.kind)}">${esc(l.label)} <b>×${gp(l.count)}</b></span>`).join("")}</div></div>
            <div class="right num">×${gp(i.total)}</div></div>`;
        })
        .join("") +
      more(total, out.length);
  }

  // ---------- Characters ----------
  const CRAFT_SHORT = { Blacksmithing: "Smithing", "Jewelry Crafting": "Jewelry" };
  /** One research craft at `now` (Unix seconds), as HirelingKit's Glance.Craft
      works it out for the widgets: research done since the copy frees its slot,
      and its item if that has more to learn. */
  function craftAt(x, now) {
    const run = x.running || [];
    const busy = run.filter((r) => r.endsAt > now).length;
    const done = run.filter((r) => r.endsAt <= now);
    const free = x.slots == null ? 0 : Math.max(0, x.slots - busy);
    const startable = (x.linesOpen || 0) + done.filter((r) => r.opensLine).length;
    const withItem = x.linesWithItem == null ? Infinity : x.linesWithItem + done.filter((r) => r.opensLine && r.hasItem).length;
    const toStart = Math.min(free, startable);
    return {
      busy,
      toStart,
      ready: Math.min(toStart, withItem),
      learned: x.known != null && x.known + done.length >= x.total && busy === 0,
      next: run.map((r) => r.endsAt).filter((t) => t > now).sort((a, b) => a - b)[0],
    };
  }
  /** Where an item is, as CraftStore says ("Bank", a character's name, …). */
  const place = (o, who) => (o === who ? "your bags" : o === "Bank" ? "the bank" : o === "House Bank" ? "house storage" : o === "Guildbank" ? "the guild bank" : `${o}'s bags`);
  /** Three places at most: "a, b and 4 more places" past that (as HirelingKit's Say.few). */
  const few = (xs) => (xs.length > 3 ? [...xs.slice(0, 2), `${xs.length - 2} more places`] : xs);
  /** "a", "a and b", "a, b and c". */
  const andList = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : xs[0] || "");

  function renderChars(el) {
    const r = S.snap.characters || { characters: [] };
    const now = nowS();
    const chars = r.characters || [];
    const total = chars.reduce((n, c) => n + (c.gold || 0), 0);
    const frac = (s) => (s ? String(s).split("/").map((x) => x.trim()) : null);
    const riding = (c) => {
      const m = c.riding;
      if (!m) return `<span class="faint">–</span>`;
      const stats = [["Speed", m.speed], ["Stamina", m.stamina], ["Carry", m.carry]].map(([l, v]) => `${l} ${(v ?? "?").split("/")[0]}`).join(" · ");
      const when = m.complete
        ? `<span class="c-ok">fully trained</span>`
        : m.nextLesson && m.nextLesson <= now
          ? `<span class="c-upd">lesson ready</span>`
          : m.nextLesson
            ? `next lesson in ${esc(inTime(m.nextLesson - now))}`
            : "";
      return `${when ? `<div>${when}</div>` : ""}<div class="faint small">${esc(stats)}</div>`;
    };
    const research = (c) => {
      if (c.researchCrafts && c.researchCrafts.length) return crafts(c);
      const bits = [];
      if (c.researching) {
        const next = c.researchNext;
        bits.push(`${c.researching} running${next ? (next > now ? `, next done in ${esc(inTime(next - now))}` : `, <span class="c-upd">one has finished since</span>`) : ""}`);
      }
      if (c.researchDone) bits.push(`<span class="c-upd">${c.researchDone} finished</span>`);
      return bits.length ? bits.map((b) => `<div>${b}</div>`).join("") : `<span class="faint">none</span>`;
    };
    // Each craft, as the Research widget shows it: its slots (filled for
    // running), then what to do: start some (and where the items are), get an
    // item, wait, or nothing ever.
    const crafts = (c) =>
      `<div class="crafts">${c.researchCrafts
        .map((x) => {
          const k = craftAt(x, now);
          const pips = Array.from({ length: Math.min(x.slots || 0, 3) }, (_, i) => `<i class="pip${i < k.busy ? " on" : ""}"></i>`).join("");
          const where = (x.itemsWhere || []).map((o) => place(o, c.name));
          const what = k.ready
            ? `<b class="c-upd">${k.ready} to start</b>${where.length ? ` <span class="faint small">in ${esc(andList(few(where)))}</span>` : ""}`
            : k.learned
              ? `<span class="c-ok">all learned</span>`
              : k.toStart
                ? `<span class="faint">${k.toStart} free, no items</span>`
                : k.next
                  ? `<span class="faint">next done in ${esc(inTime(k.next - now))}</span>`
                  : `<span class="faint">–</span>`;
          return `<span class="cr-name">${esc(CRAFT_SHORT[x.craft] || x.craft)}</span><span class="pips">${pips}</span><span class="cr-what">${what}</span>`;
        })
        .join("")}</div>`;
    const bags = (c) => {
      if (c.spaceMax == null) return `<span class="faint">–</span>`;
      const pct = c.spaceMax ? ((c.spaceUsed || 0) / c.spaceMax) * 100 : 0;
      return `<div class="bar thin"><div class="fill ${pct >= 95 ? "risk" : ""}" data-w="${pct}"></div></div><div class="small ${pct >= 95 ? "c-bad" : "faint"}">${gp(c.spaceMax - (c.spaceUsed || 0))} free of ${gp(c.spaceMax)}</div>`;
    };
    const sp = (c) => {
      const f = frac(c.skillPoints);
      return f ? `${Number(f[0]) ? `<b>${esc(f[0])}</b> unspent` : `<span class="faint">0 unspent</span>`} <span class="faint">of ${esc(f[1])}</span>` : `<span class="faint">–</span>`;
    };
    const cards = chars
      .map((c) => {
        const what = [c.level ? (c.champion ? "CP" : `Level ${c.level}`) : "", c.class || "", c.race ? `· ${c.race}` : "", c.alliance ? `· ${c.alliance.split(" ").map((w) => w[0]).join("")}` : ""].filter(Boolean).join(" ");
        const shards = frac(c.skyshards);
        return `<section class="card ch" data-char="${esc(c.name)}">
          <div class="card-head ch-head"><div class="grow"><h2>${esc(c.name)}</h2><div class="faint small">${esc(what)}</div></div>${c.gold != null ? `<div class="right"><div class="num big">${gp(c.gold)}</div><div class="faint small">gold</div></div>` : ""}</div>
          <dl class="facts">
            <div><dt>Bags</dt><dd>${bags(c)}</dd></div>
            <div><dt>Riding</dt><dd>${riding(c)}</dd></div>
            <div><dt>Skill points</dt><dd>${sp(c)}${shards ? `<div class="faint small">${esc(shards[0])} skyshards</div>` : ""}</dd></div>
            <div${c.researchCrafts && c.researchCrafts.length ? ` class="wide"` : ""}><dt>Research</dt><dd>${research(c)}</dd></div>
          </dl>
        </section>`;
      })
      .join("");
    const missing = [!r.craftstore ? "CraftStore (level, riding, research, skill points)" : "", !r.iifa ? "Inventory Insight (gold, bags)" : ""].filter(Boolean);
    el.innerHTML =
      (chars.length
        ? `<p class="lead">Total gold on characters: <b>${gp(total)}</b></p><p class="faint small">As of each character's last logout${r.craftstoreSavedMs ? ` (${esc(since(r.craftstoreSavedMs))})` : ""}.</p>${cards}${missing.length ? `<p class="faint small foot">Missing details come from ${esc(missing.join(" and "))}.</p>` : ""}`
        : `<section class="card"><h2>No characters found yet</h2><p class="faint">This comes from two addons' saved data: CraftStore (level, class, riding, research) and Inventory Insight (gold, bag space). Install either, log in on each character once, and they show up after your next session.</p></section>`) + watchHtml();
    setWidths(el);
  }

  function watchHtml() {
    const rows = S.snap.watchlist || [];
    if (!rows.length) return "";
    const pct = (p) => (p == null || Math.abs(p) < 0.5 ? `<span class="faint">–</span>` : `<span class="${p < 0 ? "c-ok" : "c-upd"}">${p > 0 ? "+" : ""}${p.toFixed(0)}%</span>`);
    const gold = (n) => (n == null ? "–" : gp(n));
    const safe = (u) => (/^https:\/\/[a-z0-9.-]*tamrieltradecentre\.com\//i.test(u || "") ? u : null);
    return `<section class="card watch"><div class="card-head"><h2>Watchlist</h2><span class="faint small">TTC ${esc(S.snap.ttcRegion || "")}</span></div>${rows
      .map((w) => {
        const v = w.current;
        const link = safe(v?.ttcUrl);
        return `<div class="row w-row${w.alert ? " alert" : ""}"><div class="grow"><div class="name">${esc(w.item?.name)} <span class="faint">${esc(w.item?.label)}</span></div>
          ${w.alert ? `<div class="c-upd small">⚑ ${esc(w.alert)}</div>` : ""}
          <div class="faint small">Change ${pct(w.changePct)} · since added ${pct(w.sinceAddedPct)}${v?.dealUnder != null ? ` · deal under ${gold(v.dealUnder)}` : ""}${w.item?.target != null ? ` · your target ${gold(w.item.target)}` : ""}</div>
          ${!v ? `<div class="faint small">no longer in TTC's table</div>` : ""}</div>
          <div class="right"><div class="num">${gold(w.fairNow)}</div>${link ? `<a class="small" href="${esc(link)}" target="_blank" rel="noopener noreferrer">TTC listings</a>` : ""}</div></div>`;
      })
      .join("")}</section>`;
  }

  const VIEWS = { dues: renderDues, knows: renderKnows, items: renderItems, chars: renderChars };

  // ---------- events ----------
  let renderQueued = null;
  function queue(fn) {
    // Coalesce fast typing into one redraw per frame.
    if (renderQueued) cancelAnimationFrame(renderQueued);
    renderQueued = requestAnimationFrame(() => {
      renderQueued = null;
      fn();
    });
  }

  async function pairWith(p) {
    savePairing(p);
    endExample();
    S.snap = null;
    S.built = {};
    S.pairing = pairing();
    tellNative();
    if (await showCached()) S.state = "ok";
    return refresh();
  }

  // ---------- the app's QR scanner (tauri-plugin-barcode-scanner) ----------
  // "Windowed": the camera shows behind this page, which turns see-through and
  // draws the viewfinder and Cancel on top (the plugin's own full-screen view
  // has no way out on iPhone).
  let scanning = false;
  function showScanner(on) {
    let el = $("scanner");
    if (!el) {
      el = document.createElement("div");
      el.id = "scanner";
      el.innerHTML = `<div class="scan-frame" aria-hidden="true"></div>
        <p>Point the camera at the QR code in Hireling → <b>Phone</b></p>
        <button class="btn" type="button" data-act="scan-cancel">Cancel</button>`;
      document.body.append(el);
    }
    el.hidden = !on;
    document.documentElement.classList.toggle("scanning", on);
  }
  async function scanCode() {
    if (!APP || scanning) return;
    const say = (t) => {
      const el = $("scan-msg");
      if (el) el.textContent = t;
    };
    say("");
    let camera;
    try {
      camera = (await native("plugin:barcode-scanner|check_permissions")).camera;
      if (camera !== "granted" && camera !== "denied") camera = (await native("plugin:barcode-scanner|request_permissions")).camera;
    } catch (e) {
      return say(`Couldn't use the camera: ${e}. Paste the link from Hireling instead.`);
    }
    if (camera !== "granted") return say("Hireling isn't allowed to use the camera. Turn it on in Settings → Hireling, or paste the link from Hireling below.");
    scanning = true;
    showScanner(true);
    let result;
    try {
      result = await native("plugin:barcode-scanner|scan", { formats: ["QR_CODE"], windowed: true });
    } catch (e) {
      const why = String(e);
      if (/cancel/i.test(why)) return;
      if (/no camera/i.test(why)) return say("There's no camera here. Paste the link from Hireling below.");
      return say(`Couldn't scan: ${why}`);
    } finally {
      scanning = false;
      showScanner(false);
    }
    const p = parseLink(result && result.content);
    if (!p) return say("That isn't Hireling's QR code. Open Hireling on your PC → Phone and scan the code there.");
    return pairWith(p);
  }

  // ---------- an example, for a look before pairing (and for App Review) ----------
  /** The example's times moved so it was made just now (as dev/phone/test.mjs does). */
  function freshExample(snap) {
    const shiftS = Math.round(Date.now() / 1000 - snap.madeMs / 1000);
    const SECS = new Set(["weekStart", "weekEnd", "now", "time", "start", "dataUntil", "nextLesson", "researchNext", "endsAt"]);
    const walk = (v) => {
      if (Array.isArray(v)) return v.forEach(walk);
      if (!v || typeof v !== "object") return;
      for (const [k, x] of Object.entries(v)) {
        if (typeof x === "number" && k.endsWith("Ms")) v[k] = x + shiftS * 1000;
        else if (typeof x === "number" && SECS.has(k)) v[k] = x + shiftS;
        else walk(x);
      }
    };
    walk(snap);
    return snap;
  }
  async function showExample() {
    let snap;
    try {
      const res = await fetch("example.json", { cache: "no-cache" });
      snap = freshExample(await res.json());
    } catch (_) {
      return;
    }
    S.seq++;
    S.busy = false;
    S.fetchedMs = null;
    setSnap(snap);
    S.state = "example";
    S.tab = "dues";
    // The app's widgets show made-up data too while the example is open.
    if (APP) native("plugin:hireling|example", { on: true }).catch(() => {});
    window.scrollTo(0, 0);
    render();
  }
  function endExample() {
    if (S.state !== "example") return;
    S.state = "unpaired";
    if (APP) native("plugin:hireling|example", { on: false }).catch(() => {});
  }

  // ---------- the app's native side: widgets and notifications ----------
  // The app's widgets and notification extension fetch the copy themselves,
  // so they get the pairing too. Notifications are scheduled natively from
  // each copy (tauri-plugin-hireling); this page only switches them on and off.
  const NOTE = { status: null, dues: true, timers: true, sales: true };
  const NOTE_ASKED = "hireling.phone.notifyAsked";
  function tellNative() {
    if (!APP) return;
    const p = S.pairing;
    native("plugin:hireling|set_pairing", p ? { id: p.id, key: p.key, relay: relayBase() } : {}).catch(() => {});
  }
  async function loadNotify() {
    if (!APP) return;
    try {
      Object.assign(NOTE, await native("plugin:hireling|notifications"));
    } catch (_) {
      NOTE.status = null;
    }
  }
  const NOTE_WHAT = "A reminder before guild dues are due if a guild is short, when research or a riding lesson is done, and what sold after a game session.";
  function notifyCardHtml() {
    if (!APP || NOTE.status !== "ask" || store.get(NOTE_ASKED)) return "";
    return `<section class="card notify-card"><h2>Reminders on this phone</h2><p class="faint">${NOTE_WHAT}</p>
      <div class="row-btns"><button class="btn primary" type="button" data-act="notify-on">Turn on notifications</button><button class="btn quiet" type="button" data-act="notify-later">Not now</button></div></section>`;
  }
  const WANTS = [
    ["dues", "Dues reminder", "Before the week ends, if a guild is short (the hours before are set per guild in Hireling)"],
    ["timers", "Timers done", "Riding lessons for every character; research for the one your Timers widget shows (at first, whoever researches most)"],
    ["sales", "Sales after a session", "What sold, when Hireling sends the copy"],
  ];
  function drawNotify() {
    const el = $("notify");
    if (!el) return;
    el.hidden = !APP || !NOTE.status;
    if (el.hidden) return;
    el.innerHTML =
      `<h3>Notifications</h3>` +
      (NOTE.status === "allowed"
        ? WANTS.map(([k, l, d]) => `<label class="check"><input type="checkbox" data-want="${k}" ${NOTE[k] ? "checked" : ""}><span><span>${l}</span><span class="faint small">${d}</span></span></label>`).join("")
        : NOTE.status === "denied"
          ? `<p class="faint small">Notifications are off for Hireling in the iPhone's settings.</p><button class="btn" type="button" data-act="notify-settings">Open Settings</button>`
          : `<p class="faint small">${NOTE_WHAT}</p><button class="btn" type="button" data-act="notify-on">Turn on notifications</button>`);
  }
  async function notifyOn() {
    store.set(NOTE_ASKED, true);
    try {
      Object.assign(NOTE, await native("plugin:hireling|enable_notifications"));
    } catch (_) {}
    delete S.built.dues;
    drawNotify();
    render();
  }
  document.addEventListener("change", async (ev) => {
    const k = ev.target.dataset && ev.target.dataset.want;
    if (!k || !APP) return;
    try {
      Object.assign(NOTE, await native("plugin:hireling|set_wants", { [k]: ev.target.checked }));
    } catch (_) {}
    drawNotify();
  });

  document.addEventListener("click", async (ev) => {
    const tabBtn = ev.target.closest("#tabs [data-tab]");
    if (tabBtn) return showTab(tabBtn.dataset.tab);
    const t = ev.target.closest("[data-act]");
    if (!t) return;
    const a = t.dataset.act;
    if (a === "retry") return refresh();
    if (a === "reload") return location.reload();
    if (a === "paste") {
      const p = parseLink($("paste-link")?.value);
      if (!p) {
        $("paste-msg").textContent = "That isn't a Hireling phone link. It ends with # and two long codes.";
        return;
      }
      return pairWith(p);
    }
    if (a === "scan") return scanCode();
    if (a === "notify-on") return notifyOn();
    if (a === "example") return showExample();
    if (a === "example-end") {
      endExample();
      S.snap = null;
      S.built = {};
      return refresh();
    }
    if (a === "notify-later") {
      store.set(NOTE_ASKED, true);
      t.closest(".notify-card")?.remove();
      return;
    }
    if (a === "notify-settings") return native("plugin:barcode-scanner|open_app_settings").catch(() => {});
    if (a === "scan-cancel") return native("plugin:barcode-scanner|cancel").catch(() => {});
    if (a === "officer") {
      const gid = Number(t.dataset.gid);
      const o = (ui.officer[gid] ||= { open: false, week: null, q: "" });
      o.open = !o.open;
      return redrawOfficer(gid);
    }
    if (a === "week") {
      const gid = Number(t.dataset.gid);
      ui.officer[gid].week = Number(t.dataset.week);
      return redrawOfficer(gid);
    }
    if (a === "crafter") {
      const n = t.dataset.name;
      const mine = crafters();
      store.set(CRAFTERS, mine.includes(n) ? mine.filter((x) => x !== n) : [...mine, n]);
      return renderKnows($("v-knows"));
    }
    if (a === "cat") {
      ui.knows.cat = t.dataset.cat;
      for (const b of document.querySelectorAll('[data-act="cat"]')) b.setAttribute("aria-pressed", String(b.dataset.cat === ui.knows.cat));
      return knowsList();
    }
  });

  function redrawOfficer(gid) {
    const card = document.querySelector(`#v-dues [data-guild="${gid}"]`);
    if (!card) return;
    const old = card.querySelector(`.officer[data-gid="${gid}"], button[data-act="officer"][data-gid="${gid}"]`);
    const tmp = document.createElement("div");
    tmp.innerHTML = officerHtml(gid);
    if (old) old.replaceWith(...tmp.childNodes);
    else card.append(...tmp.childNodes);
  }

  document.addEventListener("input", (ev) => {
    const t = ev.target;
    if (t.id === "kq") {
      ui.knows.q = t.value;
      return queue(knowsList);
    }
    if (t.id === "iq") {
      ui.items.q = t.value;
      return queue(itemsList);
    }
    if (t.dataset.oq) {
      const gid = Number(t.dataset.oq);
      const o = ui.officer[gid];
      o.q = t.value;
      return queue(() => {
        const r = officerReports(gid).find((x) => x.weekStart === o.week);
        const el = $(`members-${gid}`);
        if (r && el) el.innerHTML = membersHtml(r, o.q);
      });
    }
  });
  document.addEventListener("change", (ev) => {
    if (ev.target.id === "kmiss") {
      ui.knows.missing = ev.target.checked;
      knowsList();
    }
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && ev.target.id === "paste-link") document.querySelector('[data-act="paste"]')?.click();
    // Search boxes: Enter closes the keyboard.
    if (ev.key === "Enter" && ev.target.matches?.("input.search")) ev.target.blur();
  });

  $("refresh").addEventListener("click", () => refresh());

  // The "more" sheet: about, copy link, forget this phone.
  const about = $("about");
  let forgetArmed = null;
  function disarmForget() {
    clearTimeout(forgetArmed);
    forgetArmed = null;
    $("forget").textContent = "Forget this phone";
  }
  $("more").addEventListener("click", () => {
    const s = S.snap;
    $("about-copy").textContent = S.state === "example"
      ? "This is an example with made-up characters, not your data. Pair this phone to see yours."
      : s
      ? `This copy was made ${fmtWhen(s.madeMs / 1000)} by Hireling ${s.appVersion || ""} on ${s.machineName || "your PC"}${S.fetchedMs ? `, fetched ${since(S.fetchedMs)}` : ""}.`
      : S.pairing
        ? "Paired, nothing shown yet."
        : "Not paired yet.";
    $("copy-link").textContent = "Copy this phone's link";
    $("copy-link").disabled = !S.pairing;
    $("forget").disabled = !S.pairing;
    disarmForget();
    drawNotify();
    loadNotify().then(drawNotify);
    if (about.showModal) about.showModal();
    else about.setAttribute("open", "");
  });
  const closeAbout = () => (about.close ? about.close() : about.removeAttribute("open"));
  $("about-close").addEventListener("click", closeAbout);
  about.addEventListener("click", (ev) => {
    if (ev.target === about) closeAbout();
  });
  $("copy-link").addEventListener("click", async () => {
    if (!S.pairing) return;
    try {
      await navigator.clipboard.writeText(`${new URL("./", location.href).href}#${S.pairing.id}.${S.pairing.key}`);
      $("copy-link").textContent = "Copied — paste it in the home-screen app";
    } catch (_) {
      $("copy-link").textContent = "Couldn't copy here";
    }
  });
  $("forget").addEventListener("click", () => {
    if (!forgetArmed) {
      $("forget").textContent = "Tap again to forget";
      forgetArmed = setTimeout(disarmForget, 4000);
      return;
    }
    disarmForget();
    store.del(PAIR_KEY);
    store.del(COPY_KEY);
    S.seq++;
    S.pairing = null;
    tellNative();
    S.snap = null;
    S.built = {};
    S.fetchedMs = null;
    S.busy = false;
    S.state = "unpaired";
    ui.knows = { q: "", cat: "", missing: false };
    ui.items = { q: "" };
    ui.officer = {};
    closeAbout();
    render();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    takeOpened();
    if (S.pairing && !S.busy && Date.now() - S.lastTry > 15000) refresh();
    else render();
  });
  // Keep "· 5 min ago" honest while the page stays open.
  setInterval(() => {
    if (document.visibilityState === "visible" && S.snap && S.state !== "example") $("from").textContent = S.state === "unpaired" ? "" : `From ${S.snap.machineName || "your PC"} · ${since(S.snap.madeMs)}`;
  }, 30000);

  // A new link opened while the page is open (no reload).
  window.addEventListener("hashchange", async () => {
    if (!parseLink(location.hash)) return;
    takeLinkFromAddress();
    S.seq++;
    S.snap = null;
    S.built = {};
    S.fetchedMs = null;
    endExample();
    S.pairing = pairing();
    tellNative();
    S.state = (await showCached()) ? "ok" : "loading";
    refresh();
  });

  // ---------- start ----------
  async function start() {
    takeLinkFromAddress();
    S.pairing = pairing();
    tellNative();
    if (APP) native("plugin:hireling|example", { on: false }).catch(() => {}); // left open last time
    await loadNotify();
    if (S.pairing && (await showCached())) S.state = relayBase() ? "ok" : "off";
    render();
    await takeOpened();
    await refresh();
  }
  // (The app has the page built in and can't run a service worker anyway.)
  if (!APP && "serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("sw.js").catch(() => {});
  start();
})();
