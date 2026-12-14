/* Web app: share files, share pages, upload-link pages, Shares (sent, received, upload links),
   Agents (API keys + connection guide), profile and admin (overview, users, all shares, settings).
   Look: the "Harbor" design (app.css). Icons: ICONS from icons.js (Lucide). */
"use strict";

const S = { info: null, token: localStorage.getItem("session") || "", me: null, newReceived: 0 };
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const DEFAULT_ACCENT = "#1F5BD6";

// ------------------------------------------------------------------ helpers

function h(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
/** A Lucide icon. */
function I(name, cls = "") {
  return `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[name] || ""}</svg>`;
}
function size(n) {
  n = Number(n) || 0;
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
  return i ? n.toFixed(1) + "\u00a0" + u[i] : n + "\u00a0B"; // never "150.0 / MB" across lines
}
function plural(n, word, many = word + "s") { return `${n} ${n === 1 ? word : many}`; }
const now = () => Date.now() / 1000;
const fmt = (ts, o) => new Date(ts * 1000).toLocaleDateString("en-US", o);
/** "Dec 21, 2026" */
function dateShort(ts) { return fmt(ts, { month: "short", day: "numeric", year: "numeric" }); }
/** "Dec 21" */
function dateDay(ts) { return fmt(ts, { month: "short", day: "numeric" }); }
/** "Mon, Dec 21" */
function dateMid(ts) { return fmt(ts, { weekday: "short", month: "short", day: "numeric" }); }
/** "Mon, Dec 21, 2026" */
function dateLong(ts) { return fmt(ts, { weekday: "short", month: "short", day: "numeric", year: "numeric" }); }
function timeOf(ts) { return new Date(ts * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }); }
function unitSpan(secs) {
  const a = Math.abs(secs);
  const [n, unit] = a < 3570 ? [Math.max(1, Math.round(a / 60)), "minute"] : a < 84600 ? [Math.round(a / 3600), "hour"] : [Math.round(a / 86400), "day"];
  return `${n}\u00a0${n === 1 ? unit : unit + "s"}`;
}
/** Past times: relative under a week ("5 minutes ago", "Yesterday"), then a date. */
function ago(ts) {
  if (!ts) return "never";
  const d = now() - ts;
  if (d < 45) return "just now";
  if (d < 86400) return unitSpan(d) + " ago";
  if (d < 2 * 86400) return "yesterday";
  if (d < 7 * 86400) return unitSpan(d) + " ago";
  return dateShort(ts);
}
/** ago() where it stands alone, e.g. in a table cell: "Yesterday", "Just now". */
function agoCap(ts) { const a = ago(ts); return a[0].toUpperCase() + a.slice(1); }
/** A meta line whose parts never split from their dot: "PDF ·" / "597 B ·" / "2 hours ago". Parts are HTML. */
function metaLine(parts) {
  return parts.map((x, i) => `<span class="nowrap">${x}${i < parts.length - 1 ? " ·" : ""}</span>`).join(" ");
}
/** Future times: "in 7 days". */
function inRel(ts) { return "in " + unitSpan(ts - now()); }
function ext(name) {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name || "");
  return m ? m[1].toLowerCase() : "";
}
function shownName(u) { return (u && (u.display_name || u.username)) || ""; }
/** "Alex Lee" -> "AL", "alex" -> "A", "dana@partner.io" -> "D". */
function initials(name) {
  const base = String(name || "").trim().split("@")[0];
  const w = base.split(/\s+/).filter(Boolean);
  if (!w.length) return "?";
  return ((w.length > 1 ? [...w[0]][0] + [...w[w.length - 1]][0] : [...w[0]][0]) || "?").toUpperCase();
}
/** "Alex Lee" -> "Alex"; emails stay whole. */
function firstName(name) { return /@/.test(name) ? name : String(name || "").trim().split(/\s+/)[0] || name; }
function avatar(name, cls = "") { return `<span class="avatar ${cls}" aria-hidden="true">${h(initials(name))}</span>`; }
/** Replacing a button's content between mousedown and mouseup cancels the click, so only real changes are written. */
function setHTML(el, html) { if (el && el._html !== html) { el._html = html; el.innerHTML = html; } }
function badge(label, kind = "", icon = "") { return `<span class="badge ${kind}">${icon ? I(icon) : ""}${h(label)}</span>`; }

const KIND_BY_EXT = {
  pdf: "PDF document", xlsx: "Excel spreadsheet", xls: "Excel spreadsheet", ods: "Spreadsheet", numbers: "Spreadsheet",
  csv: "CSV table", docx: "Word document", doc: "Word document", odt: "Document", rtf: "Document", pages: "Document",
  pptx: "PowerPoint", ppt: "PowerPoint", odp: "Presentation", key: "Keynote", zip: "Zip archive", rar: "Archive",
  "7z": "Archive", gz: "Archive", tgz: "Archive", tar: "Archive", md: "Markdown", txt: "Text", log: "Log file",
  json: "JSON", yaml: "YAML", yml: "YAML", toml: "TOML", xml: "XML", html: "Web page", svg: "SVG image",
};
/** Plain-language type, a short tag, a colour family and how (if at all) the page can preview it. */
function kind(f) {
  const e = ext(f.name), m = String(f.mime || "").toLowerCase();
  const preview = /^image\/(png|jpeg|gif|webp|avif|svg\+xml)$/.test(m) ? "image" : m === "application/pdf" ? "pdf"
    : m.startsWith("video/") ? "video" : m.startsWith("audio/") ? "audio"
    : m.startsWith("text/") || m === "application/json" || /^(md|json|csv|log|ya?ml|toml|txt)$/.test(e) ? "text" : null;
  const label = KIND_BY_EXT[e] || { image: "Image", video: "Video", audio: "Audio", text: "Text" }[preview] || (e ? e.toUpperCase() + " file" : "File");
  const family = /^(pdf|docx?|odt|rtf|pages|pptx?|odp|key)$/.test(e) ? "doc" : /^(xlsx?|ods|csv|numbers)$/.test(e) ? "sheet"
    : preview === "image" || /^(png|jpe?g|gif|webp|avif|svg|heic)$/.test(e) ? "image" : preview === "video" || preview === "audio" ? "video"
    : /^(zip|rar|7z|gz|tgz|tar)$/.test(e) ? "archive" : "text";
  return { label, preview, tag: (e || "file").slice(0, 4), family };
}
/** File type tile; images can show their own thumbnail (`thumb` = URL). */
function fileIcon(f, thumb = "") {
  const k = kind(f);
  // The type label shows until the thumbnail has loaded, and stays if it fails (see the listeners in start()).
  return `<span class="file-icon ${k.family}" aria-hidden="true">${h(k.tag)}${thumb && k.preview === "image" ? `<img alt="" src="${h(thumb)}">` : ""}</span>`;
}
function shareIcon(s) {
  return s.file_count > 1 || !s.files[0] ? `<span class="file-icon multi" aria-hidden="true">${I("files")}</span>` : fileIcon(s.files[0]);
}
function typeList(s) { return [...new Set(s.files.map((f) => kind(f).tag.toUpperCase()))].slice(0, 4).join(", "); }
/** "a.pdf + 2 more", with names in the server's order (case-insensitive), so drafts and results agree. */
function fallbackTitle(names) {
  const first = names.reduce((a, b) => (a === null || b.toLowerCase() < a.toLowerCase() ? b : a), null);
  return !names.length ? "" : names.length === 1 ? first : `${first} + ${names.length - 1} more`;
}
/** Shares without a title are named after their files, never their random id. */
function shareTitle(s) { return s.name || fallbackTitle((s.files || []).map((f) => f.name)) || s.id; }
/** "3 files · XLSX, PNG, PDF" or "PDF document · 1 file". */
function shareMeta(s) {
  return s.file_count > 1 ? `${plural(s.file_count, "file")} · ${typeList(s)}` : `${s.files[0] ? kind(s.files[0]).label : "File"} · 1 file`;
}
/** Expiry as a badge: amber when it is close. */
function expiryBadge(ts) {
  if (!ts) return badge("Never expires", "", "calendar");
  const left = ts - now();
  if (left <= 0) return badge("Expired", "", "clock");
  if (left < 3 * 86400) return badge("Expires " + inRel(ts), "warning", "clock");
  return badge("Expires " + dateDay(ts), "", "calendar");
}
function baseUrl() { return (S.info["server.public_url"] || location.origin).replace(/\/$/, ""); }
function baseHost() { return baseUrl().replace(/^https?:\/\//, ""); }

function toast(msg, kind = "ok") {
  const t = document.createElement("div");
  t.className = "toast " + kind;
  t.setAttribute("role", kind === "bad" ? "alert" : "status");
  t.innerHTML = I(kind === "bad" ? "circle-alert" : kind === "info" ? "info" : "circle-check") + `<span>${h(msg)}</span>`;
  $("#toasts").appendChild(t);
  setTimeout(() => t.remove(), kind === "bad" ? 6000 : 3600);
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { prompt("Copy this:", text); return false; }
}
/** "Copied" for 2 s at the same width, plus a toast. */
function flashCopied(b) {
  if (b._t) clearTimeout(b._t); else b._orig = b.innerHTML;
  if (!b.classList.contains("icon-btn")) b.style.minWidth = b.offsetWidth + "px";
  b.innerHTML = b.classList.contains("icon-btn") ? I("check") : I("check") + "Copied";
  b.classList.add("copied");
  b._t = setTimeout(() => { b.innerHTML = b._orig; b.classList.remove("copied"); b._t = null; }, 2000);
}
function bindCopy(root = document) {
  $$("[data-copy]", root).forEach((b) => (b.onclick = async (e) => {
    e.preventDefault();
    if (!(await copyText(b.dataset.copy))) return;
    flashCopied(b);
    toast(b.dataset.copyMsg || "Copied");
  }));
}
/** An icon-only button: the label is its aria-label and tooltip. */
function iconBtn(icon, label, attrs = "", cls = "") {
  return `<button type="button" class="icon-btn ${cls}" aria-label="${h(label)}" data-tip="${h(label)}" ${attrs}>${I(icon)}</button>`;
}
function moreBtn(attrs) { return iconBtn("ellipsis", "More actions", `aria-haspopup="menu" aria-expanded="false" ${attrs}`); }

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
    if (res.status === 401 && S.token && !extra.keepToken) signOutLocal();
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
  if (a && a.origin === location.origin && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
    e.preventDefault();
    closeMobileMenu();
    go(a.pathname + a.search);
  }
});
window.addEventListener("popstate", render);

// ------------------------------------------------------------------ dialogs, menus

/**
 * A dialog: header (title, subtitle, close), body, and a footer strip. `mount(m)` gets
 * { el, body, close, busy(on), set({ title, subtitle, body, foot, footLeft, cls, sticky }) } to wire it
 * up or redraw a part. `focus`: "cancel" (confirms), "dialog" (previews), else the first field.
 */
function modal({ title, subtitle = "", body = "", foot = "", footLeft = "", cls = "", focus = "", mount, onClose } = {}) {
  const back = document.createElement("div");
  back.className = "modal-back";
  back.innerHTML = `<div class="modal ${cls}" role="dialog" aria-modal="true">
    <div class="modal-head"><div class="heading"><h2 id="m-title"></h2><p id="m-sub"></p></div>${iconBtn("x", "Close", "data-close")}</div>
    <div class="modal-body"></div><div class="modal-foot"></div></div>`;
  document.body.appendChild(back);
  const box = $(".modal", back), bodyEl = $(".modal-body", back), footEl = $(".modal-foot", back);
  const cur = { foot: "", footLeft: "" };
  const set = (p) => {
    if (p.title !== undefined) { $("#m-title", back).textContent = p.title; box.setAttribute("aria-label", p.title); }
    if (p.subtitle !== undefined) { $("#m-sub", back).textContent = p.subtitle; $("#m-sub", back).hidden = !p.subtitle; }
    if (p.body !== undefined) bodyEl.innerHTML = p.body;
    if (p.foot !== undefined) {
      cur.foot = p.foot;
      footEl.innerHTML = `<div class="left"></div>` + p.foot;
      footEl.hidden = !p.foot;
    }
    if (p.footLeft !== undefined || p.foot !== undefined) {
      cur.footLeft = p.footLeft ?? (p.foot !== undefined ? "" : cur.footLeft);
      $(".left", footEl).innerHTML = cur.footLeft;
    }
    if (p.cls !== undefined) box.className = "modal " + p.cls;
    // A dialog showing something that can't be shown again (a new key or password) ignores stray backdrop clicks.
    if (p.sticky !== undefined) sticky = p.sticky;
  };
  let sticky = false, busy = false;
  set({ title, subtitle, body, foot, footLeft });
  // Focus goes back to what opened the dialog; a menu item is gone by then, so its menu button.
  const active = document.activeElement;
  const prevFocus = active && active !== document.body && active.isConnected ? active : S.lastAnchor;
  const keys = (e) => {
    if (e.key === "Escape" && !$(".menu-pop")) return dismiss();
    if (e.key !== "Tab") return;
    // Keep Tab inside the dialog.
    const f = $$('a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', box)
      .filter((x) => x.offsetParent !== null);
    if (!f.length) return;
    const i = f.indexOf(document.activeElement);
    if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && (i === f.length - 1 || i === -1)) { e.preventDefault(); f[0].focus(); }
  };
  const close = () => {
    if (!back.isConnected) return;
    back.remove();
    document.removeEventListener("keydown", keys);
    document.body.style.overflow = "";
    if (prevFocus && prevFocus.isConnected) prevFocus.focus();
    else regainFocus();
    if (onClose) onClose();
  };
  back.addEventListener("mousedown", (e) => { back._downOnBack = e.target === back; });
  // While busy (saving), Cancel, ✕, Escape and the backdrop can't close the dialog under the running save.
  const dismiss = () => { if (!busy) close(); };
  back.addEventListener("click", (e) => {
    if ((e.target === back && back._downOnBack && !sticky) || e.target.closest("[data-close]")) dismiss();
  });
  document.addEventListener("keydown", keys);
  document.body.style.overflow = "hidden";
  const setBusy = (on) => { busy = on; $$("[data-close]", box).forEach((b) => (b.disabled = on)); };
  const m = { el: back, body: bodyEl, foot: footEl, close, set, busy: setBusy };
  if (mount) mount(m);
  // Never the confirming button: Enter must not delete or revoke by accident.
  const first = $("input:not([type=hidden]):not([readonly]), textarea, select", bodyEl);
  // "dialog": the dialog itself takes focus (previews), so no button shows its focus ring or tooltip on open.
  if (focus === "dialog") box.tabIndex = -1;
  const target = focus === "cancel" ? $(".modal-foot [data-close]", back) : focus === "dialog" ? box : first;
  (target || $(".modal-head [data-close]", back)).focus();
  return m;
}

/** Asks before something that can't be undone. `text` and `target` are HTML. */
function confirmAction({ title, text, target = "", action = "Delete", run }) {
  modal({
    title, cls: "confirm", focus: "cancel",
    body: `<p class="muted">${text}</p>${target}`,
    foot: `<button type="button" class="btn secondary" data-close>Cancel</button><button type="button" class="btn danger" id="cf-go">${I("trash-2")}${h(action)}</button>`,
    mount: ({ el, close, busy }) => {
      const b = $("#cf-go", el);
      b.onclick = async () => {
        b.disabled = true;
        busy(true);
        try { await run(); busy(false); close(); } catch (err) { busy(false); toast(err.message, "bad"); b.disabled = false; }
      };
    },
  });
}
function targetBox(icon, title, meta) {
  return `<div class="target">${icon}<div class="text"><b>${h(title)}</b><span>${h(meta)}</span></div></div>`;
}

/** Dropdown under `anchor`. Items: { label, icon, run, danger } | { head } (HTML) | "-". */
function popMenu(anchor, items) {
  const open = $(".menu-pop");
  if (open) { open._close(); if (open._anchor === anchor) return; }
  const m = document.createElement("div");
  m.className = "menu-pop";
  m.setAttribute("role", "menu");
  m.innerHTML = items.map((it, n) => it === "-" ? "<hr>" : it.head ? `<div class="menu-head">${it.head}</div>`
    : `<button type="button" role="menuitem" data-i="${n}" class="${it.danger ? "danger" : ""}">${it.icon ? I(it.icon) : ""}${h(it.label)}</button>`).join("");
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(innerWidth - m.offsetWidth - 8, r.right - m.offsetWidth)) + scrollX + "px";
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
    if (e.key === "Tab") { e.preventDefault(); close(); anchor.focus(); }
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
  buttons.forEach((b) => (b.onclick = () => {
    close();
    S.lastAnchor = anchor;
    // The action may redraw the list under the menu button: regainFocus() finds its replacement.
    if (anchor.dataset.menu) S.refocus = { menu: anchor.dataset.menu, until: Date.now() + 10_000 };
    items[Number(b.dataset.i)].run();
  }));
  anchor.setAttribute("aria-expanded", "true");
  if (buttons[0]) buttons[0].focus();
}
/**
 * After a row action redraws a list, focus has fallen to <body>: put it back on the same row's ⋯
 * button, or on the page heading if the row is gone. Called at the end of each list draw.
 */
function regainFocus() {
  const r = S.refocus;
  if (!r || Date.now() > r.until || $(".modal-back")) return;
  const a = document.activeElement;
  if (a && a !== document.body && a.isConnected) return;
  S.refocus = null;
  const b = $(`[data-menu="${CSS.escape(r.menu)}"]`);
  if (b) return b.focus();
  const t = $("h1");
  if (t) { t.tabIndex = -1; t.focus(); }
}

// ------------------------------------------------------------------ brand colour

function hexRgb(hex) {
  let x = hex.replace("#", "");
  if (x.length === 3) x = [...x].map((c) => c + c).join("");
  return [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16));
}
function rgbHex(c) { return "#" + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("").toUpperCase(); }
function lum(hex) {
  const [r, g, b] = hexRgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); }
function mix(a, b, t) { const p = hexRgb(a), q = hexRgb(b); return rgbHex(p.map((v, i) => v + (q[i] - v) * t)); }
/** Moves `c` towards `to` (black or white) until it reaches `ratio` against `bg`. */
function shadeUntil(c, bg, ratio, to) {
  for (let t = 0; t <= 1.0001; t += 0.02) { const x = mix(c, to, t); if (contrast(x, bg) >= ratio) return x; }
  return to;
}
/**
 * CSS variables for a custom accent. Buttons keep the accent and switch to dark text when white text
 * would be under 4.5:1; controls (toggles, checkboxes, focus rings) and links use a darker (light theme)
 * or lighter (dark theme) shade when the accent is under 3:1 / 4.5:1 against the surface.
 */
function brandPalette(accent) {
  const A = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(accent || "") ? rgbHex(hexRgb(accent)) : DEFAULT_ACCENT;
  const white = "#FFFFFF", ink = "#0B1424", light = "#FFFFFF", dark = "#111C2E";
  const onPrimary = contrast(white, A) >= 4.5 ? white : ink;
  const lightControl = contrast(A, light) >= 3 ? A : shadeUntil(A, light, 3, "#000000");
  const darkControl = contrast(A, dark) >= 3 ? A : shadeUntil(A, dark, 3, "#FFFFFF");
  const lt = shadeUntil(A, light, 4.5, "#000000"), dt = shadeUntil(A, dark, 5.5, "#FFFFFF");
  return {
    accent: A, onPrimary, lightControl, whiteRatio: contrast(white, A), surfaceRatio: contrast(A, light),
    light: {
      "--primary": A, "--primary-hover": onPrimary === white ? mix(A, "#000000", 0.12) : mix(A, "#000000", 0.08), "--on-primary": onPrimary,
      "--primary-text": lt, "--primary-soft": mix(A, light, 0.9), "--primary-soft-border": mix(A, light, 0.76), "--focus-ring": mix(A, light, 0.78),
      "--focus": lightControl, "--control": lightControl, "--avatar-bg": mix(A, light, 0.84), "--avatar-text": lt,
      "--chrome-active": shadeUntil(A, "#0B1F3A", 3, "#FFFFFF"), "--file-video": lt, "--file-video-bg": mix(A, light, 0.9),
    },
    dark: {
      "--primary": A, "--primary-hover": mix(A, "#000000", 0.12), "--on-primary": onPrimary,
      "--primary-text": dt, "--primary-soft": mix(A, dark, 0.8), "--primary-soft-border": mix(A, dark, 0.62), "--focus-ring": mix(A, dark, 0.66),
      "--focus": dt, "--control": darkControl, "--avatar-bg": mix(A, dark, 0.62), "--avatar-text": shadeUntil(A, mix(A, dark, 0.62), 6, "#FFFFFF"),
      "--chrome-active": shadeUntil(A, "#0F1B30", 3, "#FFFFFF"), "--file-video": dt, "--file-video-bg": mix(A, dark, 0.8),
    },
  };
}
const darkScheme = () => matchMedia("(prefers-color-scheme: dark)").matches;
const varsCss = (vars) => Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(";");
function applyAccent(accent) {
  let el = $("#brand-vars");
  if (!el) { el = document.createElement("style"); el.id = "brand-vars"; document.head.appendChild(el); }
  const A = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(accent || "") ? rgbHex(hexRgb(accent)) : DEFAULT_ACCENT;
  if (A === DEFAULT_ACCENT) { el.textContent = ""; return; }
  const p = brandPalette(A);
  el.textContent = `:root{${varsCss(p.light)}}@media (prefers-color-scheme: dark){:root{${varsCss(p.dark)}}}`;
}
applyAccent(($('meta[name="accent"]') || {}).content);

// ------------------------------------------------------------------ chrome

