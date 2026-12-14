/* Web app: upload, share pages, upload-link pages, Shares (sent, received, upload links),
   Agents (API keys + connection guide), profile, and admin (overview, users, all shares, settings). */
"use strict";

const S = { info: null, token: localStorage.getItem("session") || "", me: null, newReceived: 0 };
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

// ------------------------------------------------------------------ helpers

function h(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function size(n) {
  n = Number(n) || 0;
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
  return i ? n.toFixed(1) + " " + u[i] : n + " B";
}
function when(ts) {
  if (!ts) return "never";
  const d = ts - Date.now() / 1000, a = Math.abs(d);
  const [n, unit] = a < 60 ? [Math.round(a), "second"] : a < 3600 ? [Math.round(a / 60), "minute"] : a < 86400 ? [Math.round(a / 3600), "hour"]
    : a < 86400 * 60 ? [Math.round(a / 86400), "day"] : [Math.round(a / (86400 * 30)), "month"];
  const s = `${n} ${unit}${n === 1 ? "" : "s"}`;
  return d >= 0 ? "in " + s : s + " ago";
}
/** "in 7d", "in 3h": for tight table cells. */
function inShort(ts) {
  const d = Math.max(0, ts - Date.now() / 1000);
  return "in " + (d < 3600 ? Math.max(1, Math.round(d / 60)) + "m" : d < 86400 ? Math.round(d / 3600) + "h" : d < 86400 * 60 ? Math.round(d / 86400) + "d" : Math.round(d / (86400 * 30)) + "mo");
}
function fmtDate(ts) {
  return new Date(ts * 1000).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}
function ext(name) {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name || "");
  return m ? m[1].toLowerCase() : "";
}
function initial(name) { return h(([...String(name || "?").trim()][0] || "?").toUpperCase()); }
function plural(n, word) { return `${n} ${word}${n === 1 ? "" : "s"}`; }
/** Replacing a button's text between mousedown and mouseup cancels the click, so only real changes are written. */
function setText(el, text) { if (el.textContent !== text) el.textContent = text; }

const KIND_BY_EXT = {
  pdf: "PDF document", xlsx: "Excel spreadsheet", xls: "Excel spreadsheet", ods: "Spreadsheet", numbers: "Spreadsheet",
  csv: "CSV table", docx: "Word document", doc: "Word document", odt: "Document", rtf: "Document", pages: "Document",
  pptx: "PowerPoint", ppt: "PowerPoint", odp: "Presentation", key: "Keynote", zip: "Zip archive", rar: "Archive",
  "7z": "Archive", gz: "Archive", tgz: "Archive", tar: "Archive", md: "Markdown", txt: "Text", log: "Log file",
  json: "JSON", yaml: "YAML", yml: "YAML", toml: "TOML", xml: "XML", html: "Web page", svg: "SVG image",
};
/** Plain-language type, a short tag, a colour class and how (if at all) the page can preview it. */
function kind(f) {
  const e = ext(f.name), m = String(f.mime || "").toLowerCase();
  const preview = /^image\/(png|jpeg|gif|webp|avif|svg\+xml)$/.test(m) ? "image" : m === "application/pdf" ? "pdf"
    : m.startsWith("video/") ? "video" : m.startsWith("audio/") ? "audio"
    : m.startsWith("text/") || m === "application/json" || /^(md|json|csv|log|ya?ml|toml|txt)$/.test(e) ? "text" : null;
  const label = KIND_BY_EXT[e] || { image: "Image", video: "Video", audio: "Audio", text: "Text" }[preview] || (e ? e.toUpperCase() + " file" : "File");
  const cls = preview === "image" ? "k-image" : preview === "pdf" ? "k-pdf" : /^(xlsx?|ods|csv|numbers)$/.test(e) ? "k-sheet"
    : preview === "video" || preview === "audio" ? "k-media" : /^(zip|rar|7z|gz|tgz|tar)$/.test(e) ? "k-archive" : "";
  return { label, preview, tag: e || "file", cls };
}
/** "a.pdf + 2 more", with names in the server's order (case-insensitive), so drafts and results agree. */
function fallbackTitle(names) {
  const first = names.reduce((a, b) => (a === null || b.toLowerCase() < a.toLowerCase() ? b : a), null);
  return !names.length ? "" : names.length === 1 ? first : `${first} + ${names.length - 1} more`;
}
/** Shares without a title are named after their files, never their random id. */
function shareTitle(s) { return s.name || fallbackTitle((s.files || []).map((f) => f.name)) || s.id; }

function toast(msg, kind = "") {
  const t = document.createElement("div");
  t.className = "toast " + kind;
  t.setAttribute("role", kind === "bad" ? "alert" : "status");
  t.textContent = msg;
  $("#toasts").appendChild(t);
  setTimeout(() => t.remove(), 4200);
}
async function copy(text, what = "Copied to clipboard") {
  try { await navigator.clipboard.writeText(text); toast(what, "ok"); }
  catch { prompt("Copy this:", text); }
}
function bindCopy(root = document) {
  $$("[data-copy]", root).forEach((b) => (b.onclick = () => copy(b.dataset.copy, b.dataset.copyMsg || "Copied to clipboard")));
}

async function api(method, path, body, extra = {}) {
  const headers = Object.assign({}, extra.headers || {});
  if (S.token) headers["Authorization"] = "Bearer " + S.token;
  let payload = body;
  if (body !== undefined && !(body instanceof Blob) && !(body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(path, { method, headers, body: payload });
  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
  if (!res.ok) {
    const err = new Error((data && data.message) || res.statusText);
    err.status = res.status;
    err.code = data && data.error;
    err.data = data;
    if (res.status === 401 && S.token && !extra.keepToken) { signOutLocal(); }
    throw err;
  }
  return data;
}

function signOutLocal() {
  S.token = ""; S.me = null; S.newReceived = 0;
  localStorage.removeItem("session");
}

function go(path) {
  history.pushState({}, "", path);
  render();
}
function redirect(path) {
  history.replaceState({}, "", path);
  render();
}
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-link]");
  if (a && a.origin === location.origin && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    document.body.classList.remove("menu-open");
    go(a.pathname + a.search);
  }
});
window.addEventListener("popstate", render);

function modal(title, html, mount, { wide = false, onClose = null } = {}) {
  const back = document.createElement("div");
  back.className = "modal-back";
  back.innerHTML = `<div class="modal card ${wide ? "wide" : ""}" role="dialog" aria-modal="true" aria-label="${h(title)}">
    <div class="spread modal-head"><h2 style="margin:0">${h(title)}</h2><button class="btn ghost small" data-close aria-label="Close">✕</button></div>
    <div class="modal-body">${html}</div></div>`;
  document.body.appendChild(back);
  const esc = (e) => { if (e.key === "Escape" && !$(".menu-pop")) close(); };
  const close = () => {
    if (!back.isConnected) return;
    back.remove();
    document.removeEventListener("keydown", esc);
    if (onClose) onClose();
  };
  back.addEventListener("click", (e) => { if (e.target === back || e.target.closest("[data-close]")) close(); });
  document.addEventListener("keydown", esc);
  if (mount) mount($(".modal-body", back), close);
  return close;
}

/** Asks before something that can't be undone; `text` is HTML. */
function confirmAction({ title, text, action = "Delete", run }) {
  modal(title, `<p>${text}</p><div class="row end" style="margin-top:18px">
      <button class="btn ghost" data-close>Cancel</button><button class="btn danger-fill" id="cf-go">${h(action)}</button></div>`, (body, close) => {
    const b = $("#cf-go", body);
    b.focus();
    b.onclick = async () => {
      b.disabled = true;
      try { await run(); close(); } catch (err) { toast(err.message, "bad"); b.disabled = false; }
    };
  });
}

/** Small dropdown under `anchor`. Items: { label, run, danger } | { head } (HTML) | "-". */
function popMenu(anchor, items) {
  const open = $(".menu-pop");
  if (open) { open._close(); if (open._anchor === anchor) return; }
  const m = document.createElement("div");
  m.className = "menu-pop";
  m.setAttribute("role", "menu");
  m.innerHTML = items.map((it, n) => it === "-" ? "<hr>" : it.head ? `<div class="menu-head">${it.head}</div>`
    : `<button type="button" role="menuitem" data-i="${n}" class="${it.danger ? "danger" : ""}">${h(it.label)}</button>`).join("");
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(innerWidth - m.offsetWidth - 8, r.right - m.offsetWidth)) + "px";
  const below = r.bottom + m.offsetHeight + 12 < innerHeight;
  m.style.top = (below ? r.bottom + 6 : r.top - m.offsetHeight - 6) + scrollY + "px";
  const buttons = $$("[data-i]", m);
  const close = () => {
    m.remove();
    anchor.setAttribute("aria-expanded", "false");
    document.removeEventListener("mousedown", outside, true);
    document.removeEventListener("keydown", keys, true);
  };
  const outside = (e) => { if (!m.contains(e.target) && !anchor.contains(e.target)) close(); };
  const keys = (e) => {
    if (e.key === "Escape") { e.stopPropagation(); close(); anchor.focus(); }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const i = buttons.indexOf(document.activeElement);
      buttons[(i + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus();
    }
  };
  m._close = close;
  m._anchor = anchor;
  document.addEventListener("mousedown", outside, true);
  document.addEventListener("keydown", keys, true);
  buttons.forEach((b) => (b.onclick = () => { close(); items[Number(b.dataset.i)].run(); }));
  anchor.setAttribute("aria-expanded", "true");
  if (buttons[0]) buttons[0].focus();
}

// ------------------------------------------------------------------ chrome

