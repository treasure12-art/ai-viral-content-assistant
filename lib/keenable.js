// Keenable 公开 MCP 端点客户端（免密钥，有速率限制）
// 协议：Streamable HTTP MCP，先 initialize，再 tools/call。
import { combineSignals } from "./abort.js";

const ENDPOINT = "https://api.keenable.ai/mcp-public";
const PROTOCOLS = new Set(["2025-11-25", "2025-06-18", "2025-03-26"]);

class McpClient {
  constructor(signal) {
    this.signal = signal; // 客户端取消信号（V2.1.1 竞态修复）
    this.session = null;
    this.protocol = "2025-11-25";
    this.seq = 0;
  }

  async send(method, params, { notification = false } = {}) {
    this.seq += 1;
    const id = notification ? undefined : this.seq;
    const body = { jsonrpc: "2.0", method, params };
    if (id !== undefined) body.id = id;
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": this.protocol,
    };
    if (this.session) headers["Mcp-Session-Id"] = this.session;
    const combined = combineSignals([this.signal], 45000);
    let res;
    try {
      res = await fetch(ENDPOINT, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        redirect: "error",
        signal: combined.signal,
      });
    } finally {
      combined.cleanup();
    }
    const session = res.headers.get("mcp-session-id");
    if (session) this.session = session;
    if (notification) {
      if (res.status !== 202 && !res.ok) throw new Error(`Keenable 初始化通知失败 HTTP ${res.status}`);
      return null;
    }
    if (!res.ok) throw new Error(`Keenable 返回 HTTP ${res.status}（可能触发免费速率限制，稍后重试）`);
    const ctype = res.headers.get("content-type") || "";
    const text = await res.text();
    let payloads = [];
    if (ctype.includes("text/event-stream")) {
      for (const line of text.split(/\r?\n/)) {
        if (line.startsWith("data:")) {
          try { payloads.push(JSON.parse(line.slice(5).trim())); } catch {}
        }
      }
    } else {
      payloads = [JSON.parse(text)];
    }
    const msg = payloads.find((p) => p && p.id === id);
    if (!msg) throw new Error("Keenable 返回了无法匹配的响应");
    if (msg.error) throw new Error(`Keenable 错误：${msg.error.message || "未知"}`);
    return msg.result;
  }

  async initialize() {
    const result = await this.send("initialize", {
      protocolVersion: this.protocol,
      capabilities: {},
      clientInfo: { name: "ai-viral-content-assistant", version: "2.1.1" },
    });
    if (!PROTOCOLS.has(result?.protocolVersion)) throw new Error("Keenable 协议版本不受支持");
    this.protocol = result.protocolVersion;
    await this.send("notifications/initialized", {}, { notification: true });
  }

  async callTool(name, args) {
    await this.initialize();
    const result = await this.send("tools/call", { name, arguments: args });
    const text = (result?.content || [])
      .filter((c) => c.type === "text")
      .map((c) => c.text)
      .join("\n");
    if (result?.isError) throw new Error(text || "Keenable 工具调用失败");
    return text;
  }
}

export async function keenableSearch({ query, objective, maxResults = 8, signal }) {
  const client = new McpClient(signal);
  const text = await client.callTool("search_web_pages", {
    query,
    objective,
    max_results: Math.min(Math.max(maxResults, 1), 20),
  });
  return { raw: text, results: parseSearchText(text) };
}

export async function keenableFetch(urls, signal) {
  const client = new McpClient(signal);
  const text = await client.callTool("fetch_page_content", { urls: urls.slice(0, 3) });
  return text.slice(0, 20000);
}

// 解析 Keenable 文本结果为结构化来源列表（标题/URL/日期/摘要）
export function parseSearchText(text) {
  const blocks = text.split(/\n---\n/);
  const results = [];
  for (const block of blocks) {
    const title = block.match(/Title:\s*(.+)/)?.[1]?.trim();
    const url = block.match(/URL:\s*(\S+)/)?.[1]?.trim();
    if (!title || !url) continue;
    const publishedAt = block.match(/Published:\s*(\S+)/)?.[1] || null;
    const snippet = block.split(/Snippets:\s*/)[1]?.trim().slice(0, 1200) || "";
    results.push({ title, url, publishedAt, snippet });
  }
  return results;
}

// 轻量探活：只做 MCP initialize 握手，不消耗搜索额度。结果缓存 60 秒。
let pingCache = { at: 0, result: null };
export async function keenablePing() {
  const now = Date.now();
  if (pingCache.result && now - pingCache.at < 60_000) return pingCache.result;
  const started = Date.now();
  try {
    const client = new McpClient();
    await Promise.race([
      client.initialize(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("探活超时（8 秒）")), 8000)),
    ]);
    pingCache = { at: now, result: { reachable: true, latencyMs: Date.now() - started, checkedAt: new Date().toISOString() } };
  } catch (e) {
    pingCache = { at: now, result: { reachable: false, error: e.message, checkedAt: new Date().toISOString() } };
  }
  return pingCache.result;
}