// Same rule as the server's favicon: configured letters, else the name's initials ("Acme Files" -> "AF").
function logoLetters(text, name) {
  const set = [...(text || "").trim()].slice(0, 2).join("");
  return set || (name || "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0]).join("").toUpperCase() || "·";
}
function markHtml(letters, cls = "") { return `<span class="mark ${cls}" aria-hidden="true"><span>${h(letters)}</span></span>`; }

function setBrand() {
  const i = S.info;
  applyAccent(i["brand.accent"]);
  $("#logo").innerHTML = `<span>${h(logoLetters(i["brand.logo_text"], i["brand.name"]))}</span>`;
  $("#brand-name").textContent = i["brand.name"];
  document.title = i["brand.name"];
}
async function refreshInfo() {
  S.info = await api("GET", "/api/v1/info");
  setBrand();
}

/** Share and upload-link pages belong to their visitors: no account prompts there. */
function isVisitorPage(p) { return /^\/(s|u)\//.test(p); }
const isHttps = () => location.protocol === "https:";

function closeMobileMenu() {
  document.body.classList.remove("menu-open");
  const b = $("#menu");
  if (b) b.setAttribute("aria-expanded", "false");
}

function nav() {
  const p = location.pathname, i = S.info;
  const mode = S.me ? "app" : isVisitorPage(p) ? "recipient" : p === "/setup" ? "setup" : "public";
  const item = (href, label, icon, on, extra = "") =>
    `<a href="${href}" data-link class="${on ? "active" : ""}" ${on ? 'aria-current="page"' : ""}>${I(icon)}<span>${label}</span>${extra}</a>`;
  const pill = S.newReceived ? `<span class="new-pill" aria-label="${plural(S.newReceived, "new file share")} received">${S.newReceived} new</span>` : "";
  let navHtml = "", end = "", mobile = "";
  $("#topbar").className = "topbar " + mode;
  if (mode === "app") {
    const links = [
      ["/upload", "Share files", "upload", p === "/upload", ""],
      ["/shares", "Shares", "share-2", p.startsWith("/shares") || p === "/links" || /^\/s\//.test(p), pill],
      ["/agents", "Agents", "bot", p === "/agents", ""],
      ...(S.me.is_admin ? [["/admin", "Admin", "gauge", p.startsWith("/admin"), ""]] : []),
    ];
    navHtml = links.map((l) => item(...l)).join("");
    end = `<button class="account-btn" id="userbtn" aria-haspopup="menu" aria-expanded="false">${avatar(shownName(S.me))}<span>${h(shownName(S.me))}</span>${I("chevron-down")}</button>`;
    mobile = links.slice(0, 3).map((l) => item(...l)).join("") + `<hr>
      <div class="who">${avatar(shownName(S.me))}<div><b>${h(shownName(S.me))}</b><span>${h(S.me.email)}${S.me.is_admin ? " · Administrator" : ""}</span></div></div>
      ${item("/account", "Profile", "user", p === "/account")}${S.me.is_admin ? item("/admin", "Admin", "gauge", p.startsWith("/admin")) : ""}
      <button type="button" data-signout>${I("log-out")}Sign out</button>`;
  } else if (mode === "public") {
    const docs = item("/docs", "Agent docs", "book-open", p === "/docs");
    navHtml = `<div class="grow"></div>${docs}`;
    end = (p !== "/signin" ? `<a class="btn on-chrome sm" href="/signin" data-link>Sign in</a>` : "") +
      (i["shares.allow_registration"] && p !== "/signup" ? `<a class="bar-link" href="/signup" data-link>Sign up</a>` : "");
    mobile = (i["shares.allow_anonymous"] ? item("/upload", "Share files", "upload", p === "/upload") : "") + docs +
      item("/signin", "Sign in", "user", p === "/signin") + (i["shares.allow_registration"] ? item("/signup", "Sign up", "user-plus", p === "/signup") : "");
  } else if (mode === "recipient" && isHttps()) {
    end = `<span class="bar-trust">${I("lock")}Secure connection (HTTPS)</span>`;
  }
  $("#nav").innerHTML = navHtml;
  $("#nav").classList.toggle("nav-end", mode === "public");
  $("#bar-end").innerHTML = end;
  $("#mobile-menu").innerHTML = mobile;
  const mb = $("#menu");
  mb.hidden = !mobile;
  const open = document.body.classList.contains("menu-open");
  mb.innerHTML = (open ? I("x") : I("menu")) + (S.newReceived && mode === "app" && !open ? '<span class="unread"></span>' : "");
  const signOut = async () => {
    try { await api("POST", "/api/v1/auth/logout"); } catch {}
    signOutLocal(); closeMobileMenu(); go("/");
  };
  $$("[data-signout]").forEach((b) => (b.onclick = signOut));
  const ub = $("#userbtn");
  if (ub) ub.onclick = () => popMenu(ub, [
    { head: `${avatar(shownName(S.me))}<div class="text"><b>${h(shownName(S.me))}</b><span>${h(S.me.email)}</span></div>` },
    { label: "Profile", icon: "user", run: () => go("/account") },
    ...(S.me.is_admin ? [{ label: "Admin", icon: "gauge", run: () => go("/admin") }] : []),
    "-",
    { label: "Sign out", icon: "log-out", run: signOut },
  ]);
  // Footer: the organisation's line and help link on pages outsiders see; the agent guide on public pages.
  const foot = [];
  if (mode !== "app") {
    if (i["brand.footer"]) foot.push(`<span>${h(i["brand.footer"])}</span>`);
    if (i["brand.support_url"]) foot.push(`<a href="${h(i["brand.support_url"])}" target="_blank" rel="noopener">Help &amp; legal</a>`);
    // Before setup every page leads to /setup, the guide included.
    if (mode === "public" && !i.setup_required) foot.push(`<a href="/docs" data-link>For AI agents</a>`);
  }
  $("#footer").innerHTML = foot.join(`<span class="dot" aria-hidden="true">·</span>`);
  $("#footer").className = "footer" + (mode === "recipient" ? " ruled" : "");
}

/** Counts shares received through the user's upload links since they last looked. */
async function countNewReceived() {
  if (!S.me) return;
  const key = "seen_received:" + S.me.id;
  if (!localStorage.getItem(key)) localStorage.setItem(key, String(Math.floor(now())));
  try {
    const { reverse_shares } = await api("GET", "/api/v1/reverse-shares");
    const seen = Number(localStorage.getItem(key));
    S.newReceived = reverse_shares.flatMap((r) => r.shares).filter((s) => s.created_at > seen).length;
  } catch { S.newReceived = 0; }
}
function markReceivedSeen() {
  localStorage.setItem("seen_received:" + S.me.id, String(Math.floor(now())));
  S.newReceived = 0;
}

async function render() {
  const p = location.pathname;
  const app = $("#app");
  if (S.info.setup_required && p !== "/setup") return go("/setup");
  $$(".menu-pop").forEach((m) => m._close());
  $$(".modal-back").forEach((m) => m.remove());
  S.refocus = null; // a new page: nothing to put focus back on
  document.body.style.overflow = "";
  document.body.classList.remove("has-mbar");
  closeMobileMenu();
  nav();
  window.scrollTo(0, 0);
  const needUser = (fn) => (S.me ? fn() : go("/signin?next=" + encodeURIComponent(p)));
  const needAdmin = (fn) => needUser(() => (S.me.is_admin ? fn() : notFound(app)));
  try {
    let m;
    if (p === "/") return home(app);
    if (p === "/signin") return authPage(app, "signin");
    if (p === "/signup") return S.info["shares.allow_registration"] ? authPage(app, "signup") : redirect("/signin");
    if (p === "/setup") return S.info.setup_required ? authPage(app, "setup") : go("/");
    if (p === "/upload") return S.me || S.info["shares.allow_anonymous"] ? uploadPage(app) : go("/signin?next=/upload");
    if (p === "/shares") return await needUser(() => sharesHub(app, "sent"));
    if (p === "/shares/received") return await needUser(() => sharesHub(app, "received"));
    if (p === "/shares/links") return await needUser(() => sharesHub(app, "links"));
    if (p === "/links") return redirect("/shares/links");
    if (p === "/agents") return await needUser(() => agentsPage(app));
    if (p === "/account/keys") return redirect("/agents");
    if (p === "/account") return await needUser(() => profilePage(app));
    if (p === "/docs") return S.me ? redirect("/agents") : docsPage(app);
    if (p === "/admin") return await needAdmin(() => adminOverview(app));
    if (p === "/admin/users") return await needAdmin(() => adminUsers(app));
    if (p === "/admin/shares") return await needAdmin(() => adminShares(app));
    if (p === "/admin/settings") return await needAdmin(() => adminSettings(app));
    if ((m = /^\/s\/([^/]+)\/?$/.exec(p))) return sharePage(app, decodeURIComponent(m[1]));
    if ((m = /^\/u\/([^/]+)\/?$/.exec(p))) return reverseUploadPage(app, decodeURIComponent(m[1]));
    notFound(app);
  } catch (e) {
    app.innerHTML = `<div class="page narrow"><div class="card status-card"><div class="status-badge danger">${I("circle-alert")}</div>
      <h2>Something went wrong</h2><p class="muted">${h(e.message)}</p></div></div>`;
  }
}
function notFound(app) {
  app.innerHTML = `<div class="page narrow"><div class="card status-card"><div class="status-badge">${I("link-2-off")}</div>
    <h2>Page not found</h2><p class="muted">There's nothing at this address.</p>
    <p style="margin-top:20px"><a class="btn secondary" href="/" data-link>Go home</a></p></div></div>`;
}

/** "Paste a Hatch link" field: opens share links (/s/…) and upload links (/u/…). */
function pasteLinkField(id, { label = "Paste a Hatch link", button = "Open", primary = false, hint = "Share links and upload links both work", placeholder = baseHost() + "/s/… or /u/…" } = {}) {
  return `<form class="link-form field" id="${id}" novalidate>
    ${label ? `<label for="${id}-in">${h(label)}</label>` : ""}
    <div class="row nowrap"><div class="input grow">${I("link")}<input id="${id}-in" aria-label="${h(label || "Link")}" placeholder="${h(placeholder)}" autocomplete="off" aria-describedby="${id}-msg"></div>
      <button class="btn ${primary ? "" : "secondary"}">${primary ? I("arrow-right") : ""}${h(button)}</button></div>
    <div id="${id}-msg"><div class="hint">${h(hint)}</div></div></form>`;
}
function bindPasteLink(id) {
  const f = $("#" + id), input = $(`#${id}-in`), msg = $(`#${id}-msg`), hint = msg.innerHTML;
  input.oninput = () => { input.removeAttribute("aria-invalid"); msg.innerHTML = hint; };
  f.onsubmit = (e) => {
    e.preventDefault();
    const v = input.value.trim();
    const m = /\/(s|u)\/([A-Za-z0-9_-]{3,64})/.exec(v) || (/^[A-Za-z0-9_-]{3,64}$/.test(v) ? [null, "s", v] : null);
    if (!m) {
      input.setAttribute("aria-invalid", "true");
      msg.innerHTML = `<div class="field-error" role="alert">${I("circle-alert")}<span>That doesn't look like a link from here. Share links contain /s/, upload links /u/.</span></div>`;
      input.focus();
      return;
    }
    go(`/${m[1]}/${m[2]}`);
  };
}

// ------------------------------------------------------------------ home

/**
 * Signed-out front door: drop files to share them. People with a link open it directly, and the top
 * bar has Sign in and Sign up. Files dropped here wait in memory (S.pendingFiles) through sign-in
 * when this server needs an account to share.
 */
function home(app) {
  const i = S.info;
  if (S.me) return redirect("/upload");
  if (!i["brand.show_home_page"]) return redirect("/signin");
  const canUpload = i["shares.allow_anonymous"], reg = i["shares.allow_registration"];
  app.innerHTML = `<div class="page">
    <section class="hero">${markHtml(logoLetters(i["brand.logo_text"], i["brand.name"]), "lg")}<h1>${h(i["brand.name"])}</h1><p>${h(i["brand.tagline"])}</p></section>
    <div class="home-drop">${dropZone("home-", "big", { title: "Drop files here to share them", max: Number(i["shares.max_size"]) })}
      ${canUpload ? "" : `<p class="caption muted center">You'll sign in${reg ? " or create an account" : ""} first. Your files wait here meanwhile.</p>`}</div>
    <ul class="features">
      <li><span class="tile">${I("clock")}</span><b>Links that expire</b><span>Pick when a link stops working.</span></li>
      <li><span class="tile">${I("lock")}</span><b>Passwords &amp; view limits</b><span>Control who opens it, and how often.</span></li>
      <li><span class="tile">${I("inbox")}</span><b>Upload links</b><span>Let anyone send files to you.</span></li>
      <li><span class="tile">${I("bot")}</span><b>Built for agents</b><span>API keys, REST and MCP.</span><a href="/docs" data-link>How it works ${I("arrow-right")}</a></li>
    </ul></div>`;
  $(".hero .mark").classList.toggle("on-light", S.info && brandPalette(i["brand.accent"]).onPrimary !== "#FFFFFF");
  bindDrop(app, "home-", (list) => {
    if (!list.length) return;
    S.pendingFiles = [...list];
    go(canUpload ? "/upload" : "/signin?next=/upload");
  });
}

// ------------------------------------------------------------------ auth

function inputField({ id, name, label, type = "text", icon, value = "", placeholder = "", hint = "", optional = "", attrs = "" }) {
  return `<div class="field"><label for="${id}">${h(label)}${optional ? `<span class="optional">${h(optional)}</span>` : ""}</label>
    <div class="input">${icon ? I(icon) : ""}<input id="${id}" name="${name || id}" type="${type}" value="${h(value)}" placeholder="${h(placeholder)}" ${attrs}></div>
    <div class="msg" id="${id}-msg">${hint ? `<div class="hint">${h(hint)}</div>` : ""}</div></div>`;
}
function setFieldError(id, text) {
  const input = $("#" + id), box = $(`#${id}-msg`);
  input.setAttribute("aria-invalid", "true");
  box._hint = box._hint ?? box.innerHTML;
  box.innerHTML = `<div class="field-error" role="alert">${I("circle-alert")}<span>${h(text)}</span></div>`;
  input.addEventListener("input", () => { input.removeAttribute("aria-invalid"); box.innerHTML = box._hint; }, { once: true });
}

function authPage(app, mode) {
  const i = S.info;
  const titles = { signin: "Welcome back", signup: "Create your account", setup: "Set up " + i["brand.name"] };
  const subs = {
    signin: "Sign in to upload, manage your shares and connect agents.",
    signup: "It takes a few seconds.",
    setup: "Create the first account. It becomes the administrator, and you can configure everything from here.",
  };
  const isNew = mode !== "signin";
  const waiting = mode !== "setup" && S.pendingFiles && S.pendingFiles.length;
  app.innerHTML = `<div class="page narrow"><div class="card auth-card">
      ${mode === "setup" ? `<span class="tile">${I("shield-check")}</span>` : ""}
      <h1>${h(titles[mode])}</h1><p class="muted">${h(subs[mode])}</p>
      ${waiting ? `<div class="alert">${I("files")}<div class="text"><b>${plural(waiting, "file")} ready to share</b><span>${mode === "signin" ? "Sign in" : "Create your account"} and they go straight to the upload.</span></div></div>` : ""}
      <form id="f" class="form" novalidate>
        ${isNew ? inputField({ id: "a-name", name: "display_name", label: "Full name", icon: "user", placeholder: "e.g. Alex Lee", hint: "Shown to people you share with.", attrs: 'autocomplete="name" maxlength="100"' })
          + inputField({ id: "a-user", name: "username", label: "Username", icon: "at-sign", placeholder: "e.g. alex", hint: "At least 3 characters.", attrs: 'autocomplete="username" required minlength="3"' })
          + inputField({ id: "a-mail", name: "email", label: "Email", type: "email", icon: "mail", placeholder: "you@example.com", attrs: 'autocomplete="email" required' })
          : inputField({ id: "a-login", name: "login", label: "Username or email", icon: "user", placeholder: "Your username or email", attrs: 'autocomplete="username" required' })}
        ${inputField({ id: "a-pw", name: "password", label: "Password", type: "password", icon: "lock", placeholder: isNew ? "Choose a password" : "Your password", hint: isNew ? "At least 8 characters." : "",
          attrs: `autocomplete="${isNew ? "new-password" : "current-password"}" required ${isNew ? 'minlength="8"' : ""}` })}
        <button class="btn lg block">${mode === "signin" ? "Sign in" : mode === "setup" ? "Create admin account" : "Create account"}</button>
      </form>
      <div class="after">
        ${mode === "signin" && i["shares.allow_registration"] ? `<div>No account? <a href="/signup" data-link>Sign up</a></div>` : ""}
        ${mode === "signin" ? `<div>Forgot your password? Ask your administrator.</div>` : ""}
        ${mode === "signup" ? `<div>Have an account? <a href="/signin" data-link>Sign in</a></div>` : ""}
      </div>
    </div></div>`;
  $("#f input").focus();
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
        toast("You're the admin. Set the public address and branding here.");
        return go("/admin/settings");
      }
      const next = new URLSearchParams(location.search).get("next");
      go(next && next.startsWith("/") ? next : "/upload");
    } catch (err) {
      if (mode === "signin" && err.status === 401) setFieldError("a-pw", "Wrong username or password.");
      else if (/user ?name/i.test(err.message) && $("#a-user")) setFieldError("a-user", err.message);
      else if (/email/i.test(err.message) && $("#a-mail")) setFieldError("a-mail", err.message);
      else setFieldError("a-pw", err.message);
      $("#a-pw").select();
    }
  };
}

// ------------------------------------------------------------------ expirations

const EXPIRATIONS = [["1h", "1 hour", 3600], ["1d", "1 day", 86400], ["7d", "1 week", 604800], ["30d", "30 days", 2592000],
  ["3mo", "3 months", 7776000], ["1y", "1 year", 31536000], ["never", "Never", Infinity]];
function parseDuration(s) {
  const m = /^(\d+)\s*([a-z]*)$/i.exec(String(s || "").trim().replace(/-/g, ""));
  if (!m || m[1] === "0") return 0;
  const mult = { m: 60, h: 3600, d: 86400, w: 604800, mo: 2592000, y: 31536000, "": 86400 };
  const u = m[2].toLowerCase();
  const key = u.startsWith("mo") ? "mo" : u.startsWith("mi") ? "m" : u[0] || "";
  return Number(m[1]) * (mult[key] || 86400);
}
/** When a share with this expiration would stop working, or 0 for never. */
function expiryTs(v) {
  const e = EXPIRATIONS.find(([k]) => k === v);
  return !e || e[2] === Infinity ? 0 : Math.floor(now()) + e[2];
}
/** "In 1 week · Mon, Dec 21", "In 1 hour · 3:40 PM", "Never". */
function expiryLabel(v) {
  const e = EXPIRATIONS.find(([k]) => k === v);
  if (!e) return v;
  if (e[2] === Infinity) return "Never";
  const ts = expiryTs(v);
  return `In ${e[1]} · ${e[2] < 86400 ? timeOf(ts) : dateMid(ts)}`;
}
function expirationOptions(selected, { never = true } = {}) {
  const maxSecs = parseDuration(S.info["shares.max_expiration"]);
  return EXPIRATIONS.filter(([v, , secs]) => (!maxSecs || secs <= maxSecs) && (never || v !== "never"))
    .map(([v]) => `<option value="${v}" ${v === selected ? "selected" : ""}>${h(expiryLabel(v))}</option>`).join("");
}

// ------------------------------------------------------------------ uploading

/**
 * Uploads files as soon as they are added. A new share is created as a draft on the first file
 * (or `existing` is filled), files go up one at a time, and `finish` applies the options and
 * publishes the draft. Files that would take the share over `maxBytes` wait ("Not uploaded")
 * until others are removed. Drafts nobody finishes are removed by the server's hourly clean-up.
 */