// Same rule as the server's favicon: configured letters, else the name's initials ("Acme Files" -> "AF").
function logoLetters(text, name) {
  const set = [...(text || "").trim()].slice(0, 2).join("");
  return set || (name || "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0]).join("").toUpperCase() || "·";
}

function setBrand() {
  const i = S.info;
  document.documentElement.style.setProperty("--accent", i["brand.accent"] || "#7C5CFF");
  $("#logo").textContent = logoLetters(i["brand.logo_text"], i["brand.name"]);
  $("#brand-name").textContent = i["brand.name"];
  document.title = i["brand.name"];
}

async function refreshInfo() {
  S.info = await api("GET", "/api/v1/info");
  setBrand();
}

/** Share and upload-link pages belong to their visitors: no account prompts there. */
function isVisitorPage(p) { return /^\/(s|u)\//.test(p); }

function nav() {
  const p = location.pathname;
  const link = (href, label, extra = "") => {
    const on = p === href || p.startsWith(href + "/");
    return `<a href="${href}" data-link class="${on ? "active" : ""}">${label}${extra}</a>`;
  };
  let html = "";
  if (S.me) {
    const dot = S.newReceived ? `<span class="dot" aria-label="${plural(S.newReceived, "new file share")} received"></span>` : "";
    html = link("/upload", "Upload") + link("/shares", "Shares", dot) + link("/agents", "Agents") +
      `<button class="avatar-btn" id="userbtn" aria-haspopup="menu" aria-expanded="false" title="${h(S.me.username)}">${initial(S.me.username)}</button>
       <div class="mobile-only">${link("/account", "Profile")}${S.me.is_admin ? link("/admin", "Admin") : ""}<button class="link" data-signout>Sign out</button></div>`;
  } else if (!isVisitorPage(p)) {
    if (S.info["shares.allow_anonymous"]) html += link("/upload", "Upload");
    html += link("/signin", "Sign in");
    if (S.info["shares.allow_registration"]) html += `<a class="btn small" href="/signup" data-link>Sign up</a>`;
  }
  $("#nav").innerHTML = html;
  $("#menu").hidden = !html;
  const signOut = async () => {
    try { await api("POST", "/api/v1/auth/logout"); } catch {}
    signOutLocal(); document.body.classList.remove("menu-open"); go("/");
  };
  $$("[data-signout]").forEach((b) => (b.onclick = signOut));
  const ub = $("#userbtn");
  if (ub) ub.onclick = () => popMenu(ub, [
    { head: `<b>${h(S.me.username)}</b><div class="muted small">${h(S.me.email)}</div>` },
    { label: "Profile", run: () => go("/account") },
    ...(S.me.is_admin ? [{ label: "Admin", run: () => go("/admin") }] : []),
    "-",
    { label: "Sign out", run: signOut },
  ]);
  // Footer: brand lines, plus the agent guide for signed-out visitors (signed-in people have Agents).
  const i = S.info, foot = [];
  if (i["brand.footer"]) foot.push(h(i["brand.footer"]));
  if (i["brand.support_url"]) foot.push(`<a href="${h(i["brand.support_url"])}" target="_blank" rel="noopener">Help &amp; legal</a>`);
  if (!S.me && !isVisitorPage(p)) foot.push(`<a href="/docs" data-link>For AI agents</a>`);
  $("#footer").innerHTML = foot.join(" · ");
}

/** Counts shares received through the user's upload links since they last looked. */
async function countNewReceived() {
  if (!S.me) return;
  const key = "seen_received:" + S.me.id;
  if (!localStorage.getItem(key)) localStorage.setItem(key, String(Math.floor(Date.now() / 1000)));
  try {
    const { reverse_shares } = await api("GET", "/api/v1/reverse-shares");
    const seen = Number(localStorage.getItem(key));
    S.newReceived = reverse_shares.flatMap((r) => r.shares).filter((s) => s.created_at > seen).length;
  } catch { S.newReceived = 0; }
}
function markReceivedSeen() {
  localStorage.setItem("seen_received:" + S.me.id, String(Math.floor(Date.now() / 1000)));
  S.newReceived = 0;
}

async function render() {
  const p = location.pathname;
  const app = $("#app");
  if (S.info.setup_required && p !== "/setup") return go("/setup");
  $$(".menu-pop").forEach((m) => m._close());
  nav();
  window.scrollTo(0, 0);
  const needUser = (fn) => (S.me ? fn() : go("/signin?next=" + encodeURIComponent(p)));
  const needAdmin = (fn) => needUser(() => (S.me.is_admin ? fn() : notFound(app)));
  try {
    let m;
    if (p === "/") return home(app);
    if (p === "/signin") return authPage(app, "signin");
    if (p === "/signup") return authPage(app, "signup");
    if (p === "/setup") return S.info.setup_required ? authPage(app, "setup") : go("/");
    if (p === "/upload") return S.me || S.info["shares.allow_anonymous"] ? uploadPage(app) : go("/signin?next=/upload");
    if (p === "/shares") return await needUser(() => sharesHub(app, "sent"));
    if (p === "/shares/received") return await needUser(() => sharesHub(app, "received"));
    if (p === "/shares/links") return await needUser(() => sharesHub(app, "links"));
    if (p === "/links") return redirect("/shares/links");
    if (p === "/agents") return await needUser(() => agentsPage(app));
    if (p === "/account/keys") return redirect("/agents");
    if (p === "/account") return await needUser(() => profilePage(app));
    if (p === "/docs") return S.me ? redirect("/agents") : await docsPage(app);
    if (p === "/admin") return await needAdmin(() => adminOverview(app));
    if (p === "/admin/users") return await needAdmin(() => adminUsers(app));
    if (p === "/admin/shares") return await needAdmin(() => adminShares(app));
    if (p === "/admin/settings") return await needAdmin(() => adminSettings(app));
    if ((m = /^\/s\/([^/]+)\/?$/.exec(p))) return sharePage(app, decodeURIComponent(m[1]));
    if ((m = /^\/u\/([^/]+)\/?$/.exec(p))) return reverseUploadPage(app, decodeURIComponent(m[1]));
    notFound(app);
  } catch (e) {
    app.innerHTML = `<div class="card narrow center"><h2>Something went wrong</h2><p class="muted">${h(e.message)}</p></div>`;
  }
}
function notFound(app) {
  app.innerHTML = `<div class="card narrow center"><h1>Not found</h1><p class="muted">There's nothing here.</p><a class="btn" href="/" data-link>Go home</a></div>`;
}

// ------------------------------------------------------------------ home

/** Signed-out front door: open a link you were given, or sign in to share. */
function home(app) {
  const i = S.info;
  if (S.me) return redirect("/upload");
  if (!i["brand.show_home_page"]) return redirect("/signin");
  const canUpload = i["shares.allow_anonymous"];
  app.innerHTML = `
    <section class="hero"><h1>${h(i["brand.name"])}</h1><p>${h(i["brand.tagline"])}</p></section>
    <div class="home-grid">
      <div class="card"><h2>Got a link?</h2><p class="muted">Paste it to open the files someone shared with you.</p>
        <form id="lf" novalidate><div class="row nowrap"><input id="lnk" aria-label="Share link" placeholder="${h(location.origin)}/s/…" autocomplete="off"><button class="btn">Open</button></div>
        <div class="field-error" id="lnk-err" role="alert" hidden></div></form></div>
      <div class="card"><h2>Share files</h2><p class="muted">Send files with a link, ask people for files, and let AI agents do both.</p>
        <div class="row">${canUpload ? `<a class="btn" href="/upload" data-link>Upload files</a><a class="btn secondary" href="/signin" data-link>Sign in</a>`
          : `<a class="btn" href="/signin" data-link>Sign in</a>`}
          ${i["shares.allow_registration"] ? `<a href="/signup" data-link>Create an account</a>` : ""}</div></div>
    </div>
    <ul class="features">
      <li><b>Links that expire</b><span>Pick when a link stops working.</span></li>
      <li><b>Passwords &amp; view limits</b><span>Control who opens it, and how often.</span></li>
      <li><b>Upload links</b><span>Let anyone send files to you.</span></li>
      <li><b>Built for agents</b><span>API keys, REST and MCP. <a href="/docs" data-link>How</a></span></li>
    </ul>`;
  $("#lf").onsubmit = (e) => {
    e.preventDefault();
    const v = $("#lnk").value.trim();
    const m = /\/(s|u)\/([A-Za-z0-9_-]{3,64})/.exec(v) || (/^[A-Za-z0-9_-]{3,64}$/.test(v) ? [null, "s", v] : null);
    if (!m) {
      const err = $("#lnk-err");
      err.textContent = "That doesn't look like a share link. It ends in /s/ followed by a code.";
      err.hidden = false;
      $("#lnk").setAttribute("aria-invalid", "true");
      return;
    }
    go(`/${m[1]}/${m[2]}`);
  };
}

// ------------------------------------------------------------------ auth

function authPage(app, mode) {
  const i = S.info;
  const titles = { signin: "Welcome back", signup: "Create your account", setup: "Set up " + i["brand.name"] };
  const subs = {
    signin: "Sign in to upload, manage your shares and connect agents.",
    signup: "It takes a few seconds.",
    setup: "Create the first account. It becomes the administrator, and you can configure everything from here.",
  };
  const isNew = mode !== "signin";
  app.innerHTML = `
    <div class="card narrow">
      <h1>${h(titles[mode])}</h1>
      <p class="muted">${h(subs[mode])}</p>
      <form id="f">
        ${isNew ? `<label for="a-user">Username</label><input id="a-user" name="username" autocomplete="username" required minlength="3">
                   <label for="a-mail">Email</label><input id="a-mail" name="email" type="email" autocomplete="email" required>`
                : `<label for="a-login">Username or email</label><input id="a-login" name="login" autocomplete="username" required>`}
        <label for="a-pw">Password</label><input id="a-pw" name="password" type="password" autocomplete="${isNew ? "new-password" : "current-password"}" required ${isNew ? 'minlength="8"' : ""}>
        <div class="field-error" id="a-err" role="alert" hidden></div>
        <div style="margin-top:20px"><button class="btn block">${mode === "signin" ? "Sign in" : mode === "setup" ? "Create admin account" : "Create account"}</button></div>
      </form>
      ${mode === "signin" && i["shares.allow_registration"] ? `<p class="small muted center">No account? <a href="/signup" data-link>Sign up</a></p>` : ""}
      ${mode === "signup" ? `<p class="small muted center">Have an account? <a href="/signin" data-link>Sign in</a></p>` : ""}
    </div>`;
  $("#f").onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const path = { signin: "/api/v1/auth/login", signup: "/api/v1/auth/register", setup: "/api/v1/auth/setup" }[mode];
    try {
      const r = await api("POST", path, f);
      S.token = r.token; S.me = r.user;
      localStorage.setItem("session", r.token);
      await countNewReceived();
      if (mode === "setup") {
        S.info.setup_required = false;
        toast("You're the admin. Set the public address and branding here.", "ok");
        return go("/admin/settings");
      }
      const next = new URLSearchParams(location.search).get("next");
      go(next && next.startsWith("/") ? next : "/upload");
    } catch (err) {
      const box = $("#a-err");
      box.textContent = err.message;
      box.hidden = false;
      $("#a-pw").select();
    }
  };
}

// ------------------------------------------------------------------ expirations

const EXPIRATIONS = [["1h", "1 hour", 3600], ["1d", "1 day", 86400], ["7d", "1 week", 604800], ["30d", "1 month", 2592000],
  ["3mo", "3 months", 7776000], ["1y", "1 year", 31536000], ["never", "Never", Infinity]];
function parseDuration(s) {
  const m = /^(\d+)\s*([a-z]*)$/i.exec(String(s || "").trim().replace(/-/g, ""));
  if (!m || m[1] === "0") return 0;
  const mult = { m: 60, h: 3600, d: 86400, w: 604800, mo: 2592000, y: 31536000, "": 86400 };
  const u = m[2].toLowerCase();
  const key = u.startsWith("mo") ? "mo" : u.startsWith("mi") ? "m" : u[0] || "";
  return Number(m[1]) * (mult[key] || 86400);
}
function expirationOptions(selected, { never = true, fromNow = false } = {}) {
  const maxSecs = parseDuration(S.info["shares.max_expiration"]);
  return EXPIRATIONS.filter(([v, , secs]) => (!maxSecs || secs <= maxSecs) && (never || v !== "never"))
    .map(([v, l]) => `<option value="${v}" ${v === selected ? "selected" : ""}>${l}${fromNow && v !== "never" ? " from now" : ""}</option>`).join("");
}
/** When a share with this expiration would stop working, or 0 for never. */
function expiryTs(v) {
  const e = EXPIRATIONS.find(([k]) => k === v);
  return !e || e[2] === Infinity ? 0 : Math.floor(Date.now() / 1000) + e[2];
}

// ------------------------------------------------------------------ uploading

/**
 * Uploads files as soon as they are added. A new share is created as a draft on the first file
 * (or `existing` is filled), files go up one at a time, and `finish` applies the options and
 * publishes the draft. Drafts nobody finishes are removed by the server's hourly clean-up.
 */
function uploader({ reverseToken = null, existing = null, customId = () => "", alive = () => true, changed = () => {} } = {}) {
  const chunk = Number(S.info["shares.chunk_size"]) || 10_000_000;
  const U = { files: [], share: existing, running: null, startError: null, finishing: false };
  const owner = (s = U.share) => ({ headers: s && s.owner_key ? { "X-Owner-Key": s.owner_key } : {} });
  const url = (suffix = "", s = U.share) => `/api/v1/shares/${encodeURIComponent(s.id)}${suffix}`;
  U.live = () => U.files.filter((f) => f.status !== "removed");
  U.stats = () => {
    const l = U.live();
    return {
      count: l.length,
      done: l.filter((f) => f.status === "done").length,
      failed: l.filter((f) => f.status === "failed").length,
      bytes: l.reduce((a, f) => a + f.file.size, 0),
      sent: l.reduce((a, f) => a + (f.status === "done" ? f.file.size : (f.file.size * f.pct) / 100), 0),
    };
  };
  const dropRemote = (f, s = U.share) =>
    api("DELETE", url(`/files/${encodeURIComponent(f.id)}`, s), undefined, owner(s)).catch((e) => toast(e.message, "bad"));

  const uploadOne = async (f) => {
    f.status = "uploading"; changed();
    let offset = 0;
    try {
      do {
        const part = f.file.slice(offset, offset + chunk);
        const q = new URLSearchParams({ name: f.file.name, offset: String(offset), final: String(offset + part.size >= f.file.size) });
        if (f.id) q.set("file_id", f.id);
        const r = await api("PUT", url(`/files?${q}`), part, owner());
        f.id = r.file_id; offset = r.received_bytes;
        f.pct = f.file.size ? Math.round((offset / f.file.size) * 100) : 100;
        changed();
      } while (offset < f.file.size && f.status !== "removed");
      // Removed mid-upload: a finished file is deleted; a partial one is dropped by the server.
      if (f.status === "removed") { if (offset >= f.file.size) await dropRemote(f); return; }
      f.status = "done";
    } catch (e) {
      if (f.status !== "removed") Object.assign(f, { status: "failed", error: e.message });
    }
    changed();
  };
  const pump = async () => {
    try {
      if (!U.share) {
        U.share = await api("POST", "/api/v1/shares", { id: customId() || undefined, reverse_share_token: reverseToken || undefined });
        changed();
      }
      U.startError = null;
      let f;
      while (alive() && (f = U.files.find((x) => x.status === "queued"))) await uploadOne(f);
    } catch (e) {
      U.startError = e; // e.g. the custom link is taken: files stay queued until the next attempt
      if (!U.finishing) toast(e.message, "bad");
    }
  };
  const discardIfEmpty = async () => {
    if (existing || !U.share || U.running || U.finishing || U.live().length) return;
    const s = U.share;
    U.share = null;
    changed();
    await api("DELETE", url("", s), undefined, owner(s)).catch(() => {});
  };
  // One upload loop at a time.
  U.start = () => U.running || (U.running = pump().finally(async () => { U.running = null; await discardIfEmpty(); changed(); }));
  U.settle = async () => { await U.start(); while (U.running) await U.running; };
  U.add = (list) => {
    for (const file of list) U.files.push({ file, pct: 0, status: "queued", id: "", error: "" });
    changed();
    U.start();
  };
  U.remove = (f) => {
    const was = f.status;
    f.status = "removed";
    changed();
    if (was === "done") dropRemote(f).then(discardIfEmpty); else discardIfEmpty();
  };
  U.retry = (f) => { Object.assign(f, { status: "queued", pct: 0, id: "", error: "" }); changed(); U.start(); };
  /** Waits for running uploads, then applies `patch` and publishes. The draft survives errors. */
  U.finish = async (patch) => {
    U.finishing = true;
    try {
      await U.settle();
      if (!U.share) throw U.startError || new Error("The upload could not start");
      if (U.live().some((f) => f.status === "failed")) throw new Error("Some files failed to upload: retry or remove them first");
      if (Object.keys(patch).length) await api("PATCH", url(), patch, owner());
      const done = await api("POST", url("/complete"), undefined, owner());
      done.owner_key = U.share.owner_key;
      return done;
    } finally {
      U.finishing = false;
    }
  };
  return U;
}

function dropZone(prefix = "") {
  return `<div class="drop" id="${prefix}drop"><span class="drop-text">Drop files here or</span>
    <button type="button" class="btn secondary" id="${prefix}choose">Choose files</button><input type="file" id="${prefix}picker" multiple hidden></div>`;
}
function bindDrop(root, prefix, add) {
  const drop = $(`#${prefix}drop`, root), picker = $(`#${prefix}picker`, root);
  $(`#${prefix}choose`, root).onclick = (e) => { e.stopPropagation(); picker.click(); };
  drop.onclick = () => picker.click();
  picker.onchange = () => { add(picker.files); picker.value = ""; };
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); add(e.dataTransfer.files); };
}
function uploadRows(U) {
  return U.files.map((f, n) => {
    if (f.status === "removed") return "";
    const k = kind({ name: f.file.name, mime: f.file.type });
    const state = f.status === "done" ? `<span class="ok-text">✓</span> ` : f.status === "queued" ? "Waiting · " : f.status === "uploading" ? `${f.pct}% · ` : "";
    return `<div class="file"><div class="ext ${k.cls}">${h(k.tag)}</div>
      <div class="name">${h(f.file.name)}<div class="progress ${f.status === "done" ? "ok" : ""}"><div style="width:${f.status === "done" ? 100 : f.pct}%"></div></div>
        ${f.status === "failed" ? `<div class="field-error">${h(f.error)} <button type="button" class="btn ghost small" data-retry="${n}">Retry</button></div>` : ""}</div>
      <div class="meta">${state}${size(f.file.size)}</div>
      <button type="button" class="btn ghost small" data-rm="${n}" aria-label="Remove ${h(f.file.name)}">✕</button></div>`;
  }).join("");
}
function bindUploadRows(root, U) {
  $$("[data-rm]", root).forEach((b) => (b.onclick = () => U.remove(U.files[Number(b.dataset.rm)])));
  $$("[data-retry]", root).forEach((b) => (b.onclick = () => U.retry(U.files[Number(b.dataset.retry)])));
}
function uploadStatus(U) {
  const st = U.stats();
  if (!st.count) return { text: "", left: "", pct: 0 };
  if (!U.share && U.startError && !U.running) return { text: "Upload paused: " + U.startError.message, left: "", pct: 0, bad: true };
  if (st.failed) return { text: `${st.failed} failed`, left: "", pct: Math.round((st.sent / (st.bytes || 1)) * 100), bad: true };
  if (st.done < st.count) return { text: `Uploading ${Math.min(st.done + 1, st.count)} of ${st.count}`, left: `${size(st.bytes - st.sent)} left`, pct: Math.round((st.sent / (st.bytes || 1)) * 100) };
  return { text: st.count === 1 ? "File uploaded" : "All files uploaded", left: "", pct: 100 };
}

