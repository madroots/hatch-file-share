/* Web app: upload, share pages, upload links, my shares, API keys & account,
   agent docs, and admin pages (overview, users, all shares, settings & branding). */
"use strict";

const S = { info: null, token: localStorage.getItem("session") || "", me: null };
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
function ext(name) {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name || "");
  return m ? m[1] : "file";
}
function toast(msg, kind = "") {
  const t = document.createElement("div");
  t.className = "toast " + kind;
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
/** Two-step delete buttons: first click arms, second click runs. */
function armed(btn, run) {
  btn.onclick = async () => {
    if (!btn.dataset.armed) {
      btn.dataset.armed = "1";
      const old = btn.textContent;
      btn.textContent = "Confirm?";
      setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.textContent = old; } }, 3500);
      return;
    }
    btn.disabled = true;
    try { await run(); } catch (e) { toast(e.message, "bad"); btn.disabled = false; }
  };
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
  S.token = ""; S.me = null;
  localStorage.removeItem("session");
}

function go(path) {
  history.pushState({}, "", path);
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

function modal(title, html, mount) {
  const back = document.createElement("div");
  back.className = "modal-back";
  back.innerHTML = `<div class="modal card" role="dialog" aria-modal="true" aria-label="${h(title)}">
    <div class="spread"><h2 style="margin:0">${h(title)}</h2><button class="btn ghost small" data-close aria-label="Close">✕</button></div>
    <div class="modal-body">${html}</div></div>`;
  document.body.appendChild(back);
  const close = () => back.remove();
  back.addEventListener("click", (e) => { if (e.target === back || e.target.closest("[data-close]")) close(); });
  document.addEventListener("keydown", function esc(e) { if (e.key === "Escape") { close(); document.removeEventListener("keydown", esc); } });
  if (mount) mount($(".modal-body", back), close);
  return close;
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
  const foot = [];
  if (i["brand.footer"]) foot.push(h(i["brand.footer"]));
  if (i["brand.support_url"]) foot.push(`<a href="${h(i["brand.support_url"])}" target="_blank" rel="noopener">Help &amp; legal</a>`);
  foot.push(`<a href="/docs" data-link>For AI agents</a>`);
  $("#footer").innerHTML = foot.join(" · ");
}

async function refreshInfo() {
  S.info = await api("GET", "/api/v1/info");
  setBrand();
}

function nav() {
  const p = location.pathname;
  const link = (href, label, starts) => {
    const on = starts ? p === href || p.startsWith(href + "/") : p === href;
    return `<a href="${href}" data-link class="${on ? "active" : ""}">${label}</a>`;
  };
  let html = "";
  if (S.me) {
    html = link("/upload", "Upload") + link("/shares", "My shares") + link("/links", "Upload links") +
      link("/account", "API keys") + link("/docs", "Agent docs") +
      (S.me.is_admin ? link("/admin", "Admin", true) : "") +
      `<button class="link" id="signout">Sign out</button>`;
  } else {
    if (S.info["shares.allow_anonymous"]) html += link("/upload", "Upload");
    html += link("/docs", "Agent docs") + link("/signin", "Sign in");
    if (S.info["shares.allow_registration"]) html += `<a class="btn small" href="/signup" data-link>Sign up</a>`;
  }
  $("#nav").innerHTML = html;
  const so = $("#signout");
  if (so) so.onclick = async () => { try { await api("POST", "/api/v1/auth/logout"); } catch {} signOutLocal(); document.body.classList.remove("menu-open"); go("/"); };
}

async function render() {
  const p = location.pathname;
  const app = $("#app");
  if (S.info.setup_required && p !== "/setup") return go("/setup");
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
    if (p === "/upload") return S.me || S.info["shares.allow_anonymous"] ? uploadPage(app, null) : go("/signin?next=/upload");
    if (p === "/shares") return await needUser(() => mySharesPage(app));
    if (p === "/links") return await needUser(() => linksPage(app));
    if (p === "/account" || p === "/account/keys") return await needUser(() => accountPage(app));
    if (p === "/docs") return await docsPage(app);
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

function home(app) {
  const i = S.info;
  if (!i["brand.show_home_page"]) return go(S.me ? "/upload" : "/signin");
  const cta = S.me || i["shares.allow_anonymous"]
    ? `<a class="btn big" href="/upload" data-link>Upload files</a>`
    : `<a class="btn big" href="/signin" data-link>Sign in to upload</a>`;
  app.innerHTML = `
    <section class="hero">
      <h1>${h(i["brand.name"])}</h1>
      <p>${h(i["brand.tagline"])}</p>
      <div class="row" style="justify-content:center">${cta}<a class="btn secondary big" href="${S.me ? "/account" : "/docs"}" data-link>Connect an AI agent</a></div>
    </section>
    <div class="grid">
      ${feature("↗", "Links that expire", "Share any files with one link. Pick when it stops working.")}
      ${feature("🔒", "Passwords & view limits", "Protect a share with a password or let it work only a few times.")}
      ${feature("⇣", "Upload links", "Send someone a link so they can upload files to you.")}
      ${feature("⚙", "Built for agents", "API keys, a simple REST API and an MCP server for AI assistants.")}
    </div>`;
}
function feature(icon, title, text) {
  return `<div class="feature"><div class="ico">${icon}</div><h3>${h(title)}</h3><p>${h(text)}</p></div>`;
}

// ------------------------------------------------------------------ auth

function authPage(app, mode) {
  const i = S.info;
  const titles = { signin: "Welcome back", signup: "Create your account", setup: "Set up " + i["brand.name"] };
  const subs = {
    signin: "Sign in to upload, manage your shares and create API keys.",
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
        <div style="margin-top:20px"><button class="btn" style="width:100%">${mode === "signin" ? "Sign in" : mode === "setup" ? "Create admin account" : "Create account"}</button></div>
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
      if (mode === "setup") {
        S.info.setup_required = false;
        toast("You're the admin. Set the public address and branding here.", "ok");
        return go("/admin/settings");
      }
      const next = new URLSearchParams(location.search).get("next");
      go(next && next.startsWith("/") ? next : "/upload");
    } catch (err) { toast(err.message, "bad"); }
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
function expirationOptions(selected, { never = true, keep = null } = {}) {
  const maxSecs = parseDuration(S.info["shares.max_expiration"]);
  const opts = EXPIRATIONS.filter(([v, , secs]) => (!maxSecs || secs <= maxSecs) && (never || v !== "never"))
    .map(([v, l]) => `<option value="${v}" ${v === selected ? "selected" : ""}>${l}</option>`).join("");
  return (keep ? `<option value="" selected>${h(keep)}</option>` : "") + opts;
}

// ------------------------------------------------------------------ upload

function uploadPage(app, reverse) {
  const i = S.info;
  const simplified = reverse && reverse.info.simplified;
  const maxSize = reverse ? reverse.info.max_share_size : i["shares.max_size"];
  const title = reverse ? (reverse.info.name || "Send files") : "Share files";
  const subtitle = reverse
    ? `${reverse.info.owner ? h(reverse.info.owner) + " asked you to upload files. " : ""}Up to ${size(maxSize)}. The link expires ${when(reverse.info.expires_at)}.`
    : `Up to ${size(maxSize)} per share.`;
  app.innerHTML = `
    <div class="card">
      <h1>${h(title)}</h1>
      <p class="muted">${subtitle}</p>
      <div class="drop" id="drop" tabindex="0" role="button" aria-label="Choose files"><div class="big">Drop files here</div><div class="muted">or click to choose</div>
        <input type="file" id="picker" multiple hidden></div>
      <div class="files" id="files"></div>
      ${simplified ? "" : `
      <div class="cols">
        <div><label for="o-name">Title <span class="hint">(optional)</span></label><input id="o-name" maxlength="200"></div>
        ${reverse ? "" : `<div><label for="o-exp">Expires</label><select id="o-exp">${expirationOptions(i["shares.default_expiration"])}</select></div>`}
      </div>
      <label for="o-desc">Message <span class="hint">(optional)</span></label><textarea id="o-desc" placeholder="Shown on the share page"></textarea>
      <details class="more"><summary>More options</summary>
        <div class="cols">
          <div><label for="o-id">Custom link <span class="hint">(set before adding files)</span></label><input id="o-id" placeholder="e.g. q3-report"></div>
          <div><label for="o-pw">Password <span class="hint">(optional)</span></label><input id="o-pw" type="password" autocomplete="new-password"></div>
          <div><label for="o-views">View limit <span class="hint">(optional)</span></label><input id="o-views" type="number" min="1" placeholder="Unlimited"></div>
          ${i["email.recipients_enabled"] ? `<div><label for="o-rcpt">Email the link to <span class="hint">(comma separated)</span></label><input id="o-rcpt" placeholder="ana@example.com"></div>` : ""}
        </div>
      </details>`}
      <div class="row end" style="margin-top:20px"><span class="muted small" id="up-status"></span><button class="btn big" id="go" disabled>${reverse ? "Send files" : "Create share"}</button></div>
    </div>`;
  // Files upload as soon as they are added, into a draft share; the button then applies the
  // options and publishes it. Drafts nobody finishes are removed by the server's hourly clean-up.
  const goLabel = reverse ? "Send files" : "Create share";
  const card = $(".card", app);
  const chunk = Number(i["shares.chunk_size"]) || 10_000_000;
  const files = []; // { file, pct, status: queued | uploading | done | failed | removed, id, error }
  let share = null, running = null, finishing = false, startError = null;
  const live = () => files.filter((f) => f.status !== "removed");
  const val = (id) => { const el = $(id); return el ? el.value.trim() : ""; };
  const owner = (s = share) => ({ headers: { "X-Owner-Key": s.owner_key } });
  const shareApi = (suffix = "", s = share) => `/api/v1/shares/${encodeURIComponent(s.id)}${suffix}`;

  const drawFiles = () => {
    if (!card.isConnected) return;
    const list = live();
    const total = list.reduce((a, f) => a + f.file.size, 0);
    $("#files").innerHTML = files.map((f, n) => f.status === "removed" ? "" : `
      <div class="file"><div class="ext">${h(ext(f.file.name))}</div>
        <div class="name">${h(f.file.name)}<div class="progress"><div id="p${n}" style="width:${f.pct}%"></div></div>
          ${f.status === "failed" ? `<div class="small" style="color:var(--bad);white-space:normal">${h(f.error)} <button class="btn ghost small" data-retry="${n}">Retry</button></div>` : ""}</div>
        <div class="meta">${f.status === "done" ? "✓ " : ""}${size(f.file.size)}</div>
        <button class="btn ghost small" data-rm="${n}" aria-label="Remove ${h(f.file.name)}">✕</button></div>`).join("") +
      (list.length ? `<div class="muted small">${list.length} file${list.length > 1 ? "s" : ""}, ${size(total)}${total > maxSize ? ` — <b style="color:var(--bad)">over the ${size(maxSize)} limit</b>` : ""}</div>` : "");
    const done = list.filter((f) => f.status === "done").length, failed = list.filter((f) => f.status === "failed").length;
    $("#up-status").textContent = !list.length ? ""
      : !share && startError && !running ? `Upload paused: ${startError.message}`
      : failed ? `${failed} failed`
      : done < list.length ? `Uploading… ${done} of ${list.length} done` : "All files uploaded";
    if (!finishing) $("#go").disabled = !list.length || total > maxSize;
    $$("[data-rm]", card).forEach((b) => (b.onclick = () => remove(files[Number(b.dataset.rm)])));
    $$("[data-retry]", card).forEach((b) => (b.onclick = () => {
      Object.assign(files[Number(b.dataset.retry)], { status: "queued", pct: 0, id: "", error: "" });
      drawFiles(); start();
    }));
  };

  // The link id is fixed when the draft is created, so the custom link field locks while files exist.
  const lockLink = () => { const el = $("#o-id"); if (el) { el.dataset.typed = el.value; el.value = share.id; el.readOnly = true; } };
  const unlockLink = () => { const el = $("#o-id"); if (el) { el.value = el.dataset.typed || ""; el.readOnly = false; } };

  const dropRemote = (f, s = share) =>
    api("DELETE", shareApi(`/files/${encodeURIComponent(f.id)}`, s), undefined, owner(s)).catch((e) => toast(e.message, "bad"));

  const uploadOne = async (f) => {
    f.status = "uploading"; drawFiles();
    let offset = 0;
    try {
      do {
        const part = f.file.slice(offset, offset + chunk);
        const q = new URLSearchParams({ name: f.file.name, offset: String(offset), final: String(offset + part.size >= f.file.size) });
        if (f.id) q.set("file_id", f.id);
        const r = await api("PUT", shareApi(`/files?${q}`), part, owner());
        f.id = r.file_id; offset = r.received_bytes;
        f.pct = f.file.size ? Math.round((offset / f.file.size) * 100) : 100;
        const bar = $("#p" + files.indexOf(f)); if (bar) bar.style.width = f.pct + "%";
      } while (offset < f.file.size && f.status !== "removed");
      // Removed mid-upload: a finished file is deleted; a partial one is dropped when the share completes.
      if (f.status === "removed") { if (offset >= f.file.size) await dropRemote(f); return; }
      f.status = "done";
    } catch (e) {
      if (f.status !== "removed") Object.assign(f, { status: "failed", error: e.message });
    }
    drawFiles();
  };

  const pump = async () => {
    try {
      if (!share) {
        share = await api("POST", "/api/v1/shares", { id: val("#o-id") || undefined, reverse_share_token: reverse ? reverse.token : undefined });
        lockLink();
      }
      startError = null;
      let f;
      while (card.isConnected && (f = files.find((x) => x.status === "queued"))) await uploadOne(f);
    } catch (e) {
      startError = e; // e.g. the custom link is taken: files stay queued until the next attempt
      if (!finishing) toast(e.message, "bad");
    }
  };
  // One upload loop at a time.
  const start = () => running || (running = pump().finally(async () => { running = null; await discardIfEmpty(); drawFiles(); }));

  const discardIfEmpty = async () => {
    if (!share || running || finishing || live().length) return;
    const s = share;
    share = null; unlockLink();
    await api("DELETE", shareApi("", s), undefined, owner(s)).catch(() => {});
  };

  const remove = (f) => {
    const was = f.status;
    f.status = "removed"; drawFiles();
    if (was === "done") dropRemote(f).then(discardIfEmpty); else discardIfEmpty();
  };

  const add = (list) => {
    for (const f of list) files.push({ file: f, pct: 0, status: "queued", id: "", error: "" });
    drawFiles(); start();
  };
  const idInput = $("#o-id");
  if (idInput) idInput.onchange = () => { if (!share && files.some((f) => f.status === "queued")) start(); };
  const drop = $("#drop"), picker = $("#picker");
  drop.onclick = () => picker.click();
  drop.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); picker.click(); } };
  picker.onchange = () => { add(picker.files); picker.value = ""; };
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); add(e.dataTransfer.files); };

  // Waits for uploads still running, then applies the options and publishes the share.
  // On errors the draft stays, so fixing an option and clicking again does not re-upload.
  $("#go").onclick = async () => {
    const btn = $("#go");
    finishing = true; btn.disabled = true; btn.textContent = "Finishing upload…";
    try {
      await start(); // creates the draft if that failed before, uploads anything queued
      while (running) await running; // files dropped meanwhile
      if (!share) throw startError || new Error("The upload could not start");
      if (live().some((f) => f.status === "failed")) throw new Error("Some files failed to upload: retry or remove them first");
      const patch = {};
      if (!simplified) {
        patch.name = val("#o-name");
        patch.description = val("#o-desc");
        if (!reverse && val("#o-exp")) patch.expiration = val("#o-exp");
        if (val("#o-pw")) patch.password = val("#o-pw");
        if (Number(val("#o-views"))) patch.max_views = Number(val("#o-views"));
        if (val("#o-rcpt")) patch.recipients = val("#o-rcpt").split(",").map((s) => s.trim()).filter(Boolean);
      }
      btn.textContent = reverse ? "Sending…" : "Creating share…";
      if (Object.keys(patch).length) await api("PATCH", shareApi(), patch, owner());
      const done = await api("POST", shareApi("/complete"), undefined, owner());
      done.owner_key = share.owner_key;
      showDone(app, done, reverse);
      return;
    } catch (e) {
      toast(e.message, "bad");
    }
    finishing = false; btn.textContent = goLabel; drawFiles();
  };
}