function uploader({ reverseToken = null, existing = null, maxBytes = Infinity, alive = () => true, changed = () => {}, tick = changed } = {}) {
  const chunk = Number(S.info["shares.chunk_size"]) || 10_000_000;
  const U = { files: [], share: existing, running: null, startError: null, finishing: false, maxBytes, removals: new Set() };
  // Byte progress arrives many times a second: redraw it at most once per frame, and only the bars.
  let frame = 0;
  const tickSoon = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; tick(); }); };
  const owner = (s = U.share) => ({ headers: s && s.owner_key ? { "X-Owner-Key": s.owner_key } : {} });
  const url = (suffix = "", s = U.share) => `/api/v1/shares/${encodeURIComponent(s.id)}${suffix}`;
  U.live = () => U.files.filter((f) => f.status !== "removed");
  // A file being removed still takes its space until the server confirms.
  const committed = () => U.live().filter((f) => ["done", "uploading", "removing"].includes(f.status)).reduce((a, f) => a + f.file.size, 0);
  /** A queued file that can't start because it would go over the size limit (uploads only add to the total). */
  U.held = (f) => f.status === "queued" && committed() + f.file.size > U.maxBytes;
  U.stats = () => {
    const l = U.live(), eligible = l.filter((f) => !U.held(f));
    return {
      count: l.length,
      done: l.filter((f) => f.status === "done").length,
      failed: l.filter((f) => f.status === "failed").length,
      removing: l.filter((f) => f.status === "removing").length,
      held: l.length - eligible.length,
      bytes: l.reduce((a, f) => a + f.file.size, 0),
      sent: l.reduce((a, f) => a + (f.status === "done" ? f.file.size : f.status === "uploading" ? f.sent || 0 : 0), 0),
      // Progress counts only files that can go up: one held back by the size limit would stall the bar.
      eligibleBytes: eligible.reduce((a, f) => a + f.file.size, 0),
      eligibleCount: eligible.length,
    };
  };
  const dropRemote = (f, s = U.share) =>
    api("DELETE", url(`/files/${encodeURIComponent(f.id)}`, s), undefined, owner(s)).catch((e) => toast(e.message, "bad"));

  const uploadOne = async (f) => {
    f.status = "uploading"; changed();
    try {
      const stored = await sendFile(url("/files"), f, { ...owner(), chunk, progress: changed, tick: tickSoon, stop: () => f.status === "removed" });
      // Removed mid-upload: a finished file is deleted; a partial one is dropped by the server.
      if (f.status === "removed") { if (stored) await dropRemote(f); return; }
      f.status = "done";
    } catch (e) {
      if (f.status !== "removed") Object.assign(f, { status: "failed", error: e.status ? e.message : "Upload failed. Check your connection." });
    }
    changed();
  };
  const next = () => U.files.find((x) => x.status === "queued" && committed() + x.file.size <= U.maxBytes);
  const pump = async () => {
    try {
      if (!next()) return;
      if (!U.share) {
        U.share = await api("POST", "/api/v1/shares", { reverse_share_token: reverseToken || undefined });
        changed();
      }
      U.startError = null;
      let f;
      while (alive() && (f = next())) await uploadOne(f);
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
    if (U.finishing) return; // the share is being published with the files it has
    for (const file of list) U.files.push({ file, pct: 0, status: "queued", id: "", received: 0, error: "" });
    changed();
    U.start();
  };
  const after = () => discardIfEmpty().then(() => U.start()); // a held file may fit now
  U.remove = (f) => {
    if (U.finishing || f.status === "removing") return;
    if (f.status !== "done") { f.status = "removed"; changed(); after(); return; }
    // A stored file stays listed as "Removing…" until the server confirms; if that fails it comes back.
    f.status = "removing";
    changed();
    const p = api("DELETE", url(`/files/${encodeURIComponent(f.id)}`), undefined, owner())
      .then(() => { f.status = "removed"; },
        (e) => { f.status = "done"; toast(`Couldn't remove ${f.file.name}. ${e.status ? e.message : "Check your connection."}`, "bad"); })
      .finally(() => { U.removals.delete(p); changed(); after(); });
    U.removals.add(p);
  };
  U.retry = (f) => { Object.assign(f, { status: "queued", error: "", pct: f.file.size ? Math.round((f.received / f.file.size) * 100) : 0 }); changed(); U.start(); };
  /** Waits for running uploads and removals, then applies `patch` and publishes. The draft survives errors. */
  U.finish = async (patch) => {
    U.finishing = true;
    try {
      while (U.removals.size) await Promise.allSettled([...U.removals]);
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

/**
 * Sends `x.file` to a share's files URL in chunks, updating x.id, x.received and x.pct. A file that
 * stopped part-way (x.id set) resumes where the server has it, so no partial is left behind.
 * Returns true once the server stored the file, false when `stop()` ended it early.
 */
async function sendFile(filesUrl, x, { headers = {}, chunk, progress = () => {}, tick = () => {}, stop = () => false }) {
  let offset = x.id ? x.received : 0, resynced = false;
  const at = (bytes) => { x.sent = bytes; x.pct = x.file.size ? Math.floor((bytes / x.file.size) * 100) : 100; };
  for (;;) {
    const part = x.file.slice(offset, offset + chunk);
    const q = new URLSearchParams({ name: x.file.name, offset: String(offset), final: String(offset + part.size >= x.file.size) });
    if (x.id) q.set("file_id", x.id);
    let r;
    try {
      const base = offset;
      r = await putWithProgress(`${filesUrl}?${q}`, part, headers, (loaded) => { at(base + loaded); tick(); });
    }
    catch (e) {
      // An interrupted chunk may have been partly stored: continue from what the server has.
      if (e.code !== "unexpected_offset" || resynced || !e.data || typeof e.data.expected_offset !== "number") throw e;
      offset = e.data.expected_offset; resynced = true;
      continue;
    }
    resynced = false;
    x.id = r.file_id; offset = x.received = r.received_bytes;
    at(offset);
    progress();
    if (r.complete) return true;
    if (stop()) return false;
  }
}

/**
 * PUT with upload progress, which fetch can't report: `progress(bytesSent)` fires as the body goes
 * out. Answers and errors have the same shape as api()'s.
 */
function putWithProgress(path, body, headers, progress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("PUT", path);
    if (S.token) x.setRequestHeader("Authorization", "Bearer " + S.token);
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => progress(e.loaded);
    x.onload = () => {
      let data = null;
      try { data = x.responseText ? JSON.parse(x.responseText) : null; } catch { data = { message: x.responseText }; }
      if (x.status >= 200 && x.status < 300) return resolve(data);
      const err = new Error((data && data.message) || x.statusText);
      Object.assign(err, { status: x.status, code: data && data.error, data });
      if (x.status === 401 && S.token) signOutLocal();
      reject(err);
    };
    x.onerror = x.onabort = () => reject(new TypeError("Network error"));
    x.send(body);
  });
}
/** Moves the bars and percentages of files being uploaded, without redrawing the rows. */
function tickUploadRows(root, U) {
  U.files.forEach((f, n) => {
    if (f.status !== "uploading") return;
    const row = $(`.frow[data-n="${n}"]`, root);
    if (!row) return;
    const bar = $(".bar > div", row), pct = $(".meta.pct", row);
    if (bar) bar.style.width = f.pct + "%";
    if (pct) pct.textContent = f.pct + "%";
  });
}
/** The server's host for display in a narrow field: long ones keep their end ("…files.acme-corp.com"). */
function shortHost(max = 24) {
  const host = baseHost();
  return host.length > max ? "…" + host.slice(-(max - 1)) : host;
}
/**
 * Upload progress: a head line and a bar. The bar element is kept between calls, so its width
 * animates instead of jumping (progress arrives many times a second).
 */
function renderStatus(el, status) {
  el.hidden = !status;
  if (!status) return;
  if (!$(".bar", el)) el.innerHTML = `<div class="status-head"><span class="left"></span><span class="right ellipsis"></span></div><div class="bar thick"><div></div></div>`;
  const head = $(".status-head", el), right = $(".right", head);
  head.classList.toggle("bad", !!status.bad);
  setHTML($(".left", head), (status.icon ? I(status.icon) : "") + h(status.text));
  right.textContent = status.right;
  right.title = status.right;
  $(".bar", el).classList.toggle("done", !!status.done);
  $(".bar > div", el).style.width = status.pct + "%";
}

/** "Q3 Board Pack.pdf" -> "q3-board-pack": a readable link to suggest. */
function slugify(s) {
  return String(s || "").replace(/\.[a-z0-9]{1,5}$/i, "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 40).replace(/-+$/, "");
}

/** Desktop and phone wording side by side; CSS shows one. */
function dm(desktop, phone) { return `<span class="d-only">${h(desktop)}</span><span class="m-only">${h(phone)}</span>`; }
/**
 * Drop zone: `big` (empty page), `compact` (files already added) or `guest` (upload-link page).
 * Phones get their own wording ("from your phone") and a full Choose button instead of a text link.
 */
function dropZone(prefix, variant, { title, max } = {}) {
  const pick = `<input type="file" id="${prefix}picker" multiple hidden>`;
  const limit = max && Number.isFinite(max) ? size(max) : "";
  const btn = (label, phoneLabel = label) => `<button type="button" class="btn secondary sm" data-choose>${I("folder", "d-only")}${I("paperclip", "m-only")}${dm(label, phoneLabel)}</button>`;
  if (variant === "compact") {
    return `<div class="drop compact" id="${prefix}drop"><span class="tile">${I("cloud-upload")}</span>
      <div class="txt"><b>${dm(title || "Drop more files here", title || "Add more files")}</b>
        <span class="muted small">${dm("or choose them from your computer", limit ? `Up to ${limit} in total` : "Choose them from your phone")}</span></div>
      ${btn("Choose files", "Choose")}${pick}</div>`;
  }
  if (variant === "guest") {
    return `<div class="drop guest" id="${prefix}drop"><span class="tile">${I("cloud-upload")}</span>
      <div class="d-only">Drop files here or <button type="button" class="btn tertiary" data-choose style="height:auto;padding:0">choose files</button></div>
      <b class="m-only" data-drop-title>Add the files to send</b><span class="muted small m-only">Choose them from your phone</span>
      <span class="m-only">${btn("Choose files")}</span>${pick}</div>`;
  }
  return `<div class="drop" id="${prefix}drop"><span class="tile">${I("cloud-upload")}</span>
    <b>${dm(title || "Drop files here to upload", "Add files to share")}</b>
    <span class="muted small">${dm("or choose them from your computer", limit ? `Up to ${limit} per share` : "Choose them from your phone")}</span>
    ${btn("Choose files")}${pick}</div>`;
}
function bindDrop(root, prefix, add) {
  const drop = $(`#${prefix}drop`, root), picker = $(`#${prefix}picker`, root);
  $$("[data-choose]", drop).forEach((b) => (b.onclick = (e) => { e.stopPropagation(); picker.click(); }));
  drop.onclick = () => picker.click();
  picker.onchange = () => { add(picker.files); picker.value = ""; };
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); add(e.dataTransfer.files); };
}
function uploadRows(U, { guest = false } = {}) {
  return U.files.map((f, n) => {
    if (f.status === "removed") return "";
    const name = f.file.name, held = U.held(f);
    const meta = f.status === "done" ? `<span class="meta done">${I("circle-check")}${size(f.file.size)}</span>`
      : f.status === "removing" ? `<span class="meta">${I("loader-circle", "spin")}Removing…</span>`
      : f.status === "uploading" ? `<span class="meta pct">${f.pct}%</span>`
      : f.status === "failed" ? `<span class="meta">${size(f.file.size)}</span>`
      : `<span class="meta">${held ? "Not uploaded" : "Waiting"} · ${size(f.file.size)}</span>`;
    const pct = f.status === "done" ? 100 : f.status === "uploading" ? f.pct : 0;
    return `<div class="frow ${f.status === "failed" ? "failed" : ""} ${f.status === "removing" ? "removing" : ""}" data-n="${n}">${fileIcon({ name, mime: f.file.type })}
      <div class="body"><div class="top"><span class="name" title="${h(name)}">${h(name)}</span>${meta}</div>
        ${f.status === "failed" ? `<div class="spread"><div class="err">${I("circle-alert")}<span>${h(f.error)}</span></div>
          <button type="button" class="btn tertiary sm" data-retry="${n}">${I("rotate-cw")}Retry</button></div>`
          : held ? `<div class="err over">${I("circle-alert")}<span>${guest ? "Over the limit. Remove it or send a smaller batch." : "Over the limit"}</span></div>`
          : `<div class="bar ${f.status === "done" ? "done" : ""}"><div style="width:${pct}%"></div></div>`}</div>
      ${iconBtn("x", "Remove " + name, `data-rm="${n}" ${U.finishing || f.status === "removing" ? "disabled" : ""}`)}</div>`;
  }).join("");
}
function bindUploadRows(root, U) {
  $$("[data-rm]", root).forEach((b) => (b.onclick = () => U.remove(U.files[Number(b.dataset.rm)])));
  $$("[data-retry]", root).forEach((b) => (b.onclick = () => U.retry(U.files[Number(b.dataset.retry)])));
}
/** The summary line and bar: progress, failures, or "all uploaded". */
function uploadStatus(U) {
  const st = U.stats();
  if (!st.count) return null;
  const eligibleSent = st.sent; // held files have sent nothing
  const pct = Math.round((eligibleSent / (st.eligibleBytes || 1)) * 100);
  const right = `${st.done} of ${st.eligibleCount} uploaded${st.held ? ` · ${st.held} over limit` : ""}`;
  if (!U.share && U.startError && !U.running) return { text: "Upload paused", right: U.startError.message, pct: 0, bad: true, icon: "circle-alert" };
  // Stuck states show how many files made it, not bytes: a nearly full bar beside a failure misleads.
  const filesPct = Math.round((st.done / (st.eligibleCount || 1)) * 100);
  if (st.failed) return { text: plural(st.failed, "file") + " failed", right, pct: filesPct, bad: true, icon: "circle-alert" };
  if (st.done < st.eligibleCount && U.running) return { text: `Uploading ${Math.min(st.done + 1, st.eligibleCount)} of ${st.eligibleCount}`, right: `${size(st.eligibleBytes - eligibleSent)} left`, pct };
  if (st.held) return { text: `${plural(st.held, "file")} over the limit`, right, pct: filesPct, bad: true, icon: "circle-alert" };
  if (st.done < st.count) return { text: `${st.done} of ${st.count} uploaded`, right: "", pct };
  return { text: st.count === 1 ? "File uploaded" : "All files uploaded", right: `${st.done} of ${st.count} · ${size(st.bytes)}`, pct: 100, done: true, icon: "circle-check" };
}
function overLimitText(U) {
  const st = U.stats();
  return st.bytes > U.maxBytes ? `${size(st.bytes)} of ${size(U.maxBytes)}. Remove some files to continue.` : "";
}

/** One row of an options box: icon, title and description, a control, and what it reveals. */
function optRow({ key, icon, title, sub, msub = sub, ctl, more = "", cls = "" }) {
  return `<div class="opt ${cls}" data-row="${key}"><span class="tile sm">${I(icon)}</span>
    <div class="what"><b>${h(title)}</b><span data-sub>${dm(sub, msub)}</span></div><div class="ctl">${ctl}</div>
    ${more ? `<div class="more" data-more="${key}" hidden>${more}</div>` : ""}</div>`;
}
function switchHtml(id, label, checked = false, disabled = false) {
  return `<label class="switch"><input type="checkbox" role="switch" id="${id}" aria-label="${h(label)}" ${checked ? "checked" : ""} ${disabled ? "disabled" : ""}></label>`;
}
function emailEnabled() { return !!(S.info["email.recipients_enabled"] && S.info.smtp_enabled); }
/** Disables the form fields in `root` that are enabled now; the returned function enables those again. */
function lockFields(root) {
  const fields = $$("input, select, textarea", root).filter((x) => !x.disabled);
  fields.forEach((x) => (x.disabled = true));
  return () => fields.forEach((x) => (x.disabled = false));
}
/**
 * The number in a switched-on "Limit views" field, or null after showing why it's not usable.
 * Empty or 0 would silently mean "unlimited" on the server, so only switching off means that.
 */
function viewLimit(input) {
  const v = input.value.trim();
  if (/^\d+$/.test(v) && Number(v) >= 1) return Number(v);
  setFieldError(input.id, "Enter a whole number of views, 1 or more. Turn the switch off for no limit.");
  input.focus();
  return null;
}

function uploadPage(app) {
  const i = S.info, max = Number(i["shares.max_size"]) || Infinity;
  app.innerHTML = `<div class="page">
    <div class="page-head"><div class="heading"><h1>Share files</h1><p class="subtitle">Add files, choose who can open them, and send the link.</p></div></div>
    <div class="up-grid">
      <div class="card up-main" id="card">
        <div id="drop-slot"></div>
        <div class="files" id="files"></div>
        <div class="field"><label for="o-name">Title<span class="optional">(optional)</span></label>
          <input id="o-name" maxlength="200" placeholder="e.g. Q3 board pack"><div class="hint">Leave empty to use the file names.</div></div>
        <div class="field"><span class="label">Options</span><div class="opts">
          ${optRow({ key: "exp", icon: "calendar", title: "Expires", sub: "When the link stops working", cls: "has-select",
            ctl: `<select id="o-exp" aria-label="Expires">${expirationOptions(i["shares.default_expiration"])}</select>` })}
          ${optRow({ key: "pw", icon: "lock", title: "Password", sub: "Recipients enter it before they see the files", msub: "Recipients need it to open", ctl: switchHtml("t-pw", "Password"),
            more: `<div class="input">${I("key-round")}<input id="o-pw" type="password" autocomplete="new-password" aria-label="Password" placeholder="Recipients need this to open the share"></div><div class="msg" id="o-pw-msg"></div>` })}
          ${optRow({ key: "views", icon: "eye", title: "Limit views", sub: "The link stops working after a set number of views", msub: "Stops after a set number", ctl: switchHtml("t-views", "Limit views"),
            more: `<label class="label" for="o-views">Stop working after</label><div class="views-row"><input id="o-views" type="number" min="1" step="1" value="3"><span>views</span></div><div class="msg" id="o-views-msg"></div>` })}
        </div></div>
        ${emailEnabled() ? `<div class="field"><label for="o-rcpt">Email the link to<span class="optional">(comma separated)</span></label>
          <div class="input">${I("mail")}<input id="o-rcpt" type="text" placeholder="e.g. ana@client.com, bo@northwind.com"></div></div>` : ""}
        <div class="field"><label for="o-desc">Message<span class="optional">(optional)</span></label>
          <textarea id="o-desc" placeholder="Add a note for recipients"></textarea><div class="hint">Shown to recipients above the files.</div></div>
      </div>
      <aside class="card up-side" id="side" aria-label="Your link">
        <div class="overline">Your link</div>
        <div class="field link-field">
          <label class="link-input" id="o-link-box"><span class="host" title="${h(baseHost())}/s/">${h(shortHost())}/s/</span><input id="o-link" aria-label="End of the link"
            placeholder="random" maxlength="64" autocomplete="off" spellcheck="false" autocapitalize="off"><span class="cue" aria-hidden="true">${I("pencil")}</span></label>
          <div class="avail"><span id="o-link-hint"></span><span class="state" id="o-link-state" aria-live="polite"></span></div>
          <div class="msg" id="o-link-msg"></div></div>
        <div class="status" id="side-status"></div>
        <ul class="facts" id="side-facts"></ul>
        <button class="btn lg block" id="go" disabled>Create share</button>
        <div class="after"><div id="side-note"></div><div class="caption muted">Up to ${size(max)} per share</div></div>
      </aside>
    </div></div>
    <div class="mbar" id="mbar" hidden><div class="spread"><b id="mbar-count"></b><span class="muted small" id="mbar-state"></span></div>
      <button class="btn lg block" id="go-m">Create share</button><div class="caption muted center" id="mbar-hint"></div></div>`;
  const card = $("#card");
  let linkCheck = { value: "", state: "" };
  const on = (k) => { const t = $("#t-" + k); return !!t && t.checked; };
  const val = (k, id) => (on(k) ? $(id).value.trim() : "");
  const U = uploader({ maxBytes: max, alive: () => card.isConnected, changed: () => draw(), tick: () => { if (card.isConnected) { tickUploadRows($("#files"), U); drawSide(); } } });

  // The button is created once and only its content changes: re-creating it between mousedown and
  // mouseup (a field's `change` fires then) would swallow the click.
  const drawSide = () => {
    const st = U.stats(), status = uploadStatus(U), over = overLimitText(U);
    renderStatus($("#side-status"), status);
    const exp = $("#o-exp").value, pw = val("pw", "#o-pw"), views = Number(val("views", "#o-views")) || 0, rcpt = $("#o-rcpt") ? $("#o-rcpt").value.trim() : "";
    setHTML($("#side-facts"), `
      <li>${on("pw") ? I("lock") + "Password protected" : I("globe") + "Anyone with the link"}</li>
      <li>${I("calendar")}${exp === "never" ? "Never expires" : "Expires " + h(dateMid(expiryTs(exp)))}</li>
      <li>${I("eye")}${!on("views") ? "Unlimited views" : Number.isInteger(views) && views >= 1 ? `Stops after ${plural(views, "view")}` : "Set how many views"}</li>
      ${rcpt ? `<li>${I("mail")}<span>Will send the link to ${h(rcpt)}</span></li>` : ""}`);
    // A failed file blocks publishing (finish would refuse anyway): say what to do instead.
    const blocked = st.failed ? "Retry or remove the failed file to continue." : "";
    for (const go of [$("#go"), $("#go-m")]) {
      setHTML(go, U.finishing ? I("loader-circle") + "Finishing upload…" : "Create share");
      go.classList.toggle("busy", U.finishing);
      go.disabled = !st.count || !!over || !!blocked || U.finishing || st.removing > 0;
    }
    setHTML($("#side-note"), U.finishing ? `<div class="note-line">${I("info")}<span>Keep this page open until it's done.</span></div>`
      : over ? `<div class="note-line danger">${I("circle-alert")}<span>${h(over)}</span></div>`
      : blocked ? `<div class="note-line danger">${I("circle-alert")}<span>${h(blocked)}</span></div>`
      : !st.count ? `<div class="note-line center">${I("info")}<span>Add files first</span></div>` : "");
    // Phone: a bar pinned to the bottom with the count, progress and Create share, once files exist.
    $("#mbar").hidden = !st.count;
    document.body.classList.toggle("has-mbar", !!st.count);
    $("#side").classList.toggle("has-mbar", !!st.count);
    setHTML($("#mbar-count"), `${plural(st.count, "file")} · ${size(st.bytes)}`);
    const busy = st.eligibleCount - st.done - st.failed;
    setHTML($("#mbar-state"), st.failed ? `<span class="danger-text">${plural(st.failed, "file")} failed</span>`
      : busy > 0 && U.running ? `${busy} still uploading · ${status ? status.pct : 0}%` : st.held ? `<span class="danger-text">${st.held} over limit</span>` : "");
    setHTML($("#mbar-hint"), U.finishing ? "Keep this page open until it's done." : over ? `<span class="danger-text">${h(over)}</span>`
      : blocked ? `<span class="danger-text">${h(blocked)}</span>` : busy > 0 && U.running ? "Tap any time; we finish uploading first" : "");
  };
  // The link field: empty means a random link. The link is applied when the share is published, so it
  // can change while files upload (the share keeps its id; the link points at it).
  const suggestion = () => {
    const from = $("#o-name").value.trim() || (U.live()[0] ? U.live()[0].file.name : "");
    const s = slugify(from);
    return s.length >= 3 ? s : "";
  };
  // The field reads as the link itself. Empty, it shows the random link the share gets (its id, once
  // the first file has started); typing replaces the end.
  const drawLink = () => {
    const input = $("#o-link"), v = input.value.trim(), sug = suggestion();
    input.placeholder = U.share ? U.share.id : "random";
    const s = v && linkCheck.value === v ? linkCheck.state : "";
    const state = $("#o-link-state");
    state.className = "state " + (s === "free" ? "ok" : s === "taken" || s === "bad" ? "bad" : "");
    setHTML(state, s === "free" ? I("circle-check") + "Available" : s === "taken" ? I("circle-x") + "Already taken"
      : s === "bad" ? I("circle-x") + "3–64 letters, numbers or dashes" : s === "checking" ? "Checking…" : "");
    // Readable links are easier to guess than random ones: suggest one, never fill it in unasked.
    setHTML($("#o-link-hint"), v ? `<button type="button" class="text-link" data-random>Use a random link</button>`
      : `Random. Type to choose the end${sug ? `, or <button type="button" class="text-link" data-suggest="${h(sug)}">use “${h(sug)}”</button>` : ""}.`);
    const use = $("[data-suggest]", $("#side")), rnd = $("[data-random]", $("#side"));
    if (use) use.onclick = () => { input.value = use.dataset.suggest; checkLink(); };
    if (rnd) rnd.onclick = () => { input.value = ""; checkLink(); };
    if (s === "taken" || s === "bad") $("#o-link-box").setAttribute("data-invalid", ""); else $("#o-link-box").removeAttribute("data-invalid");
  };
  const draw = () => {
    if (!card.isConnected) return;
    const st = U.stats();
    const want = st.count ? "compact" : "big";
    if ($("#drop-slot").dataset.v !== want) {
      $("#drop-slot").dataset.v = want;
      $("#drop-slot").innerHTML = dropZone("", want, { max });
      bindDrop($("#drop-slot"), "", U.add);
    }
    $("#files").innerHTML = uploadRows(U);
    bindUploadRows($("#files"), U);
    $("#o-name").placeholder = fallbackTitle(U.live().map((f) => f.file.name)) || "e.g. Q3 board pack";
    drawLink();
    drawSide();
  };
  const toggle = (k) => {
    const t = $("#t-" + k), more = $(`[data-more="${k}"]`);
    t.onchange = () => {
      if (more) more.hidden = !t.checked;
      if (t.checked && more) { const f = $("input", more); if (f) f.focus(); }
      draw();
    };
  };
  ["pw", "views"].forEach(toggle);
  let linkTimer = 0;
  const checkLink = () => {
    const v = $("#o-link").value.trim();
    clearTimeout(linkTimer);
    if (!v) { linkCheck = { value: v, state: "" }; return drawLink(); }
    if (!/^[A-Za-z0-9_-]{3,64}$/.test(v)) { linkCheck = { value: v, state: "bad" }; return drawLink(); }
    linkCheck = { value: v, state: "checking" };
    drawLink();
    linkTimer = setTimeout(async () => {
      let state = "taken";
      try { if ((await api("GET", `/api/v1/shares/available/${encodeURIComponent(v)}`)).available) state = "free"; } catch {}
      if ($("#o-link") && $("#o-link").value.trim() === v) { linkCheck = { value: v, state }; drawLink(); }
    }, 300);
  };
  $("#o-link").addEventListener("input", checkLink);
  $("#o-name").addEventListener("input", drawLink);
  card.addEventListener("input", drawSide);
  card.addEventListener("change", drawSide);
  $("#go").onclick = $("#go-m").onclick = () => finish();

  const finish = async () => {
    const pw = val("pw", "#o-pw"), rcpt = $("#o-rcpt") ? $("#o-rcpt").value.trim() : "";
    if (on("pw") && !pw) { setFieldError("o-pw", "Enter a password, or turn the switch off."); return $("#o-pw").focus(); }
    const views = on("views") ? viewLimit($("#o-views")) : 0;
    if (views === null) return;
    const link = $("#o-link").value.trim();
    if (link && !/^[A-Za-z0-9_-]{3,64}$/.test(link)) { setFieldError("o-link", "Use 3–64 letters, numbers, dashes or underscores, or leave it empty."); return $("#o-link").focus(); }
    if (link && linkCheck.value === link && linkCheck.state === "taken") { setFieldError("o-link", "That link is already taken. Pick another, or leave it empty."); return $("#o-link").focus(); }
    const patch = { name: $("#o-name").value.trim(), description: $("#o-desc").value.trim(), expiration: $("#o-exp").value };
    if (link) patch.link = link;
    if (pw) patch.password = pw;
    if (views) patch.max_views = views;
    if (rcpt) patch.recipients = rcpt.split(",").map((s) => s.trim()).filter(Boolean);
    $("#go").disabled = $("#go-m").disabled = true;
    // What was filled in is what gets published: nothing can be edited until it's done.
    const unlock = lockFields($(".up-grid"));
    const run = U.finish(patch);
    draw(); // U.finishing is set now: "Finishing upload…", and the rows can't be removed
    try {
      const done = await run;
      showDone(app, done, { password: pw, emailed: patch.recipients || [] });
    } catch (e) {
      unlock();
      // Someone else took the link meanwhile: the draft is kept, so pick another and press again.
      if (e.code === "link_taken" || e.code === "bad_link") { setFieldError("o-link", e.message); $("#o-link").focus(); }
      else toast(e.message, "bad");
      draw();
    }
  };
  draw();
  // Files dropped on the home page (possibly before signing in) start uploading right away.
  if (S.pendingFiles) { const list = S.pendingFiles; S.pendingFiles = null; U.add(list); }
}

