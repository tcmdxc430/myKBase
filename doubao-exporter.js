/*
 * Doubao conversation exporter — DOM based, no private API calls.
 */
(async () => {
  "use strict";

  if (location.hostname !== "www.doubao.com" || !location.pathname.startsWith("/chat")) {
    alert("请在 https://www.doubao.com/chat/ 页面运行此脚本。");
    return;
  }
  if (document.getElementById("doubao-exporter-overlay")) return;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const te = new TextEncoder();
  const LOAD_TIMEOUT = 30000;
  const SYNC_STATE_KEY = "doubao-exporter-sync-v1";
  const RECENT_MESSAGE_LIMIT = 100;

  // Build the UI with DOM APIs only. This also works on pages enforcing Trusted Types.
  const make = (tag, options = {}, children = []) => {
    const node = document.createElement(tag);
    if (options.id) node.id = options.id;
    if (options.className) node.className = options.className;
    if (options.text != null) node.textContent = options.text;
    if (options.dataset) Object.assign(node.dataset, options.dataset);
    for (const child of children) node.appendChild(child);
    return node;
  };

  const overlay = make("div", { id: "doubao-exporter-overlay" });
  const style = make("style");
  style.textContent = `
    #doubao-exporter-overlay{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.68);display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
    #doubao-exporter-overlay *{box-sizing:border-box}#dbex-card{width:min(530px,92vw);padding:30px;border-radius:18px;background:#172033;color:#e5edf8;box-shadow:0 28px 80px rgba(0,0,0,.45)}
    #dbex-card h2{font-size:21px;margin:0 0 8px;color:#fff}#dbex-card p{margin:0 0 18px;color:#a9b7cb;font-size:14px;line-height:1.55}
    #dbex-actions{display:flex;gap:10px;flex-wrap:wrap}.dbex-btn{border:0;border-radius:10px;padding:11px 16px;font-size:14px;font-weight:650;cursor:pointer;background:#2f6fed;color:#fff}
    .dbex-btn.secondary{background:#34425a}.dbex-btn.ghost{background:transparent;color:#a9b7cb;border:1px solid #3a4860}
    #dbex-progress{display:none}.dbex-track{height:9px;background:#2b3850;border-radius:5px;overflow:hidden;margin:18px 0 9px}.dbex-bar{height:100%;width:0;background:#4f8cff;transition:width .2s;border-radius:5px}
    #dbex-status{color:#e5edf8!important;margin-bottom:5px!important}.dbex-detail{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#7f91aa!important;font-size:12px!important;margin:0!important}`;
  const heading = () => make("h2", { text: "豆包对话导出" });
  const actions = make("div", { id: "dbex-actions" }, [
    make("button", { className: "dbex-btn", text: "导出当前对话", dataset: { mode: "current" } }),
    make("button", { className: "dbex-btn", text: "增量导出", dataset: { mode: "incremental" } }),
    make("button", { className: "dbex-btn secondary", text: "导出全部历史", dataset: { mode: "all" } }),
    make("button", { className: "dbex-btn ghost", text: "取消", dataset: { mode: "cancel" } }),
  ]);
  const choose = make("div", { id: "dbex-choose" }, [
    heading(),
    make("p", { text: "增量导出首次运行会建立本地同步基线，以后只导出新增消息。数据仅在当前浏览器中整理，不会上传到第三方。" }),
    actions,
  ]);
  const bar = make("div", { className: "dbex-bar" });
  const progress = make("div", { id: "dbex-progress" }, [
    heading(), make("p", { id: "dbex-status", text: "准备中…" }),
    make("div", { className: "dbex-track" }, [bar]), make("p", { className: "dbex-detail" }),
  ]);
  overlay.append(style, make("div", { id: "dbex-card" }, [choose, progress]));
  document.body.appendChild(overlay);

  const statusEl = overlay.querySelector("#dbex-status");
  const detailEl = overlay.querySelector(".dbex-detail");
  const setProgress = (status, pct = 0, detail = "") => {
    statusEl.textContent = status;
    bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    detailEl.textContent = detail;
  };
  const finish = (message, error = false) => {
    statusEl.textContent = message;
    bar.style.width = "100%";
    bar.style.background = error ? "#ef5350" : "#35b66f";
    detailEl.textContent = "点击任意位置关闭";
    overlay.addEventListener("click", () => overlay.remove(), { once: true });
  };

  const mode = await new Promise((resolve) => {
    actions.addEventListener("click", (event) => {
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
    const incremental = mode === "incremental";
    const targets = (mode === "all" || incremental) ? await collectConversationTargets() : [currentTarget()];
    if (!targets.length) throw new Error("没有找到可导出的历史对话");

    const entries = [];
    const conversations = [];
    const failed = [];
    const unchanged = [];
    const syncState = loadSyncState();
    const nextSyncState = JSON.parse(JSON.stringify(syncState));
    for (let index = 0; index < targets.length; index++) {
      const target = targets[index];
      setProgress(`${incremental ? "正在检查" : "正在读取"} ${index + 1}/${targets.length}`, 8 + Math.round(index / targets.length * 76), target.title);
      try {
        const result = await readTarget(target, incremental ? syncState.conversations[target.id] : null);
        if (result.unchanged) {
          unchanged.push({ id: target.id, title: target.title });
          continue;
        }
        conversations.push(result.conversation);
        entries.push(...result.entries);
        nextSyncState.conversations[target.id] = result.sync;
      } catch (error) {
        failed.push({ id: target.id, title: target.title, error: String(error.message || error) });
      }
      await sleep(500);
    }
    if (!conversations.length && incremental && !failed.length) {
      finish(`检查完成：${unchanged.length} 个对话均无更新`);
      return;
    }
    if (!conversations.length) throw new Error("所有对话均读取失败");

    setProgress("正在创建 ZIP…", 90, `${conversations.length} 个对话`);
    const indexData = {
      source: "Doubao",
      exported_at: new Date().toISOString(),
      export_mode: incremental ? "incremental" : "full",
      conversation_count: conversations.length,
      new_message_count: conversations.reduce((sum, item) => sum + item.messages.length, 0),
      unchanged_count: unchanged.length,
      unchanged,
      failed,
      conversations: conversations.map((item) => ({
        id: item.id, title: item.title, url: item.url, message_count: item.messages.length,
      })),
    };
    entries.push({ path: "index.json", data: JSON.stringify(indexData, null, 2) });
    entries.push({ path: "README.txt", data: archiveReadme(indexData) });
    const blob = buildZipBlob(entries);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    downloadBlob(blob, `${incremental ? "doubao-incremental" : "doubao-export"}-${stamp}.zip`);
    const stateSaved = saveSyncState(nextSyncState);
    finish(`完成：已导出 ${conversations.length} 个${incremental ? "有更新的" : ""}对话` +
      (incremental ? `，跳过 ${unchanged.length} 个无更新对话` : "") +
      (failed.length ? `，${failed.length} 个失败` : "") + (stateSaved ? "" : "；同步状态保存失败"), !stateSaved);
  } catch (error) {
    console.error("Doubao Exporter:", error);
    finish(`导出失败：${error.message || error}`, true);
  }

  function currentTarget() {
    const active = Array.from(document.querySelectorAll('a[id^="conversation_"]')).find((a) => {
      try { return new URL(a.href).pathname === location.pathname; } catch { return false; }
    });
    const regular = location.pathname.match(/^\/chat\/(\d+)/);
    const id = active?.id.replace(/^conversation_/, "") || regular?.[1] || `current-${Date.now()}`;
    return { id, title: active?.textContent.trim() || "豆包对话", url: location.href, current: true };
  }

  async function collectConversationTargets() {
    setProgress("正在读取历史列表…", 2);
    const anchor = document.querySelector('a[id^="conversation_"]');
    if (!anchor) throw new Error("未找到历史对话，请确认已登录且左侧历史列表可见");
    const scroller = findScrollableAncestor(anchor);
    const found = new Map();
    const oldTop = scroller?.scrollTop || 0;
    let stable = 0;
    let previousCount = -1;
    let previousHeight = -1;
    if (scroller) scroller.scrollTop = 0;

    for (let round = 0; round < 260; round++) {
      for (const item of document.querySelectorAll('a[id^="conversation_"]')) {
        const id = item.id.replace(/^conversation_/, "");
        if (!id) continue;
        found.set(id, { id, title: item.textContent.trim() || `对话_${id}`, url: item.href });
      }
      setProgress("正在读取历史列表…", Math.min(8, 2 + Math.floor(found.size / 20)), `${found.size} 个`);
      if (!scroller) break;
      const height = scroller.scrollHeight;
      const next = Math.min(height - scroller.clientHeight, scroller.scrollTop + Math.max(120, scroller.clientHeight * 0.75));
      scroller.scrollTop = next;
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      await sleep(350);
      if (found.size === previousCount && scroller.scrollHeight === previousHeight && next >= height - scroller.clientHeight - 2) stable++;
      else stable = 0;
      previousCount = found.size;
      previousHeight = scroller.scrollHeight;
      if (stable >= 5) break;
    }
    if (scroller) scroller.scrollTop = oldTop;
    const current = currentTarget();
    if (!current.id.startsWith("current-") && !found.has(current.id)) found.set(current.id, current);
    return Array.from(found.values());
  }

  function findScrollableAncestor(element) {
    let node = element.parentElement;
    while (node && node !== document.body) {
      const style = getComputedStyle(node);
      if (node.scrollHeight > node.clientHeight + 20 && /(auto|scroll)/.test(style.overflowY)) return node;
      node = node.parentElement;
    }
    return null;
  }

  async function readTarget(target, knownSync = null) {
    let frame = null;
    let doc;
    if (target.current && document.querySelector("[data-message-id]")) doc = document;
    else {
      frame = await loadInFrame(target.url);
      doc = frame.contentDocument;
    }
    try {
      const incrementalResult = knownSync ? await captureIncrementalMessages(doc, knownSync) : null;
      if (incrementalResult && !incrementalResult.boundaryFound) {
        throw new Error("未找到上次同步边界，请使用“导出全部历史”重建基线");
      }
      const messages = incrementalResult ? incrementalResult.messages : await captureVirtualMessages(doc);
      if (incrementalResult && !messages.length) return { unchanged: true };
      if (!messages.length) throw new Error("未找到已渲染的消息");
      const title = target.title || "豆包对话";
      const base = `${sanitize(title)}_${sanitize(target.id).slice(0, 20)}`;
      const mediaEntries = [];
      await localizeImages(messages, doc, base, mediaEntries);
      const conversation = {
        id: target.id, title, url: target.url, source: "Doubao",
        exported_at: new Date().toISOString(),
        export_mode: knownSync ? "incremental" : "full",
        previous_last_message_id: knownSync?.last_message_id || null,
        messages: messages.map(({ id, role, text, html, markdown, images }) => ({ id, role, text, html, markdown, images })),
      };
      const previousIds = knownSync?.recent_message_ids || [];
      const recentIds = [...previousIds, ...messages.map((message) => message.id)].slice(-RECENT_MESSAGE_LIMIT);
      return {
        conversation,
        sync: {
          last_message_id: messages.at(-1).id,
          recent_message_ids: recentIds,
          message_count: (knownSync?.message_count || 0) + messages.length,
          synced_at: conversation.exported_at,
        },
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
      frame.style.cssText = "position:fixed;left:-20000px;top:0;width:1280px;height:900px;opacity:0;pointer-events:none";
      frame.setAttribute("aria-hidden", "true");
      const timer = setTimeout(() => {
        frame.remove(); reject(new Error("加载对话超时"));
      }, LOAD_TIMEOUT);
      frame.onload = async () => {
        try {
          for (let i = 0; i < 120; i++) {
            if (frame.contentDocument?.querySelector("[data-message-id]")) {
              clearTimeout(timer); resolve(frame); return;
            }
            await sleep(200);
          }
          throw new Error("页面已加载但没有消息");
        } catch (error) {
          clearTimeout(timer); frame.remove(); reject(error);
        }
      };
      frame.src = url;
      document.body.appendChild(frame);
    });
  }

  async function captureVirtualMessages(doc) {
    const scroller = findMessageScroller(doc);
    const collected = new Map();
    const collectVisible = () => {
      for (const node of doc.querySelectorAll("[data-message-id]")) {
        const id = node.getAttribute("data-message-id");
        if (!id || collected.has(id)) continue;
        const row = node.closest(".v_list_row");
        const yText = row?.style.getPropertyValue("--vlist-row-transform-y") || "0";
        const order = Number.parseFloat(yText) || Number.MAX_SAFE_INTEGER;
        collected.set(id, extractMessage(node, id, order));
      }
    };
    if (!scroller) {
      collectVisible();
      return Array.from(collected.values());
    }
    const originalTop = scroller.scrollTop;

    // First force any older lazy-loaded rows to appear.
    let stableTop = 0;
    let oldHeight = -1;
    for (let i = 0; i < 40; i++) {
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      await sleep(220);
      collectVisible();
      if (scroller.scrollHeight === oldHeight && scroller.scrollTop < 2) stableTop++;
      else stableTop = 0;
      oldHeight = scroller.scrollHeight;
      if (stableTop >= 4) break;
    }

    let position = 0;
    let stableBottom = 0;
    for (let i = 0; i < 600; i++) {
      collectVisible();
      const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      if (position >= max - 2) stableBottom++;
      else stableBottom = 0;
      if (stableBottom >= 4) break;
      position = Math.min(max, position + Math.max(140, scroller.clientHeight * 0.72));
      scroller.scrollTop = position;
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      await sleep(180);
    }
    collectVisible();
    if (doc === document) scroller.scrollTop = originalTop;
    return Array.from(collected.values()).sort((a, b) => a.order - b.order);
  }

  async function captureIncrementalMessages(doc, knownSync) {
    const knownIds = new Set([
      ...(knownSync.recent_message_ids || []),
      knownSync.last_message_id,
    ].filter(Boolean));
    if (!knownIds.size) return { messages: [], boundaryFound: false };

    const scroller = findMessageScroller(doc);
    const collected = new Map();
    let boundaryFound = false;
    const collectVisible = () => {
      for (const node of doc.querySelectorAll("[data-message-id]")) {
        const id = node.getAttribute("data-message-id");
        if (!id) continue;
        if (knownIds.has(id)) {
          boundaryFound = true;
          continue;
        }
        if (collected.has(id)) continue;
        const row = node.closest(".v_list_row");
        const yText = row?.style.getPropertyValue("--vlist-row-transform-y") || "0";
        const order = Number.parseFloat(yText) || Number.MAX_SAFE_INTEGER;
        collected.set(id, extractMessage(node, id, order));
      }
    };

    if (!scroller) {
      collectVisible();
      return { messages: Array.from(collected.values()).sort((a, b) => a.order - b.order), boundaryFound };
    }

    const originalTop = scroller.scrollTop;
    let stableBottom = 0;
    let previousMax = -1;
    for (let i = 0; i < 20; i++) {
      const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      scroller.scrollTop = max;
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      await sleep(180);
      const currentMax = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      if (currentMax === previousMax && Math.abs(scroller.scrollTop - currentMax) < 2) stableBottom++;
      else stableBottom = 0;
      previousMax = currentMax;
      if (stableBottom >= 3) break;
    }

    for (let i = 0; i < 600; i++) {
      collectVisible();
      if (boundaryFound) break;
      const current = scroller.scrollTop;
      const next = Math.max(0, current - Math.max(140, scroller.clientHeight * 0.72));
      if (Math.abs(next - current) < 2) break;
      scroller.scrollTop = next;
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      await sleep(180);
    }
    collectVisible();
    if (doc === document) scroller.scrollTop = originalTop;
    return {
      messages: Array.from(collected.values()).sort((a, b) => a.order - b.order),
      boundaryFound,
    };
  }

  function findMessageScroller(doc) {
    return doc.querySelector(".v_list_scroller-BxcoIX") ||
      Array.from(doc.querySelectorAll("div")).find((item) => item.querySelector(".list_items") && item.scrollHeight > item.clientHeight);
  }

  function extractMessage(node, id, order) {
    const isUser = node.classList.contains("justify-end") || !!node.querySelector('[data-plugin-identifier*="send-message-box"]');
    const clone = node.cloneNode(true);
    clone.querySelectorAll("button,svg,script,style,iframe,[data-foundation-type*='action'],[class*='action-bar'],[class*='action-btn']").forEach((item) => item.remove());
    const images = Array.from(node.querySelectorAll("img[src]"))
      .map((img) => ({ src: img.currentSrc || img.src, alt: img.alt || "image" })).filter((item) => item.src);
    clone.querySelectorAll("img").forEach((item) => item.remove());
    const markdown = nodeToMarkdown(clone);
    clone.querySelectorAll("*").forEach((item) => {
      for (const attr of Array.from(item.attributes)) {
        if (/^on/i.test(attr.name) || attr.name === "style" || attr.name === "class" || attr.name.startsWith("data-") || attr.name.startsWith("aria-")) item.removeAttribute(attr.name);
      }
    });
    return {
      id, order, role: isUser ? "user" : "assistant",
      text: normalizeText(clone.innerText || clone.textContent || ""),
      html: clone.innerHTML.trim(), markdown, images,
    };
  }

  async function localizeImages(messages, doc, base, entries) {
    const seen = new Map();
    let index = 0;
    for (const message of messages) {
      for (const image of message.images) {
        if (seen.has(image.src)) { image.path = seen.get(image.src); continue; }
        try {
          const response = await doc.defaultView.fetch(image.src);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const blob = await response.blob();
          const name = `image_${String(++index).padStart(3, "0")}${extensionFor(blob.type, image.src)}`;
          const path = `files/${base}/${name}`;
          const relative = `../files/${base}/${name}`;
          entries.push({ path, data: new Uint8Array(await blob.arrayBuffer()) });
          image.path = relative;
          seen.set(image.src, relative);
        } catch { image.path = image.src; }
      }
    }
  }

  function conversationToMarkdown(conversation) {
    const out = [`# ${conversation.title}`, "", `- Source: ${conversation.url}`, `- Exported: ${conversation.exported_at}`, ""];
    for (const message of conversation.messages) {
      out.push(`## ${message.role === "user" ? "User" : "Doubao"}`, "", message.markdown || message.text, "");
      for (const image of message.images) if (image.path) out.push(`![${escapeMarkdown(image.alt)}](${image.path})`, "");
    }
    return out.join("\n");
  }

  function nodeToMarkdown(root) {
    const render = (node, depth = 0) => {
      if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || "";
      if (node.nodeType !== Node.ELEMENT_NODE) return "";
      const tag = node.tagName.toLowerCase();
      const content = () => Array.from(node.childNodes).map((child) => render(child, depth)).join("");
      if (["script", "style", "button", "svg"].includes(tag)) return "";
      if (tag === "br" || node.classList.contains("md-box-line-break")) return "\n";
      if (/^h[1-6]$/.test(tag)) return `\n${"#".repeat(Number(tag[1]))} ${content().trim()}\n\n`;
      if (tag === "p") return `${content().trim()}\n\n`;
      if (tag === "strong" || tag === "b") return `**${content()}**`;
      if (tag === "em" || tag === "i") return `*${content()}*`;
      if (tag === "del" || tag === "s") return `~~${content()}~~`;
      if (tag === "code" && node.parentElement?.tagName.toLowerCase() !== "pre") return `\`${content()}\``;
      if (tag === "pre") return `\n\`\`\`\n${node.innerText || node.textContent || ""}\n\`\`\`\n\n`;
      if (tag === "blockquote") return `${content().trim().split("\n").map((line) => `> ${line}`).join("\n")}\n\n`;
      if (tag === "a") return `[${content().trim() || node.href}](${node.href})`;
      if (tag === "img") return "";
      if (tag === "li") {
        const prefix = node.parentElement?.tagName.toLowerCase() === "ol" ? "1." : "-";
        return `${"  ".repeat(depth)}${prefix} ${Array.from(node.childNodes).map((child) => render(child, depth + 1)).join("").trim()}\n`;
      }
      if (tag === "ul" || tag === "ol") return `\n${Array.from(node.childNodes).map((child) => render(child, depth)).join("")}\n`;
      if (tag === "table") return tableToMarkdown(node);
      const rendered = content();
      if (tag === "div" && (node.classList.contains("paragraph-element") || /^container-(enLQFx|fBOrXO)/.test(node.className))) return `${rendered.trim()}\n\n`;
      return rendered;
    };
    return normalizeMarkdown(render(root));
  }

  function tableToMarkdown(table) {
    const rows = Array.from(table.querySelectorAll("tr")).map((row) =>
      Array.from(row.querySelectorAll(":scope > th, :scope > td")).map((cell) => normalizeText(cell.innerText || cell.textContent || "").replace(/\|/g, "\\|"))
    ).filter((row) => row.length);
    if (!rows.length) return "";
    const width = Math.max(...rows.map((row) => row.length));
    const padded = rows.map((row) => [...row, ...Array(width - row.length).fill("")]);
    return `\n| ${padded[0].join(" | ")} |\n| ${Array(width).fill("---").join(" | ")} |\n${padded.slice(1).map((row) => `| ${row.join(" | ")} |`).join("\n")}\n\n`;
  }

  function conversationToHtml(conversation) {
    const messages = conversation.messages.map((message) => {
      const images = message.images.filter((item) => item.path).map((item) => `<a href="${escapeHtml(item.path)}"><img src="${escapeHtml(item.path)}" alt="${escapeHtml(item.alt)}"></a>`).join("");
      return `<section class="message ${message.role}"><div class="label">${message.role === "user" ? "你" : "豆包"}</div><div class="body">${message.html}${images ? `<div class="images">${images}</div>` : ""}</div></section>`;
    }).join("\n");
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(conversation.title)}</title><style>
      *{box-sizing:border-box}body{margin:0;color:#202124;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;line-height:1.65}.wrap{max-width:900px;margin:auto;padding:32px 24px 80px}header{border-bottom:1px solid #ddd;padding-bottom:18px;margin-bottom:28px}h1{font-size:25px;margin:0 0 7px}.meta{color:#6b7280;font-size:13px}.message{display:grid;grid-template-columns:70px 1fr;gap:18px;margin-bottom:34px}.label{font-weight:700;color:#576174}.user .body{background:#f3f6fb;border-radius:16px;padding:14px 18px}.body{min-width:0}.body pre{background:#161b22;color:#e6edf3;padding:16px;border-radius:10px;overflow:auto}.body table{border-collapse:collapse;display:block;overflow:auto}.body th,.body td{border:1px solid #d0d7de;padding:7px 10px}.body img{max-width:100%;height:auto;border-radius:10px;margin-top:12px}.body a{color:#1769aa}@media(max-width:650px){.message{grid-template-columns:1fr;gap:6px}}
    </style></head><body><main class="wrap"><header><h1>${escapeHtml(conversation.title)}</h1><div class="meta"><a href="${escapeHtml(conversation.url)}">原对话</a> · ${escapeHtml(conversation.exported_at)}</div></header>${messages}</main></body></html>`;
  }

  function archiveReadme(index) {
    const incremental = index.export_mode === "incremental";
    return ["豆包对话导出", "", `导出时间：${index.exported_at}`, `导出模式：${incremental ? "增量" : "全量"}`, `${incremental ? "有更新的" : "已导出的"}对话：${index.conversation_count}`, `${incremental ? "新增" : "导出"}消息：${index.new_message_count}`, `无更新并跳过：${index.unchanged_count}`, `失败：${index.failed.length}`, "", "json/      结构化数据", "markdown/  Markdown 文件", "html/      可阅读网页", `files/     ${incremental ? "新增消息中的" : "消息中的"}图片`, "", ...(incremental ? ["增量包只包含上次成功同步后出现的新消息。"] : []), "本导出基于页面 DOM，不包含豆包内部接口的原始数据。"].join("\r\n");
  }
  function loadSyncState() {
    try {
      const parsed = JSON.parse(localStorage.getItem(SYNC_STATE_KEY) || "null");
      if (parsed?.version === 1 && parsed.conversations && typeof parsed.conversations === "object") return parsed;
    } catch (error) {
      console.warn("Doubao Exporter: 无法读取增量同步状态", error);
    }
    return { version: 1, conversations: {} };
  }
  function saveSyncState(state) {
    try {
      state.version = 1;
      state.updated_at = new Date().toISOString();
      localStorage.setItem(SYNC_STATE_KEY, JSON.stringify(state));
      return true;
    } catch (error) {
      console.error("Doubao Exporter: 无法保存增量同步状态", error);
      return false;
    }
  }
  function normalizeText(value) { return String(value).replace(/\u00a0/g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(); }
  function normalizeMarkdown(value) { return String(value).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(); }
  function sanitize(value) { return String(value).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/^[. ]+|[. ]+$/g, "").slice(0, 90) || "untitled"; }
  function escapeHtml(value) { return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }
  function escapeMarkdown(value) { return String(value).replace(/[\[\]\\]/g, "\\$&"); }
  function extensionFor(type, url) {
    const map = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/svg+xml": ".svg", "image/avif": ".avif" };
    if (map[type]) return map[type];
    try { const m = new URL(url).pathname.match(/\.(png|jpe?g|gif|webp|svg|avif)$/i); if (m) return `.${m[1].toLowerCase().replace("jpeg", "jpg")}`; } catch {}
    return ".bin";
  }
  function downloadBlob(blob, filename) {
    const a = document.createElement("a");
    const url = URL.createObjectURL(blob);
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  function buildZipBlob(entries) {
    const files = [], central = [], used = new Set();
    let offset = 0;
    for (const raw of entries) {
      let path = raw.path.replace(/\\/g, "/");
      if (used.has(path)) {
        const dot = path.lastIndexOf("."), slash = path.lastIndexOf("/");
        const base = dot > slash ? path.slice(0, dot) : path, ext = dot > slash ? path.slice(dot) : "";
        let n = 2; while (used.has(`${base}_${n}${ext}`)) n++; path = `${base}_${n}${ext}`;
      }
      used.add(path);
      const name = te.encode(path), data = typeof raw.data === "string" ? te.encode(raw.data) : raw.data, crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); local.setUint16(8, 0, true);
      local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, name.length, true);
      files.push(new Uint8Array(local.buffer), name, data);
      const cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true); cd.setUint16(10, 0, true);
      cd.setUint32(16, crc, true); cd.setUint32(20, data.length, true); cd.setUint32(24, data.length, true); cd.setUint16(28, name.length, true); cd.setUint32(42, offset, true);
      central.push(new Uint8Array(cd.buffer), name); offset += 30 + name.length + data.length;
    }
    if (entries.length > 65535) throw new Error("ZIP 文件数量过多");
    const cdSize = central.reduce((sum, part) => sum + part.length, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    return new Blob([...files, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
  }
  function crc32(bytes) {
    if (!crc32.table) {
      crc32.table = new Uint32Array(256);
      for (let i = 0; i < 256; i++) { let c = i; for (let j = 0; j < 8; j++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc32.table[i] = c >>> 0; }
    }
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = crc32.table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }
})();