function showDone(app, share, reverse) {
  const visible = !reverse || reverse.info.public_access;
  app.innerHTML = `
    <div class="card narrow center">
      <div class="success-ico">✓</div>
      <h1>${reverse ? "Files sent" : "Your share is ready"}</h1>
      <p class="muted">${share.file_count} file${share.file_count > 1 ? "s" : ""}, ${size(share.size)} · expires ${when(share.expires_at)}</p>
      ${visible ? `<div class="linkbox"><input readonly value="${h(share.url)}" id="lnk" aria-label="Share link"><button class="btn" data-copy="${h(share.url)}" data-copy-msg="Link copied">Copy</button></div>
      <div class="row" style="justify-content:center"><a class="btn secondary" href="/s/${encodeURIComponent(share.id)}" data-link>Open share</a>
      <a class="btn ghost" href="${reverse ? location.pathname : "/upload"}" data-link>${reverse ? "Send more" : "Share more files"}</a></div>`
      : `<p>The recipient has been notified. Thank you!</p>`}
    </div>`;
  bindCopy(app);
}

async function reverseUploadPage(app, token) {
  try {
    const info = await api("GET", `/api/v1/reverse-shares/${encodeURIComponent(token)}`);
    uploadPage(app, { token, info });
  } catch (e) {
    app.innerHTML = `<div class="card narrow center"><h1>Link not available</h1><p class="muted">${h(e.message)}</p></div>`;
  }
}

