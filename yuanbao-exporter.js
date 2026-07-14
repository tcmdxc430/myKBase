/*
 * Tencent Yuanbao conversation exporter — same-origin API based.
 */
(async () => {
  "use strict";

  if (location.hostname !== "yuanbao.tencent.com" || !location.pathname.startsWith("/chat")) {
    alert("请在 https://yuanbao.tencent.com/chat/ 页面运行此脚本。");
    return;
  }
  if (document.getElementById("yuanbao-exporter-overlay")) return;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const te = new TextEncoder();
  const DETAIL_ENDPOINT = "/api/user/agent/conversation/v1/detail";
  const LIST_ENDPOINT = "/api/user/agent/conversation/list";
  const SYNC_STATE_KEY = "yuanbao-exporter-sync-v1";
  const PAGE_SIZE = 100;
  const RECENT_MESSAGE_LIMIT = 100;

  const make = (tag, options = {}, children = []) => {
    const node = document.createElement(tag);
    if (options.id) node.id = options.id;
    if (options.className) node.className = options.className;
    if (options.text != null) node.textContent = options.text;
    if (options.dataset) Object.assign(node.dataset, options.dataset);
    for (const child of children) node.appendChild(child);
    return node;
  };

  const overlay = make("div", { id: "yuanbao-exporter-overlay" });
  const style = make("style");
  style.textContent = `
    #yuanbao-exporter-overlay{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.68);display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
    #yuanbao-exporter-overlay *{box-sizing:border-box}#ybex-card{width:min(560px,92vw);padding:30px;border-radius:18px;background:#172033;color:#e5edf8;box-shadow:0 28px 80px rgba(0,0,0,.45)}
    #ybex-card h2{font-size:21px;margin:0 0 8px;color:#fff}#ybex-card p{margin:0 0 18px;color:#a9b7cb;font-size:14px;line-height:1.55}
    #ybex-actions{display:flex;gap:10px;flex-wrap:wrap}.ybex-btn{border:0;border-radius:10px;padding:11px 16px;font-size:14px;font-weight:650;cursor:pointer;background:#2f6fed;color:#fff}
    .ybex-btn.secondary{background:#34425a}.ybex-btn.ghost{background:transparent;color:#a9b7cb;border:1px solid #3a4860}
    #ybex-progress{display:none}.ybex-track{height:9px;background:#2b3850;border-radius:5px;overflow:hidden;margin:18px 0 9px}.ybex-bar{height:100%;width:0;background:#4f8cff;transition:width .2s;border-radius:5px}
    #ybex-status{color:#e5edf8!important;margin-bottom:5px!important}.ybex-detail{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#7f91aa!important;font-size:12px!important;margin:0!important}`;
  const heading = () => make("h2", { text: "腾讯元宝对话导出" });
  const actions = make("div", { id: "ybex-actions" }, [
    make("button", { className: "ybex-btn", text: "导出当前对话", dataset: { mode: "current" } }),
    make("button", { className: "ybex-btn", text: "增量导出", dataset: { mode: "incremental" } }),
    make("button", { className: "ybex-btn secondary", text: "导出全部历史", dataset: { mode: "all" } }),
    make("button", { className: "ybex-btn ghost", text: "取消", dataset: { mode: "cancel" } }),
  ]);
  const choose = make("div", { id: "ybex-choose" }, [
    heading(),
    make("p", { text: "增量导出首次运行会建立本地同步基线，以后只导出新增或变化的消息。数据仅在当前浏览器整理。" }),
    actions,
  ]);
  const bar = make("div", { className: "ybex-bar" });
  const progress = make("div", { id: "ybex-progress" }, [
    heading(), make("p", { id: "ybex-status", text: "准备中…" }),
    make("div", { className: "ybex-track" }, [bar]), make("p", { className: "ybex-detail" }),
  ]);
  overlay.append(style, make("div", { id: "ybex-card" }, [choose, progress]));
  document.body.appendChild(overlay);

  const statusEl = overlay.querySelector("#ybex-status");
  const detailEl = overlay.querySelector(".ybex-detail");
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
    const route = routeIds();
    if (!route.agentId) throw new Error("无法从当前网址识别元宝智能体 ID");
    const incremental = mode === "incremental";
    const targets = mode === "current" ? [currentTarget(route)] : await collectConversationTargets(route.agentId);
    if (!targets.length) throw new Error("没有找到可导出的历史对话");

    const entries = [];
    const conversations = [];
    const unchanged = [];
    const failed = [];
    const syncState = loadSyncState();
    const nextSyncState = JSON.parse(JSON.stringify(syncState));

    for (let index = 0; index < targets.length; index++) {
      const target = targets[index];
      setProgress(`${incremental ? "正在检查" : "正在读取"} ${index + 1}/${targets.length}`,
        8 + Math.round(index / targets.length * 76), target.title);
      try {
        const known = incremental ? syncState.conversations[target.id] : null;
        if (known && target.update_time && sameTimestamp(known.update_time, target.update_time)) {
          unchanged.push({ id: target.id, title: target.title });
          continue;
        }
        const result = await readTarget(target, known);
        if (result.unchanged) {
          unchanged.push({ id: target.id, title: target.title });
          nextSyncState.conversations[target.id] = result.sync;
          continue;
        }
        conversations.push(result.conversation);
        entries.push(...result.entries);
        nextSyncState.conversations[target.id] = result.sync;
      } catch (error) {
        failed.push({ id: target.id, title: target.title, error: String(error.message || error) });
      }
      await sleep(250);
    }

    if (!conversations.length && incremental && !failed.length) {
      finish(`检查完成：${unchanged.length} 个对话均无更新`);
      return;
    }
    if (!conversations.length) throw new Error(`没有成功读取任何对话${failed.length ? `（${failed.length} 个失败）` : ""}`);

    setProgress("正在创建 ZIP…", 90, `${conversations.length} 个对话`);
    const indexData = {
      source: "Tencent Yuanbao",
      exported_at: new Date().toISOString(),
      export_mode: incremental ? "incremental" : "full",
      conversation_count: conversations.length,
      message_count: conversations.reduce((sum, item) => sum + item.messages.length, 0),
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
    downloadBlob(blob, `${incremental ? "yuanbao-incremental" : "yuanbao-export"}-${stamp}.zip`);
    const stateSaved = saveSyncState(nextSyncState);
    finish(`完成：已导出 ${conversations.length} 个${incremental ? "有更新的" : ""}对话` +
      (incremental ? `，跳过 ${unchanged.length} 个无更新对话` : "") +
      (failed.length ? `，${failed.length} 个失败` : "") + (stateSaved ? "" : "；同步状态保存失败"), !stateSaved);
  } catch (error) {
    console.error("Yuanbao Exporter:", error);
    finish(`导出失败：${error.message || error}`, true);
  }

  function routeIds(url = location.href) {
    const parsed = new URL(url, location.origin);
    const match = parsed.pathname.match(/^\/chat\/([^/?#]+)(?:\/([^/?#]+))?/);
    return {
      agentId: match ? decodeURIComponent(match[1]) : "",
      conversationId: match?.[2] ? decodeURIComponent(match[2]) : "",
    };
  }

  function currentTarget(route) {
    if (!route.conversationId) throw new Error("请先打开一个具体的元宝历史对话");
    const active = document.querySelector(`[data-item-id="${cssEscape(route.conversationId)}"]`);
    return {
      id: route.conversationId,
      agentId: route.agentId,
      title: normalizeText(active?.textContent || document.title.replace(/[-_|].*元宝.*$/i, "")) || "元宝对话",
      url: location.href,
      update_time: null,
    };
  }

  async function collectConversationTargets(agentId) {
    setProgress("正在读取历史列表…", 2);
    const found = new Map();
    let offset = 0;
    try {
      for (let page = 0; page < 500; page++) {
        const json = await apiPost(LIST_ENDPOINT, { agentId, offset, limit: PAGE_SIZE, filterGoodQuestion: true }, agentId);
        const items = findConversationArray(json);
        for (const item of items) {
          const id = firstValue(item, ["id", "conversationId", "conversation_id", "conversationUuid", "sessionId"]);
          if (!id) continue;
          found.set(String(id), {
            id: String(id),
            agentId,
            title: normalizeText(firstValue(item, ["title", "sessionTitle", "name", "summary"])) || `元宝对话_${id}`,
            url: `${location.origin}/chat/${encodeURIComponent(agentId)}/${encodeURIComponent(id)}`,
            update_time: firstValue(item, ["updateTime", "updatedAt", "update_time"]),
          });
        }
        setProgress("正在读取历史列表…", Math.min(8, 2 + Math.floor(found.size / 20)), `${found.size} 个`);
        const total = Number(json?.pagination?.totalResults ?? json?.data?.pagination?.totalResults ?? NaN);
        const hasMore = json?.hasMore ?? json?.data?.hasMore;
        offset += items.length;
        if (!items.length || hasMore === false || (Number.isFinite(total) && offset >= total) || items.length < PAGE_SIZE) break;
      }
    } catch (error) {
      console.warn("Yuanbao Exporter: 历史列表接口不可用，尝试读取当前页面侧栏", error);
    }

    if (!found.size) {
      for (const node of document.querySelectorAll("[data-item-id]")) {
        const id = node.getAttribute("data-item-id");
        if (id) found.set(id, { id, agentId, title: normalizeText(node.textContent) || `元宝对话_${id}`, url: `${location.origin}/chat/${agentId}/${id}`, update_time: null });
      }
    }
    const current = routeIds();
    if (current.conversationId && !found.has(current.conversationId)) found.set(current.conversationId, currentTarget(current));
    return Array.from(found.values());
  }

  async function readTarget(target, knownSync) {
    let raw = await fetchConversationDetail(target, knownSync ? Math.max(0, (knownSync.message_count || 0) - 10) : 0);
    let normalized = normalizeConversation(raw.data, target);
    let changes = normalized.messages;

    if (knownSync) {
      let knownMap = new Map((knownSync.recent_messages || []).map((item) => [item.id, item.hash]));
      let boundaryFound = normalized.messages.some((message) => knownMap.has(message.id));
      if (!boundaryFound && knownMap.size) {
        raw = await fetchConversationDetail(target, 0);
        normalized = normalizeConversation(raw.data, target);
        boundaryFound = normalized.messages.some((message) => knownMap.has(message.id));
      }
      changes = normalized.messages.filter((message) => !knownMap.has(message.id) || knownMap.get(message.id) !== message.hash);
    }

    const allRecent = normalized.messages.slice(-RECENT_MESSAGE_LIMIT).map((message) => ({ id: message.id, hash: message.hash }));
    const sync = {
      update_time: target.update_time || raw.data.updateTime || raw.data.updatedAt || normalized.updated_at,
      message_count: raw.totalCount || Math.max(knownSync?.message_count || 0, normalized.messages.length),
      recent_messages: allRecent.length ? allRecent : (knownSync?.recent_messages || []),
      synced_at: new Date().toISOString(),
    };
    if (knownSync && !changes.length) return { unchanged: true, sync };

    const exportConversation = { ...normalized, export_mode: knownSync ? "incremental" : "full", messages: changes };
    const base = `${sanitize(exportConversation.title)}_${sanitize(target.id).slice(0, 28)}`;
    const mediaEntries = [];
    await localizeAttachments(exportConversation.messages, base, mediaEntries);
    return {
      conversation: exportConversation,
      sync,
      entries: [
        { path: `json/${base}.json`, data: JSON.stringify(exportConversation, null, 2) },
        { path: `markdown/${base}.md`, data: conversationToMarkdown(exportConversation) },
        { path: `html/${base}.html`, data: conversationToHtml(exportConversation) },
        ...mediaEntries,
      ],
    };
  }

  async function fetchConversationDetail(target, startOffset) {
    const byId = new Map();
    let offset = startOffset;
    let root = null;
    let totalCount = 0;
    for (let page = 0; page < 1000; page++) {
      const json = await apiPost(DETAIL_ENDPOINT, {
        conversationId: target.id,
        agentId: target.agentId,
        offset,
        limit: PAGE_SIZE,
      }, target.agentId);
      const data = unwrapDetail(json);
      if (!root) root = data;
      const turns = Array.isArray(data.convs) ? data.convs : [];
      for (const turn of turns) {
        const key = String(turn?.id ?? `${turn?.index ?? "x"}:${turn?.speaker ?? "unknown"}`);
        byId.set(key, turn);
      }
      const explicitTotal = Number(data?.pagination?.totalResults ?? json?.pagination?.totalResults ?? data?.totalResults ?? data?.total);
      if (Number.isFinite(explicitTotal) && explicitTotal > 0) totalCount = Math.max(totalCount, explicitTotal);
      const hasMore = data.hasMore ?? json.hasMore ?? data?.pagination?.hasMore;
      offset += turns.length;
      if (!turns.length || hasMore === false || (totalCount && offset >= totalCount) || (hasMore !== true && turns.length < PAGE_SIZE)) break;
    }
    if (!root || !byId.size) throw new Error("元宝接口未返回对话消息，请确认已登录且对话仍可访问");
    const inferredTotal = Math.max(0, ...Array.from(byId.values()).map((item) => (Number(item?.index) || 0) + 1));
    return { data: { ...root, convs: Array.from(byId.values()) }, totalCount: totalCount || inferredTotal };
  }

  async function apiPost(path, body, agentId) {
    const response = await fetch(path, {
      method: "POST",
      credentials: "include",
      headers: {
        accept: "application/json, text/plain, */*",
        "content-type": "application/json",
        "x-source": "web",
        "x-agentid": agentId,
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw new Error("登录状态已失效，请重新登录元宝");
      throw new Error(`元宝接口请求失败：HTTP ${response.status}`);
    }
    const json = await response.json();
    if (json?.code != null && Number(json.code) !== 0) throw new Error(json.msg || json.message || `元宝接口错误 ${json.code}`);
    return json;
  }

  function unwrapDetail(json) {
    const candidates = [json, json?.data, json?.result, json?.response, json?.payload, json?.data?.data, json?.result?.result];
    return candidates.find((item) => item && Array.isArray(item.convs)) || json;
  }

  function findConversationArray(json) {
    const candidates = [json?.conversations, json?.data?.conversations, json?.data, json?.result?.conversations, json?.result, json?.response?.conversations, json?.payload?.conversations];
    return candidates.find(Array.isArray) || [];
  }

  function normalizeConversation(data, target) {
    const turns = [...(data.convs || [])].sort((a, b) => (Number(a?.index) || 0) - (Number(b?.index) || 0));
    const messages = turns.map((turn, sequence) => normalizeTurn(turn, target.id, sequence)).filter(Boolean);
    return {
      id: String(firstValue(data, ["id", "conversationId", "conversation_id"]) || target.id),
      title: normalizeText(data.sessionTitle || data.title || target.title) || "元宝对话",
      url: target.url,
      source: "Tencent Yuanbao",
      agent_id: target.agentId,
      created_at: timestampToIso(data.createTime || messages[0]?.created_at),
      updated_at: timestampToIso(data.updateTime || messages[messages.length - 1]?.created_at),
      exported_at: new Date().toISOString(),
      messages,
    };
  }

  function normalizeTurn(turn, conversationId, sequence) {
    if (!turn) return null;
    const speaker = String(turn.speaker || "").toLowerCase();
    const role = speaker === "human" || speaker === "user" ? "user" : speaker === "ai" || speaker === "assistant" ? "assistant" : "unknown";
    const textParts = [];
    const thinkingParts = [];
    const attachments = [];
    const citations = [];
    for (const speech of turn.speechesV2 || []) {
      for (const block of speech?.content || []) extractBlock(block, textParts, thinkingParts, attachments, citations);
    }
    if (!textParts.length && typeof turn.displayPrompt === "string") textParts.push(turn.displayPrompt);
    if (!textParts.length && typeof turn.speech === "string") textParts.push(turn.speech);
    const text = normalizeText(textParts.join("\n\n"));
    const thinking = normalizeText(thinkingParts.join("\n\n"));
    if (!text && !thinking && !attachments.length && !citations.length) return null;
    const id = String(turn.id || `${conversationId}_turn_${turn.index ?? sequence}_${speaker || "unknown"}`);
    const markdown = messageMarkdown(text, thinking, attachments, citations);
    const model = firstValue(turn.speechesV2?.[0] || {}, ["chatModelId", "modelId"]);
    const hash = hashString(JSON.stringify({ role, text, thinking, attachments, citations }));
    return {
      id,
      role,
      text,
      markdown,
      html: `<div>${escapeHtml(text).replace(/\n/g, "<br>")}</div>`,
      thinking,
      attachments,
      citations,
      model: model || null,
      created_at: timestampToIso(turn.createTime),
      index: turn.index ?? sequence,
      hash,
    };
  }

  function extractBlock(block, textParts, thinkingParts, attachments, citations) {
    if (!block || typeof block !== "object") return;
    const type = String(block.type || "").toLowerCase();
    if (type === "text" && block.msg) textParts.push(String(block.msg));
    else if (type === "think") {
      const value = typeof block.content === "string" ? block.content : collectNestedText(block.content);
      if (value) thinkingParts.push(`${block.title ? `${block.title}\n` : ""}${value}`);
    } else if (type === "searchguid" || Array.isArray(block.docs)) {
      for (const doc of block.docs || []) citations.push({ title: doc.title || "参考资料", url: doc.url || "", source: doc.sourceName || "", quote: doc.quote || "" });
    } else if (["image", "file", "pdf", "ppt", "doc", "code", "video", "audio"].includes(type) || block.url) {
      attachments.push({ type: type || "file", name: block.fileName || block.name || "附件", url: block.url || block.src || "" });
    } else if (block.msg) textParts.push(String(block.msg));
    if (Array.isArray(block.content) && type !== "think") for (const child of block.content) extractBlock(child, textParts, thinkingParts, attachments, citations);
  }

  function collectNestedText(value) {
    if (typeof value === "string") return value;
    if (!Array.isArray(value)) return "";
    return value.map((item) => typeof item === "string" ? item : item?.msg || item?.content || "").join("\n");
  }

  function messageMarkdown(text, thinking, attachments, citations) {
    const out = [];
    if (text) out.push(text);
    if (thinking) out.push(`<details><summary>思考过程</summary>\n\n${thinking}\n\n</details>`);
    for (const item of attachments) if (item.url) out.push(`[${item.name}](${item.url})`);
    if (citations.length) {
      out.push("### 参考资料", ...citations.map((item, index) => `${index + 1}. [${item.title}](${item.url || "#"})${item.source ? ` — ${item.source}` : ""}`));
    }
    return out.join("\n\n");
  }

  async function localizeAttachments(messages, base, entries) {
    const seen = new Map();
    let index = 0;
    for (const message of messages) {
      for (const attachment of message.attachments) {
        if (!attachment.url) continue;
        if (seen.has(attachment.url)) { attachment.path = seen.get(attachment.url); continue; }
        try {
          const response = await fetch(attachment.url, { credentials: "include" });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const blob = await response.blob();
          const name = `${String(++index).padStart(3, "0")}_${sanitize(attachment.name).slice(0, 60)}${extensionFor(blob.type, attachment.url, attachment.name)}`;
          const path = `files/${base}/${name}`;
          const relative = `../${path}`;
          entries.push({ path, data: new Uint8Array(await blob.arrayBuffer()) });
          attachment.path = relative;
          seen.set(attachment.url, relative);
        } catch { attachment.path = attachment.url; }
      }
    }
  }

  function conversationToMarkdown(conversation) {
    const out = [`# ${conversation.title}`, "", `- Source: ${conversation.url}`, `- Exported: ${conversation.exported_at}`, ""];
    for (const message of conversation.messages) {
      out.push(`## ${message.role === "user" ? "User" : "Yuanbao"}`, "", message.markdown || message.text, "");
      for (const item of message.attachments) if (item.path && item.path !== item.url) out.push(`[${escapeMarkdown(item.name)}](${item.path})`, "");
    }
    return out.join("\n");
  }

  function conversationToHtml(conversation) {
    const messages = conversation.messages.map((message) => {
      const thinking = message.thinking ? `<details><summary>思考过程</summary><pre>${escapeHtml(message.thinking)}</pre></details>` : "";
      const refs = message.citations.length ? `<ol>${message.citations.map((item) => `<li><a href="${escapeHtml(item.url || "#")}">${escapeHtml(item.title)}</a></li>`).join("")}</ol>` : "";
      const files = message.attachments.map((item) => `<a href="${escapeHtml(item.path || item.url)}">${escapeHtml(item.name)}</a>`).join("<br>");
      return `<section class="message ${message.role}"><div class="label">${message.role === "user" ? "你" : "元宝"}</div><div class="body">${message.html}${thinking}${files ? `<div class="files">${files}</div>` : ""}${refs}</div></section>`;
    }).join("\n");
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(conversation.title)}</title><style>
      *{box-sizing:border-box}body{margin:0;color:#202124;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;line-height:1.65}.wrap{max-width:900px;margin:auto;padding:32px 24px 80px}header{border-bottom:1px solid #ddd;padding-bottom:18px;margin-bottom:28px}h1{font-size:25px;margin:0 0 7px}.meta{color:#6b7280;font-size:13px}.message{display:grid;grid-template-columns:70px 1fr;gap:18px;margin-bottom:34px}.label{font-weight:700;color:#576174}.user .body{background:#f3f6fb;border-radius:16px;padding:14px 18px}.body{min-width:0}.body pre{white-space:pre-wrap;background:#f6f8fa;padding:12px;border-radius:8px}.files{margin-top:12px}.body a{color:#1769aa}@media(max-width:650px){.message{grid-template-columns:1fr;gap:6px}}
    </style></head><body><main class="wrap"><header><h1>${escapeHtml(conversation.title)}</h1><div class="meta"><a href="${escapeHtml(conversation.url)}">原对话</a> · ${escapeHtml(conversation.exported_at)}</div></header>${messages}</main></body></html>`;
  }

  function archiveReadme(index) {
    const incremental = index.export_mode === "incremental";
    return ["腾讯元宝对话导出", "", `导出时间：${index.exported_at}`, `导出模式：${incremental ? "增量" : "全量"}`, `对话：${index.conversation_count}`, `消息：${index.message_count}`, `无更新并跳过：${index.unchanged_count}`, `失败：${index.failed.length}`, "", "json/      结构化数据", "markdown/  Markdown 文件", "html/      可阅读网页", "files/     下载成功的附件", "", "本导出使用元宝网页当前登录状态调用同源会话接口，不上传到第三方。"].join("\r\n");
  }

  function loadSyncState() {
    try {
      const parsed = JSON.parse(localStorage.getItem(SYNC_STATE_KEY) || "null");
      if (parsed?.version === 1 && parsed.conversations && typeof parsed.conversations === "object") return parsed;
    } catch (error) { console.warn("Yuanbao Exporter: 无法读取同步状态", error); }
    return { version: 1, conversations: {} };
  }
  function saveSyncState(state) {
    try {
      state.version = 1;
      state.updated_at = new Date().toISOString();
      localStorage.setItem(SYNC_STATE_KEY, JSON.stringify(state));
      return true;
    } catch (error) { console.error("Yuanbao Exporter: 无法保存同步状态", error); return false; }
  }

  function firstValue(object, keys) { for (const key of keys) if (object?.[key] != null && object[key] !== "") return object[key]; return null; }
  function sameTimestamp(a, b) { return String(a) === String(b) || timestampToIso(a) === timestampToIso(b); }
  function timestampToIso(value) {
    if (!value) return null;
    if (typeof value === "string" && !/^\d+$/.test(value)) { const date = new Date(value); return Number.isNaN(date.getTime()) ? value : date.toISOString(); }
    const number = Number(value); if (!Number.isFinite(number)) return null;
    return new Date(number < 1e12 ? number * 1000 : number).toISOString();
  }
  function normalizeText(value) { return String(value || "").replace(/\u00a0/g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(); }
  function sanitize(value) { return String(value || "").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/^[. ]+|[. ]+$/g, "").slice(0, 90) || "untitled"; }
  function escapeHtml(value) { return String(value || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }
  function escapeMarkdown(value) { return String(value || "").replace(/[\[\]\\]/g, "\\$&"); }
  function cssEscape(value) { return globalThis.CSS?.escape ? CSS.escape(String(value)) : String(value).replace(/["\\]/g, "\\$&"); }
  function hashString(value) { let h1 = 0xdeadbeef, h2 = 0x41c6ce57; for (let i = 0; i < value.length; i++) { const ch = value.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); } h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909); h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909); return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0"); }
  function extensionFor(type, url, name) {
    const map = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/svg+xml": ".svg", "application/pdf": ".pdf" };
    if (map[type]) return map[type];
    for (const candidate of [name, url]) { try { const m = String(candidate || "").match(/\.(png|jpe?g|gif|webp|svg|avif|pdf|docx?|xlsx?|pptx?|txt|zip)(?:$|[?#])/i); if (m) return `.${m[1].toLowerCase().replace("jpeg", "jpg")}`; } catch {} }
    return ".bin";
  }
  function downloadBlob(blob, filename) { const a = document.createElement("a"); const url = URL.createObjectURL(blob); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000); }

  function buildZipBlob(entries) {
    const files = [], central = [], used = new Set(); let offset = 0;
    for (const raw of entries) {
      let path = raw.path.replace(/\\/g, "/");
      if (used.has(path)) { const dot = path.lastIndexOf("."), slash = path.lastIndexOf("/"); const base = dot > slash ? path.slice(0, dot) : path, ext = dot > slash ? path.slice(dot) : ""; let n = 2; while (used.has(`${base}_${n}${ext}`)) n++; path = `${base}_${n}${ext}`; }
      used.add(path);
      const name = te.encode(path), data = typeof raw.data === "string" ? te.encode(raw.data) : raw.data, crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); local.setUint16(8, 0, true); local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, name.length, true);
      files.push(new Uint8Array(local.buffer), name, data);
      const cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true); cd.setUint16(10, 0, true); cd.setUint32(16, crc, true); cd.setUint32(20, data.length, true); cd.setUint32(24, data.length, true); cd.setUint16(28, name.length, true); cd.setUint32(42, offset, true);
      central.push(new Uint8Array(cd.buffer), name); offset += 30 + name.length + data.length;
    }
    if (entries.length > 65535) throw new Error("ZIP 文件数量过多");
    const cdSize = central.reduce((sum, part) => sum + part.length, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    return new Blob([...files, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
  }
  function crc32(bytes) {
    if (!crc32.table) { crc32.table = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let j = 0; j < 8; j++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc32.table[i] = c >>> 0; } }
    let crc = 0xffffffff; for (let i = 0; i < bytes.length; i++) crc = crc32.table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0;
  }
})();
