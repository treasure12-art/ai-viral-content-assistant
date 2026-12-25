// AI 分析：OpenAI 兼容接口，全部走环境变量，不写死任何密钥。
import { combineSignals } from "./abort.js";

export function aiConfigured() {
  return Boolean(process.env.AI_API_KEY && process.env.AI_MODEL);
}

export const AI_NOT_CONFIGURED_MSG =
  "AI 尚未配置：请在部署平台的环境变量里设置 AI_API_KEY、AI_BASE_URL、AI_MODEL（见 README），或本地复制 .env.example 为 .env.local 后填入。未配置时本工具只展示真实搜索来源，不会假装生成分析。";

export async function aiChat({ system, user, json = true, signal }) {
  if (!aiConfigured()) {
    const err = new Error(AI_NOT_CONFIGURED_MSG);
    err.code = "AI_NOT_CONFIGURED";
    throw err;
  }
  const base = (process.env.AI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  // V2.1.1：客户端取消（切换关键词/断开）时同步取消上游 AI 请求，停止消耗额度
  const combined = combineSignals([signal], 120000);
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.AI_API_KEY}`,
      },
      body: JSON.stringify({
        model: process.env.AI_MODEL,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        temperature: 0.7,
        ...(json ? { response_format: { type: "json_object" } } : {}),
      }),
      signal: combined.signal,
    });
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 300);
      throw new Error(`AI 接口返回 HTTP ${res.status}：${detail}`);
    }
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content || "";
    if (!json) return content;
    try {
      return JSON.parse(content);
    } catch {
      const m = content.match(/\{[\s\S]*\}/);
      if (m) return JSON.parse(m[0]);
      throw new Error("AI 返回内容不是有效 JSON，请重试");
    }
  } finally {
    combined.cleanup();
  }
}
