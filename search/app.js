const state = {
  index: null,
  queryTokens: [],
};

const els = {
  stats: document.querySelector("#stats"),
  query: document.querySelector("#query"),
  searchBtn: document.querySelector("#searchBtn"),
  clearBtn: document.querySelector("#clearBtn"),
  results: document.querySelector("#results"),
  summary: document.querySelector("#summary"),
  projectFilter: document.querySelector("#projectFilter"),
  topicFilter: document.querySelector("#topicFilter"),
  dateFrom: document.querySelector("#dateFrom"),
  dateTo: document.querySelector("#dateTo"),
  bm25Weight: document.querySelector("#bm25Weight"),
  vectorWeight: document.querySelector("#vectorWeight"),
  rerankWeight: document.querySelector("#rerankWeight"),
  bm25Value: document.querySelector("#bm25Value"),
  vectorValue: document.querySelector("#vectorValue"),
  rerankValue: document.querySelector("#rerankValue"),
  template: document.querySelector("#resultTemplate"),
};

const STOPWORDS = new Set(["的", "了", "和", "是", "我", "你", "在", "有", "the", "and", "or", "to", "of", "in", "for"]);
const CJK = /[\u4e00-\u9fff]/;

function tokenize(text) {
  const raw = String(text || "").toLowerCase().match(/[a-zA-Z0-9_+#.\-]+|[\u4e00-\u9fff]/g) || [];
  const tokens = [];
  let run = "";
  const flush = () => {
    if (!run) return;
    for (const ch of run) if (!STOPWORDS.has(ch)) tokens.push(ch);
    for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2));
    for (let i = 0; i < run.length - 2; i++) tokens.push(run.slice(i, i + 3));
    run = "";
  };
  for (const item of raw) {
    if (CJK.test(item) && item.length === 1) {
      run += item;
    } else {
      flush();
      const cleaned = item.replace(/^[-_.]+|[-_.]+$/g, "");
      if (cleaned.length > 1 && !STOPWORDS.has(cleaned)) tokens.push(cleaned);
    }
  }
  flush();
  return tokens;
}

function stableHash(value) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  return h1 >>> 0;
}

function queryVector(tokens, idf, dims = 192) {
  const counts = new Map();
  for (const token of tokens) counts.set(token, (counts.get(token) || 0) + 1);
  const vector = Array(dims).fill(0);
  for (const [token, tf] of counts) {
    const weight = (1 + Math.log(tf)) * (idf[token] || 1);
    const h = stableHash(token);
    vector[h % dims] += ((h >>> 8) & 1 ? -1 : 1) * weight;
  }
  const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0)) || 1;
  return vector.map((v) => v / norm);
}

function cosine(a, b) {
  if (!a.length || !b.length) return 0;
  let sum = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) sum += a[i] * b[i];
  return Math.max(0, sum);
}

function bm25(doc, tokens) {
  const { k1, b } = state.index.engine.bm25;
  const avg = state.index.stats.avg_doc_len || 1;
  let score = 0;
  const seen = new Set(tokens);
  for (const token of seen) {
    const tf = doc.term_freq[token] || 0;
    if (!tf) continue;
    const idf = state.index.idf[token] || 0;
    score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (doc.length / avg))));
  }
  return score;
}

function normalizeScores(rows, key) {
  const max = Math.max(0.000001, ...rows.map((row) => row[key]));
  for (const row of rows) row[`${key}Norm`] = row[key] / max;
}

function datePass(value, from, to) {
  if (!from && !to) return true;
  if (!value) return false;
  const day = value.slice(0, 10);
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
}

function recencyScore(value) {
  if (!value) return 0;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return 0;
  const days = Math.max(0, (Date.now() - time) / 86400000);
  return 1 / (1 + days / 90);
}

function phraseScore(doc, query) {
  const haystack = `${doc.title}\n${doc.snippet}`.toLowerCase();
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  if (haystack.includes(q)) return 1;
  const words = q.split(/\s+/).filter(Boolean);
  if (!words.length) return 0;
  return words.filter((word) => haystack.includes(word)).length / words.length;
}

function rerank(doc, query, tokens) {
  const titleTokens = new Set(tokenize(doc.title));
  const titleHit = tokens.length ? tokens.filter((token) => titleTokens.has(token)).length / tokens.length : 0;
  const topicHit = tokens.length ? tokens.filter((token) => (doc.topics || []).includes(token)).length / tokens.length : 0;
  const roleBoost = (doc.roles || []).includes("user") && (doc.roles || []).includes("assistant") ? 0.08 : 0;
  return Math.min(1, 0.34 * phraseScore(doc, query) + 0.26 * titleHit + 0.18 * topicHit + 0.14 * recencyScore(doc.updated_at) + roleBoost);
}