function showDone(app, s, { password = "", emailed = [] } = {}) {
  app.innerHTML = `<div class="page mid"><div class="card done-card">
      <div class="status-badge success">${I("circle-check")}</div>
      <h2>Your share is ready</h2>
      <div class="what"><b>${h(shareTitle(s))}</b><span>${plural(s.file_count, "file")} · ${size(s.size)}<span class="d-only"> · </span>
        <span class="exp-line">${dm(s.expires_at ? "expires" : "never expires", s.expires_at ? "Expires" : "Never expires")}${s.expires_at ? ` ${h(dateLong(s.expires_at))} (${inRel(s.expires_at)})` : ""}</span></span></div>
      <span class="label">Share link</span>
      <div class="link-row"><div class="readout">${I("link")}<span class="value mono" id="lnk">${h(s.url.replace(/^https?:\/\//, ""))}</span></div>
        <button class="btn copy-fixed" data-copy="${h(s.url)}" data-copy-msg="Link copied">${I("copy")}Copy link</button></div>
      ${password ? `<div class="alert warning">${I("lock")}<div class="text"><b>Recipients need the password too.</b>
        <span>Send it separately, or copy the link and password together.</span>
        <button class="btn secondary sm" data-copy="${h(`${s.url}\nPassword: ${password}`)}" data-copy-msg="Link and password copied">${I("copy")}Copy link + password</button></div></div>` : ""}
      ${s.max_views || emailed.length ? `<ul class="facts muted">
        ${s.max_views ? `<li>${I("eye")}Stops working after ${plural(s.max_views, "view")}.</li>` : ""}
        ${emailed.length ? `<li>${I("mail")}<span>Sending the link to ${h(emailed.join(", "))}</span></li>` : ""}</ul>` : `<div style="height:8px"></div>`}
      <div class="two"><a class="btn secondary" href="/s/${encodeURIComponent(s.id)}" data-link>${I("external-link")}Open share</a>
        <a class="btn secondary" href="/upload" data-link>${I("upload")}Share more files</a></div>
    </div></div>`;
  document.body.classList.remove("has-mbar");
  bindCopy(app);
  $(".done-card [data-copy]").focus();
}

// ------------------------------------------------------------------ upload links (visitor side)

function gone(app, { icon = "link-2-off", tone = "", title, text }) {
  app.innerHTML = `<div class="page narrow"><div class="card status-card">
    <div class="status-badge ${tone}">${I(icon)}</div><h2>${h(title)}</h2><p class="muted">${h(text)}</p>
    <div class="paste">${pasteLinkField("pl")}</div>
    ${S.me ? `<p style="margin-top:16px"><a class="btn tertiary" href="/shares" data-link>Go to your shares</a></p>` : ""}</div></div>`;
  bindPasteLink("pl");
}

async function reverseUploadPage(app, token) {
  let info;
  try {
    info = await api("GET", `/api/v1/reverse-shares/${encodeURIComponent(token)}`);
  } catch (e) {
    return gone(app, { title: "This upload link isn't available",
      text: e.status === 404 || e.status === 410 ? "It may have expired, been used up, or been deleted. Ask the person who sent it for a new one." : e.message });
  }
  const who = info.owner || "The owner", first = firstName(who);
  const uses = info.remaining_uses;
  app.innerHTML = `<div class="page mid"><div class="card guest-card" id="card">
      <div class="guest-head">${avatar(who, "lg")}<div class="who"><span>${h(who)} asked you for</span><h1>${h(info.name || "Files")}</h1></div></div>
      <div class="guest-meta">
        <div class="row"><span>${I("hard-drive")}Up to ${size(info.max_share_size)}</span><span aria-hidden="true">·</span><span>${I("calendar")}Open until ${h(dateMid(info.expires_at))}</span></div>
        <div class="row"><span>${I("info")}${uses === 1 ? "You can send files once" : `You can send files ${uses} times`}</span></div>
      </div>
      <div id="drop-slot">${dropZone("", "guest", { max: info.max_share_size })}</div>
      <div class="files" id="files"></div>
      ${info.simplified ? "" : `
        <div class="field"><label for="r-from">Your name or email<span class="optional">(optional)</span></label>
          <input id="r-from" autocomplete="email" maxlength="200" placeholder="e.g. sam@northwind.com"><div class="hint">So ${h(first)} knows who sent this</div></div>
        <div class="field"><label for="r-note">Note for ${h(first)}<span class="optional">(optional)</span></label>
          <textarea id="r-note" maxlength="4000" placeholder="Anything ${h(first)} should know"></textarea></div>`}
      <div class="send-area"><div id="up-status" aria-live="polite"></div>
        <button class="btn lg block" id="go" disabled></button>
        <div class="tail">No account needed. Your files go to ${h(first)}'s Received list.</div></div>
    </div></div>`;
  const card = $("#card");
  const U = uploader({ reverseToken: token, maxBytes: info.max_share_size, alive: () => card.isConnected, changed: () => draw(),
    tick: () => { if (card.isConnected) tickUploadRows($("#files"), U); } });
  const draw = () => {
    if (!card.isConnected) return;
    $("#files").innerHTML = uploadRows(U, { guest: true });
    bindUploadRows($("#files"), U);
    const st = U.stats(), status = uploadStatus(U), over = overLimitText(U);
    setHTML($("[data-drop-title]", card), st.count ? "Add more files" : "Add the files to send");
    $("#drop").classList.toggle("has-files", st.count > 0);
    const lines = [];
    if (U.finishing) lines.push(`<div class="note-line">${I("info")}<span>Keep this page open until it's done.</span></div>`);
    else {
      if (st.failed) lines.push(`<div class="note-line danger">${I("circle-alert")}<b>${h(plural(st.failed, "file") + " failed")}</b></div>`);
      if (status && status.text === "Upload paused") lines.push(`<div class="note-line danger">${I("circle-alert")}<span>${h(status.right)}</span></div>`);
      if (over) lines.push(`<div class="note-line danger">${I("circle-alert")}<span>${h(over)}</span></div>`);
      // Nothing reaches the owner before Send, so never suggest it arrives on its own.
      if (!lines.length && st.count) {
        lines.push(`<div class="note-line">${I("info")}<span>${st.done === st.count ? `${plural(st.count, "file")} ready. ${h(first)} gets ${st.count === 1 ? "it" : "them"} when you press Send.`
          : `Uploading… ${h(first)} gets ${st.count === 1 ? "it" : "them"} when you press Send.`}</span></div>`);
      }
    }
    setHTML($("#up-status"), lines.join(""));
    const go = $("#go");
    setHTML(go, U.finishing ? I("loader-circle") + "Finishing upload…" : I("send") + `Send to ${h(first)}`);
    go.classList.toggle("busy", U.finishing);
    go.disabled = !st.count || !!over || U.finishing || st.failed > 0 || st.removing > 0;
  };
  bindDrop(card, "", U.add);
  $("#go").onclick = async () => {
    const patch = {};
    const from = $("#r-from"), note = $("#r-note");
    if (from && from.value.trim()) patch.sender = from.value.trim();
    if (note && note.value.trim()) patch.description = note.value.trim();
    $("#go").disabled = true;
    const unlock = lockFields(card);
    const run = U.finish(patch);
    draw();
    try {
      const done = await run;
      showSent(app, info, first, done);
    } catch (e) {
      unlock();
      toast(e.message, "bad");
      draw();
    }
  };
  draw();
}