// ------------------------------------------------------------------ share page

async function sharePage(app, id) {
  const tokKey = "share_tok_" + id;
  const tok = sessionStorage.getItem(tokKey) || "";
  const enc = encodeURIComponent(id);
  try {
    const share = await api("GET", `/api/v1/shares/${enc}`, undefined, { headers: tok ? { "X-Share-Token": tok } : {}, keepToken: true });
    drawShare(app, share, tok);
  } catch (e) {
    if (e.code === "share_token_required") {
      if (e.data && e.data.has_password) return passwordPrompt(app, id);
      try {
        const r = await api("POST", `/api/v1/shares/${enc}/token`, {});
        sessionStorage.setItem(tokKey, r.token);
        return sharePage(app, id);
      } catch (e2) { return shareGone(app, e2.message); }
    }
    shareGone(app, e.message);
  }
}
function shareGone(app, msg) {
  app.innerHTML = `<div class="card narrow center"><h1>Share unavailable</h1><p class="muted">${h(msg)}</p><a class="btn secondary" href="/" data-link>Home</a></div>`;
}
function passwordPrompt(app, id) {
  app.innerHTML = `<div class="card narrow"><h1>Password needed</h1><p class="muted">This share is protected.</p>
    <form id="pf"><label for="pw">Password</label><input type="password" id="pw" autofocus required>
    <div style="margin-top:18px"><button class="btn" style="width:100%">Open share</button></div></form></div>`;
  $("#pf").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api("POST", `/api/v1/shares/${encodeURIComponent(id)}/token`, { password: $("#pw").value });
      sessionStorage.setItem("share_tok_" + id, r.token);
      sharePage(app, id);
    } catch (err) { toast(err.message, "bad"); }
  };
}
function drawShare(app, s, tok) {
  const q = tok ? `token=${encodeURIComponent(tok)}` : "";
  const withTok = (url, extra = "") => { const p = [extra, q].filter(Boolean).join("&"); return p ? url + (url.includes("?") ? "&" : "?") + p : url; };
  app.innerHTML = `
    <div class="card">
      <div class="spread">
        <div><h1>${h(s.name || s.id)}</h1>
          <div class="muted small">${s.file_count} file${s.file_count === 1 ? "" : "s"} · ${size(s.size)} · expires ${when(s.expires_at)}${s.creator ? " · from " + h(s.creator) : ""}</div></div>
        <div class="row">${s.zip_url ? `<a class="btn" href="${h(withTok(s.zip_url))}">Download all</a>` : s.file_count > 1 ? `<span class="badge">zip being prepared</span>` : ""}
          <button class="btn secondary" data-copy="${h(s.url)}" data-copy-msg="Link copied">Copy link</button></div>
      </div>
      ${s.description ? `<p style="white-space:pre-wrap;margin-top:16px">${h(s.description)}</p>` : ""}
      <div class="files" style="margin-top:20px">
        ${s.files.map((f) => `
          <div class="file"><div class="ext">${h(ext(f.name))}</div>
            <div class="name">${h(f.name)}<div class="muted small">${h(f.mime)}</div></div>
            <div class="meta">${size(f.size)}</div>
            <div class="row actions"><a class="btn secondary small" href="${h(withTok(f.view_url))}" target="_blank" rel="noopener" title="Open in a new tab">Open ↗</a>
            <a class="btn small" href="${h(withTok(f.download_url))}">Download</a></div></div>`).join("")}
      </div>
    </div>`;
  bindCopy(app);
}

