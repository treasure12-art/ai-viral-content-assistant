import { NextResponse } from "next/server";
import { keenableSearch } from "@/lib/keenable";
import { aiChat, aiConfigured, AI_NOT_CONFIGURED_MSG } from "@/lib/ai";
import { guardRequest, chargeQuota } from "@/lib/guard";
import { readJson, reqString, optString, enumString, errorResponse } from "@/lib/validate";
import { tagThirdParty, tagAiInferred } from "@/lib/provenance";
import { scoreTopic, sortTopics, DIMENSIONS_PROMPT } from "@/lib/scoring";

export const dynamic = "force-dynamic";
// OpenNext Cloudflare 使用 Node.js runtime（nodejs_compat），不要改成 edge。
export const runtime = "nodejs";
export const maxDuration = 120;

// 关键词分析（单步版）：真实搜索（第三方）+ AI 话题/选题（推断，公式评分）。
export async function POST(req) {
  try {
    const ctx = await guardRequest(req, "analyze", { expensive: true });
    const { identity, limits } = ctx;
    const body = await readJson(req);
    const keyword = reqString(body.keyword, "关键词", { max: 60 });
    const platform = enumString(body.platform, "平台", ["tiktok", "xiaohongshu", "douyin", "bilibili"], "xiaohongshu");
    const audience = optString(body.audience, "目标人群", { max: 80 });
    const goal = optString(body.goal, "目标", { max: 40 }) || "涨粉";
    const weights = body.weights && typeof body.weights === "object" ? body.weights : undefined;
    await chargeQuota(ctx); // 校验通过后才扣每日额度
    const collectedAt = new Date().toISOString();
    const { results: raw } = await keenableSearch({
      query: `${keyword} ${platform} 热门 爆款 标题 选题`,
      objective: `分析「${keyword}」在 ${platform} 的热门内容特征、标题套路与用户关注点。`,
      maxResults: 8,
      signal: req.signal,
    });
    const results = raw.map((r) => tagThirdParty(r, { sourceName: "Keenable 实时搜索", collectedAt }));
    const base = { keyword, platform, audience, goal, results, searchedAt: collectedAt, quota: limits.quota };
    if (!aiConfigured()) return NextResponse.json({ ...base, ai: null, aiNote: AI_NOT_CONFIGURED_MSG });
    const ai = await aiChat({
      system: "你是内容分析师。不要直接给总分，只给各维度原始评估与依据；分数是 AI 推断而非平台真实指标。只输出 JSON。",
      signal: req.signal,
      user: `关键词：${keyword}；平台：${platform}；人群：${audience || "未指定"}；目标：${goal}。
搜索结果：${JSON.stringify(results).slice(0, 10000)}
输出 JSON：{"summary":"","topics":[],"audienceConcerns":[],"titlePatterns":[],"contentFeatures":[],"topicIdeas":[{"title":"","angle":"",${DIMENSIONS_PROMPT}}],"copyDrafts":[{"title":"","body":""}]}`,
    });
    if (Array.isArray(ai.topicIdeas)) {
      ai.topicIdeas = ai.topicIdeas.map((t) => tagAiInferred({ ...t, scoring: scoreTopic(t.dimensions, weights) }));
      ai.topicIdeas = sortTopics(ai.topicIdeas); // 覆盖率校正排序（V2.1.1）
    }
    return NextResponse.json({ ...base, ai: tagAiInferred(ai) });
  } catch (e) {
    const { status, body } = errorResponse(e);
    return NextResponse.json(body, { status, headers: e.retryAfterSec ? { "Retry-After": String(e.retryAfterSec) } : {} });
  }
}
