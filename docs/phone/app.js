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

  // The app's web view ignores links that ask for a new window, so the app
  // opens them in the browser itself.
  if (APP)
    document.addEventListener("click", (ev) => {
      const a = ev.target.closest?.('a[target="_blank"]');
      if (!a) return;
      ev.preventDefault();
      native("plugin:hireling|open_link", { url: a.href }).catch(() => toast("Couldn't open the link"));
    });

  // ---------- helpers ----------
  const $ = (id) => document.getElementById(id);
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
  const gp = (n) => Math.round(n || 0).toLocaleString();
  const nowS = () => Date.now() / 1000;
  const plural = (n, one, many = one + "s") => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  const fmtDay = (secs) => new Date(secs * 1000).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  const fmtWhen = (secs) => new Date(secs * 1000).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  // Within the week, the day's name says it: short enough for one line.
  const fmtDayTime = (secs) => new Date(secs * 1000).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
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
  // A link in the address pairs a phone that isn't paired yet. One that names
  // a different pairing than the phone has waits for a yes (askLink): anyone
  // can make a link, and a tap on one must not swap your PC's copy for theirs.
  function takeLinkFromAddress() {
    if (!location.hash) return;
    const p = parseLink(location.hash);
    // The key must not stay in the address bar or the history.
    history.replaceState(null, "", location.pathname + location.search);
    if (!p) return;
    const old = pairing();
    if (old && (old.id !== p.id || old.key !== p.key)) S.linkWaiting = p;
    else savePairing(p);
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
  // Brotli copies (about a quarter smaller; "br\0" before them, inside the
  // encryption): Hireling sends them once this page says it can open them
  // (see tellPc).
  const CAN_BR = (() => {
    try {
      new DecompressionStream("brotli");
      return true;
    } catch (_) {
      return false;
    }
  })();
  const unpack = (bytes, how) => new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream(how))).text();
  async function openCopy(p, bytes) {
    if (bytes.length < 4 + 12 + 16 || bytes[0] !== 0x48 || bytes[1] !== 0x52 || bytes[2] !== 0x4c || bytes[3] !== 0x31) throw new CopyError("notCopy");
    let gz;
    try {
      const key = await crypto.subtle.importKey("raw", fromB64(p.key), "AES-GCM", false, ["decrypt"]);
      gz = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(4, 16), additionalData: new TextEncoder().encode(p.id) }, key, bytes.subarray(16));
    } catch (_) {
      throw new CopyError("badKey");
    }
    gz = new Uint8Array(gz);
    const br = gz[0] === 0x62 && gz[1] === 0x72 && gz[2] === 0;
    if (br && !CAN_BR) {
      tellPc(null, false);
      throw new CopyError("notCopy");
    }
    let json;
    try {
      json = JSON.parse(await unpack(br ? gz.subarray(3) : gz, br ? "brotli" : "gzip"));
    } catch (_) {
      throw new CopyError("notCopy");
    }
    if (!json || typeof json !== "object") throw new CopyError("notCopy");
    if (Number(json.v) > VERSION) throw new CopyError("newer");
    await useTexts(json);
    return json;
  }

  // ---------- collectible texts, kept on the phone ----------
  // What each collectible is and how to get it is game text that changes
  // only with patches, so the copy has it only when this phone doesn't have
  // that version (its key). It's kept here gzipped, and the PC is told which
  // version is kept (tellPc), so it can leave it out.
  const TEXTS = "hireling.phone.texts";
  const TOLD = "hireling.phone.told";
  let texts = null; // { key, data } in use
  let kept = null; // the key of what's in storage
  async function useTexts(snap) {
    const t = snap.texts;
    if (!t || !t.key) return;
    if (t.data) {
      texts = { key: t.key, data: t.data };
      if (kept !== t.key) {
        try {
          const gz = new Uint8Array(await new Response(new Blob([JSON.stringify(t.data)]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
          if (store.set(TEXTS, { key: t.key, gz: toB64(gz) })) kept = t.key;
        } catch (_) {}
      }
      return;
    }
    if (texts?.key !== t.key) {
      const k = store.get(TEXTS);
      if (k && k.key === t.key && typeof k.gz === "string") {
        try {
          texts = { key: k.key, data: JSON.parse(await unpack(fromB64(k.gz), "gzip")) };
          kept = k.key;
        } catch (_) {
          store.del(TEXTS);
        }
      }
    }
    if (texts?.key === t.key) t.data = texts.data;
  }
  /** Tell the PC what this phone has, when the copy (`snap`) says otherwise:
      once per copy. `snap` null: a copy that couldn't be opened. */
  async function tellPc(snap, br = CAN_BR) {
    const p = S.pairing;
    const relay = relayBase();
    if (!p || !relay || S.state === "example") return;
    if (kept === null) kept = store.get(TEXTS)?.key || null;
    const has = { texts: kept, brotli: br };
    if (snap) {
      const pc = snap.phoneHas;
      // A PC from before this: it wouldn't know the message.
      if (!pc || ((pc.texts || null) === has.texts && !!pc.brotli === has.brotli)) return;
    }
    const mark = `${p.id}|${snap ? snap.madeMs : "unopened"}|${has.texts}|${has.brotli}`;
    if (store.get(TOLD) === mark) return;
    try {
      const body = await sealChange(p, { id: newId(), op: "phoneHas", ...has });
      const res = await fetch(`${relay}/v1/s/${encodeURIComponent(p.id)}/inbox`, { method: "POST", body, headers: { "content-type": "application/octet-stream" }, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" });
      if (res.ok) store.set(TOLD, mark);
    } catch (_) {}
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
    knows: { q: "", cat: "", missing: false, mode: "known" },
    coll: { q: "", kind: "sets", started: false, acct: "", reward: "" }, // Knowledge → Collections
    collOpen: null, // { kind, ix }: a collectible or achievement category's page
    collPage: { q: "", show: "missing", notDone: false, reward: "" }, // its filters
    items: { q: "", kind: "", sub: "", where: "", qual: 0, sort: "name" },
    officer: {}, // guildId -> { open, week, q }
    duesEdit: {}, // "account|guild" -> "goal" | "pay"
    duesPrefill: {}, // "account|guild" -> the guild's own dues, filled into the goal form
    trade: { q: "", acct: "", chart: "weeks", bar: null },
    watchEdit: null, // the watch row whose target is being set
    char: null, // the character whose page is open (starKey), or the list
    bag: { key: null, q: "", kind: "", sub: "", sort: "name", hits: [] }, // what's in their bags
  };

  function setSnap(snap) {
    // Search strings once per copy, so typing stays quick on big lists.
    for (const k of snap.knowledge || []) k._s = String(k.name || "").toLowerCase();
    (snap.items || []).forEach((i, ix) => {
      i._ix = ix; // for its details sheet
      i._s = String(i.name || "").toLowerCase();
      if (!i.sub && GEAR_SUB[i.kind]) {
        i.sub = GEAR_SUB[i.kind](i._s);
        const also = gearAlso(i.kind, i._s);
        if (also) i.also = [also];
      }
    });
    for (const x of snap.sales || []) x._s = `${x.name || ""} ${x.guild || ""}`.toLowerCase();
    for (const c of snap.collections || []) {
      for (const x of c.sets || []) x._s = `${x.name || ""} ${x.group || ""} ${x.category || ""}`.toLowerCase();
      const td = snap.texts?.data || {};
      // Any collectible's icon by its name (for an achievement that gives it).
      const colIcon = {};
      for (const x of c.collectibles || []) {
        x._s = String(x.name || "").toLowerCase();
        // name -> [what it is, how to get it, its icon]
        const about = td.collectibles?.[x.name] || {};
        Object.defineProperty(x, "_about", { value: about, enumerable: false, configurable: true });
        for (const [n, v] of Object.entries(about)) if (v[2]) colIcon[n] ||= v[2];
      }
      // Dyes by name, for an achievement that gives one.
      const dyeBy = {};
      for (const d of c.dyes?.all || []) {
        d._s = `${d.name} ${d.hue || ""} ${d.from || ""}`.toLowerCase();
        dyeBy[d.name] ||= d;
      }
      Object.defineProperty(c, "_pics", { value: { colIcon, dyeBy, achIcon: td.achievements || {} }, enumerable: false, configurable: true });
      // Which achievement gives each collectible, by its name.
      const from = {};
      for (const x of c.achievements?.categories || []) {
        x._s = String(x.name || "").toLowerCase();
        for (const sec of x.subs || [])
          for (const a of sec.list || []) {
            a._s = `${a.name || ""} ${a.text || ""} ${rewardNames(a).join(" ")}`.toLowerCase();
            if (a.rewards?.collectible) from[a.rewards.collectible] ||= { a, where: sec.name && x.subs.length > 1 ? `${x.name} · ${sec.name}` : x.name };
          }
      }
      Object.defineProperty(c, "_from", { value: from, enumerable: false, configurable: true });
    }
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
        tellPc(snap);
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
        // Just paired: say so, once its first copy is in.
        if (S.justPaired) {
          S.justPaired = false;
          toast(`Paired with ${snap.machineName || "your PC"}`);
          haptic("success");
        }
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
    if (!p || !relay) return toast("Pair with your PC first.");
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
      title: "Pair with your PC",
      body: `<p class="faint">Your characters, dues, sales and items from Hireling.</p>
        <ol class="steps"><li><span>On your PC: Hireling → <b>Phone</b></span></li><li><span>${APP ? "Scan the QR code it shows." : "Scan its QR code with your camera."}</span></li></ol>`,
      scan: APP,
      paste: true,
      example: true,
    }),
    off: () => ({ title: "Not switched on yet", body: `<p>The phone service isn't switched on yet.</p><p class="faint">Hireling's relay for the phone page hasn't been set up. This page will work once it is; your pairing is kept.</p>` }),
    loading: () => ({ title: "", body: `<p class="faint">Fetching your copy…</p>` }),
    missing: () => ({ title: "Paired, nothing sent yet", body: `<p>Your PC hasn't sent anything here yet. Play a session, or press <b>Send now</b> in Hireling → Phone.</p><p class="faint">If you stopped sending to this phone in Hireling, pair it again: scan the code Hireling → Phone shows now.</p>`, retry: true, scan: APP, again: true, paste: true }),
    badKey: () => ({ title: "Pair again", body: `<p>This link's key doesn't match; scan the QR code again.</p><p class="faint">Hireling → Phone shows the current code. Pairing a new phone there makes a new key.</p>`, scan: APP, again: true, paste: true }),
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
      <img class="msg-logo" src="logo.svg" alt="">
      ${m.title ? `<h1>${esc(m.title)}</h1>` : ""}
      ${m.body}
      ${m.retry ? `<button class="btn primary" type="button" data-act="retry">Try again</button>` : ""}
      ${m.reload ? `<button class="btn primary" type="button" data-act="reload">Reload</button>` : ""}
      ${m.scan ? `<button class="btn${m.retry ? "" : " primary"} msg-main" type="button" data-act="scan">${m.again ? "Scan the QR code again" : "Scan the QR code"}</button><p class="faint small" id="scan-msg" role="status"></p>` : ""}
      ${m.example ? `<p class="example-row"><button class="link" type="button" data-act="example">See an example first</button></p>` : ""}
      ${m.paste ? pasteHtml(m.scan) : ""}
    </div>`;
  }
  // Pasting the link: the only way on the website; in the app it's the
  // fallback for when the camera can't be used, so it's folded away.
  function pasteHtml(folded) {
    const row = `<div class="paste-row"><input id="paste-link" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://…#…"${folded ? ` aria-label="The link from Hireling"` : ""}><button class="btn" type="button" data-act="paste">Use it</button></div><p class="faint small" id="paste-msg"></p>`;
    return folded
      ? `<details class="paste small-print"><summary>Paste a link instead</summary><p class="faint small">Hireling → Phone → Copy link, sent to this phone.</p>${row}</details>`
      : `<div class="paste"><label for="paste-link" class="faint">Or paste the link from Hireling</label>${row}</div>`;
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
    $("from").textContent = !showData ? "" : S.state === "example" ? "" : `From ${snap.machineName || "your PC"} · ${since(snap.madeMs)}`;
    const b = showData ? bannerText() : null;
    const banner = $("banner");
    banner.hidden = !b;
    if (b) {
      banner.className = `banner ${b[0]}`;
      banner.textContent = b[1];
      if (S.state === "example") banner.insertAdjacentHTML("beforeend", ` <button class="link" type="button" data-act="example-end">Pair with your PC</button>`);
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
    if (APP && S.state === "example") exampleTab.set(tab);
    $("page-title").textContent = pageTitle(tab);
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
  /** Put the tab bar's capsule behind the current tab (its icon and name),
      sliding there when `slide` (and it was already showing). */
  function placePill(slide) {
    const nav = $("tabs");
    const pill = $("tab-pill");
    const btn = nav?.querySelector('[aria-current="page"]');
    if (!pill || !btn || nav.hidden) return;
    // offsetLeft and friends: where the tab is laid out, whatever is moving.
    const inset = 4;
    const w = btn.offsetWidth;
    const h = btn.offsetHeight - inset * 2;
    if (!w || h <= 0) return;
    const to = `translate(${btn.offsetLeft}px, ${btn.offsetTop + inset}px)`;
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

  // ---------- the top bar ----------
  // The page's big title scrolls away with the page; once it's under the bar,
  // the bar shows the name (and turns to glass over what's scrolling by).
  function syncBar() {
    const top = $("top");
    const title = $("page-title");
    const bar = $("bar-title");
    if (bar.textContent !== title.textContent) bar.textContent = title.textContent;
    top.classList.toggle("scrolled", window.scrollY > 2);
    top.classList.toggle("titled", !title.hidden && title.getBoundingClientRect().bottom <= top.getBoundingClientRect().bottom + 4);
  }
  addEventListener("scroll", syncBar, { passive: true });
  addEventListener("resize", syncBar);
  new MutationObserver(syncBar).observe($("page-title"), { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });

  // ---------- very large text ----------
  // On iPhone the text follows the size chosen in Settings (style.css). When
  // that's well up, side-by-side things stack (html.big-type).
  // This font runs wide, so on iPhone it's set a touch under the phone's own
  // size (16 for the usual 17), and follows it from there.
  const IOS_TYPE = !!window.CSS?.supports?.("font", "-apple-system-body") && CSS.supports("-webkit-touch-callout", "none");
  const TYPE_SCALE = 16 / 17;
  function syncType() {
    const root = document.documentElement;
    if (IOS_TYPE) root.style.fontSize = "";
    const size = parseFloat(getComputedStyle(root).fontSize);
    if (IOS_TYPE && size) root.style.fontSize = `${(size * TYPE_SCALE).toFixed(2)}px`;
    root.classList.toggle("big-type", size >= 22);
  }
  syncType();
  addEventListener("resize", syncType);
  document.addEventListener("visibilitychange", syncType);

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
    // hireling://open?example=1(&tab=…): the example, on a phone that isn't
    // paired (never over your own data), as "See an example" does. For App
    // Review's notes, and the store's screenshots.
    if (q.get("example") === "1" && (!S.pairing || S.state === "example")) {
      if (S.state !== "example") await showExample();
      if (!q.get("tab")) return;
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
    if (char && ui.char) {
      ui.char = null;
      S.built.chars = false;
    }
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
    // Bar widths (and dye colours) go through the CSSOM: the page's CSP allows no inline styles.
    for (const e of root.querySelectorAll("[data-w]")) e.style.width = `${Math.max(0, Math.min(100, Number(e.dataset.w) || 0))}%`;
    for (const e of root.querySelectorAll("[data-rgb]")) if (/^[0-9a-f]{6}$/i.test(e.dataset.rgb)) e.style.backgroundColor = `#${e.dataset.rgb}`;
  };
  /** Rebuilds with `fn`, keeping each row of chips scrolled where it was
      (a row that's new, like another kind's sorts, starts from the left),
      and the picked chips in view. */
  function keepChips(root, fn) {
    const rows = () => [...root.querySelectorAll(".chips, .seg")];
    // A row is the same row again if it has the same label and the same chips.
    const key = (c) => `${c.getAttribute("aria-label") || ""}|${[...c.querySelectorAll("button")].map((b) => b.dataset.v ?? b.dataset.cat ?? b.dataset.name ?? b.textContent).join("|")}`;
    const was = new Map(rows().map((c) => [key(c), c.scrollLeft]));
    fn();
    const place = () => {
      for (const c of rows()) {
        const k = key(c);
        if (was.has(k) && c.scrollLeft !== was.get(k)) c.scrollLeft = was.get(k);
        const on = c.querySelector('[aria-pressed="true"]');
        if (!on) continue;
        const r = c.getBoundingClientRect();
        const b = on.getBoundingClientRect();
        if (b.left < r.left) c.scrollLeft -= r.left - b.left + 12;
        else if (b.right > r.right) c.scrollLeft += b.right - r.right + 12;
      }
    };
    place();
    // iPhones can drop a scroll set on a row that was only just made: again
    // once it's on screen.
    requestAnimationFrame(place);
  }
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

  // What the guild's own text seems to ask for (Hireling Companion saves its
  // message of the day and so on): shown with the words it came from, and
  // only ever filled into the form, for you to check and save.
  const duesAsk = (s) => [s.goal ? `${gp(s.goal)} gold in sales` : "", s.payInstead ? `${s.goal ? "or pay" : "pay"} ${gp(s.payInstead)}` : ""].filter(Boolean).join(", ") + " a week";
  // It's a short note (the words it came from cut to two lines; the whole
  // text is a tap away), and Dismiss puts it away until the guild says
  // something else.
  const SAYS_HIDDEN = "hireling.phone.duesSaysHidden";
  const saysSig = (s) => (s.none ? "none" : `${s.goal || 0}:${s.payInstead || 0}`);
  const saysHidden = (g) => !!g.suggested && (store.get(SAYS_HIDDEN) || {})[duesKey(g)] === saysSig(g.suggested);
  /** What the guild's text asks for, when that isn't what's set (or null). */
  function duesSuggestion(g) {
    const s = g.suggested;
    const rule = g.rule;
    if (!s || (s.none && rule)) return null;
    if (!s.none && rule && (rule.goal || 0) === s.goal && (rule.payInstead || 0) === (s.payInstead || 0)) return null;
    return s;
  }
  function duesSaysHtml(g, i) {
    const s = duesSuggestion(g);
    if (!s || saysHidden(g)) return "";
    const hide = `<button class="link" type="button" data-act="du-says-hide" data-i="${i}">Dismiss</button>`;
    const quote = `<p class="faint small says-q"><q>${esc(s.quote)}</q></p>`;
    if (s.none) return `<div class="says"><p>The guild's ${esc(s.from)} says there are <b>no dues</b>.</p>${quote}<div class="says-btns">${hide}</div></div>`;
    return `<div class="says"><p>The guild's ${esc(s.from)} reads as <b>${duesAsk(s)}</b>${g.rule ? ` <span class="faint">(not the goal you set)</span>` : ""}.</p>${quote}
      <div class="says-btns"><button class="btn small" type="button" data-act="du-use" data-i="${i}">Use this</button>${hide}</div></div>`;
  }
  const guildTexts = (a) => [["Message of the day", a.motd], ["Description", a.description], ["Guild finder message", a.recruitment]].filter(([, t]) => t);
  function duesAboutHtml(g, i) {
    const a = g.about;
    if (!a) return "";
    const facts = [a.trader ? `Trader: ${esc(a.trader)}` : "", a.members ? `${a.members.toLocaleString()} members` : "", a.rank ? `you're ${esc(a.rank)}` : ""].filter(Boolean).join(" · ");
    return (facts ? `<p class="faint small about-g">${facts}</p>` : "") + (guildTexts(a).length ? `<button class="g-says faint small" type="button" data-act="g-says" data-i="${i}">What the guild says</button>` : "");
  }
  // The guild's own words, in a sheet: they can run long.
  function openGuildSays(i) {
    const g = S.snap?.dues?.guilds?.[i];
    if (!g?.about) return;
    const s = duesSuggestion(g);
    const reads = s && !s.none ? `<div class="tip-part"><h3>Its dues</h3><p>That reads as <b>${duesAsk(s)}</b>.</p><button class="btn small" type="button" data-act="du-use" data-i="${i}">Use this</button></div>` : "";
    $("info-body").innerHTML = `<div class="tip"><div><h2 id="info-title">${esc(g.guild)}</h2><p class="faint small">What the guild says</p></div>
      ${guildTexts(g.about).map(([l, t]) => `<div class="tip-part"><h3>${l}</h3><p class="g-text">${esc(t)}</p></div>`).join("")}${reads}</div>${infoDone}`;
    openSheet($("info"));
  }

  function guildCardHtml(g, d) {
    const rule = g.rule;
    const [cls, label] = DUES_STATUS[g.status] || DUES_STATUS.noGoal;
    const goal = rule?.goal || 0;
    const pct = goal ? (g.counted / goal) * 100 : g.met ? 100 : 0;
    const alt = rule?.payInstead && !rule.paymentsTopUp ? rule.payInstead : 0;
    const lw = g.lastWeek;
    const counts = rule && (rule.countPurchases || rule.paymentsTopUp) ? ["sales", rule.countPurchases ? "purchases" : "", rule.paymentsTopUp ? "payments" : ""].filter(Boolean).join(" + ") : "";
    const progress = rule
      ? `<div class="bar"><div class="fill ${g.met ? "met" : g.status === "atRisk" ? "risk" : ""}" data-w="${pct}"></div></div>
         <p class="line du-line">${goal ? `<span><b>${gp(g.counted)}</b> of ${gp(goal)} gold</span>${!g.met && g.remaining ? ` <span><b>${gp(g.remaining)}</b> <span class="faint">to go</span></span>` : ""}` : `<span>Pay <b>${gp(alt)}</b> gold</span>`}</p>`
      : g.suggested && !g.suggested.none && !saysHidden(g)
        ? ""
        : `<p class="faint line">No weekly goal set for this guild. Set one to see your progress here.</p>`;
    const stale = !g.dataUntil || g.dataUntil < d.weekStart;
    const lwSub = lw?.met === true ? ` <span class="c-ok">✓ met</span>` : lw?.met === false ? ` <span class="c-bad">✗ not met</span>` : "";
    return `<section class="card" data-guild="${esc(g.guildId ?? "")}">
      <div class="card-head"><span class="dot ${cls}"></span><h2>${esc(g.guild)}</h2><span class="status c-${cls}">${label}</span></div>
      ${duesAboutHtml(g, d.guilds.indexOf(g))}
      ${progress}
      ${duesSaysHtml(g, d.guilds.indexOf(g))}
      <p class="du-facts">
        <span>Sold <b>${gp(g.sold)}</b>${g.soldCount ? ` (${plural(g.soldCount, "sale")})` : ""}</span>
        ${g.bought ? `<span>Bought <b>${gp(g.bought)}</b></span>` : ""}
        ${g.paid ? `<span>Paid <b>${gp(g.paid)}</b></span>` : ""}
        ${lw ? `<span>Last week <b>${gp(lw.counted)}</b>${lwSub}</span>` : ""}
        ${goal && alt ? `<span>or pay ${gp(alt)} instead</span>` : ""}
        ${counts ? `<span>Counts ${counts}</span>` : ""}
      </p>
      ${stale ? `<p class="faint note">Hireling hasn't seen any of this week's guild history yet${g.dataUntil ? ` (newest sale it knows of: ${esc(fmtDay(g.dataUntil))})` : ""}. The game saves it when you log out.</p>` : ""}
      ${duesEditHtml(g, d)}
      ${g.guildId != null && ui.officer[g.guildId]?.open ? officerHtml(g.guildId) : ""}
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
    const btns = `<div class="row-btns du-btns"><button class="btn small" type="button" data-act="du-edit" data-i="${i}" data-mode="goal" aria-pressed="${mode === "goal"}">${g.rule ? "Edit goal" : "Set a goal"}</button><button class="btn small" type="button" data-act="du-edit" data-i="${i}" data-mode="pay" aria-pressed="${mode === "pay"}">Log payment</button>${officerBtn(g.guildId)}</div>`;
    let form = "";
    if (mode === "goal") {
      const fresh = { goal: 0, countPurchases: false, payInstead: null, paymentsTopUp: false, remindHours: 48 };
      const pre = ui.duesPrefill[k];
      const r = pre ? { ...(g.rule || fresh), goal: pre.goal, payInstead: pre.payInstead || null, paymentsTopUp: false } : ruleWait ? ruleWait.action.rule : g.rule || fresh;
      form = `<form class="du-form" data-form="goal" data-i="${i}">${pre ? `<p class="faint small">Filled in from the guild's ${esc(pre.from)}. Check it, then Save.</p>` : ""}
        <label class="field"><span>Weekly sales goal</span><input name="goal" type="number" inputmode="numeric" min="0" step="1" value="${r.goal || ""}" placeholder="e.g. 50000"></label>
        <label class="toggle"><input type="checkbox" name="countPurchases" ${r.countPurchases ? "checked" : ""}><span>My guild trader purchases count</span></label>
        <label class="field"><span>Or pay instead (optional)</span><input name="payInstead" type="number" inputmode="numeric" min="0" step="1" value="${r.payInstead || ""}" placeholder="gold, deposited or mailed"></label>
        <label class="toggle"><input type="checkbox" name="paymentsTopUp" ${r.paymentsTopUp ? "checked" : ""}><span>Payments top up my sales</span></label>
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

  /** Opens a guild's members, beside the dues buttons on its card. */
  const officerBtn = (gid) => (gid != null && officerReports(gid).length && !ui.officer[gid]?.open ? `<button class="btn small" type="button" data-act="officer" data-gid="${gid}" aria-label="Guild members">Members</button>` : "");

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
      ? `<b>${met} of ${r.members.length}</b> met ${goal ? `the ${gp(goal)} gold goal` : "dues"}`
      : `${plural(r.members.length, "member")} sold or deposited`;
    return `<div class="officer" data-gid="${gid}">
      <div class="officer-head"><h3>Guild members</h3><button class="link" type="button" data-act="officer" data-gid="${gid}">Hide</button></div>
      <div class="seg" role="group" aria-label="Week">${seg}</div>
      ${freshHtml(r)}
      <p class="line">${summary}</p>
      <p class="faint small">${r.rule ? "" : "Set a goal in Hireling to see who's short. "}The guild sold ${gp(r.guildSold)} gold. Week of ${esc(fmtDay(r.weekStart))}. Members with no sales or deposits that week aren't in the game's history, so they aren't listed.</p>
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
        ? `<p class="lead">Week ends <b>${esc(fmtDayTime(d.weekEnd))}</b> <span class="faint">· ${esc(leftText(d.weekEnd - now))}</span></p>`
        : `<p class="lead">This copy's trader week ended ${esc(fmtWhen(d.weekEnd))}. <span class="faint">Hireling sends the new week after your next session.</span></p>`
      : "";
    const sub = `<p class="faint small">Sales as of your last logout${d.savedMs ? ` (${esc(since(d.savedMs))})` : ""}.</p>`;
    // How it's worked out, under the guilds: worth knowing once, not every visit.
    const foot = `<p class="faint small du-foot">The week ends when trader bids close${d.server ? ` on ${esc(d.server)}` : ""}. Sales come from the game's own guild history${d.mmFound ? " and Master Merchant" : ""}.</p>`;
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
        `<section class="card"><h2>No guild trading found</h2><p class="faint">Hireling reads your sales from the guild history the game saves on your PC. Log in, open a guild's store or history once, log out, and it shows up here after your next session.</p></section>`) +
      foot;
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

  // Motifs and recipes, or (from Hireling Companion) your collections.
  function knowsSwitch() {
    if (!(S.snap.collections || []).length) return "";
    const b = (m, l) => `<button type="button" data-act="knows-mode" data-v="${m}" aria-pressed="${ui.knows.mode === m}">${l}</button>`;
    return `<div class="seg ctl wide" role="group" aria-label="Show">${b("known", "Motifs &amp; recipes")}${b("coll", "Collections")}</div>`;
  }

  /** What kind it is, unless its name already says ("Praxis: …", "Crafting Motif 15: …"). */
  const kindTag = (i) => (String(i.name).includes(":") ? "" : `<span class="tag">${esc(catLabel(i.category))}</span>`);
  function renderKnows(el) {
    if (ui.knows.mode === "coll" && (S.snap.collections || []).length) return renderColl(el);
    const list = S.snap.knowledge || [];
    const k = ui.knows;
    const cats = [...new Set(list.map((i) => i.category))].filter(Boolean).sort((a, b) => (CAT_CHIP[a] ? 0 : 1) - (CAT_CHIP[b] ? 0 : 1) || a.localeCompare(b));
    if (k.cat && !cats.includes(k.cat)) k.cat = "";
    const chars = S.snap.knowledgeCharacters || [];
    const mine = crafters();
    const missLabel = mine.length === 1 ? `Only ones ${esc(mine[0])} doesn't know` : mine.length ? "Only ones one of your crafters doesn't know" : "Only ones someone doesn't know";
    el.innerHTML = `
      ${knowsSwitch()}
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
            ${kindTag(i)}</div>`;
          }
          return `<div class="row k-row"><div class="grow"><div class="name">${esc(i.name)}</div>
            <div class="who">${kb.length ? `<span class="faint">Known by</span> ${namesByAcct(kb)}` : `<span class="c-upd">No character knows this</span>`}</div>
            ${ub.length && kb.length ? `<div class="who"><span class="faint">Not known by</span> <span class="c-upd">${namesByAcct(ub)}</span></div>` : ""}
            ${!ub.length && kb.length ? `<div class="who faint">Every character knows this</div>` : ""}</div>
            ${kindTag(i)}</div>`;
        })
        .join("") +
      more(total, out.length);
  }

  // ---------- Knowledge → Collections ----------
  // Sets, collectibles, dyes and achievements, as Hireling Companion saved
  // them at your last /reloadui or logout (account-wide). A collectible or
  // achievement category opens as its own page (ui.collOpen), like a
  // character's.
  const COLL_KINDS = [["sets", "Item sets"], ["collectibles", "Collectibles"], ["dyes", "Dyes"], ["achievements", "Achievements"]];
  // What an achievement gives besides points.
  const REWARDS = [["", "All"], ["any", "With a reward"], ["title", "Titles"], ["collectible", "Collectibles"], ["dye", "Dyes"], ["item", "Items"]];
  const REWARD_LABEL = { title: "Title", collectible: "Collectible", dye: "Dye", item: "Item" };
  const rewardNames = (a) => Object.keys(REWARD_LABEL).map((k) => a.rewards?.[k]).filter(Boolean);
  // Icons come from UESP's copy of the game's icons (only when one shows).
  const ICONS = "https://esoicons.uesp.net";
  const iconUrl = (p) => `${ICONS}${p.startsWith("/") ? p : `/esoui/art/icons/${p}`}.png`;
  const pic = (p, cls = "ic") => (p ? `<img class="${cls}" src="${esc(iconUrl(p))}" alt="" loading="lazy" decoding="async">` : "");

  // ---------- big pictures of collectibles, from the UESP wiki ----------
  // The game's own icons are only 64px. The wiki has proper in-game pictures
  // of most collectibles under names we can work out ("ON-mount-<name>.jpg"),
  // filed under a folder named from the MD5 of the file name. Each kind has a
  // few names to try, in order; the first that loads replaces the icon.
  const WIKI = "https://images.uesp.net";
  const md5 = (text) => {
    const b = new TextEncoder().encode(text);
    const n = ((b.length + 8) >>> 6) + 1;
    const w = new Uint32Array(n * 16);
    for (let i = 0; i < b.length; i++) w[i >> 2] |= b[i] << ((i % 4) * 8);
    w[b.length >> 2] |= 0x80 << ((b.length % 4) * 8);
    w[n * 16 - 2] = b.length * 8;
    const K = [], R = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0;
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    for (let o = 0; o < w.length; o += 16) {
      let a = a0, bb = b0, c = c0, d = d0;
      for (let i = 0; i < 64; i++) {
        const r = i >> 4;
        const f = r === 0 ? (bb & c) | (~bb & d) : r === 1 ? (d & bb) | (~d & c) : r === 2 ? bb ^ c ^ d : c ^ (bb | ~d);
        const g = r === 0 ? i : r === 1 ? (5 * i + 1) % 16 : r === 2 ? (3 * i + 5) % 16 : (7 * i) % 16;
        const t = (a + f + K[i] + w[o + g]) | 0;
        const s = R[r * 4 + (i % 4)];
        a = d; d = c; c = bb;
        bb = (bb + ((t << s) | (t >>> (32 - s)))) | 0;
      }
      a0 = (a0 + a) | 0; b0 = (b0 + bb) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
    }
    return [a0, b0, c0, d0].map((v) => [0, 8, 16, 24].map((k) => ((v >>> k) & 255).toString(16).padStart(2, "0")).join("")).join("");
  };
  const wikiFile = (name) => {
    const f = name.replace(/ /g, "_");
    const h = md5(f);
    return `${WIKI}/${h[0]}/${h.slice(0, 2)}/${encodeURIComponent(f)}`;
  };
  const CARD = ["card-#.png", "crown store-#.jpg"];
  const SHOTS = {
    mount: ["mount-#.jpg"],
    pet: ["pet-#.jpg"],
    "non-combat pet": ["pet-#.jpg"],
    costume: ["costume-# (female).jpg", "costume-# (male).jpg", "costume-#.jpg", ...CARD],
    hat: ["hat-#.jpg", ...CARD],
    skin: CARD,
    polymorph: ["polymorph-#.jpg", ...CARD],
    memento: ["memento-#.jpg", ...CARD],
    hair: ["hairstyle-#.jpg", ...CARD],
    personality: ["personality-#.jpg", ...CARD],
    emote: ["emote-#.jpg", ...CARD],
    "body marking": ["body marking-#.jpg", ...CARD],
    "head marking": ["head marking-#.jpg", ...CARD],
    "major adornment": ["major adornment-#.jpg", ...CARD],
    "minor adornment": ["minor adornment-#.jpg", ...CARD],
    "facial hair / horns": ["facial hair-#.jpg", ...CARD],
    house: ["place-#.jpg", ...CARD],
    furnishing: ["furnishing-#.jpg", ...CARD],
    assistant: ["assistant-#.jpg", "furnishing-#.jpg", ...CARD],
    companion: ["npc-#.jpg"],
    "customized action": ["action-#.jpg", "activity-#.jpg", ...CARD],
    "skill style": ["skill style-#.jpg", ...CARD],
    "home storage": CARD,
  };
  // The wiki pictures to try for a collectible of this kind, best first.
  const shotsFor = (kind, name) => {
    const k = String(kind || "").toLowerCase();
    const tries = SHOTS[k] || SHOTS[k.replace(/s$/, "")] || [];
    return tries.map((t) => wikiFile(`ON-${t.replace("#", () => name)}`));
  };
  // A picture that waits to be opened: nothing loads until its row is.
  const shot = (urls) => (urls.length ? `<img class="shot" data-try="${esc(urls.join(" "))}" alt="">` : "");
  const swatch = (rgb, cls = "sw") => (rgb ? `<span class="${cls}" data-rgb="${esc(rgb)}" aria-hidden="true"></span>` : "");
  const hasReward = (a, r) => !r || (r === "any" ? !!a.rewards : !!a.rewards?.[r]);
  function collAccount() {
    const all = S.snap.collections || [];
    return all.find((c) => c.account === ui.coll.acct) || all[0];
  }
  const sum = (xs, k) => xs.reduce((n, x) => n + (Number(x[k]) || 0), 0);
  const pctOf = (got, total) => (total ? Math.floor((got / total) * 100) : 0);
  const fillBar = (got, total) => `<div class="bar thin"><div class="fill${got >= total && total ? " met" : ""}" data-w="${pctOf(got, total)}"></div></div>`;
  function collStat(v, l, got, total) {
    return `<div class="stat"><div class="stat-v">${esc(v)}</div><div class="stat-l">${esc(l)}</div>${fillBar(got, total)}</div>`;
  }
  const chipRow = (label, act, items, on) => `<div class="chips" role="group" aria-label="${esc(label)}">${items.map(([v, l]) => `<button type="button" data-act="${act}" data-v="${esc(v)}" aria-pressed="${on === v}">${esc(l)}</button>`).join("")}</div>`;
  // Only the reward kinds some achievement here has.
  function rewardChips(cats, act, on) {
    const has = new Set(cats.flatMap((c) => (c.subs || []).flatMap((s) => s.list.flatMap((a) => Object.keys(a.rewards || {}).filter((k) => REWARD_LABEL[k])))));
    const items = REWARDS.filter(([v]) => !v || v === "any" || has.has(v));
    return has.size ? chipRow("Reward", act, items, on) : "";
  }

  function renderColl(el) {
    if (ui.collOpen) return renderCollPage(el);
    const all = S.snap.collections || [];
    const c = collAccount();
    const f = ui.coll;
    const sets = c.sets || [];
    const cols = c.collectibles || [];
    const ach = c.achievements || {};
    const n = (x) => Number(x || 0).toLocaleString();
    const setGot = sum(sets, "got"), setTotal = sum(sets, "total");
    const colGot = sum(cols, "got"), colTotal = sum(cols, "total");
    const isAch = f.kind === "achievements";
    el.innerHTML = `
      ${knowsSwitch()}
      ${all.length > 1 ? chipRow("Account", "coll-acct", all.map((a) => [a.account, a.account]), c.account) : ""}
      <div class="stats coll-stats">
        ${collStat(`${n(setGot)} / ${n(setTotal)}`, "Set pieces", setGot, setTotal)}
        ${collStat(`${n(colGot)} / ${n(colTotal)}`, "Collectibles", colGot, colTotal)}
        ${collStat(`${n(c.dyes?.got)} / ${n(c.dyes?.total)}`, "Dyes", c.dyes?.got || 0, c.dyes?.total || 0)}
        ${collStat(`${n(ach.earned)} / ${n(ach.total)}`, "Achievement points", ach.earned || 0, ach.total || 0)}
      </div>
      <div class="coll-kinds">${chipRow("Collection", "coll-kind", COLL_KINDS, f.kind)}${isAch ? rewardChips(ach.categories || [], "coll-reward", f.reward) : ""}</div>
      <input class="search" type="search" id="cq" placeholder="Search ${isAch ? "achievements and rewards" : f.kind === "dyes" ? "dyes and colours" : esc((COLL_KINDS.find((x) => x[0] === f.kind) || COLL_KINDS[0])[1].toLowerCase())}" value="${esc(f.q)}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Search your collections">
      <label class="toggle"><input type="checkbox" id="cstarted" ${f.started ? "checked" : ""}><span>${isAch ? "Only ones not done" : f.kind === "dyes" ? "Only ones you don't have" : "Only ones you've started but not finished"}</span></label>
      <div class="list" id="clist"></div>
      <p class="faint small foot">${c.account ? `${esc(c.account)} · ` : ""}from Hireling Companion${c.savedAt ? `, saved ${esc(since(c.savedAt * 1000))}` : ""}.</p>`;
    setWidths(el);
    collList();
  }
  function collRow(name, sub, got, total, extra, open) {
    const act = open ? ` data-act="${open[2] || "coll-open"}" data-k="${open[0]}" data-ix="${open[1]}" role="button" tabindex="0"${open[2] ? ' aria-haspopup="dialog"' : ""}` : "";
    return `<div class="row c-row${open ? " i-row" : ""}"${act}><div class="grow"><div class="name">${esc(name)}</div>${sub ? `<div class="faint small">${esc(sub)}</div>` : ""}
      ${fillBar(got, total)}${extra || ""}</div>
      <span class="tag mono">${Number(got).toLocaleString()} / ${Number(total).toLocaleString()}</span>${open ? `<span class="chev" aria-hidden="true">›</span>` : ""}</div>`;
  }
  // "a, b, c and 4 more"
  const someOf = (xs, most = 6) => esc(xs.slice(0, most).join(", ")) + (xs.length > most ? ` <span class="faint">and ${xs.length - most} more</span>` : "");
  // A set's piece without the set's name, which its row already says:
  // "Abyssal Brace Cuirass" is "Cuirass", "Aegis Caller's Jack" is "Jack",
  // "Pauldrons of the Silver Rose" (Silver Rose Vigil) is "Pauldrons". The
  // set's words come off the front in the order the set has them, each once
  // ("Ice Furnace Ice Staff" keeps "Ice Staff"); failing that, an "of the
  // <set>" comes off the end. A piece named like its set stays whole.
  const SET_STOP = new Set(["of", "the"]);
  const setWord = (w) => w.toLowerCase().replace(/['’]s?$/, "");
  function pieceOf(name, set) {
    const ws = String(name).split(" ");
    const sw = String(set).split(" ").map(setWord).filter((w) => !SET_STOP.has(w));
    let k = 0;
    let lead = 0;
    for (let i = 0; i < ws.length; i++) {
      if (SET_STOP.has(ws[i].toLowerCase())) continue;
      const j = sw.indexOf(setWord(ws[i]), k);
      if (j < 0) break;
      k = j + 1;
      lead = i + 1;
    }
    if (lead === ws.length) return name;
    if (lead) return ws.slice(lead).join(" ");
    const of = ws.findIndex((w) => w.toLowerCase() === "of");
    if (of < 1) return name;
    k = 0;
    for (const w of ws.slice(of + 1)) {
      if (SET_STOP.has(w.toLowerCase())) continue;
      const j = sw.indexOf(setWord(w), k);
      if (j < 0) return name;
      k = j + 1;
    }
    return k ? ws.slice(0, of).join(" ") : name;
  }
  // What a piece is, from its (English) name: armor by slot, jewelry, or a
  // weapon, each with a small drawing. Anything else is "other".
  const PIECE_GLYPH = {
    head: "M5 13a7 7 0 0 1 14 0v6h-4.5v-5h-5v5H5zM12 6V3.5",
    shoulders: "M3.5 17c0-6 3.5-10 8.5-10s8.5 4 8.5 10zM7.5 17c0-3.2 1.8-5.5 4.5-5.5s4.5 2.3 4.5 5.5",
    chest: "M8.5 4 4 6.5l1.5 4L8 9.5V20h8V9.5l2.5 1 1.5-4L15.5 4a3.5 3.5 0 0 1-7 0z",
    hands: "M8.5 20v-4.5L6 12.3a1.5 1.5 0 0 1 2.3-1.9l.7.8V7a3 3 0 0 1 3-3h2.5a3 3 0 0 1 3 3v8.5L16.5 20zM8.5 16.5h8.8",
    waist: "M3 9.5h6.5v5H3zM14.5 9.5H21v5h-6.5zM9.5 7.5h5v9h-5zM12 11v2",
    legs: "M7 4h10l1 16h-4.2L12 9.5 10.2 20H6z",
    feet: "M9.5 4h5v8.5l5 3V20h-10zM9.5 16.5h10",
    neck: "M5.5 4.5c0 6 2.8 10 6.5 10s6.5-4 6.5-10M12 14.5l2.3 3-2.3 3-2.3-3z",
    ring: "M12 8.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM9.5 5.5 12 3l2.5 2.5-2.5 3z",
    dagger: "M12 3l2.2 3.5V13H9.8V6.5zM7.5 13h9M12 13v7",
    sword: "M20 4l-1 4.5-8.5 8.5-2.5-2.5L16.5 5zM6 12.5l5.5 5.5M8 16l-4 4",
    axe: "M9 3v18M9 7.5c3 0 5.5-1 7.5-3 2.5 3 2.5 8 0 11-2-2-4.5-3-7.5-3",
    hammer: "M6.5 4h11v6.5h-11zM12 10.5V21",
    bow: "M7 3c8 3 8 15 0 18M7 3v18M3.5 12H19M16 9l3 3-3 3",
    staff: "M5 20 14.8 8.2M17 3.5a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
    shield: "M12 3.5l7 2.5v5.5c0 4.5-3 7.5-7 9.5-4-2-7-5-7-9.5V6z",
    other: "M12 4l8 8-8 8-8-8z",
  };
  const PIECE_KINDS = [
    ["armor", "Armor", "armor", "armor", "chest"],
    ["weapon", "Weapons", "weapon", "weapons", "sword"],
    ["jewelry", "Jewelry", "jewelry", "jewelry", "ring"],
    ["other", "Other", "other", "other", "other"],
  ];
  // In the order the game lists them.
  const PIECE_WORDS = [
    ["armor", "head", "hat|helmet|helm|mask|visage|hood|cowl|crown"],
    ["armor", "shoulders", "epaulets|arm cops|pauldrons|shoulders|shoulder|mantle"],
    ["armor", "chest", "robe|jerkin|jack|cuirass|shirt"],
    ["armor", "hands", "gloves|bracers|gauntlets"],
    ["armor", "waist", "sash|belt|girdle"],
    ["armor", "legs", "breeches|guards|greaves"],
    ["armor", "feet", "shoes|boots|sabatons"],
    ["jewelry", "neck", "necklace|amulet|pendant|choker"],
    ["jewelry", "ring", "ring|band|signet"],
    ["weapon", "dagger", "dagger"],
    ["weapon", "axe", "axe"],
    ["weapon", "hammer", "mace"],
    ["weapon", "sword", "sword"],
    ["weapon", "axe", "battle axe"],
    ["weapon", "hammer", "maul"],
    ["weapon", "sword", "greatsword"],
    ["weapon", "bow", "bow"],
    ["weapon", "staff", "inferno staff"],
    ["weapon", "staff", "ice staff"],
    ["weapon", "staff", "lightning staff"],
    ["weapon", "staff", "restoration staff"],
    ["weapon", "staff", "staff"],
    ["weapon", "shield", "shield"],
  ];
  const PIECE_BY = new Map();
  PIECE_WORDS.forEach(([kind, glyph, names], at) => {
    for (const n of names.split("|")) PIECE_BY.set(n, { kind, glyph, at });
  });
  function pieceKind(name) {
    const ws = name.toLowerCase().split(" ");
    const n = ws.length;
    // Its last words say what it is ("Restoration Staff"); an older name says
    // it first ("Helm of the Night Mother").
    for (const k of [ws.slice(-2).join(" "), ws[n - 1], ws.slice(0, 2).join(" "), ws[0]]) if (PIECE_BY.has(k)) return PIECE_BY.get(k);
    return { kind: "other", glyph: "other", at: 99 };
  }
  const pieceGlyph = (g) => `<svg class="pg" viewBox="0 0 24 24" aria-hidden="true"><path d="${PIECE_GLYPH[g]}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  /** A set's missing pieces: each one's short name and what it is, armor
      first, in the game's order. */
  function piecesOf(x) {
    return (x.missing || [])
      .map((n, i) => ({ name: pieceOf(n, x.name), i, ...pieceKind(pieceOf(n, x.name)) }))
      .sort((a, b) => a.at - b.at || a.i - b.i);
  }
  const piecesBy = (ps) => PIECE_KINDS.map(([kind, title, one, many, glyph]) => ({ kind, title, one, many, glyph, list: ps.filter((p) => p.kind === kind) })).filter((g) => g.list.length);
  /** In a set's row: up to three pieces by name; more as how many of each
      kind (a drawing and a number, to stay on one line; the sheet names
      them). Names it can't place (another language) stay a list. */
  function missingLine(x) {
    const ps = piecesOf(x);
    const bit = (g, t) => `<span class="pc">${pieceGlyph(g)}${t}</span>`;
    const groups = piecesBy(ps);
    const bits =
      ps.length <= 3
        ? ps.map((p) => bit(p.glyph, esc(p.name))).join("")
        : groups.every((g) => g.kind === "other")
          ? someOf(ps.map((p) => p.name))
          : groups.map((g) => `<span class="pc" role="img" aria-label="${g.list.length.toLocaleString()} ${g.list.length === 1 ? g.one : g.many}">${pieceGlyph(g.glyph)}${g.list.length.toLocaleString()}</span>`).join("");
    return `<div class="who small miss"><span class="faint">Missing</span> ${bits}</div>`;
  }
  /** In a set's sheet: every missing piece with its drawing, under Armor,
      Weapons and Jewelry when there's more than one of those. */
  function missingPart(x) {
    const ps = piecesOf(x);
    if (!ps.length) return "";
    const groups = piecesBy(ps);
    const list = (g) => `<ul class="pieces">${g.list.map((p) => `<li><span class="pg-box">${pieceGlyph(p.glyph)}</span><span>${esc(p.name)}</span></li>`).join("")}</ul>`;
    return `<div class="tip-part"><h3>Missing <span class="faint">${ps.length.toLocaleString()}</span></h3>${groups.map((g) => `<div class="pkind">${groups.length > 1 ? `<div class="faint small">${g.title}</div>` : ""}${list(g)}</div>`).join("")}</div>`;
  }
  /** One achievement: done or not, what it asks, how far along, what it gives. */
  function achRow(a, where) {
    const pics = collAccount()?._pics || {};
    const prog = a.progress && !a.done ? `${fillBar(a.progress[0], a.progress[1])}<div class="faint small">${Number(a.progress[0]).toLocaleString()} / ${Number(a.progress[1]).toLocaleString()}</div>` : "";
    // Each reward with its picture: a collectible's or item's icon, a dye's colour.
    const look = { collectible: (v) => pic(pics.colIcon?.[v], "ic sm"), item: () => pic(a.rewards.itemIcon, "ic sm"), dye: (v) => swatch(pics.dyeBy?.[v]?.rgb) };
    const rw = a.rewards
      ? `<div class="rewards">${Object.keys(REWARD_LABEL)
          .filter((k) => a.rewards[k])
          .map((k) => `<span class="rw">${look[k] ? look[k](a.rewards[k]) : ""}<span class="faint">${REWARD_LABEL[k]}</span> ${esc(a.rewards[k])}</span>`)
          .join("")}</div>`
      : "";
    const icon = pics.achIcon?.[a.name];
    return `<div class="ach${a.done ? " done" : ""}">${icon ? `<span class="ach-ic">${pic(icon)}<span class="mark" role="img" aria-label="${a.done ? "Done" : "Not done"}">${a.done ? "✓" : ""}</span></span>` : `<span class="mark" role="img" aria-label="${a.done ? "Done" : "Not done"}">${a.done ? "✓" : ""}</span>`}
      <div class="grow"><div class="name">${esc(a.name)}</div>${where ? `<div class="faint small">${esc(where)}</div>` : ""}${a.text ? `<div class="faint small">${esc(a.text)}</div>` : ""}${prog}${rw}</div>
      <span class="tag mono">${Number(a.points || 0)}</span></div>`;
  }
  function collList() {
    const el = $("clist");
    if (!el) return;
    const c = collAccount();
    const f = ui.coll;
    const ws = words(f.q);
    const started = (got, total) => !f.started || (got > 0 && got < total);
    let rows = [];
    let unit = ["category", "categories"];
    if (f.kind === "sets") {
      unit = ["set", "sets"];
      const setBonuses = S.snap.texts?.data?.sets || {};
      rows = (c.sets || [])
        .map((x, ix) => ({ x, ix }))
        .filter(({ x }) => started(x.got, x.total) && (!ws.length || matches(x._s, ws) || (x.missing || []).some((m) => matches(m.toLowerCase(), ws))))
        .sort((a, b) => a.x.name.localeCompare(b.x.name))
        .map(({ x, ix }) => () =>
          collRow(x.name, [x.group, x.category].filter(Boolean).join(" · "), x.got, x.total, (x.missing || []).length && x.got ? missingLine(x) : "",
            // Tap a set for its bonuses and every piece you're missing.
            (setBonuses[String(x.id)] || []).length || (x.missing || []).length ? ["set", ix, "coll-info"] : null));
    } else if (f.kind === "collectibles") {
      const named = (xs) => (xs || []).filter((h) => matches(h.toLowerCase(), ws));
      rows = (c.collectibles || [])
        .map((x, ix) => ({ x, ix, hits: ws.length && !matches(x._s, ws) ? { have: named(x.have), missing: named(x.missing) } : null }))
        .filter(({ x, hits }) => started(x.got, x.total) && (!hits || hits.have.length || hits.missing.length))
        .map(({ x, ix, hits }) => () =>
          collRow(x.name, "", x.got, x.total,
            hits ? `${hits.have.length ? `<div class="who small"><span class="faint">You have</span> ${someOf(hits.have)}</div>` : ""}${hits.missing.length ? `<div class="who small"><span class="faint">Not yet</span> <span class="c-upd">${someOf(hits.missing)}</span></div>` : ""}` : "",
            (x.have || []).length + (x.missing || []).length ? ["collectibles", ix] : null));
    } else if (f.kind === "dyes") {
      // Every dye, its colour, and (one you don't have) the achievement that gives it.
      unit = ["dye", "dyes"];
      rows = (c.dyes?.all || [])
        .map((d, ix) => ({ d, ix }))
        .filter(({ d }) => (!f.started || !d.known) && (!ws.length || matches(d._s, ws)))
        .map(({ d, ix }) => () => {
          const line = `<span class="nm">${swatch(d.rgb, "sw lg")}<span><span class="name">${esc(d.name)}</span>${d.hue ? ` <span class="faint small">${esc(d.hue)}</span>` : ""}</span></span><span class="tag${d.known ? " ok" : ""}">${d.known ? "Have" : "Not yet"}</span>`;
          return d.from ? `<div class="dye i-row" data-act="coll-info" data-k="dye" data-ix="${ix}" role="button" tabindex="0" aria-haspopup="dialog">${line}<span class="chev" aria-hidden="true">›</span></div>` : `<div class="dye">${line}</div>`;
        });
    } else if (ws.length || f.reward) {
      // Searching, or a reward picked: the achievements themselves, from every category.
      unit = ["achievement", "achievements"];
      for (const cat of c.achievements?.categories || [])
        for (const sec of cat.subs || [])
          for (const a of sec.list)
            if ((!f.started || !a.done) && hasReward(a, f.reward) && (!ws.length || matches(a._s, ws))) rows.push(() => achRow(a, sec.name && cat.subs.length > 1 ? `${cat.name} · ${sec.name}` : cat.name));
    } else {
      rows = (c.achievements?.categories || [])
        .map((x, ix) => ({ x, ix }))
        .filter(({ x }) => !f.started || x.earned < x.total)
        .map(({ x, ix }) => () => collRow(x.name, "", x.earned, x.total, "", (x.subs || []).length ? ["achievements", ix] : null));
    }
    const head = `<p class="count faint small">${plural(rows.length, unit[0], unit[1])}</p>`;
    const most = f.kind === "dyes" ? 1000 : SHOW;
    el.innerHTML = rows.length ? head + rows.slice(0, most).map((r) => r()).join("") + more(rows.length, Math.min(rows.length, most)) : `<p class="faint empty">${ws.length ? "Nothing by that name." : f.kind === "dyes" && !(c.dyes?.all || []).length ? "Hireling Companion lists your dyes after your next /reloadui." : "Nothing here."}</p>`;
    setWidths(el);
  }

  // ---------- a set's, dye's or collectible's sheet ----------
  const infoDone = `<div class="sheet-actions end"><button class="btn primary" type="button" data-act="info-close">Done</button></div>`;
  /** A set: how far along, every piece you're missing, and its bonuses. */
  function setInfo(x) {
    const bonuses = (S.snap.texts?.data?.sets || {})[String(x.id)] || [];
    const line = (b) => `<li${b.perfected ? ' class="perf"' : ""}><b>(${gp(b.pieces)} ${b.pieces === 1 ? "item" : "items"})</b> ${esc(String(b.text || "").replace(/^\(\d+ items?\)\s*/i, ""))}</li>`;
    const where = [x.group, x.category].filter(Boolean).join(" · ");
    return `<div><h2 id="info-title">${esc(x.name)}</h2>${where ? `<p class="faint small">${esc(where)}</p>` : ""}</div>
      <div>${fillBar(x.got, x.total)}<p class="small"><b>${Number(x.got).toLocaleString()}</b> of ${Number(x.total).toLocaleString()} pieces collected</p></div>
      ${missingPart(x)}
      ${bonuses.length ? `<div class="tip-part"><h3>Set bonuses</h3><ul class="bonuses">${bonuses.map(line).join("")}</ul></div>` : ""}`;
  }
  /** A dye: its colour, and the achievement that gives it. */
  function dyeInfo(d) {
    let f = null;
    for (const cat of collAccount()?.achievements?.categories || [])
      for (const sec of cat.subs || []) for (const a of sec.list) if (!f && a.name === d.from) f = { a, where: sec.name && cat.subs.length > 1 ? `${cat.name} · ${sec.name}` : cat.name };
    return `<div class="dye-head">${swatch(d.rgb, "sw xl")}<div><h2 id="info-title">${esc(d.name)}</h2><p class="faint small">${d.hue ? `${esc(d.hue)} · ` : ""}${d.known ? "You have it" : "Not yet"}</p></div></div>
      ${f ? `<div class="tip-part"><h3>From an achievement</h3>${achRow(f.a, f.where)}</div>` : d.from ? `<div class="tip-part"><h3>From</h3><p>${esc(d.from)}</p></div>` : ""}`;
  }
  /** A collectible: its picture, what it is, how you get it, and (one you
      don't have yet) the achievement that gives it and how far along you are. */
  function colInfo(x, n) {
    const [desc, hint, icon] = (x._about || {})[n] || [];
    const got = (x.have || []).includes(n);
    const f = !got && (collAccount()._from || {})[n];
    const shots = shotsFor(x.name, n);
    return `${icon || shots.length ? `<p class="big-ic">${pic(icon, "ic lg")}${shot(shots)}</p>` : ""}
      <div><h2 id="info-title">${esc(n)}</h2><p class="faint small">${esc(x.name)} · ${got ? "You have it" : "Not yet"}</p></div>
      ${desc ? `<div class="tip-part"><p>${esc(desc)}</p></div>` : ""}
      ${hint ? `<div class="tip-part"><h3>How to get it</h3><p>${esc(hint)}</p></div>` : ""}
      ${f ? `<div class="tip-part"><h3>From an achievement</h3>${achRow(f.a, f.where)}</div>` : ""}`;
  }
  function openInfo(k, t) {
    const c = collAccount();
    const d = $("info");
    const html = k === "set" ? c?.sets?.[Number(t.dataset.ix)] && setInfo(c.sets[Number(t.dataset.ix)]) : k === "dye" ? c?.dyes?.all?.[Number(t.dataset.ix)] && dyeInfo(c.dyes.all[Number(t.dataset.ix)]) : collOpened() && colInfo(collOpened(), t.dataset.n);
    if (!html || !d) return;
    const body = $("info-body");
    body.innerHTML = `<div class="tip">${html}</div>${infoDone}`;
    setWidths(body);
    // Its big picture starts loading now, not before.
    const img = body.querySelector("img.shot:not([src])");
    if (img) nextShot(img);
    openSheet(d);
  }

  // A collectible or achievement category's own page.
  function collOpened() {
    const o = ui.collOpen;
    const c = collAccount();
    return o && (o.kind === "collectibles" ? c?.collectibles?.[o.ix] : c?.achievements?.categories?.[o.ix]);
  }
  function openColl(kind, ix) {
    S.scroll.collList = window.scrollY;
    ui.collOpen = { kind, ix: Number(ix) };
    // The reward picked on the list carries in.
    Object.assign(ui.collPage, { q: "", show: "missing", notDone: ui.coll.started, reward: ui.coll.reward || "" });
    const x = collOpened();
    if (!x) return void (ui.collOpen = null);
    if (kind === "collectibles" && !(x.missing || []).length) ui.collPage.show = "have";
    renderKnows($("v-knows"));
    window.scrollTo(0, 0);
    moveIn($("v-knows"), [{ opacity: 0, transform: "translateX(28px)" }, { opacity: 1, transform: "none" }], 260);
  }
  /** Back to the list, where you were on it. `slid`: the page already went. */
  function closeColl(slid) {
    ui.collOpen = null;
    renderKnows($("v-knows"));
    window.scrollTo(0, S.scroll.collList || 0);
    moveIn($("v-knows"), slid ? [{ opacity: 0.6 }, { opacity: 1 }] : [{ opacity: 0, transform: "translateX(-28px)" }, { opacity: 1, transform: "none" }], slid ? 160 : 260);
  }
  function renderCollPage(el) {
    const x = collOpened();
    if (!x) {
      ui.collOpen = null;
      return renderColl(el);
    }
    const p = ui.collPage;
    const isCol = ui.collOpen.kind === "collectibles";
    const got = isCol ? x.got : x.earned;
    const back = `<button class="back" type="button" data-act="coll-back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>${isCol ? "Collectibles" : "Achievements"}</button>`;
    const show = (k, l, n) => [k, `${l} · ${n.toLocaleString()}`];
    el.innerHTML = `${back}
      <section class="card cp-head"><h2>${esc(x.name)}</h2>
        <p class="faint small">${Number(got).toLocaleString()} of ${Number(x.total).toLocaleString()} ${isCol ? "collected" : "points"}</p>${fillBar(got, x.total)}</section>
      <div class="coll-kinds">${isCol ? chipRow("Show", "cp-show", [show("missing", "Not yet", (x.missing || []).length), show("have", "You have", (x.have || []).length)], p.show) : rewardChips([x], "cp-reward", p.reward)}</div>
      <input class="search" type="search" id="cpq" placeholder="Search ${esc(x.name)}" value="${esc(p.q)}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Search ${esc(x.name)}">
      ${isCol ? "" : `<label class="toggle"><input type="checkbox" id="cpnot" ${p.notDone ? "checked" : ""}><span>Only ones not done</span></label>`}
      <div id="cp-list" class="cp-list"></div>`;
    setWidths(el);
    collPageList();
  }
  function collPageList() {
    const el = $("cp-list");
    const x = collOpened();
    if (!el || !x) return;
    const p = ui.collPage;
    const ws = words(p.q);
    if (ui.collOpen.kind === "collectibles") {
      const about = x._about || {};
      const from = collAccount()._from || {};
      const got = p.show === "have";
      const names = ((got ? x.have : x.missing) || []).filter((n) => !ws.length || matches(`${n} ${about[n]?.[0] || ""} ${about[n]?.[1] || ""}`.toLowerCase(), ws));
      const most = 300;
      // Tap one for what it is, how you get it, and (if you don't have it yet)
      // the achievement that gives it and how far along you are.
      const one = (n) => {
        const [desc, hint, icon] = about[n] || [];
        const label = `<span class="nm">${pic(icon)}<span>${esc(n)}</span></span>`;
        return desc || hint || (!got && from[n]) || shotsFor(x.name, n).length
          ? `<li><div class="nm-row i-row" data-act="coll-info" data-k="col" data-n="${esc(n)}" role="button" tabindex="0" aria-haspopup="dialog">${label}<span class="chev" aria-hidden="true">›</span></div></li>`
          : `<li>${label}</li>`;
      };
      el.innerHTML = names.length
        ? `<p class="count faint small">${plural(names.length, "collectible")}</p><ul class="names${got ? "" : " not-yet"}">${names.slice(0, most).map(one).join("")}</ul>${more(names.length, Math.min(names.length, most))}`
        : `<p class="faint empty">${ws.length ? "Nothing by that name." : got ? "None yet." : "You have them all."}</p>`;
      setWidths(el);
      return;
    }
    let shown = 0;
    const html = (x.subs || [])
      .map((sec) => {
        const list = sec.list.filter((a) => (!p.notDone || !a.done) && hasReward(a, p.reward) && (!ws.length || matches(a._s, ws)));
        if (!list.length) return "";
        shown += list.length;
        const pts = sec.total ? `<span class="faint small mono">${Number(sec.earned || 0).toLocaleString()} / ${Number(sec.total).toLocaleString()}</span>` : "";
        return `<h3 class="cs-head"><span>${esc(sec.name)}</span>${pts}</h3>${list.map((a) => achRow(a)).join("")}`;
      })
      .join("");
    el.innerHTML = shown ? `<p class="count faint small">${plural(shown, "achievement")}</p>${html}` : `<p class="faint empty">${ws.length || p.reward ? "Nothing like that here." : "All done here."}</p>`;
    setWidths(el);
  }

  // ---------- Items ----------
  // Filters like the game's inventory tabs and craft bag (and addons such as
  // AdvancedFilters): the kind (Inventory Insight saves the game's own), then
  // the craft or sort within it (materials by craft, armor by weight, weapons
  // by type and so on, from the name, on your PC: crates/core/src/itemkind.rs),
  // where it is, its quality.
  const ITEM_KINDS = [["materials", "Materials"], ["consumables", "Consumables"], ["furnishings", "Furnishings"], ["armor", "Armor"], ["weapons", "Weapons"], ["jewelry", "Jewelry"], ["misc", "Misc"]];
  const ITEM_SUBS = {
    materials: [["blacksmithing", "Blacksmithing"], ["clothing", "Clothing"], ["woodworking", "Woodworking"], ["jewelry", "Jewelry"], ["alchemy", "Alchemy"], ["enchanting", "Enchanting"], ["provisioning", "Provisioning"], ["traits", "Traits"], ["furnishing", "Furnishing"], ["style", "Style & more"]],
    consumables: [["recipes", "Recipes & plans"], ["styles", "Motifs & style pages"], ["writs", "Writs"], ["potions", "Potions & poisons"], ["scripts", "Scripts"], ["scrolls", "Scrolls"], ["other", "Food, kits & more"]],
    // What can't be told from its name ("other") is under All.
    armor: [["light", "Light"], ["medium", "Medium"], ["heavy", "Heavy"], ["shields", "Shields"], ["monster", "Monster sets"], ["mythics", "Mythics"]],
    weapons: [["one-handed", "One-handed"], ["two-handed", "Two-handed"], ["bows", "Bows"], ["destruction", "Destruction staves"], ["restoration", "Restoration staves"], ["arena", "Arena weapons"]],
    jewelry: [["rings", "Rings"], ["necklaces", "Necklaces"], ["mythics", "Mythics"]],
    misc: [["maps", "Maps & surveys"], ["glyphs", "Glyphs"], ["soul gems", "Soul gems"], ["bait", "Bait"], ["siege", "Siege"], ["disguises", "Disguises"]],
  };
  // The sorts within armor, weapons, jewelry and misc, from the English name,
  // for a copy from a Hireling before 1.0.8 (which doesn't send them). The
  // same rules as crates/core/src/itemkind.rs; keep the two in step.
  const isWordAt = (n, i, len) => {
    const edge = (ch) => !ch || !/[\p{L}\p{N}']/u.test(ch);
    const after = n.startsWith("'s", i + len) ? i + len + 2 : i + len; // "Devyric's"
    return edge(n[i - 1]) && edge(n[after]);
  };
  const MONSTER_SETS = [
    "anthelmir's construct", "archdruid devyric", "balorgh", "baron thirsk", "baron zaudrus", "bloodspawn", "chokethorn",
    "colovian highlands general", "domihaus", "earthgore", "encratis's behemoth", "engine guardian", "euphotic gatekeeper",
    "glorgoloch the destroyer", "grothdarr", "grundwulf", "iceheart", "ilambris", "immolator charr", "infernal guardian", "jerall mountains warchief",
    "kargaeda", "kjalnar's nightmare", "kra'gh", "lady malygda", "lady thorn", "lord warden", "maarselok", "magma incarnate", "maw of the infernal",
    "mighty chudan", "molag kena", "mother ciannait", "nazaray", "nerien'eth", "nibenay bay battlereeve", "nightflame", "nunatak",
    "orpheon the tactician", "ozezan the inferno", "pirate skeleton", "prior thierric", "roksa the warped", "scourge harvester", "selene",
    "sellistrix", "sentinel of rkugamz", "shadowrend", "slimecraw", "spawn of mephala", "squall of retribution", "stone husk", "stonekeeper",
    "stormfist", "swarm mother", "symphony of blades", "the blind", "the troll king", "thurvokun", "tremorscale", "valkyn skoria", "velidreth",
    "vykosa", "zaan", "zoal the ever-wakeful",
  ];
  const MYTHICS = [
    "belharza's band", "bloodlord's embrace", "cryptcanon vestments", "death dealer's fete", "dov-rha sabatons", "esoteric environment greaves",
    "faun's lark cladding", "gaze of sithis", "harpooner's wading kilt", "huntsman's warmask", "lefthander's aegis belt", "mad god's dancing shoes",
    "malacath's band of brutality", "markyn ring of majesty", "monomyth reforged", "mora's whispers", "oakensoul ring", "pearls of ehlnofey",
    "rakkhat's voidmantle", "ring of the pale order", "ring of the wild hunt", "rourken steamguards", "sea-serpent's coil", "shapeshifter's chain",
    "snow treaders", "spaulder of ruin", "stormweaver's cavort", "syrabane's ward", "the saint and the seducer", "the shadow queen's cowl",
    "thrassian stranglers", "torc of tonal constancy", "torc of the last ayleid king", "velothi ur-mage's amulet",
  ];
  const hasWord = (n, w) => {
    for (let i = n.indexOf(w); i >= 0; i = n.indexOf(w, i + 1)) if (isWordAt(n, i, w.length)) return true;
    return false;
  };
  const anyWord = (n, ws) => ws.some((w) => hasWord(n, w));
  const GEAR_SUB = {
    weapons: (n) =>
      hasWord(n, "restoration staff") ? "restoration"
      : anyWord(n, ["ice staff", "inferno staff", "lightning staff", "flame staff", "frost staff", "shock staff"]) ? "destruction"
      : anyWord(n, ["greatsword", "battle axe", "maul", "warhammer"]) ? "two-handed"
      : anyWord(n, ["bow", "longbow"]) ? "bows"
      : anyWord(n, ["sword", "axe", "mace", "dagger"]) ? "one-handed"
      : "other",
    armor: (n) =>
      hasWord(n, "shield") ? "shields"
      : anyWord(n, ["robe", "robes", "jerkin", "shoes", "gloves", "hat", "breeches", "epaulets", "sash", "shirt", "mask"]) ? "light"
      : anyWord(n, ["jack", "boots", "bracers", "helmet", "guards", "arm cops", "belt", "guise"]) ? "medium"
      : anyWord(n, ["cuirass", "sabatons", "gauntlets", "helm", "greaves", "pauldron", "pauldrons", "girdle", "visage"]) ? "heavy"
      : "other",
    jewelry: (n) => (anyWord(n, ["ring", "band", "signet"]) ? "rings" : anyWord(n, ["necklace", "amulet", "collar", "talisman", "torc", "pendant"]) ? "necklaces" : "other"),
    misc: (n) =>
      n.includes(" survey:") || hasWord(n, "treasure map") ? "maps"
      : n.includes("glyph of") ? "glyphs"
      : anyWord(n, ["soul gem", "black gem"]) ? "soul gems"
      : n.endsWith(" bait") ? "bait"
      : anyWord(n, ["battering ram", "ballista", "trebuchet", "catapult", "flaming oil", "siege", "meatbag", "cold fire", "scattershot"]) ? "siege"
      : hasWord(n, "disguise") ? "disguises"
      : "other",
  };
  // A second sort a piece of gear comes under too (crates/core/src/itemkind.rs's also_of).
  const gearAlso = (kind, n) =>
    kind === "weapons" && ["the master's ", "the maelstrom's ", "blackrose ", "vateshran's "].some((p) => n.startsWith(p)) ? "arena"
    : (kind === "armor" || kind === "jewelry") && anyWord(n, MYTHICS) ? "mythics"
    : kind === "armor" && anyWord(n, MONSTER_SETS) && anyWord(n, ["mask", "guise", "visage", "helm", "helmet", "hat", "epaulets", "arm cops", "pauldron", "pauldrons"]) ? "monster" // a helm or shoulders
    : "";
  /** Whether an item comes under a sort: its own, or one it's also under. */
  const inSub = (i, s) => !s || i.sub === s || (i.also || []).includes(s);
  const WHERE = [["", "Anywhere"], ["chars", "On characters"], ["bank", "Bank"], ["craftbag", "Craft bag"], ["houses", "Houses"], ["guild", "Guild banks"]];
  const WHERE_KINDS = { chars: ["character", "worn", "companion"], bank: ["bank"], craftbag: ["craftbag"], houses: ["house", "vault"], guild: ["guild"] };
  const QUALS = [[0, "Quality"], [2, "Green+"], [3, "Blue+"], [4, "Purple+"], [5, "Gold only"]];
  const SORTS = [["name", "A to Z"], ["most", "Most first"], ["price", "Priciest first"]];
  // Prices are TTC's average for one, from your PC (Hireling 1.0.8 and
  // later, with TTC's price table there); without them, no price order.
  const hasPrices = () => (S.snap.items || []).some((i) => i.price != null);
  const sortSelect = (id, cur) => `<select id="${id}" aria-label="Order">${SORTS.filter(([v]) => v !== "price" || hasPrices()).map(([v, l]) => `<option value="${v}" ${cur === v ? "selected" : ""}>${l}</option>`).join("")}</select>`;
  /** Hits ({ i, n }) in the order picked: by name, how many, or price. */
  function sortHits(hits, sort) {
    const byName = (a, b) => a.i.name.localeCompare(b.i.name);
    const price = (h) => h.i.price ?? -1;
    return hits.sort(sort === "most" ? (a, b) => b.n - a.n || byName(a, b) : sort === "price" && hasPrices() ? (a, b) => price(b) - price(a) || byName(a, b) : byName);
  }
  /** An item's row: its name in its quality's colour, where it is (`locs`),
      how many, and TTC's price for one. */
  const itemRow = (i, n, locs) =>
    `<div class="row i-row" data-act="item-open" data-ix="${i._ix}" role="button" tabindex="0" aria-haspopup="dialog"><div class="grow"><div class="name q${Math.max(0, Math.min(6, Number(i.quality) || 0))}">${esc(i.name)}</div>${locs ? locsHtml(locs) : ""}</div>
      <div class="right"><div class="num">×${gp(n)}</div>${i.price != null ? `<div class="faint small num" title="TTC's average price for one">${gp(i.price)} ea</div>` : ""}</div></div>`;
  // ---------- an item's details, like its tooltip in the game ----------
  const QUALITY_NAMES = ["Trash", "Normal", "Fine", "Superior", "Epic", "Legendary", "Mythic"];
  const ALSO_NAMES = { arena: "Arena weapon", monster: "Monster set", mythics: "Mythic" };
  /** Without the game's colour codes (|cffffff … |r) and icons (|t…|t), which a few of its texts carry. */
  const plainText = (s) =>
    String(s ?? "")
      .replace(/\|c[0-9a-f]{6}/gi, "")
      .replace(/\|r/g, "")
      .replace(/\|t[^|]*currency_gold[^|]*\|t/gi, "gold")
      .replace(/\|t[^|]*\|t/g, "")
      .trim();
  /** Tamriel Trade Centre's listings for this item, cheapest first. */
  function ttcSearch(i) {
    const host = /^eu$/i.test(S.snap.ttcRegion || "") ? "eu" : "us";
    const q = Number(i.quality);
    return `https://${host}.tamrieltradecentre.com/pc/Trade/SearchResult?ItemNamePattern=${encodeURIComponent(i.name || "").replace(/%20/g, "+")}${q >= 1 ? `&ItemQualityID=${q - 1}` : ""}&SortBy=Price&Order=asc`;
  }
  /** The sheet for one item: what the copy says it is (with Hireling
      Companion, what the game's tooltip says), where you have it, and its price. */
  function itemSheet(i) {
    const f = i.facts || {};
    const q = Math.max(0, Math.min(6, Number(i.quality) || 0));
    const label = (list, k) => (list || []).find(([x]) => x === k)?.[1];
    const what = [QUALITY_NAMES[q], label(ITEM_KINDS, i.kind), label(ITEM_SUBS[i.kind], i.sub), f.equipName].filter(Boolean);
    const tags = (i.also || []).map((a) => ALSO_NAMES[a]).filter(Boolean);
    const stats = [
      f.armorRating ? ["Armor", gp(f.armorRating)] : null,
      f.weaponPower ? ["Damage", gp(f.weaponPower)] : null,
      f.level ? ["Level", gp(f.level)] : null,
      f.cp ? ["Champion", `CP ${gp(f.cp)}`] : null,
    ].filter(Boolean);
    const part = (head, text) => (head || text ? `<div class="tip-part">${head ? `<h3>${esc(plainText(head))}</h3>` : ""}${text ? `<p>${esc(plainText(text))}</p>` : ""}</div>` : "");
    const bonus = (b) => {
      const text = plainText(b.text).replace(/^\(\d+ items?\)\s*/i, "");
      return `<li${b.perfected ? ' class="perf"' : ""}><b>(${gp(b.pieces)} ${b.pieces === 1 ? "item" : "items"})</b> ${esc(text)}</li>`;
    };
    const set = f.setName
      ? `<div class="tip-part"><h3>${esc(plainText(f.setName))}${f.setPieces ? ` <span class="faint">· ${gp(f.setPieces)} pieces</span>` : ""}</h3>${(f.setBonuses || []).length ? `<ul class="bonuses">${f.setBonuses.map(bonus).join("")}</ul>` : ""}</div>`
      : "";
    const marks = [f.style ? `${f.style} style` : "", f.crafted ? "Crafted" : "", f.bound ? "Bound" : "", f.stolen ? "Stolen" : ""].filter(Boolean);
    const each = i.price != null ? i.price : null;
    const total = i.total || (i.locations || []).reduce((n, l) => n + (l.count || 0), 0);
    return `<div class="tip">
        <div><h2 id="item-title" class="name q${q}">${esc(i.name)}</h2><div class="faint small">${esc(what.join(" · "))}</div></div>
        ${tags.length ? `<div class="tip-tags">${tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>` : ""}
        ${stats.length ? `<dl class="facts tip-stats${stats.length > 2 ? " three" : ""}">${stats.map(([k, v]) => `<div><dt>${k}</dt><dd class="num">${esc(v)}</dd></div>`).join("")}</dl>` : ""}
        ${f.traitName ? part(`Trait: ${f.traitName}`, f.traitText) : ""}
        ${f.enchant || f.enchantText ? part(f.enchant, f.enchantText) : ""}
        ${f.onUse || f.onUseText ? part(f.onUse, f.onUseText) : ""}
        ${set}
        ${f.flavor ? `<p class="tip-flavor">${esc(plainText(f.flavor))}</p>` : ""}
        ${marks.length ? `<div class="faint small">${esc(marks.join(" · "))}</div>` : ""}
      </div>
      <div class="tip-have"><h3>You have <span class="num">×${gp(total)}</span></h3>${locsHtml(i.locations || [])}</div>
      ${
        each != null
          ? `<dl class="facts money"><div><dt>TTC average, each</dt><dd class="num">${gp(each)}</dd></div><div><dt>All ${gp(total)}</dt><dd class="num">${gp(each * total)}</dd></div></dl>`
          : ""
      }
      <div class="sheet-actions"><a class="btn" href="${esc(ttcSearch(i))}" target="_blank" rel="noopener noreferrer">TTC listings</a><button class="btn primary" type="button" data-act="item-close">Done</button></div>`;
  }
  function openItem(ix) {
    const i = (S.snap.items || [])[Number(ix)];
    const d = $("item");
    if (!i || !d) return;
    $("item-body").innerHTML = itemSheet(i);
    openSheet(d);
  }
  /** The kind chips (the kinds in `list`), and the sorts within the one picked. */
  function kindChips(list, f, act) {
    const kinds = new Set(list.map((i) => i.kind).filter(Boolean));
    const chip = (a, val, label, on) => `<button type="button" data-act="${a}" data-v="${esc(val)}" aria-pressed="${on}">${esc(label)}</button>`;
    const kindRow = kinds.size ? `<div class="chips" role="group" aria-label="Kind">${chip(`${act}-kind`, "", "All", !f.kind)}${ITEM_KINDS.filter(([k]) => kinds.has(k)).map(([k, l]) => chip(`${act}-kind`, k, l, f.kind === k)).join("")}</div>` : "";
    const subsHere = new Set(list.filter((i) => i.kind === f.kind).flatMap((i) => [i.sub, ...(i.also || [])]).filter(Boolean));
    const subs = (ITEM_SUBS[f.kind] || []).filter(([k]) => subsHere.has(k));
    const subRow = subs.length > 1 ? `<div class="chips sub" role="group" aria-label="Sort of ${esc(f.kind)}">${chip(`${act}-sub`, "", "All", !f.sub)}${subs.map(([k, l]) => chip(`${act}-sub`, k, l, f.sub === k)).join("")}</div>` : "";
    return kindRow + subRow;
  }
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
    const sortSel = sortSelect("isort", f.sort);
    el.innerHTML = `
      <input class="search" type="search" id="iq" placeholder="Search everything you own" value="${esc(f.q)}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Search everything you own">
      ${kindChips(list, f, "item")}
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
      if (!inSub(i, f.sub)) continue;
      if (f.qual && (Number(i.quality) || 0) < f.qual) continue;
      const locs = f.where ? (i.locations || []).filter(whereHas) : i.locations || [];
      if (!locs.length) continue;
      hits.push({ i, locs, n: f.where ? locs.reduce((n, l) => n + (l.count || 0), 0) : i.total });
    }
    sortHits(hits, f.sort);
    const head = `<p class="count faint small">${filtered ? plural(hits.length, "item") : `${list.length.toLocaleString()} different items`}${filtered && hits.length ? ` · ${gp(hits.reduce((n, h) => n + h.n, 0))} in all` : ""}</p>`;
    if (!hits.length) {
      el.innerHTML = head + `<p class="faint empty">${ws.length ? "You don't have anything called that" : "Nothing like that"}${f.kind || f.where || f.qual ? ` with these filters. <button class="link" type="button" data-act="item-clear">Clear the filters</button>` : "."}</p>`;
      return;
    }
    el.innerHTML =
      head +
      hits
        .slice(0, SHOW)
        .map(({ i, locs, n }) => itemRow(i, n, locs))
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
    // `full`: each skill as "40/60" (on a character's page).
    const riding = (c, full) => {
      const m = c.riding;
      if (!m) return `<span class="faint">–</span>`;
      const stats = [["Speed", m.speed], ["Stamina", m.stamina], ["Carry", m.carry]].map(([l, v]) => `${l} ${full ? (v ?? "?") : (v ?? "?").split("/")[0]}`).join(" · ");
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
    const pipsHtml = (x, k) => Array.from({ length: Math.min(x.slots || 0, 3) }, (_, i) => `<i class="pip${i < k.busy ? " on" : ""}"></i>`).join("");
    const craftWhat = (c, x, k, all) => {
      const where = (x.itemsWhere || []).map((o) => place(o, c.name));
      return k.ready
        ? `<b class="c-upd">${k.ready} to start</b>${where.length ? ` <span class="faint small">in ${esc(andList(all ? where : few(where)))}</span>` : ""}`
        : k.learned
          ? `<span class="c-ok">all learned</span>`
          : k.toStart
            ? `<span class="faint">${k.toStart} free, no items</span>`
            : k.next
              ? `<span class="faint">next done in ${esc(inTime(k.next - now))}</span>`
              : `<span class="faint">–</span>`;
    };
    const crafts = (c) =>
      `<div class="crafts">${c.researchCrafts
        .map((x) => {
          const k = craftAt(x, now);
          return `<span class="cr-name">${esc(CRAFT_SHORT[x.craft] || x.craft)}</span><span class="pips">${pipsHtml(x, k)}</span><span class="cr-what">${craftWhat(c, x, k)}</span>`;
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
    const open = ui.char && chars.find((c) => starKey(c.name, c.account) === ui.char);
    if (!open) ui.char = null;
    if (open) {
      el.innerHTML = charPage(open, { now, stars, riding, research, bags, sp, frac, pipsHtml, craftWhat });
      bagList();
      return setWidths(el);
    }
    let inStarred = false;
    const card = (c) => {
        const what = [c.level ? (c.champion ? "CP" : `Level ${c.level}`) : "", c.class || "", c.race ? `· ${c.race}` : "", c.alliance ? `· ${c.alliance.split(" ").map((w) => w[0]).join("")}` : ""].filter(Boolean).join(" ");
        const shards = frac(c.skyshards);
        return `<section class="card ch" data-char="${esc(c.name)}" data-key="${esc(starKey(c.name, c.account))}">
          <div class="card-head ch-head"><button class="star" type="button" data-act="star" data-key="${esc(starKey(c.name, c.account))}" aria-pressed="${stars.has(starKey(c.name, c.account))}" aria-label="${stars.has(starKey(c.name, c.account)) ? "Unstar" : "Star"} ${esc(c.name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.2 2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-2.9-5.4 2.9 1.1-6-4.5-4.2 6.1-.8z" stroke-linejoin="round"/></svg></button><div class="grow"><h2>${esc(c.name)}</h2><div class="faint small">${esc(what)}${inStarred && multi && c.account ? ` · ${esc(c.account)}` : ""}</div></div>${c.gold != null ? `<div class="right"><div class="num big">${gp(c.gold)}</div><div class="faint small">gold</div></div>` : ""}<button class="ch-go" type="button" data-act="char-open" data-key="${esc(starKey(c.name, c.account))}" aria-label="Open ${esc(c.name)}'s page"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div>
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

  // ---------- one character's page ----------
  // Tapping a character's card opens everything about them: the card's facts
  // in full, each craft's research line by line, what they know, and what
  // they wear and carry. Back (or a swipe from the left edge) returns to the
  // list where you left it.
  const pageTitle = (tab) => (tab === "chars" && ui.char ? ui.char.slice(ui.char.indexOf("|") + 1) : TITLES[tab] || "");
  /** Where a location is on this character: "worn", "bags" or null. */
  function onChar(l, c) {
    if (l.account && c.account && l.account !== c.account) return null;
    if (l.kind === "worn" && (l.label === `${c.name} (worn)` || l.label === c.name)) return "worn";
    if (l.kind === "character" && l.label === c.name) return "bags";
    return null;
  }
  function charPage(c, h) {
    const { now, stars, riding, research, bags, sp, frac, pipsHtml, craftWhat } = h;
    const key = starKey(c.name, c.account);
    const back = `<button class="back" type="button" data-act="char-back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>Characters</button>`;
    const who = [c.champion ? "Champion" : c.level ? `Level ${c.level}` : "", c.class, c.race].filter(Boolean).join(" · ");
    const where = [c.alliance, c.account, c.server].filter(Boolean).join(" · ");
    const money = [["Gold", c.gold], ["Alliance points", c.alliancePoints], ["Tel Var", c.telVar], ["Writ vouchers", c.writVouchers]].filter(([, v]) => v != null);
    const head = `<section class="card ch-page" data-char="${esc(c.name)}">
        <div class="card-head ch-head"><button class="star" type="button" data-act="star" data-key="${esc(key)}" aria-pressed="${stars.has(key)}" aria-label="${stars.has(key) ? "Unstar" : "Star"} ${esc(c.name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.2 2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-2.9-5.4 2.9 1.1-6-4.5-4.2 6.1-.8z" stroke-linejoin="round"/></svg></button>
          <div class="grow">${who ? `<div>${esc(who)}</div>` : ""}${where ? `<div class="faint small">${esc(where)}</div>` : ""}</div>
</div>
        ${money.length ? `<dl class="facts${money.length === 3 ? " three" : ""} money">${money.map(([l, v]) => `<div><dt>${l}</dt><dd class="num">${gp(v)}</dd></div>`).join("")}</dl>` : ""}
      </section>`;
    const shards = frac(c.skyshards);
    const facts = `<section class="card"><h2>Skills and riding</h2><dl class="facts">
        <div><dt>Bags</dt><dd>${bags(c)}</dd></div>
        <div><dt>Skill points</dt><dd>${sp(c)}${shards ? `<div class="faint small">${esc(shards[0])} of ${esc(shards[1])} skyshards</div>` : ""}</dd></div>
        <div class="wide"><dt>Riding</dt><dd>${riding(c, true)}</dd></div>
      </dl></section>`;
    // Research, a craft at a time: traits known, the slots, each one running.
    const rc = c.researchCrafts || [];
    const resCard = rc.length
      ? `<section class="card"><h2>Research</h2>${rc
          .map((x) => {
            const k = craftAt(x, now);
            const pct = x.total ? ((x.known || 0) / x.total) * 100 : 0;
            const run = (x.running || []).map((r) => r.endsAt).sort((a, b) => a - b);
            const runs = run.length ? `<div class="faint small">${run.map((t) => (t > now ? `done in ${esc(inTime(t - now))}` : `<span class="c-upd">finished</span>`)).join(" · ")}</div>` : "";
            return `<div class="rs"><div class="rs-top"><b>${esc(x.craft)}</b><span class="pips">${pipsHtml(x, k)}</span><span class="grow"></span>${x.total ? `<span class="faint small">${gp(x.known || 0)} of ${gp(x.total)} traits</span>` : ""}</div>
              ${x.total ? `<div class="bar thin"><div class="fill${k.learned ? " met" : ""}" data-w="${pct}"></div></div>` : ""}
              <div class="small">${craftWhat(c, x, k, true)}</div>${runs}</div>`;
          })
          .join("")}</section>`
      : `<section class="card"><h2>Research</h2>${research(c)}</section>`;
    // What they know (Character Knowledge), and a way to what they don't.
    const kc = (S.snap.knowledgeCharacters || []).find((k) => k.name === c.name && (!k.account || !c.account || k.account === c.account));
    const known = kc && kc.known ? [["recipes", "Recipes"], ["plans", "Furnishing plans"], ["motifs", "Motifs"]].filter(([k]) => kc.known[k] != null) : [];
    const knowsCard = known.length
      ? `<section class="card"><h2>Knows</h2><dl class="facts three">${known.map(([k, l]) => `<div><dt>${l}</dt><dd class="num">${gp(kc.known[k])}</dd></div>`).join("")}</dl>
          ${(S.snap.knowledge || []).length ? `<button class="link" type="button" data-act="char-knows" data-name="${esc(c.name)}">What ${esc(c.name)} doesn't know</button>` : ""}</section>`
      : "";
    // What they wear and carry (Inventory Insight).
    const worn = [];
    const carried = [];
    for (const i of S.snap.items || []) {
      for (const l of i.locations || []) {
        const at = onChar(l, c);
        if (at) (at === "worn" ? worn : carried).push({ i, n: l.count || 0 });
      }
    }
    const best = (a, b) => (b.i.quality || 0) - (a.i.quality || 0) || a.i.name.localeCompare(b.i.name);
    const wornCard = worn.length ? `<section class="card"><h2>Wearing</h2>${worn.sort(best).map(({ i, n }) => itemRow(i, n)).join("")}</section>` : "";
    // Their bags, searched, filtered and sorted like Items (kept while you
    // stay on this character).
    if (ui.bag.key !== key) Object.assign(ui.bag, { key, q: "", kind: "", sub: "" });
    ui.bag.hits = carried;
    const bagCard = carried.length
      ? `<section class="card" id="bagcard"><h2>In their bags</h2>
          <input class="search" type="search" id="bq" placeholder="Search ${esc(c.name)}'s bags" value="${esc(ui.bag.q)}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Search ${esc(c.name)}'s bags">
          <div id="bagpick">${bagPickers()}</div>
          <div class="list" id="blist"></div>
          <button class="link" type="button" data-act="char-items" data-name="${esc(c.name)}">Show on Items</button></section>`
      : "";
    return back + head + facts + resCard + knowsCard + wornCard + bagCard + `<p class="faint small foot">As of ${esc(c.name)}'s last logout.</p>`;
  }
  function bagPickers() {
    const b = ui.bag;
    return `${kindChips(b.hits.map((h) => h.i), b, "bag")}<div class="pickers">${sortSelect("bsort", b.sort)}</div>`;
  }
  function bagList() {
    const el = $("blist");
    if (!el) return;
    const b = ui.bag;
    const ws = words(b.q);
    const hits = sortHits(b.hits.filter(({ i }) => (!ws.length || matches(i._s, ws)) && (!b.kind || i.kind === b.kind) && inSub(i, b.sub)), b.sort);
    const filtered = !!(ws.length || b.kind);
    el.innerHTML =
      `<p class="count faint small">${plural(hits.length, filtered ? "item" : "different item")}${hits.length ? ` · ${gp(hits.reduce((n, h) => n + h.n, 0))} in all` : ""}</p>` +
      (hits.length ? hits.slice(0, SHOW).map(({ i, n }) => itemRow(i, n)).join("") + more(hits.length, Math.min(hits.length, SHOW)) : `<p class="faint empty">${ws.length ? "Nothing called that in their bags" : "Nothing like that"}.</p>`);
  }
  /** Opens a character's page (`key`: starKey), from the top. */
  function openChar(key) {
    if (S.tab === "chars" && !ui.char) S.scroll.charList = window.scrollY;
    if (S.tab !== "chars") S.scroll[S.tab] = window.scrollY;
    ui.char = key;
    S.built.chars = false;
    showTab("chars", true);
    window.scrollTo(0, 0);
    moveIn($("v-chars"), [{ opacity: 0, transform: "translateX(28px)" }, { opacity: 1, transform: "none" }], 260);
    moveIn($("page-title"), [{ opacity: 0 }, { opacity: 1 }], 200);
  }
  /** Back to the list, where you were on it. `slid`: the page already went. */
  function closeChar(slid) {
    ui.char = null;
    S.built.chars = false;
    showTab("chars", true);
    window.scrollTo(0, S.scroll.charList || 0);
    moveIn($("v-chars"), slid ? [{ opacity: 0.6 }, { opacity: 1 }] : [{ opacity: 0, transform: "translateX(-28px)" }, { opacity: 1, transform: "none" }], slid ? 160 : 260);
    moveIn($("page-title"), [{ opacity: 0 }, { opacity: 1 }], 200);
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
    el.innerHTML = `<div class="chart-head"><div class="seg ctl" role="group" aria-label="Chart">${CHARTS.map(([m, l]) => `<button type="button" data-act="sales-chart" data-v="${m}" aria-pressed="${mode === m}">${l}</button>`).join("")}</div>${acct ? `<span class="faint small">${esc(acct)}</span>` : ""}</div>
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
          <div class="right"><div class="num">${gold(w.fairNow)}</div>${link ? `<a class="small ttc-link" href="${esc(link)}" target="_blank" rel="noopener noreferrer">TTC listings</a>` : ""}</div></div>`;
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
    S.justPaired = true;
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
    // Under the Scan button when it's on the page; from Settings, a toast.
    const say = (t) => {
      const el = $("scan-msg");
      if (el) el.textContent = t;
      else if (t) toast(t);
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
    const SECS = new Set(["weekStart", "weekEnd", "now", "time", "start", "dataUntil", "nextLesson", "researchNext", "endsAt", "savedAt"]);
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
  // iOS can drop the app's page while it's in the background (after a TTC link,
  // say) and load it again: the example comes back, on the page it was on. Not
  // after the app is closed: sessionStorage goes with it.
  const EXAMPLE = "hireling.phone.example";
  const exampleTab = {
    get() { try { return sessionStorage.getItem(EXAMPLE); } catch { return null; } },
    set(tab) { try { tab ? sessionStorage.setItem(EXAMPLE, tab) : sessionStorage.removeItem(EXAMPLE); } catch {} },
  };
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
    exampleTab.set(null);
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
    ["dues", "Dues reminder", "Before the week ends, if a guild is short"],
    ["timers", "Timers done", "Riding lessons for everyone; research for the character on your Timers widget"],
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
    // Characters again, from a character's page: back to the list.
    if (tabBtn) {
      const to = tabBtn.dataset.tab;
      if (to === S.tab && to === "chars" && ui.char) return closeChar();
      if (to === S.tab && to === "knows" && ui.collOpen && ui.knows.mode === "coll") return closeColl();
      return showTab(to);
    }
    const t = ev.target.closest("[data-act]");
    // Anywhere else on a character's card opens their page.
    const chCard = !t && ev.target.closest("#v-chars .ch[data-key]");
    if (chCard && !getSelection()?.toString()) return openChar(chCard.dataset.key);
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
    if (a === "item-open") return getSelection()?.toString() ? undefined : openItem(t.dataset.ix);
    if (a === "coll-open") return getSelection()?.toString() ? undefined : openColl(t.dataset.k, t.dataset.ix);
    if (a === "coll-back") return closeColl();
    if (a === "coll-info") return getSelection()?.toString() ? undefined : openInfo(t.dataset.k, t);
    if (a === "info-close" || a === "unpair-no") return closeSheet($("info"));
    if (a === "unpair-yes") {
      closeSheet($("info"));
      return unpair();
    }
    if (a === "link-keep" || a === "link-use") {
      const p = S.linkWaiting;
      S.linkWaiting = null;
      closeSheet($("info"));
      if (a === "link-use" && p) {
        savePairing(p);
        return pairingChanged();
      }
      return;
    }
    if (a === "cp-show" || a === "cp-reward" || a === "coll-reward") {
      if (a === "cp-show") ui.collPage.show = t.dataset.v;
      else if (a === "cp-reward") ui.collPage.reward = t.dataset.v;
      else ui.coll.reward = t.dataset.v;
      for (const b of document.querySelectorAll(`[data-act="${a}"]`)) b.setAttribute("aria-pressed", String(b === t));
      return a === "coll-reward" ? collList() : collPageList();
    }
    if (a === "item-close") return closeSheet($("item"));
    if (a === "char-open") return openChar(t.dataset.key);
    if (a === "char-back") return closeChar();
    if (a === "char-items") {
      Object.assign(ui.items, { q: "", kind: "", sub: "", where: `char:${t.dataset.name}`, qual: 0 });
      return goTo("items", null, true);
    }
    if (a === "char-knows") {
      store.set(CRAFTERS, [t.dataset.name]);
      Object.assign(ui.knows, { q: "", cat: "", missing: true });
      return goTo("knows", null, true);
    }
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
      return keepChips($("v-dues"), () => redrawOfficer(gid));
    }
    if (a === "crafter") {
      const n = t.dataset.name;
      const mine = crafters();
      store.set(CRAFTERS, mine.includes(n) ? mine.filter((x) => x !== n) : [...mine, n]);
      return keepChips($("v-knows"), () => renderKnows($("v-knows")));
    }
    if (a === "du-edit") {
      const g = S.snap.dues.guilds[Number(t.dataset.i)];
      const k = duesKey(g);
      ui.duesEdit[k] = t.dataset.mode && ui.duesEdit[k] !== t.dataset.mode ? t.dataset.mode : null;
      if (ui.duesEdit[k] !== "goal") delete ui.duesPrefill[k];
      redrawGuild(Number(t.dataset.i));
      return document.querySelector(`#v-dues form[data-i="${t.dataset.i}"] input`)?.focus();
    }
    if (a === "g-says") return openGuildSays(Number(t.dataset.i));
    if (a === "du-says-hide") {
      const g = S.snap.dues.guilds[Number(t.dataset.i)];
      store.set(SAYS_HIDDEN, { ...(store.get(SAYS_HIDDEN) || {}), [duesKey(g)]: saysSig(g.suggested) });
      return redrawGuild(Number(t.dataset.i));
    }
    if (a === "du-use") {
      if ($("info").open) closeSheet($("info"));
      const g = S.snap.dues.guilds[Number(t.dataset.i)];
      const k = duesKey(g);
      ui.duesPrefill[k] = g.suggested;
      ui.duesEdit[k] = "goal";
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
      return keepChips($("v-trade"), () => salesChart(true));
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
    if (a === "bag-kind" || a === "bag-sub") {
      if (a === "bag-kind") Object.assign(ui.bag, { kind: t.dataset.v, sub: "" });
      else ui.bag.sub = t.dataset.v;
      keepChips($("bagpick"), () => ($("bagpick").innerHTML = bagPickers()));
      return bagList();
    }
    if (a === "item-kind" || a === "item-sub" || a === "item-clear") {
      const f = ui.items;
      if (a === "item-kind") Object.assign(f, { kind: t.dataset.v, sub: "" });
      else if (a === "item-sub") f.sub = t.dataset.v;
      else Object.assign(f, { kind: "", sub: "", where: "", qual: 0 });
      return keepChips($("v-items"), () => renderItems($("v-items")));
    }
    if (a === "knows-mode" || a === "coll-acct" || a === "coll-kind") {
      ui.collOpen = null;
      if (a === "knows-mode") ui.knows.mode = t.dataset.v;
      else if (a === "coll-acct") ui.coll.acct = t.dataset.v;
      else Object.assign(ui.coll, { kind: t.dataset.v, reward: "" });
      return keepChips($("v-knows"), () => renderKnows($("v-knows")));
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
        delete ui.duesPrefill[duesKey(g)];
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
    // On a card with dues the button sits among theirs, the members below.
    const btns = card.querySelector(".du-btns");
    if (btns) {
      btns.querySelector('[data-act="officer"]')?.remove();
      btns.insertAdjacentHTML("beforeend", officerBtn(gid));
      if (!ui.officer[gid]?.open) return card.querySelector(".officer")?.remove();
    }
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
    if (t.id === "cq") {
      ui.coll.q = t.value;
      return queue(collList);
    }
    if (t.id === "cpq") {
      ui.collPage.q = t.value;
      return queue(collPageList);
    }
    if (t.id === "iq") {
      ui.items.q = t.value;
      return queue(itemsList);
    }
    if (t.id === "bq") {
      ui.bag.q = t.value;
      return queue(bagList);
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
    if (id === "bsort") {
      ui.bag.sort = ev.target.value;
      return bagList();
    }
    if (ev.target.id === "kmiss") {
      ui.knows.missing = ev.target.checked;
      knowsList();
    }
    if (ev.target.id === "cstarted") {
      ui.coll.started = ev.target.checked;
      collList();
    }
    if (ev.target.id === "cpnot") {
      ui.collPage.notDone = ev.target.checked;
      collPageList();
    }
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && ev.target.id === "paste-link") document.querySelector('[data-act="paste"]')?.click();
    // Search boxes: Enter closes the keyboard.
    if (ev.key === "Enter" && ev.target.matches?.("input.search")) ev.target.blur();
    // A row that opens something, like a button.
    if ((ev.key === "Enter" || ev.key === " ") && ev.target.matches?.('[role="button"][data-act]')) {
      ev.preventDefault();
      ev.target.click();
    }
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
  // The focus ring is for keyboards. Opened by a tap, a sheet takes the focus
  // itself (not its first button, which would be ringed), and closing it
  // doesn't leave a ring on the row or button it hands the focus back to.
  let keyed = false;
  addEventListener("keydown", () => (keyed = true), true);
  addEventListener("pointerdown", () => (keyed = false), true);
  function unring() {
    const a = document.activeElement;
    if (keyed || !a || a === document.body || a.closest("dialog[open]") || a.matches("input, textarea, select")) return;
    a.blur();
  }
  for (const d of document.querySelectorAll("dialog"))
    d.addEventListener("close", () => {
      unlockPage();
      unring();
    });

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
    if (!keyed && !d.classList.contains("find")) {
      d.tabIndex = -1;
      d.focus({ preventScroll: true });
    }
    // A sheet taller than the screen starts at its top (focusing its first
    // button, at the bottom of some, scrolls there).
    d.scrollTop = 0;
    requestAnimationFrame(() => (d.scrollTop = 0));
  }
  function closeSheet(d) {
    if (closing.has(d)) return;
    const done = () => {
      closing.delete(d);
      d.classList.remove("closing");
      if (d.close) d.close();
      else d.removeAttribute("open");
      unlockPage();
      unring();
    };
    if (still() || !d.hasAttribute("open")) return done();
    d.classList.add("closing");
    closing.set(d, setTimeout(done, d.classList.contains("find") ? 160 : 200));
  }

  // Pull a sheet down to close it: it follows your finger from its top, and
  // past a third of the way (or with a flick) it goes; short of that it
  // settles back. Not the search page, which fills the screen.
  // How far a finger has to go before a drag counts as one (sheets, pull to
  // refresh, swipe back): enough that a tap or a wobble never starts one.
  const SLOP = 14;
  for (const d of document.querySelectorAll("dialog:not(.find)")) {
    let drag = null;
    const sheet = () => d.querySelector(".sheet");
    const settle = (el) => {
      el.classList.add("settle");
      el.style.transform = "";
      setTimeout(() => el.classList.remove("settle"), 300);
    };
    d.addEventListener("touchstart", (ev) => {
      drag = null;
      const el = sheet();
      if (ev.touches.length !== 1 || !el || closing.has(d) || d.scrollTop > 0 || innerWidth >= 560) return;
      if (ev.target.closest?.("input, select, textarea")) return;
      const t = ev.touches[0];
      drag = { el, x: t.clientX, y: t.clientY, at: ev.timeStamp, dy: 0, on: false };
    }, { passive: true });
    d.addEventListener("touchmove", (ev) => {
      if (!drag) return;
      const t = ev.touches[0];
      const dx = t.clientX - drag.x;
      const dy = t.clientY - drag.y;
      if (!drag.on) {
        // Clearly down, and well more down than sideways: it's a pull.
        // Anything else isn't, and a finger that only wobbles moves nothing.
        if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
        if (dy <= 0 || Math.abs(dx) * 1.5 > dy || d.scrollTop > 0) return void (drag = null);
        drag.on = true;
      }
      // From where the pull began, so the sheet doesn't jump to the finger.
      drag.dy = Math.max(0, dy - SLOP);
      drag.el.style.transform = `translateY(${drag.dy.toFixed(1)}px)`;
    }, { passive: true });
    const end = (ev) => {
      const g = drag;
      drag = null;
      if (!g || !g.on) return;
      const fast = g.dy > 70 && g.dy / Math.max(1, ev.timeStamp - g.at) > 0.6;
      if (ev.type === "touchend" && (fast || g.dy > g.el.offsetHeight / 3)) {
        closeSheet(d);
        // The slide-out starts from where the finger left it; clear it once shut.
        setTimeout(() => (g.el.style.transform = ""), 260);
      } else settle(g.el);
    };
    d.addEventListener("touchend", end);
    d.addEventListener("touchcancel", end);
  }

  // ---------- search across every page ----------
  // One box for characters, guilds, items, motifs/recipes/plans and sales: a
  // few of each, and a tap goes to it (or to the page with the search filled
  // in, for the rest).
  const find = $("find");
  const FIND_SHOW = 4;
  function findHtml(q) {
    const ws = words(q);
    if (!ws.length) return `<p class="faint empty">Characters, guilds, items, sales, recipes…</p>`;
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
      section("Characters", chars, (c) => row("char", starKey(c.name, c.account), esc(c.name), esc([c.champion ? "CP" : c.level ? `Level ${c.level}` : "", c.class, c.account].filter(Boolean).join(" · ")))) +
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
        closeFind();
        return openChar(v);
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
  const PULL_AT = 68; // how far the page has moved (not the finger)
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
  // A row that scrolls sideways (filter chips) under the finger.
  const sideways = (el) => {
    const row = el instanceof Element ? el.closest(".chips, .seg") : null;
    return !!row && row.scrollWidth > row.clientWidth + 1;
  };
  document.addEventListener("touchstart", (ev) => {
    const t = ev.touches[0];
    // On a sideways row, wait to see which way the finger goes first.
    pull = ev.touches.length === 1 && canPull() ? { x: t.clientX, y: t.clientY, armed: false, on: false, sure: !sideways(ev.target) } : null;
  }, { passive: true });
  // Not passive: while pulling, the page's own bounce mustn't move it too.
  document.addEventListener("touchmove", (ev) => {
    if (!pull) return;
    if (ev.touches.length !== 1 || window.scrollY > 0) {
      pull = null;
      return pullBack();
    }
    const d = ev.touches[0].clientY - pull.y;
    const dx = Math.abs(ev.touches[0].clientX - pull.x);
    if (!pull.sure) {
      if (dx < 8 && Math.abs(d) < 8) return; // not sure yet: leave it to the row
      if (dx >= Math.abs(d)) return void (pull = null); // sideways: the row scrolls
      pull.sure = true; // up or down: on as usual, before the page starts scrolling
    }
    if (d <= 0) {
      if (pulled) pullTo(0);
      return; // scrolling up the page as usual
    }
    if (ev.cancelable) ev.preventDefault();
    // The page stays put until the finger has clearly gone down, and more
    // down than across; then it follows from there, not with a jump.
    if (!pull.on) {
      if (d < SLOP || dx > d) return;
      pull.on = true;
    }
    const px = damp(Math.max(0, d - SLOP));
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

  // An icon UESP doesn't have (or no connection): no broken picture. A big
  // picture the wiki doesn't have moves on to the next name to try. While it
  // tries, a plain box holds the place (not the stretched icon, which would
  // show for a moment and then jump); only if none loads does the icon show.
  const nextShot = (img) => {
    const [url, ...rest] = (img.dataset.try || "").split(" ").filter(Boolean);
    img.dataset.try = rest.join(" ");
    img.parentElement?.classList.toggle("waiting", !!url);
    if (url) img.src = url;
    else img.classList.add("gone");
  };
  document.addEventListener(
    "error",
    (ev) => {
      const t = ev.target;
      if (!(t instanceof HTMLImageElement)) return;
      if (t.classList.contains("shot")) nextShot(t);
      else if (t.classList.contains("ic")) t.classList.add("gone");
    },
    true,
  );
  // A big picture that loaded takes the icon's place.
  document.addEventListener(
    "load",
    (ev) => {
      const t = ev.target;
      if (t instanceof HTMLImageElement && t.classList.contains("shot")) {
        t.classList.add("ok");
        t.parentElement?.classList.remove("waiting");
        t.parentElement?.classList.add("has-shot");
      }
    },
    true,
  );
  // A row opened near the bottom of the screen scrolls into view, smoothly,
  // as far as it can without its top going under the header.
  const reveal = (d) =>
    requestAnimationFrame(() => {
      const r = d.getBoundingClientRect();
      const top = (document.querySelector(".top")?.getBoundingClientRect().bottom || 0) + 8;
      const tabs = document.querySelector(".tabs");
      const bottom = (tabs && document.body.classList.contains("has-tabs") ? tabs.getBoundingClientRect().top : innerHeight) - 12;
      const by = Math.min(r.bottom - bottom, r.top - top);
      if (by > 4) window.scrollBy({ top: by, behavior: still() ? "auto" : "smooth" });
    });
  document.addEventListener(
    "toggle",
    (ev) => {
      const d = ev.target;
      if (d instanceof HTMLDetailsElement && d.open) reveal(d);
    },
    true,
  );

  // ---------- swipe back from a character's or a collection's page ----------
  // From the left edge, like going back in iOS: the page follows your finger,
  // and goes if you let go far enough over (or flick it).
  let edge = null;
  document.addEventListener("touchstart", (ev) => {
    const t = ev.touches[0];
    const page = S.tab === "chars" && ui.char ? ["v-chars", closeChar] : S.tab === "knows" && ui.knows.mode === "coll" && ui.collOpen ? ["v-knows", closeColl] : null;
    edge = ev.touches.length === 1 && page && t.clientX < 20 && !document.querySelector("dialog[open]") ? { x: t.clientX, y: t.clientY, at: ev.timeStamp, on: false, dx: 0, view: page[0], back: page[1] } : null;
  }, { passive: true });
  document.addEventListener("touchmove", (ev) => {
    if (!edge) return;
    const t = ev.touches[0];
    const dx = t.clientX - edge.x;
    const dy = t.clientY - edge.y;
    if (!edge.on) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > dx) return void (edge = null); // scrolling
      if (dx < SLOP) return;
      edge.on = true;
      if (pull) {
        pull = null;
        pullTo(0);
      }
    }
    if (ev.cancelable) ev.preventDefault();
    edge.dx = Math.max(0, dx - SLOP); // from where the swipe began, no jump
    const v = $(edge.view);
    v.style.transition = "none";
    v.style.transform = `translateX(${edge.dx.toFixed(1)}px)`;
  }, { passive: false });
  const edgeEnd = (ev, go) => {
    if (!edge || !edge.on) return void (edge = null);
    const { dx, at, view, back } = edge;
    edge = null;
    const v = $(view);
    const w = innerWidth;
    const fast = dx / Math.max(1, ev.timeStamp - at) > 0.5 && dx > 60;
    const ms = still() ? 0 : 200;
    v.style.transition = ms ? `transform ${ms}ms ${EASE}` : "none";
    if (go && (dx > w * 0.35 || fast)) {
      v.style.transform = `translateX(${w}px)`;
      setTimeout(() => {
        v.style.transition = v.style.transform = "";
        back(true);
      }, ms);
    } else {
      v.style.transform = "";
      setTimeout(() => (v.style.transition = ""), ms);
    }
  };
  document.addEventListener("touchend", (ev) => edgeEnd(ev, true), { passive: true });
  document.addEventListener("touchcancel", (ev) => edgeEnd(ev, false), { passive: true });
  $("send-now").addEventListener("click", () => {
    closeAbout();
    sendChange({ op: "sendNow" }, "Send a fresh copy");
  });

  // Settings (the "more" sheet): pairing, your PCs, notifications, unpair.
  const about = $("about");
  // The PCs that send here: every PC in Sync PCs shares this phone's pairing
  // (Hireling keeps it in the sync folder), so adding a PC is done there.
  const OS_NAME = { windows: "Windows", macos: "Mac", linux: "Linux" };
  // From 1.0.10 a PC is added with a code instead, and needs no folder.
  const hasCodes = (v) => {
    const [a, b, c] = String(v || "").split(".").map(Number);
    return a > 1 || (a === 1 && (b > 0 || c >= 10));
  };
  function pcsHtml(s) {
    if (!s) return "";
    const codes = hasCodes(s.appVersion);
    const add = codes
      ? `To add a PC, open Hireling → <b>Phone</b> → <b>Add another PC</b> on one that sends here, and enter its code on the new one.`
      : `To add a PC, open Hireling on it → <b>Sync PCs</b> and choose the same folder. It starts sending here by itself.`;
    // Older Hireling doesn't say which PCs are in Sync PCs.
    if (!Array.isArray(s.pcs)) return `<p class="faint small hint">Every PC in Hireling's Sync PCs sends to this phone. ${add}</p>`;
    if (!s.pcs.length)
      return `<h3>Your PCs</h3><p class="faint small">Only ${esc(s.machineName || "your PC")} sends here. ${codes ? add : "To have another PC send too, turn on <b>Sync PCs</b> in Hireling on both, with the same cloud folder."}</p>`;
    const rows = s.pcs
      .map((p) => {
        const stale = !p.thisOne && Date.now() - p.lastSeenMs > 2 * 86400e3;
        const when = p.thisOne ? "made this copy" : `checked in ${since(p.lastSeenMs)}`;
        return `<div class="pc-row"><span><span class="name">${esc(p.name)}</span> <span class="faint small">${esc(OS_NAME[p.os] || p.os || "")}</span></span><span class="small ${stale ? "c-upd" : "faint"}">${esc(when)}</span></div>`;
      })
      .join("");
    const stale = s.pcs.filter((p) => !p.thisOne && Date.now() - p.lastSeenMs > 2 * 86400e3);
    const nudge = stale.length
      ? `<p class="small hint c-upd">${stale.map((p) => esc(p.name)).join(" and ")} ${stale.length === 1 ? "hasn't" : "haven't"} synced in a while, so ${stale.length === 1 ? "it isn't" : "they aren't"} sending here. Open Hireling there${codes ? "" : ", and check its cloud drive is syncing"}.</p>`
      : "";
    return `<h3>Your PCs</h3>${rows}${nudge}<p class="faint small hint">Each sends here after you play on it. ${add}</p>`;
  }
  // What this phone is paired with, first: the PC (or how many), and how
  // fresh its copy is. Not paired, or looking at the example: how to pair.
  function pairStatusHtml() {
    const s = S.snap;
    if (S.state === "example")
      return `<p>This is an example, not your data.</p><button class="btn primary wide" type="button" id="about-pair">Pair with your PC</button>`;
    if (!S.pairing) return `<p class="pair-line"><span class="dot none"></span><b>Not paired with a PC</b></p><p class="faint small" id="about-copy">Close this and follow the two steps to pair.</p>`;
    if (!s) return `<p class="pair-line"><span class="dot upd"></span><b>Paired, nothing shown yet</b></p><p class="faint small" id="about-copy">Your PC hasn't sent a copy this phone could read.</p>`;
    const n = Array.isArray(s.pcs) ? s.pcs.length : 0;
    return `<p class="pair-line"><span class="dot ok"></span><b>Paired with ${n > 1 ? `${n} PCs` : esc(s.machineName || "your PC")}</b></p>
      <p class="faint small" id="about-copy">This copy was made ${esc(fmtWhen(s.madeMs / 1000))} by Hireling ${esc(s.appVersion || "")} on ${esc(s.machineName || "your PC")}${S.fetchedMs ? `, fetched ${esc(since(S.fetchedMs))}` : ""}. It's encrypted on your PC with a key only this phone has.</p>`;
  }
  $("more").addEventListener("click", () => {
    const s = S.snap;
    $("about-status").innerHTML = pairStatusHtml();
    $("pcs").innerHTML = S.state === "example" || S.pairing ? pcsHtml(s) : "";
    $("copy-link").textContent = "Copy this phone's link";
    $("copy-link").disabled = !S.pairing;
    for (const el of about.querySelectorAll(".paired-only")) el.hidden = !S.pairing;
    drawNotify();
    loadNotify().then(drawNotify);
    openSheet(about);
  });
  const closeAbout = () => closeSheet(about);
  $("about-close").addEventListener("click", closeAbout);
  about.addEventListener("click", (ev) => {
    if (ev.target === about) closeAbout();
  });
  for (const id of ["item", "info"])
    $(id).addEventListener("click", (ev) => {
      if (ev.target === ev.currentTarget) closeSheet(ev.currentTarget);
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
  // From the example's Settings: straight to pairing.
  about.addEventListener("click", (ev) => {
    if (!ev.target.closest("#about-pair")) return;
    closeAbout();
    endExample();
    S.snap = null;
    S.built = {};
    refresh();
  });
  // Pair with a different PC (the app): scan its code; the new pairing
  // replaces this one only once a code has been read.
  $("pair-other").addEventListener("click", () => {
    closeAbout();
    scanCode();
  });
  // Unpair asks first, and says what it does and doesn't do.
  $("forget").addEventListener("click", () => {
    if (!S.pairing) return;
    closeAbout();
    const pc = S.snap?.machineName ? esc(S.snap.machineName) : "your PC";
    $("info-body").innerHTML = `<div class="tip"><div><h2 id="info-title">Unpair this phone?</h2></div>
      <p>Your characters, dues, sales and items are removed from this phone, and its widgets and reminders stop.</p>
      <p class="faint small">Hireling on ${pc} keeps sending until you choose <b>Stop sending</b> in Hireling → Phone. To pair again, scan the code there.</p></div>
      <div class="sheet-actions"><button class="btn" type="button" data-act="unpair-no">Cancel</button><button class="btn danger solid" type="button" data-act="unpair-yes">Unpair</button></div>`;
    openSheet($("info"));
  });
  function unpair() {
    store.del(PAIR_KEY);
    store.del(COPY_KEY);
    store.del(TEXTS);
    store.del(TOLD);
    texts = kept = null;
    S.seq++;
    S.pairing = null;
    tellNative();
    S.snap = null;
    S.built = {};
    S.fetchedMs = null;
    S.busy = false;
    S.state = "unpaired";
    ui.knows = { q: "", cat: "", missing: false, mode: "known" };
    ui.coll = { q: "", kind: "sets", started: false, acct: "", reward: "" };
    ui.collOpen = null;
    ui.items = { q: "" };
    ui.officer = {};
    S.justPaired = false;
    render();
    toast("Unpaired. Nothing from your PC is kept on this phone.");
  }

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
  window.addEventListener("hashchange", () => {
    if (!parseLink(location.hash)) return;
    takeLinkFromAddress();
    if (S.linkWaiting) return askLink();
    pairingChanged();
  });
  /** The stored pairing was just replaced: start over with it. */
  async function pairingChanged() {
    S.seq++;
    S.snap = null;
    S.built = {};
    S.fetchedMs = null;
    endExample();
    S.pairing = pairing();
    tellNative();
    S.state = (await showCached()) ? "ok" : "loading";
    refresh();
  }
  /** A link for another pairing is waiting: ask before it replaces this one. */
  function askLink() {
    const d = $("info");
    if (!S.linkWaiting || !d) return;
    const from = S.snap?.machineName ? ` from ${esc(S.snap.machineName)}` : "";
    $("info-body").innerHTML = `<div class="tip"><div><h2 id="info-title">Pair with a different PC?</h2></div>
      <p>The link you opened pairs this phone with another copy of Hireling. What this phone shows now${from} would be replaced.</p>
      <p class="faint small">Say yes only to a link you made yourself, in Hireling on your PC → Phone.</p></div>
      <div class="sheet-actions"><button class="btn" type="button" data-act="link-keep">Keep this one</button><button class="btn primary" type="button" data-act="link-use">Pair with the link</button></div>`;
    openSheet(d);
  }
  // Closed any other way (a tap outside, a pull down): the answer is no.
  $("info")?.addEventListener("close", () => (S.linkWaiting = null));

  // ---------- start ----------
  async function start() {
    takeLinkFromAddress();
    S.pairing = pairing();
    tellNative();
    const wasExample = exampleTab.get();
    if (APP) native("plugin:hireling|example", { on: false }).catch(() => {}); // left open last time
    await loadNotify();
    if (S.pairing && (await showCached())) S.state = relayBase() ? "ok" : "off";
    render();
    if (S.linkWaiting) askLink();
    if (APP && !S.pairing && VIEWS[wasExample]) {
      await showExample();
      S.tab = wasExample;
      render();
    }
    await takeOpened();
    await refresh();
  }
  // (The app has the page built in and can't run a service worker anyway.)
  if (!APP && "serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("sw.js").catch(() => {});
  start();
})();