function showSent(app, info, first, s) {
  const more = info.remaining_uses > 1;
  app.innerHTML = `<div class="page mid"><div class="card status-card">
      <div class="status-badge success">${I("circle-check")}</div>
      <h2>Sent to ${h(first)}</h2>
      <p class="muted">${h(first)} can see ${s.file_count === 1 ? "it" : "them"} now. You can close this page.</p>
      <div class="sent-files">${shareIcon(s)}<div class="text"><b>${h(fallbackTitle(s.files.map((f) => f.name)))}</b><span>${plural(s.file_count, "file")} · ${size(s.size)}</span></div></div>
      ${more ? `<p style="margin-top:20px"><a class="btn secondary" href="${h(location.pathname)}" data-link>${I("upload")}Send more files</a></p>` : ""}
    </div></div>`;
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
/** Explains why a share can't be opened, by the server's error code. */
function shareGone(app, e) {
  const v = {
    share_expired: { icon: "clock", title: "This link has expired", text: "Links stop working on the date the sender chose. Ask them to share the files again." },
    share_max_views_exceeded: { icon: "eye-off", title: "This link reached its view limit", text: "It could only be opened a set number of times. Ask the sender for a new link." },
    share_removed: { icon: "shield-alert", tone: "danger", title: "These files were removed", text: "A virus scan flagged them, so they can't be downloaded." },
  }[e.code] || { title: "This link doesn't work anymore", text: "It may have expired, hit its view limit, or been deleted. Ask the sender for a new link." };
  gone(app, v);
}
function passwordPrompt(app, id) {
  app.innerHTML = `<div class="page narrow"><div class="card status-card">
    <div class="status-badge accent">${I("lock")}</div><h2>This share is protected</h2><p class="muted">Enter the password the sender gave you.</p>
    <form id="pf" class="form" novalidate style="text-align:left;margin-top:24px">
      <div class="field"><label for="pw">Password</label>
        <div class="input">${I("lock")}<input type="password" id="pw" class="has-end" autocomplete="off" aria-describedby="pw-msg"><span class="end">${iconBtn("eye", "Show password", 'id="pw-show"')}</span></div>
        <div id="pw-msg"></div></div>
      <button class="btn lg block">${I("lock-open")}Open share</button></form></div></div>`;
  const pw = $("#pw");
  pw.focus();
  $("#pw-show").onclick = (e) => {
    const b = e.currentTarget, show = pw.type === "password";
    pw.type = show ? "text" : "password";
    b.innerHTML = I(show ? "eye-off" : "eye");
    b.setAttribute("aria-label", show ? "Hide password" : "Show password");
    b.dataset.tip = b.getAttribute("aria-label");
  };
  $("#pf").onsubmit = async (e) => {
    e.preventDefault();
    const fail = (msg) => { setFieldError("pw", msg); pw.focus(); pw.select(); };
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

async function drawShare(app, s, tok) {
  const q = tok ? `token=${encodeURIComponent(tok)}` : "";
  const withTok = (url, extra = "") => { const p = [extra, q].filter(Boolean).join("&"); return p ? url + (url.includes("?") ? "&" : "?") + p : url; };
  const n = s.file_count, brand = S.info["brand.name"];
  const mine = !!(S.me && s.creator === S.me.username);
  const received = !s.creator && (!!s.reverse_share_name || !!s.sender);
  const linkOwner = received && S.me && s.reverse_share_id && s.received_by === shownName(S.me);
  const sender = s.sender || "Someone";
  const creatorName = s.creator_name || s.creator || "";
  const viaLink = linkOwner ? ` · via your upload link <a href="/shares/received" data-link>${h(s.reverse_share_name || "Upload link")}</a>` : "";
  const kicker = mine ? `You shared ${plural(n, "file")}` : received ? `Submitted as ${h(sender)}${viaLink}`
    : creatorName ? `${h(creatorName)} shared ${plural(n, "file")} with you` : `${plural(n, "file")} shared with you`;
  const zipOn = !!S.info["shares.zip_enabled"];
  const primary = (cls) => n === 1 ? `<a class="btn ${cls} dl-main" href="${h(withTok(s.files[0].download_url))}">${I("download")}Download · ${size(s.size)}</a>`
    : s.zip_url ? `<a class="btn ${cls} dl-main" href="${h(withTok(s.zip_url))}">${I("download")}Download all · ${size(s.size)}</a>`
    : zipOn ? `<button class="btn ${cls} busy dl-main" disabled data-preparing>${I("loader-circle")}Preparing download…</button>` : "";
  const zipNote = n > 1 && !s.zip_url ? (zipOn ? "The ZIP is being built. You can download single files now." : "Download the files one at a time from the list.") : "";
  // Files sent through an upload link are deleted with the link: its owner sees that date instead.
  let linkExpires = 0;
  if (linkOwner) {
    try {
      const { reverse_shares } = await api("GET", "/api/v1/reverse-shares");
      linkExpires = (reverse_shares.find((r) => r.id === s.reverse_share_id) || {}).expires_at || 0;
    } catch {}
  }
  const chips = [
    linkExpires ? "" : s.expires_at ? `<span class="chip">${I("clock")}Expires ${h(dateLong(s.expires_at))} (${inRel(s.expires_at)})</span>` : `<span class="chip">${I("clock")}Never expires</span>`,
    s.has_password ? `<span class="chip">${I("lock")}Password</span>` : "",
    s.max_views ? `<span class="chip">${I("eye")}${Math.max(0, s.max_views - s.views)} of ${s.max_views} views left</span>` : "",
    `<span class="chip">${I(n > 1 ? "files" : "file")}${plural(n, "file")} · ${size(s.size)}</span>`,
  ].join("");
  const messageFrom = received ? `Note from ${sender}` : creatorName ? `Message from ${firstName(creatorName)}` : "Message";
  const fromBlock = received
    ? `<div class="overline">Submitted as</div><div class="person"><div class="text"><b>${h(sender)}</b>${linkOwner ? `<span>via your upload link <a href="/shares/received" data-link>${h(s.reverse_share_name || "Upload link")}</a></span>` : ""}</div></div>`
    : creatorName ? `<div class="overline">From</div><div class="person">${avatar(creatorName, "lg")}<div class="text"><b>${h(creatorName)}</b><span>${mine ? "You" : `Sent from a ${h(brand)} account`}</span></div></div>` : "";
  const sentWord = received ? "Received" : "Sent";
  const rows = s.files.map((f, i) => {
    const k = kind(f);
    return `<div class="tr"><div class="td c-name"><div class="namecell">${fileIcon(f, withTok(f.view_url))}
        <div class="text"><span class="title" title="${h(f.name)}">${h(f.name)}</span><span class="meta">${h(k.label)}<span class="m-only"> · ${size(f.size)}</span></span></div></div></div>
      <div class="td r m-hide">${size(f.size)}</div>
      <div class="td r"><div class="row nowrap">${k.preview ? `<button class="btn secondary sm" data-preview="${i}">${I("eye")}Preview</button>` : ""}
        ${n > 1 ? `<a class="btn secondary sm" href="${h(withTok(f.download_url))}">${I("download")}Download</a>` : ""}</div></div></div>`;
  }).join("");
  app.innerHTML = `<div class="page"><div class="share-grid">
    <div class="share-main">
      <div class="share-head-m">${creatorName && !received ? avatar(creatorName) : ""}<div class="text"><b>${kicker}</b><span>${sentWord} ${ago(s.created_at)}</span>
        ${creatorName && !received && !mine ? `<span>Sent from a ${h(brand)} account</span>` : ""}</div></div>
      <div class="kicker d">${kicker}</div>
      <h1>${h(shareTitle(s))}</h1>
      <div class="chips">${chips}</div>
      ${s.description ? `<div class="message"><span class="from">${h(messageFrom)}</span><div class="body">${h(s.description)}</div></div>` : ""}
      <div class="share-actions-m"><div class="row">${primary("lg")}<button class="btn secondary lg" data-copy="${h(s.url)}" data-copy-msg="Link copied">${I("copy")}Copy link</button></div>
        ${zipNote ? `<div class="caption" data-zipnote>${h(zipNote)}</div>` : ""}</div>
      <h2>Files</h2>
      <div class="table" style="--cols:minmax(0,1fr) 80px ${n > 1 ? 216 : 112}px">
        <div class="tr head"><div class="td">Name</div><div class="td r">Size</div><div class="td"></div></div>
        ${rows}
        ${linkExpires ? `<div class="tfoot"><div class="note-line warning">${I("clock")}<span>These files are deleted with your upload link on ${h(dateLong(linkExpires))}.</span></div></div>`
          : s.expires_at ? `<div class="tfoot"><div class="note-line">${I("info")}<span>When this share expires, the link stops working and the files are deleted.</span></div></div>` : ""}
      </div>
      <div class="share-foot-m">${linkExpires ? `<div class="note-line">${I("clock")}<span>These files are deleted with your upload link on ${h(dateLong(linkExpires))}.</span></div>`
        : s.expires_at ? `<div class="note-line">${I("clock")}<span>These files are deleted on ${h(dateLong(s.expires_at))}.</span></div>` : ""}
        ${isHttps() ? `<div class="note-line">${I("lock")}<span>Secure connection (HTTPS)</span></div>` : ""}</div>
    </div>
    <aside class="card share-side" aria-label="About this share">
      ${fromBlock}
      <div class="kv"><span>${sentWord}</span><b>${h(agoCap(s.created_at))}</b></div>
      <div class="actions">${primary("lg block")}${zipNote && zipOn ? `<div class="caption" data-zipnote>${h(zipNote)}</div>` : ""}
        <button class="btn secondary lg block" data-copy="${h(s.url)}" data-copy-msg="Link copied">${I("copy")}Copy link</button>
        ${zipNote && !zipOn ? `<div class="caption">${h(zipNote)}</div>` : ""}</div>
    </aside></div></div>`;
  bindCopy(app);
  $$("[data-preview]", app).forEach((b) => (b.onclick = () => previewFile(s.files[Number(b.dataset.preview)], withTok)));
  // The zip is built in the background: check again until it's there, without counting views.
  // A build can fail: after repeated errors or a few minutes, say so calmly and offer Retry, which
  // asks the server to build it again.
  if (n > 1 && zipOn && !s.zip_url) {
    const page = $(".share-grid", app);
    const auth = { headers: tok ? { "X-Share-Token": tok } : {}, keepToken: true };
    const note = (html) => $$("[data-zipnote]", app).forEach((x) => (x.innerHTML = html));
    // While there's no Download all, Copy link must not turn into the biggest button.
    const failed = (on) => {
      $$("[data-preparing]", app).forEach((b) => (b.hidden = on));
      $$(".share-side [data-copy], .share-actions-m [data-copy]", app).forEach((b) => b.classList.toggle("lg", !on));
      $$("[data-zipnote]", app).forEach((x) => x.classList.toggle("zip-failed", on));
    };
    const showFailed = () => {
      failed(true);
      note(`<span>We couldn't bundle the files into one download. Download them one by one below.</span>
        <button type="button" class="btn secondary sm" data-zipretry>${I("rotate-cw")}Try again</button>`);
      $$("[data-zipretry]", app).forEach((b) => (b.onclick = async () => {
        b.disabled = true;
        try { await api("POST", `/api/v1/shares/${encodeURIComponent(s.id)}/zip`, undefined, auth); }
        catch (e) {
          if (e.code === "share_token_required") return sharePage(app, s.id); // a password was added: ask for it
          if ([401, 403, 404, 410].includes(e.status)) return shareGone(app, e);
          toast(e.message, "bad");
          b.disabled = false;
          return;
        }
        failed(false);
        note(h("The ZIP is being built. You can download single files now."));
        startPoll();
      }));
    };
    const startPoll = () => {
      const began = Date.now();
      let errors = 0;
      const poll = async () => {
        if (!page.isConnected) return;
        try {
          const fresh = await api("GET", `/api/v1/shares/${encodeURIComponent(s.id)}?count_view=false`, undefined, auth);
          errors = 0;
          if (fresh.zip_url) {
            if (!page.isConnected) return;
            $$("[data-preparing]", app).forEach((b) => {
              const a = document.createElement("a");
              a.className = b.className.replace(/\bbusy\b/, "");
              a.href = withTok(fresh.zip_url);
              a.innerHTML = I("download") + `Download all · ${size(s.size)}`;
              b.replaceWith(a);
            });
            $$("[data-zipnote]", app).forEach((x) => x.remove());
            return;
          }
        } catch (e) {
          // The share expired, was deleted or used up while the page was open.
          if (!page.isConnected) return;
          if (e.code === "share_token_required") return sharePage(app, s.id); // a password was added: ask for it
          if ([401, 403, 404, 410].includes(e.status)) return shareGone(app, e);
          errors++;
        }
        if (errors >= 3 || Date.now() - began > 180_000) return showFailed();
        setTimeout(poll, 2500);
      };
      setTimeout(poll, 1500);
    };
    startPoll();
  }
}

function previewFile(f, withTok) {
  const k = kind(f), view = h(withTok(f.view_url));
  const body = k.preview === "image" ? `<div class="pv-image"><img src="${view}" alt="${h(f.name)}"></div>`
    : k.preview === "pdf" ? `<div class="pv-body"><div class="pv-note">${I("globe")}Shown in your browser's PDF viewer</div><iframe class="pv-frame" src="${view}" title="${h(f.name)}"></iframe></div>`
    : k.preview === "video" ? `<div class="pv-video"><video src="${view}" controls autoplay></video></div>`
    : k.preview === "audio" ? `<audio src="${view}" controls autoplay style="width:100%"></audio>`
    : `<pre class="pv-text" id="pv-text"><span>Loading…</span></pre>`;
  modal({
    title: f.name, subtitle: `${k.label} · ${size(f.size)}`, cls: (k.preview === "text" ? "wide" : "xwide") + " sheet preview", body, focus: "dialog",
    foot: `<a class="btn secondary" href="${view}" target="_blank" rel="noopener">${I("external-link")}Open in new tab</a>
      <a class="btn" href="${h(withTok(f.download_url))}">${I("download")}Download · ${size(f.size)}</a>`,
    mount: async ({ body: b }) => {
      const video = $("video", b);
      if (video) video.addEventListener("error", () => {
        video.closest(".pv-video").innerHTML = `<div class="pv-fail">${I("circle-alert")}<span>This video can't play in your browser. Download it to watch.</span></div>`;
      });
      const pre = $("#pv-text", b);
      if (!pre) return;
      try {
        const r = await api("GET", withTok(f.text_url, "offset=0&limit=200000"), undefined, { keepToken: true });
        const text = r.encoding === "utf8" ? r.content + (r.truncated ? "\n… (download for the rest)" : "") : "This file isn't text. Download it to open it.";
        pre.innerHTML = text.replace(/\n$/, "").split("\n").map((l) => `<span>${h(l)}</span>`).join("");
      } catch (e) { pre.innerHTML = `<span>${h(e.message)}</span>`; }
    },
  });
}

// ------------------------------------------------------------------ Shares hub

async function sharesHub(app, tab) {
  app.innerHTML = `<div class="page shares-hub">
    <div class="page-head"><div class="heading"><h1>Shares</h1><p class="subtitle">Files you've sent, links you've shared and what people sent back.</p></div>
      <div class="actions"><button class="btn secondary" id="req">${I("inbox")}Request files</button><a class="btn" href="/upload" data-link>${I("upload")}Share files</a></div></div>
    <div><nav class="tabs" id="tabs" aria-label="Shares"></nav></div>
    <div id="hub" class="stack"><div class="loading">Loading…</div></div></div>`;
  const reload = () => sharesHub(app, tab);
  $("#req").onclick = () => newLinkDialog(() => (tab === "links" ? reload() : go("/shares/links")));
  const [{ shares }, { reverse_shares }] = await Promise.all([api("GET", "/api/v1/shares"), api("GET", "/api/v1/reverse-shares")]);
  const received = reverse_shares.flatMap((r) => r.shares.map((s) => Object.assign(s, { via: r }))).sort((a, b) => b.created_at - a.created_at);
  const seen = Number(localStorage.getItem("seen_received:" + S.me.id)) || 0;
  const fresh = received.filter((s) => s.created_at > seen).length;
  const t = (key, href, label, count, extra = "") =>
    `<a href="${href}" data-link class="${key === tab ? "on" : ""}" ${key === tab ? 'aria-current="page"' : ""}>${label}<span class="count">${count}</span>${extra}</a>`;
  $("#tabs").innerHTML = t("sent", "/shares", "Sent", shares.length) +
    t("received", "/shares/received", "Received", received.length, fresh && tab !== "received" ? `<span class="new-pill">${fresh} new</span>` : "") +
    t("links", "/shares/links", "Upload links", reverse_shares.length);
  if (tab === "sent") sentTab(shares, reload);
  else if (tab === "received") {
    receivedTab(received, seen, reload);
    markReceivedSeen();
    nav();
  } else linksTab(reverse_shares, reload);
  regainFocus(); // also when the last row went and an empty state replaced the list
}

function emptyState(icon, text, action) {
  return `<div class="empty"><span class="tile">${I(icon)}</span><p>${h(text)}</p>${action}</div>`;
}
function inlineSelect(id, label, options, value) {
  return `<label class="inline-select"><span class="lbl">${h(label)}:</span><select id="${id}" aria-label="${h(label)}">${options.map(([v, l]) =>
    `<option value="${v}" ${v === value ? "selected" : ""}>${h(l)}</option>`).join("")}</select></label>`;
}

const SENT_COLS = "minmax(0,1fr) 352px 104px 50px 80px 72px";
/** Every view used: the link no longer opens, even though the share still exists. */
function viewsUsedUp(s) { return !!s.max_views && s.views >= s.max_views; }
function accessBadges(s) {
  return [
    s.created_via ? badge("Agent", "accent", "bot") : "",
    s.has_password ? badge("Password", "", "lock") : "",
    viewsUsedUp(s) ? badge("View limit reached", "warning", "eye-off") : s.max_views ? badge(`${s.views} of ${s.max_views} views`, "", "eye") : "",
    expiryBadge(s.expires_at),
  ].join("");
}
function sentTab(shares, reload) {
  const hub = $("#hub");
  if (!shares.length) {
    // The empty block has the Share files button; phones drop the header's copy (desktop keeps it, as designed).
    $(".page").classList.add("sent-empty");
    hub.innerHTML = emptyState("upload", "Nothing shared yet.", `<a class="btn" href="/upload" data-link>${I("upload")}Share files</a>`);
    return;
  }
  const agents = shares.some((s) => s.created_via);
  const total = shares.reduce((a, s) => a + s.size, 0);
  // Desktop filters with two selects; phones get one segmented control and a count line beside Sort.
  let seg = "all";
  hub.innerHTML = `<div class="toolbar shares-toolbar">
      <div class="input search">${I("search")}<input type="search" id="q" placeholder="Search title, file or link" aria-label="Search shares"></div>
      ${inlineSelect("f-access", "Access", [["all", "All"], ["password", "Password"], ["views", "View limit"], ["open", "Anyone with the link"]], "all")}
      ${agents ? inlineSelect("f-source", "Source", [["all", "Anyone"], ["people", "People"], ["agents", "Agents"]], "all") : ""}
      <div class="segmented m-seg" role="group" aria-label="Show">${[["all", "All"], ["protected", "Protected"], ...(agents ? [["agents", "From agents"]] : [])]
        .map(([k, l]) => `<button type="button" data-seg="${k}" aria-pressed="${k === "all"}">${h(l)}</button>`).join("")}</div>
      <span class="count-line m-count" id="m-count"></span>
      <span class="end">${inlineSelect("sort", "Sort", [["new", "Newest first"], ["exp", "Expiring soon"], ["big", "Largest"]], "new")}</span>
    </div>
    <div class="table" style="--cols:${SENT_COLS}" role="table" aria-label="Shares you sent">
      <div class="tr head" role="row"><div class="td">Name</div><div class="td">Access</div><div class="td">Created</div><div class="td r">Views</div><div class="td r">Size</div><div class="td"></div></div>
      <div id="rows"></div>
      <div class="tfoot" id="tfoot"></div>
    </div>`;
  const draw = () => {
    const q = $("#q").value.toLowerCase(), access = $("#f-access").value, source = $("#f-source") ? $("#f-source").value : "all", sort = $("#sort").value;
    const list = shares
      .filter((s) => access === "all" || (access === "password" ? s.has_password : access === "views" ? !!s.max_views : !s.has_password && !s.max_views))
      .filter((s) => source === "all" || (source === "agents" ? !!s.created_via : !s.created_via))
      .filter((s) => seg === "all" || (seg === "agents" ? !!s.created_via : s.has_password || !!s.max_views))
      .filter((s) => !q || [shareTitle(s), s.id, s.url, s.created_via, ...s.files.map((f) => f.name)].join(" ").toLowerCase().includes(q))
      .sort((a, b) => sort === "big" ? b.size - a.size
        : sort === "exp" ? (a.expires_at || Infinity) - (b.expires_at || Infinity) : b.created_at - a.created_at);
    $("#rows").innerHTML = list.length ? list.map((s) => {
      const agent = s.created_via ? `${s.created_via}${s.metadata && s.metadata.task ? " · task " + s.metadata.task : ""}` : "";
      // Phones show "PDF · 412 KB · 4 days ago", "3 files · 2.4 MB · 1 hour ago" and "Research agent · 1 hour ago".
      const short = metaLine([agent ? s.created_via : s.file_count > 1 ? plural(s.file_count, "file") : kind(s.files[0] || { name: "" }).tag.toUpperCase(),
        ...(agent ? [] : [size(s.size)]), ago(s.created_at)].map(h));
      return `<div class="tr" role="row">
        <div class="td c-name"><div class="namecell">${shareIcon(s)}<div class="text"><a class="title" href="/s/${encodeURIComponent(s.id)}" data-link>${h(shareTitle(s))}</a>
          <span class="meta"><span class="d-only">${h(agent || shareMeta(s))}</span><span class="m-only">${short}</span></span></div></div></div>
        <div class="td wrap">${accessBadges(s)}</div>
        <div class="td muted m-hide">${agoCap(s.created_at)}</div>
        <div class="td r m-hide">${s.views}</div>
        <div class="td r m-hide">${size(s.size)}</div>
        <div class="td c-act"><div class="tactions">${iconBtn("copy", "Copy link", `data-copy="${h(s.url)}" data-copy-msg="Link copied"`)}${moreBtn(`data-menu="${h(s.id)}"`)}</div></div>
      </div>`;
    }).join("") : `<div class="empty-row">No shares match your filters.</div>`;
    $("#tfoot").innerHTML = `<span>${list.length === shares.length ? `${plural(shares.length, "share")} · ${size(total)} in total` : `Showing ${list.length} of ${plural(shares.length, "share")}`}</span>`;
    $("#m-count").textContent = `${plural(list.length, "share")} · ${size(list.reduce((a, s) => a + s.size, 0))}`;
    bindCopy($("#rows"));
    $$("[data-menu]", $("#rows")).forEach((b) => (b.onclick = () => shareMenu(b, shares.find((s) => s.id === b.dataset.menu), reload)));
    regainFocus();
  };
  $("#q").oninput = draw;
  $$("select", hub).forEach((s) => (s.onchange = draw));
  $$("[data-seg]", hub).forEach((b) => (b.onclick = () => {
    seg = b.dataset.seg;
    $$("[data-seg]", hub).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    draw();
  }));
  draw();
}

function shareMenu(anchor, s, reload, { admin = false } = {}) {
  popMenu(anchor, [
    { label: "Open share page", icon: "external-link", run: () => go("/s/" + encodeURIComponent(s.id)) },
    ...(admin ? [] : [
      { label: "Edit details", icon: "pencil", run: () => editShare(s, reload) },
      { label: "Add or remove files", icon: "files", run: () => editFiles(s, reload) },
    ]),
    { label: "Copy link", icon: "copy", run: async () => { if (await copyText(s.url)) toast("Link copied"); } },
    "-",
    { label: "Delete…", icon: "trash-2", danger: true, run: () => deleteShare(s, reload) },
  ]);
}
function deleteShare(s, reload) {
  confirmAction({
    title: "Delete this share?",
    text: `This share and its ${plural(s.file_count, "file")} are deleted for good. Anyone with the link loses access.`,
    target: targetBox(shareIcon(s), shareTitle(s), `${shareMeta(s)} · ${size(s.size)}`),
    action: "Delete share",
    run: async () => {
      try { await api("DELETE", `/api/v1/shares/${encodeURIComponent(s.id)}`); }
      catch (e) { throw new Error("Couldn't delete the share. " + (e.status ? e.message : "Try again.")); }
      toast("Share deleted");
      reload();
    },
  });
}

const RECEIVED_COLS = "minmax(0,1fr) 160px 184px 112px 88px 72px";
function receivedTab(all, seen, reload) {
  const hub = $("#hub");
  if (!all.length) {
    hub.innerHTML = emptyState("inbox", "Files people send through your upload links show up here.", `<button class="btn secondary" id="req2">${I("inbox")}Request files</button>`);
    $("#req2").onclick = () => newLinkDialog(() => go("/shares/links"));
    return;
  }
  // ?link=<id>: only what came through one upload link (from its menu on the Upload links tab).
  const linkId = new URLSearchParams(location.search).get("link") || "";
  const link = linkId && (all.find((s) => s.via.id === linkId) || {}).via;
  const received = link ? all.filter((s) => s.via.id === linkId) : all;
  const total = received.reduce((a, s) => a + s.size, 0);
  hub.innerHTML = `${link ? `<div class="filter-bar">${I("inbox")}<span>Showing files from <b>${h(link.name || "Upload link")}</b></span>
      <a href="/shares/received" data-link class="btn tertiary sm">Show all</a></div>` : ""}
    <div class="table" style="--cols:${RECEIVED_COLS}" role="table" aria-label="Files sent to you">
    <div class="tr head" role="row"><div class="td">Name</div><div class="td">Submitted as</div><div class="td">Via upload link</div><div class="td">Received</div><div class="td r">Size</div><div class="td"></div></div>
    ${received.map((s) => {
      const download = s.file_count === 1 ? s.files[0].download_url : s.zip_url;
      return `<div class="tr" role="row">
        <div class="td c-name"><div class="namecell">${shareIcon(s)}<div class="text">
          <div class="title-row"><a class="title" href="/s/${encodeURIComponent(s.id)}" data-link>${h(shareTitle(s))}</a>${s.created_at > seen ? '<span class="new-pill">New</span>' : ""}</div>
          ${s.description ? `<span class="quote">“${h(s.description)}”</span>` : `<span class="meta d-only">${plural(s.file_count, "file")}</span>`}
          <span class="meta m-only">${metaLine([s.sender ? `From ${h(s.sender)}` : "No name given", size(s.size), ago(s.created_at)])}</span></div></div></div>
        <div class="td m-hide">${s.sender ? h(s.sender) : '<span class="muted">No name given</span>'}</div>
        <div class="td col via"><a href="/shares/received?link=${encodeURIComponent(s.via.id)}" data-link class="row nowrap small">${I("inbox")}${h(s.via.name || "Upload link")}</a>
          <span class="row nowrap small warning-text" title="Deletes with the upload link on ${h(dateLong(s.via.expires_at))}">${I("clock")}Deletes ${h(dateDay(s.via.expires_at))}</span></div>
        <div class="td muted m-hide">${agoCap(s.created_at)}</div>
        <div class="td r m-hide">${size(s.size)}</div>
        <div class="td c-act"><div class="tactions">${download ? `<a class="icon-btn" href="${h(download)}" aria-label="Download" data-tip="Download">${I("download")}</a>` : ""}${moreBtn(`data-menu="${h(s.id)}"`)}</div></div>
      </div>`;
    }).join("")}
    <div class="tfoot"><span>${received.length} received · ${size(total)} in total</span>
      <div class="note-line">${I("clock")}<span>Files from an upload link are deleted when the link expires.</span></div></div></div>`;
  $$("[data-menu]", hub).forEach((b) => (b.onclick = () => {
    const s = received.find((x) => x.id === b.dataset.menu);
    popMenu(b, [
      { label: "Open", icon: "external-link", run: () => go("/s/" + encodeURIComponent(s.id)) },
      "-",
      { label: "Delete…", icon: "trash-2", danger: true, run: () => deleteShare(s, reload) },
    ]);
  }));
}

const LINK_COLS = "minmax(0,1fr) 64px 136px 64px 120px 140px";
const EXPIRY_NOTE = "Files received through this link are deleted when it expires. Download anything you want to keep.";
function linksTab(links, reload) {
  const hub = $("#hub");
  if (!links.length) {
    hub.innerHTML = emptyState("link", "No upload links yet.", `<button class="btn secondary" id="req2">${I("inbox")}Request files</button>`);
    $("#req2").onclick = () => newLinkDialog(reload);
    return;
  }
  hub.innerHTML = `<div class="table" style="--cols:${LINK_COLS}" role="table" aria-label="Your upload links">
    <div class="tr head" role="row"><div class="td">Name</div><div class="td">Uses</div><div class="td">Expires</div><div class="td">Max size</div><div class="td">Received</div><div class="td"></div></div>
    ${links.map((r) => {
      // A used-up link can't take more files: don't offer to send it on. What came through stays reachable.
      const used = r.remaining_uses <= 0;
      return `<div class="tr ${used ? "used-up" : ""}" role="row">
      <div class="td c-name"><div class="namecell"><span class="tile ${used ? "neutral" : ""}">${I("inbox")}</span><div class="text"><span class="title">${h(r.name || "Upload link")}</span>
        <span class="meta mono small">${h(r.link.replace(/^https?:\/\//, "").slice(0, 26))}…</span></div></div></div>
      <div class="td">${used ? badge("Used up") : `${r.remaining_uses} left`}</div>
      <div class="td col"><span>${h(dateLong(r.expires_at).replace(/^\w+, /, ""))}</span><span class="small muted">${inRel(r.expires_at)}</span></div>
      <div class="td">${size(r.max_share_size)}</div>
      <div class="td">${r.shares.length ? `<a class="badge accent" href="/shares/received?link=${encodeURIComponent(r.id)}" data-link>${I("inbox")}${r.shares.length} received</a>` : badge("Nothing yet")}</div>
      <div class="td c-act"><div class="tactions">${used ? "" : `<button class="btn secondary sm" data-copy="${h(r.link)}" data-copy-msg="Upload link copied">${I("copy")}Copy link</button>`}${moreBtn(`data-menu="${h(r.id)}"`)}</div></div>
    </div>`;
    }).join("")}
    <div class="tfoot"><div class="note-line warning">${I("clock")}<span>When an upload link expires, the files received through it are deleted. Download anything you want to keep.</span></div></div></div>`;
  bindCopy(hub);
  $$("[data-menu]", hub).forEach((b) => (b.onclick = () => {
    const r = links.find((x) => x.id === b.dataset.menu);
    popMenu(b, [
      ...(r.remaining_uses > 0 ? [
        { label: "Open upload page", icon: "external-link", run: () => window.open(r.link, "_blank", "noopener") },
        { label: "Copy link", icon: "copy", run: async () => { if (await copyText(r.link)) toast("Upload link copied"); } },
        "-",
      ] : r.shares.length ? [{ label: "See received files", icon: "inbox", run: () => go("/shares/received?link=" + encodeURIComponent(r.id)) }, "-"] : []),
      { label: "Delete…", icon: "trash-2", danger: true, run: () => confirmAction({
        title: "Delete this upload link?",
        text: `<b>${h(r.name || "Upload link")}</b> stops working${r.shares.length ? `, and the ${plural(r.shares.length, "share")} received through it ${r.shares.length === 1 ? "is" : "are"} deleted too` : ""}.`,
        target: targetBox(`<span class="tile">${I("inbox")}</span>`, r.name || "Upload link",
          `${plural(r.shares.length, "share")} received · ${plural(r.remaining_uses, "use")} left · expires ${dateLong(r.expires_at)}`),
        action: "Delete upload link",
        run: async () => { await api("DELETE", `/api/v1/reverse-shares/${encodeURIComponent(r.id)}`); toast("Upload link deleted"); reload(); },
      }) },
    ]);
  }));
}

function newLinkDialog(done) {
  const maxBytes = Number(S.info["shares.max_size"]) || Infinity, max = size(maxBytes);
  let created = false;
  modal({
    title: "Request files", subtitle: "Anyone with the link can send you files, no account needed.",
    onClose: () => { if (created) done(); },
    body: `<form id="nf" class="form" novalidate>
      <div class="field"><label for="l-name">What are you asking for?</label><input id="l-name" name="name" placeholder="e.g. Your signed contract" required maxlength="200">
        <div class="hint">Shown as the title on the upload page.</div></div>
      <div class="field"><label for="l-exp">Link works for</label><select id="l-exp" name="expiration">${expirationOptions("7d", { never: false })}</select>
        <div class="hint">${h(EXPIRY_NOTE)}</div></div>
      <div class="cols">
        <div class="field"><label for="l-uses">Number of uploads</label><input id="l-uses" name="max_uses" type="number" min="1" step="1" value="1"><div class="msg" id="l-uses-msg"></div></div>
        <div class="field"><label for="l-size">Max size<span class="optional">(optional)</span></label>
          <div class="unit-input"><input id="l-size" name="size" inputmode="decimal" autocomplete="off" placeholder="e.g. 200">
            <select id="l-unit" name="unit" aria-label="Unit"><option>MB</option><option>GB</option></select></div>
          <div class="msg" id="l-size-msg"><div class="hint">Leave empty to allow up to ${h(max)}.</div></div></div>
      </div>
      <label class="check"><input type="checkbox" name="simplified"><span>Simple page: just files, no name or note</span></label>
      ${S.info.smtp_enabled ? `<label class="check"><input type="checkbox" name="notify" checked><span>Email me when someone uploads</span></label>` : ""}
      <button hidden></button></form>`,
    foot: `<button type="button" class="btn secondary" data-close>Cancel</button><button type="button" class="btn" id="nf-go">Create link</button>`,
    mount: (m) => {
      const form = $("#nf", m.body);
      const submit = async () => {
        if (!$("#l-name", m.body).value.trim()) { $("#l-name", m.body).setAttribute("aria-invalid", "true"); return $("#l-name", m.body).focus(); }
        const f = Object.fromEntries(new FormData(form));
        if (!/^\d+$/.test(f.max_uses.trim()) || Number(f.max_uses) < 1) {
          setFieldError("l-uses", "Enter a whole number of uploads, 1 or more.");
          return $("#l-uses", m.body).focus();
        }
        // A number in the chosen unit; "200 MB" or "1.5gb" typed into the box work too.
        let bytes;
        if (f.size.trim()) {
          const sm = /^(\d+(?:[.,]\d+)?)\s*(kb|mb|gb)?$/i.exec(f.size.trim());
          bytes = sm ? Math.round(Number(sm[1].replace(",", ".")) * UNIT[(sm[2] || f.unit).toUpperCase()]) : 0;
          const why = !bytes ? "Enter a size, like 200 with MB or 1.5 with GB." : bytes > maxBytes ? `This server allows up to ${max}.` : "";
          if (why) { setFieldError("l-size", why); return $("#l-size", m.body).focus(); }
        }
        $("#nf-go", m.el).disabled = true;
        try {
          const r = await api("POST", "/api/v1/reverse-shares", {
            name: f.name.trim(), expiration: f.expiration, max_uses: Number(f.max_uses),
            max_share_size: bytes ? String(bytes) : undefined, simplified: !!f.simplified, notify: !!f.notify,
          });
          m.set({
            title: "Upload link created", subtitle: r.name,
            body: `<p>Send this link to the person who should upload. What they send shows up under Received.</p>
              <div class="row nowrap"><div class="readout grow">${I("link")}<span class="value mono">${h(r.link.replace(/^https?:\/\//, ""))}</span></div>
                <button class="btn" data-copy="${h(r.link)}" data-copy-msg="Upload link copied">${I("copy")}Copy</button></div>
              <div class="badges">${badge(plural(r.remaining_uses, "upload"), "", "upload")}${badge("Open until " + dateMid(r.expires_at), "", "calendar")}${badge("Up to " + size(r.max_share_size), "", "hard-drive")}</div>
              <div class="note-line warning">${I("clock")}<span>${h(EXPIRY_NOTE)}</span></div>`,
            foot: `<button type="button" class="btn secondary" data-close>Done</button>`,
          });
          bindCopy(m.body);
          $("[data-copy]", m.body).focus();
          created = true; // `done` may navigate, which closes dialogs: run it once this one is closed
        } catch (err) { toast(err.message, "bad"); $("#nf-go", m.el).disabled = false; }
      };
      $("#nf-go", m.el).onclick = submit;
      form.onsubmit = (e) => { e.preventDefault(); submit(); };
    },
  });
}

// ------------------------------------------------------------------ editing a share

function editShare(s, done) {
  const current = s.expires_at ? `${s.expires_at > now() ? "In " + unitSpan(s.expires_at - now()) : "Expired"} · ${dateLong(s.expires_at)}` : "Never";
  modal({
    title: "Edit share", cls: "roomy",
    body: `<form id="ef" class="form" novalidate>
      <div class="field"><label for="e-name">Title</label><input id="e-name" value="${h(s.name)}" maxlength="200" placeholder="${h(fallbackTitle(s.files.map((f) => f.name)))}"></div>
      <div class="field"><label for="e-desc">Message<span class="optional">(optional)</span></label><textarea id="e-desc">${h(s.description)}</textarea></div>
      <div class="field"><span class="label">Options</span><div class="opts">
        ${optRow({ key: "exp", icon: "calendar", title: "Expires", sub: "When the link stops working", cls: "has-select",
          ctl: `<select id="e-exp" aria-label="Expires"><option value="" selected>${h(current)}</option><optgroup label="Change to">${expirationOptions(null)}</optgroup></select>` })}
        ${optRow({ key: "pw", icon: "lock", title: "Password", sub: "Recipients enter it before they see the files", ctl: switchHtml("e-pwon", "Password", s.has_password),
          more: `<div class="input">${I("key-round")}<input id="e-pw" type="password" autocomplete="new-password" aria-label="Password" placeholder="${s.has_password ? "Leave empty to keep the current password" : "New password"}"></div><div class="msg" id="e-pw-msg"></div>` })}
        ${optRow({ key: "views", icon: "eye", title: "Limit views", sub: "The link stops working after a set number of views", ctl: switchHtml("e-lim", "Limit views", !!s.max_views),
          more: `<label class="label" for="e-views">Stop working after</label><div class="views-row"><input id="e-views" type="number" min="1" step="1" value="${s.max_views || 5}"><span>views · ${s.views} used</span></div><div class="msg" id="e-views-msg"></div><div id="e-views-warn"></div>` })}
        ${optRow({ key: "id", icon: "link", title: "Link", sub: `${s.url.replace(/^https?:\/\//, "")} · people already have it, so it stays`, ctl: "" })}
      </div></div><button hidden></button></form>`,
    foot: `<button type="button" class="btn secondary" data-close>Cancel</button><button type="button" class="btn" id="ef-go">Save</button>`,
    mount: ({ el, body, close, busy }) => {
      const lim = $("#e-lim", body), pwon = $("#e-pwon", body);
      $('[data-more="pw"]', body).hidden = !pwon.checked;
      $('[data-more="views"]', body).hidden = !lim.checked;
      lim.onchange = () => { $('[data-more="views"]', body).hidden = !lim.checked; warnViews(); };
      // A limit at or below the views already used closes the link as soon as it's saved: say so.
      const warnViews = () => {
        const v = Number($("#e-views", body).value);
        setHTML($("#e-views-warn", body), lim.checked && Number.isInteger(v) && v >= 1 && v <= s.views
          ? `<div class="note-line warning">${I("triangle-alert")}<span>It has been opened ${plural(s.views, "time")} already, so with this limit the link doesn't open.</span></div>` : "");
      };
      $("#e-views", body).addEventListener("input", warnViews);
      warnViews();
      pwon.onchange = () => { $('[data-more="pw"]', body).hidden = !pwon.checked; if (pwon.checked) $("#e-pw", body).focus(); };
      const save = async () => {
        const pw = $("#e-pw", body).value;
        if (pwon.checked && !s.has_password && !pw) { setFieldError("e-pw", "Enter a password, or turn the switch off."); return $("#e-pw", body).focus(); }
        // 0 tells the server "no limit", so it's only sent when the switch is off.
        const views = lim.checked ? viewLimit($("#e-views", body)) : 0;
        if (views === null) return;
        const patch = { name: $("#e-name", body).value.trim(), description: $("#e-desc", body).value, max_views: views };
        if ($("#e-exp", body).value) patch.expiration = $("#e-exp", body).value;
        if (!pwon.checked && s.has_password) patch.password = "";
        else if (pwon.checked && pw) patch.password = pw;
        $("#ef-go", el).disabled = true;
        busy(true);
        try {
          await api("PATCH", `/api/v1/shares/${encodeURIComponent(s.id)}`, patch);
          busy(false);
          toast("Share updated");
          close();
          done();
        } catch (err) { busy(false); toast(err.message, "bad"); $("#ef-go", el).disabled = false; }
      };
      $("#ef-go", el).onclick = save;
      $("#ef", body).onsubmit = (e) => { e.preventDefault(); save(); };
    },
  });
}

/**
 * Add files to a finished share or remove some. Changes are staged: recipients see nothing until
 * Save, which uploads the added files and then deletes the removed ones.
 */
function editFiles(s, done) {
  const removing = new Set();
  let adding = []; // { file, pct, status, error }
  let saving = false;
  const max = Number(S.info["shares.max_size"]) || Infinity;
  modal({
    title: `Files in “${shareTitle(s)}”`, subtitle: `${plural(s.file_count, "file")} · ${size(s.size)}. Nothing changes for recipients until you save.`, cls: "",
    body: `<div class="table flush-list" id="ef-list"></div><div id="ef-drop">${dropZone("ef-", "compact", { title: "Add files to this share" })}</div>`,
    foot: `<button type="button" class="btn secondary" data-close>Cancel</button><button type="button" class="btn" id="ef-save" disabled>Save changes</button>`,
    mount: (m) => {
      const draw = () => {
        const keep = s.files.length - removing.size + adding.length;
        // s.files is kept current as removals land (s.size isn't): sum what's there.
        const newBytes = s.files.filter((f) => !removing.has(f.id)).reduce((a, f) => a + f.size, 0) + adding.reduce((a, x) => a + x.file.size, 0);
        $("#ef-list", m.body).innerHTML = s.files.map((f) => {
          const out = removing.has(f.id);
          return `<div class="tr ${out ? "removing" : ""}" style="--cols:minmax(0,1fr) auto auto"><div class="td c-name"><div class="namecell frow-like ${out ? "removing" : ""}">${fileIcon(f)}
              <div class="text"><span class="title" style="${out ? "text-decoration:line-through;color:var(--text-muted)" : ""}">${h(f.name)}</span><span class="meta">${h(kind(f).label)}</span></div></div></div>
            <div class="td r">${out ? badge("Will be removed", "danger", "trash-2") : ""}<span class="muted small">${size(f.size)}</span></div>
            <div class="td c-act">${out ? `<button type="button" class="btn tertiary sm" data-undo="${h(f.id)}" ${saving ? "disabled" : ""}>Undo</button>`
              : iconBtn("trash-2", "Remove " + f.name, `data-del="${h(f.id)}" ${keep < 2 || saving ? "disabled" : ""}`)}</div></div>`;
        }).join("") + adding.map((x, n) => `<div class="tr" style="--cols:minmax(0,1fr) auto auto"><div class="td c-name"><div class="namecell">${fileIcon({ name: x.file.name, mime: x.file.type })}
              <div class="text"><span class="title">${h(x.file.name)}</span><span class="meta">${x.status === "uploading" ? `Uploading · ${x.pct}%` : x.status === "failed" ? `<span class="danger-text">${h(x.error)}</span>` : h(kind({ name: x.file.name, mime: x.file.type }).label)}</span></div></div></div>
            <div class="td r">${x.status === "done" ? badge("Added", "success", "check") : badge("Will be added", "accent", "plus")}<span class="muted small">${size(x.file.size)}</span></div>
            <div class="td c-act">${x.status === "done" ? "" : iconBtn("x", "Don't add " + x.file.name, `data-unadd="${n}" ${saving ? "disabled" : ""}`)}</div></div>`).join("");
        const parts = [];
        if (removing.size) parts.push(`${plural(removing.size, "file")} will be removed`);
        const pending = adding.filter((x) => x.status !== "done").length;
        if (pending) parts.push(`${plural(pending, "file")} will be added`);
        const over = newBytes > max;
        m.set({ footLeft: over ? `<span class="danger-text">${size(newBytes)} of ${size(max)}. Remove some files.</span>` : h(parts.join(" · ")) });
        // Adding a file, removing the original and then dropping the addition would leave nothing.
        const empty = keep < 1;
        if (empty) m.set({ footLeft: `<span class="danger-text">A share needs at least one file. Delete the share instead.</span>` });
        const sv = $("#ef-save", m.el);
        setHTML(sv, saving ? I("loader-circle") + "Saving…" : "Save changes");
        sv.classList.toggle("busy", saving);
        sv.disabled = saving || over || empty || (!removing.size && !pending);
        $$("[data-del]", m.body).forEach((b) => (b.onclick = () => { removing.add(b.dataset.del); draw(); }));
        $$("[data-undo]", m.body).forEach((b) => (b.onclick = () => { removing.delete(b.dataset.undo); draw(); }));
        $$("[data-unadd]", m.body).forEach((b) => (b.onclick = () => { adding.splice(Number(b.dataset.unadd), 1); draw(); }));
      };
      bindDrop(m.body, "ef-", (list) => { if (saving) return; for (const file of list) adding.push({ file, pct: 0, status: "queued", error: "", id: "", received: 0 }); draw(); });
      $("#ef-save", m.el).onclick = async () => {
        saving = true;
        m.busy(true);
        draw();
        const chunk = Number(S.info["shares.chunk_size"]) || 10_000_000;
        const url = `/api/v1/shares/${encodeURIComponent(s.id)}`;
        const applied = { added: 0, removed: 0 };
        let frame = 0;
        const drawSoon = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw(); }); };
        const addAll = async () => {
          for (const x of adding.filter((y) => y.status !== "done")) {
            x.status = "uploading"; draw();
            try {
              await sendFile(`${url}/files`, x, { chunk, progress: draw, tick: drawSoon }); // a retried file resumes
              x.status = "done";
            } catch (e) {
              x.status = "failed"; x.error = e.status ? e.message : "Upload failed. Check your connection.";
              throw new Error(`Couldn't add ${x.file.name}: ${x.error}`);
            }
            applied.added++;
          }
        };
        const removeAll = async (except = "") => {
          for (const fid of [...removing].filter((x) => x !== except)) {
            const f = s.files.find((y) => y.id === fid);
            try { await api("DELETE", `${url}/files/${encodeURIComponent(fid)}`); }
            catch (e) { throw new Error(`Couldn't remove ${f ? f.name : "a file"}: ${e.status ? e.message : "check your connection"}`); }
            removing.delete(fid);
            s.files = s.files.filter((y) => y.id !== fid);
            applied.removed++;
          }
        };
        // Add first, so a failed upload leaves the share as it was. Only when the additions don't fit
        // beside the current files (a nearly full share) do removals go first, and even then the
        // share keeps one file until its replacement is stored: the server refuses an empty share.
        const current = s.files.reduce((a, f) => a + f.size, 0), added = adding.filter((y) => y.status !== "done").reduce((a, x) => a + x.file.size, 0);
        try {
          if (current + added <= max) { await addAll(); await removeAll(); }
          else {
            const keeper = removing.size >= s.files.length ? s.files.reduce((a, f) => (f.size < a.size ? f : a)).id : "";
            await removeAll(keeper);
            await addAll();
            await removeAll();
          }
          m.busy(false);
          toast("Share updated");
          m.close();
          done();
        } catch (e) {
          const did = [applied.added && `added ${plural(applied.added, "file")}`, applied.removed && `removed ${plural(applied.removed, "file")}`].filter(Boolean);
          toast(`${e.message.replace(/\.$/, "")}.${did.length ? ` Already ${did.join(" and ")}; recipients see that now.` : " Nothing changed."}`, "bad");
          saving = false;
          m.busy(false);
          draw();
          if (did.length) done(); // what did go through is already visible
        }
      };
      draw();
    },
  });
}

// ------------------------------------------------------------------ Agents

function mcpSlug() { return (S.info["brand.name"] || "files").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); }
function mcpConfig(key) {
  return JSON.stringify({ mcpServers: { [mcpSlug()]: { type: "http", url: baseUrl() + "/mcp", headers: { Authorization: "Bearer " + key } } } }, null, 2);
}
function curlExamples(key) {
  const b = baseUrl();
  return [
    ["Upload a file, get a link", `curl -H "Authorization: Bearer ${key}" -T report.pdf \\\n  "${b}/api/v1/upload/report.pdf?expiration=7d"`],
    ["Read a file as text", `curl -H "Authorization: Bearer ${key}" \\\n  "${b}/api/v1/shares/SHARE_ID/files/report.md/text"`],
    ["List MCP tools", `curl -H "Authorization: Bearer ${key}" -H "Content-Type: application/json" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' ${b}/mcp`],
  ];
}
/** Strings in blue (JSON keys) or green (values). */
function highlight(text) {
  let out = "", last = 0;
  const re = /"(?:[^"\\\n]|\\.)*"/g;
  let m;
  while ((m = re.exec(text))) {
    out += h(text.slice(last, m.index));
    const isKey = /^\s*:/.test(text.slice(m.index + m[0].length));
    out += `<span class="${isKey ? "k" : "s"}">${h(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return out + h(text.slice(last));
}
function codeBlock(text) {
  return `<div class="code"><pre>${highlight(text)}</pre><button type="button" class="btn on-chrome sm" data-copy="${h(text)}" data-copy-msg="Copied">${I("copy")}Copy</button></div>`;
}
function segmented(id, items, active) {
  return `<div class="segmented" role="tablist" id="${id}">${items.map(([k, l]) => `<button type="button" role="tab" data-t="${k}" aria-selected="${k === active}">${h(l)}</button>`).join("")}</div>`;
}
/** MCP / curl / full guide switch, shared by Agents, the new-key result and the public guide. */
async function guideTabs(el, key, { segHost = null, filledIn = false } = {}) {
  const seg = segmented("gseg", [["mcp", "MCP"], ["curl", "curl"], ["full", "Full guide"]], "mcp");
  el.innerHTML = `${segHost ? "" : seg}<div class="guide-text" id="guide"></div>
    <div class="machine">${I("file-text")}Machine-readable: <a class="mono" href="/llms.txt">/llms.txt</a><span aria-hidden="true">·</span><a href="/api/v1/openapi.json">OpenAPI</a></div>`;
  if (segHost) segHost.innerHTML = seg;
  const root = segHost ? segHost.parentElement.parentElement : el;
  let full = null;
  const show = async (t) => {
    $$("[data-t]", root).forEach((b) => b.setAttribute("aria-selected", String(b.dataset.t === t)));
    const g = $("#guide", el);
    if (t === "full") { full = full || (await (await fetch("/llms.txt")).text()); g.innerHTML = `<pre class="guide-full">${h(full)}</pre>`; return; }
    const keyNote = filledIn ? " Your key is already filled in." : `, with your key in place of <span class="code-chip">hk_your_key</span>`;
    g.innerHTML = t === "mcp"
      ? `<p>Add this to your agent's MCP settings (Claude, Cursor, VS Code and others)${filledIn ? "." + keyNote : keyNote + ":"}</p>${codeBlock(mcpConfig(key))}`
      : curlExamples(key).map(([t2, c]) => `<div><div class="code-title">${h(t2)}</div>${codeBlock(c)}</div>`).join("");
    bindCopy(g);
  };
  $$("[data-t]", root).forEach((b) => (b.onclick = () => show(b.dataset.t)));
  await show("mcp");
}