function uploadPage(app) {
  const i = S.info;
  app.innerHTML = `
    <div class="up-grid">
      <div class="card up-main" id="card">
        <h1>Share files</h1>
        ${dropZone()}
        <div class="files" id="files"></div>
        <label for="o-name">Title</label><input id="o-name" maxlength="200" placeholder="Optional: we use the file names">
        <div class="chips" role="group" aria-label="Options">
          <label class="chip on">⏱ Expires: <select id="o-exp" aria-label="Expires">${expirationOptions(i["shares.default_expiration"])}</select>▾</label>
          <button type="button" class="chip" data-opt="pw" aria-pressed="false">🔒 Password</button>
          <button type="button" class="chip" data-opt="views" aria-pressed="false">👁 Limit views</button>
          ${i["email.recipients_enabled"] ? `<button type="button" class="chip" data-opt="rcpt" aria-pressed="false">✉ Email it</button>` : ""}
          <button type="button" class="chip" data-opt="id" aria-pressed="false">🔗 Custom link</button>
        </div>
        <div class="opt" data-for="pw" hidden><label for="o-pw">Password</label><input id="o-pw" type="password" autocomplete="new-password" placeholder="Recipients need this to open the share"></div>
        <div class="opt" data-for="views" hidden><label for="o-views">Stop working after</label>
          <div class="row nowrap"><input id="o-views" type="number" min="1" value="3" style="max-width:110px"><span class="muted">views</span></div></div>
        <div class="opt" data-for="rcpt" hidden><label for="o-rcpt">Email the link to <span class="hint">(comma separated)</span></label><input id="o-rcpt" type="text" placeholder="ana@example.com, bo@example.com"></div>
        <div class="opt" data-for="id" hidden><label for="o-id">Custom link <span class="hint">(choose it before adding files)</span></label>
          <div class="prefix-input"><span>${h(baseUrl().replace(/^https?:\/\//, ""))}/s/</span><input id="o-id" placeholder="q3-report"></div></div>
        <label for="o-desc">Message <span class="hint">(optional)</span></label><textarea id="o-desc" placeholder="Shown to recipients above the files"></textarea>
      </div>
      <aside class="card up-side" id="side" aria-live="polite"></aside>
    </div>`;
  const card = $("#card");
  let goLabel = "Create share";
  const optOn = (k) => { const b = $(`[data-opt="${k}"]`); return !!b && b.classList.contains("on"); };
  const optVal = (k, id) => (optOn(k) ? $(id).value.trim() : "");
  const U = uploader({ customId: () => optVal("id", "#o-id"), alive: () => card.isConnected, changed: () => draw() });

  // Built once: leaving a field fires `change` between a button's mousedown and mouseup, and a
  // button re-created at that moment never receives the click.
  $("#side").innerHTML = `<div class="eyebrow">Your link</div><div id="side-link"></div><div id="side-status"></div>
    <ul class="facts" id="side-facts"></ul><button class="btn big block" id="go" disabled></button><div class="muted small center hint-line" id="side-hint"></div>`;
  let shownLink;
  const drawSide = () => {
    const st = U.stats(), status = uploadStatus(U);
    const exp = $("#o-exp").value, pw = optVal("pw", "#o-pw"), views = Number(optVal("views", "#o-views")) || 0, rcpt = optVal("rcpt", "#o-rcpt");
    const link = (U.share && U.share.url) || "";
    if (link !== shownLink) {
      shownLink = link;
      $("#side-link").innerHTML = link
        ? `<div class="linkline"><span class="mono">${h(link.replace(/^https?:\/\//, ""))}</span>
             <button class="btn ghost small" data-copy="${h(link)}" data-copy-msg="Link copied. It works once you create the share.">Copy</button></div>
           <div class="muted small">Works for recipients once you create the share</div>`
        : `<div class="linkline muted">Appears when you add files</div>`;
      bindCopy($("#side-link"));
    }
    $("#side-status").innerHTML = st.count
      ? `<div class="spread status-line"><b class="${status.bad ? "bad-text" : ""}">${h(status.text)}</b><span class="muted small">${h(status.left)}</span></div>
         <div class="progress"><div style="width:${status.pct}%"></div></div>` : "";
    $("#side-facts").innerHTML = `
      <li>${pw ? "🔒 Password protected" : "Anyone with the link"}</li>
      <li>${exp === "never" ? "Never expires" : "Expires " + fmtDate(expiryTs(exp))}</li>
      <li>${views ? `Stops after ${plural(views, "view")}` : "Unlimited views"}</li>
      ${rcpt ? `<li>✉ Emailed to ${h(rcpt)}</li>` : ""}`;
    const go = $("#go");
    setText(go, goLabel);
    go.disabled = !st.count || st.bytes > i["shares.max_size"] || U.finishing;
    $("#side-hint").innerHTML = st.bytes > i["shares.max_size"] ? `<span class="bad-text">Over the ${size(i["shares.max_size"])} limit</span>`
      : st.count && st.done < st.count ? "Click any time; we finish uploading first" : `Up to ${size(i["shares.max_size"])} per share`;
  };
  const draw = () => {
    if (!card.isConnected) return;
    $("#files").innerHTML = uploadRows(U);
    bindUploadRows($("#files"), U);
    $("#o-name").placeholder = fallbackTitle(U.live().map((f) => f.file.name)) || "Optional: we use the file names";
    // The link id is fixed when the draft is created, so a custom link locks while files exist.
    const idIn = $("#o-id");
    if (U.share && !idIn.readOnly) { idIn.dataset.typed = idIn.value; idIn.value = U.share.id; idIn.readOnly = true; }
    if (!U.share && idIn.readOnly) { idIn.value = idIn.dataset.typed || ""; idIn.readOnly = false; }
    drawSide();
  };
  $$("[data-opt]").forEach((b) => (b.onclick = () => {
    const on = !b.classList.contains("on");
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
    const box = $(`.opt[data-for="${b.dataset.opt}"]`);
    box.hidden = !on;
    if (on) $("input", box).focus();
    drawSide();
  }));
  card.addEventListener("input", drawSide);
  card.addEventListener("change", drawSide);
  $("#go").onclick = () => finish();
  $("#o-id").onchange = () => { if (!U.share && U.files.some((f) => f.status === "queued")) U.start(); };
  bindDrop(card, "", U.add);

  const finish = async () => {
    goLabel = "Finishing upload…";
    drawSide();
    $("#go").disabled = true;
    const patch = { name: $("#o-name").value.trim(), description: $("#o-desc").value.trim(), expiration: $("#o-exp").value };
    const pw = optVal("pw", "#o-pw"), views = Number(optVal("views", "#o-views")), rcpt = optVal("rcpt", "#o-rcpt");
    if (optOn("pw") && !pw) { toast("Enter a password, or turn the password option off", "bad"); goLabel = "Create share"; return drawSide(); }
    if (pw) patch.password = pw;
    if (views) patch.max_views = views;
    if (rcpt) patch.recipients = rcpt.split(",").map((s) => s.trim()).filter(Boolean);
    try {
      const done = await U.finish(patch);
      showDone(app, done, { password: pw, emailed: patch.recipients || [] });
    } catch (e) {
      toast(e.message, "bad");
      goLabel = "Create share";
      drawSide();
    }
  };
  draw();
}

