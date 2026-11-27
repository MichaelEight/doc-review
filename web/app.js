import { parseMarkdown, parsePlain } from "./markdown.js";
import { renderTree, selectionToSource, pointToSource, caretAt, buildBackdrop } from "./view.js";
import { rulesFor, ruleRanges, styleCss, matchesScope } from "./display.js";
import { RECIPES, findRecipe, fillPrompt, scopeGlobs } from "./recipes.js";
import { outlineOf, headingAt } from "./outline.js";
import { makeAnchor, resolveAnchor, lineOf } from "./anchor.js";
import { offsetMapper, mapRange } from "./remap.js";
import { diffLines, diffWords, acceptHunk, revertHunk, splitLines } from "./diff.js";
import { shortcut, command } from "./format.js";
import { COMMANDS, ACTION_LABEL, findCommand, parseCommand } from "./commands.js";
import { renderPdf, pageAt, toPdf, rangeRects, paintMarks, marksAt } from "./pdfview.js";
import { matchInSource, pointInSource, mainCluster } from "./pdfmatch.js";
import { BRIEF_PRESETS, briefLabel } from "./briefs.js";
import { commentOrder, jumpTarget, nextOpen } from "./commentnav.js";
import { groupCards, placeCards, activeTop } from "./cardlayout.js";

// ---------- basics ----------

const qs = new URLSearchParams(location.search);
const WS = qs.get("ws");
const TOKEN = qs.get("t");
const $ = (id) => document.getElementById(id);
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "html") e.innerHTML = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
  return e;
};
// replaceChildren is the raw DOM call, which turns a null child into the text "null". Use this
// wherever a child is conditional.
const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const ICON = {
  // Both stars together are centred on the 24px box, so the glyph sits in the middle of round avatars.
  spark: '<svg viewBox="0 0 24 24"><path d="M10.5 3.5l1.8 5.2 5.2 1.8-5.2 1.8-1.8 5.2-1.8-5.2-5.2-1.8 5.2-1.8z"/><path d="M18 15.2l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>',
  expand: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  undo: '<svg viewBox="0 0 24 24"><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>',
  reopen: '<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
  caret: '<svg viewBox="0 0 24 24"><path d="M9.5 5.5l6.5 6.5-6.5 6.5"/></svg>',
  file: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
  quote: '<svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h11M4 17h7"/></svg>',
  heart: '<svg viewBox="0 0 24 24"><path d="M12 20.8l-1.2-1.1C5.9 15.3 3 12.6 3 9.1 3 6.4 5.1 4.3 7.8 4.3c1.7 0 3.3.8 4.2 2.1.9-1.3 2.5-2.1 4.2-2.1 2.7 0 4.8 2.1 4.8 4.8 0 3.5-2.9 6.2-7.8 10.6L12 20.8z"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><path d="M9 3h6l-1 6 4 4H6l4-4zM12 13v8"/></svg>',
  dots: '<svg viewBox="0 0 24 24"><path d="M6 12h.01M12 12h.01M18 12h.01" stroke-width="3"/></svg>',
  tab: '<svg viewBox="0 0 24 24"><path d="M3 8h18v11H3zM3 8V5h7l2 3"/></svg>',
};

async function api(method, path, body) {
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetch(`${path}${sep}ws=${WS}`, {
    method,
    headers: { "content-type": "application/json", "x-token": TOKEN },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || res.statusText);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}
const rawUrl = (p) => `/api/raw?ws=${WS}&t=${TOKEN}&path=${encodeURIComponent(p)}`;

// Image paths in a document are relative to that document, not to the workspace root.
function relToFile(p) {
  if (p.startsWith("/")) return p.slice(1);
  const out = (S.file || "").split("/").slice(0, -1);
  for (const part of p.split("/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return out.join("/");
}

const store = {
  get(k, d) {
    try {
      return JSON.parse(localStorage.getItem("docreview:" + k)) ?? d;
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem("docreview:" + k, JSON.stringify(v));
    } catch {}
  },
};

// ---------- state ----------

const S = {
  files: [], threads: [], tags: {}, styles: [], baselines: new Set(), latex: false,
  stylePanelShut: store.get("stylePanelShut", false),
  aiWorking: false, agentWaiting: false, pending: 0,
  file: null, kind: "md", text: "", hash: null, baseline: null,
  mode: "read", active: null, draft: null, live: new Map(),
  dirty: false, saveTimer: null, undo: [], replyDrafts: new Map(),
  showResolved: store.get("showResolved", true),
  collapsed: new Set(store.get("collapsedDirs:" + WS, [])),
  // Open tabs, in strip order, and per-file pin / favourite / colour mark. Both live in this
  // browser only: they are how one reviewer finds their way around, not part of the review.
  tabs: store.get("tabs:" + WS, []),
  flags: store.get("fileFlags:" + WS, {}),
  favOnly: store.get("favOnly:" + WS, false),
  brief: null, briefPresets: [],
  wsName: "",
  chip: null,
};

const kindOf = (p) => (/\.(md|markdown)$/i.test(p) ? "md" : /\.(tex|bib)$/i.test(p) ? "tex" : "txt");
const fileThreads = () => S.threads.filter((t) => t.file === S.file);
const visibleThreads = () => fileThreads().filter((t) => S.showResolved || t.status !== "resolved" || t.id === S.active);
const hasChanges = () => S.baseline != null && S.baseline !== S.text;
const editLocked = () => S.aiWorking || hasChanges();

function threadKind(t) {
  if (t.status === "resolved") return "resolved";
  const last = t.messages[t.messages.length - 1];
  if (last?.author === "ai" && last.kind === "question") return "question";
  return t.author === "ai" ? "ai" : "user";
}

function rangesForRender() {
  const out = [];
  for (const t of visibleThreads()) {
    const r = S.live.get(t.id);
    if (r) out.push({ id: t.id, start: r.start, end: r.end, kind: threadKind(t) });
  }
  if (S.draft) out.push({ id: "draft", start: S.draft.start, end: S.draft.end, kind: "draft" });
  return out;
}

// Display-rule marks for the open file. Running every rule over the whole text on each render
// would be wasteful, so the result is kept until the text or the rules change.
let markCache = { text: null, rules: null, marks: [] };

function marksForRender() {
  const rules = S.file ? rulesFor(S.styles, S.file) : [];
  if (!rules.length) return [];
  const key = JSON.stringify(rules);
  if (markCache.text === S.text && markCache.rules === key) return markCache.marks;
  markCache = { text: S.text, rules: key, marks: ruleRanges(S.text, rules) };
  return markCache.marks;
}

function resolveAll(keepLive = false) {
  const next = new Map();
  for (const t of fileThreads()) {
    if (keepLive && S.live.has(t.id)) next.set(t.id, S.live.get(t.id));
    else {
      const r = resolveAnchor(S.text, t.anchor);
      if (r) next.set(t.id, { start: r.start, end: r.end });
    }
  }
  S.live = next;
}

// ---------- boot ----------

async function boot() {
  if (!WS || !TOKEN) {
    document.body.innerHTML = '<div class="empty"><h2>Missing workspace</h2><p>Open this page through the link the AI gave you (review_open).</p></div>';
    return;
  }
  document.body.classList.add("no-file", "mode-read");
  $("sidebar").classList.toggle("hidden", store.get("sidebarHidden", false));
  $("showResolved").checked = S.showResolved;
  await refreshState();
  connectEvents();
  const want = qs.get("file") || store.get("lastFile:" + WS, null) || S.tabs[0];
  const first = S.files.find((f) => f.path === want && f.editable) || S.files.find((f) => f.editable && /readme/i.test(f.path)) || S.files.find((f) => f.editable);
  if (first) await openFile(first.path);
  wire();
  // KaTeX loads deferred; re-render math once it is there.
  if (!window.katex) window.addEventListener("load", () => S.mode === "read" && renderView());
}

async function refreshState() {
  const st = await api("GET", "/api/state");
  S.files = st.files;
  S.threads = st.threads;
  S.tags = st.tags;
  S.styles = st.styles || [];
  S.brief = st.brief || null;
  S.briefPresets = st.briefPresets || [];
  S.baselines = new Set(st.baselines);
  S.latex = st.latex;
  S.synctex = st.synctex;
  S.wsName = st.name;
  $("wsName").textContent = st.name;
  document.title = `${st.name} · Doc Review`;
  setStatus(st);
  renderSidebar();
  renderTabs();
  renderBrief();
  renderCommentNav();
}

let refreshTimer = null;
function scheduleRefresh(then) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    await refreshState().catch(() => {});
    if (S.file) {
      resolveAll(S.dirty);
      renderView();
    }
    const open = modalId && S.threads.find((t) => t.id === modalId);
    if (open) fillModal(open);
    else if (modalId) closeModal(true);
    then?.();
  }, 60);
}

function connectEvents() {
  const es = new EventSource(`/api/events?ws=${WS}&t=${TOKEN}`);
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    if (ev.type === "status") setStatus(ev);
    else if (ev.type === "threads" || ev.type === "files") scheduleRefresh();
    else if (ev.type === "file") {
      if (ev.path === S.file && !S.dirty) reloadFile();
      scheduleRefresh();
    } else if (ev.type === "round_start") {
      toast(`AI picked up ${ev.threads} comment${ev.threads === 1 ? "" : "s"}`);
    } else if (ev.type === "round_end") {
      scheduleRefresh(async () => {
        if (S.file) await reloadFile();
        const changed = [...S.baselines];
        const text = ev.summary ? `AI finished: ${ev.summary}` : "AI finished";
        if (changed.length) {
          toast(text, {
            action: "Review changes",
            onAction: async () => {
              if (!changed.includes(S.file)) await openFile(changed[0]);
              setMode("changes");
            },
            ms: 9000,
          });
        } else toast(text);
      });
    }
  };
  es.onerror = () => setStatus({ offline: true });
  es.onopen = () => scheduleRefresh();
}

function setStatus(st) {
  const pill = $("agentPill");
  if (!pill.dataset.wired) {
    pill.dataset.wired = "1";
    pill.style.cursor = "pointer";
    // Standalone app: the pill is the way to the AI settings, and to stopping a running round.
    pill.addEventListener("click", async () => {
      if (S.aiWorking && S.builtinAi) {
        if (confirm("Stop the AI?")) await api("POST", "/api/ai/stop");
      } else if (S.standalone) window.open(`/static/settings.html?t=${encodeURIComponent(TOKEN)}&ws=${WS}`, "_blank");
    });
  }
  S.standalone = !!st.standalone;
  pill.className = "agent-pill";
  // Four states, from the server's point of view:
  //   editing    the AI received your comments and has not finished the round
  //   listening  the AI is blocked in review_wait; Send delivers instantly
  //   away       an AI session opened this folder but is not waiting right now (busy, or talking in chat)
  //   no AI      page started with --serve; comments queue in .doc-review/ until an AI opens the folder
  const [cls, label, tip] = st.offline ? ["", "Server offline", "Lost the connection to the doc-review server."]
    : st.aiWorking ? ["working", "AI editing", "The AI is working on the comments you sent. Editing is paused until it finishes."]
    : st.agentWaiting ? ["listening", "AI listening", "The AI is waiting. Send to AI delivers your comments right away."]
    : st.agentAttached ? ["away", "AI away", "An AI session has this folder open but is not waiting for comments right now. Anything you send is queued and delivered when it listens again."]
    : st.standalone ? ["", "AI not set up", "Click to connect an AI in settings. Until then, comments are saved and wait."]
    : ["", "No AI session", "This page was opened without an AI. Comments you send are saved in the folder and delivered when an AI opens it with doc-review."];
  if (cls) pill.classList.add(cls);
  pill.querySelector("span").textContent = label;
  pill.title = tip;
  if (st.offline) return;
  const wasWorking = S.aiWorking;
  S.aiWorking = !!st.aiWorking;
  S.agentWaiting = !!st.agentWaiting;
  S.builtinAi = !!st.builtinAi;
  S.pending = st.pending ?? 0;
  $("sendCount").textContent = S.pending ? String(S.pending) : "";
  $("sendBtn").disabled = !S.pending;
  $("workBanner").classList.toggle("on", S.aiWorking);
  if (wasWorking !== S.aiWorking) updateLock();
}

// ---------- sidebar ----------

const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

// Editable files grouped by their folder, in the order the server walked them.
function fileGroups(files) {
  const groups = new Map();
  for (const f of files) {
    const d = dirOf(f.path);
    if (!groups.has(d)) groups.set(d, []);
    groups.get(d).push(f);
  }
  return groups;
}

const allDirs = () => [...fileGroups(S.files.filter((f) => f.editable)).keys()];

function setCollapsed(dirs) {
  S.collapsed = new Set(dirs);
  store.set("collapsedDirs:" + WS, [...S.collapsed]);
  renderSidebar();
}

function toggleDir(d) {
  const next = new Set(S.collapsed);
  next.has(d) ? next.delete(d) : next.add(d);
  setCollapsed(next);
}

// The file list is rebuilt on every refresh, which would throw the scroll back to the top. Keep
// where the user was, and across a reload too: with a few thousand files, hunting for the open one
// again is the whole morning.
const sideScrollKey = `docreview:side:${WS}`;
// Set until the first render has applied it, null afterwards.
let sideScrollPending = Number(sessionStorage.getItem(sideScrollKey)) || null;

function revealActiveFile() {
  const list = $("fileList");
  const on = list.querySelector(".file-item.on");
  if (!on) return;
  // Measured against the list's box, not offsetTop: the list is not the items' offsetParent.
  const box = list.getBoundingClientRect();
  const r = on.getBoundingClientRect();
  if (r.top >= box.top && r.bottom <= box.bottom) return;
  list.scrollTop += r.top - box.top - (box.height - r.height) / 2;
}

// Colour marks, in menu order. The name is the CSS class suffix.
const MARKS = ["yellow", "green", "blue", "red", "purple"];
const flagOf = (p) => S.flags[p] || {};

function setFlag(path, key, value) {
  const f = { ...flagOf(path), [key]: value };
  if (!value) delete f[key];
  if (Object.keys(f).length) S.flags[path] = f;
  else delete S.flags[path];
  store.set("fileFlags:" + WS, S.flags);
  renderSidebar();
  renderTabs();
}

// A small icon toggle inside a file row. The row is a button itself, so these are spans that stop
// the click from opening the file.
function rowAction(icon, title, on, run) {
  return h("span", {
    class: "fa" + (on ? " set" : ""), role: "button", title, html: icon,
    onclick: (e) => (e.stopPropagation(), run()),
  });
}

function fileRow(f, label, counts) {
  const n = counts.get(f.path);
  const fl = flagOf(f.path);
  return h("button", {
    class: "file-item" + (f.path === S.file ? " on" : "") + (S.tabs.includes(f.path) ? " tabbed" : "") + (fl.mark ? " mk-" + fl.mark : "") + (fl.pin ? " pinned" : ""),
    title: f.path + "\nRight-click for pin, favourite and colour",
    "data-path": f.path,
    onclick: () => openFile(f.path),
    oncontextmenu: (e) => (e.preventDefault(), fileMenu(f.path, e)),
  },
    h("span", { class: "ext" }, f.ext.slice(1, 4)),
    label,
    S.baselines.has(f.path) ? h("span", { class: "chg", title: "AI changes to review" }) : null,
    n ? h("span", { class: "badge" }, String(n)) : null,
    h("span", { class: "fas" },
      rowAction(ICON.heart, fl.fav ? "Remove from favourites" : "Add to favourites", fl.fav, () => setFlag(f.path, "fav", !fl.fav)),
      rowAction(ICON.pin, fl.pin ? "Unpin" : "Pin to the top", fl.pin, () => setFlag(f.path, "pin", !fl.pin)),
      rowAction(ICON.dots, "More: colour mark, open in a tab", false, () => fileMenu(f.path))));
}

function renderSidebar({ reveal = false } = {}) {
  const filter = $("fileFilter").value.trim().toLowerCase();
  const list = $("fileList");
  const keepScroll = sideScrollPending ?? list.scrollTop;
  const counts = new Map();
  for (const t of S.threads) if (t.status === "open") counts.set(t.file, (counts.get(t.file) || 0) + 1);
  const all = S.files.filter((f) => f.editable);
  const files = all.filter((f) => (!filter || f.path.toLowerCase().includes(filter)) && (!S.favOnly || flagOf(f.path).fav));
  const nm = (p, d) => h("span", { class: "nm" }, p.slice(d ? d.length + 1 : 0));
  const kids = [];
  // Pinned files leave their folder and sit above every folder, whatever is collapsed.
  const pinned = files.filter((f) => flagOf(f.path).pin);
  if (pinned.length) {
    kids.push(h("div", { class: "file-dir pinned-head" }, h("span", { class: "caret", html: ICON.pin }), h("span", { class: "dir-nm" }, "Pinned"), h("span", { class: "n" }, String(pinned.length))));
    for (const f of pinned) {
      const d = dirOf(f.path);
      kids.push(fileRow(f, h("span", { class: "nm" }, d ? h("span", { class: "nm-dir" }, d + "/") : null, f.path.slice(d ? d.length + 1 : 0)), counts));
    }
  }
  const groups = fileGroups(files.filter((f) => !flagOf(f.path).pin));
  for (const [d, items] of groups) {
    // While filtering, show what matched; the collapsed state is for the full list.
    const open = !!filter || S.favOnly || !S.collapsed.has(d);
    const comments = items.reduce((n, f) => n + (counts.get(f.path) || 0), 0);
    const changed = items.some((f) => S.baselines.has(f.path));
    kids.push(h("button", {
      class: "file-dir" + (open ? " open" : ""), "aria-expanded": String(open),
      title: `${open ? "Collapse" : "Expand"} ${d || "the workspace root"}`,
      onclick: () => toggleDir(d),
    },
      h("span", { class: "caret", html: ICON.caret }),
      h("span", { class: "dir-nm" }, d || S.wsName || "Files"),
      !open && changed ? h("span", { class: "chg", title: "AI changes to review" }) : null,
      comments ? h("span", { class: "badge" }, String(comments)) : null,
      h("span", { class: "n" }, String(items.length))));
    if (!open) continue;
    for (const f of items) kids.push(fileRow(f, nm(f.path, d), counts));
  }
  if (!files.length) kids.push(h("div", { class: "file-none" }, S.favOnly ? "No favourites yet. Use the heart on a file to add it." : filter ? "No match" : "No .md / .txt / .tex files"));
  list.replaceChildren(...kids);
  const plural = (n) => `${n} file${n === 1 ? "" : "s"}`;
  $("fileCount").textContent = filter || S.favOnly ? `${files.length} of ${plural(all.length)}` : plural(all.length);
  $("favOnly").classList.toggle("on", S.favOnly);
  $("favOnly").setAttribute("aria-pressed", String(S.favOnly));
  // Before the scrolling: the rule panel takes height off the list.
  renderStylePanel();
  list.scrollTop = keepScroll;
  // On the first render, and whenever the open file changes, make sure it is actually on screen.
  if (reveal || sideScrollPending != null) revealActiveFile();
  sideScrollPending = null;
}