// ------------------------------------------------------------------ share lists (mine and admin)

function shareRow(s, { admin = false } = {}) {
  const views = s.max_views ? `${s.views} / ${s.max_views} views` : `${s.views} view${s.views === 1 ? "" : "s"}`;
  const badges = [
    s.has_password ? `<span class="badge">password</span>` : "",
    s.max_views ? `<span class="badge">view limit</span>` : "",
    s.completed === false ? `<span class="badge">unfinished</span>` : "",
    s.removed_reason ? `<span class="badge bad">removed</span>` : "",
    s.expires_at && s.expires_at * 1000 < Date.now() ? `<span class="badge">expired</span>` : "",
    s.metadata && Object.keys(s.metadata).length ? `<span class="badge accent">metadata</span>` : "",
  ].join(" ");
  const first = s.files && s.files[0] ? s.files[0].name : "";
  const by = admin ? ` · by ${h(s.creator || "anonymous")}` : "";
  return `<div class="file item" data-id="${h(s.id)}">
    <div class="ext">${h(ext(first))}</div>
    <div class="name"><a href="/s/${encodeURIComponent(s.id)}" data-link>${h(s.name || s.id)}</a> ${badges}
      <div class="muted small">${s.file_count} file${s.file_count === 1 ? "" : "s"} · ${size(s.size)} · ${views} · expires ${when(s.expires_at)}${by}</div>
      <div class="muted small mono">${h(s.url)}</div></div>
    <div class="row actions">
      <button class="btn secondary small" data-copy="${h(s.url)}" data-copy-msg="Link copied">Copy link</button>
      ${admin ? `<a class="btn secondary small" href="/s/${encodeURIComponent(s.id)}" data-link>Open</a>` : `<button class="btn secondary small" data-edit="${h(s.id)}">Edit</button>`}
      <button class="btn danger small" data-del="${h(s.id)}">Delete</button>
    </div></div>`;
}