function showDone(app, s, { password = "", emailed = [] } = {}) {
  app.innerHTML = `
    <div class="card narrow center">
      <div class="success-ico">✓</div>
      <h1>Your share is ready</h1>
      <p class="muted">${h(shareTitle(s))}<br>${plural(s.file_count, "file")}, ${size(s.size)} · ${s.expires_at ? `expires ${h(fmtDate(s.expires_at))} (${when(s.expires_at)})` : "never expires"}</p>
      <div class="linkbox"><input readonly value="${h(s.url)}" id="lnk" aria-label="Share link"><button class="btn" data-copy="${h(s.url)}" data-copy-msg="Link copied">Copy link</button></div>
      ${password ? `<div class="notice">🔒 Recipients need the password too.
        <button class="btn secondary small" data-copy="${h(`${s.url}\nPassword: ${password}`)}" data-copy-msg="Link and password copied">Copy link + password</button></div>` : ""}
      ${s.max_views ? `<p class="muted small">Stops working after ${plural(s.max_views, "view")}.</p>` : ""}
      ${emailed.length ? `<p class="muted small">✉ Link emailed to ${h(emailed.join(", "))}</p>` : ""}
      <div class="row center-row"><a class="btn secondary" href="/s/${encodeURIComponent(s.id)}" data-link>Open share</a>
        <a class="btn ghost" href="/upload" data-link>Share more files</a></div>
    </div>`;
  bindCopy(app);
  $("#lnk").select();
}

// ------------------------------------------------------------------ upload links (visitor side)

async function reverseUploadPage(app, token) {
  let info;
  try {
    info = await api("GET", `/api/v1/reverse-shares/${encodeURIComponent(token)}`);
  } catch (e) {
    return gone(app, "This upload link isn't available",
      e.status === 404 ? "It may have expired, been used up, or been deleted. Ask the person who sent it for a new one." : e.message);
  }
  const who = info.owner || "The owner";
  app.innerHTML = `
    <div class="card narrow wide-ish" id="card">
      <div class="who"><div class="avatar">${initial(who)}</div>
        <div><div class="muted small">${h(who)} asked you for</div><h1>${h(info.name || "Files")}</h1></div></div>
      <p class="muted small">Up to ${size(info.max_share_size)} · link works until ${h(fmtDate(info.expires_at))}</p>
      ${dropZone()}
      <div class="files" id="files"></div>
      ${info.simplified ? "" : `
        <label for="r-from">Your name or email</label><input id="r-from" autocomplete="email" maxlength="200" placeholder="So ${h(who)} knows who sent this">
        <label for="r-note">Note for ${h(who)} <span class="hint">(optional)</span></label><textarea id="r-note" maxlength="4000"></textarea>`}
      <div class="spread status-line" id="up-status" style="margin-bottom:12px"></div>
      <button class="btn big block" id="go" disabled>Send to ${h(who)}</button>
      <div class="muted small center hint-line">Only ${h(who)} gets what you send</div>
    </div>`;
  const card = $("#card");
  let goLabel = `Send to ${who}`;
  const U = uploader({ reverseToken: token, alive: () => card.isConnected, changed: () => draw() });
  const draw = () => {
    if (!card.isConnected) return;
    $("#files").innerHTML = uploadRows(U);
    bindUploadRows($("#files"), U);
    const st = U.stats(), status = uploadStatus(U);
    $("#up-status").innerHTML = st.count ? `<b class="${status.bad ? "bad-text" : ""}">${h(status.text)}</b><span class="muted small">${h(status.left)}</span>` : "";
    const go = $("#go");
    setText(go, goLabel);
    go.disabled = !st.count || st.bytes > info.max_share_size || U.finishing;
  };
  bindDrop(card, "", U.add);
  $("#go").onclick = async () => {
    goLabel = "Sending…";
    U.finishing = true; // keeps the button disabled during the redraws below
    draw();
    const patch = {};
    const from = $("#r-from"), note = $("#r-note");
    if (from && from.value.trim()) patch.sender = from.value.trim();
    if (note && note.value.trim()) patch.description = note.value.trim();
    try {
      const done = await U.finish(patch);
      showSent(app, info, who, done);
    } catch (e) {
      toast(e.message, "bad");
      goLabel = `Send to ${who}`;
      draw();
    }
  };
  draw();
}

function showSent(app, info, who, s) {
  const more = info.remaining_uses > 1;
  app.innerHTML = `
    <div class="card narrow center">
      <div class="success-ico">✓</div>
      <h1>Sent to ${h(who)}</h1>
      <p class="muted">${plural(s.file_count, "file")} · ${size(s.size)}<br>${h(fallbackTitle(s.files.map((f) => f.name)))}</p>
      <p>${info.notify ? `${h(who)} has been notified.` : `${h(who)} can see them now.`}<br><span class="muted">You can close this page.</span></p>
      ${more ? `<a class="btn ghost" href="${h(location.pathname)}" data-link>Send more files</a>` : ""}
    </div>`;
}

// ------------------------------------------------------------------ share page (recipients)

async function sharePage(app, id) {
  const tokKey = "share_tok_" + id;
  const tok = sessionStorage.getItem(tokKey) || "";
  const enc = encodeURIComponent(id);
  try {
    const share = await api("GET", `/api/v1/shares/${enc}`, undefined, { headers: tok ? { "X-Share-Token": tok } : {}, keepToken: true });
    // The owner sees a protected share without a token, but plain download links need one (free for owners).
    if ((share.has_password || share.max_views) && !tok) {
      try {
        const r = await api("POST", `/api/v1/shares/${enc}/token`, {}, { keepToken: true });
        sessionStorage.setItem(tokKey, r.token);
        return drawShare(app, share, r.token);
      } catch {}
    }
    drawShare(app, share, tok);
  } catch (e) {
    if (e.code === "share_token_required") {
      if (e.data && e.data.has_password) return passwordPrompt(app, id);
      try {
        const r = await api("POST", `/api/v1/shares/${enc}/token`, {});
        sessionStorage.setItem(tokKey, r.token);
        return sharePage(app, id);
      } catch (e2) { return shareGone(app, e2); }
    }
    shareGone(app, e);
  }
}
function gone(app, title, text) {
  app.innerHTML = `<div class="card narrow center"><div class="gone-ico" aria-hidden="true">⌀</div><h1>${h(title)}</h1><p class="muted">${h(text)}</p>
    ${S.me ? `<a class="btn secondary" href="/shares" data-link>Go to your shares</a>` : ""}</div>`;
}
/** Explains why a share can't be opened, by the server's error code. */
function shareGone(app, e) {
  const [title, text] = {
    share_expired: ["This share has expired", "Links stop working on the date the sender chose. Ask them to share the files again."],
    share_removed: ["This share was removed", e.message],
    share_max_views_exceeded: ["This share reached its view limit", "It could only be opened a set number of times. Ask the sender for a new link."],
  }[e.code] || ["We couldn't find this share", "The link may be mistyped, or the sender deleted the share. Check the link, or ask the sender for a new one."];
  gone(app, title, text);
}
function passwordPrompt(app, id) {
  app.innerHTML = `<div class="card narrow"><div class="lock-ico" aria-hidden="true">🔒</div><h1>This share is protected</h1>
    <p class="muted">Enter the password the sender gave you.</p>
    <form id="pf" novalidate><label for="pw">Password</label>
      <div class="pw-wrap"><input type="password" id="pw" autocomplete="off" aria-describedby="pw-err">
        <button type="button" class="btn ghost small" id="pw-show" aria-label="Show password">Show</button></div>
      <div class="field-error" id="pw-err" role="alert" hidden></div>
      <div style="margin-top:18px"><button class="btn block">Open share</button></div></form></div>`;
  const pw = $("#pw"), err = $("#pw-err");
  pw.focus();
  $("#pw-show").onclick = (e) => {
    const show = pw.type === "password";
    pw.type = show ? "text" : "password";
    e.target.textContent = show ? "Hide" : "Show";
    e.target.setAttribute("aria-label", show ? "Hide password" : "Show password");
  };
  pw.oninput = () => { err.hidden = true; pw.removeAttribute("aria-invalid"); };
  $("#pf").onsubmit = async (e) => {
    e.preventDefault();
    const fail = (msg) => { err.textContent = msg; err.hidden = false; pw.setAttribute("aria-invalid", "true"); pw.focus(); pw.select(); };
    if (!pw.value) return fail("Enter the password.");
    try {
      const r = await api("POST", `/api/v1/shares/${encodeURIComponent(id)}/token`, { password: pw.value });
      sessionStorage.setItem("share_tok_" + id, r.token);
      sharePage(app, id);
    } catch (e2) {
      if (e2.code === "wrong_password") return fail("That password isn't right. Check it with the sender.");
      if (e2.code === "share_password_required") return fail("Enter the password.");
      shareGone(app, e2);
    }
  };
}

function drawShare(app, s, tok) {
  const q = tok ? `token=${encodeURIComponent(tok)}` : "";
  const withTok = (url, extra = "") => { const p = [extra, q].filter(Boolean).join("&"); return p ? url + (url.includes("?") ? "&" : "?") + p : url; };
  const n = s.file_count;
  const mine = S.me && s.creator === S.me.username;
  const headline = mine ? `You shared ${plural(n, "file")}`
    : s.sender ? `${s.sender} sent you ${plural(n, "file")}`
    : s.creator ? `${s.creator} shared ${plural(n, "file")} with you` : `${plural(n, "file")} shared with you`;
  const from = s.sender || s.creator || "";
  const primary = n === 1 ? `<a class="btn big" href="${h(withTok(s.files[0].download_url))}">↓ Download · ${size(s.size)}</a>`
    : s.zip_url ? `<a class="btn big" href="${h(withTok(s.zip_url))}">↓ Download all · ${size(s.size)}</a>`
    : `<button class="btn big" disabled title="The zip of all files is still being prepared">Preparing download…</button>`;
  const pills = [
    s.expires_at ? `⏱ Expires ${when(s.expires_at)}` : "Never expires",
    `${plural(n, "file")} · ${size(s.size)}`,
    s.has_password ? "🔒 Protected" : "",
    s.max_views ? `${plural(Math.max(0, s.max_views - s.views), "view")} left` : "",
  ].filter(Boolean).map((t) => `<span class="pill">${h(t)}</span>`).join("");
  app.innerHTML = `
    <div class="share-head">
      <div class="who">${from ? `<div class="avatar">${initial(from)}</div>` : ""}
        <div><div class="headline">${h(headline)}</div><div class="muted small">Sent ${when(s.created_at)}</div></div></div>
      <div class="row">${primary}<button class="btn ghost" data-copy="${h(s.url)}" data-copy-msg="Link copied">Copy link</button></div>
    </div>
    <h1 class="share-title">${h(shareTitle(s))}</h1>
    <div class="pills">${pills}</div>
    ${s.description ? `<blockquote class="quote">${h(s.description)}</blockquote>` : ""}
    <div class="fgrid">
      ${s.files.map((f, i) => {
        const k = kind(f);
        const thumb = k.preview === "image" ? `<img loading="lazy" alt="" src="${h(withTok(f.view_url))}">`
          : k.preview === "text" ? `<pre class="thumb-text" data-text="${i}"></pre>`
          : `<span class="thumb-tag ${k.cls}">${h(k.tag)}</span>`;
        return `<div class="fcard">
          <${k.preview ? `button type="button" data-preview="${i}" aria-label="Preview ${h(f.name)}"` : "div"} class="thumb">${thumb}</${k.preview ? "button" : "div"}>
          <div class="fname" title="${h(f.name)}">${h(f.name)}</div>
          <div class="muted small">${h(k.label)} · ${size(f.size)}</div>
          <div class="row nowrap fbtns">
            ${k.preview ? `<button class="btn secondary small" data-preview="${i}">Preview</button>` : ""}
            <a class="btn outline small" href="${h(withTok(f.download_url))}">↓ Download</a></div></div>`;
      }).join("")}
    </div>
    ${s.expires_at ? `<p class="muted small center" style="margin-top:28px">These files are deleted automatically on ${h(fmtDate(s.expires_at))}.</p>` : ""}`;
  bindCopy(app);
  // First lines of text files, as their thumbnail.
  $$("[data-text]", app).forEach(async (el) => {
    const f = s.files[Number(el.dataset.text)];
    try {
      const r = await api("GET", withTok(f.text_url, "offset=0&limit=600"), undefined, { keepToken: true });
      if (r.encoding === "utf8") el.textContent = r.content;
    } catch {}
  });
  $$("[data-preview]", app).forEach((b) => (b.onclick = () => previewFile(s.files[Number(b.dataset.preview)], withTok)));
}