async function agentsPage(app) {
  app.innerHTML = `<div class="page">
    <div class="page-head"><div class="heading"><h1>Agents</h1><p class="subtitle">AI agents and scripts can upload, share and read files with an API key.</p></div>
      <div class="actions"><button class="btn" id="newkey">${I("plus")}New key</button></div></div>
    <div class="section-head"><div class="heading"><h2>API keys</h2><p>Each key acts as you. Revoking a key stops every agent that uses it.</p></div></div>
    <div id="keys"><div class="loading">Loading…</div></div>
    <div class="card pad-lg guide-card"><div class="section-head"><div class="heading"><h2>How agents connect</h2><p>Use the MCP server from any AI client, or call the REST API with curl.</p></div></div>
      <div id="guide-tabs" class="stack"></div></div></div>`;
  $("#newkey").onclick = newKeyDialog;
  await Promise.all([drawKeys(), guideTabs($("#guide-tabs"), "hk_your_key")]);
}
const ACCESS_LABEL = { "read,write": "Read & write", read: "Read only", "read,write,admin": "Admin" };
function scopeBadges(scopes) {
  return scopes.split(",").filter(Boolean).map((s) => s === "read" ? badge("Read", "", "eye") : s === "write" ? badge("Write", "", "pencil")
    : s === "admin" ? badge("Admin", "accent", "shield-check") : badge(s)).join("");
}
async function drawKeys() {
  const { keys } = await api("GET", "/api/v1/me/keys");
  const el = $("#keys");
  if (!el) return;
  // One New key button at a time: the empty block's, or the header's once keys exist.
  const head = $("#newkey");
  if (head) head.hidden = !keys.length;
  if (!keys.length) {
    el.innerHTML = emptyState("key-round", "No API keys yet.", `<button class="btn" id="newkey2">${I("plus")}New key</button>`);
    $("#newkey2").onclick = newKeyDialog;
    return;
  }
  el.innerHTML = `<div class="table" style="--cols:minmax(0,1fr) 184px 136px 136px 136px 48px" role="table" aria-label="API keys">
    <div class="tr head" role="row"><div class="td">Name</div><div class="td">Access</div><div class="td">Created</div><div class="td">Last used</div><div class="td">Expires</div><div class="td"></div></div>
    ${keys.map((k) => `<div class="tr" role="row">
      <div class="td c-name"><div class="namecell"><span class="tile">${I("key-round")}</span><div class="text"><span class="title">${h(k.name || "Unnamed key")}</span>
        <span class="meta mono small">${h(k.prefix)}…</span><span class="meta m-only">Created ${ago(k.created_at)} · ${k.last_used_at ? "last used " + ago(k.last_used_at) : "never used"}${k.expires_at ? " · expires " + dateShort(k.expires_at) : ""}</span></div></div></div>
      <div class="td wrap">${scopeBadges(k.scopes)}</div>
      <div class="td muted m-hide">${agoCap(k.created_at)}</div>
      <div class="td m-hide">${k.last_used_at ? agoCap(k.last_used_at) : '<span class="muted">Never</span>'}</div>
      <div class="td m-hide">${k.expires_at ? dateShort(k.expires_at) : '<span class="muted">Never</span>'}</div>
      <div class="td c-act"><div class="tactions">${moreBtn(`data-menu="${h(k.id)}"`)}</div></div></div>`).join("")}</div>`;
  $$("[data-menu]", el).forEach((b) => (b.onclick = () => {
    const k = keys.find((x) => x.id === b.dataset.menu);
    popMenu(b, [{ label: "Revoke…", icon: "trash-2", danger: true, run: () => confirmAction({
      title: `Revoke “${k.name || "this key"}”?`,
      text: "Agents using this key stop working immediately. This can't be undone.",
      target: targetBox(`<span class="tile">${I("key-round")}</span>`, k.name || "Unnamed key", `${k.prefix}… · ${k.last_used_at ? "last used " + ago(k.last_used_at) : "never used"}`),
      action: "Revoke key",
      run: async () => { await api("DELETE", `/api/v1/me/keys/${encodeURIComponent(k.id)}`); toast("Key revoked"); drawKeys(); },
    }) }]);
  }));
  regainFocus();
}
function newKeyDialog() {
  modal({
    title: "New API key", subtitle: "Name it after the agent or machine that will use it.",
    body: `<form id="kf" class="form" novalidate>
      <div class="field"><label for="k-name">Name</label><input id="k-name" name="name" placeholder="e.g. Claude desktop" required maxlength="100"></div>
      <div class="cols">
        <div class="field"><label for="k-scope">Access</label><select id="k-scope" name="scope">
          <option value="read,write">Read &amp; write</option><option value="read">Read only</option>
          ${S.me.is_admin ? '<option value="read,write,admin">Admin</option>' : ""}</select></div>
        <div class="field"><label for="k-exp">Expires</label><select id="k-exp" name="expires_days"><option value="7">7 days</option>
          <option value="30">30 days</option><option value="90" selected>90 days</option><option value="365">1 year</option><option value="0">Never</option></select>
          <div class="hint">You can pick Never.</div></div>
      </div>
      <div class="alert">${I("info")}<div class="text"><b>What each access level can do</b>
        <span>Read &amp; write: upload, edit and delete shares. Read only: list and read files.${S.me.is_admin ? " Admin: also manage users and settings." : ""}</span></div></div>
      <button hidden></button></form>`,
    foot: `<button type="button" class="btn secondary" data-close>Cancel</button><button type="button" class="btn" id="kf-go">${I("key-round")}Create key</button>`,
    mount: (m) => {
      const form = $("#kf", m.body);
      const submit = async () => {
        const f = Object.fromEntries(new FormData(form));
        if (!f.name.trim()) { $("#k-name", m.body).setAttribute("aria-invalid", "true"); return $("#k-name", m.body).focus(); }
        $("#kf-go", m.el).disabled = true;
        try {
          const r = await api("POST", "/api/v1/me/keys", { name: f.name.trim(), scopes: f.scope.split(","), expires_days: Number(f.expires_days) || 0 });
          const days = Number(f.expires_days) || 0;
          m.set({
            title: "Your new API key", cls: "wide", sticky: true,
            subtitle: `“${f.name.trim()}” · ${ACCESS_LABEL[f.scope] || f.scope} · ${days ? "expires " + dateShort(now() + days * 86400) : "never expires"}`,
            body: `<div class="alert warning">${I("triangle-alert")}<div class="text"><b>Copy this key now. It won't be shown again.</b>
                <span>Store it somewhere safe, like a password manager. If you lose it, revoke it and create a new one.</span></div></div>
              <div class="row nowrap"><div class="readout grow">${I("key-round")}<span class="value mono">${h(r.key)}</span></div>
                <button class="btn" data-copy="${h(r.key)}" data-copy-msg="Key copied">${I("copy")}Copy key</button></div>
              <div class="spread"><h3>Connect your agent</h3><div id="seg-host"></div></div>
              <div id="kguide" class="stack"></div>`,
            foot: `<button type="button" class="btn secondary" data-close>Done</button>`,
          });
          bindCopy(m.body);
          $("[data-copy]", m.body).focus();
          guideTabs($("#kguide", m.body), r.key, { segHost: $("#seg-host", m.body), filledIn: true });
          drawKeys();
        } catch (err) { toast(err.message, "bad"); $("#kf-go", m.el).disabled = false; }
      };
      $("#kf-go", m.el).onclick = submit;
      form.onsubmit = (e) => { e.preventDefault(); submit(); };
    },
  });
}