function filterBox(placeholder) {
  return `<input class="search" id="q" placeholder="${h(placeholder)}" aria-label="Search">`;
}
function bindFilter(list) {
  $("#q").oninput = () => {
    const q = $("#q").value.toLowerCase();
    $$(".item", list).forEach((el) => { el.style.display = el.textContent.toLowerCase().includes(q) ? "" : "none"; });
  };
}

async function mySharesPage(app) {
  app.innerHTML = `<div class="card"><div class="spread"><h1>My shares</h1><a class="btn" href="/upload" data-link>New share</a></div>
    <p class="muted">Active shares you created. Edit their expiry, password, view limit or message any time.</p>
    ${filterBox("Search by title, id or file")}<div id="list" class="files" style="margin-top:12px"><div class="muted">Loading…</div></div></div>`;
  const { shares } = await api("GET", "/api/v1/shares");
  const list = $("#list");
  if (!shares.length) { list.innerHTML = `<div class="empty">No active shares yet. <a href="/upload" data-link>Upload something</a> to get a link.</div>`; return; }
  list.innerHTML = shares.map((s) => shareRow(s)).join("");
  bindCopy(list);
  bindFilter(list);
  const byId = Object.fromEntries(shares.map((s) => [s.id, s]));
  $$("[data-edit]", list).forEach((b) => (b.onclick = () => editShare(byId[b.dataset.edit], () => mySharesPage(app))));
  $$("[data-del]", list).forEach((b) => armed(b, async () => {
    await api("DELETE", `/api/v1/shares/${encodeURIComponent(b.dataset.del)}`);
    toast("Share deleted", "ok");
    b.closest(".item").remove();
  }));
}

function editShare(s, done) {
  modal("Edit share", `
    <form id="ef">
      <label for="e-name">Title</label><input id="e-name" name="name" value="${h(s.name)}" maxlength="200">
      <label for="e-desc">Message</label><textarea id="e-desc" name="description">${h(s.description)}</textarea>
      <div class="cols">
        <div><label for="e-exp">Expires</label><select id="e-exp" name="expiration">${expirationOptions("", { keep: "Keep: " + (s.expires_at ? "expires " + when(s.expires_at) : "never") })}</select></div>
        <div><label for="e-views">View limit <span class="hint">(blank = unlimited)</span></label><input id="e-views" name="max_views" type="number" min="1" value="${s.max_views || ""}"></div>
      </div>
      <label for="e-pw">Password <span class="hint">${s.has_password ? "(blank keeps the current one)" : "(optional)"}</span></label>
      <input id="e-pw" name="password" type="password" autocomplete="new-password">
      ${s.has_password ? `<label class="check"><input type="checkbox" name="remove_pw"> Remove the password</label>` : ""}
      <div class="row end" style="margin-top:18px"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn">Save</button></div>
    </form>`, (body, close) => {
    $("#ef", body).onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      const patch = { name: f.name, description: f.description, max_views: Number(f.max_views) || 0 };
      if (f.expiration) patch.expiration = f.expiration;
      if (f.remove_pw) patch.password = "";
      else if (f.password) patch.password = f.password;
      try {
        await api("PATCH", `/api/v1/shares/${encodeURIComponent(s.id)}`, patch);
        toast("Share updated", "ok");
        close();
        done();
      } catch (err) { toast(err.message, "bad"); }
    };
  });
}