function previewFile(f, withTok) {
  const k = kind(f), view = h(withTok(f.view_url));
  const body = k.preview === "image" ? `<img class="pv-media" src="${view}" alt="${h(f.name)}">`
    : k.preview === "pdf" ? `<iframe class="pv-frame" src="${view}" title="${h(f.name)}"></iframe>`
    : k.preview === "video" ? `<video class="pv-media" src="${view}" controls autoplay></video>`
    : k.preview === "audio" ? `<audio src="${view}" controls autoplay style="width:100%"></audio>`
    : `<pre class="pv-text" id="pv-text">Loading…</pre>`;
  modal(f.name, `${body}<div class="row end" style="margin-top:14px"><a class="btn ghost" href="${view}" target="_blank" rel="noopener">Open in new tab ↗</a>
    <a class="btn" href="${h(withTok(f.download_url))}">↓ Download · ${size(f.size)}</a></div>`, async (b) => {
    const pre = $("#pv-text", b);
    if (!pre) return;
    try {
      const r = await api("GET", withTok(f.text_url, "offset=0&limit=200000"), undefined, { keepToken: true });
      pre.textContent = r.encoding === "utf8" ? r.content + (r.truncated ? "\n\n… (download for the rest)" : "") : "This file isn't text. Download it to open it.";
    } catch (e) { pre.textContent = e.message; }
  }, { wide: true });
}

// ------------------------------------------------------------------ Shares hub

const HUB_TABS = [["sent", "/shares", "Sent"], ["received", "/shares/received", "Received"], ["links", "/shares/links", "Upload links"]];

async function sharesHub(app, tab) {
  app.innerHTML = `<div class="card"><div class="spread"><h1>Shares</h1><div id="hub-action"></div></div>
    <div class="utabs" role="tablist">${HUB_TABS.map(([t, href, label]) =>
      `<a href="${href}" data-link role="tab" aria-selected="${t === tab}" class="${t === tab ? "on" : ""}" id="tab-${t}">${label}</a>`).join("")}</div>
    <div id="hub"><div class="muted">Loading…</div></div></div>`;
  const [{ shares }, { reverse_shares }] = await Promise.all([api("GET", "/api/v1/shares"), api("GET", "/api/v1/reverse-shares")]);
  const received = reverse_shares.flatMap((r) => r.shares.map((s) => Object.assign(s, { via: r }))).sort((a, b) => b.created_at - a.created_at);
  const seen = Number(localStorage.getItem("seen_received:" + S.me.id)) || 0;
  const fresh = received.filter((s) => s.created_at > seen).length;
  const count = (t, n, dot) => { const el = $("#tab-" + t); if (el) el.insertAdjacentHTML("beforeend", ` <span class="count">${n}</span>${dot ? '<span class="dot"></span>' : ""}`); };
  count("sent", shares.length);
  count("received", received.length, fresh && tab !== "received");
  count("links", reverse_shares.length);
  const reload = () => sharesHub(app, tab);
  if (tab === "sent") return sentTab(shares, reload);
  if (tab === "received") {
    receivedTab(received, seen, reload);
    markReceivedSeen();
    return nav();
  }
  linksTab(reverse_shares, reload);
}

function fileIcon(s) {
  if (s.file_count > 1) return `<span class="ext multi" title="${plural(s.file_count, "file")}"><b>${s.file_count}</b>files</span>`;
  const k = kind(s.files[0] || { name: "" });
  return `<span class="ext ${k.cls}">${h(k.tag)}</span>`;
}
function typeList(s) {
  return [...new Set(s.files.map((f) => kind(f).tag.toUpperCase()))].slice(0, 4).join(", ");
}

function sentTab(shares, reload) {
  $("#hub-action").innerHTML = `<a class="btn" href="/upload" data-link>+ New share</a>`;
  if (!shares.length) {
    $("#hub").innerHTML = `<div class="empty"><b>Nothing shared yet</b><p>Upload files to get a link you can send to anyone.</p><a class="btn" href="/upload" data-link>Share files</a></div>`;
    return;
  }
  const agents = shares.some((s) => s.created_via);
  $("#hub").innerHTML = `
    <div class="toolbar">
      <input class="search" id="q" placeholder="Search title, file or link" aria-label="Search shares">
      <div class="chips" role="group" aria-label="Filter">
        <button type="button" class="chip on" data-f="all" aria-pressed="true">All</button>
        <button type="button" class="chip" data-f="protected" aria-pressed="false">🔒 Protected</button>
        ${agents ? `<button type="button" class="chip" data-f="agents" aria-pressed="false">From agents</button>` : ""}
      </div>
      <select id="sort" aria-label="Sort"><option value="new">Newest</option><option value="exp">Expiring soon</option><option value="big">Largest</option></select>
    </div>
    <div class="table" role="table" aria-label="Shares you sent">
      <div class="trow thead" role="row"><span></span><span role="columnheader">Title</span><span role="columnheader">Status</span>
        <span role="columnheader" class="num">Views</span><span role="columnheader" class="num">Size</span><span></span></div>
      <div id="rows"></div>
    </div>`;
  let filter = "all";
  const draw = () => {
    const q = $("#q").value.toLowerCase();
    const sort = $("#sort").value;
    const list = shares
      .filter((s) => filter === "all" || (filter === "protected" ? s.has_password || s.max_views : !!s.created_via))
      .filter((s) => !q || [shareTitle(s), s.id, s.url, ...s.files.map((f) => f.name)].join(" ").toLowerCase().includes(q))
      .sort((a, b) => sort === "big" ? b.size - a.size
        : sort === "exp" ? (a.expires_at || Infinity) - (b.expires_at || Infinity) : b.created_at - a.created_at);
    $("#rows").innerHTML = list.length ? list.map((s) => {
      const sub = s.created_via
        ? `by ${h(s.created_via)}${s.metadata && s.metadata.task ? " · task " + h(s.metadata.task) : ""}`
        : s.file_count > 1 ? `${plural(s.file_count, "file")} · ${h(typeList(s))}` : h(kind(s.files[0]).label);
      const pills = [
        s.has_password ? `<span class="pill" title="Password protected">🔒</span>` : "",
        s.created_via ? `<span class="pill accent">agent</span>` : "",
        s.max_views ? `<span class="pill">${s.views}/${s.max_views} views</span>` : "",
        `<span class="pill">${s.expires_at ? "Expires " + inShort(s.expires_at) : "No expiry"}</span>`,
      ].join("");
      return `<div class="trow" role="row" data-id="${h(s.id)}">
        <span>${fileIcon(s)}</span>
        <span class="tcell-title"><a href="/s/${encodeURIComponent(s.id)}" data-link>${h(shareTitle(s))}</a><span class="muted small">${sub}</span></span>
        <span class="pills">${pills}</span>
        <span class="num">${s.views}</span><span class="num">${size(s.size)}</span>
        <span class="row nowrap end">
          <button class="btn ghost small icon" data-copy="${h(s.url)}" data-copy-msg="Link copied" aria-label="Copy link" title="Copy link">⧉</button>
          <button class="btn ghost small icon" data-menu="${h(s.id)}" aria-haspopup="menu" aria-expanded="false" aria-label="More actions" title="More">⋯</button></span>
      </div>`;
    }).join("") : `<div class="empty">No shares match.</div>`;
    bindCopy($("#rows"));
    $$("[data-menu]", $("#rows")).forEach((b) => (b.onclick = () => shareMenu(b, shares.find((s) => s.id === b.dataset.menu), reload)));
  };
  $("#q").oninput = draw;
  $("#sort").onchange = draw;
  $$("[data-f]").forEach((b) => (b.onclick = () => {
    filter = b.dataset.f;
    $$("[data-f]").forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-pressed", String(x === b)); });
    draw();
  }));
  draw();
}

function shareMenu(anchor, s, reload, { admin = false } = {}) {
  popMenu(anchor, [
    { label: "Open share page", run: () => go("/s/" + encodeURIComponent(s.id)) },
    ...(admin ? [] : [
      { label: "Edit details", run: () => editShare(s, reload) },
      { label: "Add or remove files", run: () => editFiles(s, reload) },
    ]),
    { label: "Copy link", run: () => copy(s.url, "Link copied") },
    "-",
    { label: "Delete…", danger: true, run: () => deleteShare(s, reload) },
  ]);
}
function deleteShare(s, reload) {
  confirmAction({
    title: "Delete this share?",
    text: `<b>${h(shareTitle(s))}</b> and its ${plural(s.file_count, "file")} are deleted for good. Anyone with the link loses access.`,
    run: async () => { await api("DELETE", `/api/v1/shares/${encodeURIComponent(s.id)}`); toast("Share deleted", "ok"); reload(); },
  });
}

function receivedTab(received, seen, reload) {
  $("#hub-action").innerHTML = `<a class="btn secondary" href="/shares/links" data-link>Ask for files</a>`;
  if (!received.length) {
    $("#hub").innerHTML = `<div class="empty"><b>Nothing received yet</b><p>Make an upload link and send it to someone: what they upload shows up here.</p>
      <a class="btn" href="/shares/links" data-link>Make an upload link</a></div>`;
    return;
  }
  $("#hub").innerHTML = `<div class="table" role="table" aria-label="Files sent to you"><div id="rows">${received.map((s) => {
    const download = s.file_count === 1 ? s.files[0].download_url : s.zip_url;
    return `<div class="trow received" role="row">
      <span>${fileIcon(s)}</span>
      <span class="tcell-title"><span><a href="/s/${encodeURIComponent(s.id)}" data-link>${h(shareTitle(s))}</a>${s.created_at > seen ? ' <span class="pill new">New</span>' : ""}</span>
        <span class="muted small">from <b>${h(s.sender || "someone")}</b> · via “${h(s.via.name || "upload link")}” · ${when(s.created_at)} · ${size(s.size)}</span>
        ${s.description ? `<span class="note">“${h(s.description)}”</span>` : ""}</span>
      <span class="row nowrap end">
        ${download ? `<a class="btn ghost small icon" href="${h(download)}" aria-label="Download" title="Download">↓</a>` : ""}
        <button class="btn ghost small icon" data-menu="${h(s.id)}" aria-haspopup="menu" aria-expanded="false" aria-label="More actions" title="More">⋯</button></span>
    </div>`;
  }).join("")}</div></div>`;
  $$("[data-menu]", $("#hub")).forEach((b) => (b.onclick = () => {
    const s = received.find((x) => x.id === b.dataset.menu);
    popMenu(b, [
      { label: "Open", run: () => go("/s/" + encodeURIComponent(s.id)) },
      "-",
      { label: "Delete…", danger: true, run: () => deleteShare(s, reload) },
    ]);
  }));
}

