import { NextResponse } from "next/server";
import { aiChat } from "@/lib/ai";
import { guardRequest, chargeQuota } from "@/lib/guard";
import { readJson, reqString, optString, errorResponse } from "@/lib/validate";
import { tagAiInferred } from "@/lib/provenance";

export const dynamic = "force-dynamic";
// OpenNext Cloudflare 使用 Node.js runtime（nodejs_compat），不要改成 edge。
export const runtime = "nodejs";
export const maxDuration = 120;

// 第 3 步后半：转写文本拆解（AI 推断，依据转写原文）。
export async function POST(req) {
  try {
    const ctx = await guardRequest(req, "breakdown", { expensive: true });
    const { identity, limits } = ctx;
    const body = await readJson(req, { maxBytes: 600_000 });
    const transcript = reqString(body.transcript, "转写文本", { max: 120_000 });
    const title = optString(body.title, "标题", { max: 120 });
    await chargeQuota(ctx); // 校验通过后才扣每日额度
    const breakdown = await aiChat({
      system: "你是短视频内容拆解专家。只依据转写文本分析，引用原句时保持简短。只输出 JSON。",
      signal: req.signal,
      user: `标题：${title || "未命名"}
转写文本：${transcript.slice(0, 30000)}
输出 JSON：{"hook":"开头钩子拆解","structure":["内容结构分段"],"phrases":["可复用话术及仿写"],"interaction":["评论/收藏/转发设计"],"takeaways":["可迁移要点"]}`,
    });
    return NextResponse.json({ breakdown: tagAiInferred(breakdown), quota: limits.quota });
  } catch (e) {
    const { status, body } = errorResponse(e);
    return NextResponse.json(body, { status, headers: e.retryAfterSec ? { "Retry-After": String(e.retryAfterSec) } : {} });
  }
}
