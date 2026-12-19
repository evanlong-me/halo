/**
 * Self-contained HTML/CSS/JS bundle rendered inside Halo Board's `<WebView>`.
 *
 * - Zero external CDN dependencies (works 100% offline).
 * - Never reloaded on state changes: receives live state & rect queries via `window.postMessage`
 *   and posts events back via `window.nsh.postMessage(JSON.stringify(...))`.
 */

export function buildBoardWebViewHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
<title>Halo Board</title>
<style>
  :root {
    --bg: transparent;
    --surface: rgba(24, 24, 28, 0.72);
    --surface-hover: rgba(34, 34, 40, 0.88);
    --surface-subtle: rgba(255, 255, 255, 0.055);
    --border: rgba(255, 255, 255, 0.11);
    --border-strong: rgba(255, 255, 255, 0.22);
    --text: #f4f4f6;
    --text-2: #b4b6be;
    --text-3: #7f828d;
    --accent: #f59e0b;
    --accent-2: #38bdf8;
    --emerald: #34d399;
    --code-bg: rgba(0, 0, 0, 0.34);
    --shadow: 0 10px 28px rgba(0, 0, 0, 0.32);
    --grid-dot: rgba(255, 255, 255, 0.08);
    --font: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
    --mono: "Maple Mono NF CN", "SF Mono", Menlo, monospace;
  }

  html[data-theme="light"] {
    --surface: rgba(255, 255, 255, 0.78);
    --surface-hover: rgba(255, 255, 255, 0.94);
    --surface-subtle: rgba(0, 0, 0, 0.04);
    --border: rgba(0, 0, 0, 0.09);
    --border-strong: rgba(0, 0, 0, 0.18);
    --text: #18181b;
    --text-2: #52525b;
    --text-3: #8c8c96;
    --accent: #d97706;
    --accent-2: #0284c7;
    --emerald: #059669;
    --code-bg: rgba(0, 0, 0, 0.055);
    --shadow: 0 8px 24px rgba(0, 0, 0, 0.10);
    --grid-dot: rgba(0, 0, 0, 0.08);
  }

  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: var(--bg);
    color: var(--text);
    font-family: var(--font);
    font-size: 13px;
    line-height: 1.55;
    overflow: hidden;
    -webkit-font-smoothing: antialiased;
    user-select: text;
  }

  #app {
    position: relative;
    width: 100%;
    height: 100%;
    overflow-y: auto;
    overflow-x: hidden;
  }

  #app.is-freeform {
    overflow: hidden;
    cursor: grab;
    background-image: radial-gradient(var(--grid-dot) 1px, transparent 1px);
    background-size: 20px 20px;
    user-select: none;
  }
  #app.is-freeform.panning { cursor: grabbing; }

  #stage {
    position: relative;
    width: 100%;
    padding: 12px;
  }
  #app.is-compact #stage { padding: 10px 12px 12px; }
  #app.is-freeform #stage {
    padding: 0;
    width: 100%;
    height: 100%;
    transform-origin: 0 0;
  }

  .board-subtitle {
    margin: 0 0 10px;
    padding: 0 2px;
    font-size: 12px;
    color: var(--text-2);
  }

  .empty-state {
    min-height: 170px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    color: var(--text-3);
    text-align: center;
    padding: 24px;
    border: 1px dashed var(--border);
    border-radius: 12px;
  }
  .empty-state strong { color: var(--text-2); font-weight: 600; }

  /* Layouts */
  .grid-compact { display: flex; flex-direction: column; gap: 10px; }
  .grid-stage { display: flex; flex-direction: column; gap: 10px; }
  .grid-split, .grid-compare {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
    align-items: stretch;
  }
  .grid-bento {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
    align-items: start;
  }
  .grid-bento .card.span-2 { grid-column: span 2; }
  @media (max-width: 520px) {
    .grid-split, .grid-bento { grid-template-columns: 1fr; }
    .grid-bento .card.span-2 { grid-column: span 1; }
  }

  /* Card */
  .card {
    position: relative;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    overflow: hidden;
    box-shadow: var(--shadow);
    transition: opacity 0.22s ease, transform 0.22s ease, border-color 0.18s ease, box-shadow 0.22s ease;
    animation: cardEnter 0.22s cubic-bezier(0.22, 1, 0.36, 1);
    display: flex;
    flex-direction: column;
  }
  @keyframes cardEnter {
    from { opacity: 0; transform: translateY(6px) scale(0.985); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  .card:hover { border-color: var(--border-strong); }
  .card.dimmed { opacity: 0.26; filter: saturate(0.65); }
  .card.spotlighted {
    border-color: var(--accent);
    box-shadow: 0 0 0 1px var(--accent), var(--shadow);
  }

  .is-freeform .card {
    position: absolute;
    min-width: 180px;
    min-height: 110px;
  }

  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 10px;
    border-bottom: 1px solid var(--border);
    background: var(--surface-subtle);
    min-height: 34px;
  }
  .is-freeform .card-head { cursor: move; }

  .card-title-wrap {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1;
  }
  .card-badge {
    font-family: var(--mono);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--surface-subtle);
    border: 1px solid var(--border);
    color: var(--text-3);
    flex-shrink: 0;
  }
  .card-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .card-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    opacity: 0.72;
    transition: opacity 0.15s ease;
    flex-shrink: 0;
  }
  .card:hover .card-actions { opacity: 1; }

  .act-btn {
    appearance: none;
    border: 1px solid var(--border);
    background: var(--surface-subtle);
    color: var(--text-2);
    font-size: 11px;
    line-height: 1;
    padding: 4px 7px;
    border-radius: 6px;
    cursor: pointer;
    font-family: var(--font);
    transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
  }
  .act-btn:hover {
    background: var(--surface-hover);
    color: var(--text);
    border-color: var(--border-strong);
  }
  .act-btn.copied {
    color: var(--emerald);
    border-color: var(--emerald);
  }

  .card-body {
    position: relative;
    padding: 10px 12px;
    flex: 1;
    min-height: 0;
    overflow: auto;
  }
  .card-body.media-body {
    padding: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0.14);
    overflow: hidden;
  }

  .media-img {
    display: block;
    width: 100%;
    height: auto;
    max-height: 440px;
    object-fit: contain;
    cursor: zoom-in;
  }
  .is-freeform .media-img {
    max-height: none;
    height: 100%;
  }
  .media-video {
    display: block;
    width: 100%;
    max-height: 440px;
    background: #000;
    outline: none;
  }
  .is-freeform .media-video {
    max-height: none;
    height: 100%;
  }
  .media-audio-wrap {
    width: 100%;
    padding: 14px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .media-audio { width: 100%; height: 36px; }

  .pdf-frame, .html-frame {
    width: 100%;
    height: 440px;
    border: 0;
    background: #fff;
    display: block;
  }
  .is-freeform .pdf-frame, .is-freeform .html-frame {
    height: 100%;
  }

  /* QuickLook generic file card */
  .ql-card {
    width: 100%;
    padding: 14px;
    display: flex;
    align-items: center;
    gap: 14px;
    cursor: pointer;
  }
  .ql-thumb {
    width: 78px;
    height: 78px;
    border-radius: 10px;
    object-fit: contain;
    background: var(--surface-subtle);
    border: 1px solid var(--border);
    flex-shrink: 0;
  }
  .ql-meta { min-width: 0; flex: 1; }
  .ql-name {
    font-size: 13px;
    font-weight: 600;
    color: var(--text);
    word-break: break-all;
  }
  .ql-sub {
    margin-top: 4px;
    font-size: 11px;
    color: var(--text-3);
    font-family: var(--mono);
  }

  /* Markdown & Code */
  .md h1, .md h2, .md h3 { margin: 0 0 8px; font-weight: 650; line-height: 1.3; }
  .md h1 { font-size: 16px; }
  .md h2 { font-size: 14.5px; }
  .md h3 { font-size: 13.5px; }
  .md p { margin: 0 0 8px; }
  .md p:last-child { margin-bottom: 0; }
  .md ul, .md ol { margin: 0 0 8px; padding-left: 18px; }
  .md blockquote {
    margin: 0 0 8px;
    padding: 4px 10px;
    border-left: 2px solid var(--accent);
    color: var(--text-2);
    background: var(--surface-subtle);
    border-radius: 0 6px 6px 0;
  }
  .md code {
    font-family: var(--mono);
    font-size: 11.5px;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--code-bg);
  }
  .md pre, pre.code-block {
    margin: 0 0 8px;
    padding: 10px;
    border-radius: 8px;
    background: var(--code-bg);
    border: 1px solid var(--border);
    overflow-x: auto;
    font-family: var(--mono);
    font-size: 11.5px;
    line-height: 1.5;
    color: var(--text);
  }
  .csv-wrap { max-height: 340px; overflow: auto; }
  .csv-table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
  .csv-table th, .csv-table td {
    padding: 5px 8px;
    border: 1px solid var(--border);
    text-align: left;
  }
  .csv-table th { background: var(--surface-subtle); font-weight: 600; }

  /* Interactive 2-image Compare Slider */
  .compare-slider-box {
    position: relative;
    width: 100%;
    height: 360px;
    overflow: hidden;
    border-radius: 12px;
    border: 1px solid var(--border);
    background: rgba(0,0,0,0.2);
    user-select: none;
  }
  .compare-slider-box img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
    pointer-events: none;
  }
  .compare-top {
    position: absolute;
    inset: 0;
    overflow: hidden;
  }
  .compare-handle {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    background: var(--accent);
    cursor: ew-resize;
    z-index: 4;
  }
  .compare-knob {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    width: 26px;
    height: 26px;
    border-radius: 999px;
    background: var(--accent);
    color: #111;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    font-weight: 700;
    box-shadow: 0 2px 10px rgba(0,0,0,0.4);
  }
  .compare-tag {
    position: absolute;
    bottom: 8px;
    padding: 2px 7px;
    border-radius: 6px;
    font-size: 11px;
    background: rgba(0,0,0,0.62);
    color: #fff;
    z-index: 3;
  }
  .compare-tag.left { left: 8px; }
  .compare-tag.right { right: 8px; }

  /* Freeform resize grip & HUD */
  .resize-grip {
    position: absolute;
    right: 2px;
    bottom: 2px;
    width: 14px;
    height: 14px;
    cursor: nwse-resize;
    opacity: 0.45;
  }
  .resize-grip::after {
    content: "";
    position: absolute;
    right: 3px;
    bottom: 3px;
    width: 7px;
    height: 7px;
    border-right: 2px solid var(--text-3);
    border-bottom: 2px solid var(--text-3);
  }
  .freeform-hud {
    position: fixed;
    right: 12px;
    bottom: 12px;
    display: flex;
    gap: 6px;
    z-index: 50;
    padding: 4px 6px;
    border-radius: 9px;
    background: var(--surface);
    border: 1px solid var(--border);
    backdrop-filter: blur(12px);
  }

  /* Hand-drawn SVG Annotation Layer */
  #ann-layer {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    overflow: visible;
    z-index: 30;
  }
  .ann-stroke {
    fill: none;
    stroke-linecap: round;
    stroke-linejoin: round;
    animation: drawStroke 0.48s cubic-bezier(0.22, 1, 0.36, 1) forwards;
  }
  @keyframes drawStroke {
    to { stroke-dashoffset: 0; }
  }
  .ann-label-pill {
    position: absolute;
    z-index: 32;
    pointer-events: none;
    padding: 3px 8px;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 600;
    color: #111;
    background: var(--accent);
    box-shadow: 0 3px 10px rgba(0,0,0,0.28);
    white-space: nowrap;
    transform: translate(-50%, -100%);
  }
  .ann-step-badge {
    position: absolute;
    z-index: 33;
    pointer-events: none;
    width: 20px;
    height: 20px;
    border-radius: 999px;
    background: var(--accent);
    color: #111;
    font-size: 11px;
    font-weight: 700;
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 2px 8px rgba(0,0,0,0.3);
    transform: translate(-50%, -50%);
  }

  /* Lightbox */
  #lightbox {
    position: fixed;
    inset: 0;
    z-index: 90;
    background: rgba(0, 0, 0, 0.84);
    display: none;
    align-items: center;
    justify-content: center;
    padding: 20px;
    cursor: zoom-out;
  }
  #lightbox.open { display: flex; }
  #lightbox img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    border-radius: 10px;
  }