// ---------- file menu ----------

const ctx = $("ctx");

// Right-click (or the ⋯ button) on a file: pin, favourite, colour mark, tabs. Without a mouse event
// the menu opens under the row.
function fileMenu(path, e) {
  const fl = flagOf(path);
  const tabbed = S.tabs.includes(path);
  const item = (icon, label, run) => h("button", { class: "ctx-item", role: "menuitem", onclick: () => (closeCtx(), run()) },
    h("span", { class: "ctx-ic", html: icon }), label);
  fill(ctx,
    item(ICON.heart, fl.fav ? "Remove from favourites" : "Add to favourites", () => setFlag(path, "fav", !fl.fav)),
    item(ICON.pin, fl.pin ? "Unpin" : "Pin to the top", () => setFlag(path, "pin", !fl.pin)),
    h("div", { class: "ctx-sep" }),
    h("div", { class: "ctx-label" }, "Colour mark"),
    h("div", { class: "ctx-marks" },
      MARKS.map((m) => h("button", {
        class: "sw mk-" + m + (fl.mark === m ? " on" : ""), title: m[0].toUpperCase() + m.slice(1), "aria-label": "Mark " + m,
        onclick: () => (closeCtx(), setFlag(path, "mark", fl.mark === m ? null : m)),
      })),
      fl.mark ? h("button", { class: "sw none", title: "No mark", html: ICON.x, onclick: () => (closeCtx(), setFlag(path, "mark", null)) }) : null),
    h("div", { class: "ctx-sep" }),
    tabbed ? item(ICON.x, "Close tab", () => closeTab(path)) : item(ICON.tab, "Open in a new tab", () => openFile(path)));
  ctx.classList.add("on");
  const row = $("fileList").querySelector(`[data-path="${CSS.escape(path)}"]`);
  const rr = row?.getBoundingClientRect();
  let x = e?.clientX || (rr ? rr.right - 30 : 100);
  let y = e?.clientY || (rr ? rr.bottom + 4 : 100);
  const box = ctx.getBoundingClientRect();
  x = Math.min(x, window.innerWidth - box.width - 8);
  if (y + box.height > window.innerHeight - 8) y = Math.max(8, y - box.height - (e?.clientY ? 0 : (rr?.height || 0) + 8));
  ctx.style.left = x + "px";
  ctx.style.top = y + "px";
  ctx.querySelector("button")?.focus();
}

function closeCtx() {
  ctx.classList.remove("on");
}

// ---------- tabs ----------

const saveTabs = () => store.set("tabs:" + WS, S.tabs);
const baseName = (p) => p.slice(p.lastIndexOf("/") + 1);