function linksTab(links, reload) {
  $("#hub-action").innerHTML = `<button class="btn" id="newlink">+ New upload link</button>`;
  $("#newlink").onclick = () => newLinkDialog(reload);
  if (!links.length) {
    $("#hub").innerHTML = `<div class="empty"><b>No upload links yet</b><p>An upload link lets anyone send files to you, without an account.</p>
      <button class="btn" id="newlink2">Make an upload link</button></div>`;
    $("#newlink2").onclick = () => newLinkDialog(reload);
    return;
  }
  $("#hub").innerHTML = `<div class="table" role="table" aria-label="Your upload links"><div id="rows">${links.map((r) => `
    <div class="trow links" role="row">
      <span><span class="ext">⇣</span></span>
      <span class="tcell-title"><b>${h(r.name || "Upload link")}</b>
        <span class="muted small">${plural(r.remaining_uses, "use")} left · expires ${when(r.expires_at)} · up to ${size(r.max_share_size)}${r.notify ? " · emails you" : ""}</span></span>
      <span class="pills">${r.shares.length ? `<a class="pill accent" href="/shares/received" data-link>${r.shares.length} received</a>` : `<span class="pill">Nothing yet</span>`}</span>
      <span class="row nowrap end">
        <button class="btn secondary small" data-copy="${h(r.link)}" data-copy-msg="Upload link copied">Copy link</button>
        <button class="btn ghost small icon" data-menu="${h(r.id)}" aria-haspopup="menu" aria-expanded="false" aria-label="More actions" title="More">⋯</button></span>
    </div>`).join("")}</div></div>`;
  bindCopy($("#hub"));
  $$("[data-menu]", $("#hub")).forEach((b) => (b.onclick = () => {
    const r = links.find((x) => x.id === b.dataset.menu);
    popMenu(b, [
      { label: "Open upload page", run: () => window.open(r.link, "_blank", "noopener") },
      { label: "Copy link", run: () => copy(r.link, "Upload link copied") },
      "-",
      { label: "Delete…", danger: true, run: () => confirmAction({
        title: "Delete this upload link?",
        text: `<b>${h(r.name || "Upload link")}</b> stops working${r.shares.length ? `, and the ${plural(r.shares.length, "share")} received through it ${r.shares.length === 1 ? "is" : "are"} deleted too` : ""}.`,
        run: async () => { await api("DELETE", `/api/v1/reverse-shares/${encodeURIComponent(r.id)}`); toast("Upload link deleted", "ok"); reload(); },
      }) },
    ]);
  }));
}

function newLinkDialog(reload) {
  modal("New upload link", `
    <form id="nf">
      <label for="l-name">What are you asking for?</label><input id="l-name" name="name" placeholder="e.g. Your signed contract" required>
      <div class="cols">
        <div><label for="l-exp">Link works for</label><select id="l-exp" name="expiration">${expirationOptions("7d", { never: false })}</select></div>
        <div><label for="l-uses">Number of uploads</label><input id="l-uses" name="max_uses" type="number" min="1" value="1"></div>
      </div>
      <label for="l-size">Max size <span class="hint">(e.g. 200MB)</span></label><input id="l-size" name="max_share_size" placeholder="${size(S.info["shares.max_size"])}">
      <label class="check"><input type="checkbox" name="simplified"> Simple page: just files, no name or note</label>
      ${S.info.smtp_enabled ? `<label class="check"><input type="checkbox" name="notify" checked> Email me when someone uploads</label>` : ""}
      <div class="row end" style="margin-top:16px"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn">Create link</button></div>
    </form>`, (body, close) => {
    $("#l-name", body).focus();
    $("#nf", body).onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      try {
        const r = await api("POST", "/api/v1/reverse-shares", {
          name: f.name, expiration: f.expiration, max_uses: Number(f.max_uses) || 1,
          max_share_size: f.max_share_size || undefined, simplified: !!f.simplified, notify: !!f.notify,
        });
        body.innerHTML = `<p>Send this link to the person who should upload. What they send shows up under <b>Received</b>.</p>
          <div class="linkbox"><input readonly value="${h(r.link)}" aria-label="Upload link"><button class="btn" data-copy="${h(r.link)}" data-copy-msg="Upload link copied">Copy</button></div>
          <div class="row end"><button class="btn ghost" data-close>Done</button></div>`;
        bindCopy(body);
        $("input", body).select();
        reload();
      } catch (err) { toast(err.message, "bad"); }
    };
  }, { onClose: null });
}

// ------------------------------------------------------------------ editing a share

function editShare(s, done) {
  const current = s.expires_at ? `${fmtDate(s.expires_at)} (${when(s.expires_at)})` : "Never";
  modal("Edit share", `
    <form id="ef">
      <label for="e-name">Title</label><input id="e-name" value="${h(s.name)}" maxlength="200" placeholder="${h(fallbackTitle(s.files.map((f) => f.name)))}">
      <label for="e-desc">Message</label><textarea id="e-desc">${h(s.description)}</textarea>
      <label for="e-exp">Expires</label>
      <select id="e-exp"><option value="" selected>${h(current)}</option><optgroup label="Change to">${expirationOptions(null, { fromNow: true })}</optgroup></select>
      <div class="toggle-row"><label class="switch"><input type="checkbox" id="e-lim" ${s.max_views ? "checked" : ""}> Limit views</label>
        <div class="row nowrap" id="e-lim-box" ${s.max_views ? "" : "hidden"}><span>Stop after</span><input id="e-views" type="number" min="1" value="${s.max_views || 5}" style="max-width:90px">
          <span class="muted">views · ${s.views} used</span></div></div>
      <div class="toggle-row"><label class="switch"><input type="checkbox" id="e-pwon" ${s.has_password ? "checked" : ""}> Require a password</label>
        <div id="e-pw-box" ${s.has_password ? "" : "hidden"}><input id="e-pw" type="password" autocomplete="new-password" aria-label="Password"
          placeholder="${s.has_password ? "Leave empty to keep the current password" : "New password"}"></div></div>
      <div class="row end" style="margin-top:18px"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn">Save</button></div>
    </form>`, (body, close) => {
    const lim = $("#e-lim", body), pwon = $("#e-pwon", body);
    lim.onchange = () => { $("#e-lim-box", body).hidden = !lim.checked; };
    pwon.onchange = () => { $("#e-pw-box", body).hidden = !pwon.checked; if (pwon.checked) $("#e-pw", body).focus(); };
    $("#ef", body).onsubmit = async (e) => {
      e.preventDefault();
      const pw = $("#e-pw", body).value;
      if (pwon.checked && !s.has_password && !pw) return toast("Enter a password, or turn the password off", "bad");
      const patch = { name: $("#e-name", body).value.trim(), description: $("#e-desc", body).value, max_views: lim.checked ? Number($("#e-views", body).value) || 0 : 0 };
      if ($("#e-exp", body).value) patch.expiration = $("#e-exp", body).value;
      if (!pwon.checked && s.has_password) patch.password = "";
      else if (pwon.checked && pw) patch.password = pw;
      try {
        await api("PATCH", `/api/v1/shares/${encodeURIComponent(s.id)}`, patch);
        toast("Share updated", "ok");
        close();
        done();
      } catch (err) { toast(err.message, "bad"); }
    };
  });
}

/** Add files to a finished share or remove some; recipients see the change right away. */
function editFiles(s, done) {
  let files = s.files.slice();
  let changedAny = false;
  modal(`Files in “${shareTitle(s)}”`, `<div class="files" id="ef-have"></div>${dropZone("ef-")}<div class="files" id="ef-new"></div>
    <div class="row end" style="margin-top:16px"><button class="btn" data-close>Done</button></div>`, (body) => {
    const U = uploader({ existing: s, alive: () => body.isConnected, changed: () => { changedAny = true; drawNew(); } });
    const drawHave = () => {
      $("#ef-have", body).innerHTML = files.map((f) => {
        const k = kind(f);
        return `<div class="file"><div class="ext ${k.cls}">${h(k.tag)}</div><div class="name">${h(f.name)}<div class="muted small">${h(k.label)}</div></div>
          <div class="meta">${size(f.size)}</div>
          <button type="button" class="btn ghost small" data-del="${h(f.id)}" aria-label="Remove ${h(f.name)}" ${files.length + U.stats().done < 2 ? 'disabled title="A share keeps at least one file"' : ""}>✕</button></div>`;
      }).join("");
      $$("[data-del]", body).forEach((b) => (b.onclick = async () => {
        b.disabled = true;
        try {
          await api("DELETE", `/api/v1/shares/${encodeURIComponent(s.id)}/files/${encodeURIComponent(b.dataset.del)}`);
          files = files.filter((f) => f.id !== b.dataset.del);
          changedAny = true;
          drawHave();
        } catch (e) { toast(e.message, "bad"); b.disabled = false; }
      }));
    };
    const drawNew = () => {
      if (!body.isConnected) return;
      $("#ef-new", body).innerHTML = uploadRows(U);
      bindUploadRows($("#ef-new", body), U);
      drawHave();
    };
    bindDrop(body, "ef-", U.add);
    drawHave();
  }, { onClose: () => { if (changedAny) done(); } });
}

// ------------------------------------------------------------------ Agents

function mcpSlug() { return (S.info["brand.name"] || "files").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); }
function baseUrl() { return (S.info["server.public_url"] || location.origin).replace(/\/$/, ""); }
function mcpConfig(key) {
  return JSON.stringify({ mcpServers: { [mcpSlug()]: { type: "http", url: baseUrl() + "/mcp", headers: { Authorization: "Bearer " + key } } } }, null, 2);
}
function curlExamples(key) {
  const b = baseUrl();
  return [
    ["Upload a file, get a link", `curl -H "Authorization: Bearer ${key}" -T report.pdf "${b}/api/v1/upload/report.pdf?expiration=7d"`],
    ["Read a file as text", `curl -H "Authorization: Bearer ${key}" "${b}/api/v1/shares/SHARE_ID/files/report.md/text"`],
    ["List MCP tools", `curl -H "Authorization: Bearer ${key}" -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' ${b}/mcp`],
  ];
}
function codeBlock(text) {
  return `<div class="code"><pre>${h(text)}</pre><button class="btn secondary small" data-copy="${h(text)}">Copy</button></div>`;
}
function connectGuide(key) {
  return `<h3>1. Add to your agent's MCP settings <span class="hint">(Claude, Cursor, VS Code…)</span></h3>${codeBlock(mcpConfig(key))}
    <h3>2. Or call the API directly</h3>${curlExamples(key).map(([t, c]) => `<div class="muted small">${h(t)}</div>${codeBlock(c)}`).join("")}`;
}
/** MCP / curl / full guide tabs, shared by Agents and the public guide. */
async function guideTabs(el, key) {
  el.innerHTML = `<div class="tabs" role="tablist"><button class="on" data-t="mcp">MCP</button><button data-t="curl">curl</button><button data-t="full">Full guide</button></div>
    <div id="guide"></div><p class="small muted">Machine-readable: <a href="/llms.txt">/llms.txt</a> · <a href="/api/v1/openapi.json">OpenAPI</a></p>`;
  let full = null;
  const show = async (t) => {
    $$("[data-t]", el).forEach((b) => b.classList.toggle("on", b.dataset.t === t));
    const g = $("#guide", el);
    if (t === "full") { full = full || (await (await fetch("/llms.txt")).text()); g.innerHTML = `<pre>${h(full)}</pre>`; return; }
    g.innerHTML = t === "mcp" ? `<p>Add this to your agent's MCP settings (Claude, Cursor, VS Code and others)${key === "hk_your_key" ? ", with your key in place of <code>hk_your_key</code>" : ""}:</p>${codeBlock(mcpConfig(key))}`
      : curlExamples(key).map(([t2, c]) => `<p>${h(t2)}:</p>${codeBlock(c)}`).join("");
    bindCopy(g);
  };
  $$("[data-t]", el).forEach((b) => (b.onclick = () => show(b.dataset.t)));
  await show("mcp");
}