// ------------------------------------------------------------------ upload links

async function linksPage(app) {
  app.innerHTML = `
    <div class="card"><h1>Upload links</h1><p class="muted">Let someone send files to you. Their uploads appear here.</p>
      <form id="nf"><div class="cols">
        <div><label for="l-name">What are you asking for?</label><input id="l-name" name="name" placeholder="e.g. Your signed contract"></div>
        <div><label for="l-exp">Link works for</label><select id="l-exp" name="expiration">${expirationOptions("7d", { never: false })}</select></div>
        <div><label for="l-uses">Number of uploads</label><input id="l-uses" name="max_uses" type="number" min="1" value="1"></div>
        <div><label for="l-size">Max size <span class="hint">(e.g. 200MB)</span></label><input id="l-size" name="max_share_size" placeholder="${size(S.info["shares.max_size"])}"></div>
      </div>
      <label class="check"><input type="checkbox" name="simplified"> Simple page (just files, no options)</label>
      ${S.info.smtp_enabled ? `<label class="check"><input type="checkbox" name="notify"> Email me when someone uploads</label>` : ""}
      <div class="row end"><button class="btn">Create &amp; copy link</button></div></form>
    </div>
    <div class="card"><h2>Your links</h2><div id="list" class="files"><div class="muted">Loading…</div></div></div>`;
  $("#nf").onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try {
      const r = await api("POST", "/api/v1/reverse-shares", {
        name: f.name, expiration: f.expiration, max_uses: Number(f.max_uses) || 1,
        max_share_size: f.max_share_size || undefined, simplified: !!f.simplified, notify: !!f.notify,
      });
      copy(r.link, "Upload link created and copied");
      linksPage(app);
    } catch (err) { toast(err.message, "bad"); }
  };
  const { reverse_shares } = await api("GET", "/api/v1/reverse-shares");
  const list = $("#list");
  if (!reverse_shares.length) { list.innerHTML = `<div class="empty">No upload links yet.</div>`; return; }
  list.innerHTML = reverse_shares.map((r) => `
    <div class="file item"><div class="ext">⇣</div>
      <div class="name">${h(r.name || "Upload link")}<div class="muted small">${r.remaining_uses} use${r.remaining_uses === 1 ? "" : "s"} left · expires ${when(r.expires_at)} · up to ${size(r.max_share_size)} · ${r.shares.length} received</div>
        ${r.shares.map((s) => `<div class="small">→ <a href="/s/${encodeURIComponent(s.id)}" data-link>${h(s.name || s.id)}</a> <span class="muted">${s.file_count} file${s.file_count === 1 ? "" : "s"} · ${size(s.size)} · ${when(s.created_at)}</span></div>`).join("")}</div>
      <div class="row actions"><button class="btn secondary small" data-copy="${h(r.link)}" data-copy-msg="Link copied">Copy link</button>
      <button class="btn danger small" data-del="${h(r.id)}">Delete</button></div>
    </div>`).join("");
  bindCopy(list);
  $$("[data-del]", list).forEach((b) => armed(b, async () => {
    await api("DELETE", `/api/v1/reverse-shares/${encodeURIComponent(b.dataset.del)}`);
    toast("Upload link deleted", "ok");
    linksPage(app);
  }));
}

// ------------------------------------------------------------------ API keys & account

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