</style>
</head>
<body>
  <div id="app">
    <div id="stage"></div>
    <div id="ann-labels"></div>
  </div>
  <div id="freeform-hud" class="freeform-hud" style="display:none;">
    <button class="act-btn" id="btn-fit-canvas">适应视图</button>
    <button class="act-btn" id="btn-reset-zoom">100%</button>
  </div>
  <div id="lightbox"><img id="lightbox-img" alt="" /></div>

<script>
(function () {
  const appEl = document.getElementById("app");
  const stageEl = document.getElementById("stage");
  const labelsEl = document.getElementById("ann-labels");
  const hudEl = document.getElementById("freeform-hud");
  const lightboxEl = document.getElementById("lightbox");
  const lightboxImg = document.getElementById("lightbox-img");

  let state = {
    title: "Halo 小黑板",
    subtitle: "",
    layout: "compact",
    items: [],
    annotations: [],
    spotlightItemId: null,
    theme: "dark"
  };

  let cam = { x: 0, y: 0, scale: 1 };
  let hoveredItemPath = null;
  let compareRatio = 0.5;
  let compareSliderMode = true;
  let resizeTimer = null;
  let lastStructureSig = "";
  let renderNotifyTimer = null;
  let annNotifyTimer = null;
  const animatedAnnotationIds = new Set();

  function postToHost(payload) {
    try {
      if (window.nsh && typeof window.nsh.postMessage === "function") {
        window.nsh.postMessage(JSON.stringify(payload));
      }
    } catch (_) {}
  }

  function escHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatBytes(bytes) {
    if (!bytes && bytes !== 0) return "";
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }

  function renderInlineMd(text) {
    let s = escHtml(text);
    s = s.replace(/\`([^\`]+)\`/g, "<code>$1</code>");
    s = s.replace(/\\*\\*([^*]+)\\*\\*/g, "<strong>$1</strong>");
    s = s.replace(/\\*([^*]+)\\*/g, "<em>$1</em>");
    return s;
  }

  function renderMarkdown(raw) {
    const src = String(raw || "");
    const lines = src.split(/\\r?\\n/);
    let html = "";
    let inCode = false;
    let codeBuf = [];
    let inList = false;

    const closeList = () => {
      if (inList) { html += "</ul>"; inList = false; }
    };

    for (const line of lines) {
      if (line.trim().startsWith("\`\`\`")) {
        closeList();
        if (inCode) {
          html += "<pre><code>" + escHtml(codeBuf.join("\\n")) + "</code></pre>";
          codeBuf = [];
          inCode = false;
        } else {
          inCode = true;
        }
        continue;
      }
      if (inCode) {
        codeBuf.push(line);
        continue;
      }
      const trimmed = line.trim();
      if (!trimmed) {
        closeList();
        continue;
      }
      if (trimmed.startsWith("### ")) {
        closeList();
        html += "<h3>" + renderInlineMd(trimmed.slice(4)) + "</h3>";
      } else if (trimmed.startsWith("## ")) {
        closeList();
        html += "<h2>" + renderInlineMd(trimmed.slice(3)) + "</h2>";
      } else if (trimmed.startsWith("# ")) {
        closeList();
        html += "<h1>" + renderInlineMd(trimmed.slice(2)) + "</h1>";
      } else if (trimmed.startsWith("> ")) {
        closeList();
        html += "<blockquote>" + renderInlineMd(trimmed.slice(2)) + "</blockquote>";
      } else if (/^[-*]\\s+/.test(trimmed)) {
        if (!inList) { html += "<ul>"; inList = true; }
        html += "<li>" + renderInlineMd(trimmed.replace(/^[-*]\\s+/, "")) + "</li>";
      } else {
        closeList();
        html += "<p>" + renderInlineMd(trimmed) + "</p>";
      }
    }
    if (inCode) {
      html += "<pre><code>" + escHtml(codeBuf.join("\\n")) + "</code></pre>";
    }
    closeList();
    return html || "<p></p>";
  }

  function renderCsv(raw) {
    const rows = String(raw || "").trim().split(/\\r?\\n/).slice(0, 80);
    if (!rows.length) return "<p>空表格</p>";
    const parseRow = (r) => r.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
    const head = parseRow(rows[0]);
    let out = '<div class="csv-wrap"><table class="csv-table"><thead><tr>';
    for (const h of head) out += "<th>" + escHtml(h) + "</th>";
    out += "</tr></thead><tbody>";
    for (let i = 1; i < rows.length; i++) {
      const cols = parseRow(rows[i]);
      out += "<tr>";
      for (const c of cols) out += "<td>" + escHtml(c) + "</td>";
      out += "</tr>";
    }
    out += "</tbody></table></div>";
    return out;
  }

  function buildCardActions(item) {
    const btns = [];
    if (item.kind === "image" && item.path) {
      btns.push({ act: "copy_image", label: "复制图片" });
    } else if (item.path) {
      btns.push({ act: "copy_file", label: "复制文件" });
    } else if (item.text) {
      btns.push({ act: "copy_text", label: "复制" });
    }
    if (item.path) {
      btns.push({ act: "quicklook", label: "预览" });
      btns.push({ act: "reveal_finder", label: "Finder" });
    }
    btns.push({ act: "remove_item", label: "×" });
    return btns;
  }

  function createCardElement(item, layout) {
    const card = document.createElement("div");
    card.className = "card" + (item.span === 2 ? " span-2" : "");
    card.dataset.itemId = item.id;
    if (state.spotlightItemId) {
      card.classList.add(state.spotlightItemId === item.id ? "spotlighted" : "dimmed");
    }

    if (layout === "freeform") {
      card.style.left = (item.x ?? 36) + "px";
      card.style.top = (item.y ?? 36) + "px";
      card.style.width = (item.w ?? 340) + "px";
      if (item.h) card.style.height = item.h + "px";
    }

    card.addEventListener("mouseenter", () => { hoveredItemPath = item.path || null; });
    card.addEventListener("mouseleave", () => { if (hoveredItemPath === item.path) hoveredItemPath = null; });

    const head = document.createElement("div");
    head.className = "card-head";

    const titleWrap = document.createElement("div");
    titleWrap.className = "card-title-wrap";
    const badge = document.createElement("span");
    badge.className = "card-badge";
    badge.textContent = item.ext || item.previewKind || item.kind;
    const titleEl = document.createElement("span");
    titleEl.className = "card-title";
    titleEl.textContent = item.title || item.fileName || item.kind;
    titleWrap.appendChild(badge);
    titleWrap.appendChild(titleEl);

    const actionsEl = document.createElement("div");
    actionsEl.className = "card-actions";
    for (const b of buildCardActions(item)) {
      const btn = document.createElement("button");
      btn.className = "act-btn";
      btn.textContent = b.label;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (b.act === "copy_image" || b.act === "copy_file" || b.act === "copy_text") {
          btn.classList.add("copied");
          const prev = btn.textContent;
          btn.textContent = "已复制";
          setTimeout(() => { btn.classList.remove("copied"); btn.textContent = prev; }, 1200);
        }
        postToHost({ type: b.act, itemId: item.id, path: item.path, text: item.text });
      });
      actionsEl.appendChild(btn);
    }

    head.appendChild(titleWrap);
    head.appendChild(actionsEl);
    card.appendChild(head);

    const body = document.createElement("div");
    body.className = "card-body";
    const pk = item.previewKind || item.kind;

    if (item.kind === "image" || pk === "image") {
      body.classList.add("media-body");
      const img = document.createElement("img");
      img.className = "media-img";
      img.src = item.assetUrl || "";
      img.alt = item.title || "";
      img.addEventListener("click", () => {
        lightboxImg.src = img.src;
        lightboxEl.classList.add("open");
      });
      body.appendChild(img);
    } else if (item.kind === "video" || pk === "video") {
      body.classList.add("media-body");
      const vid = document.createElement("video");
      vid.className = "media-video";
      vid.src = item.assetUrl || "";
      vid.controls = true;
      vid.playsInline = true;
      vid.preload = "metadata";
      body.appendChild(vid);
    } else if (item.kind === "audio" || pk === "audio") {
      body.classList.add("media-body");
      const wrap = document.createElement("div");
      wrap.className = "media-audio-wrap";
      const aud = document.createElement("audio");
      aud.className = "media-audio";
      aud.src = item.assetUrl || "";
      aud.controls = true;
      wrap.appendChild(aud);
      body.appendChild(wrap);
    } else if (pk === "pdf" && item.assetUrl) {
      body.classList.add("media-body");
      const iframe = document.createElement("iframe");
      iframe.className = "pdf-frame";
      iframe.src = item.assetUrl;
      body.appendChild(iframe);
    } else if (item.kind === "html" || pk === "html") {
      body.classList.add("media-body");
      const iframe = document.createElement("iframe");
      iframe.className = "html-frame";
      iframe.setAttribute("sandbox", "allow-scripts");
      if (item.html) {
        iframe.srcdoc = item.html;
      } else if (item.assetUrl) {
        iframe.src = item.assetUrl;
      }
      body.appendChild(iframe);
    } else if (pk === "csv" && item.text) {
      body.innerHTML = renderCsv(item.text);
    } else if (item.kind === "code" || pk === "code") {
      const pre = document.createElement("pre");
      pre.className = "code-block";
      pre.textContent = item.text || "(无预览内容)";
      body.appendChild(pre);
    } else if ((item.kind === "message" || item.kind === "markdown" || pk === "markdown") && item.text !== undefined) {
      const md = document.createElement("div");
      md.className = "md";
      md.innerHTML = renderMarkdown(item.text);
      body.appendChild(md);
    } else {
      body.classList.add("media-body");
      const ql = document.createElement("div");
      ql.className = "ql-card";
      ql.title = "点击使用 Quick Look 预览";
      ql.addEventListener("click", () => {
        if (item.path) postToHost({ type: "quicklook", path: item.path });
      });
      if (item.thumbUrl) {
        const th = document.createElement("img");
        th.className = "ql-thumb";
        th.src = item.thumbUrl;
        ql.appendChild(th);
      }
      const meta = document.createElement("div");
      meta.className = "ql-meta";
      const nm = document.createElement("div");
      nm.className = "ql-name";
      nm.textContent = item.fileName || item.title || "文件";
      const sb = document.createElement("div");
      sb.className = "ql-sub";
      sb.textContent = [item.ext ? item.ext.toUpperCase() : "FILE", formatBytes(item.sizeBytes), "点击或空格 Quick Look"].filter(Boolean).join(" · ");
      meta.appendChild(nm);
      meta.appendChild(sb);
      ql.appendChild(meta);
      body.appendChild(ql);
    }

    card.appendChild(body);

    if (layout === "freeform") {
      attachFreeformCardInteraction(card, head, item);
    }
    return card;
  }

  function attachFreeformCardInteraction(card, head, item) {
    head.addEventListener("mousedown", (e) => {
      if (e.target.closest("button")) return;
      e.stopPropagation();
      const startX = e.clientX;
      const startY = e.clientY;
      const origX = parseFloat(card.style.left) || 0;
      const origY = parseFloat(card.style.top) || 0;
      const onMove = (mv) => {
        const dx = (mv.clientX - startX) / cam.scale;
        const dy = (mv.clientY - startY) / cam.scale;
        const nx = Math.round(origX + dx);
        const ny = Math.round(origY + dy);
        card.style.left = nx + "px";
        card.style.top = ny + "px";
        item.x = nx;
        item.y = ny;
        renderAnnotations();
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        postToHost({ type: "freeform_geom", itemId: item.id, x: item.x, y: item.y, w: item.w, h: item.h });
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });

    const grip = document.createElement("div");
    grip.className = "resize-grip";
    grip.addEventListener("mousedown", (e) => {
      e.stopPropagation();
      const startX = e.clientX;
      const startY = e.clientY;
      const origW = card.offsetWidth;
      const origH = card.offsetHeight;
      const onMove = (mv) => {
        const nw = Math.max(200, Math.round(origW + (mv.clientX - startX) / cam.scale));
        const nh = Math.max(120, Math.round(origH + (mv.clientY - startY) / cam.scale));
        card.style.width = nw + "px";
        card.style.height = nh + "px";
        item.w = nw;
        item.h = nh;
        renderAnnotations();
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        postToHost({ type: "freeform_geom", itemId: item.id, x: item.x, y: item.y, w: item.w, h: item.h });
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
    card.appendChild(grip);
  }

  function renderCompareSlider(items) {
    const wrap = document.createElement("div");
    wrap.style.display = "flex";
    wrap.style.flexDirection = "column";
    wrap.style.gap = "8px";

    const bar = document.createElement("div");
    bar.style.display = "flex";
    bar.style.justifyContent = "flex-end";
    const toggleBtn = document.createElement("button");
    toggleBtn.className = "act-btn";
    toggleBtn.textContent = compareSliderMode ? "切换并排对比" : "切换滑杆对比";
    toggleBtn.addEventListener("click", () => {
      compareSliderMode = !compareSliderMode;
      render();
    });
    bar.appendChild(toggleBtn);
    wrap.appendChild(bar);

    const box = document.createElement("div");
    box.className = "compare-slider-box";
    box.dataset.itemId = items[0].id;

    const imgRight = document.createElement("img");
    imgRight.src = items[1].assetUrl || "";
    box.appendChild(imgRight);

    const topLayer = document.createElement("div");
    topLayer.className = "compare-top";
    topLayer.style.clipPath = "inset(0 " + ((1 - compareRatio) * 100).toFixed(2) + "% 0 0)";
    const imgLeft = document.createElement("img");
    imgLeft.src = items[0].assetUrl || "";
    topLayer.appendChild(imgLeft);
    box.appendChild(topLayer);

    const handle = document.createElement("div");
    handle.className = "compare-handle";
    handle.style.left = (compareRatio * 100).toFixed(2) + "%";
    const knob = document.createElement("div");
    knob.className = "compare-knob";
    knob.textContent = "↔";
    handle.appendChild(knob);
    box.appendChild(handle);

    const tagL = document.createElement("div");
    tagL.className = "compare-tag left";
    tagL.textContent = items[0].title || "A";
    const tagR = document.createElement("div");
    tagR.className = "compare-tag right";
    tagR.textContent = items[1].title || "B";
    box.appendChild(tagL);
    box.appendChild(tagR);

    const updateSplit = (clientX) => {
      const rect = box.getBoundingClientRect();
      if (rect.width <= 0) return;
      compareRatio = Math.max(0.05, Math.min(0.95, (clientX - rect.left) / rect.width));
      topLayer.style.clipPath = "inset(0 " + ((1 - compareRatio) * 100).toFixed(2) + "% 0 0)";
      handle.style.left = (compareRatio * 100).toFixed(2) + "%";
    };
    box.addEventListener("mousedown", (e) => {
      updateSplit(e.clientX);
      const onMove = (mv) => updateSplit(mv.clientX);
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });

    wrap.appendChild(box);
    return wrap;
  }

  function applyFreeformTransform() {
    if (state.layout === "freeform") {
      stageEl.style.transform = "translate(" + cam.x + "px, " + cam.y + "px) scale(" + cam.scale + ")";
    } else {
      stageEl.style.transform = "";
    }
  }

  function buildHandDrawnEllipsePath(cx, cy, rx, ry) {
    const steps = 40;
    let d = "";
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const theta = -0.65 + t * Math.PI * 2 * 1.07;
      const wobble = 1 + 0.038 * Math.sin(2 * theta + 0.7) + 0.024 * Math.cos(3 * theta - 0.4);
      const tuck = t > 0.9 ? 1 - 0.045 * ((t - 0.9) / 0.1) : 1;
      const px = cx + Math.cos(theta) * rx * wobble * tuck;
      const py = cy + Math.sin(theta) * ry * wobble * tuck;
      d += (i === 0 ? "M" : "L") + px.toFixed(1) + " " + py.toFixed(1) + " ";
    }
    return d;
  }

  function getTargetBoxInStage(itemId, region) {
    const el = stageEl.querySelector('[data-item-id="' + CSS.escape(itemId) + '"]');
    if (!el) return null;
    const contentEl = el.querySelector(".card-body") || el;
    const stageRect = stageEl.getBoundingClientRect();
    const r = contentEl.getBoundingClientRect();
    const scale = state.layout === "freeform" ? cam.scale : 1;
    const left = (r.left - stageRect.left) / scale;
    const top = (r.top - stageRect.top) / scale;
    const width = r.width / scale;
    const height = r.height / scale;

    if (region && typeof region.x === "number" && typeof region.y === "number") {
      const rw = Math.max(24, (region.w ?? 0.22) * width);
      const rh = Math.max(20, (region.h ?? 0.18) * height);
      const cx = left + region.x * width;
      const cy = top + region.y * height;
      return { x: cx - rw / 2, y: cy - rh / 2, w: rw, h: rh, cx, cy };
    }
    return { x: left, y: top, w: width, h: height, cx: left + width / 2, cy: top + height / 2 };
  }

  function renderAnnotations() {
    const oldSvg = document.getElementById("ann-layer");
    if (oldSvg) oldSvg.remove();
    labelsEl.innerHTML = "";

    const anns = state.annotations || [];
    if (!anns.length) return;

    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.id = "ann-layer";

    for (const ann of anns) {
      const box = getTargetBoxInStage(ann.targetItemId, ann.region);
      if (!box) continue;
      const color = ann.color || "var(--accent)";

      let pathD = "";
      let fill = "none";
      let sw = 2.6;
      if (ann.kind === "circle") {
        pathD = buildHandDrawnEllipsePath(box.cx, box.cy, box.w * 0.54 + 6, box.h * 0.54 + 6);
      } else if (ann.kind === "box") {
        const x1 = box.x - 4, y1 = box.y - 4, x2 = box.x + box.w + 4, y2 = box.y + box.h + 4;
        pathD = "M" + x1 + " " + y1 + " L" + x2 + " " + (y1 + 1.5) + " L" + (x2 - 1.5) + " " + y2 + " L" + (x1 + 1) + " " + (y2 - 1) + " Z";
      } else if (ann.kind === "underline") {
        const y = box.y + box.h - 2;
        const mid = box.cx;
        pathD = "M" + box.x + " " + y + " Q" + mid + " " + (y + 5) + " " + (box.x + box.w) + " " + (y - 1);
        sw = 3.2;
      } else if (ann.kind === "highlight") {
        const rect = document.createElementNS(svgNS, "rect");
        rect.setAttribute("x", String(box.x));
        rect.setAttribute("y", String(box.y));
        rect.setAttribute("width", String(box.w));
        rect.setAttribute("height", String(box.h));
        rect.setAttribute("rx", "6");
        rect.setAttribute("fill", color);
        rect.setAttribute("fill-opacity", "0.22");
        rect.setAttribute("stroke", color);
        rect.setAttribute("stroke-width", "1.5");
        svg.appendChild(rect);
      } else if (ann.kind === "arrow" && ann.toItemId) {
        const toBox = getTargetBoxInStage(ann.toItemId, ann.toRegion);
        if (toBox) {
          const mx = (box.cx + toBox.cx) / 2;
          const my = Math.min(box.cy, toBox.cy) - 34;
          pathD = "M" + box.cx + " " + box.cy + " Q" + mx + " " + my + " " + toBox.cx + " " + toBox.cy;
          const angle = Math.atan2(toBox.cy - my, toBox.cx - mx);
          const headLen = 11;
          const a1 = angle - Math.PI / 7;
          const a2 = angle + Math.PI / 7;
          pathD += " M" + (toBox.cx - headLen * Math.cos(a1)).toFixed(1) + " " + (toBox.cy - headLen * Math.sin(a1)).toFixed(1)
                 + " L" + toBox.cx.toFixed(1) + " " + toBox.cy.toFixed(1)
                 + " L" + (toBox.cx - headLen * Math.cos(a2)).toFixed(1) + " " + (toBox.cy - headLen * Math.sin(a2)).toFixed(1);
        }
      }

      if (pathD) {
        const p = document.createElementNS(svgNS, "path");
        p.setAttribute("d", pathD);
        p.setAttribute("class", "ann-stroke");
        p.setAttribute("stroke", color);
        p.setAttribute("stroke-width", String(sw));
        p.setAttribute("fill", fill);
        svg.appendChild(p);
      }

      const scale = state.layout === "freeform" ? cam.scale : 1;
      const stageRect = stageEl.getBoundingClientRect();
      const appRect = appEl.getBoundingClientRect();
      const screenX = stageRect.left - appRect.left + box.cx * scale;
      const screenY = stageRect.top - appRect.top + box.y * scale;

      if (ann.label) {
        const pill = document.createElement("div");
        pill.className = "ann-label-pill";
        pill.textContent = ann.label;
        pill.style.left = screenX + "px";
        pill.style.top = Math.max(24, screenY - 6) + "px";
        if (ann.color) pill.style.background = ann.color;
        labelsEl.appendChild(pill);
      }
      if (typeof ann.step === "number") {
        const badge = document.createElement("div");
        badge.className = "ann-step-badge";
        badge.textContent = String(ann.step);
        badge.style.left = (stageRect.left - appRect.left + box.x * scale) + "px";
        badge.style.top = Math.max(14, screenY) + "px";
        if (ann.color) badge.style.background = ann.color;
        labelsEl.appendChild(badge);
      }
    }

    stageEl.appendChild(svg);
    let hasFreshAnimatedStroke = false;
    const currentAnnIds = new Set(anns.map((a) => a.id));
    for (const oldId of Array.from(animatedAnnotationIds)) {
      if (!currentAnnIds.has(oldId)) animatedAnnotationIds.delete(oldId);
    }
    const paths = svg.querySelectorAll("path.ann-stroke");
    let pathIdx = 0;
    for (const ann of anns) {
      if (ann.kind === "highlight" || ann.kind === "spotlight" || ann.kind === "note") continue;
      const p = paths[pathIdx++];
      if (!p) continue;
      const isFresh = !animatedAnnotationIds.has(ann.id);
      if (isFresh) {
        animatedAnnotationIds.add(ann.id);
        hasFreshAnimatedStroke = true;
        try {
          const len = Math.max(24, Math.ceil(p.getTotalLength()));
          p.setAttribute("stroke-dasharray", String(len));
          p.setAttribute("stroke-dashoffset", String(len));
        } catch (_) {
          p.setAttribute("stroke-dasharray", "600");
          p.setAttribute("stroke-dashoffset", "600");
        }
      } else {
        p.style.animation = "none";
        p.removeAttribute("stroke-dasharray");
        p.removeAttribute("stroke-dashoffset");
      }
    }

    if (typeof state.version === "number" && state.version > 0) {
      const targetVer = state.version;
      clearTimeout(annNotifyTimer);
      annNotifyTimer = setTimeout(() => {
        postToHost({ type: "annotation_drawn", version: targetVer });
      }, hasFreshAnimatedStroke ? 490 : 80);
    }
  }

  function scheduleResizeReport() {
    if (state.layout === "freeform") return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const h = Math.ceil(stageEl.scrollHeight);
      const w = Math.ceil(stageEl.scrollWidth);
      if (h > 40 && w > 100) {
        postToHost({ type: "resize", width: w, height: h });
      }
    }, 60);
  }

  function updateCardSpotlightClasses() {
    const spotId = state.spotlightItemId || null;
    const cards = stageEl.querySelectorAll(".card[data-item-id]");
    for (const card of cards) {
      const id = card.dataset.itemId;
      card.classList.toggle("spotlighted", Boolean(spotId && id === spotId));
      card.classList.toggle("dimmed", Boolean(spotId && id !== spotId));
    }
  }

  function render() {
    document.documentElement.setAttribute("data-theme", state.theme === "light" ? "light" : "dark");
    appEl.className = "is-" + state.layout;
    hudEl.style.display = state.layout === "freeform" ? "flex" : "none";

    const items = state.items || [];
    const structureSig = JSON.stringify({
      layout: state.layout,
      subtitle: state.subtitle || "",
      compareSliderMode,
      items: items.map((it) => ({
        id: it.id,
        kind: it.kind,
        title: it.title,
        subtitle: it.subtitle,
        text: it.text,
        html: it.html,
        assetUrl: it.assetUrl,
        thumbUrl: it.thumbUrl,
        span: it.span,
        x: it.x,
        y: it.y,
        w: it.w,
        h: it.h,
      })),
    });

    // When only annotations or spotlight changed, avoid wiping DOM so cards never flicker or lose scroll
    if (structureSig === lastStructureSig && stageEl.childNodes.length > 0) {
      updateCardSpotlightClasses();
      requestAnimationFrame(() => {
        renderAnnotations();
        if (typeof state.version === "number" && state.version > 0) {
          postToHost({ type: "rendered", version: state.version });
        }
      });
      return;
    }
    lastStructureSig = structureSig;

    stageEl.innerHTML = "";
    applyFreeformTransform();

    if (state.subtitle) {
      const sub = document.createElement("div");
      sub.className = "board-subtitle";
      sub.textContent = state.subtitle;
      stageEl.appendChild(sub);
    }

    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.innerHTML = "<strong>小黑板</strong><span>在这里展示图文、代码与要点，也支持直接拖入文件</span>";
      stageEl.appendChild(empty);
      renderAnnotations();
      scheduleResizeReport();
      return;
    }

    if (
      state.layout === "compare" &&
      compareSliderMode &&
      items.length === 2 &&
      items[0].kind === "image" &&
      items[1].kind === "image"
    ) {
      stageEl.appendChild(renderCompareSlider(items));
    } else {
      const grid = document.createElement("div");
      grid.className = state.layout === "freeform" ? "" : "grid-" + state.layout;
      for (const item of items) {
        grid.appendChild(createCardElement(item, state.layout));
      }
      stageEl.appendChild(grid);
    }

    requestAnimationFrame(() => {
      renderAnnotations();
      scheduleResizeReport();
      if (typeof state.version === "number" && state.version > 0) {
        const targetVer = state.version;
        clearTimeout(renderNotifyTimer);
        renderNotifyTimer = setTimeout(() => {
          postToHost({ type: "rendered", version: targetVer });
        }, 240);
      }
    });
  }

  // Freeform pan & zoom
  appEl.addEventListener("mousedown", (e) => {
    if (state.layout !== "freeform") return;
    if (e.target.closest(".card") || e.target.closest("button")) return;
    appEl.classList.add("panning");
    const sx = e.clientX - cam.x;
    const sy = e.clientY - cam.y;
    const onMove = (mv) => {
      cam.x = mv.clientX - sx;
      cam.y = mv.clientY - sy;
      applyFreeformTransform();
      renderAnnotations();
    };
    const onUp = () => {
      appEl.classList.remove("panning");
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });

  appEl.addEventListener("wheel", (e) => {
    if (state.layout !== "freeform") return;
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.08 : 0.92;
    const nextScale = Math.max(0.35, Math.min(2.6, cam.scale * factor));
    const rect = appEl.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    cam.x = mx - ((mx - cam.x) / cam.scale) * nextScale;
    cam.y = my - ((my - cam.y) / cam.scale) * nextScale;
    cam.scale = nextScale;
    applyFreeformTransform();
    renderAnnotations();
  }, { passive: false });

  document.getElementById("btn-reset-zoom").addEventListener("click", () => {
    cam = { x: 0, y: 0, scale: 1 };
    applyFreeformTransform();
    renderAnnotations();
  });
  document.getElementById("btn-fit-canvas").addEventListener("click", () => {
    cam = { x: 16, y: 16, scale: 0.9 };
    applyFreeformTransform();
    renderAnnotations();
  });

  lightboxEl.addEventListener("click", () => {
    lightboxEl.classList.remove("open");
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (lightboxEl.classList.contains("open")) {
        lightboxEl.classList.remove("open");
        return;
      }
      postToHost({ type: "escape" });
    } else if (e.code === "Space" && hoveredItemPath) {
      const tag = (document.activeElement && document.activeElement.tagName) || "";
      if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "VIDEO" && tag !== "AUDIO") {
        e.preventDefault();
        postToHost({ type: "quicklook", path: hoveredItemPath });
      }
    }
  });

  appEl.addEventListener("scroll", () => {
    if (state.annotations && state.annotations.length) renderAnnotations();
  });

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => {
      renderAnnotations();
      scheduleResizeReport();
    }).observe(stageEl);
  }

  window.addEventListener("message", (event) => {
    let msg = event.data;
    if (typeof msg === "string") {
      try { msg = JSON.parse(msg); } catch { return; }
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "state" && msg.payload) {
      state = msg.payload;
      render();
    } else if (msg.type === "query_rect") {
      const box = getTargetBoxInStage(msg.itemId, msg.region);
      if (box) {
        const scale = state.layout === "freeform" ? cam.scale : 1;
        const stageRect = stageEl.getBoundingClientRect();
        const cx = stageRect.left + box.cx * scale;
        const cy = stageRect.top + box.cy * scale;
        postToHost({
          type: "target_rect",
          requestId: msg.requestId,
          cx,
          cy,
          w: Math.max(48, box.w * scale),
          h: Math.max(36, box.h * scale),
          label: msg.label || "看这里",
          kind: msg.kind || "circle"
        });
      }
    }
  });

  postToHost({ type: "ready" });
})();
</script>
</body>
</html>`;
}