async function agentsPage(app) {
  app.innerHTML = `
    <div class="card"><div class="spread"><div><h1>Agents</h1><p class="muted" style="margin:0">AI agents and scripts can upload, share and read files with an API key.</p></div>
      <button class="btn" id="newkey">+ New key</button></div>
      <h2 style="margin-top:24px">API keys</h2><div id="keys" class="table"><div class="muted">Loading…</div></div></div>
    <div class="card"><h2>How agents connect</h2><div id="guide-tabs"></div></div>`;
  $("#newkey").onclick = newKeyDialog;
  await Promise.all([drawKeys(), guideTabs($("#guide-tabs"), "hk_your_key")]);
}
async function drawKeys() {
  const { keys } = await api("GET", "/api/v1/me/keys");
  const el = $("#keys");
  if (!el) return;
  if (!keys.length) {
    el.innerHTML = `<div class="empty"><b>No keys yet</b><p>Create a key, then paste the MCP config it shows into your agent.</p><button class="btn" id="newkey2">Create a key</button></div>`;
    $("#newkey2").onclick = newKeyDialog;
    return;
  }
  el.innerHTML = keys.map((k) => `<div class="trow keys" role="row"><span><span class="ext">key</span></span>
      <span class="tcell-title"><b>${h(k.name || "Unnamed key")}</b>
        <span class="muted small"><span class="mono">${h(k.prefix)}…</span> · created ${when(k.created_at)} · last used ${k.last_used_at ? when(k.last_used_at) : "never"}${k.expires_at ? " · expires " + when(k.expires_at) : ""}</span></span>
      <span class="pills">${k.scopes.split(",").map((s) => `<span class="pill ${s === "admin" ? "accent" : ""}">${h(s)}</span>`).join("")}</span>
      <span class="row nowrap end"><button class="btn danger small" data-rk="${h(k.id)}" data-name="${h(k.name)}">Revoke</button></span></div>`).join("");
  $$("[data-rk]", el).forEach((b) => (b.onclick = () => confirmAction({
    title: "Revoke this key?",
    text: `Agents using <b>${h(b.dataset.name || "this key")}</b> stop working immediately.`,
    action: "Revoke",
    run: async () => { await api("DELETE", `/api/v1/me/keys/${encodeURIComponent(b.dataset.rk)}`); toast("Key revoked", "ok"); drawKeys(); },
  })));
}
function newKeyDialog() {
  modal("New API key", `
    <form id="kf">
      <label for="k-name">Name</label><input id="k-name" name="name" placeholder="e.g. Research agent" required>
      <div class="cols">
        <div><label for="k-scope">Access</label><select id="k-scope" name="scope">
          <option value="read,write">Read &amp; write</option><option value="read">Read only</option>
          ${S.me.is_admin ? '<option value="read,write,admin">Admin</option>' : ""}</select></div>
        <div><label for="k-exp">Expires</label><select id="k-exp" name="expires_days"><option value="0">Never</option><option value="7">In 7 days</option>
          <option value="30">In 30 days</option><option value="90">In 90 days</option><option value="365">In 1 year</option></select></div>
      </div>
      <p class="muted small">Read &amp; write: upload, edit and delete shares. Read only: list and read files. Admin: also manage users and settings.</p>
      <div class="row end"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn">Create key</button></div>
    </form>`, (body) => {
    $("#k-name", body).focus();
    $("#kf", body).onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      try {
        const r = await api("POST", "/api/v1/me/keys", { name: f.name, scopes: f.scope.split(","), expires_days: Number(f.expires_days) || 0 });
        body.innerHTML = `<div class="notice"><b>Copy this key now. It won't be shown again.</b></div>
          <div class="linkbox"><input readonly value="${h(r.key)}" aria-label="New API key"><button class="btn" data-copy="${h(r.key)}" data-copy-msg="Key copied">Copy key</button></div>
          ${connectGuide(r.key)}<div class="row end"><button class="btn" data-close>Done</button></div>`;
        bindCopy(body);
        drawKeys();
      } catch (err) { toast(err.message, "bad"); }
    };
  }, { wide: true });
}

async function docsPage(app) {
  app.innerHTML = `
    <div class="card"><h1>Connect an AI agent</h1>
      <p class="muted">Agents can upload files, share links, read what people send and create upload links.
      <a href="/signin?next=/agents" data-link>Sign in</a> to create an API key.</p>
      <div id="guide-tabs"></div>
    </div>`;
  await guideTabs($("#guide-tabs"), "hk_your_key");
}

// ------------------------------------------------------------------ profile

function profilePage(app) {
  const me = S.me;
  app.innerHTML = `
    <div class="card"><div class="who"><div class="avatar big">${initial(me.username)}</div><div><h1 style="margin:0">${h(me.username)}</h1>
      <div class="muted">${h(me.email)}${me.is_admin ? ' · <span class="pill accent">admin</span>' : ""}</div></div></div></div>
    <div class="card"><h2>Profile</h2>
      <form id="af"><div class="cols">
        <div><label for="p-user">Username</label><input id="p-user" name="username" value="${h(me.username)}"></div>
        <div><label for="p-mail">Email</label><input id="p-mail" name="email" type="email" value="${h(me.email)}"></div></div>
        <div class="row end" style="margin-top:14px"><button class="btn secondary">Save profile</button></div></form></div>
    <div class="card"><h2>Change password</h2>
      <form id="pf"><div class="cols">
        <div><label for="p-old">Current password</label><input id="p-old" name="old_password" type="password" autocomplete="current-password"></div>
        <div><label for="p-new">New password <span class="hint">(at least 8 characters)</span></label><input id="p-new" name="new_password" type="password" minlength="8" autocomplete="new-password"></div></div>
        <div class="row end" style="margin-top:14px"><button class="btn secondary">Change password</button></div></form></div>`;
  $("#af").onsubmit = async (e) => {
    e.preventDefault();
    try { S.me = await api("PATCH", "/api/v1/me", Object.fromEntries(new FormData(e.target))); toast("Profile saved", "ok"); profilePage(app); nav(); }
    catch (err) { toast(err.message, "bad"); }
  };
  $("#pf").onsubmit = async (e) => {
    e.preventDefault();
    try { await api("POST", "/api/v1/me/password", Object.fromEntries(new FormData(e.target)), { keepToken: true }); toast("Password changed", "ok"); e.target.reset(); }
    catch (err) { toast(err.message, "bad"); }
  };
}

// ------------------------------------------------------------------ admin

function adminTabs(active) {
  const t = (href, label) => `<a href="${href}" data-link class="${active === href ? "on" : ""}">${label}</a>`;
  return `<div class="subnav">${t("/admin", "Overview")}${t("/admin/users", "Users")}${t("/admin/shares", "All shares")}${t("/admin/settings", "Settings &amp; branding")}</div>`;
}

async function adminOverview(app) {
  app.innerHTML = `${adminTabs("/admin")}<div class="card"><h1>Overview</h1><div id="stats" class="muted">Loading…</div></div>`;
  const st = await api("GET", "/api/v1/admin/stats");
  $("#stats").classList.remove("muted");
  $("#stats").innerHTML = `
    <div class="tiles">
      <div class="tile"><div class="muted small">Shares</div><b>${st.shares}</b></div>
      <div class="tile"><div class="muted small">Files</div><b>${st.files}</b></div>
      <div class="tile"><div class="muted small">Stored</div><b>${size(st.bytes)}</b></div>
      <div class="tile"><div class="muted small">Users</div><b>${st.users}</b></div>
    </div>
    <dl class="kv" style="margin-top:18px"><dt>Storage</dt><dd>${h(st.storage)}</dd><dt>Data folder</dt><dd class="mono">${h(st.data_dir)}</dd>
      <dt>Public address</dt><dd class="mono">${h(S.info["server.public_url"])}</dd><dt>Version</dt><dd>${h(st.version)}</dd></dl>
    <div class="row" style="margin-top:18px"><a class="btn" href="/admin/settings" data-link>Settings &amp; branding</a><a class="btn secondary" href="/admin/users" data-link>Manage users</a></div>`;
}

async function adminUsers(app) {
  app.innerHTML = `${adminTabs("/admin/users")}
    <div class="card"><div class="spread"><div><h1>Users</h1><p class="muted" style="margin:0">Invite people and choose who is an administrator.</p></div>
      <button class="btn" id="adduser">+ Add user</button></div>
      <input class="search" id="q" placeholder="Search users" aria-label="Search users" style="margin-top:18px">
      <div id="list" class="table" style="margin-top:8px"><div class="muted">Loading…</div></div></div>`;
  $("#adduser").onclick = addUserDialog;
  await drawUsers();
}
function addUserDialog() {
  modal("Add user", `
    <form id="uf">
      <div class="cols">
        <div><label for="u-name">Username</label><input id="u-name" name="username" required minlength="3"></div>
        <div><label for="u-mail">Email</label><input id="u-mail" name="email" type="email" required></div>
      </div>
      <label for="u-pw">Password <span class="hint">(leave empty to generate one)</span></label><input id="u-pw" name="password" type="password" autocomplete="new-password">
      <label class="check"><input type="checkbox" name="is_admin"> Administrator</label>
      <div class="row end" style="margin-top:16px"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn">Add user</button></div>
    </form>`, (body) => {
    $("#u-name", body).focus();
    $("#uf", body).onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      try {
        const r = await api("POST", "/api/v1/admin/users", { username: f.username, email: f.email, password: f.password, is_admin: !!f.is_admin });
        toast("User added", "ok");
        drawUsers();
        body.innerHTML = r.password
          ? `<p>Generated password for <b>${h(r.user.username)}</b>. It's shown once.</p>
             <div class="linkbox"><input readonly value="${h(r.password)}" aria-label="Generated password"><button class="btn" data-copy="${h(r.password)}">Copy</button></div>
             <p class="muted small">${S.info.smtp_enabled ? "An invite email with this password was sent." : "Email is off, so give it to them yourself."}</p>
             <div class="row end"><button class="btn" data-close>Done</button></div>`
          : `<p><b>${h(r.user.username)}</b> can sign in now.</p><div class="row end"><button class="btn" data-close>Done</button></div>`;
        bindCopy(body);
      } catch (err) { toast(err.message, "bad"); }
    };
  });
}
async function drawUsers() {
  const { users } = await api("GET", "/api/v1/admin/users");
  const list = $("#list");
  if (!list) return;
  list.innerHTML = users.map((u) => {
    const me = u.id === S.me.id;
    return `<div class="trow users item" role="row"><span><span class="avatar">${initial(u.username)}</span></span>
      <span class="tcell-title"><span><b>${h(u.username)}</b> ${u.is_admin ? '<span class="pill accent">admin</span>' : ""} ${me ? '<span class="pill">you</span>' : ""}</span>
        <span class="muted small">${h(u.email)} · joined ${when(u.created_at)}</span></span>
      <span class="row nowrap end">${me ? "" : `<button class="btn ghost small icon" data-menu="${h(u.id)}" aria-haspopup="menu" aria-expanded="false" aria-label="Actions for ${h(u.username)}" title="More">⋯</button>`}</span></div>`;
  }).join("");
  $("#q").oninput = () => {
    const q = $("#q").value.toLowerCase();
    $$(".item", list).forEach((el) => { el.style.display = el.textContent.toLowerCase().includes(q) ? "" : "none"; });
  };
  $$("[data-menu]", list).forEach((b) => (b.onclick = () => {
    const u = users.find((x) => x.id === b.dataset.menu);
    popMenu(b, [
      { label: u.is_admin ? "Remove admin" : "Make admin", run: async () => {
        try { await api("PATCH", `/api/v1/admin/users/${encodeURIComponent(u.id)}`, { is_admin: !u.is_admin }); toast("User updated", "ok"); drawUsers(); }
        catch (e) { toast(e.message, "bad"); }
      } },
      { label: "Set password…", run: () => modal("Set password for " + u.username, `
          <form id="spf"><label for="sp">New password <span class="hint">(at least 8 characters)</span></label><input id="sp" type="password" minlength="8" required autocomplete="new-password">
          <div class="row end" style="margin-top:16px"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn">Save</button></div></form>`, (body, close) => {
        $("#sp", body).focus();
        $("#spf", body).onsubmit = async (e) => {
          e.preventDefault();
          try { await api("PATCH", `/api/v1/admin/users/${encodeURIComponent(u.id)}`, { password: $("#sp", body).value }); toast("Password set", "ok"); close(); }
          catch (err) { toast(err.message, "bad"); }
        };
      }) },
      "-",
      { label: "Delete…", danger: true, run: () => confirmAction({
        title: `Delete ${u.username}?`,
        text: `<b>${h(u.username)}</b> and all their shares, upload links and API keys are deleted for good.`,
        run: async () => { await api("DELETE", `/api/v1/admin/users/${encodeURIComponent(u.id)}`); toast("User and their shares deleted", "ok"); drawUsers(); },
      }) },
    ]);
  }));
}