async function accountPage(app) {
  const me = S.me;
  app.innerHTML = `
    <div class="card"><h1>API keys</h1>
      <p class="muted">Start here to connect an AI agent or script: create a key, copy it once, paste the MCP config into your agent.</p>
      <form id="kf" class="keyform">
        <div><label for="k-name">Key name</label><input id="k-name" name="name" placeholder="e.g. Research agent"></div>
        <div><label for="k-scope">Access</label><select id="k-scope" name="scope">
          <option value="read,write">Read &amp; write</option><option value="read">Read only</option>
          ${me.is_admin ? '<option value="read,write,admin">Admin</option>' : ""}</select></div>
        <div><label for="k-exp">Expires</label><select id="k-exp" name="expires_days"><option value="0">Never</option><option value="7">In 7 days</option><option value="30">In 30 days</option><option value="90">In 90 days</option><option value="365">In 1 year</option></select></div>
        <div class="kf-btn"><button class="btn">Create key</button></div>
      </form>
      <p class="muted small">Read &amp; write: upload, edit and delete shares. Read only: list and read files. Admin: also manage users and settings.</p>
      <div id="newkey"></div>
      <h2 style="margin-top:22px">Your keys</h2><div id="keys" class="files"><div class="muted">Loading…</div></div>
    </div>
    <div class="card"><h2>How agents connect</h2><p class="muted">Replace <code>hk_your_key</code> with a key from above. Full guide: <a href="/docs" data-link>Agent docs</a> · <a href="/llms.txt">llms.txt</a> · <a href="/api/v1/openapi.json">OpenAPI</a></p>
      ${connectGuide("hk_your_key")}</div>
    <div class="card"><h2>Profile</h2>
      <form id="af"><div class="cols">
        <div><label for="p-user">Username</label><input id="p-user" name="username" value="${h(me.username)}"></div>
        <div><label for="p-mail">Email</label><input id="p-mail" name="email" type="email" value="${h(me.email)}"></div></div>
        <div class="row end" style="margin-top:14px"><button class="btn secondary">Save profile</button></div></form>
      <form id="pf"><h3 style="margin-top:20px">Change password</h3><div class="cols">
        <div><label for="p-old">Current password</label><input id="p-old" name="old_password" type="password" autocomplete="current-password"></div>
        <div><label for="p-new">New password</label><input id="p-new" name="new_password" type="password" minlength="8" autocomplete="new-password"></div></div>
        <div class="row end" style="margin-top:14px"><button class="btn secondary">Change password</button></div></form>
    </div>`;
  bindCopy(app);
  $("#af").onsubmit = async (e) => {
    e.preventDefault();
    try { S.me = await api("PATCH", "/api/v1/me", Object.fromEntries(new FormData(e.target))); toast("Profile saved", "ok"); } catch (err) { toast(err.message, "bad"); }
  };
  $("#pf").onsubmit = async (e) => {
    e.preventDefault();
    try { await api("POST", "/api/v1/me/password", Object.fromEntries(new FormData(e.target)), { keepToken: true }); toast("Password changed", "ok"); e.target.reset(); } catch (err) { toast(err.message, "bad"); }
  };
  $("#kf").onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try {
      const r = await api("POST", "/api/v1/me/keys", { name: f.name, scopes: f.scope.split(","), expires_days: Number(f.expires_days) || 0 });
      $("#newkey").innerHTML = `<div class="newkey"><b>Copy this key now — it won't be shown again.</b>
        <div class="linkbox"><input readonly value="${h(r.key)}" aria-label="New API key"><button class="btn" data-copy="${h(r.key)}" data-copy-msg="Key copied">Copy key</button></div>
        ${connectGuide(r.key)}</div>`;
      bindCopy($("#newkey"));
      e.target.reset();
      drawKeys();
    } catch (err) { toast(err.message, "bad"); }
  };
  await drawKeys();
}
async function drawKeys() {
  const { keys } = await api("GET", "/api/v1/me/keys");
  const el = $("#keys");
  if (!el) return;
  if (!keys.length) { el.innerHTML = `<div class="empty">No keys yet. Create one above.</div>`; return; }
  el.innerHTML = keys.map((k) => `<div class="file item"><div class="ext">key</div>
      <div class="name">${h(k.name)} ${k.scopes.split(",").map((s) => `<span class="badge ${s === "admin" ? "accent" : ""}">${h(s)}</span>`).join(" ")}
        <div class="muted small"><span class="mono">${h(k.prefix)}…</span> · created ${when(k.created_at)} · last used ${k.last_used_at ? when(k.last_used_at) : "never"}${k.expires_at ? " · expires " + when(k.expires_at) : ""}</div></div>
      <div class="row actions"><button class="btn danger small" data-rk="${h(k.id)}">Revoke</button></div></div>`).join("");
  $$("[data-rk]", el).forEach((b) => armed(b, async () => {
    await api("DELETE", `/api/v1/me/keys/${encodeURIComponent(b.dataset.rk)}`);
    toast("Key revoked", "ok");
    drawKeys();
  }));
}

// ------------------------------------------------------------------ docs