function highlight(text, tokens) {
  let escaped = String(text || "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[ch]);
  const terms = [...new Set(tokens.filter((token) => token.length >= 2))].sort((a, b) => b.length - a.length).slice(0, 12);
  for (const term of terms) {
    const safe = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    escaped = escaped.replace(new RegExp(safe, "gi"), (m) => `<mark>${m}</mark>`);
  }
  return escaped;
}

function runSearch() {
  if (!state.index) return;
  const query = els.query.value.trim();
  const tokens = tokenize(query);
  state.queryTokens = tokens;
  const project = els.projectFilter.value;
  const topic = els.topicFilter.value;
  const from = els.dateFrom.value;
  const to = els.dateTo.value;
  const weights = {
    bm25: Number(els.bm25Weight.value),
    vector: Number(els.vectorWeight.value),
    rerank: Number(els.rerankWeight.value),
  };
  const vector = queryVector(tokens, state.index.idf);
  let rows = state.index.chunks.filter((doc) => {
    if (project && doc.project !== project) return false;
    if (topic && !(doc.topics || []).includes(topic)) return false;
    return datePass(doc.updated_at || doc.created_at, from, to);
  });

  rows = rows.map((doc) => ({
    doc,
    bm25: query ? bm25(doc, tokens) : 0,
    vector: query ? cosine(vector, doc.vector || []) : 0,
    rerank: query ? rerank(doc, query, tokens) : recencyScore(doc.updated_at),
  }));

  normalizeScores(rows, "bm25");
  normalizeScores(rows, "vector");
  rows.forEach((row) => {
    row.total = weights.bm25 * row.bm25Norm + weights.vector * row.vectorNorm + weights.rerank * row.rerank;
  });
  rows.sort((a, b) => b.total - a.total);
  renderResults(rows.slice(0, 50), rows.length, query);
}

function renderResults(rows, total, query) {
  els.results.innerHTML = "";
  if (!rows.length) {
    els.summary.textContent = "没有匹配结果。可以放宽时间/主题过滤，或换一种说法。";
    els.results.innerHTML = '<div class="empty">没找到。知识库小精灵翻了翻口袋，暂时空空。</div>';
    return;
  }
  els.summary.textContent = `找到 ${total} 个片段，显示前 ${rows.length} 个。${query ? "已启用混合检索与重排。" : "当前按时间和重排信号排序。"}`;
  for (const row of rows) {
    const node = els.template.content.cloneNode(true);
    const doc = row.doc;
    const title = node.querySelector("h2");
    title.innerHTML = doc.url ? `<a href="${doc.url}" target="_blank" rel="noreferrer">${doc.title}</a>` : doc.title;
    node.querySelector(".meta").textContent = `${doc.source} · ${doc.updated_at ? doc.updated_at.slice(0, 10) : "未知时间"} · 消息 ${doc.message_start}-${doc.message_end}`;
    node.querySelector(".score").textContent = `Score ${row.total.toFixed(3)}`;
    node.querySelector(".snippet").innerHTML = highlight(doc.snippet, state.queryTokens);
    const chips = node.querySelector(".chips");
    for (const item of [doc.project, ...(doc.topics || []).slice(0, 8)]) {
      const span = document.createElement("span");
      span.className = "chip";
      span.textContent = item;
      chips.appendChild(span);
    }
    node.querySelector("pre").textContent = JSON.stringify(
      {
        total: Number(row.total.toFixed(4)),
        bm25: Number(row.bm25Norm.toFixed(4)),
        vector: Number(row.vectorNorm.toFixed(4)),
        rerank: Number(row.rerank.toFixed(4)),
        raw_bm25: Number(row.bm25.toFixed(4)),
        raw_vector: Number(row.vector.toFixed(4)),
      },
      null,
      2,
    );
    els.results.appendChild(node);
  }
}

function fillFilters() {
  for (const project of state.index.projects || []) {
    const opt = document.createElement("option");
    opt.value = project;
    opt.textContent = project;
    els.projectFilter.appendChild(opt);
  }
  for (const topic of state.index.topics || []) {
    const opt = document.createElement("option");
    opt.value = topic.name;
    opt.textContent = `${topic.name} (${topic.count})`;
    els.topicFilter.appendChild(opt);
  }
}

function bindEvents() {
  const rerun = () => runSearch();
  els.searchBtn.addEventListener("click", rerun);
  els.query.addEventListener("keydown", (event) => {
    if (event.key === "Enter") rerun();
  });
  for (const el of [els.projectFilter, els.topicFilter, els.dateFrom, els.dateTo]) el.addEventListener("change", rerun);
  for (const [input, label] of [
    [els.bm25Weight, els.bm25Value],
    [els.vectorWeight, els.vectorValue],
    [els.rerankWeight, els.rerankValue],
  ]) {
    input.addEventListener("input", () => {
      label.textContent = Number(input.value).toFixed(2);
      runSearch();
    });
  }
  els.clearBtn.addEventListener("click", () => {
    els.query.value = "";
    els.projectFilter.value = "";
    els.topicFilter.value = "";
    els.dateFrom.value = "";
    els.dateTo.value = "";
    runSearch();
  });
}

async function init() {
  try {
    const response = await fetch("./search-index.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    state.index = await response.json();
    fillFilters();
    bindEvents();
    const s = state.index.stats;
    els.stats.innerHTML = `${s.conversation_count} 个对话<br>${s.chunk_count} 个可检索片段<br>${state.index.generated_at.slice(0, 10)} 生成`;
    runSearch();
  } catch (error) {
    els.stats.innerHTML = `<span style="color: var(--danger)">索引未加载</span>`;
    els.summary.textContent = "请先运行 start_search.ps1，然后用本地 HTTP 服务打开本页面。";
    els.results.innerHTML = `<div class="empty">加载 search-index.json 失败：${error.message}</div>`;
  }
}

init();