async function adminShares(app) {
  app.innerHTML = `${adminTabs("/admin/shares")}
    <div class="card"><h1>All shares</h1><p class="muted">Every share on this server, including unfinished and removed ones.</p>
    <input class="search" id="q" placeholder="Search title, file or user" aria-label="Search shares">
    <div id="list" class="table" style="margin-top:8px"><div class="muted">Loading…</div></div></div>`;
  const { shares } = await api("GET", "/api/v1/shares/all");
  const list = $("#list");
  if (!shares.length) { list.innerHTML = `<div class="empty">No shares yet.</div>`; return; }
  const reload = () => adminShares(app);
  list.innerHTML = shares.map((s) => {
    const pills = [
      s.completed === false ? `<span class="pill">unfinished</span>` : "",
      s.removed_reason ? `<span class="pill bad">removed</span>` : "",
      s.expires_at && s.expires_at * 1000 < Date.now() ? `<span class="pill">expired</span>` : "",
      s.has_password ? `<span class="pill" title="Password protected">🔒</span>` : "",
    ].join("");
    const by = s.creator ? `by ${h(s.creator)}` : s.sender ? `from ${h(s.sender)} via upload link` : "anonymous";
    return `<div class="trow admin item" role="row" data-id="${h(s.id)}"><span>${fileIcon(s)}</span>
      <span class="tcell-title"><a href="/s/${encodeURIComponent(s.id)}" data-link>${h(shareTitle(s))}</a>
        <span class="muted small">${by} · ${plural(s.file_count, "file")} · ${size(s.size)} · ${s.expires_at ? "expires " + when(s.expires_at) : "no expiry"}</span></span>
      <span class="pills">${pills}</span>
      <span class="row nowrap end"><button class="btn ghost small icon" data-menu="${h(s.id)}" aria-haspopup="menu" aria-expanded="false" aria-label="More actions" title="More">⋯</button></span></div>`;
  }).join("");
  $("#q").oninput = () => {
    const q = $("#q").value.toLowerCase();
    $$(".item", list).forEach((el) => { el.style.display = el.textContent.toLowerCase().includes(q) ? "" : "none"; });
  };
  $$("[data-menu]", list).forEach((b) => (b.onclick = () => shareMenu(b, shares.find((s) => s.id === b.dataset.menu), reload, { admin: true })));
}

function settingInput(d) {
  const id = "s-" + d.key.replace(/\./g, "-");
  const attrs = `id="${id}" data-key="${h(d.key)}" data-kind="${h(d.kind)}"`;
  if (!d.editable) {
    const shown = d.kind === "secret" ? (d.is_set ? "••••••••" : "(not set)") : d.value || "(default)";
    return `<div class="mono">${h(shown)}</div><div class="muted small">Set with <code>${h(d.env)}</code> or the config file, then restart.</div>`;
  }
  switch (d.kind) {
    case "bool": return `<label class="switch"><input type="checkbox" ${attrs} ${d.value === "true" ? "checked" : ""}><span>${d.value === "true" ? "On" : "Off"}</span></label>`;
    case "longtext": return `<textarea ${attrs} rows="5">${h(d.value)}</textarea>`;
    case "secret": return `<input type="password" ${attrs} autocomplete="new-password" placeholder="${d.is_set ? "(unchanged)" : ""}">`;
    case "color": return `<div class="row"><input type="color" data-pair="${id}" value="${h(/^#[0-9a-f]{6}$/i.test(d.value) ? d.value : "#7C5CFF")}" aria-label="Pick colour"><input ${attrs} value="${h(d.value)}" style="max-width:140px"></div>`;
    case "number": return `<input ${attrs} value="${h(d.value)}" inputmode="numeric">`;
    default: return `<input ${attrs} value="${h(d.value)}">`;
  }
}

async function adminSettings(app) {
  app.innerHTML = `${adminTabs("/admin/settings")}<div id="settings"><div class="card muted">Loading…</div></div>`;
  const data = await api("GET", "/api/v1/admin/settings");
  const list = data.settings;
  const groups = [];
  for (const d of list) if (!groups.includes(d.group)) groups.push(d.group);
  const notes = {
    Branding: "White-label: every web page, email, the MCP server name and the agent docs use these.",
    Server: "Start-up options. Set them in the config file or environment, then restart.",
    Storage: `Where file contents live. Now: ${h(data.storage)}. Set in the config file or environment, then restart.`,
  };
  $("#settings").innerHTML = `
    <div class="card"><div class="spread"><div><h1>Settings &amp; branding</h1><p class="muted" style="margin:0">Changes apply to everyone immediately after saving.</p></div>
      <div class="row"><button class="btn ghost" id="discard">Discard</button><button class="btn" id="save">Save changes</button></div></div>
      <div class="preview" id="preview" aria-label="Brand preview"></div></div>
    ${groups.map((g) => `<div class="card"><h2>${h(g)}</h2>${notes[g] ? `<p class="muted small">${notes[g]}</p>` : ""}
      ${list.filter((d) => d.group === g).map((d) => `<div class="setting" data-row="${h(d.key)}">
        <div><label for="s-${h(d.key.replace(/\./g, "-"))}" style="margin:0">${h(d.label)}</label><div class="muted small">${h(d.help)}</div>
          ${d.editable && d.overridden ? `<button class="linkbtn" data-reset="${h(d.key)}">Reset to default</button>` : ""}<span class="dirty" hidden>● unsaved</span></div>
        <div>${settingInput(d)}</div></div>`).join("")}
      ${g === "Email" ? `<div class="setting"><div><b>Send a test email</b><div class="muted small">Save your SMTP settings first.</div></div>
        <div class="row"><input id="test-to" type="email" placeholder="you@example.com" style="flex:1;min-width:180px" aria-label="Test email address"><button class="btn secondary" id="test-send">Send test</button></div></div>` : ""}
    </div>`).join("")}
    <div class="savebar" id="savebar" hidden><span id="savebar-n">Unsaved changes</span>
      <button class="btn ghost small" id="discard2">Discard</button><button class="btn small" id="save2">Save</button></div>`;

  const changes = {};
  const markDirty = () => {
    const n = Object.keys(changes).length;
    setText($("#save"), n ? `Save ${n} change${n > 1 ? "s" : ""}` : "Save changes");
    $("#savebar").hidden = !n;
    $("#savebar-n").textContent = `${n} unsaved change${n === 1 ? "" : "s"}`;
    $$(".setting").forEach((row) => { const d = $(".dirty", row); if (d) d.hidden = !(row.dataset.row in changes); });
    preview();
  };
  const current = (key) => {
    if (key in changes) return changes[key] === null ? (list.find((d) => d.key === key) || {}).default : changes[key];
    return (list.find((d) => d.key === key) || {}).value;
  };
  const preview = () => {
    const accent = /^#[0-9a-f]{3,6}$/i.test(current("brand.accent") || "") ? current("brand.accent") : "#7C5CFF";
    const name = current("brand.name") || "";
    const letters = logoLetters(current("brand.logo_text"), name);
    $("#preview").innerHTML = `<div class="muted small" style="margin-bottom:8px">Live preview</div>
      <div class="pv"><div class="pv-bar"><span class="logo" style="background:${h(accent)}">${h(letters)}</span><b>${h(name)}</b>
        <span class="pv-nav">Upload · Shares · Agents</span></div>
        <div class="pv-body"><div class="pv-title">${h(name)}</div><div class="muted">${h(current("brand.tagline") || "")}</div>
        <span class="btn small" style="background:${h(accent)};margin-top:10px">Upload files</span></div>
        ${current("brand.footer") ? `<div class="muted small pv-foot">${h(current("brand.footer"))}</div>` : ""}</div>`;
  };
  $$("[data-key]").forEach((el) => {
    const key = el.dataset.key;
    const orig = (list.find((d) => d.key === key) || {}).value;
    const handler = () => {
      const v = el.type === "checkbox" ? String(el.checked) : el.value;
      if (el.type === "checkbox") el.nextElementSibling.textContent = el.checked ? "On" : "Off";
      if (el.dataset.kind === "secret" && v === "") delete changes[key];
      else if (v === orig) delete changes[key];
      else changes[key] = v;
      if (el.dataset.kind === "color") { const pick = $(`[data-pair="${el.id}"]`); if (pick && /^#[0-9a-f]{6}$/i.test(v)) pick.value = v; }
      markDirty();
    };
    el.addEventListener("input", handler);
    el.addEventListener("change", handler);
  });
  $$("[data-pair]").forEach((pick) => pick.addEventListener("input", () => {
    const t = $("#" + pick.dataset.pair); t.value = pick.value.toUpperCase(); t.dispatchEvent(new Event("input"));
  }));
  $$("[data-reset]").forEach((b) => (b.onclick = () => { changes[b.dataset.reset] = null; markDirty(); toast("Will reset when you save"); }));
  $("#discard").onclick = $("#discard2").onclick = () => adminSettings(app);
  // Compare every field with its stored value, so nothing typed is missed.
  const collect = () => {
    $$("[data-key]").forEach((el) => {
      const key = el.dataset.key;
      if (changes[key] === null) return; // reset requested
      const orig = (list.find((d) => d.key === key) || {}).value;
      const v = el.type === "checkbox" ? String(el.checked) : el.value;
      if ((el.dataset.kind === "secret" && v === "") || v === orig) delete changes[key];
      else changes[key] = v;
    });
  };
  $("#settings").addEventListener("focusout", () => { collect(); markDirty(); });
  $("#save").onclick = $("#save2").onclick = async () => {
    collect();
    if (!Object.keys(changes).length) return toast("Nothing changed");
    $("#save").disabled = $("#save2").disabled = true;
    try {
      await api("PATCH", "/api/v1/admin/settings", changes);
      await refreshInfo();
      nav();
      toast("Settings saved — live now", "ok");
      adminSettings(app);
    } catch (e) { toast(e.message, "bad"); $("#save").disabled = $("#save2").disabled = false; }
  };
  const ts = $("#test-send");
  if (ts) ts.onclick = async () => {
    const to = $("#test-to").value.trim();
    if (!to) return toast("Enter an address", "bad");
    ts.disabled = true;
    try { await api("POST", "/api/v1/admin/test-email", { to }); toast("Test email sent", "ok"); }
    catch (e) { toast(e.message, "bad"); }
    ts.disabled = false;
  };
  preview();
}

// ------------------------------------------------------------------ start

(async function start() {
  $("#menu").onclick = () => document.body.classList.toggle("menu-open");
  try {
    await refreshInfo();
    if (S.token) {
      try { S.me = (await api("GET", "/api/v1/me")).user; } catch { signOutLocal(); }
    }
    await countNewReceived();
  } catch (e) {
    $("#app").innerHTML = `<div class="card narrow center"><h2>Can't reach the server</h2><p class="muted">${h(e.message)}</p></div>`;
    return;
  }
  render();
})();