function renderTabs() {
  // A tab whose file was deleted or renamed underneath us goes away quietly.
  const known = new Set(S.files.filter((f) => f.editable).map((f) => f.path));
  if (S.files.length && S.tabs.some((p) => !known.has(p))) {
    S.tabs = S.tabs.filter((p) => known.has(p));
    saveTabs();
  }
  const counts = new Map();
  for (const t of S.threads) if (t.status === "open") counts.set(t.file, (counts.get(t.file) || 0) + 1);
  // The same name in two folders needs its folder to be told apart.
  const names = new Map();
  for (const p of S.tabs) names.set(baseName(p), (names.get(baseName(p)) || 0) + 1);
  const strip = $("tabs");
  fill(strip, S.tabs.map((p, i) => {
    const fl = flagOf(p);
    const d = dirOf(p);
    return h("div", {
      class: "tab" + (p === S.file ? " on" : "") + (fl.mark ? " mk-" + fl.mark : "") + (fl.pin ? " pinned" : ""),
      role: "tab", "aria-selected": String(p === S.file), tabindex: "0", draggable: "true",
      title: p + (i < 9 ? `  (⌥${i + 1})` : ""), "data-path": p,
      onclick: () => p !== S.file && openFile(p),
      onauxclick: (e) => e.button === 1 && (e.preventDefault(), closeTab(p)),
      onkeydown: (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), openFile(p)),
      oncontextmenu: (e) => (e.preventDefault(), fileMenu(p, e)),
      ondragstart: (e) => (e.dataTransfer.setData("text/x-tab", p), e.dataTransfer.effectAllowed = "move"),
      ondragover: (e) => e.dataTransfer.types.includes("text/x-tab") && e.preventDefault(),
      ondrop: (e) => {
        e.preventDefault();
        const from = e.dataTransfer.getData("text/x-tab");
        if (!from || from === p) return;
        const rest = S.tabs.filter((t) => t !== from);
        const r = e.currentTarget.getBoundingClientRect();
        rest.splice(rest.indexOf(p) + (e.clientX > r.left + r.width / 2 ? 1 : 0), 0, from);
        S.tabs = rest;
        saveTabs();
        renderTabs();
      },
    },
      fl.fav ? h("span", { class: "tab-fav", html: ICON.heart }) : null,
      h("span", { class: "tab-nm" }, names.get(baseName(p)) > 1 && d ? h("span", { class: "nm-dir" }, d.slice(d.lastIndexOf("/") + 1) + "/") : null, baseName(p)),
      S.baselines.has(p) ? h("span", { class: "chg", title: "AI changes to review" }) : null,
      counts.get(p) ? h("span", { class: "badge" }, String(counts.get(p))) : null,
      h("span", { class: "tab-x", role: "button", title: "Close tab (⌥W)", html: ICON.x, onclick: (e) => (e.stopPropagation(), closeTab(p)) }));
  }));
  document.body.classList.toggle("has-tabs", S.tabs.length > 0);
  strip.querySelector(".tab.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

async function closeTab(path) {
  const i = S.tabs.indexOf(path);
  if (i < 0) return;
  if (SP.on && (path === SP.file || path === S.file)) exitSplit();
  S.tabs.splice(i, 1);
  saveTabs();
  if (path !== S.file) return renderTabs(), renderSidebar();
  // Like a browser: the tab to the right takes over, or the one to the left at the end of the strip.
  const next = S.tabs[i] ?? S.tabs[i - 1];
  if (next) await openFile(next);
  else await closeFile();
}

// Back to the "pick a file" page once the last tab is closed.
async function closeFile() {
  if (S.file) saveView();
  if (S.dirty) await save();
  closeModal(true);
  hideChip();
  S.file = null;
  S.text = "";
  S.draft = null;
  S.active = null;
  S.live = new Map();
  store.set("lastFile:" + WS, null);
  const url = new URL(location.href);
  url.searchParams.delete("file");
  history.replaceState(null, "", url);
  document.body.classList.add("no-file");
  $("fileName").textContent = "—";
  $("modes").replaceChildren();
  $("margin").replaceChildren();
  renderCommentNav();
  renderTabs();
  renderSidebar();
}

function switchTab(delta) {
  if (!S.tabs.length) return;
  const i = S.tabs.indexOf(S.file);
  openFile(S.tabs[(i + delta + S.tabs.length) % S.tabs.length]);
}

// ---------- display rules ----------

const ruleWhat = (r) => (r.match.literal != null ? `"${r.match.literal}"` : `/${r.match.regex}/`);

function renderStylePanel() {
  const box = $("stylePanel");
  const mine = S.file ? S.styles.filter((r) => matchesScope(r.scope, S.file)) : [];
  box.classList.toggle("on", mine.length > 0);
  if (!mine.length) return void box.replaceChildren();
  const open = !S.stylePanelShut;
  fill(box,
    h("button", { class: "style-head" + (open ? " open" : ""), title: open ? "Hide the rules" : "Show the rules", onclick: () => {
      S.stylePanelShut = open;
      store.set("stylePanelShut", S.stylePanelShut);
      renderStylePanel();
    } },
      h("span", { class: "caret", html: ICON.caret }),
      h("span", { class: "dir-nm" }, "Display rules"),
      h("span", { class: "n" }, String(mine.length))),
    open ? h("div", { class: "style-rules" }, mine.map((r) =>
      h("label", { class: "style-rule", title: `${ruleWhat(r)} · ${r.scope.join(", ")}` },
        h("input", { type: "checkbox", checked: r.enabled !== false, onchange: (e) => toggleStyleRule(r, e.target.checked) }),
        h("span", { class: "sw", style: styleCss(r.style) || null }, "Aa"),
        h("span", { class: "rl" }, r.label)))) : null);
}

// ---------- outline ----------

const outlineBox = $("outline");
let outlineCache = { text: null, kind: null, list: [] };

function outline() {
  if (!S.file) return [];
  if (outlineCache.text === S.text && outlineCache.kind === S.kind) return outlineCache.list;
  outlineCache = { text: S.text, kind: S.kind, list: outlineOf(S.text, S.kind) };
  return outlineCache.list;
}

function toggleOutline() {
  if (outlineBox.classList.contains("on")) return closeOutline();
  const list = outline();
  if (!list.length) return toast(S.file ? "No headings in this file." : "Open a file first.");
  const here = headingAt(list, viewOffset());
  fill(outlineBox, list.map((hd) =>
    h("button", {
      class: "out-row" + (hd === here ? " on" : ""), "data-lvl": Math.min(hd.level, 6),
      onclick: () => {
        closeOutline();
        scrollToOffset(hd.start);
      },
    }, h("span", { class: "out-dash" }), h("span", { class: "out-t" }, hd.title))));
  outlineBox.classList.add("on");
  const r = $("fileName").getBoundingClientRect();
  outlineBox.style.left = Math.min(r.left, window.innerWidth - outlineBox.offsetWidth - 10) + "px";
  outlineBox.style.top = r.bottom + 8 + "px";
  outlineBox.querySelector(".out-row.on")?.scrollIntoView({ block: "center" });
}

function closeOutline() {
  outlineBox.classList.remove("on");
}

// Where the reader is now, as a source offset: the topmost thing still on screen.
function viewOffset() {
  if (S.mode === "edit") return src.selectionStart || 0;
  const sc = $("scroller");
  const top = sc.getBoundingClientRect().top + 8;
  for (const el of $("doc").querySelectorAll("[data-s]")) {
    if (el.getBoundingClientRect().bottom >= top) return Number(el.dataset.s);
  }
  return 0;
}

// Put a source offset at the top of the view, without selecting anything: this is navigation.
// The jump lands rather than glides: the scroller animates smoothly by default, which over a few
// thousand pixels is slow, and an animation that something else interrupts leaves you nowhere.
function scrollToOffset(pos) {
  const sc = $("scroller");
  if (S.mode === "pdf" || (S.mode === "changes" && modesFor().includes("edit"))) setMode(modesFor()[0]);
  if (S.mode === "read") {
    const el = [...$("doc").querySelectorAll("[data-s]")].find((e) => Number(e.dataset.s) >= pos);
    if (el) return void sc.scrollBy({ top: el.getBoundingClientRect().top - sc.getBoundingClientRect().top - 20, behavior: "instant" });
  }
  if (S.mode !== "edit") return;
  src.focus();
  src.setSelectionRange(pos, pos);
  sc.scrollBy({ top: backdropRect(pos).top - sc.getBoundingClientRect().top - 20, behavior: "instant" });
}

// ---------- display recipes ----------
//
// A recipe is the wording for a display rule plus the files it should cover. The user picks one,
// tweaks the words, ticks files or whole folders, and it goes in as an ordinary /style comment,
// so the AI handles it in the next round like anything else they wrote by hand.

const recBox = $("rec");
let rec = null;

function openRecipes() {
  if (!S.files.some((f) => f.editable)) return toast("No files to apply a rule to.");
  rec = { id: RECIPES[0].id, values: {}, text: null, picked: new Set(S.file ? [S.file] : []), open: new Set([dirOf(S.file || "")]) };
  renderRec();
  recBox.classList.add("on");
  $("recBackdrop").classList.add("on");
}

function closeRecipes() {
  rec = null;
  recBox.classList.remove("on");
  $("recBackdrop").classList.remove("on");
}

const recFiles = () => S.files.filter((f) => f.editable);
const recPrompt = () => (rec.text ?? fillPrompt(findRecipe(rec.id), rec.values, scopeGlobs(rec.picked, recFiles())));

// Only the preview changes while the user types, so the caret stays where they put it.
function syncRecPrompt() {
  const ta = recBox.querySelector(".rec-prompt");
  if (ta && rec.text == null) ta.value = recPrompt();
  const sum = recBox.querySelector(".rec-sum");
  if (sum) sum.textContent = scopeSummary();
  const add = recBox.querySelector(".rec-add");
  if (add) add.disabled = !rec.picked.size || !S.file;
}

function scopeSummary() {
  const n = rec.picked.size;
  if (!n) return "No files picked";
  const globs = scopeGlobs(rec.picked, recFiles());
  if (globs.length === 1 && globs[0] === "**") return `Every file (${n})`;
  return `${n} file${n === 1 ? "" : "s"} · ${globs.join(", ")}`;
}

function renderRec() {
  const def = findRecipe(rec.id);
  fill(recBox,
    h("div", { class: "rec-head" },
      h("h3", {}, "Display recipes"),
      h("button", { class: "icon-btn sm", title: "Close (Esc)", html: ICON.x, onclick: () => closeRecipes() })),
    h("div", { class: "rec-body" },
      h("div", { class: "rec-list" }, RECIPES.map((r) =>
        h("button", { class: "rec-item" + (r.id === rec.id ? " on" : ""), onclick: () => {
          rec.id = r.id;
          rec.values = {};
          rec.text = null;
          renderRec();
        } },
          h("b", {}, r.name),
          h("small", {}, r.blurb)))),
      h("div", { class: "rec-main" },
        def.fields?.length ? h("div", { class: "rec-fields" }, def.fields.map((f) =>
          h("label", { class: "rec-field" },
            h("span", {}, f.label),
            h("input", {
              placeholder: f.placeholder || "", value: rec.values[f.name] || "", spellcheck: "false",
              oninput: (e) => {
                rec.values[f.name] = e.target.value;
                syncRecPrompt();
              },
            })))) : null,
        h("div", { class: "rec-scope" },
          h("div", { class: "rec-scope-head" },
            h("span", { class: "rec-sum" }, scopeSummary()),
            h("button", { class: "btn small", onclick: () => pickScope("file") }, "This file"),
            h("button", { class: "btn small", onclick: () => pickScope("all") }, "All"),
            h("button", { class: "btn small", onclick: () => pickScope("none") }, "None")),
          h("div", { class: "rec-tree" }, recTree())),
        h("textarea", {
          class: "rec-prompt", spellcheck: "true", rows: "5",
          oninput: (e) => {
            rec.text = e.target.value;
            syncRecPrompt();
          },
        })),
    ),
    h("div", { class: "rec-foot" },
      h("span", {}, S.file ? `Goes in as a comment on ${S.file}` : "Open a file first"),
      h("button", { class: "btn", onclick: () => addRecipe(false) }, "Add comment"),
      h("button", { class: "btn primary rec-add", onclick: () => addRecipe(true) }, "Add and send")));
  recBox.querySelector(".rec-prompt").value = recPrompt();
  syncRecPrompt();
  requestAnimationFrame(() => recBox.querySelector(".rec-fields input")?.focus());
}

function pickScope(what) {
  if (what === "all") rec.picked = new Set(recFiles().map((f) => f.path));
  else if (what === "none") rec.picked = new Set();
  else rec.picked = new Set(S.file ? [S.file] : []);
  renderRecTree();
}

function renderRecTree() {
  const box = recBox.querySelector(".rec-tree");
  if (box) fill(box, recTree());
  syncRecPrompt();
}

// The sidebar's folders again, but as a picker: the folder's own box takes the whole category.
function recTree() {
  const out = [];
  for (const [d, items] of fileGroups(recFiles())) {
    const on = items.filter((f) => rec.picked.has(f.path)).length;
    const open = rec.open.has(d);
    const box = h("input", {
      type: "checkbox", checked: on === items.length && on > 0,
      onchange: (e) => {
        for (const f of items) e.target.checked ? rec.picked.add(f.path) : rec.picked.delete(f.path);
        renderRecTree();
      },
    });
    // Half-picked folders read as half-picked; only the property shows it, never an attribute.
    box.indeterminate = on > 0 && on < items.length;
    out.push(h("div", { class: "rec-dir" }, box,
      h("button", { class: "rec-dir-name" + (open ? " open" : ""), onclick: () => {
        rec.open.has(d) ? rec.open.delete(d) : rec.open.add(d);
        renderRecTree();
      } },
        h("span", { class: "caret", html: ICON.caret }),
        h("span", { class: "dir-nm" }, d || S.wsName || "Files"),
        h("span", { class: "n" }, on ? `${on}/${items.length}` : String(items.length)))));
    if (!open) continue;
    for (const f of items) {
      out.push(h("label", { class: "rec-file", title: f.path },
        h("input", {
          type: "checkbox", checked: rec.picked.has(f.path),
          onchange: (e) => {
            e.target.checked ? rec.picked.add(f.path) : rec.picked.delete(f.path);
            renderRecTree();
          },
        }),
        h("span", { class: "nm" }, f.path.slice(d ? d.length + 1 : 0))));
    }
  }
  return out;
}

async function addRecipe(andSend) {
  if (!S.file) return toast("Open a file first: the comment is anchored in one.");
  if (!rec.picked.size) return toast("Pick at least one file for the rule to apply to.");
  const text = recPrompt().trim();
  if (!text) return;
  try {
    if (S.dirty) await save();
    const t = await api("POST", "/api/threads", { file: S.file, anchor: makeAnchor(S.text, 0, 0), text });
    S.threads.push(t);
    closeRecipes();
    if (andSend) await send();
    else toast("Added. Press Send to AI when you are ready.");
    scheduleRefresh();
  } catch (err) {
    toast(err.message);
  }
}

// ---------- hover notes ----------

const noteTip = $("noteTip");
let tipFor = null;

function showNoteTip(el) {
  if (tipFor === el) return;
  tipFor = el;
  noteTip.textContent = el.dataset.note;
  noteTip.classList.add("on");
  const r = el.getBoundingClientRect();
  const w = noteTip.offsetWidth;
  const h = noteTip.offsetHeight;
  noteTip.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + "px";
  noteTip.style.top = (r.top - h - 8 < 8 ? r.bottom + 8 : r.top - h - 8) + "px";
}

function hideNoteTip() {
  tipFor = null;
  noteTip.classList.remove("on");
}

async function toggleStyleRule(rule, enabled) {
  rule.enabled = enabled;
  renderView();
  renderStylePanel();
  try {
    await api("PATCH", "/api/styles/" + rule.id, { enabled });
  } catch (err) {
    rule.enabled = !enabled;
    renderView();
    renderStylePanel();
    toast(err.message);
  }
}

// ---------- files & modes ----------

async function openFile(path) {
  const prevFile = S.file;
  if (S.file) saveView();
  if (S.dirty) await save();
  closeModal(true);
  hideChip();
  S.draft = null;
  S.active = null;
  S.undo = [];
  // A new file opens in a tab next to the current one.
  if (!S.tabs.includes(path)) {
    const at = S.tabs.indexOf(S.file);
    S.tabs.splice(at < 0 ? S.tabs.length : at + 1, 0, path);
    saveTabs();
  }
  S.file = path;
  S.kind = kindOf(path);
  // Never leave the open file hidden inside a collapsed folder.
  if (S.collapsed.delete(dirOf(path))) store.set("collapsedDirs:" + WS, [...S.collapsed]);
  $("pdfPages").replaceChildren();
  S.pdfBoxes = new Map();
  store.set("lastFile:" + WS, path);
  const url = new URL(location.href);
  url.searchParams.set("file", path);
  history.replaceState(null, "", url);
  document.body.classList.remove("no-file");
  $("fileName").textContent = path;
  await reloadFile();
  const modes = modesFor();
  const preferred = store.get("mode:" + S.kind, modes[0]);
  setMode(modes.includes(preferred) && preferred !== "changes" ? preferred : modes[0], true);
  renderSidebar({ reveal: true });
  renderTabs();
  restoreView();
  // Opening the file that sits in the other pane puts the one just left there instead.
  if (SP.on && path === SP.file && prevFile && prevFile !== path) {
    SP.file = prevFile;
    await fillFrozen(prevFile);
  }
}

async function reloadFile() {
  if (!S.file) return;
  try {
    const f = await api("GET", "/api/file?path=" + encodeURIComponent(S.file));
    const prev = S.text;
    S.text = f.text;
    S.hash = f.hash;
    S.baseline = f.baseline;
    S.dirty = false;
    if (S.draft && prev !== f.text) S.draft = mapRange(offsetMapper(prev, f.text), S.draft.start, S.draft.end);
    resolveAll();
    if (S.mode === "changes" && !hasChanges()) setMode(modesFor()[0]);
    else renderModes(), renderView();
    if (S.mode === "pdf") schedulePdf();
  } catch (err) {
    toast(err.message);
  }
}

function modesFor() {
  const m = S.kind === "tex" ? ["edit", ...(S.latex ? ["pdf"] : [])] : ["read", "edit"];
  if (hasChanges()) m.push("changes");
  return m;
}

const MODE_LABEL = { read: "Read", edit: "Edit", pdf: "PDF", changes: "Changes" };

function renderModes() {
  const modes = modesFor();
  $("modes").replaceChildren(...modes.map((m) =>
    h("button", { class: m === S.mode ? "on" : "", role: "tab", onclick: () => setMode(m) },
      m === "edit" && S.kind === "tex" ? "Source" : MODE_LABEL[m], m === "changes" ? h("span", { class: "dot" }) : null)));
}

function setMode(mode, initial = false) {
  if (S.dirty && mode !== "edit") save();
  S.mode = mode;
  if (!initial || mode !== "changes") store.set("mode:" + S.kind, mode);
  document.body.classList.remove("mode-read", "mode-edit", "mode-changes", "mode-pdf");
  document.body.classList.add("mode-" + mode);
  hideChip();
  renderModes();
  renderView();
  if (SP.on) applySplitLayout();
  if (mode === "pdf") compilePdf();
  if (mode === "edit") updateLock();
}

function renderView() {
  if (!S.file) return;
  if (S.mode === "read") renderDoc();
  else if (S.mode === "edit") renderSource();
  else if (S.mode === "changes") renderChanges();
  // Marks before cards: a card with nothing to sit next to would start at the top of the margin.
  if (S.mode === "pdf") paintPdf();
  if (S.mode === "read" || S.mode === "edit" || S.mode === "pdf") renderCards();
  renderCommentNav();  updatePosSoon();
  refreshFindSoon();
}

function viewEl() {
  return S.mode === "edit" ? $("backdrop") : S.mode === "pdf" ? $("pdfPages") : $("doc");
}

// ---------- reading view ----------

function renderDoc() {
  const tree = S.kind === "md" ? parseMarkdown(S.text) : parsePlain(S.text);
  const dom = renderTree(tree, rangesForRender(), (p) => rawUrl(relToFile(p)), marksForRender());
  const doc = $("doc");
  // Re-rendering replaces the text nodes; carry a live selection over to the new ones.
  const sel = window.getSelection();
  const keep = sel.rangeCount && !sel.isCollapsed && doc.contains(sel.anchorNode) ? selectionToSource(doc) : null;
  doc.classList.toggle("plain", S.kind !== "md");
  doc.replaceChildren(...dom.childNodes);
  if (keep) selectSource(keep.start, keep.end);
  for (const img of doc.querySelectorAll("img")) img.addEventListener("load", () => layoutCards(), { once: true });
  markActive();
}

// ---------- source editor ----------

const src = $("src");

function renderSource() {
  if (src.value !== S.text) {
    const { selectionStart: a, selectionEnd: b } = src;
    src.value = S.text;
    if (document.activeElement === src) src.setSelectionRange(Math.min(a, S.text.length), Math.min(b, S.text.length));
  }
  paintBackdrop();
}

function paintBackdrop() {
  $("backdrop").innerHTML = buildBackdrop(S.text, rangesForRender(), S.kind === "txt" ? "txt" : S.kind, marksForRender());
  // Shrinking to "auto" to measure would clamp the page scroll; pin the wrapper height meanwhile.
  const wrap = $("srcWrap");
  const sc = $("scroller");
  const top = sc.scrollTop;
  wrap.style.minHeight = wrap.offsetHeight + "px";
  src.style.height = "auto";
  src.style.height = src.scrollHeight + "px";
  wrap.style.minHeight = "";
  sc.scrollTop = top;
  markActive();
  updatePosSoon();
  refreshFindSoon();
}

function updateLock() {
  src.readOnly = editLocked();
}

// Caret rectangle for a source offset, measured on the backdrop (same layout as the textarea).
// Where an offset sits on screen in the source overlay. A collapsed range often has no client
// rect at all, and the old fallback then handed back the whole backdrop, which reads as "the top
// of the file" and sends every jump there. One real character always has a rect, so measure that.
function backdropRect(offset) {
  const bd = $("backdrop");
  const walker = document.createTreeWalker(bd, NodeFilter.SHOW_TEXT);
  let n;
  let pos = 0;
  let last = null;
  while ((n = walker.nextNode())) {
    const len = n.nodeValue.length;
    if (!len) continue;
    if (pos + len > offset) {
      const at = Math.max(0, offset - pos);
      const r = document.createRange();
      r.setStart(n, at);
      r.setEnd(n, at + 1);
      const rect = r.getClientRects()[0] || r.getBoundingClientRect();
      if (rect.height) return rect;
    }
    last = n;
    pos += len;
  }
  // Past the end of the text: the last character is as close as we get.
  if (last) {
    const r = document.createRange();
    r.setStart(last, last.nodeValue.length - 1);
    r.setEnd(last, last.nodeValue.length);
    const rect = r.getClientRects()[0] || r.getBoundingClientRect();
    if (rect.height) return rect;
  }
  return bd.getBoundingClientRect();
}

let lastInputText = null;
src.addEventListener("beforeinput", () => (lastInputText = S.text));
src.addEventListener("input", () => {
  const prev = lastInputText ?? S.text;
  const next = src.value;
  if (prev !== next) {
    const map = offsetMapper(prev, next);
    for (const [id, r] of S.live) S.live.set(id, mapRange(map, r.start, r.end));
    if (S.draft) S.draft = mapRange(map, S.draft.start, S.draft.end);
  }
  S.text = next;
  lastInputText = null;
  S.dirty = true;
  setSaveState("Editing…");
  paintBackdrop();
  layoutCards();
  scheduleSave();
});

function applyEdit(edit) {
  if (!edit) return;
  if (S.mode === "edit") {
    src.focus({ preventScroll: true });
    src.setSelectionRange(edit.from, edit.to);
    // insertText keeps the browser's own undo stack (⌘Z) working.
    if (!document.execCommand("insertText", false, edit.insert)) {
      src.setRangeText(edit.insert, edit.from, edit.to, "end");
      src.dispatchEvent(new Event("input"));
    }
    src.setSelectionRange(edit.selStart, edit.selEnd);
    return;
  }
  // Reading view: apply to the text and save right away; ⌘Z pops our own stack.
  const next = S.text.slice(0, edit.from) + edit.insert + S.text.slice(edit.to);
  S.undo.push(S.text);
  setText(next);
  save();
}

function setText(next) {
  const map = offsetMapper(S.text, next);
  for (const [id, r] of S.live) S.live.set(id, mapRange(map, r.start, r.end));
  S.text = next;
  S.dirty = true;
  renderView();
}

src.addEventListener("keydown", (e) => {
  if (acKeydown(e)) return;
  const cmd = shortcut(e);
  if (!cmd) {
    if (src.readOnly && !e.metaKey && !e.ctrlKey && e.key.length === 1) lockedHint();
    return;
  }
  if (cmd === "save") return e.preventDefault(), save();
  if (cmd === "send") return e.preventDefault(), send();
  if (cmd === "comment") return e.preventDefault(), startDraft(src.selectionStart, src.selectionEnd);
  if (src.readOnly) return e.preventDefault(), lockedHint();
  const edit = command(cmd, S.text, src.selectionStart, src.selectionEnd, S.kind);
  if (edit) {
    e.preventDefault();
    applyEdit(edit);
  }
});

let hintShown = 0;
function lockedHint() {
  if (Date.now() - hintShown < 4000) return;
  hintShown = Date.now();
  if (S.aiWorking) toast("The AI is editing. You can comment meanwhile; typing unlocks when it finishes.");
  else if (hasChanges()) toast("Accept or revert the AI's changes first.", { action: "Review", onAction: () => setMode("changes") });
}

function scheduleSave() {
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(save, 700);
}

let saving = null;
async function save() {
  clearTimeout(S.saveTimer);
  if (!S.dirty || !S.file) return;
  if (saving) await saving;
  const text = S.text;
  const file = S.file;
  saving = (async () => {
    try {
      setSaveState("Saving…");
      const r = await api("PUT", "/api/file", { path: file, text, baseHash: S.hash });
      if (file !== S.file) return;
      S.hash = r.hash;
      if (S.text === text) {
        S.dirty = false;
        setSaveState("Saved");
      }
    } catch (err) {
      if (err.status === 409 && err.data?.current) {
        S.text = err.data.current.text;
        S.hash = err.data.current.hash;
        S.dirty = false;
        resolveAll();
        renderView();
        toast("The file changed on disk; showing the latest version.");
      } else {
        setSaveState("Not saved");
        toast("Couldn't save: " + err.message);
      }
    } finally {
      saving = null;
    }
  })();
  return saving;
}

let saveFade = null;
function setSaveState(text) {
  const el = $("saveState");
  el.textContent = text;
  el.style.opacity = 1;
  clearTimeout(saveFade);
  if (text === "Saved") saveFade = setTimeout(() => (el.style.opacity = 0), 1600);
}

// ---------- view state across reloads ----------
// A reload (or coming back to a file in the same tab) puts you back where you were: scroll,
// selection, active comment, open popup, unsent comment drafts. Kept in sessionStorage, so it is
// per tab and per file, and a fresh tab starts clean.

const viewKey = () => `docreview:view:${WS}:${S.file}`;

function saveView() {
  if (!S.file) return;
  const sel = S.mode === "edit"
    ? { start: src.selectionStart, end: src.selectionEnd, focus: document.activeElement === src }
    : S.mode === "read" ? selectionToSource($("doc")) : null;
  const v = {
    mode: S.mode,
    scroll: $("scroller").scrollTop,
    sel: sel && { start: sel.start, end: sel.end, focus: !!sel.focus },
    active: S.active,
    modal: modalId,
    draft: S.draft && { ...S.draft, text: document.querySelector(".card.draft textarea")?.value || "" },
    replies: [...S.replyDrafts].filter(([, t]) => t),
    // Fallback for typing the keepalive save below could not deliver (body over 64 KB, server busy).
    unsaved: S.dirty ? { text: S.text, hash: S.hash } : null,
  };
  try {
    sessionStorage.setItem(viewKey(), JSON.stringify(v));
  } catch {}
}

function restoreView() {
  let v = null;
  try {
    v = JSON.parse(sessionStorage.getItem(viewKey()));
  } catch {}
  const sc = $("scroller");
  if (!v) return void (sc.scrollTop = 0);
  for (const [k, t] of v.replies || []) S.replyDrafts.set(k, t);
  if (v.unsaved && v.unsaved.hash === S.hash && v.unsaved.text !== S.text && !editLocked()) {
    S.text = v.unsaved.text;
    S.dirty = true;
    resolveAll();
    save();
  }
  if (v.mode && v.mode !== S.mode && modesFor().includes(v.mode)) setMode(v.mode, true);
  const len = S.text.length;
  if (v.draft && v.draft.end <= len) {
    S.draft = { start: v.draft.start, end: v.draft.end };
    S.active = "draft";
  } else if (v.active && S.threads.some((t) => t.id === v.active)) S.active = v.active;
  renderView();
  const ta = document.querySelector(".card.draft textarea");
  if (ta && v.draft?.text) (ta.value = v.draft.text), ta.dispatchEvent(new Event("input"));
  // The scroller scrolls smoothly; a restore must jump.
  const scroll = () => sc.scrollTo({ top: v.scroll || 0, behavior: "instant" });
  // The PDF renders later; it applies this once its pages exist.
  if (S.mode === "pdf") S.pdfScroll = v.scroll || 0;
  const s = v.sel;
  const select = () => {
    if (!s || s.end > len || (s.end <= s.start && !s.focus)) return;
    if (S.mode === "edit") {
      src.focus({ preventScroll: true });
      src.setSelectionRange(s.start, s.end);
    } else if (S.mode === "read" && s.end > s.start) {
      const r = selectSource(s.start, s.end);
      if (r) showChip({ start: s.start, end: s.end }, r.getBoundingClientRect().top);
    }
  };
  scroll();
  select();
  // Math renders once KaTeX arrives, which rebuilds the page and changes heights; restore again after.
  if (!window.katex) window.addEventListener("load", () => requestAnimationFrame(() => (scroll(), select())), { once: true });
  if (ta && !v.modal) ta.focus({ preventScroll: true });
  if (v.modal && S.threads.some((t) => t.id === v.modal)) openModal(v.modal);
}

// Leaving or reloading: store the view and push unsaved typing to disk. keepalive lets the request
// finish after the page is gone.
window.addEventListener("pagehide", () => {
  saveView();
  if (S.dirty && S.file) {
    fetch(`/api/file?ws=${WS}`, {
      method: "PUT",
      keepalive: true,
      headers: { "content-type": "application/json", "x-token": TOKEN },
      body: JSON.stringify({ path: S.file, text: S.text, baseHash: S.hash }),
    }).catch(() => {});
  }
});

// ---------- selection, chip, drafts ----------

const chip = $("addChip");

function showChip(sel, y) {
  const margin = $("margin").getBoundingClientRect();
  const top = Math.max(70, Math.min(window.innerHeight - 60, y - 6));
  // Sits at the head of the margin, where the new comment card will open.
  chip.style.left = margin.left + 8 + "px";
  chip.style.top = top + "px";
  chip.classList.add("on");
  S.chip = sel;
}

function hideChip() {
  chip.classList.remove("on");
  S.chip = null;
}

chip.addEventListener("mousedown", (e) => e.preventDefault());
chip.addEventListener("click", () => {
  if (!S.chip) return;
  const { start, end, pdf } = S.chip;
  const y = chip.getBoundingClientRect().top;
  hideChip();
  startDraft(start, end, pdf, y);
});

function readSelection() {
  if (S.mode === "edit") {
    if (document.activeElement !== src) return null;
    const { selectionStart: a, selectionEnd: b } = src;
    return { start: a, end: b, collapsed: a === b, rect: backdropRect(a) };
  }
  if (S.mode === "read") return selectionToSource($("doc"));
  return null;
}

let mouseDownAt = null;
document.addEventListener("mousedown", (e) => {
  mouseDownAt = { x: e.clientX, y: e.clientY };
});

document.addEventListener("mouseup", (e) => {
  if (S.file && S.mode === "pdf") return void pdfMouseUp(e);
  if (!S.file || (S.mode !== "read" && S.mode !== "edit")) return;
  if (e.target.closest(".card, .add-chip, .comment-nav, .modal, .top, .sidebar, .autocomplete")) return;
  setTimeout(() => {
    const sel = readSelection();
    if (sel && !sel.collapsed && sel.end > sel.start) return showChip(sel, sel.rect.top);
    // A plain click on the page (not on a highlight) offers a point comment there.
    const moved = mouseDownAt && Math.hypot(e.clientX - mouseDownAt.x, e.clientY - mouseDownAt.y) > 4;
    if (S.mode === "read" && !moved && e.target.closest(".page") && !e.target.closest(".hl, a, .pin, .margin")) {
      const pos = pointAt(e.clientX, e.clientY);
      if (pos != null) return showChip({ start: pos, end: pos }, e.clientY - 12);
    }
    hideChip();
  }, 0);
});

document.addEventListener("selectionchange", () => {
  if (S.mode !== "edit" || document.activeElement !== src) return;
  if (src.selectionStart === src.selectionEnd && S.chip) hideChip();
});

// Offset for a click: inside text use the caret position, in empty space the nearest block edge.
function pointAt(x, y) {
  const doc = $("doc");
  const rect = doc.getBoundingClientRect();
  const inside = x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  if (inside) {
    const c = caretAt(x, y);
    if (c && doc.contains(c.node)) {
      const p = pointToSource(doc, c.node, c.offset);
      if (p != null) return p;
    }
  }
  const blocks = [...doc.children].filter((b) => b.dataset.s != null);
  if (!blocks.length) return 0;
  let best = blocks[0];
  for (const b of blocks) if (b.getBoundingClientRect().top <= y) best = b;
  const br = best.getBoundingClientRect();
  return Number(y > br.top + br.height / 2 ? best.dataset.e : best.dataset.s);
}

// y is the screen height the comment was started at. On the PDF the highlight can arrive later than
// the card, so the card waits at that height instead of sliding in from the top of the margin.
async function startDraft(start, end, pdf = null, y = null) {
  if (!S.file) return;
  if (S.mode === "edit" && S.dirty) await save();
  window.getSelection()?.removeAllRanges?.();
  S.draft = { start, end, pdf, y: y == null ? null : y - $("margin").getBoundingClientRect().top };
  S.active = "draft";
  renderView();
  // The card is already at its text; focusing must not move the view, even while the card settles.
  requestAnimationFrame(() => document.querySelector('.card.draft textarea')?.focus({ preventScroll: true }));
}

function cancelDraft() {
  if (!S.draft) return;
  S.draft = null;
  if (S.active === "draft") S.active = null;
  renderView();
}

async function submitDraft(text) {
  if (!S.draft || !text.trim()) return;
  const anchor = makeAnchor(S.text, S.draft.start, S.draft.end);
  try {
    if (S.dirty) await save();
    const t = await api("POST", "/api/threads", { file: S.file, anchor, text, pdf: S.draft.pdf || undefined });
    S.threads.push(t);
    S.live.set(t.id, { start: S.draft.start, end: S.draft.end });
    S.draft = null;
    S.active = t.id;
    renderView();
    scheduleRefresh();
  } catch (err) {
    toast(err.message);
  }
}

// ---------- margin cards ----------

const rel = (iso) => {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 45) return "now";
  if (s < 3600) return Math.round(s / 60) + "m";
  if (s < 86400) return Math.round(s / 3600) + "h";
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

function richText(text) {
  const files = new Set(S.files.map((f) => f.path));
  let html = esc(text);
  const cmd = parseCommand(text);
  if (cmd) {
    html = html.replace(/^(\s*)\/[\w-]+/, (m, pre) =>
      `${pre}<span class="chip-cmd act-${cmd.def.action}" title="${esc(cmd.def.summary + " · " + ACTION_LABEL[cmd.def.action])}">/${cmd.name}</span>`);
  }
  html = html.replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  html = html.replace(/(^|[\s(])@([\w./-]*[\w/])/g, (m, pre, p) =>
    `${pre}<span class="chip-ref" data-file="${files.has(p) ? p : ""}" title="${files.has(p) ? "Open " + p : p}">@${p}</span>`);
  html = html.replace(/(^|[\s(])#([\w-]+)/g, (m, pre, t) =>
    `${pre}<span class="chip-ref chip-tag" title="${esc(S.tags[t]?.description || "Tag")}">#${t}</span>`);
  return html;
}

function avatar(author, small) {
  return author === "ai"
    ? h("span", { class: "avatar ai" + (small ? " sm" : ""), html: ICON.spark })
    : h("span", { class: "avatar" + (small ? " sm" : "") }, "Y");
}

const who = (m) => (m.author === "ai" ? "AI" : "You");

function msgMeta(t, m) {
  if (m.author !== "user") return null;
  const label = { pending: "Not sent", submitted: "Sent", delivered: "Read by AI" }[m.state] || "";
  return h("div", { class: "msg-meta" },
    h("span", { class: "state " + (m.state || "") }, label),
    m.state === "pending" ? h("button", { onclick: (e) => (e.stopPropagation(), editMessage(t, m)) }, "Edit") : null,
    m.state === "pending" ? h("button", { onclick: (e) => (e.stopPropagation(), deleteMessage(t, m)) }, "Delete") : null);
}

function messageEl(t, m, i) {
  const first = i === 0;
  const text = h("div", { class: "msg-text", html: richText(m.text) });
  return h("div", { class: "msg" + (first ? "" : " reply") + (m.author === "ai" ? " ai" : "") },
    first ? null : h("div", { class: "msg-who" }, avatar(m.author, true), who(m), h("time", {}, rel(m.at))),
    m.kind === "question" ? h("span", { class: "tagq" }, "Question") : null,
    text,
    msgMeta(t, m));
}

function composer({ placeholder, value = "", onSubmit, onCancel, submitLabel = "Comment", key }) {
  const ta = h("textarea", { rows: 1, placeholder });
  ta.value = value;
  const fit = () => {
    ta.style.height = "auto";
    ta.style.height = Math.min(260, ta.scrollHeight + 2) + "px";
    if (key) S.replyDrafts.set(key, ta.value);
    btn.disabled = !ta.value.trim();
  };
  const go = () => {
    const v = ta.value;
    if (!v.trim()) return;
    if (key) S.replyDrafts.delete(key);
    ta.value = "";
    fit();
    onSubmit(v);
  };
  const btn = h("button", { class: "btn primary small", onclick: (e) => (e.stopPropagation(), go()) }, submitLabel);
  ta.addEventListener("input", () => (fit(), acInput(ta)));
  ta.addEventListener("keydown", (e) => {
    if (acKeydown(e)) return;
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.shiftKey) return e.preventDefault(), go();
    if (e.key === "Escape") return e.preventDefault(), e.stopPropagation(), onCancel?.();
  });
  ta.addEventListener("blur", () => setTimeout(acClose, 120));
  queueMicrotask(fit);
  return h("div", { class: "composer", onclick: (e) => e.stopPropagation() }, ta,
    h("div", { class: "composer-actions" },
      h("span", { class: "composer-hint" }, "/ command · @ file · # tag · ⌘↵"),
      onCancel ? h("button", { class: "btn ghost small", onclick: (e) => (e.stopPropagation(), onCancel()) }, "Cancel") : null,
      btn));
}

function cardEl(t) {
  const kind = threadKind(t);
  const first = t.messages[0];
  const resolved = t.status === "resolved";
  const actions = h("div", { class: "card-actions" },
    resolved
      ? h("button", { class: "icon-btn sm", title: "Reopen", html: ICON.reopen, onclick: (e) => (e.stopPropagation(), setThreadStatus(t, "open")) })
      : h("button", { class: "icon-btn sm", title: "Resolve", html: ICON.check, onclick: (e) => (e.stopPropagation(), setThreadStatus(t, "resolved")) }),
    h("button", { class: "icon-btn sm", title: "Open as conversation", html: ICON.expand, onclick: (e) => (e.stopPropagation(), openModal(t.id)) }),
    h("button", { class: "icon-btn sm", title: "Delete thread", html: ICON.trash, onclick: (e) => (e.stopPropagation(), deleteThread(t)) }));
  const card = h("div", {
    class: `card k-${kind}` + (resolved ? " resolved" : "") + (kind === "question" ? " question" : "") + (S.active === t.id ? " on" : ""),
    "data-id": t.id,
    onclick: () => setActive(t.id, true),
  },
    h("div", { class: "card-head" }, avatar(first.author), h("div", { class: "who" }, h("b", {}, who(first)), h("time", {}, rel(first.at)),
      t.messages.length > 1 ? h("span", { class: "card-count" }, `+${t.messages.length - 1}`) : null), actions),
    // Shown only while the card is folded under another comment on the same passage.
    h("div", { class: "card-snippet" }, first.text.replace(/\s+/g, " ").trim()),
    t.anchor.quote && resolved ? h("div", { class: "card-quote" }, t.anchor.quote) : null,
    h("div", { class: "msgs" }, t.messages.map((m, i) => messageEl(t, m, i))),
    resolved ? h("div", { class: "resolved-note", html: ICON.check + `<span>Resolved${t.resolvedBy === "ai" ? " by AI" : ""}</span>` }) : null,
    composer({
      key: t.id,
      placeholder: kind === "question" ? "Answer the AI…" : "Reply…",
      value: S.replyDrafts.get(t.id) || "",
      submitLabel: "Reply",
      onSubmit: (v) => reply(t, v),
      onCancel: () => setActive(null),
    }));
  return card;
}

function draftCard() {
  return h("div", { class: "card draft on", "data-id": "draft" },
    h("div", { class: "card-head" }, avatar("user"), h("div", { class: "who" }, h("b", {}, "You"), h("time", {}, S.draft.start === S.draft.end ? "comment here" : "new comment"))),
    composer({ placeholder: "Comment, or ask for a change…", onSubmit: submitDraft, onCancel: cancelDraft }));
}

function renderCards() {
  const margin = $("margin");
  const focused = document.activeElement?.closest?.(".card")?.dataset.id;
  const caret = document.activeElement?.tagName === "TEXTAREA" && margin.contains(document.activeElement) ? document.activeElement.selectionStart : null;
  const draftText = margin.querySelector(".card.draft textarea")?.value;
  const threads = visibleThreads();
  const placed = [];
  const detached = [];
  for (const t of threads) (S.live.has(t.id) ? placed : detached).push(t);
  const kids = [];
  if (detached.length) {
    kids.push(h("div", { class: "detached" }, h("div", { class: "detached-title" }, "Text no longer found"), detached.map(cardEl)));
  }
  kids.push(...placed.map(cardEl));
  if (S.draft) kids.push(draftCard());
  // Rebuilt cards start where their previous element was, so a refresh never makes them jump.
  const prev = new Map([...margin.querySelectorAll(":scope > .card")].map((c) => [c.dataset.id, c.style.transform]));
  for (const k of kids) {
    if (k.classList?.contains("card") && prev.has(k.dataset.id)) {
      k.style.transform = prev.get(k.dataset.id);
      k.dataset.placed = "1";
      k.style.animation = "none";
    }
  }
  margin.replaceChildren(...kids);
  if (draftText) {
    const ta = margin.querySelector(".card.draft textarea");
    if (ta) ta.value = draftText;
  }
  if (focused) {
    const ta = margin.querySelector(`.card[data-id="${focused}"] textarea`);
    if (ta) {
      ta.focus({ preventScroll: true });
      if (caret != null) ta.setSelectionRange(caret, caret);
    }
  }
  layoutCards();
}

function anchorEl(id) {
  const view = viewEl();
  return view.querySelector(`.pin[data-id="${id}"]`) || view.querySelector(`[data-ids~="${id}"]`);
}

// Viewport-space box around everything a comment points at (a multi-line range counts as one block).
function anchorBox(id) {
  const view = viewEl();
  const els = [...view.querySelectorAll(`.pin[data-id="${id}"], [data-ids~="${id}"]`)];
  let top = Infinity;
  let bottom = -Infinity;
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (!r.height) continue;
    top = Math.min(top, r.top);
    bottom = Math.max(bottom, r.bottom);
  }
  return top === Infinity ? null : { top, bottom };
}

// Where each card wanted to be in the last layout (margin coordinates); a jump to a comment whose
// text has no mark on screen scrolls there instead.
let wantOf = new Map();

function layoutCards() {
  const margin = $("margin");
  const sc = $("scroller").getBoundingClientRect();
  const mtop = margin.getBoundingClientRect().top;
  const det = margin.querySelector(".detached");
  const floor = det ? det.offsetHeight + 12 : 0;
  const els = [...margin.querySelectorAll(":scope > .card")];
  const activeHere = !!S.active && els.some((c) => c.dataset.id === S.active);
  // Before measuring: with a comment active the others are compact, so they take less room.
  document.body.classList.toggle("has-active", activeHere);
  // A card taller than the view scrolls inside itself (the wheel over it moves only the card).
  for (const c of margin.querySelectorAll(".card")) c.style.maxHeight = c.dataset.id === S.active ? Math.max(160, sc.height - 24) + "px" : "";
  const cards = els.map((c) => {
    const b = anchorBox(c.dataset.id);
    const box = b ? { top: b.top - mtop, bottom: b.bottom - mtop } : null;
    const fallback = c.dataset.id === "draft" ? S.draft?.y ?? 0 : 0;
    return { c, id: c.dataset.id, box, want: box ? box.top - 10 : fallback };
  });
  // Text with nothing to sit next to (a PDF line SyncTeX does not know): the card goes where its
  // neighbours in the source are, so it stays in reading order instead of at the top.
  const at = (x) => S.live.get(x.id)?.start;
  const known = cards.filter((x) => x.box && at(x) != null).sort((p, q) => at(p) - at(q));
  for (const x of cards) {
    if (x.box || x.id === "draft" || at(x) == null || !known.length) continue;
    const before = known.filter((k) => at(k) <= at(x)).pop();
    x.want = before ? before.box.bottom - 10 : known[0].box.top - 10;
  }
  cards.sort((x, y) => x.want - y.want);
  wantOf = new Map(cards.map((x) => [x.id, x.want]));
  // Comments on the same passage fold to a one-line card behind the one shown in full.
  const { g, mini } = groupCards(cards, S.active, ["draft"]);
  cards.forEach((x, i) => {
    x.g = g[i];
    x.c.classList.toggle("mini", mini.has(x.id));
  });
  for (const x of cards) x.h = x.c.offsetHeight;
  let ai = activeHere ? cards.findIndex((x) => x.id === S.active) : -1;
  // The active card is centred on the text it points at and kept on screen (a pending jump counts:
  // its scroll is where the view will be). The others stack above and below it without moving it.
  // Once its text is scrolled out of view, the cards are laid out as if none were active, so the
  // part of the document being read has its cards.
  let activeAt = 0;
  if (ai >= 0) {
    const shift = S.scrollTarget == null ? 0 : S.scrollTarget - $("scroller").scrollTop;
    const top = sc.top - mtop + shift + 12;
    const view = { top, bottom: top + sc.height - 24 };
    const box = cards[ai].box;
    if (!box || (box.bottom > view.top && box.top < view.bottom)) activeAt = activeTop(box, view, cards[ai].h, cards[ai].want);
    else ai = -1;
  }
  const { pos, hidden } = placeCards(cards, { ai, activeAt, floor });
  let bottom = floor;
  cards.forEach((x, i) => {
    x.c.classList.toggle("off", hidden[i]);
    if (!x.c.dataset.placed) {
      // First placement: no slide from the top of the margin.
      x.c.style.transition = "none";
      x.c.style.transform = `translateY(${pos[i]}px)`;
      x.c.offsetHeight;
      x.c.style.transition = "";
      x.c.dataset.placed = "1";
    }
    x.c.style.transform = `translateY(${pos[i]}px)`;
    if (!hidden[i]) bottom = Math.max(bottom, pos[i] + x.h);
  });
  margin.style.minHeight = bottom + 40 + "px";
  renderCommentNav();
}

// ---------- previous / next comment ----------
//
// A fixed control: it never moves or changes width, so repeated clicks need no mouse movement. It
// counts the comments that are shown: resolved ones only while "Show resolved" is on.

const navItems = () => visibleThreads().map((t) => ({ id: t.id, start: S.live.get(t.id)?.start ?? null }));

function renderCommentNav() {
  const items = S.file && S.mode !== "changes" ? commentOrder(navItems()) : [];
  $("commentNav").classList.toggle("on", items.length > 0);
  const i = items.findIndex((x) => x.id === S.active);
  const input = $("commentNavInput");
  input.style.setProperty("--digits", String(items.length).length);
  input.placeholder = i >= 0 ? String(i + 1) : "–";
  if (document.activeElement !== input) input.value = i >= 0 ? String(i + 1) : "";
  $("commentNavTotal").textContent = `/ ${items.length}`;
}

// The source offset of the first comment at or below the top of the view, whatever the mode.
function commentViewPos(items) {
  const top = $("scroller").getBoundingClientRect().top + 8;
  for (const x of commentOrder(items)) {
    const a = x.start != null ? anchorEl(x.id) : null;
    if (a && a.getBoundingClientRect().top >= top) return x.start;
  }
  return Infinity;
}

async function jumpComment(delta) {
  if (!S.file || S.mode === "changes") return;
  const items = navItems();
  const id = jumpTarget(items, S.active, delta, commentViewPos(items));
  if (id) await goToComment(id);
}

// Makes a comment active and brings its text and card into view.
async function goToComment(id) {
  const t = fileThreads().find((x) => x.id === id);
  if (!t) return;
  hideChip();
  setActive(id);
  // A resolved comment that "Show resolved" hides has no card or highlight until it is active.
  if (t.status === "resolved" && !S.showResolved) renderView();
  if (S.mode === "pdf") await paintPdf();
  if (S.active !== id) return;
  const sc = $("scroller");
  if (!S.live.has(id)) {
    // Text no longer found: its card is in the block at the top of the margin; bring that card in.
    const c = $("margin").querySelector(`.detached .card[data-id="${id}"]`);
    const by = c ? c.getBoundingClientRect().top - sc.getBoundingClientRect().top - 12 : -sc.scrollTop;
    return sc.scrollBy({ top: by, behavior: Math.abs(by) > sc.clientHeight * 1.5 ? "instant" : "smooth" });
  }
  centerOn(id);
}

// Scrolls so the comment's text sits mid-screen; its card is centred on the same line, so text and
// card line up. The card layout is told where the view is going, so it does not wait for the glide.
let shiftTimer = null;
function centerOn(id) {
  const sc = $("scroller");
  const box = sc.getBoundingClientRect();
  let a = anchorBox(id);
  if (!a && wantOf.has(id)) {
    const y = $("margin").getBoundingClientRect().top + wantOf.get(id) + 10;
    a = { top: y, bottom: y };
  }
  if (!a) return;
  const want = (a.top + a.bottom) / 2 - (box.top + box.height / 2);
  const to = Math.min(Math.max(sc.scrollTop + want, 0), Math.max(0, sc.scrollHeight - sc.clientHeight));
  const by = to - sc.scrollTop;
  S.scrollTarget = to;
  layoutCards();
  clearTimeout(shiftTimer);
  shiftTimer = setTimeout(() => (S.scrollTarget = null), 1000);
  // Gliding across many pages would hold up the next click; only a nearby comment gets the slide.
  sc.scrollBy({ top: by, behavior: Math.abs(by) > box.height * 1.5 ? "instant" : "smooth" });
}

function markActive() {
  const view = viewEl();
  for (const el of view.querySelectorAll(".hl.on, .pin.on")) el.classList.remove("on");
  if (!S.active) return;
  for (const el of view.querySelectorAll(`[data-ids~="${S.active}"], .pin[data-id="${S.active}"]`)) el.classList.add("on");
}

function setActive(id, fromCard = false) {
  if (S.active === id) return;
  if (S.active === "draft" && id !== "draft") {
    const t = document.querySelector(".card.draft textarea");
    if (!t?.value.trim()) S.draft = null;
  }
  const hadHidden = S.active && !S.showResolved;
  S.active = id;
  if (hadHidden || (S.draft === null && document.querySelector(".card.draft"))) {
    renderView();
  } else {
    for (const c of document.querySelectorAll("#margin .card")) c.classList.toggle("on", c.dataset.id === id);
    markActive();
    layoutCards();
  }
  if (fromCard && id) {
    const a = anchorBox(id);
    const sc = $("scroller").getBoundingClientRect();
    if (a && (a.top < sc.top + 40 || a.bottom > sc.bottom - 40)) centerOn(id);
    requestAnimationFrame(() => document.querySelector(`.card[data-id="${id}"] .composer textarea`)?.focus({ preventScroll: true }));
  }
}

// Clicking a highlight opens its thread.
document.addEventListener("click", (e) => {
  const hl = e.target.closest("#doc .hl, #doc .pin");
  if (hl && S.mode === "read") {
    const ids = (hl.dataset.ids || hl.dataset.id || "").split(" ").filter(Boolean);
    if (ids.length) {
      const next = ids[(ids.indexOf(S.active) + 1) % ids.length];
      setActive(next);
      return;
    }
  }
  if (e.target.closest(".chip-ref[data-file]")) {
    const f = e.target.closest(".chip-ref").dataset.file;
    if (f && S.files.find((x) => x.path === f && x.editable)) openFile(f);
    return;
  }
  if (!e.target.closest(".card, .modal, .add-chip, .comment-nav, .autocomplete, .toast, .top") && S.active && S.active !== "draft") {
    if (!window.getSelection()?.toString()) setActive(null);
  }
});

// Clicking text in the editor that carries a comment selects that comment too.
src.addEventListener("click", () => {
  if (src.selectionStart !== src.selectionEnd) return;
  const p = src.selectionStart;
  // Several comments on this spot: each click moves to the next one, like clicking a highlight.
  const ids = visibleThreads().filter((t) => {
    const r = S.live.get(t.id);
    return r && p >= r.start && p <= r.end && (r.end > r.start || p === r.start);
  }).map((t) => t.id);
  if (ids.length) setActive(ids[(ids.indexOf(S.active) + 1) % ids.length]);
});

async function reply(t, text) {
  try {
    await api("POST", `/api/threads/${t.id}/messages`, { text });
    scheduleRefresh();
  } catch (err) {
    toast(err.message);
  }
}

async function setThreadStatus(t, status) {
  // Resolving the comment in focus (or with none in focus) moves on to the next open one.
  const advance = status === "resolved" && t.file === S.file && (S.active === t.id || !S.active);
  const next = advance ? nextOpen(fileThreads().map((x) => ({ id: x.id, start: S.live.get(x.id)?.start ?? null, open: x.status !== "resolved" })), t.id) : null;
  try {
    await api("PATCH", `/api/threads/${t.id}`, { status });
    if (status === "resolved" && !S.showResolved && S.active === t.id) S.active = null;
    if (advance) {
      // The resolved state shows at once; the refresh that follows only confirms it.
      t.status = "resolved";
      t.resolvedBy = "user";
      if (S.active === t.id) S.active = null;
      renderView();
      if (next && S.mode !== "changes") await goToComment(next);
    }
    scheduleRefresh();
  } catch (err) {
    toast(err.message);
  }
}

async function deleteThread(t) {
  const card = document.querySelector(`.card[data-id="${t.id}"]`);
  card?.classList.add("leaving");
  try {
    await api("DELETE", `/api/threads/${t.id}`);
    if (S.active === t.id) S.active = null;
    S.threads = S.threads.filter((x) => x.id !== t.id);
    setTimeout(() => renderView(), 180);
    toast("Comment deleted");
  } catch (err) {
    card?.classList.remove("leaving");
    toast(err.message);
  }
}

async function editMessage(t, m) {
  const card = document.querySelector(`.card[data-id="${t.id}"]`) || document.querySelector(".modal");
  const msgEl = [...(card?.querySelectorAll(".msg, .bubble") || [])][t.messages.indexOf(m)];
  if (!msgEl) return;
  const c = composer({
    placeholder: "Edit…",
    value: m.text,
    submitLabel: "Save",
    onSubmit: async (v) => {
      await api("PATCH", `/api/threads/${t.id}/messages/${m.id}`, { text: v }).catch((err) => toast(err.message));
      scheduleRefresh();
    },
    onCancel: () => scheduleRefresh(),
  });
  msgEl.replaceChildren(c);
  c.querySelector("textarea").focus({ preventScroll: true });
}

async function deleteMessage(t, m) {
  await api("DELETE", `/api/threads/${t.id}/messages/${m.id}`).catch((err) => toast(err.message));
  scheduleRefresh();
}

// ---------- conversation popup ----------

const modal = $("modal");
let modalId = null;

function openModal(id) {
  const t = S.threads.find((x) => x.id === id);
  if (!t) return;
  const from = document.querySelector(`.card[data-id="${id}"]`)?.getBoundingClientRect();
  modalId = id;
  fillModal(t);
  modal.classList.add("on");
  $("modalBackdrop").classList.add("on");
  if (from) {
    const to = modal.getBoundingClientRect();
    modal.animate([
      { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`, opacity: 0.6 },
      { transform: "none", opacity: 1 },
    ], { duration: 320, easing: "cubic-bezier(.2,.8,.2,1)" });
  }
  requestAnimationFrame(() => modal.querySelector("textarea")?.focus());
}

function fillModal(t) {
  const hadFocus = modal.contains(document.activeElement);
  const r = S.live.get(t.id);
  let ctx = null;
  if (r) {
    const a = Math.max(0, r.start - 220);
    const b = Math.min(S.text.length, r.end + 220);
    ctx = h("div", { class: "modal-ctx", html: (a ? "…" : "") + esc(S.text.slice(a, r.start)) + (r.end > r.start ? `<mark>${esc(S.text.slice(r.start, r.end))}</mark>` : "<mark>▍</mark>") + esc(S.text.slice(r.end, b)) + (b < S.text.length ? "…" : "") });
  }
  const resolved = t.status === "resolved";
  const body = h("div", { class: "modal-body" }, t.messages.map((m) =>
    h("div", { class: "bubble " + (m.author === "ai" ? "ai" : "me") },
      h("div", { class: "msg-who" }, avatar(m.author, true), who(m), h("time", {}, rel(m.at))),
      m.kind === "question" ? h("span", { class: "tagq" }, "Question") : null,
      h("div", { class: "msg-text", html: richText(m.text) }),
      msgMeta(t, m))));
  fill(modal,
    h("div", { class: "modal-head" },
      h("h3", {}, `${t.file}${r ? " · line " + lineOf(S.text, r.start) : ""}`),
      h("button", { class: "btn small " + (resolved ? "" : "ok"), onclick: () => setThreadStatus(t, resolved ? "open" : "resolved") }, resolved ? "Reopen" : "Resolve"),
      h("button", { class: "icon-btn sm", title: "Close (Esc)", html: ICON.x, onclick: () => closeModal() })),
    ctx,
    body,
    h("div", { class: "modal-foot" }, composer({
      key: "modal:" + t.id,
      placeholder: threadKind(t) === "question" ? "Answer the AI…" : "Reply…",
      value: S.replyDrafts.get("modal:" + t.id) || "",
      submitLabel: "Reply",
      onSubmit: (v) => reply(t, v),
      onCancel: () => closeModal(),
    })));
  requestAnimationFrame(() => {
    body.scrollTop = body.scrollHeight;
    if (hadFocus) {
      const ta = modal.querySelector("textarea");
      ta?.focus();
      ta?.setSelectionRange(ta.value.length, ta.value.length);
    }
    const mk = ctx?.querySelector("mark");
    if (mk) ctx.scrollTop = mk.offsetTop - ctx.offsetTop - 40;
  });
}

function closeModal(instant = false) {
  if (!modal.classList.contains("on")) return;
  const id = modalId;
  modalId = null;
  $("modalBackdrop").classList.remove("on");
  const to = document.querySelector(`.card[data-id="${id}"]`)?.getBoundingClientRect();
  if (instant || !to) return modal.classList.remove("on");
  const from = modal.getBoundingClientRect();
  const anim = modal.animate([
    { transform: "none", opacity: 1 },
    { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.width / from.width}, ${to.height / from.height})`, opacity: 0 },
  ], { duration: 240, easing: "cubic-bezier(.4,0,.2,1)" });
  anim.onfinish = () => modal.classList.remove("on");
  if (id) setActive(id);
}

$("modalBackdrop").addEventListener("click", () => closeModal());

// ---------- @ / # / slash-command autocomplete ----------

const ac = $("ac");
let acState = null;

function acPlace(ta, width, height) {
  const r = ta.getBoundingClientRect();
  ac.style.left = Math.max(8, Math.min(window.innerWidth - width - 10, r.left)) + "px";
  const below = r.bottom + 6;
  ac.style.top = (below + height > window.innerHeight ? Math.max(8, r.top - height - 6) : below) + "px";
}

function acInput(ta) {
  const before = ta.value.slice(0, ta.selectionStart);
  const m = /(^|[\s(])([@#])([\w./-]*)$/.exec(before);
  if (!m) return acCommand(ta, before);
  const [, , sigil, q] = m;
  const ql = q.toLowerCase();
  let items;
  if (sigil === "@") {
    items = S.files.filter((f) => f.path.toLowerCase().includes(ql)).slice(0, 40).map((f) => ({ value: f.path, label: f.path.split("/").pop(), hint: f.path }));
  } else {
    const used = new Set(Object.keys(S.tags));
    for (const t of S.threads) for (const msg of t.messages) for (const mm of msg.text.matchAll(/#([\w-]+)/g)) used.add(mm[1]);
    items = [...used].filter((t) => t.toLowerCase().includes(ql)).slice(0, 40).map((t) => ({ value: t, label: t, hint: S.tags[t]?.description || "" }));
  }
  if (!items.length) return acClose();
  acState = { ta, sigil, start: ta.selectionStart - q.length, items, i: 0 };
  ac.classList.remove("cmd", "hint");
  acPlace(ta, 360, 260);
  acRender();
}

// "/" at the start of a comment lists the commands; once one is typed, its parameter help stays
// up while the arguments are written on the first line.
function acCommand(ta, before) {
  const list = /^\/([\w-]*)$/.exec(before);
  if (list) {
    const q = list[1].toLowerCase();
    const items = [...COMMANDS.filter((c) => c.name.startsWith(q)), ...(q.length > 1 ? COMMANDS.filter((c) => !c.name.startsWith(q) && c.name.includes(q)) : [])]
      .map((c) => ({ value: c.name, label: c.name, def: c }));
    if (!items.length) return acClose();
    const keep = acState?.sigil === "/" ? items.findIndex((it) => it.value === acState.items[acState.i]?.value) : -1;
    acState = { ta, sigil: "/", start: 1, items, i: Math.max(0, keep) };
    ac.classList.add("cmd");
    ac.classList.remove("hint");
    acPlace(ta, 560, 300);
    return acRender();
  }
  const typed = !before.includes("\n") && /^\/([\w-]+)\s/.exec(before);
  const def = typed && findCommand(typed[1]);
  if (!def) return acClose();
  acState = { ta, hint: def };
  ac.classList.add("cmd", "hint");
  acPlace(ta, 300, 220);
  ac.replaceChildren(cmdDetail(def));
  ac.classList.add("on");
}

function cmdDetail(c) {
  return h("div", { class: "ac-detail" },
    h("div", { class: "sig" }, h("b", {}, "/" + c.name), c.args ? h("span", {}, " " + c.args) : null),
    h("p", {}, c.summary),
    h("span", { class: "act act-" + c.action }, ACTION_LABEL[c.action]),
    h("dl", {}, ...c.params.flatMap((p) => [
      h("dt", {}, p.name, p.optional ? h("small", {}, " optional") : null),
      h("dd", {}, p.desc)])),
    h("div", { class: "ex" }, ...c.examples.map((e) => h("code", {}, e))));
}

function acRender() {
  if (acState.sigil === "/") {
    const list = h("div", { class: "ac-list" }, ...acState.items.map((it, k) =>
      h("div", { class: "ac-item" + (k === acState.i ? " on" : ""), onmousedown: (e) => (e.preventDefault(), acPick(k)),
        onmousemove: () => k !== acState.i && ((acState.i = k), acRender()) },
        h("span", { class: "sym" }, "/"), h("span", {}, it.label), h("small", {}, it.def.summary))));
    ac.replaceChildren(list, cmdDetail(acState.items[acState.i].def));
    ac.classList.add("on");
    list.children[acState.i]?.scrollIntoView({ block: "nearest" });
    return;
  }
  ac.replaceChildren(...acState.items.map((it, k) =>
    h("div", { class: "ac-item" + (k === acState.i ? " on" : ""), onmousedown: (e) => (e.preventDefault(), acPick(k)) },
      h("span", { class: "sym" }, acState.sigil), h("span", {}, it.label), it.hint && it.hint !== it.label ? h("small", {}, it.hint) : null)));
  ac.classList.add("on");
  ac.children[acState.i]?.scrollIntoView({ block: "nearest" });
}

function acPick(k) {
  const { ta, start, items } = acState;
  const v = items[k].value;
  const end = ta.selectionStart;
  ta.setSelectionRange(start, end);
  if (!document.execCommand("insertText", false, v + " ")) ta.setRangeText(v + " ", start, end, "end");
  acClose();
  ta.dispatchEvent(new Event("input"));
}

function acClose() {
  acState = null;
  ac.classList.remove("on");
}

function acKeydown(e) {
  if (!acState || e.target !== acState.ta) return false;
  if (acState.hint) {
    if (e.key !== "Escape") return false;
    e.preventDefault();
    e.stopPropagation();
    acClose();
    return true;
  }
  if (e.metaKey || e.ctrlKey) {
    acClose();
    return false;
  }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    acState.i = (acState.i + (e.key === "ArrowDown" ? 1 : -1) + acState.items.length) % acState.items.length;
    acRender();
    return true;
  }
  if (e.key === "Enter" || e.key === "Tab") {
    e.preventDefault();
    acPick(acState.i);
    return true;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    acClose();
    return true;
  }
  return false;
}

// ---------- changes view ----------

function renderChanges() {
  const box = $("changes");
  if (!hasChanges()) return box.replaceChildren();
  // Leave a change that is being edited alone, so a background refresh does not eat the user's typing.
  if (box.dataset.editFile === S.file && box.querySelector(".hunk-edit")) return;
  delete box.dataset.editFile;
  const hunks = diffLines(S.baseline, S.text);
  const lines = splitLines(S.text);
  const kids = [h("div", { class: "changes-head" },
    h("div", { style: "flex:1" }, h("h3", {}, `${hunks.length} change${hunks.length === 1 ? "" : "s"} by the AI`), h("p", {}, "Hover a change to accept, edit or revert it. Accepted changes stay; reverted ones go back to your text.")),
    h("button", { class: "btn small", html: ICON.undo + "<span>Revert all</span>", onclick: () => revertAll() }),
    h("button", { class: "btn primary small", html: ICON.check + "<span>Accept all</span>", onclick: () => acceptAll() }))];
  const CTX = 3;
  let at = 0;
  const ctxLines = (from, to) => {
    const out = [];
    const n = to - from;
    if (n > CTX * 2 + 1) {
      for (let i = from; i < from + (from === 0 ? 0 : CTX); i++) out.push(lineEl(lines[i], "ctx"));
      const hidden = lines.slice(from + (from === 0 ? 0 : CTX), to - CTX);
      const fold = h("button", { class: "fold" }, `⋯ ${hidden.length} unchanged line${hidden.length === 1 ? "" : "s"}`);
      fold.onclick = () => fold.replaceWith(...hidden.map((l) => lineEl(l, "ctx")));
      out.push(fold);
      for (let i = to - CTX; i < to; i++) out.push(lineEl(lines[i], "ctx"));
    } else for (let i = from; i < to; i++) out.push(lineEl(lines[i], "ctx"));
    return out;
  };
  hunks.forEach((hk) => {
    kids.push(...ctxLines(at, hk.bStart));
    const rows = [];
    const paired = hk.removed.length === hk.added.length;
    hk.removed.forEach((l, k) => rows.push(paired ? wordLine(l, hk.added[k], "del") : lineEl(l, "del")));
    hk.added.forEach((l, k) => rows.push(paired ? wordLine(hk.removed[k], l, "ins") : lineEl(l, "ins")));
    const el = h("div", { class: "hunk" },
      h("div", { class: "hunk-bar" },
        h("button", { class: "btn small", html: ICON.undo + "<span>Revert</span>", onclick: () => revertOne(hk, el) }),
        h("button", { class: "btn small", html: ICON.edit + "<span>Edit</span>", onclick: () => editOne(hk, el, lines) }),
        h("button", { class: "btn primary small", html: ICON.check + "<span>Accept</span>", onclick: () => acceptOne(hk, el) })),
      rows);
    kids.push(el);
    at = hk.bEnd;
  });
  const tail = ctxLines(at, lines.length);
  kids.push(...tail.slice(0, Math.min(tail.length, CTX + 1)));
  box.replaceChildren(...kids);
}

const lineEl = (l, cls) => h("div", { class: "ln " + cls }, (l ?? "").replace(/\n$/, ""));

function wordLine(a, b, side) {
  const parts = diffWords((a ?? "").replace(/\n$/, ""), (b ?? "").replace(/\n$/, ""));
  const el = h("div", { class: "ln " + side });
  for (const p of parts) {
    if (p.t === "=") el.append(p.s);
    else if (p.t === "-" && side === "del") el.append(h("span", { class: "w-del" }, p.s));
    else if (p.t === "+" && side === "ins") el.append(h("span", { class: "w-ins" }, p.s));
  }
  return el;
}

async function acceptOne(hk, el) {
  el?.classList.add("gone");
  const next = acceptHunk(S.baseline, hk);
  await api("POST", "/api/baseline", { path: S.file, text: next }).catch((err) => toast(err.message));
  S.baseline = next === S.text ? null : next;
  afterReview();
}

async function revertOne(hk, el) {
  el?.classList.add("gone");
  const next = revertHunk(S.text, hk);
  try {
    const r = await api("PUT", "/api/file", { path: S.file, text: next, baseHash: S.hash });
    S.hash = r.hash;
    const map = offsetMapper(S.text, next);
    for (const [id, rr] of S.live) S.live.set(id, mapRange(map, rr.start, rr.end));
    S.text = next;
    if (S.baseline === next) S.baseline = null;
    afterReview();
  } catch (err) {
    toast(err.message);
    renderChanges();
  }
}

// Edit the AI's version of one change in place. The result is written to the file like any other edit;
// the baseline stays, so the change keeps showing against the original (and disappears if you restore it).
function editOne(hk, el, lines) {
  const box = $("changes");
  const orig = hk.added.join("");
  const ta = h("textarea", { class: "hunk-edit", spellcheck: "true", "aria-label": "Edit this change" });
  ta.value = orig.replace(/\n$/, "");
  const fit = () => ((ta.style.height = "auto"), (ta.style.height = ta.scrollHeight + 2 + "px"));
  const close = () => {
    delete box.dataset.editFile;
    box.replaceChildren();
    renderChanges();
  };
  const save = async () => {
    let val = ta.value;
    if (val && orig.endsWith("\n") && !val.endsWith("\n")) val += "\n";
    if (val === orig) return close();
    const next = lines.slice(0, hk.bStart).join("") + val + lines.slice(hk.bEnd).join("");
    try {
      const r = await api("PUT", "/api/file", { path: S.file, text: next, baseHash: S.hash });
      S.hash = r.hash;
      const map = offsetMapper(S.text, next);
      for (const [id, rr] of S.live) S.live.set(id, mapRange(map, rr.start, rr.end));
      S.text = next;
      if (S.baseline === next) S.baseline = null;
      delete box.dataset.editFile;
      box.replaceChildren();
      afterReview();
    } catch (err) {
      toast(err.message);
    }
  };
  ta.addEventListener("input", fit);
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Escape") return e.preventDefault(), e.stopPropagation(), close();
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) return e.preventDefault(), save();
  });
  box.dataset.editFile = S.file;
  el.classList.add("editing");
  el.replaceChildren(
    ...hk.removed.map((l) => lineEl(l, "del")),
    h("div", { class: "hunk-edit-box" }, ta,
      h("div", { class: "hunk-edit-bar" },
        h("span", {}, "Edit the AI's version. Ctrl/⌘ Enter to save, Esc to cancel."),
        h("button", { class: "btn small", onclick: close }, "Cancel"),
        h("button", { class: "btn primary small", html: ICON.check + "<span>Save</span>", onclick: save }))));
  fit();
  ta.focus();
}

async function acceptAll() {
  await api("POST", "/api/baseline", { path: S.file, text: null }).catch((err) => toast(err.message));
  S.baseline = null;
  toast("Accepted");
  afterReview();
}

async function revertAll() {
  const base = S.baseline;
  try {
    const r = await api("PUT", "/api/file", { path: S.file, text: base, baseHash: S.hash });
    S.hash = r.hash;
    S.text = base;
    S.baseline = null;
    resolveAll();
    await api("POST", "/api/baseline", { path: S.file, text: null });
    toast("Reverted");
    afterReview();
  } catch (err) {
    toast(err.message);
  }
}

function afterReview() {
  setTimeout(() => {
    if (!hasChanges()) {
      S.baselines.delete(S.file);
      renderSidebar();
      setMode(modesFor()[0]);
      updateLock();
    } else {
      renderModes();
      renderChanges();
    }
  }, 220);
}

// ---------- PDF ----------

let pdfTimer = null;
function schedulePdf() {
  clearTimeout(pdfTimer);
  pdfTimer = setTimeout(compilePdf, 1200);
}

let pdfCompile = 0;
// Rendered pages per file. A file whose PDF is unchanged (same url: the server stamps it with the
// build time, and does not rebuild when nothing changed) comes back from here without a render.
const pdfCache = new Map();
async function compilePdf() {
  if (S.mode !== "pdf" || !S.file) return;
  const run = ++pdfCompile;
  const file = S.file;
  const pages = $("pdfPages");
  const hit = pdfCache.get(file);
  // Show the last render at once while the server confirms it is current.
  if (hit && hit.width === pdfWidth() && !pages.querySelector(".pdf-page")) {
    pages.replaceChildren(...hit.pages);
    S.pdfUrl = hit.url;
    S.pdfHash = hit.hash;
    if (S.pdfScroll != null) {
      $("scroller").scrollTo({ top: S.pdfScroll, behavior: "instant" });
      S.pdfScroll = null;
    }
    paintPdf();
    renderCards();
  }
  if (S.dirty) await save();
  const status = $("pdfStatus");
  const showing = !!pages.querySelector(".pdf-page");
  if (!showing) status.replaceChildren(h("span", { class: "agent-pill working" }, h("i"), h("span", {}, "Compiling…")));
  try {
    const r = await api("POST", "/api/latex", { path: file });
    if (run !== pdfCompile || S.file !== file) return;
    if (r.ok) {
      const sc = $("scroller");
      const top = S.pdfScroll ?? sc.scrollTop;
      S.pdfScroll = null;
      const cur = pdfCache.get(file);
      let built;
      if (cur && cur.url === r.pdf && cur.width === pdfWidth() && pages.querySelector(".pdf-page")) {
        status.replaceChildren();
        S.pdfUrl = r.pdf;
        S.pdfHash = S.hash;
        cur.hash = S.hash;
        paintPdf();
        updatePosSoon();
        return;
      }
      S.pdfUrl = r.pdf;
      built = await renderPdf(r.pdf, pdfWidth());
      if (run !== pdfCompile || S.mode !== "pdf" || S.file !== file) return;
      pdfCache.set(file, { url: r.pdf, width: pdfWidth(), pages: built, hash: S.hash });
      pages.replaceChildren(...built);
      status.replaceChildren();
      S.pdfBoxes = new Map();
      S.pdfHash = S.hash;
      sc.scrollTo({ top, behavior: "instant" });
      renderCards();
      paintPdf();
      updatePosSoon();
      refreshFindSoon();
    } else {
      pdfCache.delete(file);
      const line = r.error?.line;
      status.replaceChildren(h("div", { class: "pdf-error" },
        h("b", {}, "LaTeX error"), h("span", { style: "flex:1" }, `${r.error?.message || "failed"}${line ? ` (line ${line})` : ""}`),
        line ? h("button", { class: "btn small", onclick: () => goToLine(line) }, "Show line") : null));
    }
  } catch (err) {
    status.replaceChildren(h("div", { class: "pdf-error" }, h("b", {}, "Error"), err.message));
  }
}

// The PDF follows the reading-size setting: A+/A- zoom the pages, not the browser, so the
// comment margin stays at normal size next to enlarged text.
const PDF_BASE_W = 860;
const PDF_BASE_SIZE = 17.5;
function pdfZoom() {
  return R.size / PDF_BASE_SIZE;
}
function pdfWidth() {
  if (SP.on && S.mode === "pdf" && SP.w) return SP.w;
  return Math.round(PDF_BASE_W * pdfZoom());
}

let pdfZoomTimer = null;
function schedulePdfZoom() {
  if (S.mode !== "pdf" || !S.pdfUrl || !$("pdfPages").querySelector(".pdf-page")) return;
  clearTimeout(pdfZoomTimer);
  pdfZoomTimer = setTimeout(async () => {
    const run = ++pdfCompile;
    const sc = $("scroller");
    const pages = $("pdfPages");
    const before = sc.scrollHeight - sc.clientHeight;
    const frac = before > 0 ? sc.scrollTop / before : 0;
    try {
      const built = await renderPdf(S.pdfUrl, pdfWidth());
      if (run !== pdfCompile || S.mode !== "pdf") return;
      pages.replaceChildren(...built);
      pdfCache.set(S.file, { url: S.pdfUrl, width: pdfWidth(), pages: built, hash: S.pdfHash });
      const after = sc.scrollHeight - sc.clientHeight;
      sc.scrollTo({ top: frac * after, behavior: "instant" });
      renderCards();
      paintPdf();
      updatePosSoon();
      refreshFindSoon();
    } catch {}
  }, 150);
}

// ---------- comments on the PDF ----------
// Highlights come from SyncTeX (source line -> boxes on the page). A comment made on the PDF
// also stores the exact rectangles that were selected; those win while the source is unchanged.

let pdfPaint = 0;
// A page's height in PDF units (the unit SyncTeX boxes use).
function pageHeight(n) {
  const el = $("pdfPages").querySelector(`.pdf-page[data-page="${n}"]`);
  return el ? parseFloat(el.style.height) / Number(el.dataset.scale) : 0;
}

async function paintPdf() {
  const root = $("pdfPages");
  if (!root.querySelector(".pdf-page")) return;
  const run = ++pdfPaint;
  const items = rangesForRender().map((r) => {
    const t = S.threads.find((x) => x.id === r.id);
    const pdf = r.id === "draft" ? S.draft?.pdf : t?.pdf;
    const exact = pdf?.rects?.length && pdf.textHash === S.hash && S.pdfHash === S.hash ? pdf.rects : null;
    const la = lineOf(S.text, r.start);
    const lb = r.end > r.start ? lineOf(S.text, r.end - 1) : la;
    return { ...r, exact, la, lb: Math.min(lb, la + 80) };
  });
  // Lines such as \] or \begin{center} produce nothing on the page; then the nearest line after
  // (or before) that does stands in, so the card still sits next to the right spot.
  const near = (it) => [...Array(6).keys()].slice(1).flatMap((d) => [it.lb + d, it.la - d]).filter((l) => l > 0);
  const need = new Set();
  for (const it of items) if (!it.exact) for (const l of [...Array(it.lb - it.la + 1).keys()].map((k) => it.la + k).concat(near(it))) if (!S.pdfBoxes?.has(l)) need.add(l);
  if (need.size && S.synctex) {
    try {
      const { boxes } = await api("POST", "/api/synctex", { op: "view", path: S.file, lines: [...need] });
      for (const l of need) S.pdfBoxes.set(l, boxes[l] || []);
    } catch {}
  }
  if (run !== pdfPaint || S.mode !== "pdf") return;
  paintMarks(root, items.map((it) => {
    let rects = it.exact;
    if (!rects) {
      rects = [];
      for (let l = it.la; l <= it.lb; l++) rects.push(...(S.pdfBoxes?.get(l) || []));
      for (const l of rects.length ? [] : near(it)) {
        const b = S.pdfBoxes?.get(l) || [];
        if (b.length) {
          rects = l < it.la ? b.slice(-1) : b.slice(0, 1);
          break;
        }
      }
    }
    if (!it.exact) rects = mainCluster(rects, pageHeight);
    return { id: it.id, kind: it.kind, rects, pin: it.start === it.end };
  }));
  markActive();
  layoutCards();
}

async function pdfLine(page, x, y) {
  const { hit } = await api("POST", "/api/synctex", { op: "edit", path: S.file, page, x, y });
  if (!hit || (hit.file && !hit.file.endsWith("/" + S.file.split("/").pop()))) return null;
  return hit.line;
}

async function pdfMouseUp(e) {
  if (e.target.closest(".card, .add-chip, .comment-nav, .modal, .top, .sidebar, .autocomplete")) return;
  const root = $("pdfPages");
  const sel = window.getSelection();
  const moved = mouseDownAt && Math.hypot(e.clientX - mouseDownAt.x, e.clientY - mouseDownAt.y) > 4;
  try {
    if (sel.rangeCount && !sel.isCollapsed && root.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      const quote = sel.toString().replace(/\s+/g, " ").trim();
      const rects = rangeRects(root, range);
      if (!quote || !rects.length) return hideChip();
      const top = range.getBoundingClientRect().top;
      const a = rects[0];
      const b = rects[rects.length - 1];
      const [la, lb] = await Promise.all([pdfLine(a.page, a.x + 1, a.y + a.h / 2), pdfLine(b.page, b.x + b.w - 1, b.y + b.h / 2)]);
      if (!la) return toast("Couldn't find that text in the source. Comment on it in Source instead.");
      const m = matchInSource(S.text, quote, la, lb ?? la);
      return showChip({ start: m.start, end: m.end, pdf: { quote, rects, textHash: S.hash } }, top);
    }
    if (moved || !e.target.closest(".pdf-page")) return hideChip();
    const hits = marksAt(root, e.clientX, e.clientY);
    if (hits.length) {
      hideChip();
      return setActive(hits[(hits.indexOf(S.active) + 1) % hits.length]);
    }
    const pageEl = pageAt(root, e.clientX, e.clientY);
    const p = toPdf(pageEl, e.clientX, e.clientY);
    const line = await pdfLine(p.page, p.x, p.y);
    if (!line) return hideChip();
    const c = caretAt(e.clientX, e.clientY);
    const t = c?.node?.nodeType === Node.TEXT_NODE ? c.node.textContent : "";
    const word = (t.slice(0, c?.offset ?? 0).match(/[\p{L}\p{N}]+$/u)?.[0] || "") + (t.slice(c?.offset ?? 0).match(/^[\p{L}\p{N}]+/u)?.[0] || "");
    const pos = pointInSource(S.text, word, line);
    const span = e.target.closest(".textLayer span");
    const r = span ? span.getBoundingClientRect() : null;
    const at = r ? toPdf(pageEl, e.clientX, r.top) : { ...p, y: p.y - 6 };
    showChip({ start: pos, end: pos, pdf: { quote: "", rects: [{ page: p.page, x: at.x, y: at.y, w: 1, h: r ? r.height / Number(pageEl.dataset.scale) : 12 }], textHash: S.hash } }, e.clientY - 12);
  } catch (err) {
    toast(err.message);
  }
}

function goToLine(n) {
  setMode("edit");
  const lines = S.text.split("\n");
  const start = lines.slice(0, n - 1).join("\n").length + (n > 1 ? 1 : 0);
  const end = start + (lines[n - 1] || "").length;
  src.focus();
  src.setSelectionRange(start, end);
  const r = backdropRect(start);
  const sc = $("scroller");
  sc.scrollBy({ top: r.top - sc.getBoundingClientRect().top - 200 });
}

// ---------- send ----------

// With a standing instruction set, Send asks first: it is easy to forget one is on.
function send() {
  if (!S.pending) return toast("Nothing to send yet. Add a comment first.");
  if (S.brief) return openSendConfirm();
  return submit(true);
}

async function submit(withBrief) {
  closeSendConfirm();
  if (S.dirty) await save();
  const btn = $("sendBtn");
  btn.animate([{ transform: "scale(1)" }, { transform: "scale(0.95)" }, { transform: "scale(1)" }], { duration: 260, easing: "ease-out" });
  try {
    const r = await api("POST", "/api/submit", { withBrief });
    const n = `${r.threads} comment${r.threads === 1 ? "" : "s"}`;
    const extra = withBrief && S.brief ? " with your instruction" : "";
    toast(r.agentWaiting ? `Sent ${n} to the AI${extra}` : `Queued ${n}${extra}. The AI gets them as soon as it listens.`);
    scheduleRefresh();
  } catch (err) {
    toast(err.message);
  }
}

// ---------- standing instruction ----------

const briefBox = $("brief");
const confirmBox = $("sendConfirm");
let briefTimer = null;

function renderBrief() {
  const on = !!S.brief;
  const btn = $("briefBtn");
  btn.classList.toggle("on", on);
  $("briefLabel").textContent = on ? briefLabel(S.brief, S.briefPresets) : "Instruction";
  btn.title = on ? `Instruction sent with every comment:\n${S.brief.text}${S.brief.target ? `\n→ ${S.brief.target}` : ""}` : "Set an instruction sent with every comment";
  // Never overwrite what the user is typing with the server's echo of it.
  if (!briefBox.contains(document.activeElement) && !briefTimer) {
    $("briefText").value = S.brief?.text ?? "";
    $("briefTarget").value = S.brief?.target ?? "";
  }
  renderBriefPresets();
}

function renderBriefPresets() {
  const cur = $("briefText").value.trim();
  const chip = (p, own) => h("button", {
    class: "brief-chip" + (p.text === cur ? " on" : "") + (own ? " own" : ""),
    title: p.text + (p.target ? `\n→ ${p.target}` : ""),
    onclick: () => {
      $("briefText").value = p.text;
      $("briefTarget").value = p.target ?? "";
      saveBriefSoon(0);
      renderBriefPresets();
    },
  }, p.name, own ? h("span", {
    class: "x", role: "button", title: "Delete this preset", html: ICON.x,
    onclick: async (e) => {
      e.stopPropagation();
      try {
        await api("DELETE", "/api/brief-presets/" + p.id);
        scheduleRefresh();
      } catch (err) {
        toast(err.message);
      }
    },
  }) : null);
  fill($("briefPresets"), BRIEF_PRESETS.map((p) => chip(p, false)), S.briefPresets.map((p) => chip(p, true)));
}

function saveBriefSoon(ms = 500) {
  clearTimeout(briefTimer);
  $("briefSaved").textContent = "";
  briefTimer = setTimeout(async () => {
    briefTimer = null;
    try {
      const r = await api("PUT", "/api/brief", { text: $("briefText").value, target: $("briefTarget").value });
      S.brief = r.brief;
      $("briefSaved").textContent = r.brief ? "Saved" : "Off";
      renderBrief();
    } catch (err) {
      $("briefSaved").textContent = err.message;
    }
  }, ms);
}

function openBrief() {
  closeSendConfirm();
  $("reading").classList.remove("open");
  $("briefFiles").replaceChildren(...S.files.filter((f) => f.editable).map((f) => h("option", { value: f.path })));
  $("briefSaved").textContent = "";
  briefBox.classList.add("open");
  $("briefBtn").setAttribute("aria-expanded", "true");
  renderBrief();
  $("briefText").focus();
}

function closeBrief() {
  if (!briefBox.classList.contains("open")) return;
  briefBox.classList.remove("open");
  $("briefBtn").setAttribute("aria-expanded", "false");
  $("briefNameWrap").classList.remove("on");
  // Flush a pending save rather than drop the last keystrokes.
  if (briefTimer) saveBriefSoon(0);
}

async function saveBriefPreset() {
  const wrap = $("briefNameWrap");
  if (!wrap.classList.contains("on")) {
    wrap.classList.add("on");
    return $("briefName").focus();
  }
  const name = $("briefName").value.trim();
  if (!name) return $("briefName").focus();
  try {
    await api("POST", "/api/brief-presets", { name, text: $("briefText").value, target: $("briefTarget").value });
    $("briefName").value = "";
    wrap.classList.remove("on");
    $("briefSaved").textContent = `Saved preset "${name}"`;
    scheduleRefresh();
  } catch (err) {
    $("briefSaved").textContent = err.message;
  }
}

function openSendConfirm() {
  closeBrief();
  const n = `${S.pending} comment${S.pending === 1 ? "" : "s"}`;
  fill(confirmBox,
    h("h4", {}, `Send ${n} with your instruction?`),
    S.brief.text ? h("blockquote", {}, S.brief.text) : null,
    S.brief.target ? h("div", { class: "sc-target" }, "Target file: ", h("code", {}, S.brief.target)) : null,
    h("div", { class: "sc-foot" },
      h("button", { class: "btn small ghost", onclick: () => openBrief() }, "Edit"),
      h("button", { class: "btn small ghost", onclick: () => submit(false) }, "Send without it"),
      h("button", { class: "btn small primary", id: "scSend", onclick: () => submit(true) }, "Send")));
  confirmBox.classList.add("open");
  $("scSend").focus();
}

function closeSendConfirm() {
  confirmBox.classList.remove("open");
}

// ---------- toasts ----------

function toast(text, { action, onAction, ms = 4200 } = {}) {
  const t = h("div", { class: "toast" }, h("span", {}, text),
    action ? h("button", { class: "btn small", onclick: () => (onAction?.(), dismiss()) }, action) : null);
  const dismiss = () => {
    t.classList.add("out");
    setTimeout(() => t.remove(), 260);
  };
  $("toasts").append(t);
  while ($("toasts").children.length > 3) $("toasts").firstChild.remove();
  setTimeout(dismiss, ms);
}

// ---------- quick search (⌘K / Ctrl-K) ----------

const palette = $("palette");
let pal = null;
let palTimer = null;

// { text: true } is ⌘⇧F: search inside every file only, seeded with the selection.
function openPalette({ text = false, q = "" } = {}) {
  const input = $("paletteInput");
  input.placeholder = text ? "Search in all files…" : "Go to a file, or search the text…";
  if (text && q && !q.includes("\n") && q.length < 200) input.value = q;
  if (palette.classList.contains("on")) {
    pal.textOnly = text;
    paletteSearch();
    return input.select();
  }
  pal = { items: [], i: 0, seq: 0, textOnly: text };
  palette.classList.toggle("text-only", text);
  palette.classList.add("on");
  $("paletteBackdrop").classList.add("on");
  paletteSearch();
  input.focus();
  input.select();
  requestAnimationFrame(() => input.select());
}

function closePalette() {
  clearTimeout(palTimer);
  pal = null;
  if (!palette.classList.contains("on")) return;
  palette.classList.remove("on");
  $("paletteBackdrop").classList.remove("on");
}

// Files whose path contains the query; a hit on the file name itself ranks above one on the folder.
function fileHits(q) {
  const files = S.files.filter((f) => f.editable);
  if (!q) return files.slice(0, 12).map((f) => ({ type: "file", path: f.path }));
  const needle = q.toLowerCase();
  return files
    .map((f) => ({ f, at: f.path.toLowerCase().indexOf(needle) }))
    .filter((x) => x.at !== -1)
    .map((x) => ({ ...x, base: x.at > x.f.path.lastIndexOf("/") }))
    .sort((a, b) => b.base - a.base || a.at - b.at)
    .slice(0, 12)
    .map((x) => ({ type: "file", path: x.f.path }));
}

function paletteSearch() {
  if (!pal) return;
  const q = $("paletteInput").value.trim();
  const files = pal.textOnly ? [] : fileHits(q);
  pal.items = files;
  pal.i = 0;
  clearTimeout(palTimer);
  if (q.length < 2) return renderPalette(q, pal.textOnly ? "type at least 2 characters" : "");
  renderPalette(q, "searching the text…");
  const seq = ++pal.seq;
  palTimer = setTimeout(async () => {
    let hits = [];
    try {
      hits = (await api("GET", "/api/search?q=" + encodeURIComponent(q))).hits;
    } catch {
      if (pal?.seq === seq) renderPalette(q, "text search failed");
      return;
    }
    if (!pal || pal.seq !== seq) return;
    pal.items = [...files, ...hits.map((x) => ({ ...x, type: "text" }))];
    pal.i = Math.min(pal.i, Math.max(0, pal.items.length - 1));
    renderPalette(q, hits.length ? `${hits.length} text hit${hits.length === 1 ? "" : "s"}` : "no text hits");
  }, 160);
}

function renderPalette(q, hint) {
  const list = $("paletteList");
  $("paletteHint").textContent = hint;
  if (!pal.items.length) {
    const none = pal.textOnly
      ? q.length < 2 ? "Type to search every file" : hint.startsWith("searching") ? "Searching…" : "Nothing matches"
      : q ? "Nothing matches" : "No files to open";
    list.replaceChildren(h("div", { class: "pal-none" }, none));
    return;
  }
  const kids = [];
  let section = null;
  pal.items.forEach((it, i) => {
    if (it.type !== section) {
      section = it.type;
      kids.push(h("div", { class: "pal-head" }, section === "file" ? "Files" : "In the text"));
    }
    const row = h("button", {
      class: "pal-row" + (i === pal.i ? " on" : ""), "data-i": i,
      onclick: () => openHit(it),
      onmousemove: () => setPalIndex(i),
    },
      h("span", { class: "pal-ic", html: it.type === "file" ? ICON.file : ICON.quote }),
      it.type === "file"
        ? h("span", { class: "pal-main" }, mark(it.path, q))
        : h("span", { class: "pal-main" },
            h("span", { class: "pal-snip", html: esc(it.snippet.slice(0, it.mark[0])) + "<b>" + esc(it.snippet.slice(it.mark[0], it.mark[1])) + "</b>" + esc(it.snippet.slice(it.mark[1])) }),
            h("span", { class: "pal-where" }, `${it.path} · line ${it.line}`)));
    kids.push(row);
  });
  list.replaceChildren(...kids);
}

// Query matches bolded inside a plain string.
function mark(text, q) {
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (at === -1) return h("span", {}, text);
  return h("span", { html: esc(text.slice(0, at)) + "<b>" + esc(text.slice(at, at + q.length)) + "</b>" + esc(text.slice(at + q.length)) });
}

function setPalIndex(i) {
  if (!pal || !pal.items.length) return;
  pal.i = (i + pal.items.length) % pal.items.length;
  const list = $("paletteList");
  for (const r of list.querySelectorAll(".pal-row")) r.classList.toggle("on", Number(r.dataset.i) === pal.i);
  list.querySelector(".pal-row.on")?.scrollIntoView({ block: "nearest" });
}

function paletteKeydown(e) {
  if (!pal) return;
  if (e.key === "Escape") return e.preventDefault(), closePalette();
  if (e.key === "ArrowDown") return e.preventDefault(), setPalIndex(pal.i + 1);
  if (e.key === "ArrowUp") return e.preventDefault(), setPalIndex(pal.i - 1);
  if (e.key === "Enter") {
    e.preventDefault();
    const it = pal.items[pal.i];
    if (it) openHit(it);
  }
}

async function openHit(it) {
  closePalette();
  if (it.path !== S.file) await openFile(it.path);
  if (it.type === "text") revealOffset(it.start, it.end);
}

// Scroll a source range into view and select it, in whichever mode can show it.
function revealOffset(start, end) {
  const a = Math.min(start, S.text.length);
  const b = Math.min(end, S.text.length);
  const sc = $("scroller");
  if (S.mode === "read") {
    const r = selectSource(a, b);
    if (r) return void sc.scrollBy({ top: r.getBoundingClientRect().top - sc.getBoundingClientRect().top - 160, behavior: "instant" });
  }
  if (S.mode !== "edit") {
    if (!modesFor().includes("edit")) return;
    setMode("edit");
  }
  src.focus();
  src.setSelectionRange(a, b);
  const r = backdropRect(a);
  sc.scrollBy({ top: r.top - sc.getBoundingClientRect().top - 180, behavior: "instant" });
}

// ---------- position counter: page in the PDF, line elsewhere (⌃G: go to line) ----------

const pos = { unit: null, total: 0, goLine: false, raf: 0, text: null, starts: [0] };

function lineStarts() {
  if (pos.text !== S.text) {
    pos.text = S.text;
    pos.starts = [0];
    for (let i = 0; i < S.text.length; i++) if (S.text.charCodeAt(i) === 10) pos.starts.push(i + 1);
  }
  return pos.starts;
}

// 1-based line holding a source offset.
function lineAt(offset) {
  const st = lineStarts();
  let lo = 0;
  let hi = st.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (st[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

// The topmost source line still on screen in the editor, measured on the backdrop.
function editTopLine() {
  const top = $("scroller").getBoundingClientRect().top + 4;
  const st = lineStarts();
  let lo = 0;
  let hi = st.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (backdropRect(st[mid]).top <= top) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function pdfPageEls() {
  return [...$("pdfPages").querySelectorAll(".pdf-page")];
}

// The page that fills the upper part of the view.
function pdfCurrentPage(pages) {
  const sc = $("scroller").getBoundingClientRect();
  const y = sc.top + sc.height * 0.35;
  let cur = 1;
  for (const p of pages) {
    if (p.getBoundingClientRect().top <= y) cur = Number(p.dataset.page);
    else break;
  }
  return cur;
}

function updatePos() {
  const el = $("pos");
  const input = $("posInput");
  const pages = S.mode === "pdf" ? pdfPageEls() : [];
  const shown = Boolean(S.file) && (pos.goLine || S.mode === "read" || S.mode === "edit" || pages.length > 0);
  el.classList.toggle("on", shown);
  if (!shown) return;
  const unit = !pos.goLine && S.mode === "pdf" ? "page" : "line";
  let cur = "";
  let total;
  if (unit === "page") {
    total = pages.length;
    cur = pdfCurrentPage(pages);
  } else {
    total = lineStarts().length;
    if (S.mode === "edit") cur = editTopLine();
    else if (S.mode === "read") cur = lineAt(viewOffset());
  }
  pos.unit = unit;
  pos.total = total;
  $("posUnit").textContent = unit === "page" ? "Page" : "Line";
  $("posTotal").textContent = "/ " + total;
  input.style.setProperty("--digits", String(total).length);
  input.placeholder = String(cur);
  if (document.activeElement !== input) input.value = String(cur);
}

function updatePosSoon() {
  if (pos.raf) return;
  pos.raf = requestAnimationFrame(() => {
    pos.raf = 0;
    updatePos();
  });
}

// ⌃G: the counter switches to lines (also over the PDF) and takes the keyboard.
function openGoLine() {
  if (!S.file) return;
  pos.goLine = true;
  updatePos();
  const input = $("posInput");
  input.value = "";
  input.focus();
}

function jumpToPage(n) {
  const pages = pdfPageEls();
  if (!pages.length) return;
  const p = pages[Math.max(1, Math.min(n, pages.length)) - 1];
  const sc = $("scroller");
  sc.scrollBy({ top: p.getBoundingClientRect().top - sc.getBoundingClientRect().top - 12, behavior: "instant" });
}

async function jumpToLine(n) {
  const total = lineStarts().length;
  n = Math.max(1, Math.min(n, total));
  const sc = $("scroller");
  if (S.mode === "pdf") {
    // SyncTeX knows where a source line landed; blank lines produce nothing, so try the next few.
    if (S.synctex && pdfPageEls().length) {
      const lines = [0, 1, 2, 3, 4, 5, -1, -2].map((d) => n + d).filter((l) => l >= 1 && l <= total);
      try {
        const { boxes } = await api("POST", "/api/synctex", { op: "view", path: S.file, lines });
        for (const l of lines) {
          const b = boxes[l]?.[0];
          const pageEl = b && $("pdfPages").querySelector(`.pdf-page[data-page="${b.page}"]`);
          if (!pageEl) continue;
          const y = pageEl.getBoundingClientRect().top + b.y * Number(pageEl.dataset.scale);
          sc.scrollBy({ top: y - sc.getBoundingClientRect().top - sc.clientHeight / 3, behavior: "instant" });
          return;
        }
      } catch {}
    }
    if (!modesFor().includes("edit")) return;
    setMode("edit");
  }
  const start = lineStarts()[n - 1];
  if (S.mode === "read") {
    const el = [...$("doc").querySelectorAll("[data-s]")].find((e) => Number(e.dataset.s) >= start);
    if (el) sc.scrollBy({ top: el.getBoundingClientRect().top - sc.getBoundingClientRect().top - sc.clientHeight / 3, behavior: "instant" });
    return;
  }
  if (S.mode !== "edit") return;
  src.focus({ preventScroll: true });
  src.setSelectionRange(start, start);
  sc.scrollBy({ top: backdropRect(start).top - sc.getBoundingClientRect().top - sc.clientHeight / 3, behavior: "instant" });
}

function endPosEdit() {
  pos.goLine = false;
  updatePos();
}

function wirePos() {
  const input = $("posInput");
  input.addEventListener("focus", () => requestAnimationFrame(() => input.select()));
  input.addEventListener("input", () => {
    const v = input.value.replace(/\D/g, "");
    if (v !== input.value) input.value = v;
  });
  input.addEventListener("keydown", async (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      return input.blur();
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const cur = Number(input.value || input.placeholder) || 1;
      input.value = String(Math.max(1, Math.min(pos.total, cur + (e.key === "ArrowUp" ? -1 : 1))));
      return;
    }
    if (e.key !== "Enter") return;
    e.preventDefault();
    const n = parseInt(input.value, 10);
    const unit = pos.unit;
    // Leaving the field first lets the editor take focus after a line jump.
    input.blur();
    if (!Number.isFinite(n)) return;
    if (unit === "page") jumpToPage(n);
    else await jumpToLine(n);
    updatePos();
  });
  input.addEventListener("blur", () => setTimeout(endPosEdit, 0));
  $("pos").addEventListener("mousedown", (e) => e.target !== input && (e.preventDefault(), input.focus()));
}

// The comment number in the counter takes a number like the page counter: type it, press ↵.
function wireCommentNavInput() {
  const input = $("commentNavInput");
  const items = () => (S.file && S.mode !== "changes" ? commentOrder(navItems()) : []);
  input.addEventListener("focus", () => requestAnimationFrame(() => input.select()));
  input.addEventListener("input", () => {
    const v = input.value.replace(/\D/g, "");
    if (v !== input.value) input.value = v;
  });
  input.addEventListener("keydown", async (e) => {
    if (e.key === "Escape") return e.preventDefault(), e.stopPropagation(), input.blur();
    const list = items();
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const cur = Number(input.value || input.placeholder) || 1;
      input.value = String(Math.max(1, Math.min(list.length, cur + (e.key === "ArrowUp" ? -1 : 1))));
      return;
    }
    if (e.key !== "Enter") return;
    e.preventDefault();
    const n = parseInt(input.value, 10);
    input.blur();
    if (!Number.isFinite(n) || !list.length) return;
    await goToComment(list[Math.max(1, Math.min(n, list.length)) - 1].id);
  });
  input.addEventListener("blur", () => setTimeout(renderCommentNav, 0));
}

// ---------- find in file (⌘F) ----------
// Searches the text as shown in the current view (the rendered page, the source, or the PDF's
// text layer) and paints matches with the CSS Custom Highlight API, so the DOM is never touched.

const F = { open: false, hits: [], i: -1, matchCase: store.get("findCase", false), raf: 0, text: "" };
const HAS_HL = typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined";
const BLOCK_TAGS = new Set(["P", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "PRE", "BLOCKQUOTE", "TR", "TD", "TH", "DIV", "BR", "HR", "DT", "DD", "FIGCAPTION"]);

function findRoot() {
  return S.mode === "edit" ? $("backdrop") : S.mode === "pdf" ? $("pdfPages") : S.mode === "changes" ? $("changes") : $("doc");
}

// The visible text of a view as one string, plus where each text node starts in it. Block
// boundaries become "\n" so a match never runs from one paragraph into the next.
function collectText(root) {
  const nodes = [];
  let text = "";
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => n.nodeType === 1 && n.classList.contains("katex-mathml") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  let n;
  while ((n = walker.nextNode())) {
    if (n.nodeType === 1) {
      if (BLOCK_TAGS.has(n.tagName) && text && !text.endsWith("\n")) text += "\n";
      continue;
    }
    if (!n.nodeValue) continue;
    nodes.push({ node: n, start: text.length });
    text += n.nodeValue;
  }
  return { text, nodes };
}

// Offset in the joined text -> DOM position. An offset on a separator snaps to the next node
// (for a start) or the end of the previous one (for an end).
function domAt(nodes, off, isEnd) {
  let lo = 0;
  let hi = nodes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (nodes[mid].start <= off) lo = mid;
    else hi = mid - 1;
  }
  const x = nodes[lo];
  const len = x.node.nodeValue.length;
  if (off - x.start <= len) {
    if (isEnd || off - x.start < len || !nodes[lo + 1]) return [x.node, Math.min(off - x.start, len)];
  }
  if (isEnd) return [x.node, len];
  const next = nodes[lo + 1];
  return next ? [next.node, 0] : [x.node, len];
}

function runFind({ keep = false } = {}) {
  const q = $("findInput").value;
  const prevAt = keep && F.hits[F.i] ? F.hits[F.i].at : null;
  F.hits = [];
  F.i = -1;
  if (q && S.file) {
    const { text, nodes } = collectText(findRoot());
    F.text = text;
    const hay = F.matchCase ? text : text.toLowerCase();
    const needle = F.matchCase ? q : q.toLowerCase();
    if (nodes.length) {
      for (let at = hay.indexOf(needle); at !== -1 && F.hits.length < 5000; at = hay.indexOf(needle, at + needle.length)) {
        const r = document.createRange();
        const [sn, so] = domAt(nodes, at, false);
        const [en, eo] = domAt(nodes, at + needle.length, true);
        try {
          r.setStart(sn, so);
          r.setEnd(en, eo);
        } catch {
          continue;
        }
        F.hits.push({ at, end: at + needle.length, range: r });
      }
    }
    if (F.hits.length) {
      if (prevAt != null) F.i = Math.max(0, F.hits.findIndex((x) => x.at >= prevAt));
      else {
        // Start from the first match at or below the top of the view, as an editor would.
        const top = $("scroller").getBoundingClientRect().top;
        F.i = F.hits.findIndex((x) => x.range.getBoundingClientRect().bottom >= top);
        if (F.i < 0) F.i = 0;
      }
    }
  }
  paintFind();
  if (!keep) revealFind();
}

function paintFind() {
  const count = $("findCount");
  const q = $("findInput").value;
  $("find").classList.toggle("none", Boolean(q) && !F.hits.length);
  count.textContent = !q ? "" : F.hits.length ? `${F.i + 1} of ${F.hits.length}${F.hits.length >= 5000 ? "+" : ""}` : "No results";
  $("findPrev").disabled = $("findNext").disabled = F.hits.length < 2;
  if (!HAS_HL) return;
  if (!F.open || !F.hits.length) {
    CSS.highlights.delete("find-hit");
    CSS.highlights.delete("find-cur");
    return;
  }
  CSS.highlights.set("find-hit", new Highlight(...F.hits.map((x) => x.range)));
  CSS.highlights.set("find-cur", new Highlight(F.hits[F.i].range));
}

function revealFind() {
  const hit = F.hits[F.i];
  if (!hit) return;
  const r = hit.range.getBoundingClientRect();
  const sc = $("scroller");
  const box = sc.getBoundingClientRect();
  if (r.top < box.top + 60 || r.bottom > box.bottom - 40) {
    sc.scrollBy({ top: r.top - box.top - sc.clientHeight / 3, behavior: "instant" });
  }
}

function stepFind(d) {
  if (!F.hits.length) return;
  F.i = (F.i + d + F.hits.length) % F.hits.length;
  paintFind();
  revealFind();
}

function selectedText() {
  if (S.mode === "edit" && document.activeElement === src) return src.value.slice(src.selectionStart, src.selectionEnd);
  return window.getSelection()?.toString() || "";
}

function openFind() {
  if (!S.file) return;
  const input = $("findInput");
  const sel = selectedText();
  if (sel && !sel.includes("\n") && sel.length < 200) input.value = sel;
  F.open = true;
  $("find").classList.add("on");
  input.focus();
  input.select();
  runFind();
}

// Closing leaves the current match selected, so it can be commented on or typed over.
function closeFind() {
  if (!F.open) return;
  const hit = F.hits[F.i];
  F.open = false;
  $("find").classList.remove("on");
  paintFind();
  if (!hit) return;
  if (S.mode === "edit") {
    src.focus({ preventScroll: true });
    src.setSelectionRange(hit.at, hit.end);
  } else {
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(hit.range);
  }
}

// The view re-rendered (typing, a reload, a recompile, a mode switch): match again in place.
function refreshFindSoon() {
  if (!F.open || F.raf) return;
  F.raf = requestAnimationFrame(() => {
    F.raf = 0;
    if (F.open) runFind({ keep: true });
  });
}

function wireFind() {
  const input = $("findInput");
  input.addEventListener("input", () => runFind());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") return e.preventDefault(), e.stopPropagation(), closeFind();
    if (e.key === "Enter") return e.preventDefault(), stepFind(e.shiftKey ? -1 : 1);
  });
  $("findNext").addEventListener("click", () => stepFind(1));
  $("findPrev").addEventListener("click", () => stepFind(-1));
  $("findClose").addEventListener("click", () => closeFind());
  const caseBtn = $("findCase");
  caseBtn.setAttribute("aria-pressed", String(F.matchCase));
  caseBtn.addEventListener("click", () => {
    F.matchCase = !F.matchCase;
    store.set("findCase", F.matchCase);
    caseBtn.setAttribute("aria-pressed", String(F.matchCase));
    runFind();
    input.focus();
  });
  // Buttons keep the keyboard in the field.
  $("find").addEventListener("mousedown", (e) => e.target !== input && e.preventDefault());
}

// ---------- reading settings ----------

const FACES = { serif: "var(--read)", sans: "var(--read-sans)", mono: "var(--mono)" };

const R = {
  face: store.get("readFace", "serif"),
  size: store.get("readSize", 17.5),
  width: store.get("readWidth", 780),
  reflow: store.get("readReflow", true),
};

function applyReading() {
  const root = document.documentElement;
  root.style.setProperty("--read-face", FACES[R.face] || FACES.serif);
  root.style.setProperty("--read-size", R.size + "px");
  root.style.setProperty("--read-lh", R.face === "mono" ? "1.62" : "1.7");
  root.style.setProperty("--col-w", R.width + "px");
  root.style.setProperty("--pdf-w", pdfWidth() + "px");
  root.dataset.reflow = R.reflow ? "1" : "0";
  for (const b of document.querySelectorAll("#reading [data-face]")) b.classList.toggle("on", b.dataset.face === R.face);
  for (const b of document.querySelectorAll("#reading [data-width]")) b.classList.toggle("on", Number(b.dataset.width) === R.width);
  $("readSizeVal").textContent = String(R.size);
  $("readReflow").checked = R.reflow;
}

function setReading(patch) {
  Object.assign(R, patch);
  store.set("readFace", R.face);
  store.set("readSize", R.size);
  store.set("readWidth", R.width);
  store.set("readReflow", R.reflow);
  if (SP.on) computeSplitW();
  applyReading();
  renderView();
  schedulePdfZoom();
  if (SP.on && S.mode === "pdf") setTimeout(() => fillFrozen(SP.file), 200);
  setTimeout(layoutCards, 0);
}

// ---------- two PDFs side by side ----------
//
// The live pane is the normal one (with the comment margin next to it). The other is a frozen
// copy of a second file's PDF with its own scroll. Clicking it makes it the live one: the two
// files trade places, so comments always follow the PDF last clicked.

const SP = { on: false, file: null, side: "right", w: 0, run: 0, busy: false };

function computeSplitW() {
  const total = $("panes").clientWidth;
  const margin = $("margin").offsetWidth || 320;
  SP.w = Math.round(Math.max(300, Math.floor((total - margin - 90) / 2)) * pdfZoom());
}

function applySplitLayout() {
  document.body.classList.toggle("split", SP.on);
  $("splitPane").style.order = SP.side === "right" ? "2" : "0";
  $("splitBtn").classList.toggle("on", SP.on);
  $("splitBtn").setAttribute("aria-pressed", String(SP.on));
  document.documentElement.style.setProperty("--pdf-w", pdfWidth() + "px");
}

async function fillFrozen(file) {
  const pages = $("splitPages");
  const run = ++SP.run;
  $("splitLabel").textContent = file;
  const hit = pdfCache.get(file);
  if (hit && hit.width === pdfWidth()) return void pages.replaceChildren(...hit.pages);
  pages.replaceChildren();
  try {
    const r = await api("POST", "/api/latex", { path: file });
    if (run !== SP.run || !SP.on) return;
    if (!r.ok) return void pages.replaceChildren(h("div", { class: "pdf-error" }, h("b", {}, "LaTeX error"), h("span", {}, r.error?.message || "failed")));
    const c = pdfCache.get(file);
    let built = c && c.url === r.pdf && c.width === pdfWidth() ? c.pages : null;
    if (!built) {
      built = await renderPdf(r.pdf, pdfWidth());
      pdfCache.set(file, { url: r.pdf, width: pdfWidth(), pages: built, hash: null });
    }
    if (run !== SP.run || !SP.on || SP.file !== file) return;
    pages.replaceChildren(...built);
  } catch (err) {
    pages.replaceChildren(h("div", { class: "pdf-error" }, h("b", {}, "Error"), h("span", {}, err.message)));
  }
}

let splitTimer = null;
function relayoutSplit() {
  if (!SP.on) return;
  computeSplitW();
  applySplitLayout();
  clearTimeout(splitTimer);
  splitTimer = setTimeout(() => {
    schedulePdfZoom();
    if (S.mode === "pdf") fillFrozen(SP.file);
  }, 200);
}

async function enterSplit() {
  if (S.kind !== "tex" || !S.latex) return toast("Split compares two LaTeX files with a PDF");
  const other = S.tabs.find((p) => p !== S.file && kindOf(p) === "tex");
  if (!other) return toast("Open a second .tex file in a tab first");
  SP.on = true;
  SP.file = other;
  SP.side = "right";
  computeSplitW();
  applySplitLayout();
  if (S.mode !== "pdf") setMode("pdf");
  else compilePdf();
  fillFrozen(other);
}

function exitSplit() {
  if (!SP.on) return;
  SP.on = false;
  SP.run++;
  $("splitPages").replaceChildren();
  applySplitLayout();
  if (S.mode === "pdf") compilePdf();
}

async function activateFrozen() {
  if (!SP.on || SP.busy || S.mode !== "pdf") return;
  SP.busy = true;
  const liveTop = $("scroller").scrollTop;
  const frozenTop = $("splitPane").scrollTop;
  try {
    await openFile(SP.file); // swaps the two files (see openFile) and shows this one live
    SP.side = SP.side === "right" ? "left" : "right";
    applySplitLayout();
    if (S.mode !== "pdf") setMode("pdf");
    S.pdfScroll = null;
    $("scroller").scrollTo({ top: frozenTop, behavior: "instant" });
    $("splitPane").scrollTo({ top: liveTop, behavior: "instant" });
  } finally {
    SP.busy = false;
  }
}

function toggleSidebar() {
  const hidden = !$("sidebar").classList.contains("hidden");
  $("sidebar").classList.toggle("hidden", hidden);
  store.set("sidebarHidden", hidden);
  setTimeout(() => (layoutCards(), relayoutSplit()), 340);
}

// ---------- wiring ----------

function wire() {
  // The active card tracks the middle of the view while scrolling (see layoutCards).
  let followRaf = 0;
  let followTimer = null;
  $("scroller").addEventListener("scroll", () => {
    if (!S.active || followRaf) return;
    followRaf = requestAnimationFrame(() => {
      followRaf = 0;
      const t = S.scrollTarget;
      if (t != null && Math.abs(t - $("scroller").scrollTop) < 2) S.scrollTarget = null;
      $("margin").classList.add("following");
      clearTimeout(followTimer);
      followTimer = setTimeout(() => $("margin").classList.remove("following"), 160);
      layoutCards();
    });
  }, { passive: true });
  $("scroller").addEventListener("wheel", () => (S.scrollTarget = null), { passive: true });
  $("sendBtn").addEventListener("click", (e) => (e.stopPropagation(), send()));
  $("prevComment").addEventListener("click", () => jumpComment(-1));
  $("nextComment").addEventListener("click", () => jumpComment(1));
  // Clicking the control leaves focus and any selection where they were.
  $("commentNav").addEventListener("mousedown", (e) => e.target !== $("commentNavInput") && e.preventDefault());
  wireCommentNavInput();
  $("briefBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    briefBox.classList.contains("open") ? closeBrief() : openBrief();
  });
  for (const box of [briefBox, confirmBox]) box.addEventListener("click", (e) => e.stopPropagation());
  document.addEventListener("click", () => (closeBrief(), closeSendConfirm()));
  $("briefText").addEventListener("input", () => (saveBriefSoon(), renderBriefPresets()));
  $("briefTarget").addEventListener("input", () => saveBriefSoon());
  $("briefSavePreset").addEventListener("click", saveBriefPreset);
  $("briefName").addEventListener("keydown", (e) => {
    if (e.key === "Enter") return e.preventDefault(), saveBriefPreset();
    if (e.key === "Escape") return e.stopPropagation(), $("briefNameWrap").classList.remove("on");
  });
  $("briefClear").addEventListener("click", () => {
    $("briefText").value = "";
    $("briefTarget").value = "";
    saveBriefSoon(0);
    renderBriefPresets();
  });
  $("sidebarToggle").addEventListener("click", toggleSidebar);
  $("splitBtn").addEventListener("click", () => (SP.on ? exitSplit() : enterSplit()));
  $("splitPane").addEventListener("click", (e) => {
    if (window.getSelection()?.toString() || e.target.closest("button, a")) return;
    activateFrozen();
  });
  $("fileFilter").addEventListener("input", () => renderSidebar());
  $("favOnly").addEventListener("click", () => {
    S.favOnly = !S.favOnly;
    store.set("favOnly:" + WS, S.favOnly);
    renderSidebar();
  });
  document.addEventListener("mousedown", (e) => ctx.classList.contains("on") && !ctx.contains(e.target) && closeCtx());
  $("fileList").addEventListener("scroll", closeCtx, { passive: true });
  // The wheel scrolls the tab strip sideways.
  $("tabs").addEventListener("wheel", (e) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.preventDefault();
    $("tabs").scrollLeft += e.deltaY;
  }, { passive: false });
  let sideScrollTimer = null;
  $("fileList").addEventListener("scroll", () => {
    clearTimeout(sideScrollTimer);
    sideScrollTimer = setTimeout(() => {
      try {
        sessionStorage.setItem(sideScrollKey, String($("fileList").scrollTop));
      } catch {}
    }, 150);
  }, { passive: true });
  $("fileName").addEventListener("click", toggleOutline);
  $("openRecipes").addEventListener("click", openRecipes);
  $("readingBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    $("reading").classList.toggle("open");
  });
  $("reading").addEventListener("click", (e) => e.stopPropagation());
  document.addEventListener("click", () => $("reading").classList.remove("open"));
  for (const b of document.querySelectorAll("#reading [data-face]")) {
    b.addEventListener("click", () => setReading({ face: b.dataset.face }));
  }
  for (const b of document.querySelectorAll("#reading [data-width]")) {
    b.addEventListener("click", () => setReading({ width: Number(b.dataset.width) }));
  }
  $("readSmaller").addEventListener("click", () => setReading({ size: Math.max(13, R.size - 1) }));
  $("readBigger").addEventListener("click", () => setReading({ size: Math.min(26, R.size + 1) }));
  $("readReflow").addEventListener("change", (e) => setReading({ reflow: e.target.checked }));
  applyReading();
  $("recBackdrop").addEventListener("click", () => closeRecipes());
  $("collapseAll").addEventListener("click", () => setCollapsed(allDirs()));
  $("expandAll").addEventListener("click", () => setCollapsed([]));
  $("paletteBackdrop").addEventListener("click", () => closePalette());
  $("paletteInput").addEventListener("input", paletteSearch);
  $("paletteInput").addEventListener("keydown", paletteKeydown);
  $("showResolved").addEventListener("change", (e) => {
    S.showResolved = e.target.checked;
    store.set("showResolved", S.showResolved);
    renderView();
  });
  window.addEventListener("resize", () => {
    relayoutSplit();
    if (S.mode === "edit") paintBackdrop();
    layoutCards();
    updatePosSoon();
    hideChip();
  });
  $("doc").addEventListener("mouseover", (e) => {
    const el = e.target.closest?.("[data-note]");
    if (el) showNoteTip(el);
    else hideNoteTip();
  });
  $("doc").addEventListener("mouseleave", hideNoteTip);
  $("scroller").addEventListener("scroll", () => (hideChip(), hideNoteTip(), closeOutline(), updatePosSoon()), { passive: true });
  wirePos();
  wireFind();
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#outline, #fileName")) closeOutline();
  });
  new ResizeObserver(() => layoutCards()).observe($("docCol"));

  document.addEventListener("keydown", (e) => {
    const mod = e.metaKey || e.ctrlKey;
    // ⌘F find in this file, ⌘⇧F search all files, ⌃G go to line, ⌘G / ⌘⇧G step through matches.
    if (mod && !e.altKey && e.code === "KeyF") {
      e.preventDefault();
      if (e.shiftKey) return openPalette({ text: true, q: selectedText() });
      return openFind();
    }
    if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.code === "KeyG") {
      e.preventDefault();
      return openGoLine();
    }
    if (e.metaKey && !e.ctrlKey && !e.altKey && e.code === "KeyG" && F.open) {
      e.preventDefault();
      return stepFind(e.shiftKey ? -1 : 1);
    }
    if (mod && !e.altKey && !e.shiftKey && e.code === "KeyB") {
      e.preventDefault();
      return toggleSidebar();
    }
    // Quick search everywhere but inside a textarea, where ⌘K still inserts a link.
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k" && e.target.tagName !== "TEXTAREA") {
      e.preventDefault();
      return openPalette();
    }
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "o") {
      e.preventDefault();
      return toggleOutline();
    }
    // Tabs: ⌥1–9 jumps, ⌥[ / ⌥] steps, ⌥W closes. Matched on the physical key, since ⌥ turns the
    // digit into another character on a Mac.
    if (e.altKey && !e.metaKey && !e.ctrlKey) {
      const digit = /^Digit([1-9])$/.exec(e.code);
      if (digit && !e.shiftKey && S.tabs.length) {
        e.preventDefault();
        return openFile(S.tabs[Math.min(Number(digit[1]), S.tabs.length) - 1]);
      }
      if (e.code === "BracketLeft" || e.code === "BracketRight") {
        e.preventDefault();
        return switchTab(e.code === "BracketLeft" ? -1 : 1);
      }
      if ((e.code === "Comma" || e.code === "Period") && !e.shiftKey) {
        e.preventDefault();
        return jumpComment(e.code === "Comma" ? -1 : 1);
      }
      if (e.code === "KeyW" && !e.shiftKey && S.file) {
        e.preventDefault();
        return closeTab(S.file);
      }
    }
    if (e.key === "Escape") {
      if (ctx.classList.contains("on")) return closeCtx();
      if (confirmBox.classList.contains("open")) return closeSendConfirm();
      if (briefBox.classList.contains("open")) return closeBrief();
      if (palette.classList.contains("on")) return closePalette();
      if (outlineBox.classList.contains("on")) return closeOutline();
      if (rec) return closeRecipes();
      if (modal.classList.contains("on")) return closeModal();
      if (S.draft) return cancelDraft();
      if (S.chip) return hideChip();
      if (S.active) return setActive(null);
    }
    const inField = e.target.closest?.("textarea, input");
    const cmd = shortcut(e);
    if (cmd === "send") return e.preventDefault(), confirmBox.classList.contains("open") ? submit(true) : send();
    if (inField) return;
    if (S.mode !== "read" || !S.file) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
      if (!S.undo.length) return;
      e.preventDefault();
      setText(S.undo.pop());
      save();
      return;
    }
    if (!cmd || cmd === "indent" || cmd === "outdent") return;
    const sel = selectionToSource($("doc"));
    if (cmd === "comment") {
      e.preventDefault();
      if (sel) startDraft(sel.start, sel.end);
      return;
    }
    if (cmd === "save") return e.preventDefault();
    if (!sel || sel.collapsed) return;
    const edit = command(cmd, S.text, sel.start, sel.end, S.kind);
    if (!edit) return;
    e.preventDefault();
    if (editLocked()) return lockedHint();
    applyEdit(edit);
    // Keep the formatted text selected.
    requestAnimationFrame(() => selectSource(edit.selStart, edit.selEnd));
  });
}

// Select a source range in the reading view (after a formatting shortcut, a re-render or a reload).
function selectSource(a, b) {
  const doc = $("doc");
  const segs = [...doc.querySelectorAll(".seg")];
  const find = (pos, end) => {
    for (const s of segs) {
      const st = Number(s.dataset.s);
      const len = s.textContent.length;
      if (pos >= st && (end ? pos <= st + len : pos < st + len)) return { node: s.firstChild, off: pos - st };
    }
    return null;
  };
  const p = find(a, false);
  const q = find(b, true);
  if (!p || !q) return null;
  const r = document.createRange();
  r.setStart(p.node, p.off);
  r.setEnd(q.node, q.off);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
  return r;
}

boot();