async function docsPage(app) {
  app.innerHTML = `<div class="page docs"><div class="card pad-lg public-guide">
      <div class="heading"><h1>Connect an AI agent</h1><p class="subtitle" style="margin-top:6px">Agents can upload files, share links, read what people send and create upload links.</p></div>
      <div class="alert center-y">${I("info")}<div class="text"><b>Sign in to create an API key.</b><span>You can create keys on the Agents page once you're signed in.</span></div>
        <a class="btn secondary sm" href="/signin?next=/agents" data-link>Sign in</a></div>
      <div id="guide-tabs" class="stack"></div></div></div>`;
  await guideTabs($("#guide-tabs"), "hk_your_key");
}

// ------------------------------------------------------------------ profile

function profilePage(app) {
  const me = S.me;
  app.innerHTML = `<div class="page">
    <div class="profile-head">${avatar(shownName(me), "lg")}<div class="text"><h1>${h(shownName(me))}</h1>
      <div class="row"><span>${h(me.username)} · ${h(me.email)}</span>${me.is_admin ? badge("Administrator", "accent", "shield-check") : ""}</div></div></div>
    <section class="psection"><div class="intro"><h3>Profile</h3><p>Your name as people you share with see it, and the username and email you sign in with.</p></div>
      <form class="card form" id="af" novalidate>
        ${inputField({ id: "p-name", name: "display_name", label: "Full name", icon: "user", value: me.display_name || "", placeholder: "e.g. Alex Lee", hint: "Shown to people you share with.", attrs: 'maxlength="100" autocomplete="name"' })}
        <div class="cols">
          ${inputField({ id: "p-user", name: "username", label: "Username", icon: "at-sign", value: me.username, hint: "For signing in.", attrs: 'autocomplete="username"' })}
          ${inputField({ id: "p-mail", name: "email", label: "Email", type: "email", icon: "mail", value: me.email, hint: "For sign-in and notifications.", attrs: 'autocomplete="email"' })}
        </div>
        <div class="form-end"><button class="btn secondary">Save profile</button></div></form></section>
    <section class="psection"><div class="intro"><h3>Change password</h3><p>Enter your current password, then a new one of at least 8 characters.</p></div>
      <form class="card form" id="pf" novalidate><div class="cols">
        ${inputField({ id: "p-old", name: "old_password", label: "Current password", type: "password", icon: "lock", placeholder: "Current password", attrs: 'autocomplete="current-password"' })}
        ${inputField({ id: "p-new", name: "new_password", label: "New password", type: "password", icon: "lock", placeholder: "New password", optional: "(at least 8 characters)", attrs: 'minlength="8" autocomplete="new-password"' })}
        </div><div class="form-end"><button class="btn secondary">Change password</button></div></form></section></div>`;
  $("#af").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api("PATCH", "/api/v1/me", Object.fromEntries(new FormData(e.target)));
      S.me = r.user || r;
      toast("Profile saved");
      profilePage(app); nav();
    } catch (err) { toast(err.message, "bad"); }
  };
  $("#pf").onsubmit = async (e) => {
    e.preventDefault();
    try { await api("POST", "/api/v1/me/password", Object.fromEntries(new FormData(e.target)), { keepToken: true }); toast("Password changed"); e.target.reset(); }
    catch (err) {
      if (err.status === 401 || /current|old/i.test(err.message)) setFieldError("p-old", err.message);
      else setFieldError("p-new", err.message);
    }
  };
}

// ------------------------------------------------------------------ admin

async function adminFrame(app, active) {
  app.innerHTML = `<div class="page">
    <div class="page-head"><div class="heading"><h1>Admin</h1><p class="subtitle">Manage people, shares and settings for ${h(baseHost())}.</p></div></div>
    <div><nav class="tabs" id="atabs" aria-label="Admin"></nav></div><div id="admin" class="stack"><div class="loading">Loading…</div></div></div>`;
  const t = (href, label, key) => `<a href="${href}" data-link class="${active === href ? "on" : ""}" ${active === href ? 'aria-current="page"' : ""}>${label}${key ? `<span class="count" data-count="${key}"></span>` : ""}</a>`;
  $("#atabs").innerHTML = t("/admin", "Overview") + t("/admin/users", "Users", "users") + t("/admin/shares", "All shares", "shares") + t("/admin/settings", "Settings &amp; branding");
  const st = await refreshAdminCounts();
  return { el: $("#admin"), st };
}
/** Tab counts come from the server's stats (every share, unfinished ones too), and refresh after changes. */
async function refreshAdminCounts() {
  const st = await api("GET", "/api/v1/admin/stats");
  $$("#atabs [data-count]").forEach((c) => (c.textContent = st[c.dataset.count]));
  return st;
}

async function adminOverview(app) {
  const { el, st } = await adminFrame(app, "/admin");
  const stat = (label, value, icon) => `<div class="card stat"><div><div class="label">${label}</div><div class="num">${h(value)}</div></div><span class="tile">${I(icon)}</span></div>`;
  el.innerHTML = `<div class="stats">${stat("Shares", st.shares, "share-2")}${stat("Files", st.files, "files")}${stat("Stored", size(st.bytes), "hard-drive")}${stat("Users", st.users, "users")}</div>
    <div class="card flush"><div class="card-head"><div class="heading"><h3>System</h3><p>How this server is set up. Change it under Settings &amp; branding.</p></div></div>
      <div class="kv-table table" style="--cols:192px minmax(0,1fr);border:0;border-radius:0;box-shadow:none">
        <div class="tr"><div class="td">${I("database")}Storage</div><div class="td wrap-any">${h(String(st.storage).replace(/\s+\/.*$/, ""))}
          ${/\s\//.test(st.storage) ? `<span class="mono small" title="${h(st.storage.replace(/^[^/]*/, ""))}">${h(st.storage.replace(/^[^/]*/, ""))}</span>` : ""}</div></div>
        <div class="tr"><div class="td">${I("folder")}Data folder</div><div class="td mono small wrap-any" title="${h(st.data_dir)}">${h(st.data_dir)}</div></div>
        <div class="tr"><div class="td">${I("globe")}Public address</div><div class="td mono small">${h(S.info["server.public_url"])}</div></div>
        <div class="tr"><div class="td">${I("info")}Version</div><div class="td">${h(st.version)}</div></div>
      </div></div>`;
}

async function adminUsers(app) {
  const { el } = await adminFrame(app, "/admin/users");
  el.innerHTML = `<div class="section-head"><div class="heading"><h2>Users</h2><p>Invite people and choose who is an administrator.</p></div>
      <button class="btn" id="adduser">${I("user-plus")}Add user</button></div>
    <div class="toolbar"><div class="input search">${I("search")}<input type="search" id="q" placeholder="Search name, username or email" aria-label="Search users"></div><span class="count-line" id="ucount"></span></div>
    <div id="list"><div class="loading">Loading…</div></div>`;
  $("#adduser").onclick = addUserDialog;
  await drawUsers();
}
function addUserDialog() {
  modal({
    title: "Add user", subtitle: "They can sign in with this username or email.",
    body: `<form id="uf" class="form" novalidate>
      ${inputField({ id: "u-dname", name: "display_name", label: "Full name", hint: "Shown to people they share with.", attrs: 'maxlength="100"' })}
      <div class="cols">${inputField({ id: "u-name", name: "username", label: "Username", attrs: 'required minlength="3"' })}
        ${inputField({ id: "u-mail", name: "email", label: "Email", type: "email", placeholder: "name@example.com", attrs: "required" })}</div>
      ${inputField({ id: "u-pw", name: "password", label: "Password", type: "password", icon: "lock", optional: "(leave empty to generate one)",
        hint: "At least 8 characters. A generated password is shown once after you add the user.", attrs: 'autocomplete="new-password"' })}
      <label class="check"><input type="checkbox" name="is_admin"><span class="text"><b style="font-weight:400">Administrator</b><span>Can manage users, every share and the server settings.</span></span></label>
      <button hidden></button></form>`,
    foot: `<button type="button" class="btn secondary" data-close>Cancel</button><button type="button" class="btn" id="uf-go">${I("user-plus")}Add user</button>`,
    mount: (m) => {
      const form = $("#uf", m.body);
      const submit = async () => {
        const f = Object.fromEntries(new FormData(form));
        $("#uf-go", m.el).disabled = true;
        try {
          const r = await api("POST", "/api/v1/admin/users", { username: f.username.trim(), display_name: f.display_name.trim(), email: f.email.trim(), password: f.password, is_admin: !!f.is_admin });
          toast("User added");
          drawUsers(r.user.id);
          refreshAdminCounts();
          const name = shownName(r.user);
          m.set({
            title: "User added", subtitle: "", sticky: !!r.password,
            body: `<p>${h(name)} can sign in as <b>${h(r.user.username)}</b>.</p>
              ${r.password ? `<div class="field"><span class="label">Generated password</span><div class="row nowrap"><div class="readout grow">${I("key-round")}<span class="value mono">${h(r.password)}</span></div>
                <button class="btn" data-copy="${h(r.password)}" data-copy-msg="Password copied">${I("copy")}Copy password</button></div></div>
                <div class="alert">${I("info")}<div class="text">${S.info.smtp_enabled
                  // Mail goes out in the background and a failure is only logged: don't claim it arrived.
                  ? `<b>Sending an invite to ${h(r.user.email)}.</b><span>If it doesn't arrive, give them this password yourself. It won't be shown again.</span>`
                  : `<b>Email is off, so give it to them yourself.</b><span>It won't be shown again.</span>`}</div></div>` : ""}`,
            foot: `<button type="button" class="btn secondary" data-close>Done</button>`,
          });
          bindCopy(m.body);
        } catch (err) {
          $("#uf-go", m.el).disabled = false;
          if (/user ?name/i.test(err.message)) setFieldError("u-name", err.message);
          else if (/email/i.test(err.message)) setFieldError("u-mail", err.message);
          else if (/password/i.test(err.message)) setFieldError("u-pw", err.message);
          else toast(err.message, "bad");
        }
      };
      $("#uf-go", m.el).onclick = submit;
      form.onsubmit = (e) => { e.preventDefault(); submit(); };
    },
  });
}
async function drawUsers(newId = "") {
  const { users } = await api("GET", "/api/v1/admin/users");
  const list = $("#list");
  if (!list) return;
  const admins = users.filter((u) => u.is_admin).length;
  $("#ucount").textContent = `${plural(users.length, "user")} · ${plural(admins, "administrator")}`;
  const draw = () => {
    const q = $("#q").value.toLowerCase();
    const shown = users.filter((u) => !q || [u.display_name, u.username, u.email].join(" ").toLowerCase().includes(q));
    list.innerHTML = `<div class="table" style="--cols:minmax(0,1fr) 196px 136px 48px" role="table" aria-label="Users">
      <div class="tr head" role="row"><div class="td">User</div><div class="td">Role</div><div class="td">Joined</div><div class="td"></div></div>
      ${shown.length ? shown.map((u) => {
        const me = u.id === S.me.id;
        return `<div class="tr" role="row"><div class="td c-name"><div class="namecell">${avatar(shownName(u))}<div class="text">
            <div class="title-row"><span class="title">${h(shownName(u))}</span>${me ? badge("You") : ""}${u.id === newId ? '<span class="new-pill">New</span>' : ""}</div><span class="meta">${h(u.username)} · ${h(u.email)}</span></div></div></div>
          <div class="td">${u.is_admin ? badge("Administrator", "accent", "shield-check") : '<span class="muted">Member</span>'}</div>
          <div class="td muted">${agoCap(u.created_at)}</div>
          <div class="td c-act"><div class="tactions">${me ? "" : moreBtn(`data-menu="${h(u.id)}" aria-label="Actions for ${h(shownName(u))}"`)}</div></div></div>`;
      }).join("") : `<div class="empty-row">No users match.</div>`}</div>`;
    $$("[data-menu]", list).forEach((b) => (b.onclick = () => userMenu(b, users.find((x) => x.id === b.dataset.menu))));
    regainFocus();
  };
  $("#q").oninput = draw;
  draw();
}
function userMenu(anchor, u) {
  const name = shownName(u);
  popMenu(anchor, [
    { label: u.is_admin ? "Remove administrator" : "Make administrator", icon: "shield", run: async () => {
      try { await api("PATCH", `/api/v1/admin/users/${encodeURIComponent(u.id)}`, { is_admin: !u.is_admin }); toast("User updated"); drawUsers(); refreshAdminCounts(); }
      catch (e) { toast(e.message, "bad"); }
    } },
    { label: "Set password…", icon: "key-round", run: () => modal({
      title: "Set password for " + name,
      body: `<form id="spf" class="form" novalidate>${inputField({ id: "sp", label: "New password", type: "password", icon: "lock", optional: "(at least 8 characters)", attrs: 'minlength="8" required autocomplete="new-password"' })}<button hidden></button></form>`,
      foot: `<button type="button" class="btn secondary" data-close>Cancel</button><button type="button" class="btn" id="sp-go">Save</button>`,
      mount: ({ el, body, close }) => {
        const save = async () => {
          try { await api("PATCH", `/api/v1/admin/users/${encodeURIComponent(u.id)}`, { password: $("#sp", body).value }); toast("Password set"); close(); }
          catch (err) { setFieldError("sp", err.message); }
        };
        $("#sp-go", el).onclick = save;
        $("#spf", body).onsubmit = (e) => { e.preventDefault(); save(); };
      },
    }) },
    "-",
    { label: "Delete…", icon: "trash-2", danger: true, run: () => confirmAction({
      title: `Delete ${name}?`,
      text: `${h(firstName(name))} and all their shares, upload links and API keys are deleted for good. This can't be undone.`,
      target: targetBox(avatar(name, "sm"), name, `${u.username} · ${u.email} · ${u.is_admin ? "Administrator" : "Member"}`),
      action: "Delete user",
      run: async () => { await api("DELETE", `/api/v1/admin/users/${encodeURIComponent(u.id)}`); toast("User and their shares deleted"); drawUsers(); refreshAdminCounts(); },
    }) },
  ]);
}

