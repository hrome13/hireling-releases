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
  /** A tap felt in the hand (the app only): "light", "select" or "success". */
  const haptic = (kind) => APP && native("plugin:hireling|haptic", { kind }).catch(() => {});
  // In the app the page is the whole screen, so it doesn't zoom (the website
  // still does, for whoever needs it).
  if (APP) document.querySelector('meta[name="viewport"]')?.setAttribute("content", "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover");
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
  // ESO accounts ("@name") in the order Hireling lists them: by name, none last.
  const byAccount = (a, b) => (!a || !b ? !a - !b : a.localeCompare(b, undefined, { sensitivity: "base" }));
  /** [[account, items]] in account order. */
  function byAcct(list, acctOf) {
    const m = new Map();
    for (const x of list) {
      const a = acctOf(x) || "";
      if (!m.has(a)) m.set(a, []);
      m.get(a).push(x);
    }
    return [...m.entries()].sort((x, y) => byAccount(x[0], y[0]));
  }
  const acctHead = (name, sub) => `<div class="acct-head"><span class="acct-name">${esc(name || "Other")}</span>${sub ? `<span class="faint small">${sub}</span>` : ""}</div>`;
  const matches = (hay, ws) => ws.every((w) => hay.includes(w));
  // Starred characters (kept on this phone) come first wherever characters
  // are listed. Keyed by account too: two accounts can have the same name.
  const STARS = "hireling.phone.stars";
  const starKey = (name, account) => `${account || ""}|${name}`;
  const starred = () => new Set(store.get(STARS) || []);
  /** `list` with the starred first (each part keeps its order). */
  function starsFirst(list, key) {
    const st = starred();
    if (!st.size) return list;
    return [...list.filter((x) => st.has(key(x))), ...list.filter((x) => !st.has(key(x)))];
  }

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
    tab: "chars",
    built: {},
    scroll: {},
  };
  const ui = {
    knows: { q: "", cat: "", missing: false },
    items: { q: "", kind: "", sub: "", where: "", qual: 0, sort: "name" },
    officer: {}, // guildId -> { open, week, q }
    duesEdit: {}, // "account|guild" -> "goal" | "pay"
    trade: { q: "", acct: "", chart: "weeks", bar: null },
    watchEdit: null, // the watch row whose target is being set
  };

  function setSnap(snap) {
    // Search strings once per copy, so typing stays quick on big lists.
    for (const k of snap.knowledge || []) k._s = String(k.name || "").toLowerCase();
    for (const i of snap.items || []) i._s = String(i.name || "").toLowerCase();
    for (const x of snap.sales || []) x._s = `${x.name || ""} ${x.guild || ""}`.toLowerCase();
    S.snap = snap;
    S.built = {};
    S.fresh = true; // the page you're on settles in, card by card
    settle(snap);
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

  // ---------- changes made here, for your PC (the relay's inbox) ----------
  // A change (a dues goal, a payment, the watchlist, "send a fresh copy") is
  // encrypted with this phone's key, like the copy (not compressed), and
  // posted to the relay. Hireling on your PC looks every couple of minutes
  // while it's open, carries it out, and sends a fresh copy whose `inbox`
  // says it landed (or why not). Until then it shows here as waiting.
  const PENDING = "hireling.phone.pending";
  function pending() {
    const p = store.get(PENDING);
    return p && S.pairing && p.id === S.pairing.id && Array.isArray(p.list) ? p.list : [];
  }
  function setPending(list) {
    if (S.pairing) store.set(PENDING, { id: S.pairing.id, list });
  }
  /** Drop the ones the PC has done; keep the ones it couldn't, with why. */
  function settle(snap) {
    const outs = new Map(((snap.inbox && snap.inbox.outcomes) || []).map((o) => [o.id, o]));
    const weekAgo = Date.now() - 14 * 86400 * 1000;
    const before = pending();
    const list = before
      .map((x) => {
        const o = outs.get(x.id);
        if (!o) return x;
        return o.ok ? null : { ...x, state: "refused", error: o.error || "it didn't work" };
      })
      .filter((x) => x && x.at > weekAgo);
    if (list.length !== before.length || list.some((x, i) => x !== before[i])) {
      setPending(list);
      // Said aloud (VoiceOver) as well as shown: what your PC did with them.
      const done = before.filter((x) => outs.get(x.id)?.ok).length;
      const refused = before.filter((x) => outs.has(x.id) && !outs.get(x.id).ok).length;
      if (done || refused) announce([done ? `Your PC made ${plural(done, "change")}.` : "", refused ? `${plural(refused, "change")} your PC couldn't make.` : ""].filter(Boolean).join(" "));
    }
  }
  async function sealChange(p, obj) {
    const key = await crypto.subtle.importKey("raw", fromB64(p.key), "AES-GCM", false, ["encrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(p.id) }, key, new TextEncoder().encode(JSON.stringify(obj))));
    const out = new Uint8Array(4 + 12 + ct.length);
    out.set([0x48, 0x52, 0x4c, 0x31]);
    out.set(iv, 4);
    out.set(ct, 16);
    return out;
  }
  const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(16).padStart(2, "0")).join("");
  /** Send a change to your PC. `label` says what it is, for the waiting list. */
  async function sendChange(action, label, item) {
    if (S.state === "example") return toast("This is an example: nothing is sent.");
    const p = S.pairing;
    const relay = relayBase();
    if (!p || !relay) return toast("Pair this phone first.");
    const id = item?.id || newId();
    const entry = { id, action, label, at: Date.now(), state: "sending" };
    setPending([...pending().filter((x) => x.id !== id), entry]);
    redrawPending();
    let ok = false;
    let why = "";
    try {
      const body = await sealChange(p, { id, ...action });
      const res = await fetch(`${relay}/v1/s/${encodeURIComponent(p.id)}/inbox`, { method: "POST", body, headers: { "content-type": "application/octet-stream" }, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" });
      ok = res.ok;
      if (!ok) why = res.status === 404 ? "your PC hasn't sent this phone a copy yet" : res.status === 429 ? "too many changes at once; try again in a while" : `the phone service answered ${res.status}`;
    } catch (_) {
      why = "no connection";
    }
    setPending(pending().map((x) => (x.id === id ? { ...x, state: ok ? "sent" : "failed", error: ok ? undefined : why } : x)));
    redrawPending();
    if (ok) haptic("success");
    if (ok) toast(action.op === "sendNow" ? "Asked your PC for a fresh copy." : "Sent to your PC. It takes it within a few minutes while Hireling is open.");
    else toast(`Couldn't send: ${why}.`);
  }
  /** Waiting changes of these kinds (all when none given). */
  function pendingHtml(ops) {
    const list = pending().filter((x) => !ops || ops.includes(x.action.op));
    if (!list.length) return "";
    const state = (x) =>
      x.state === "sending"
        ? `<span class="faint">sending…</span>`
        : x.state === "sent"
          ? `<span class="faint">waiting for your PC</span>`
          : x.state === "failed"
            ? `<span class="c-bad">didn't send: ${esc(x.error)}</span> <button class="link" type="button" data-act="pend-retry" data-id="${esc(x.id)}">Try again</button>`
            : `<span class="c-bad">your PC couldn't: ${esc(x.error)}</span>`;
    return `<section class="card pend" data-pend="${esc((ops || []).join(","))}"><div class="card-head"><h2>Changes for your PC</h2></div>${list
      .map((x) => `<div class="row pend-row"><div class="grow"><div>${esc(x.label)}</div><div class="small">${state(x)}</div></div><button class="link small" type="button" data-act="pend-drop" data-id="${esc(x.id)}">${x.state === "sent" || x.state === "sending" ? "Forget" : "Dismiss"}</button></div>`)
      .join("")}<p class="faint small">Hireling picks changes up every couple of minutes while it's open on your PC, then sends a fresh copy.</p></section>`;
  }
  function redrawPending() {
    for (const el of document.querySelectorAll(".view .card.pend")) el.remove();
    for (const tab of ["dues", "trade"]) {
      const v = $(`v-${tab}`);
      if (!v || !S.built[tab]) continue;
      const html = pendingHtml(PEND_OPS[tab]);
      if (html) v.insertAdjacentHTML("afterbegin", html);
    }
  }
  const PEND_OPS = { dues: ["setDuesRule", "addDuesPayment", "removeDuesPayment", "sendNow"], trade: ["watchAdd", "watchRemove", "watchTarget"] };
  let toastTimer = null;
  /** Says something to VoiceOver: a live region that's always there (one
      that appears with its text, like the toast, isn't always read). */
  function announce(text) {
    const el = $("announce");
    if (!el) return;
    el.textContent = "";
    setTimeout(() => (el.textContent = text), 50);
  }
  function toast(text) {
    const el = $("toast");
    if (!el) return;
    announce(text);
    el.textContent = text;
    el.classList.remove("leaving");
    el.hidden = false;
    clearTimeout(toastTimer);
    // It rises in (CSS), and sinks away before it goes.
    toastTimer = setTimeout(() => {
      el.classList.add("leaving");
      toastTimer = setTimeout(() => (el.hidden = true), still() ? 0 : 200);
    }, 4000);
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
    $("find-open").hidden = !showData;
    $("page-title").hidden = !showData;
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
    const order = [...document.querySelectorAll("#tabs [data-tab]")].map((b) => b.dataset.tab);
    const dir = Math.sign(order.indexOf(tab) - order.indexOf(S.tab));
    S.tab = tab;
    document.body.dataset.tab = tab;
    $("page-title").textContent = TITLES[tab] || "";
    for (const b of document.querySelectorAll("#tabs [data-tab]")) {
      if (b.dataset.tab === tab) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    }
    for (const v of document.querySelectorAll(".view[data-tab]")) v.hidden = v.dataset.tab !== tab;
    if (!S.built[tab]) {
      VIEWS[tab]($(`v-${tab}`));
      S.built[tab] = true;
      // A new copy (or the first): its cards settle in one after another.
      if (S.fresh) {
        S.fresh = false;
        settleIn($(`v-${tab}`));
      }
    }
    if (changed) window.scrollTo(0, S.scroll[tab] || 0);
    placePill(changed);
    // The new page drifts in from the side of the tab you came from.
    if (changed && !keepScroll) {
      moveIn($(`v-${tab}`), [{ opacity: 0, transform: `translateX(${dir * 16}px)` }, { opacity: 1, transform: "none" }], 240);
      moveIn($("page-title"), [{ opacity: 0 }, { opacity: 1 }], 200);
    }
    if (S.focus) focusCard();
  }

  // ---------- motion ----------
  const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  /** A short entrance (Web Animations; nothing with Reduce Motion on). */
  function moveIn(el, frames, ms) {
    if (!el || still() || !el.animate) return;
    el.animate(frames, { duration: ms, easing: "cubic-bezier(.2, .8, .2, 1)" });
  }
  /** The cards you can see rise in one after another (only those on screen,
      so a long page doesn't keep you waiting). */
  function settleIn(view) {
    if (!view || still() || !view.animate) return;
    const vh = innerHeight;
    let i = 0;
    for (const c of view.querySelectorAll(".card, .lead, .acct-head")) {
      const r = c.getBoundingClientRect();
      if (r.bottom < 0 || r.top > vh) continue;
      c.animate([{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: 320, delay: Math.min(i++, 7) * 45, easing: "cubic-bezier(.2, .8, .2, 1)", fill: "backwards" });
    }
  }
  /** Put the tab bar's pill behind the current tab's icon, sliding there
      when `slide` (and the pill was already showing). */
  function placePill(slide) {
    const nav = $("tabs");
    const pill = $("tab-pill");
    const btn = nav?.querySelector('[aria-current="page"]');
    const icon = btn?.querySelector("svg");
    const label = btn?.querySelector("span");
    if (!pill || !icon || !label || nav.hidden) return;
    // From the button and its label, which don't move (the icon does, when
    // pressed), so a measurement mid-press doesn't nudge the pill.
    const n = nav.getBoundingClientRect();
    const b = btn.getBoundingClientRect();
    const l = label.getBoundingClientRect();
    if (!b.width) return;
    const cs = getComputedStyle(icon);
    const px = (k) => parseFloat(cs[k]) || 0;
    const w = px("width") + px("paddingLeft") + px("paddingRight");
    const h = px("height") + px("paddingTop") + px("paddingBottom");
    const gap = parseFloat(getComputedStyle(btn).rowGap) || 0;
    const to = `translate(${Math.round(b.left - n.left + (b.width - w) / 2)}px, ${Math.round(l.top - n.top - gap - h)}px)`;
    const size = [`${w}px`, `${h}px`];
    // Already there (or on its way): leave a slide in progress alone.
    if (pill.style.transform === to && pill.style.width === size[0] && pill.style.height === size[1]) return;
    nav.classList.toggle("pill-anim", slide && nav.classList.contains("pill-ready") && !still());
    [pill.style.width, pill.style.height] = size;
    pill.style.transform = to;
    nav.classList.add("pill-ready");
  }
  // Rotating, a wider window or the fonts arriving move the tabs about.
  if (window.ResizeObserver) new ResizeObserver(() => placePill(false)).observe($("tabs"));
  else addEventListener("resize", () => placePill(false));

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
    // The app icon's Search shortcut: search, over the page you were on.
    if (q.get("find") === "1") {
      closeAbout();
      if (S.snap && !$("find").open) openFind();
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
    closeFind();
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
    flash(card);
  }
  /** Scrolls a card to just below the header (taller with the example's
      banner), and marks it a moment. */
  function flash(card) {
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
      : `<p class="faint line">No weekly goal set for this guild. Set one to see your progress here.</p>`;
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
      ${duesEditHtml(g, d)}
      ${g.guildId != null ? officerHtml(g.guildId) : ""}
    </section>`;
  }

  // Set a guild's goal and log payments from here: the change goes to your
  // PC, which counts it from then on.
  const duesKey = (g) => `${g.account || ""}|${g.guild}`;
  function duesEditHtml(g, d) {
    const i = d.guilds.indexOf(g);
    const k = duesKey(g);
    const mode = ui.duesEdit[k];
    const waiting = pending().filter((x) => x.state !== "refused" && x.state !== "failed");
    const ruleWait = waiting.filter((x) => x.action.op === "setDuesRule" && x.action.rule.guild === g.guild && (x.action.rule.account || "") === (g.account || "")).pop();
    const payWait = waiting.filter((x) => x.action.op === "addDuesPayment" && x.action.guild === g.guild && x.action.account === (g.account || ""));
    const gone = new Set(waiting.filter((x) => x.action.op === "removeDuesPayment").map((x) => x.action.id));
    const pays = (g.payments || []).filter((p) => !gone.has(p.id));
    const src = (p) => (p.source === "bank" ? "guild bank deposit" : p.source === "deposit" ? "deposit, logged" : "mailed, logged");
    const payRows =
      pays.length || payWait.length
        ? `<div class="pays">${pays
            .map((p) => `<div class="pay-row"><span class="faint">${esc(fmtDay(p.time))}</span><span class="num">${gp(p.amount)}</span><span class="faint small grow">${esc(src(p))}${p.note ? ` · ${esc(p.note)}` : ""}</span>${p.id ? `<button class="link small" type="button" data-act="du-unpay" data-i="${i}" data-id="${esc(p.id)}">Remove</button>` : ""}</div>`)
            .join("")}${payWait.map((x) => `<div class="pay-row"><span class="faint">now</span><span class="num">${gp(x.action.amount)}</span><span class="faint small grow">${x.action.kind === "deposit" ? "deposit" : "mailed"} · waiting for your PC</span></div>`).join("")}</div>`
        : "";
    const wait = ruleWait ? `<p class="small pend-line">${ruleWait.action.rule.goal || ruleWait.action.rule.payInstead ? `New goal waiting for your PC: ${ruleWait.action.rule.goal ? `${gp(ruleWait.action.rule.goal)} gold` : ""}${ruleWait.action.rule.payInstead ? `${ruleWait.action.rule.goal ? " or " : ""}pay ${gp(ruleWait.action.rule.payInstead)}` : ""}` : "Removing the goal: waiting for your PC"}</p>` : "";
    const btns = `<div class="row-btns du-btns"><button class="btn small" type="button" data-act="du-edit" data-i="${i}" data-mode="goal" aria-pressed="${mode === "goal"}">${g.rule ? "Edit goal" : "Set a goal"}</button><button class="btn small" type="button" data-act="du-edit" data-i="${i}" data-mode="pay" aria-pressed="${mode === "pay"}">Log a payment</button></div>`;
    let form = "";
    if (mode === "goal") {
      const r = ruleWait ? ruleWait.action.rule : g.rule || { goal: 0, countPurchases: false, payInstead: null, paymentsTopUp: false, remindHours: 48 };
      form = `<form class="du-form" data-form="goal" data-i="${i}">
        <label class="field"><span>Weekly sales goal</span><input name="goal" type="number" inputmode="numeric" min="0" step="1" value="${r.goal || ""}" placeholder="e.g. 50000"></label>
        <label class="toggle"><input type="checkbox" name="countPurchases" ${r.countPurchases ? "checked" : ""}><span>What I buy from the guild's trader counts too</span></label>
        <label class="field"><span>Or pay instead (optional)</span><input name="payInstead" type="number" inputmode="numeric" min="0" step="1" value="${r.payInstead || ""}" placeholder="gold, deposited or mailed"></label>
        <label class="toggle"><input type="checkbox" name="paymentsTopUp" ${r.paymentsTopUp ? "checked" : ""}><span>Payments add to my sales instead (pay the difference)</span></label>
        <label class="field"><span>Warn me before the week ends</span><select name="remindHours">${[[12, "12 hours"], [24, "1 day"], [48, "2 days"], [72, "3 days"]].map(([v, l]) => `<option value="${v}" ${Number(r.remindHours || 48) === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
        <div class="row-btns"><button class="btn primary" type="submit">Save</button>${g.rule ? `<button class="btn quiet" type="button" data-act="du-clear" data-i="${i}">Remove goal</button>` : ""}<button class="btn quiet" type="button" data-act="du-edit" data-i="${i}" data-mode="">Cancel</button></div>
      </form>`;
    } else if (mode === "pay") {
      form = `<form class="du-form" data-form="pay" data-i="${i}">
        <label class="field"><span>Amount</span><input name="amount" type="number" inputmode="numeric" min="1" step="1" placeholder="gold" required></label>
        <label class="field"><span>How</span><select name="kind"><option value="mail">Mailed gold</option><option value="deposit">Deposited (not in the guild's history yet)</option></select></label>
        <label class="field"><span>Note (optional)</span><input name="note" type="text" maxlength="120" placeholder="e.g. mailed to @guildmaster"></label>
        <div class="row-btns"><button class="btn primary" type="submit">Log payment</button><button class="btn quiet" type="button" data-act="du-edit" data-i="${i}" data-mode="">Cancel</button></div>
      </form>`;
    }
    return `${wait}${payRows}${btns}${form}`;
  }
  function redrawGuild(i) {
    const d = S.snap.dues;
    const g = d && d.guilds[i];
    if (!g) return;
    const cards = [...document.querySelectorAll("#v-dues section.card[data-guild]")].filter((c) => c.querySelector(`[data-i="${i}"]`));
    const tmp = document.createElement("div");
    tmp.innerHTML = guildCardHtml(g, d);
    if (cards[0]) cards[0].replaceWith(...tmp.childNodes);
    setWidths($("v-dues"));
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
    // Each account pays its own dues: its guilds together, under its name
    // when there's more than one.
    const groups = byAcct(d.guilds, (g) => g.account);
    const cards = groups.map(([a, gs]) => (groups.length > 1 ? acctHead(a, plural(gs.length, "guild")) : "") + gs.map((g) => guildCardHtml(g, d)).join("")).join("") + extra.map((r) => `<section class="card" data-guild="${r.guildId}"><div class="card-head"><span class="dot none"></span><h2>${esc(r.guild)}</h2></div>${officerHtml(r.guildId)}</section>`).join("");
    el.innerHTML =
      pendingHtml(PEND_OPS.dues) +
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

  // The crafter chips, each account's characters together (and named when
  // there's more than one).
  function crafterChips(chars, mine) {
    const groups = byAcct(starsFirst(chars, (c) => starKey(c.name, c.account)), (c) => c.account);
    const chip = (c) => `<button type="button" data-act="crafter" data-name="${esc(c.name)}" aria-pressed="${mine.includes(c.name)}">${esc(c.name)}</button>`;
    return groups.map(([a, cs]) => `${groups.length > 1 ? `<p class="acct-label faint small">${esc(a || "Other")}</p>` : ""}<div class="chips" role="group" aria-label="${esc(groups.length > 1 ? `Your crafters on ${a}` : "Your crafters")}">${cs.map(chip).join("")}</div>`).join("");
  }
  // Character names, each account's together; with more than one account,
  // "A, B (@one) · C (@two)".
  function namesByAcct(names) {
    const acct = new Map((S.snap.knowledgeCharacters || []).map((c) => [c.name, c.account]));
    const groups = byAcct(names, (n) => acct.get(n));
    if (groups.length < 2) return esc(names.join(", "));
    return groups.map(([a, ns]) => `${esc(ns.join(", "))} <span class="faint">(${esc(a || "other")})</span>`).join(" · ");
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
      ${chars.length > 1 ? `<div class="crafters"><p class="faint small">Your crafters</p>${crafterChips(chars, mine)}</div>` : ""}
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
            ${have.length ? `<div class="who"><span class="faint">Known by</span> ${namesByAcct(have)}</div>` : ""}
            ${lack.length ? `<div class="who"><span class="faint">Not known by</span> <span class="c-upd">${namesByAcct(lack)}</span></div>` : ""}
            ${others.length ? `<div class="who faint">Also known by ${namesByAcct(others)}</div>` : ""}</div>
            <span class="tag">${esc(catLabel(i.category))}</span></div>`;
          }
          return `<div class="row k-row"><div class="grow"><div class="name">${esc(i.name)}</div>
            <div class="who">${kb.length ? `<span class="faint">Known by</span> ${namesByAcct(kb)}` : `<span class="c-upd">No character knows this</span>`}</div>
            ${ub.length && kb.length ? `<div class="who"><span class="faint">Not known by</span> <span class="c-upd">${namesByAcct(ub)}</span></div>` : ""}
            ${!ub.length && kb.length ? `<div class="who faint">Every character knows this</div>` : ""}</div>
            <span class="tag">${esc(catLabel(i.category))}</span></div>`;
        })
        .join("") +
      more(total, out.length);
  }

  // ---------- Items ----------
  // Filters like the game's inventory tabs and craft bag (and addons such as
  // AdvancedFilters): the kind (Inventory Insight saves the game's own), then
  // the craft or sort within materials and consumables (from the name, on
  // your PC: crates/core/src/itemkind.rs), where it is, its quality.
  const ITEM_KINDS = [["materials", "Materials"], ["consumables", "Consumables"], ["furnishings", "Furnishings"], ["armor", "Armor"], ["weapons", "Weapons"], ["jewelry", "Jewelry"], ["misc", "Misc"]];
  const ITEM_SUBS = {
    materials: [["blacksmithing", "Blacksmithing"], ["clothing", "Clothing"], ["woodworking", "Woodworking"], ["jewelry", "Jewelry"], ["alchemy", "Alchemy"], ["enchanting", "Enchanting"], ["provisioning", "Provisioning"], ["traits", "Traits"], ["furnishing", "Furnishing"], ["style", "Style & more"]],
    consumables: [["recipes", "Recipes & plans"], ["styles", "Motifs & style pages"], ["writs", "Writs"], ["potions", "Potions & poisons"], ["scripts", "Scripts"], ["scrolls", "Scrolls"], ["other", "Food, kits & more"]],
  };
  const WHERE = [["", "Anywhere"], ["chars", "On characters"], ["bank", "Bank"], ["craftbag", "Craft bag"], ["houses", "Houses"], ["guild", "Guild banks"]];
  const WHERE_KINDS = { chars: ["character", "worn", "companion"], bank: ["bank"], craftbag: ["craftbag"], houses: ["house", "vault"], guild: ["guild"] };
  const QUALS = [[0, "Quality"], [2, "Green+"], [3, "Blue+"], [4, "Purple+"], [5, "Gold only"]];
  const SORTS = [["name", "A to Z"], ["most", "Most first"], ["quality", "Best first"]];
  /** Does this location count for the Where filter? */
  function whereHas(l) {
    const w = ui.items.where;
    if (!w) return true;
    if (w.startsWith("char:")) {
      const n = w.slice(5);
      return (l.kind === "character" || l.kind === "worn") && (l.label === n || l.label === `${n} (worn)`);
    }
    if (w.startsWith("acct:")) return l.account === w.slice(5);
    return (WHERE_KINDS[w] || []).includes(l.kind);
  }
  function renderItems(el) {
    const list = S.snap.items || [];
    const f = ui.items;
    const kinds = new Set(list.map((i) => i.kind).filter(Boolean));
    const chip = (act, val, label, on) => `<button type="button" data-act="${act}" data-v="${esc(val)}" aria-pressed="${on}">${esc(label)}</button>`;
    const kindRow = kinds.size ? `<div class="chips" role="group" aria-label="Kind">${chip("item-kind", "", "All", !f.kind)}${ITEM_KINDS.filter(([k]) => kinds.has(k)).map(([k, l]) => chip("item-kind", k, l, f.kind === k)).join("")}</div>` : "";
    const subsHere = new Set(list.filter((i) => i.kind === f.kind).map((i) => i.sub).filter(Boolean));
    const subs = (ITEM_SUBS[f.kind] || []).filter(([k]) => subsHere.has(k));
    const subRow = subs.length > 1 ? `<div class="chips sub" role="group" aria-label="Sort of ${esc(f.kind)}">${chip("item-sub", "", "All", !f.sub)}${subs.map(([k, l]) => chip("item-sub", k, l, f.sub === k)).join("")}</div>` : "";
    // Where: the places you have things, each character, each account.
    const locs = list.flatMap((i) => i.locations || []);
    const has = (w) => locs.some((l) => (WHERE_KINDS[w] || []).includes(l.kind));
    const chars = starsFirst(S.snap.characters?.characters || [], (c) => starKey(c.name, c.account)).map((c) => c.name);
    const accts = [...new Set(locs.map((l) => l.account).filter(Boolean))].sort(byAccount);
    const opt = (v, l, cur) => `<option value="${esc(v)}" ${cur === v ? "selected" : ""}>${esc(l)}</option>`;
    const whereSel = `<select id="iwhere" aria-label="Where">${WHERE.filter(([w]) => !w || has(w)).map(([w, l]) => opt(w, l, f.where)).join("")}${
      chars.length ? `<optgroup label="A character's bags">${chars.map((n) => opt(`char:${n}`, n, f.where)).join("")}</optgroup>` : ""
    }${accts.length > 1 ? `<optgroup label="An account's">${accts.map((a) => opt(`acct:${a}`, a, f.where)).join("")}</optgroup>` : ""}</select>`;
    const qualSel = `<select id="iqual" aria-label="Quality">${QUALS.map(([q, l]) => `<option value="${q}" ${f.qual === q ? "selected" : ""}>${l}</option>`).join("")}</select>`;
    const sortSel = `<select id="isort" aria-label="Order">${SORTS.map(([v, l]) => opt(v, l, f.sort)).join("")}</select>`;
    el.innerHTML = `
      <input class="search" type="search" id="iq" placeholder="Search everything you own" value="${esc(f.q)}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Search everything you own">
      ${kindRow}${subRow}
      <div class="pickers">${whereSel}${qualSel}${sortSel}</div>
      <div class="list" id="ilist"></div>`;
    itemsList();
  }
  // Where an item is: each account's places together, named when the item is
  // on more than one account (guild banks, no one account's, last).
  function locsHtml(locs) {
    const loc = (l) => `<span class="loc k-${esc(l.kind)}">${esc(l.label)} <b>×${gp(l.count)}</b></span>`;
    const groups = byAcct(locs, (l) => l.account);
    if (groups.filter(([a]) => a).length < 2) return `<div class="locs">${locs.map(loc).join("")}</div>`;
    return groups.map(([a, ls]) => `<div class="locs">${a ? `<span class="loc-acct faint small">${esc(a)}</span>` : ""}${ls.map(loc).join("")}</div>`).join("");
  }
  function itemsList() {
    const el = $("ilist");
    if (!el) return;
    const list = S.snap.items || [];
    if (!list.length) {
      el.innerHTML = `<p class="faint empty">No items yet. With Inventory Insight, log in to each character once, and your items show up after your next session.</p>`;
      return;
    }
    const f = ui.items;
    const ws = words(f.q);
    const filtered = !!(ws.length || f.kind || f.where || f.qual);
    // Each item with only the places that count, and how many are there.
    const hits = [];
    for (const i of list) {
      if (ws.length && !matches(i._s, ws)) continue;
      if (f.kind && i.kind !== f.kind) continue;
      if (f.sub && i.sub !== f.sub) continue;
      if (f.qual && (Number(i.quality) || 0) < f.qual) continue;
      const locs = f.where ? (i.locations || []).filter(whereHas) : i.locations || [];
      if (!locs.length) continue;
      hits.push({ i, locs, n: f.where ? locs.reduce((n, l) => n + (l.count || 0), 0) : i.total });
    }
    const byName = (a, b) => a.i.name.localeCompare(b.i.name);
    hits.sort(f.sort === "most" ? (a, b) => b.n - a.n || byName(a, b) : f.sort === "quality" ? (a, b) => (b.i.quality || 0) - (a.i.quality || 0) || byName(a, b) : byName);
    const head = `<p class="count faint small">${filtered ? plural(hits.length, "item") : `${list.length.toLocaleString()} different items`}${filtered && hits.length ? ` · ${gp(hits.reduce((n, h) => n + h.n, 0))} in all` : ""}</p>`;
    if (!hits.length) {
      el.innerHTML = head + `<p class="faint empty">${ws.length ? "You don't have anything called that" : "Nothing like that"}${f.kind || f.where || f.qual ? ` with these filters. <button class="link" type="button" data-act="item-clear">Clear the filters</button>` : "."}</p>`;
      return;
    }
    el.innerHTML =
      head +
      hits
        .slice(0, SHOW)
        .map(({ i, locs, n }) => {
          const q = Math.max(0, Math.min(6, Number(i.quality) || 0));
          return `<div class="row i-row"><div class="grow"><div class="name q${q}">${esc(i.name)}</div>
            ${locsHtml(locs)}</div>
            <div class="right num">×${gp(n)}</div></div>`;
        })
        .join("") +
      more(hits.length, Math.min(hits.length, SHOW));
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
    const stars = starred();
    const multi = new Set(chars.map((c) => c.account || "")).size > 1;
    let inStarred = false;
    const card = (c) => {
        const what = [c.level ? (c.champion ? "CP" : `Level ${c.level}`) : "", c.class || "", c.race ? `· ${c.race}` : "", c.alliance ? `· ${c.alliance.split(" ").map((w) => w[0]).join("")}` : ""].filter(Boolean).join(" ");
        const shards = frac(c.skyshards);
        return `<section class="card ch" data-char="${esc(c.name)}">
          <div class="card-head ch-head"><button class="star" type="button" data-act="star" data-key="${esc(starKey(c.name, c.account))}" aria-pressed="${stars.has(starKey(c.name, c.account))}" aria-label="${stars.has(starKey(c.name, c.account)) ? "Unstar" : "Star"} ${esc(c.name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.2 2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-2.9-5.4 2.9 1.1-6-4.5-4.2 6.1-.8z" stroke-linejoin="round"/></svg></button><div class="grow"><h2>${esc(c.name)}</h2><div class="faint small">${esc(what)}${inStarred && multi && c.account ? ` · ${esc(c.account)}` : ""}</div></div>${c.gold != null ? `<div class="right"><div class="num big">${gp(c.gold)}</div><div class="faint small">gold</div></div>` : ""}</div>
          <dl class="facts">
            <div><dt>Bags</dt><dd>${bags(c)}</dd></div>
            <div><dt>Riding</dt><dd>${riding(c)}</dd></div>
            <div><dt>Skill points</dt><dd>${sp(c)}${shards ? `<div class="faint small">${esc(shards[0])} skyshards</div>` : ""}</dd></div>
            <div${c.researchCrafts && c.researchCrafts.length ? ` class="wide"` : ""}><dt>Research</dt><dd>${research(c)}</dd></div>
          </dl>
        </section>`;
    };
    // Starred first (under "Starred"), then each account's characters
    // together, under its name when there's more than one.
    const top = chars.filter((c) => stars.has(starKey(c.name, c.account)));
    const rest = chars.filter((c) => !stars.has(starKey(c.name, c.account)));
    const groups = byAcct(rest, (c) => c.account);
    inStarred = true;
    const starredCards = top.length ? acctHead("★ Starred", plural(top.length, "character")) + top.map(card).join("") : "";
    inStarred = false;
    const cards =
      starredCards +
      groups
        .map(([a, cs]) => (groups.length > 1 || top.length ? acctHead(a || (multi ? "Other" : "Everyone else"), `${plural(cs.length, "character")} · ${gp(cs.reduce((n, c) => n + (c.gold || 0), 0))} gold`) : "") + cs.map(card).join(""))
        .join("");
    const missing = [!r.craftstore ? "CraftStore (level, riding, research, skill points)" : "", !r.iifa ? "Inventory Insight (gold, bags)" : ""].filter(Boolean);
    // The first page: where the app offers its notifications, once.
    el.innerHTML =
      notifyCardHtml() +
      (chars.length
        ? `<p class="lead">Total gold on characters: <b>${gp(total)}</b></p><p class="faint small">As of each character's last logout${r.craftstoreSavedMs ? ` (${esc(since(r.craftstoreSavedMs))})` : ""}.</p>${cards}${missing.length ? `<p class="faint small foot">Missing details come from ${esc(missing.join(" and "))}.</p>` : ""}`
        : `<section class="card"><h2>No characters found yet</h2><p class="faint">This comes from two addons' saved data: CraftStore (level, class, riding, research) and Inventory Insight (gold, bag space). Install either, log in on each character once, and they show up after your next session.</p></section>`);
    setWidths(el);
  }

  // ---------- Trade: your sales, and prices you watch ----------
  function renderTrade(el) {
    // Your sales' totals, the prices you watch, then the (long) list of sales.
    el.innerHTML = pendingHtml(PEND_OPS.trade) + salesHtml(watchHtml());
    salesChart(true);
    salesList();
  }
  function salesHtml(between = "") {
    const all = S.snap.sales;
    // Sales came in 1.0.5: an older Hireling's copy has none. Say which PC sent
    // it, since another PC (already updated) may be sending too.
    if (!all) {
      const who = `${S.snap.appVersion ? `Hireling ${esc(S.snap.appVersion)}` : "An older Hireling"} on ${esc(S.snap.machineName || "your PC")}`;
      return `<section class="card"><h2>Your sales</h2><p class="faint">This copy was made by ${who}, which doesn't send sales. Update Hireling on that PC (it offers the update when it opens) to see your sales here.</p></section>${between}`;
    }
    if (!all.length) return `<section class="card"><h2>Your sales</h2><p class="faint">No sales in the last 90 days that Master Merchant knows of. With Master Merchant, your sales at guild traders show up here after your next session.</p></section>${between}`;
    const now = nowS();
    const sum = (xs, days) => {
      const ys = xs.filter((x) => x.time >= now - days * 86400);
      return [ys.reduce((n, x) => n + (x.price || 0), 0), ys.length];
    };
    const groups = byAcct(all, (x) => x.account);
    const totals = groups
      .map(([a, xs]) => {
        const cells = [[7, "7 days"], [30, "30 days"], [90, "90 days"]].map(([dd, l]) => {
          const [g, n] = sum(xs, dd);
          return stat(l, gp(g), plural(n, "sale"));
        });
        return `${groups.length > 1 ? `<p class="acct-label"><b>${esc(a || "Other")}</b></p>` : ""}<div class="stats three">${cells.join("")}</div>`;
      })
      .join("");
    const chips = groups.length > 1 ? `<div class="chips" role="group" aria-label="Account">${[["", "All"], ...groups.map(([a]) => [a, a])].map(([a, l]) => `<button type="button" data-act="sales-acct" data-acct="${esc(a)}" aria-pressed="${ui.trade.acct === a}">${esc(l)}</button>`).join("")}</div>` : "";
    return `<section class="card sales"><div class="card-head"><h2>Your sales</h2><span class="faint small">before the trader's cut</span></div>${totals}<div class="chart" id="schart"></div></section>
      ${between}<h2 class="list-head">Each sale</h2>
      <input class="search" type="search" id="sq" placeholder="Search your sales (item or guild)" value="${esc(ui.trade.q)}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Search your sales">
      ${chips}<div class="list" id="slist"></div>`;
  }
  // A bar chart of your sales: the last 13 weeks (7 days at a time, ending
  // now) or the last 30 days. It follows the account chosen under "Each
  // sale"; a tap on a bar says what it was.
  const CHARTS = [["weeks", "13 weeks"], ["days", "30 days"]];
  const shortDay = (t) => new Date(t * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  function salesBuckets(sales, mode, now = nowS()) {
    let b;
    if (mode === "days") {
      const d = new Date(now * 1000);
      d.setHours(0, 0, 0, 0);
      b = Array.from({ length: 30 }, (_, i) => {
        const day = new Date(d);
        day.setDate(d.getDate() - 29 + i);
        const next = new Date(day);
        next.setDate(day.getDate() + 1);
        return { from: day.getTime() / 1000, to: next.getTime() / 1000 };
      });
    } else {
      b = Array.from({ length: 13 }, (_, i) => {
        const to = now + 1 - (12 - i) * 7 * 86400;
        return { from: to - 7 * 86400, to };
      });
    }
    for (const x of b) Object.assign(x, { gold: 0, n: 0 });
    for (const x of sales) {
      const hit = b.find((y) => x.time >= y.from && x.time < y.to);
      if (hit) {
        hit.gold += x.price || 0;
        hit.n++;
      }
    }
    return b;
  }
  function salesChart(grow) {
    const el = $("schart");
    if (!el) return;
    const mode = ui.trade.chart;
    const acct = ui.trade.acct;
    const b = salesBuckets((S.snap.sales || []).filter((x) => !acct || x.account === acct), mode);
    const sel = ui.trade.bar == null || ui.trade.bar >= b.length ? b.length - 1 : ui.trade.bar;
    const top = Math.max(1, ...b.map((x) => x.gold));
    const W = 300, H = 92, step = W / b.length, gap = Math.min(4, step * 0.25);
    const bars = b
      .map((x, i) => {
        const h = x.gold ? Math.max(2, (x.gold / top) * (H - 4)) : 1.5;
        const label = `${mode === "days" ? shortDay(x.from) : `${shortDay(x.from)} to ${shortDay(x.to - 1)}`}: ${gp(x.gold)} gold`;
        return `<g data-act="sales-bar" data-i="${i}"><rect class="col" x="${(i * step).toFixed(1)}" y="0" width="${step.toFixed(1)}" height="${H}"/><rect class="sb${i === sel ? " on" : ""}${x.gold ? "" : " zero"}" x="${(i * step + gap / 2).toFixed(1)}" y="${(H - h).toFixed(1)}" width="${(step - gap).toFixed(1)}" height="${h.toFixed(1)}" rx="2"><title>${esc(label)}</title></rect></g>`;
      })
      .join("");
    const x = b[sel];
    const when = mode === "days" ? shortDay(x.from) : sel === b.length - 1 ? "The last 7 days" : `${shortDay(x.from)} to ${shortDay(x.to - 1)}`;
    const ticks = mode === "days" ? [0, 10, 20, 29] : [0, 4, 8, 12];
    el.innerHTML = `<div class="chart-head"><div class="seg" role="group" aria-label="Chart">${CHARTS.map(([m, l]) => `<button type="button" data-act="sales-chart" data-v="${m}" aria-pressed="${mode === m}">${l}</button>`).join("")}</div>${acct ? `<span class="faint small">${esc(acct)}</span>` : ""}</div>
      <svg class="bars" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Your sales, ${mode === "days" ? "each day for 30 days" : "each week for 13 weeks"}">${bars}</svg>
      <div class="ticks faint">${ticks.map((i) => `<span data-x="${(((i + 0.5) / b.length) * 100).toFixed(2)}%">${esc(shortDay(b[i].from))}</span>`).join("")}</div>
      <p class="chart-cap">${esc(when)}: <b class="num">${gp(x.gold)}</b> gold · ${plural(x.n, "sale")}</p>`;
    // (Placed here: the page's CSP allows no style attributes in its HTML.)
    for (const t of el.querySelectorAll(".ticks span")) t.style.left = t.dataset.x;
    // A new chart (not a tap on a bar): its bars grow up, left to right.
    if (grow && !still() && el.animate) {
      el.querySelectorAll(".sb").forEach((b, i) => b.animate([{ transform: "scaleY(0)" }, { transform: "none" }], { duration: 460, delay: i * 14, easing: "cubic-bezier(.2, .8, .2, 1)", fill: "backwards" }));
    }
  }
  function salesList() {
    const el = $("slist");
    if (!el) return;
    const ws = words(ui.trade.q);
    const acct = ui.trade.acct;
    const hits = (S.snap.sales || []).filter((x) => (!acct || x.account === acct) && (!ws.length || matches(x._s, ws)));
    const groups = byAcct(hits.slice(0, SHOW), (x) => x.account);
    const row = (x) => `<div class="row s-row"><div class="grow"><div class="name">${esc(x.name)}${x.quantity > 1 ? ` <span class="faint">×${gp(x.quantity)}</span>` : ""}</div><div class="faint small">${esc(fmtDay(x.time))} · ${esc(x.guild)}</div></div><div class="right num">${gp(x.price)}</div></div>`;
    el.innerHTML =
      `<p class="count faint small">${ws.length || acct ? plural(hits.length, "sale") : `${plural(hits.length, "sale")} in the last 90 days`}${hits.length ? ` · ${gp(hits.reduce((n, x) => n + (x.price || 0), 0))} gold` : ""}</p>` +
      (hits.length ? groups.map(([a, xs]) => (groups.length > 1 && !acct ? acctHead(a) : "") + xs.map(row).join("")).join("") + more(hits.length, Math.min(hits.length, SHOW)) : `<p class="faint empty">No sales like that.</p>`);
  }

  function watchHtml() {
    const all = S.snap.watchlist || [];
    const waiting = pending().filter((x) => x.state !== "refused" && x.state !== "failed");
    const gone = new Set(waiting.filter((x) => x.action.op === "watchRemove").map((x) => x.action.key));
    const rows = all.filter((w) => !gone.has(w.key));
    const adds = waiting.filter((x) => x.action.op === "watchAdd");
    const add = `<form class="watch-add" data-form="watch-add"><input name="name" type="text" placeholder="An item's name" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Item to watch" required><button class="btn" type="submit">Watch</button></form>`;
    if (!rows.length && !adds.length) return `<section class="card watch"><div class="card-head"><h2>Prices you watch</h2></div><p class="faint small">Watch an item's price at guild traders (Tamriel Trade Centre's price table on your PC). Your PC adds the closest name it finds.</p>${add}</section>`;
    const pct = (p) => (p == null || Math.abs(p) < 0.5 ? `<span class="faint">–</span>` : `<span class="${p < 0 ? "c-ok" : "c-upd"}">${p > 0 ? "+" : ""}${p.toFixed(0)}%</span>`);
    const gold = (n) => (n == null ? "–" : gp(n));
    const safe = (u) => (/^https:\/\/[a-z0-9.-]*tamrieltradecentre\.com\//i.test(u || "") ? u : null);
    const targets = new Map(waiting.filter((x) => x.action.op === "watchTarget").map((x) => [x.action.key, x.action.target]));
    return `<section class="card watch"><div class="card-head"><h2>Prices you watch</h2><span class="faint small">TTC ${esc(S.snap.ttcRegion || "")}</span></div>${rows
      .map((w) => {
        const v = w.current;
        const link = safe(v?.ttcUrl);
        const target = targets.has(w.key) ? targets.get(w.key) : w.item?.target;
        const editing = ui.watchEdit === w.key;
        return `<div class="row w-row${w.alert ? " alert" : ""}"><div class="grow"><div class="name">${esc(w.item?.name)} <span class="faint">${esc(w.item?.label)}</span></div>
          ${w.alert ? `<div class="c-upd small">⚑ ${esc(w.alert)}</div>` : ""}
          <div class="faint small">Change ${pct(w.changePct)} · since added ${pct(w.sinceAddedPct)}${v?.dealUnder != null ? ` · deal under ${gold(v.dealUnder)}` : ""}${target != null ? ` · your target ${gold(target)}${targets.has(w.key) ? " (waiting for your PC)" : ""}` : ""}</div>
          ${!v ? `<div class="faint small">no longer in TTC's table</div>` : ""}
          ${editing ? `<form class="watch-target" data-form="watch-target" data-key="${esc(w.key)}"><input name="target" type="number" inputmode="numeric" min="0" placeholder="Alert at or below (gold)" value="${target ?? ""}"><button class="btn small primary" type="submit">Save</button><button class="btn small quiet" type="button" data-act="watch-edit" data-key="">Cancel</button></form>` : `<div class="row-btns small-btns"><button class="link small" type="button" data-act="watch-edit" data-key="${esc(w.key)}">${target != null ? "Change target" : "Set a target"}</button><button class="link small" type="button" data-act="watch-remove" data-key="${esc(w.key)}" data-name="${esc(w.item?.name)}">Stop watching</button></div>`}</div>
          <div class="right"><div class="num">${gold(w.fairNow)}</div>${link ? `<a class="small" href="${esc(link)}" target="_blank" rel="noopener noreferrer">TTC listings</a>` : ""}</div></div>`;
      })
      .join("")}${adds.map((x) => `<div class="row w-row"><div class="grow"><div class="name">${esc(x.action.name)}</div><div class="faint small">waiting for your PC to add it</div></div></div>`).join("")}${add}</section>`;
  }

  const VIEWS = { dues: renderDues, trade: renderTrade, knows: renderKnows, items: renderItems, chars: renderChars };
  const TITLES = { dues: "Guild dues", trade: "Trade", knows: "Knowledge", items: "Items", chars: "Characters" };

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
    S.tab = "chars";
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
    tellStars();
  }
  /** The widgets' and reminders' research defaults to the first starred character. */
  function tellStars() {
    if (APP) native("plugin:hireling|set_stars", { keys: store.get(STARS) || [] }).catch(() => {});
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
    ["timers", "Timers done", "Riding lessons for every character; research for the one your Timers widget shows (at first, your first starred character, or whoever researches most)"],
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
    delete S.built.chars;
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
    if (a === "du-edit") {
      const g = S.snap.dues.guilds[Number(t.dataset.i)];
      const k = duesKey(g);
      ui.duesEdit[k] = t.dataset.mode && ui.duesEdit[k] !== t.dataset.mode ? t.dataset.mode : null;
      redrawGuild(Number(t.dataset.i));
      return document.querySelector(`#v-dues form[data-i="${t.dataset.i}"] input`)?.focus();
    }
    if (a === "du-clear") {
      const g = S.snap.dues.guilds[Number(t.dataset.i)];
      ui.duesEdit[duesKey(g)] = null;
      await sendChange({ op: "setDuesRule", rule: { guild: g.guild, account: g.rule?.account ?? g.account ?? null, goal: 0, countPurchases: false, payInstead: null, paymentsTopUp: false, remindHours: 48 } }, `${g.guild}: remove the dues goal`);
      return redrawGuild(Number(t.dataset.i));
    }
    if (a === "du-unpay") {
      const g = S.snap.dues.guilds[Number(t.dataset.i)];
      const p = (g.payments || []).find((x) => x.id === t.dataset.id);
      await sendChange({ op: "removeDuesPayment", id: t.dataset.id }, `${g.guild}: remove the ${gp(p?.amount)} gold payment`);
      return redrawGuild(Number(t.dataset.i));
    }
    if (a === "pend-drop") {
      setPending(pending().filter((x) => x.id !== t.dataset.id));
      S.built.dues = S.built.trade = false;
      return showTab(S.tab, true);
    }
    if (a === "pend-retry") {
      const x = pending().find((y) => y.id === t.dataset.id);
      return x && sendChange(x.action, x.label, x);
    }
    if (a === "sales-acct") {
      ui.trade.acct = t.dataset.acct;
      for (const b of document.querySelectorAll('[data-act="sales-acct"]')) b.setAttribute("aria-pressed", String(b.dataset.acct === ui.trade.acct));
      salesChart(true);
      return salesList();
    }
    if (a === "sales-chart") {
      Object.assign(ui.trade, { chart: t.dataset.v, bar: null });
      return salesChart(true);
    }
    if (a === "sales-bar") {
      ui.trade.bar = Number(t.dataset.i);
      salesChart();
      return announce(document.querySelector("#schart .chart-cap")?.textContent || "");
    }
    if (a === "watch-edit") {
      ui.watchEdit = t.dataset.key || null;
      renderTrade($("v-trade"));
      return document.querySelector("#v-trade form.watch-target input")?.focus();
    }
    if (a === "watch-remove") {
      await sendChange({ op: "watchRemove", key: t.dataset.key }, `Stop watching ${t.dataset.name}`);
      return renderTrade($("v-trade"));
    }
    if (a === "star") {
      const st = starred();
      const k = t.dataset.key;
      if (st.has(k)) st.delete(k);
      else st.add(k);
      store.set(STARS, [...st]);
      tellStars();
      haptic("select");
      S.built.knows = S.built.items = false;
      renderChars($("v-chars"));
      // Keep the card in view: it moved to (or out of) the top.
      const star = document.querySelector(`#v-chars .star[data-key="${CSS.escape(k)}"]`);
      if (st.has(k)) star?.classList.add("pop");
      const card = star?.closest(".ch");
      card?.scrollIntoView({ block: "nearest" });
      return moveIn(card, [{ opacity: 0.4, transform: "scale(.98)" }, { opacity: 1, transform: "none" }], 260);
    }
    if (a === "item-kind" || a === "item-sub" || a === "item-clear") {
      const f = ui.items;
      if (a === "item-kind") Object.assign(f, { kind: t.dataset.v, sub: "" });
      else if (a === "item-sub") f.sub = t.dataset.v;
      else Object.assign(f, { kind: "", sub: "", where: "", qual: 0 });
      return renderItems($("v-items"));
    }
    if (a === "cat") {
      ui.knows.cat = t.dataset.cat;
      for (const b of document.querySelectorAll('[data-act="cat"]')) b.setAttribute("aria-pressed", String(b.dataset.cat === ui.knows.cat));
      return knowsList();
    }
  });

  document.addEventListener("submit", async (ev) => {
    const f = ev.target.closest("form[data-form]");
    if (!f) return;
    ev.preventDefault();
    const v = (n) => f.elements[n]?.value ?? "";
    const num = (n) => Math.max(0, Math.round(Number(v(n)) || 0));
    const kind = f.dataset.form;
    if (kind === "goal" || kind === "pay") {
      const i = Number(f.dataset.i);
      const g = S.snap.dues.guilds[i];
      if (kind === "goal") {
        const rule = { guild: g.guild, account: g.account || null, goal: num("goal"), countPurchases: f.elements.countPurchases.checked, payInstead: num("payInstead") || null, paymentsTopUp: f.elements.paymentsTopUp.checked, remindHours: Number(v("remindHours")) || 48 };
        if (!rule.goal && !rule.payInstead) return toast("Enter a weekly sales goal or a payment amount.");
        ui.duesEdit[duesKey(g)] = null;
        await sendChange({ op: "setDuesRule", rule }, `${g.guild}: dues goal ${rule.goal ? `${gp(rule.goal)} gold` : ""}${rule.payInstead ? `${rule.goal ? " or " : ""}pay ${gp(rule.payInstead)}` : ""}`);
      } else {
        const amount = num("amount");
        if (!amount) return toast("Enter how much you paid.");
        ui.duesEdit[duesKey(g)] = null;
        await sendChange({ op: "addDuesPayment", guild: g.guild, account: g.account || "", amount, kind: v("kind") === "deposit" ? "deposit" : "mail", note: v("note").trim() }, `${g.guild}: paid ${gp(amount)} gold`);
      }
      return redrawGuild(i);
    }
    if (kind === "watch-add") {
      const name = v("name").trim();
      if (!name) return;
      await sendChange({ op: "watchAdd", name }, `Watch ${name}`);
      return renderTrade($("v-trade"));
    }
    if (kind === "watch-target") {
      const key = f.dataset.key;
      const target = num("target") || null;
      ui.watchEdit = null;
      const w = (S.snap.watchlist || []).find((x) => x.key === key);
      await sendChange({ op: "watchTarget", key, target }, target ? `${w?.item?.name}: alert at ${gp(target)} or less` : `${w?.item?.name}: no price alert`);
      return renderTrade($("v-trade"));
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
    if (t.id === "sq") {
      ui.trade.q = t.value;
      return queue(salesList);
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
    const id = ev.target.id;
    if (id === "iwhere" || id === "iqual" || id === "isort") {
      const f = ui.items;
      if (id === "iwhere") f.where = ev.target.value;
      else if (id === "iqual") f.qual = Number(ev.target.value) || 0;
      else f.sort = ev.target.value;
      return itemsList();
    }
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

  // ---------- while a sheet is open, the page behind it stays put ----------
  // iOS scrolls the page under a modal dialog; stop that while one is open,
  // and let it go on close (before anything that then scrolls, like a search
  // result's jump).
  const lockPage = () => document.documentElement.classList.add("locked");
  function unlockPage() {
    if (!document.querySelector("dialog[open]")) document.documentElement.classList.remove("locked");
  }
  for (const d of document.querySelectorAll("dialog")) d.addEventListener("close", unlockPage);

  // Sheets: open at once (the CSS slides them in); close after they've slid
  // out. Opening one that's still closing just keeps it open.
  const closing = new Map();
  function openSheet(d) {
    if (closing.has(d)) {
      clearTimeout(closing.get(d));
      closing.delete(d);
      d.classList.remove("closing");
    }
    lockPage();
    if (d.open) return;
    if (d.showModal) d.showModal();
    else d.setAttribute("open", "");
  }
  function closeSheet(d) {
    if (closing.has(d)) return;
    const done = () => {
      closing.delete(d);
      d.classList.remove("closing");
      if (d.close) d.close();
      else d.removeAttribute("open");
      unlockPage();
    };
    if (still() || !d.hasAttribute("open")) return done();
    d.classList.add("closing");
    closing.set(d, setTimeout(done, d.classList.contains("find") ? 160 : 200));
  }

  // ---------- search across every page ----------
  // One box for characters, guilds, items, motifs/recipes/plans and sales: a
  // few of each, and a tap goes to it (or to the page with the search filled
  // in, for the rest).
  const find = $("find");
  const FIND_SHOW = 4;
  function findHtml(q) {
    const ws = words(q);
    if (!ws.length) return `<p class="faint empty">Type a character, a guild, an item, a motif or recipe, or something you sold.</p>`;
    const snap = S.snap;
    const has = (str) => matches(String(str || "").toLowerCase(), ws);
    const row = (kind, v, name, detail, cls = "") => `<button type="button" class="find-row" data-act="find-go" data-kind="${kind}" data-v="${esc(v)}"><span class="grow"><span class="name${cls}">${name}</span><span class="faint small">${detail}</span></span><span class="faint" aria-hidden="true">›</span></button>`;
    const section = (title, hits, draw, tab) =>
      hits.length
        ? `<h3 class="find-h">${title}<span>${hits.length > FIND_SHOW ? hits.length.toLocaleString() : ""}</span></h3>${hits.slice(0, FIND_SHOW).map(draw).join("")}${tab && hits.length > FIND_SHOW ? `<button class="link find-all" type="button" data-act="find-all" data-tab="${tab}">All ${hits.length.toLocaleString()} on ${TITLES[tab]}</button>` : ""}`
        : "";
    const chars = starsFirst((snap.characters?.characters || []).filter((c) => has(c.name)), (c) => starKey(c.name, c.account));
    const guilds = (snap.dues?.guilds || []).filter((g) => has(g.guild));
    const items = (snap.items || []).filter((i) => matches(i._s, ws));
    const knows = (snap.knowledge || []).filter((k) => matches(k._s, ws));
    const sales = (snap.sales || []).filter((x) => matches(x._s, ws));
    const out =
      section("Characters", chars, (c) => row("char", c.name, esc(c.name), esc([c.champion ? "CP" : c.level ? `Level ${c.level}` : "", c.class, c.account].filter(Boolean).join(" · ")))) +
      section("Guilds", guilds, (g) => row("guild", g.guildId ?? "", esc(g.guild), esc([g.account, (DUES_STATUS[g.status] || DUES_STATUS.noGoal)[1]].filter(Boolean).join(" · ")))) +
      section("Items", items, (i) => row("item", i.name, esc(i.name), `×${gp(i.total)} · ${esc((i.locations || []).map((l) => l.label).slice(0, 2).join(", "))}${(i.locations || []).length > 2 ? "…" : ""}`, ` q${i.quality || 1}`), "items") +
      section("Motifs, recipes and plans", knows, (k) => row("know", k.name, esc(k.name), esc(`${CAT_LABEL[k.category] || "Known"} · known by ${(k.knownBy || []).length} of ${(k.knownBy || []).length + (k.unknownBy || []).length}`)), "knows") +
      section("Sales", sales, (x) => row("sale", x.name, `${esc(x.name)}${x.quantity > 1 ? ` <span class="faint">×${gp(x.quantity)}</span>` : ""}`, esc(`${gp(x.price)} gold · ${fmtDay(x.time)} · ${x.guild}`)), "trade");
    return out || `<p class="faint empty">Nothing called that.</p>`;
  }
  function openFind() {
    if (!S.snap) return;
    $("fq").value = "";
    $("fres").innerHTML = findHtml("");
    openSheet(find);
    $("fq").focus();
  }
  const closeFind = () => closeSheet(find);
  /** Goes to a page (from its top, rebuilt when `rebuild`), and to a card on
      it (marked a moment) or, with `mark` false, just to that part of it. */
  function goTo(tab, card, rebuild, mark = true) {
    closeFind();
    if (rebuild) delete S.built[tab];
    if (S.tab !== tab) S.scroll[S.tab] = window.scrollY;
    S.scroll[tab] = 0;
    showTab(tab);
    window.scrollTo(0, 0);
    const el = card && card();
    if (el && mark) flash(el);
    else if (el) window.scrollTo(0, Math.max(0, window.scrollY + el.getBoundingClientRect().top - document.querySelector(".top").getBoundingClientRect().bottom - 12));
  }
  $("find-open").addEventListener("click", openFind);
  $("find-close").addEventListener("click", closeFind);
  $("fq").addEventListener("input", (ev) =>
    queue(() => {
      const el = $("fres");
      el.innerHTML = findHtml(ev.target.value);
      const n = el.querySelectorAll(".find-row").length;
      if (words(ev.target.value).length) announce(n ? `${plural(n, "result")} shown` : "Nothing found");
    })
  );
  $("fq").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") ev.target.blur(); // the keyboard's Search: put it away
  });
  find.addEventListener("click", (ev) => {
    const t = ev.target.closest("[data-act]");
    if (!t) return;
    const q = $("fq").value;
    if (t.dataset.act === "find-all") {
      const tab = t.dataset.tab;
      if (tab === "items") Object.assign(ui.items, { q, kind: "", sub: "", where: "", qual: 0 });
      if (tab === "knows") Object.assign(ui.knows, { q, cat: "", missing: false });
      if (tab === "trade") Object.assign(ui.trade, { q, acct: "" });
      return goTo(tab, tab === "trade" ? () => document.querySelector("#v-trade .list-head") : null, true, false);
    }
    if (t.dataset.act !== "find-go") return;
    const v = t.dataset.v;
    switch (t.dataset.kind) {
      case "char":
        return goTo("chars", () => [...document.querySelectorAll("#v-chars .ch[data-char]")].find((c) => c.dataset.char === v));
      case "guild":
        return goTo("dues", () => document.querySelector(`#v-dues [data-guild="${CSS.escape(v)}"]`));
      case "item":
        Object.assign(ui.items, { q: v, kind: "", sub: "", where: "", qual: 0 });
        return goTo("items", null, true);
      case "know":
        Object.assign(ui.knows, { q: v, cat: "", missing: false });
        return goTo("knows", null, true);
      case "sale":
        Object.assign(ui.trade, { q: v, acct: "" });
        return goTo("trade", () => document.querySelector("#v-trade .list-head"), true, false);
    }
  });

  // ---------- pull to refresh ----------
  // Pulling down from the top of the page fetches the copy again, like the
  // refresh button. The page follows your finger, less and less the further
  // you pull, and the arrow comes out from under the top bar into the gap it
  // leaves, turning as you go. Past PULL_AT letting go keeps the gap open,
  // the arrow spinning, until the copy is in; then the page slides back.
  const PULL_AT = 64; // how far the page has moved (not the finger)
  const PULL_REST = 56; // where it waits while the copy comes in
  const PULL_HOLD = 600; // and for at least this long (ms)
  const damp = (d) => (0.9 * d) / (1 + d / 260);
  const EASE = "cubic-bezier(.2, .8, .2, 1)";
  let pull = null;
  let pulled = 0;
  const ptr = $("ptr");
  const content = document.querySelector("main");
  const canPull = () => !!S.pairing && !S.busy && !ptr.classList.contains("spinning") && !document.querySelector("dialog[open]") && !document.documentElement.classList.contains("scanning") && window.scrollY <= 0;
  /** Move the page down `px` (0: back in place), with the arrow in the gap. */
  function pullTo(px, ms = 0) {
    pulled = px;
    const t = ms && !still() ? `transform ${ms}ms ${EASE}` : "none";
    content.style.transition = t;
    content.style.transform = px > 0 ? `translateY(${px.toFixed(1)}px)` : "";
    // From fully under the top bar at 0 to the middle of the gap at PULL_REST
    // and beyond; it turns with the pull and fades in over the first part.
    const hb = document.querySelector(".top").getBoundingClientRect().bottom;
    const y = px <= PULL_REST ? hb - 36 + (px * 46) / PULL_REST : hb + (px - 36) / 2;
    ptr.style.transition = ms && !still() ? `transform ${ms}ms ${EASE}, opacity ${ms}ms ${EASE}` : "none";
    ptr.style.transform = `translateY(${y.toFixed(1)}px) rotate(${Math.round(Math.min(px / PULL_AT, 1.4) * 270)}deg)`;
    ptr.style.opacity = Math.min(px / (PULL_AT * 0.6), 1).toFixed(3);
    if (px > 0) ptr.hidden = false;
  }
  /** Slide back and put the arrow away. */
  function pullBack() {
    pullTo(0, 320);
    setTimeout(() => {
      if (pulled > 0) return;
      ptr.hidden = true;
      ptr.classList.remove("armed", "spinning");
      content.style.transition = "";
    }, still() ? 0 : 330);
  }
  document.addEventListener("touchstart", (ev) => {
    pull = ev.touches.length === 1 && canPull() ? { y: ev.touches[0].clientY, armed: false } : null;
  }, { passive: true });
  // Not passive: while pulling, the page's own bounce mustn't move it too.
  document.addEventListener("touchmove", (ev) => {
    if (!pull) return;
    if (ev.touches.length !== 1 || window.scrollY > 0) {
      pull = null;
      return pullBack();
    }
    const d = ev.touches[0].clientY - pull.y;
    if (d <= 0) {
      if (pulled) pullTo(0);
      return; // scrolling up the page as usual
    }
    if (ev.cancelable) ev.preventDefault();
    const px = damp(d);
    const armed = px >= PULL_AT;
    if (armed && !pull.armed) haptic("light");
    pull.armed = armed;
    ptr.classList.toggle("armed", armed);
    pullTo(px);
  }, { passive: false });
  const pullEnd = async (go) => {
    if (!pull) return;
    go = go && pull.armed;
    pull = null;
    if (!go) return pullBack();
    // Hold the gap open with the arrow spinning, for at least PULL_HOLD so
    // you can see it's fetching (a quick fetch would otherwise just blink).
    ptr.classList.add("spinning");
    pullTo(PULL_REST, 260);
    await Promise.all([refresh(), new Promise((r) => setTimeout(r, PULL_HOLD))]);
    pullBack();
  };
  document.addEventListener("touchend", () => pullEnd(true), { passive: true });
  document.addEventListener("touchcancel", () => pullEnd(false), { passive: true });
  $("send-now").addEventListener("click", () => {
    closeAbout();
    sendChange({ op: "sendNow" }, "Send a fresh copy");
  });

  // The "more" sheet: about, copy link, forget this phone.
  const about = $("about");
  // The PCs that send here: every PC in Sync PCs shares this phone's pairing
  // (Hireling keeps it in the sync folder), so adding a PC is done there.
  const OS_NAME = { windows: "Windows", macos: "Mac", linux: "Linux" };
  function pcsHtml(s) {
    const add = `To add a PC, open Hireling on it → <b>Sync PCs</b> and choose the same folder. It starts sending here by itself.`;
    if (!s) return "";
    // Older Hireling doesn't say which PCs are in Sync PCs.
    if (!Array.isArray(s.pcs)) return `<p class="faint small hint">Every PC in Hireling's Sync PCs sends to this phone. ${add}</p>`;
    if (!s.pcs.length)
      return `<h3>Your PCs</h3><p class="faint small">Only ${esc(s.machineName || "your PC")} sends here. To have another PC send too, turn on <b>Sync PCs</b> in Hireling on both, with the same cloud folder.</p>`;
    const rows = s.pcs
      .map((p) => {
        const stale = !p.thisOne && Date.now() - p.lastSeenMs > 2 * 86400e3;
        const when = p.thisOne ? "made this copy" : `checked in ${since(p.lastSeenMs)}`;
        return `<div class="pc-row"><span><span class="name">${esc(p.name)}</span> <span class="faint small">${esc(OS_NAME[p.os] || p.os || "")}</span></span><span class="small ${stale ? "c-upd" : "faint"}">${esc(when)}</span></div>`;
      })
      .join("");
    const stale = s.pcs.filter((p) => !p.thisOne && Date.now() - p.lastSeenMs > 2 * 86400e3);
    const nudge = stale.length
      ? `<p class="small hint c-upd">${stale.map((p) => esc(p.name)).join(" and ")} ${stale.length === 1 ? "hasn't" : "haven't"} synced in a while, so ${stale.length === 1 ? "it isn't" : "they aren't"} sending here. Open Hireling there, and check its cloud drive is syncing.</p>`
      : "";
    return `<h3>Your PCs</h3>${rows}${nudge}<p class="faint small hint">Each sends here after you play on it. ${add}</p>`;
  }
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
    $("pcs").innerHTML = S.state === "example" || S.pairing ? pcsHtml(s) : "";
    $("copy-link").textContent = "Copy this phone's link";
    $("copy-link").disabled = !S.pairing;
    $("forget").disabled = !S.pairing;
    disarmForget();
    drawNotify();
    loadNotify().then(drawNotify);
    openSheet(about);
  });
  const closeAbout = () => closeSheet(about);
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
