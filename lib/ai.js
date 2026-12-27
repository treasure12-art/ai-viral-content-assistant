// AI 分析：OpenAI 兼容接口，全部走环境变量，不写死任何密钥。
import { combineSignals } from "./abort.js";
import { parseJsonLoose } from "./json-repair.js";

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
    const parsed = parseJsonLoose(content);
    if (parsed) return parsed;
    // 解析仍失败：让模型把自己的输出修成合法 JSON 再试一次，不把原始报错抛给用户
    const fix = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.AI_API_KEY}` },
      body: JSON.stringify({
        model: process.env.AI_MODEL,
        messages: [
          { role: "system", content: "把用户给出的文本修复为合法 JSON，只输出 JSON 本身，不要解释、不要代码围栏。保持原有字段和内容，截断处合理补全。" },
          { role: "user", content: content.slice(0, 12000) },
        ],
        temperature: 0,
        response_format: { type: "json_object" },
      }),
      signal: combined.signal,
    }).catch(() => null);
    if (fix?.ok) {
      const fixData = await fix.json().catch(() => null);
      const fixed = parseJsonLoose(fixData?.choices?.[0]?.message?.content || "");
      if (fixed) return fixed;
    }
    throw new Error("AI 返回内容格式异常，已自动修复重试仍失败，请再生成一次");
  } finally {
    combined.cleanup();
  }
}
