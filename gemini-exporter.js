
(async () => {
  "use strict";

  if (!/^https:\/\/gemini\.google\.com$/.test(location.origin)) {
    alert("Please run this script on https://gemini.google.com/");
    return;
  }
  if (document.getElementById("gemini-exporter-overlay")) return;

  const DELAY = 650;
  const LOAD_TIMEOUT = 30000;
  const te = new TextEncoder();
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const overlay = document.createElement("div");
  overlay.id = "gemini-exporter-overlay";
  const style = document.createElement("style");
  style.textContent = `
    #gemini-exporter-overlay{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.68);display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
    #gemini-exporter-overlay *{box-sizing:border-box}
    #gex-card{width:min(520px,92vw);padding:30px;border-radius:18px;background:#172033;color:#e5edf8;box-shadow:0 28px 80px rgba(0,0,0,.45)}
    #gex-card h2{font-size:21px;margin:0 0 8px;color:#fff}
    #gex-card p{margin:0 0 18px;color:#a9b7cb;font-size:14px;line-height:1.55}
    #gex-actions{display:flex;gap:10px;flex-wrap:wrap}
    .gex-btn{border:0;border-radius:10px;padding:11px 16px;font-size:14px;font-weight:650;cursor:pointer;background:#2f6fed;color:#fff}
    .gex-btn.secondary{background:#34425a}.gex-btn.ghost{background:transparent;color:#a9b7cb;border:1px solid #3a4860}
    #gex-progress{display:none}.gex-track{height:9px;background:#2b3850;border-radius:5px;overflow:hidden;margin:18px 0 9px}.gex-bar{height:100%;width:0;background:#4f8cff;transition:width .2s;border-radius:5px}
    #gex-status{color:#e5edf8!important;margin-bottom:5px!important}.gex-detail{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#7f91aa!important;font-size:12px!important;margin:0!important}`;

  const make = (tag, options = {}, children = []) => {
    const node = document.createElement(tag);
    if (options.id) node.id = options.id;
    if (options.className) node.className = options.className;
    if (options.text != null) node.textContent = options.text;
    if (options.dataset) Object.assign(node.dataset, options.dataset);
    for (const child of children) node.appendChild(child);
    return node;
  };
  const heading = () => make("h2", { text: "Gemini Exporter" });
  const actions = make("div", { id: "gex-actions" }, [
    make("button", { className: "gex-btn", text: "Export current", dataset: { mode: "current" } }),
    make("button", { className: "gex-btn secondary", text: "Export all", dataset: { mode: "all" } }),
    make("button", { className: "gex-btn ghost", text: "Cancel", dataset: { mode: "cancel" } }),
  ]);
  const choosePanel = make("div", { id: "gex-choose" }, [
    heading(),
    make("p", { text: "Export conversations locally as JSON, Markdown and HTML. No data is uploaded by this script." }),
    actions,
  ]);
  const bar = make("div", { className: "gex-bar" });
  const progressPanel = make("div", { id: "gex-progress" }, [
    heading(),
    make("p", { id: "gex-status", text: "Preparing..." }),
    make("div", { className: "gex-track" }, [bar]),
    make("p", { className: "gex-detail" }),
  ]);
  overlay.append(style, make("div", { id: "gex-card" }, [choosePanel, progressPanel]));
  document.body.appendChild(overlay);

  const choose = overlay.querySelector("#gex-choose");
  const progress = overlay.querySelector("#gex-progress");
  const statusEl = overlay.querySelector("#gex-status");
  const detailEl = overlay.querySelector(".gex-detail");
  const barEl = overlay.querySelector(".gex-bar");
  const setProgress = (status, pct, detail = "") => {
    statusEl.textContent = status;
    barEl.style.width = `${Math.max(0, Math.min(100, pct || 0))}%`;
    detailEl.textContent = detail;
  };
  const finish = (message, isError = false) => {
    statusEl.textContent = message;
    barEl.style.width = "100%";
    barEl.style.background = isError ? "#ef5350" : "#35b66f";
    detailEl.textContent = "Click anywhere to close.";
    overlay.addEventListener("click", () => overlay.remove(), { once: true });
  };

  const mode = await new Promise((resolve) => {
    overlay.querySelector("#gex-actions").addEventListener("click", (event) => {
      const button = event.target.closest("button[data-mode]");
      if (button) resolve(button.dataset.mode);
    });
  });
  if (mode === "cancel") {
    overlay.remove();
    return;
  }
  choose.style.display = "none";
  progress.style.display = "block";

  try {
    const targets = mode === "all" ? await collectConversationTargets() : [currentTarget()];
    if (!targets.length) throw new Error("No Gemini conversations were found.");

    const entries = [];
    const conversations = [];
    const failed = [];

    for (let index = 0; index < targets.length; index++) {
      const target = targets[index];
      const pct = Math.round((index / targets.length) * 82);
      setProgress(`Reading ${index + 1} of ${targets.length}`, pct, target.title || target.id);
      try {
        const result = await readTarget(target);
        conversations.push(result.conversation);
        entries.push(...result.entries);
      } catch (error) {
        failed.push({ id: target.id, title: target.title, error: String(error.message || error) });
      }
      await sleep(DELAY);
    }

    if (!conversations.length) throw new Error("Every conversation failed to load.");

    setProgress("Building archive...", 88, `${conversations.length} conversations`);
    const indexData = {
      source: "Google Gemini",
      exported_at: new Date().toISOString(),
      conversation_count: conversations.length,
      failed,
      conversations: conversations.map(({ id, title, url, exported_at, messages }) => ({
        id, title, url, exported_at, message_count: messages.length,
      })),
    };
    entries.push({ path: "index.json", data: JSON.stringify(indexData, null, 2) });
    entries.push({ path: "README.txt", data: archiveReadme(indexData) });

    const zipBlob = buildZipBlob(entries);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadBlob(zipBlob, `gemini-export-${stamp}.zip`);
    finish(`Done! Exported ${conversations.length}/${targets.length} conversations.` + (failed.length ? ` ${failed.length} failed.` : ""));
  } catch (error) {
    console.error("Gemini Exporter:", error);
    finish(`Export failed: ${error.message || error}`, true);
  }

  function currentTarget() {
    const match = location.pathname.match(/^\/app\/([^/?#]+)/);
    return {
      id: match ? match[1] : `current-${Date.now()}`,
      title: pageTitle(document),
      url: location.href,
      current: true,
    };
  }

  async function collectConversationTargets() {
    setProgress("Loading conversation list...", 2);
    await openSidebarIfNeeded();

    let scroller = findHistoryScroller();
    if (!scroller) throw new Error("Could not find Gemini's conversation history. Open the sidebar and try again.");

    const found = new Map();
    let stableRounds = 0;
    let previousCount = -1;
    let previousHeight = -1;

    for (let round = 0; round < 240; round++) {
      for (const anchor of scroller.querySelectorAll('a[href*="/app/"]')) {
        const url = new URL(anchor.href, location.origin);
        const match = url.pathname.match(/^\/app\/([^/?#]+)/);
        if (!match) continue;
        const id = match[1];
        found.set(id, { id, title: anchor.textContent.trim() || id, url: `${location.origin}/app/${id}` });
      }

      setProgress("Loading conversation list...", Math.min(15, 2 + Math.round(found.size / 20)), `${found.size} found`);
      const height = scroller.scrollHeight;
      scroller.scrollTop = height;
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      await sleep(700);

      if (found.size === previousCount && scroller.scrollHeight === previousHeight) stableRounds++;
      else stableRounds = 0;
      previousCount = found.size;
      previousHeight = scroller.scrollHeight;
      if (stableRounds >= 5) break;
      scroller = findHistoryScroller() || scroller;
    }

    const current = currentTarget();
    if (!found.has(current.id) && !current.id.startsWith("current-")) found.set(current.id, current);
    return Array.from(found.values());
  }

  async function openSidebarIfNeeded() {
    if (findHistoryScroller()) return;
    const candidates = Array.from(document.querySelectorAll("button"));
    const button = candidates.find((item) => {
      const label = (item.getAttribute("aria-label") || "").toLowerCase();
      const text = (item.textContent || "").toLowerCase();
      return label.includes("open sidebar") || label.includes("打开边栏") || label.includes("open menu") || text.includes("side_nav_expand");
    });
    if (button) button.click();
    for (let i = 0; i < 20 && !findHistoryScroller(); i++) await sleep(150);
  }

  function findHistoryScroller(doc = document) {
    const scrollers = Array.from(doc.querySelectorAll("infinite-scroller"));
    return scrollers.find((item) => !item.classList.contains("chat-history") && item.querySelector('a[href*="/app/"]')) || null;
  }

  async function readTarget(target) {
    let doc;
    let frame = null;
    if (target.current && document.querySelector("user-query, model-response")) {
      doc = document;
    } else {
      frame = await loadInFrame(target.url);
      doc = frame.contentDocument;
    }

    try {
      await loadFullChat(doc);
      const title = target.title || pageTitle(doc) || "Untitled";
      const messages = extractMessages(doc);
      if (!messages.length) throw new Error("No rendered messages found");

      const id = target.id;
      const base = `${sanitize(title)}_${sanitize(id).slice(0, 16)}`;
      const mediaEntries = [];
      await localizeImages(messages, doc, base, mediaEntries);
      const conversation = {
        id,
        title,
        url: `${location.origin}/app/${id}`,
        source: "Google Gemini",
        exported_at: new Date().toISOString(),
        messages: messages.map(({ role, text, html, markdown, images }) => ({ role, text, html, markdown, images })),
      };

      return {
        conversation,
        entries: [
          { path: `json/${base}.json`, data: JSON.stringify(conversation, null, 2) },
          { path: `markdown/${base}.md`, data: conversationToMarkdown(conversation) },
          { path: `html/${base}.html`, data: conversationToHtml(conversation) },
          ...mediaEntries,
        ],
      };
    } finally {
      if (frame) frame.remove();
    }
  }

  function loadInFrame(url) {
    return new Promise((resolve, reject) => {
      const frame = document.createElement("iframe");
      frame.style.cssText = "position:fixed;width:1200px;height:900px;left:-20000px;top:0;visibility:hidden;";
      frame.setAttribute("aria-hidden", "true");
      const timer = setTimeout(() => {
        frame.remove();
        reject(new Error("Timed out loading conversation"));
      }, LOAD_TIMEOUT);
      frame.onload = async () => {
        try {
          for (let i = 0; i < 120; i++) {
            const doc = frame.contentDocument;
            if (doc && doc.querySelector("user-query, model-response")) {
              clearTimeout(timer);
              resolve(frame);
              return;
            }
            await sleep(200);
          }
          throw new Error("Conversation page loaded without messages");
        } catch (error) {
          clearTimeout(timer);
          frame.remove();
          reject(error);
        }
      };
      frame.src = url;
      document.body.appendChild(frame);
    });
  }

  async function loadFullChat(doc) {
    const scroller = doc.querySelector("infinite-scroller.chat-history") ||
      Array.from(doc.querySelectorAll("infinite-scroller")).find((item) => item.querySelector("user-query, model-response"));
    if (!scroller) return;
    let stable = 0;
    let previousCount = -1;
    let previousHeight = -1;
    for (let i = 0; i < 80; i++) {
      const count = doc.querySelectorAll("user-query, model-response").length;
      const height = scroller.scrollHeight;
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      await sleep(180);
      if (count === previousCount && height === previousHeight) stable++;
      else stable = 0;
      previousCount = count;
      previousHeight = height;
      if (stable >= 4) break;
    }
  }

  function extractMessages(doc) {
    const nodes = Array.from(doc.querySelectorAll("user-query, model-response"));
    return nodes.map((node) => {
      const isUser = node.tagName.toLowerCase() === "user-query";
      const content = isUser
        ? node.querySelector(".query-text") || node.querySelector("user-query-content") || node
        : node.querySelector("message-content .markdown") || node.querySelector("message-content") || node;
      const clone = content.cloneNode(true);
      clone.querySelectorAll("button, gem-icon-button, .cdk-visually-hidden, .screen-reader-user-query-label, .screen-reader-model-response-label, [aria-hidden='true']").forEach((item) => item.remove());
      clone.querySelectorAll("script, style, iframe").forEach((item) => item.remove());
      const images = Array.from(content.querySelectorAll("img[src]"))
        .map((img) => ({ src: img.currentSrc || img.src, alt: img.alt || "image" }))
        .filter((item) => item.src);
      // Images are appended again after their URLs have been localized.
      clone.querySelectorAll("img").forEach((item) => item.remove());
      clone.querySelectorAll("*").forEach((item) => {
        for (const attribute of Array.from(item.attributes)) {
          if (/^on/i.test(attribute.name) || /^_ng/i.test(attribute.name) || ["jslog", "data-hveid", "data-ved", "decode-data-ved"].includes(attribute.name)) {
            item.removeAttribute(attribute.name);
          }
        }
      });
      return {
        role: isUser ? "user" : "assistant",
        text: normalizeText(clone.innerText || clone.textContent || ""),
        html: clone.innerHTML.trim(),
        markdown: nodeToMarkdown(clone),
        images,
      };
    }).filter((message) => message.text || message.images.length);
  }

  async function localizeImages(messages, doc, base, entries) {
    const seen = new Map();
    let number = 0;
    for (const message of messages) {
      for (const image of message.images) {
        if (seen.has(image.src)) {
          image.path = seen.get(image.src);
          continue;
        }
        try {
          const response = await doc.defaultView.fetch(image.src);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const blob = await response.blob();
          const ext = extensionFor(blob.type, image.src);
          const filename = `image_${String(++number).padStart(3, "0")}${ext}`;
          const zipPath = `files/${base}/${filename}`;
          const relative = `../files/${base}/${filename}`;
          entries.push({ path: zipPath, data: new Uint8Array(await blob.arrayBuffer()) });
          image.path = relative;
          seen.set(image.src, relative);
        } catch {
          image.path = image.src;
        }
      }
    }
  }

  function conversationToMarkdown(conversation) {
    const lines = [
      `# ${conversation.title}`,
      "",
      `- Source: ${conversation.url}`,
      `- Exported: ${conversation.exported_at}`,
      "",
    ];
    for (const message of conversation.messages) {
      lines.push(`## ${message.role === "user" ? "User" : "Gemini"}`, "");
      const markdown = (message.markdown || "").trim() || message.text;
      lines.push(markdown, "");
      for (const image of message.images) {
        if (image.path) lines.push(`![${escapeMarkdown(image.alt)}](${image.path})`, "");
      }
    }
    return lines.join("\n");
  }

  function nodeToMarkdown(root) {
    const render = (node, depth = 0) => {
      if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || "";
      if (node.nodeType !== Node.ELEMENT_NODE) return "";
      const tag = node.tagName.toLowerCase();
      const children = () => Array.from(node.childNodes).map((child) => render(child, depth)).join("");
      if (["script", "style", "button", "svg"].includes(tag)) return "";
      if (tag === "br") return "\n";
      if (/^h[1-6]$/.test(tag)) return `\n${"#".repeat(Number(tag[1]))} ${children().trim()}\n\n`;
      if (tag === "p") return `${children().trim()}\n\n`;
      if (tag === "strong" || tag === "b") return `**${children()}**`;
      if (tag === "em" || tag === "i") return `*${children()}*`;
      if (tag === "del" || tag === "s") return `~~${children()}~~`;
      if (tag === "code" && node.parentElement?.tagName.toLowerCase() !== "pre") return `\`${children()}\``;
      if (tag === "pre") return `\n\`\`\`\n${node.innerText || node.textContent || ""}\n\`\`\`\n\n`;
      if (tag === "blockquote") return `${children().trim().split("\n").map((line) => `> ${line}`).join("\n")}\n\n`;
      if (tag === "a") return `[${children().trim() || node.href}](${node.href})`;
      if (tag === "img") return "";
      if (tag === "li") {
        const prefix = node.parentElement?.tagName.toLowerCase() === "ol" ? "1." : "-";
        return `${"  ".repeat(depth)}${prefix} ${Array.from(node.childNodes).map((child) => render(child, depth + 1)).join("").trim()}\n`;
      }
      if (tag === "ul" || tag === "ol") return `\n${Array.from(node.childNodes).map((child) => render(child, depth)).join("")}\n`;
      if (tag === "table") return tableToMarkdown(node);
      if (["thead", "tbody", "tfoot", "tr", "th", "td"].includes(tag)) return children();
      return children();
    };
    return normalizeMarkdown(render(root));
  }

  function tableToMarkdown(table) {
    const rows = Array.from(table.querySelectorAll("tr")).map((row) =>
      Array.from(row.querySelectorAll(":scope > th, :scope > td")).map((cell) =>
        normalizeText(cell.innerText || cell.textContent || "").replace(/\|/g, "\\|")
      )
    ).filter((row) => row.length);
    if (!rows.length) return "";
    const width = Math.max(...rows.map((row) => row.length));
    const padded = rows.map((row) => [...row, ...Array(width - row.length).fill("")]);
    const lines = [`| ${padded[0].join(" | ")} |`, `| ${Array(width).fill("---").join(" | ")} |`];
    for (const row of padded.slice(1)) lines.push(`| ${row.join(" | ")} |`);
    return `\n${lines.join("\n")}\n\n`;
  }

  function conversationToHtml(conversation) {
    const messages = conversation.messages.map((message) => {
      const images = message.images.filter((item) => item.path).map((item) =>
        `<a href="${escapeHtml(item.path)}"><img src="${escapeHtml(item.path)}" alt="${escapeHtml(item.alt)}"></a>`
      ).join("");
      return `<section class="message ${message.role}"><div class="label">${message.role === "user" ? "You" : "Gemini"}</div><div class="body">${message.html}${images ? `<div class="images">${images}</div>` : ""}</div></section>`;
    }).join("\n");
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(conversation.title)}</title><style>
      *{box-sizing:border-box}body{margin:0;background:#fff;color:#202124;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;line-height:1.65}.wrap{max-width:900px;margin:auto;padding:32px 24px 80px}header{border-bottom:1px solid #ddd;padding-bottom:18px;margin-bottom:28px}h1{font-size:25px;margin:0 0 7px}.meta{color:#6b7280;font-size:13px}.message{display:grid;grid-template-columns:80px 1fr;gap:18px;margin:0 0 34px}.label{font-weight:700;color:#576174}.user .body{background:#f3f6fb;border-radius:16px;padding:14px 18px}.body{min-width:0}.body pre{background:#161b22;color:#e6edf3;padding:16px;border-radius:10px;overflow:auto}.body code{font-family:Consolas,monospace}.body table{border-collapse:collapse;display:block;overflow:auto}.body th,.body td{border:1px solid #d0d7de;padding:7px 10px}.body img{max-width:100%;height:auto;border-radius:10px;margin-top:12px}.body a{color:#1769aa}@media(max-width:650px){.message{grid-template-columns:1fr;gap:6px}}
    </style></head><body><main class="wrap"><header><h1>${escapeHtml(conversation.title)}</h1><div class="meta"><a href="${escapeHtml(conversation.url)}">Original conversation</a> · Exported ${escapeHtml(conversation.exported_at)}</div></header>${messages}</main></body></html>`;
  }

  function archiveReadme(index) {
    return [
      "Google Gemini conversation export",
      "",
      `Exported: ${index.exported_at}`,
      `Conversations: ${index.conversation_count}`,
      `Failed: ${index.failed.length}`,
      "",
      "Folders:",
      "  json/      normalized conversation data",
      "  markdown/  readable Markdown files",
      "  html/      standalone readable pages",
      "  files/     downloaded images",
      "",
      "This is a DOM-based export. It does not contain Google's private raw RPC payloads.",
    ].join("\r\n");
  }

  function pageTitle(doc) {
    return (doc.title || "Untitled")
      .replace(/\s*[-–—]\s*Google Gemini\s*$/i, "")
      .replace(/^Google Gemini\s*[-–—]\s*/i, "")
      .trim() || "Untitled";
  }

  function normalizeText(value) {
    return String(value).replace(/\u00a0/g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  function normalizeMarkdown(value) {
    return String(value).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  function sanitize(value) {
    return String(value).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/^[. ]+|[. ]+$/g, "").slice(0, 90) || "untitled";
  }
  function escapeHtml(value) {
    return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function escapeMarkdown(value) {
    return String(value).replace(/[\[\]\\]/g, "\\$&");
  }
  function extensionFor(type, url) {
    const map = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/svg+xml": ".svg", "image/avif": ".avif" };
    if (map[type]) return map[type];
    try {
      const match = new URL(url).pathname.match(/\.(png|jpe?g|gif|webp|svg|avif)$/i);
      if (match) return `.${match[1].toLowerCase().replace("jpeg", "jpg")}`;
    } catch {}
    return ".bin";
  }

  function downloadBlob(blob, filename) {
    const anchor = document.createElement("a");
    const url = URL.createObjectURL(blob);
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  function buildZipBlob(entries) {
    const files = [];
    const central = [];
    let offset = 0;
    const used = new Set();

    for (const rawEntry of entries) {
      let path = rawEntry.path.replace(/\\/g, "/");
      if (used.has(path)) {
        const dot = path.lastIndexOf(".");
        const base = dot > path.lastIndexOf("/") ? path.slice(0, dot) : path;
        const ext = dot > path.lastIndexOf("/") ? path.slice(dot) : "";
        let n = 2;
        while (used.has(`${base}_${n}${ext}`)) n++;
        path = `${base}_${n}${ext}`;
      }
      used.add(path);
      const name = te.encode(path);
      const data = typeof rawEntry.data === "string" ? te.encode(rawEntry.data) : rawEntry.data;
      const crc = crc32(data);

      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true);
      local.setUint16(8, 0, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true);
      files.push(new Uint8Array(local.buffer), name, data);

      const cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true);
      cd.setUint16(4, 20, true);
      cd.setUint16(6, 20, true);
      cd.setUint16(8, 0x0800, true);
      cd.setUint16(10, 0, true);
      cd.setUint32(16, crc, true);
      cd.setUint32(20, data.length, true);
      cd.setUint32(24, data.length, true);
      cd.setUint16(28, name.length, true);
      cd.setUint32(42, offset, true);
      central.push(new Uint8Array(cd.buffer), name);
      offset += 30 + name.length + data.length;
    }

    if (entries.length > 65535) throw new Error("Too many ZIP entries");
    const cdSize = central.reduce((sum, part) => sum + part.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, cdSize, true);
    end.setUint32(16, offset, true);
    return new Blob([...files, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
  }

  function crc32(bytes) {
    if (!crc32.table) {
      crc32.table = new Uint32Array(256);
      for (let i = 0; i < 256; i++) {
        let c = i;
        for (let j = 0; j < 8; j++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crc32.table[i] = c >>> 0;
      }
    }
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = crc32.table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }
})();