async function docsPage(app) {
  const txt = await (await fetch("/llms.txt")).text();
  app.innerHTML = `
    <div class="card"><h1>Connect an AI agent</h1>
      <p class="muted">Agents can upload files, share links, read what people send and create upload links.
      ${S.me ? `Create an API key on the <a href="/account" data-link>API keys</a> page.` : `Sign in and create an API key on the API keys page.`}</p>
      <div class="tabs" role="tablist"><button class="on" data-t="mcp">MCP</button><button data-t="curl">curl</button><button data-t="full">Full guide</button></div>
      <div id="tab"></div>
      <p class="small muted">Machine-readable: <a href="/llms.txt">/llms.txt</a> · <a href="/api/v1/openapi.json">OpenAPI</a></p>
    </div>`;
  const tabs = {
    mcp: `<p>Add this to your agent's MCP settings (Claude, Cursor, VS Code and others):</p>${codeBlock(mcpConfig("hk_your_key"))}`,
    curl: curlExamples("hk_your_key").map(([t, c]) => `<p>${h(t)}:</p>${codeBlock(c)}`).join(""),
    full: `<pre>${h(txt)}</pre>`,
  };
  const show = (t) => { $("#tab").innerHTML = tabs[t]; bindCopy($("#tab")); $$("[data-t]").forEach((b) => b.classList.toggle("on", b.dataset.t === t)); };
  $$("[data-t]").forEach((b) => (b.onclick = () => show(b.dataset.t)));
  show("mcp");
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
    <div class="card"><h1>Users</h1><p class="muted">Invite people and choose who is an administrator.</p>
      <form id="uf" class="cols">
        <div><label for="u-name">Username</label><input id="u-name" name="username" required minlength="3"></div>
        <div><label for="u-mail">Email</label><input id="u-mail" name="email" type="email" required></div>
        <div><label for="u-pw">Password <span class="hint">(blank = generate one)</span></label><input id="u-pw" name="password" type="password" autocomplete="new-password"></div>
        <div><label>&nbsp;</label><label class="check" style="margin:0"><input type="checkbox" name="is_admin"> Administrator</label></div>
        <div class="row end span2"><button class="btn">Add user</button></div>
      </form>
      <div id="created"></div>
    </div>
    <div class="card">${filterBox("Search users")}<div id="list" class="files" style="margin-top:12px"><div class="muted">Loading…</div></div></div>`;
  $("#uf").onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try {
      const r = await api("POST", "/api/v1/admin/users", { username: f.username, email: f.email, password: f.password, is_admin: !!f.is_admin });
      e.target.reset();
      toast("User added", "ok");
      $("#created").innerHTML = r.password
        ? `<div class="newkey"><b>Generated password for ${h(r.user.username)} — shown once.</b>
           <div class="linkbox"><input readonly value="${h(r.password)}" aria-label="Generated password"><button class="btn" data-copy="${h(r.password)}">Copy</button></div>
           <div class="muted small">${S.info.smtp_enabled ? "An invite email with this password was sent." : "Email is off, so give it to them yourself."}</div></div>` : "";
      bindCopy($("#created"));
      drawUsers();
    } catch (err) { toast(err.message, "bad"); }
  };
  await drawUsers();
}
async function drawUsers() {
  const { users } = await api("GET", "/api/v1/admin/users");
  const list = $("#list");
  if (!list) return;
  list.innerHTML = users.map((u) => {
    const me = u.id === S.me.id;
    return `<div class="file item"><div class="avatar">${h((u.username[0] || "?").toUpperCase())}</div>
      <div class="name">${h(u.username)} ${u.is_admin ? '<span class="badge accent">admin</span>' : ""} ${me ? '<span class="badge">you</span>' : ""}
        <div class="muted small">${h(u.email)} · joined ${when(u.created_at)}</div></div>
      ${me ? "" : `<div class="row actions">
        <button class="btn secondary small" data-admin="${h(u.id)}" data-on="${u.is_admin ? "0" : "1"}">${u.is_admin ? "Remove admin" : "Make admin"}</button>
        <button class="btn secondary small" data-pw="${h(u.id)}" data-name="${h(u.username)}">Set password</button>
        <button class="btn danger small" data-del="${h(u.id)}">Delete</button></div>`}</div>`;
  }).join("");
  bindFilter(list);
  $$("[data-admin]", list).forEach((b) => (b.onclick = async () => {
    try { await api("PATCH", `/api/v1/admin/users/${encodeURIComponent(b.dataset.admin)}`, { is_admin: b.dataset.on === "1" }); toast("User updated", "ok"); drawUsers(); }
    catch (e) { toast(e.message, "bad"); }
  }));
  $$("[data-pw]", list).forEach((b) => (b.onclick = () => modal("Set password for " + b.dataset.name, `
      <form id="spf"><label for="sp">New password <span class="hint">(at least 8 characters)</span></label><input id="sp" type="password" minlength="8" required autocomplete="new-password">
      <div class="row end" style="margin-top:16px"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn">Save</button></div></form>`, (body, close) => {
    $("#spf", body).onsubmit = async (e) => {
      e.preventDefault();
      try { await api("PATCH", `/api/v1/admin/users/${encodeURIComponent(b.dataset.pw)}`, { password: $("#sp", body).value }); toast("Password set", "ok"); close(); }
      catch (err) { toast(err.message, "bad"); }
    };
  })));
  $$("[data-del]", list).forEach((b) => armed(b, async () => {
    await api("DELETE", `/api/v1/admin/users/${encodeURIComponent(b.dataset.del)}`);
    toast("User and their shares deleted", "ok");
    drawUsers();
  }));
}

async function adminShares(app) {
  app.innerHTML = `${adminTabs("/admin/shares")}
    <div class="card"><h1>All shares</h1><p class="muted">Every share on this server, including expired, unfinished and removed ones.</p>
    ${filterBox("Search by title, id, file or user")}<div id="list" class="files" style="margin-top:12px"><div class="muted">Loading…</div></div></div>`;
  const { shares } = await api("GET", "/api/v1/shares/all");
  const list = $("#list");
  if (!shares.length) { list.innerHTML = `<div class="empty">No shares yet.</div>`; return; }
  list.innerHTML = shares.map((s) => shareRow(s, { admin: true })).join("");
  bindCopy(list);
  bindFilter(list);
  $$("[data-del]", list).forEach((b) => armed(b, async () => {
    await api("DELETE", `/api/v1/shares/${encodeURIComponent(b.dataset.del)}`);
    toast("Share deleted", "ok");
    b.closest(".item").remove();
  }));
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
    $("#save").textContent = n ? `Save ${n} change${n > 1 ? "s" : ""}` : "Save changes";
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
        <span class="pv-nav">Upload · My shares · API keys</span></div>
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
  } catch (e) {
    $("#app").innerHTML = `<div class="card narrow center"><h2>Can't reach the server</h2><p class="muted">${h(e.message)}</p></div>`;
    return;
  }
  render();
})();