async function adminShares(app) {
  const { el } = await adminFrame(app, "/admin/shares");
  const { shares } = await api("GET", "/api/v1/shares/all");
  const total = shares.reduce((a, s) => a + s.size, 0);
  el.innerHTML = `<div class="section-head"><div class="heading"><h2>All shares</h2><p>Every share on this server, including unfinished and removed ones.</p></div></div>
    <div class="toolbar"><div class="input search">${I("search")}<input type="search" id="q" placeholder="Search title, file or person" aria-label="Search shares"></div>
      <span class="count-line">${shares.filter((s) => s.completed !== false).length} completed${shares.some((s) => s.completed === false) ? ` · ${shares.filter((s) => s.completed === false).length} unfinished` : ""} · ${size(total)} stored</span></div>
    <div id="list"></div>`;
  const reload = () => adminShares(app);
  const status = (s) => {
    const left = s.expires_at ? s.expires_at - now() : Infinity;
    const main = s.removed_reason ? badge("Removed", "danger", "shield-alert") : s.completed === false ? badge("Unfinished", "warning", "clock")
      : left <= 0 ? badge("Expired", "", "clock") : viewsUsedUp(s) ? badge("Used up", "warning", "eye-off")
      : left < 3 * 86400 ? badge("Expires " + inRel(s.expires_at), "warning", "clock") : badge("Active", "success", "circle-check");
    return main + (s.has_password ? badge("Password", "", "lock") : "");
  };
  const by = (s) => s.creator ? `<div class="namecell" style="gap:8px">${avatar(s.creator_name || s.creator, "sm")}<div class="text"><span>${h(s.creator_name || s.creator)}</span>
      ${s.created_via ? `<span class="meta caption">via ${h(s.created_via)}</span>` : ""}</div></div>`
    : s.received_by || s.sender ? `<div class="namecell" style="gap:8px"><span class="avatar sm" style="background:none;color:var(--text-muted)">${I("link")}</span><div class="text">
      <span class="small">${s.sender ? `Submitted as ${h(s.sender)}` : '<span class="muted">No name given</span>'}</span>${s.received_by ? `<span class="meta caption">via ${h(s.received_by)}'s upload link</span>` : ""}</div></div>`
    : `<span class="muted">Anonymous</span>`;
  const draw = () => {
    const q = $("#q").value.toLowerCase();
    const list = shares.filter((s) => !q || [shareTitle(s), s.id, s.creator, s.creator_name, s.sender, s.received_by, ...s.files.map((f) => f.name)].join(" ").toLowerCase().includes(q));
    $("#list").innerHTML = `<div class="table" style="--cols:minmax(0,1fr) 260px 72px 104px 200px 48px" role="table" aria-label="All shares">
      <div class="tr head" role="row"><div class="td">Share</div><div class="td">Shared by</div><div class="td r">Size</div><div class="td">Expires</div><div class="td">Status</div><div class="td"></div></div>
      ${list.length ? list.map((s) => `<div class="tr" role="row">
        <div class="td c-name"><div class="namecell">${shareIcon(s)}<div class="text"><a class="title" href="/s/${encodeURIComponent(s.id)}" data-link>${h(shareTitle(s))}</a>
          <span class="meta">${h(shareMeta(s))}</span></div></div></div>
        <div class="td">${by(s)}</div>
        <div class="td r">${size(s.size)}</div>
        <div class="td muted">${s.expires_at ? dateShort(s.expires_at) : "Never"}</div>
        <div class="td wrap">${status(s)}</div>
        <div class="td c-act"><div class="tactions">${moreBtn(`data-menu="${h(s.id)}"`)}</div></div></div>`).join("") : `<div class="empty-row">No shares match.</div>`}
      <div class="tfoot"><span>${list.length === shares.length ? `Showing all ${plural(shares.length, "share")}` : `Showing ${list.length} of ${plural(shares.length, "share")}`}</span></div></div>`;
    $$("[data-menu]", $("#list")).forEach((b) => (b.onclick = () => shareMenu(b, shares.find((s) => s.id === b.dataset.menu), reload, { admin: true })));
    regainFocus();
  };
  $("#q").oninput = draw;
  draw();
}

// ---------- settings

const SETTING_GROUPS = {
  Branding: { icon: "palette", note: "White-label: every web page, email, the MCP server name and the agent docs use these." },
  General: { icon: "globe", note: "" },
  Shares: { icon: "share-2", note: "" },
  Email: { icon: "mail", note: "" },
  Security: { icon: "shield", note: "" },
  Server: { icon: "server", note: "Start-up options. Set them in the config file or environment, then restart." },
  Storage: { icon: "hard-drive", note: "" },
};
const BYTE_SETTINGS = { "shares.max_size": ["MB", "GB"], "shares.chunk_size": ["KB", "MB"], "shares.text_preview_limit": ["KB", "MB"] };
const UNIT = { KB: 1e3, MB: 1e6, GB: 1e9 };
const DURATIONS = [["1h", "1 hour"], ["1d", "1 day"], ["7d", "1 week"], ["30d", "30 days"], ["3mo", "3 months"], ["1y", "1 year"]];
function bestUnit(bytes, units) {
  const n = Number(bytes) || 0;
  return [...units].reverse().find((u) => n >= UNIT[u] && Number.isInteger(Math.round((n / UNIT[u]) * 10) / 10)) || units[0];
}
function settingLabel(d) { return d.label.replace(/ \((bytes)\)$/, ""); }

function settingControl(d) {
  const id = "s-" + d.key.replace(/\./g, "-");
  const attrs = `id="${id}" data-key="${h(d.key)}" data-kind="${h(d.kind)}"`;
  if (BYTE_SETTINGS[d.key]) {
    const units = BYTE_SETTINGS[d.key], u = bestUnit(d.value, units);
    return `<div class="unit-input"><input ${attrs} data-unit-of="${id}" value="${h(String(Math.round((Number(d.value) / UNIT[u]) * 10) / 10))}" inputmode="decimal">
      <select data-unit="${id}" aria-label="Unit">${units.map((x) => `<option ${x === u ? "selected" : ""}>${x}</option>`).join("")}</select></div>`;
  }
  if (d.key === "shares.default_expiration" || d.key === "shares.max_expiration") {
    const opts = d.key === "shares.max_expiration" ? [["0", "No limit"], ...DURATIONS] : [...DURATIONS, ["never", "Never"]];
    if (!opts.some(([v]) => v === d.value)) opts.push([d.value, d.value]);
    return `<select ${attrs}>${opts.map(([v, l]) => `<option value="${h(v)}" ${v === d.value ? "selected" : ""}>${h(l)}</option>`).join("")}</select>`;
  }
  if (d.key === "smtp.security") {
    return `<select ${attrs}>${["starttls", "tls", "none"].map((v) => `<option ${v === d.value ? "selected" : ""}>${v}</option>`).join("")}</select>`;
  }
  switch (d.kind) {
    case "bool": return `<label class="switch"><input type="checkbox" role="switch" ${attrs} ${d.value === "true" ? "checked" : ""} aria-label="${h(settingLabel(d))}"><span class="state">${d.value === "true" ? "On" : "Off"}</span></label>`;
    case "longtext": return `<textarea ${attrs} rows="5">${h(d.value)}</textarea>`;
    case "secret": return `<div class="input">${I("lock")}<input type="password" ${attrs} autocomplete="new-password" placeholder="${d.is_set ? "•••••••• (unchanged)" : "Not set"}"></div>`;
    case "color": return `<input type="color" data-pair="${id}" value="${h(/^#[0-9a-f]{6}$/i.test(d.value) ? d.value : DEFAULT_ACCENT)}" aria-label="Pick colour"><input ${attrs} value="${h(d.value)}" maxlength="7" style="max-width:124px">`;
    case "number": return `<input ${attrs} value="${h(d.value)}" inputmode="numeric">`;
    default: return d.key === "server.public_url" ? `<div class="input">${I("globe")}<input ${attrs} value="${h(d.value)}"></div>` : `<input ${attrs} value="${h(d.value)}">`;
  }
}

async function adminSettings(app) {
  const { el } = await adminFrame(app, "/admin/settings");
  const data = await api("GET", "/api/v1/admin/settings");
  const list = data.settings;
  const byKey = Object.fromEntries(list.map((d) => [d.key, d]));
  const groups = [];
  for (const d of list) if (!groups.includes(d.group)) groups.push(d.group);
  const changes = {};
  const rowHtml = (d, extra = "") => `<div class="setting" data-row="${h(d.key)}" ${extra}>
      <div class="what"><label for="s-${h(d.key.replace(/\./g, "-"))}">${h(settingLabel(d))}<span class="unsaved" hidden>Unsaved</span></label>
        ${d.help ? `<div class="help">${h(d.help)}</div>` : ""}
        ${d.editable && d.overridden ? `<button type="button" class="reset" data-reset="${h(d.key)}">${I("rotate-cw")}Reset to default</button>` : ""}</div>
      <div class="ctl ${d.kind === "color" ? "" : ""}">${settingControl(d)}</div></div>`;
  const groupHtml = (g) => {
    const meta = SETTING_GROUPS[g] || { icon: "sliders-horizontal", note: "" };
    const items = list.filter((d) => d.group === g);
    const readOnly = items.every((d) => !d.editable);
    const note = g === "Storage" ? `Where file contents live. Now: ${data.storage}. Set in the config file or environment, then restart.` : meta.note;
    const head = `<div class="card-head"><span class="tile">${I(meta.icon)}</span><div class="heading"><h3>${h(g)}</h3>${note ? `<p>${h(note)}</p>` : ""}</div>
      ${readOnly ? badge("Read-only", "", "lock") : ""}</div>`;
    if (readOnly) {
      return `<div class="card settings-group">${head}<div class="table ro-table" style="border:0;border-radius:0;box-shadow:none">
        <div class="tr head"><div class="td">Setting</div><div class="td">Value</div><div class="td">Set with</div></div>
        ${items.map((d) => {
          const shown = d.kind === "secret" ? (d.is_set ? "••••••••" : "(not set)") : d.value || "(default)";
          return `<div class="tr"><div class="td col"><b>${h(settingLabel(d))}</b><span>${h(d.help)}</span></div><div class="td mono small wrap-any" title="${h(shown)}">${h(shown)}</div>
            <div class="td"><span class="env" title="${h(d.env)}">${h(d.env)}</span></div></div>`;
        }).join("")}</div></div>`;
    }
    let rows;
    if (g === "Email") {
      const smtp = items.filter((d) => d.key.startsWith("smtp.") && d.key !== "smtp.enabled"), msgs = items.filter((d) => d.key.startsWith("email."));
      rows = (byKey["smtp.enabled"] ? rowHtml(byKey["smtp.enabled"]) : "") +
        `<div class="subsection"><span class="overline">SMTP server</span><span data-off-note>Turn on “Send email” to edit these.</span></div>` +
        smtp.map((d) => rowHtml(d, "data-smtp")).join("") +
        `<div class="setting" data-smtp><div class="what"><label for="test-to">Send a test email</label><div class="help">Save your SMTP settings first.</div></div>
          <div class="ctl"><div class="input grow">${I("mail")}<input id="test-to" type="email" placeholder="you@example.com" aria-label="Test email address"></div>
          <button type="button" class="btn secondary" id="test-send">${I("send")}Send test</button></div></div>` +
        `<div class="subsection"><span class="overline">Messages</span><span data-off-note>Turn on “Send email” to edit these.</span></div>` +
        msgs.map((d) => rowHtml(d, "data-smtp")).join("");
    } else rows = items.map((d) => rowHtml(d)).join("");
    const preview = g === "Branding" ? `<div style="padding:16px 24px 0" class="small"><b>Live preview</b> <span class="muted">Shows unsaved changes. Nothing changes for others until you save.</span></div>
      <div style="padding-top:10px"><div class="brand-preview" id="preview" aria-label="Brand preview"></div></div>
      <div class="preview-controls" id="pv-controls"></div><div class="divider"></div>` : "";
    return `<div class="card settings-group">${head}${preview}${rows}</div>`;
  };
  el.innerHTML = `<div class="section-head"><div class="heading"><h2>Settings &amp; branding</h2><p>Changes apply to everyone immediately after saving.</p></div></div>
    ${groups.map(groupHtml).join("")}
    <div class="savebar" id="savebar" hidden><span class="n" id="savebar-n"></span><span class="which" id="savebar-which"></span>
      <button type="button" class="btn secondary sm" id="discard">Discard</button><button type="button" class="btn sm" id="save">${I("check")}Save changes</button></div>`;

  const current = (key) => {
    if (key in changes) return changes[key] === null ? (byKey[key] || {}).default : changes[key];
    return (byKey[key] || {}).value;
  };
  const readValue = (input) => {
    if (input.type === "checkbox") return String(input.checked);
    if (input.dataset.unitOf) {
      const sel = $(`[data-unit="${input.dataset.unitOf}"]`);
      const n = Number(input.value);
      return Number.isFinite(n) && input.value.trim() !== "" ? String(Math.round(n * UNIT[sel.value])) : input.value;
    }
    return input.value;
  };
  const accentNote = () => {
    const a = current("brand.accent") || DEFAULT_ACCENT;
    if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(a)) return "";
    const p = brandPalette(a);
    const parts = [];
    if (p.onPrimary !== "#FFFFFF") parts.push(`White text on this colour is ${p.whiteRatio.toFixed(1)}:1, so buttons use dark text (${p.onPrimary}).`);
    if (p.surfaceRatio < 3) parts.push(`It's also below 3:1 on white, so toggles, checkboxes, focus rings and links use a darker shade (${p.lightControl}).`);
    return parts.length ? `<div class="alert" style="margin-top:4px">${I("info")}<div class="text"><b>${h(S.info["brand.name"])} adjusts this colour where it's too light</b><span>${h(parts.join(" "))}</span></div></div>` : "";
  };
  const drawPreview = () => {
    const pv = $("#preview");
    if (!pv) return;
    const a = current("brand.accent") || DEFAULT_ACCENT;
    const p = brandPalette(a);
    const name = current("brand.name") || "", letters = logoLetters(current("brand.logo_text"), name);
    pv.style.cssText = varsCss(darkScheme() ? p.dark : p.light);
    pv.innerHTML = `<div class="pv-bar">${markHtml(letters)}<span>${h(name)}</span><span class="sp"></span>
        <span class="pv-nav">${I("book-open")}Agent docs <span class="btn on-chrome sm">Sign in</span> Sign up</span></div>
      <div class="pv-home">${markHtml(letters, "lg")}<h3>${h(name)}</h3><div class="muted">${h(current("brand.tagline") || "")}</div>
        <div class="pv-drop"><span class="tile sm">${I("cloud-upload")}</span><b>Drop files here to share them</b>
          <span class="muted small">or choose them from your computer</span><span class="btn secondary sm">${I("folder")}Choose files</span></div>
        <ul class="pv-features">${[["clock", "Links that expire"], ["lock", "Passwords & view limits"], ["inbox", "Upload links"], ["bot", "Built for agents"]]
          .map(([ic, t]) => `<li><span class="tile sm">${I(ic)}</span><b>${h(t)}</b></li>`).join("")}</ul></div>
      ${current("brand.footer") || current("brand.support_url") ? `<div class="pv-foot">${[current("brand.footer") ? h(current("brand.footer")) : "", current("brand.support_url") ? '<span class="link">Help &amp; legal</span>' : ""].filter(Boolean).join(" · ")}</div>` : ""}`;
    const c = $("#pv-controls");
    c.style.cssText = pv.style.cssText;
    c.innerHTML = `<span>${p.surfaceRatio < 3 ? "Controls use the darker shade" : "Controls"}</span>
      <label class="switch"><input type="checkbox" checked tabindex="-1" aria-hidden="true"><span class="state">Notify me</span></label>
      <label class="check"><input type="checkbox" checked tabindex="-1" aria-hidden="true"><span>Remember me</span></label>
      <span class="swatch"><i></i>${h(darkScheme() ? (p.dark["--control"]) : p.lightControl)}</span>`;
    const row = $('[data-row="brand.accent"] .what');
    if (row) {
      let n = $(".accent-note", row);
      if (!n) { n = document.createElement("div"); n.className = "accent-note"; row.appendChild(n); }
      setHTML(n, accentNote());
    }
  };
  const drawState = () => {
    const keys = Object.keys(changes), n = keys.length;
    $("#savebar").hidden = !n;
    $("#savebar-n").textContent = `${n} unsaved change${n === 1 ? "" : "s"}`;
    $("#savebar-which").textContent = keys.map((k) => settingLabel(byKey[k])).join(", ");
    $$(".setting[data-row]").forEach((row) => { const u = $(".unsaved", row); if (u) u.hidden = !(row.dataset.row in changes); });
    const smtpOn = current("smtp.enabled") === "true";
    $$("[data-smtp]").forEach((row) => { row.classList.toggle("off", !smtpOn); $$("input, select, textarea, button", row).forEach((x) => (x.disabled = !smtpOn)); });
    $$("[data-off-note]").forEach((x) => (x.hidden = smtpOn));
    drawPreview();
  };
  const track = (input) => {
    const key = input.dataset.key, d = byKey[key];
    const v = readValue(input);
    if (input.type === "checkbox") input.nextElementSibling.textContent = input.checked ? "On" : "Off";
    if (d.kind === "secret" && v === "") delete changes[key];
    else if (v === d.value) delete changes[key];
    else changes[key] = v;
    if (d.kind === "color") { const pick = $(`[data-pair="${input.id}"]`); if (pick && /^#[0-9a-f]{6}$/i.test(v)) pick.value = v; }
  };
  $$("[data-key]", el).forEach((input) => {
    const handler = () => { track(input); drawState(); };
    input.addEventListener("input", handler);
    input.addEventListener("change", handler);
  });
  $$("[data-unit]", el).forEach((sel) => sel.addEventListener("change", () => { track($("#" + sel.dataset.unit)); drawState(); }));
  $$("[data-pair]", el).forEach((pick) => pick.addEventListener("input", () => {
    const t = $("#" + pick.dataset.pair); t.value = pick.value.toUpperCase(); t.dispatchEvent(new Event("input"));
  }));
  $$("[data-reset]", el).forEach((b) => (b.onclick = () => { changes[b.dataset.reset] = null; drawState(); toast("Will reset when you save", "info"); }));
  $("#discard").onclick = () => adminSettings(app);
  // Pick up fields edited without an input event (autofill), but only edited ones: a byte value is
  // rounded for display, and writing it back unchanged would alter it.
  const edited = (x) => !x ? false : x.type === "checkbox" ? x.checked !== x.defaultChecked
    : x.tagName === "SELECT" ? [...x.options].some((o) => o.selected !== o.defaultSelected) : x.value !== x.defaultValue;
  const collect = () => $$("[data-key]", el).forEach((input) => {
    if (changes[input.dataset.key] !== null && (edited(input) || edited($(`[data-unit="${input.id}"]`, el)))) track(input);
  });
  // Message templates grow with their text instead of scrolling in a small box.
  const grow = (t) => { t.style.height = "auto"; t.style.height = t.scrollHeight + 2 + "px"; };
  $$("textarea[data-key]", el).forEach((t) => { grow(t); t.addEventListener("input", () => grow(t)); });
  $("#save").onclick = async () => {
    collect();
    if (!Object.keys(changes).length) return toast("Nothing changed", "info");
    $("#save").disabled = true;
    try {
      await api("PATCH", "/api/v1/admin/settings", changes);
      await refreshInfo();
      nav();
      toast("Settings saved. They're live now.");
      adminSettings(app);
    } catch (e) { toast(e.message, "bad"); $("#save").disabled = false; }
  };
  const ts = $("#test-send");
  if (ts) ts.onclick = async () => {
    const to = $("#test-to").value.trim();
    if (!to) return toast("Enter an address", "bad");
    ts.disabled = true;
    try { await api("POST", "/api/v1/admin/test-email", { to }); toast("Test email sent"); }
    catch (e) { toast(e.message, "bad"); }
    ts.disabled = false;
  };
  drawState();
}

// ------------------------------------------------------------------ start

(async function start() {
  $("#menu").onclick = () => {
    const open = document.body.classList.toggle("menu-open");
    $("#menu").setAttribute("aria-expanded", String(open));
    nav();
  };
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && document.body.classList.contains("menu-open")) { closeMobileMenu(); nav(); } });
  // File-type tiles: show a thumbnail once it has loaded; keep the type label when it can't.
  document.addEventListener("load", (e) => { if (e.target.matches && e.target.matches(".file-icon img")) e.target.parentNode.classList.add("has-img"); }, true);
  document.addEventListener("error", (e) => { if (e.target.matches && e.target.matches(".file-icon img")) e.target.remove(); }, true);
  document.addEventListener("click", (e) => {
    // composedPath is fixed at dispatch: the menu button's icon may already have been replaced.
    const inside = e.composedPath().some((el) => el.id === "mobile-menu" || el.id === "menu");
    if (document.body.classList.contains("menu-open") && !inside) { closeMobileMenu(); nav(); }
  });
  try {
    await refreshInfo();
    if (S.token) {
      try { S.me = (await api("GET", "/api/v1/me")).user; } catch { signOutLocal(); }
    }
    await countNewReceived();
  } catch (e) {
    $("#app").innerHTML = `<div class="page narrow"><div class="card status-card"><div class="status-badge danger">${I("circle-alert")}</div>
      <h2>Can't reach the server</h2><p class="muted">${h(e.message)}</p></div></div>`;
    return;
  }
  render();
})();
