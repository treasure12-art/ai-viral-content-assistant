import { NextResponse } from "next/server";
import { keenableSearch, keenableFetch } from "@/lib/keenable";
import { aiChat, aiConfigured, AI_NOT_CONFIGURED_MSG } from "@/lib/ai";
import { guardRequest, chargeQuota } from "@/lib/guard";
import { readJson, reqString, optString, enumString, errorResponse } from "@/lib/validate";
import { tagThirdParty, tagAiInferred } from "@/lib/provenance";
import { scoreTopic, sortTopics, DIMENSIONS_PROMPT } from "@/lib/scoring";

export const dynamic = "force-dynamic";
// OpenNext Cloudflare 使用 Node.js runtime（nodejs_compat），不要改成 edge。
export const runtime = "nodejs";
export const maxDuration = 120;

// 第 1 步：Keenable 热点研究。来源带链接/发布日期/采集时间（第三方数据），
// 话题各维评分为 AI 推断，综合分由可解释公式计算。
export async function POST(req) {
  try {
    const ctx = await guardRequest(req, "hot-research", { expensive: true });
    const { identity, limits } = ctx;
    const body = await readJson(req);
    const keyword = reqString(body.keyword, "关键词", { max: 60 });
    const platform = enumString(body.platform, "平台", ["tiktok", "xiaohongshu", "douyin", "bilibili", ""], "");
    const audience = optString(body.audience, "目标人群", { max: 80 });
    const goal = optString(body.goal, "目标", { max: 40 }) || "涨粉";
    const weights = body.weights && typeof body.weights === "object" ? body.weights : undefined;
    await chargeQuota(ctx); // 校验通过后才扣每日额度

    const collectedAt = new Date().toISOString();
    const queries = [
      `${keyword} trending viral topics ${platform} recent`,
      `${keyword} 热门话题 爆款 选题 趋势`,
      `${keyword} audience concerns questions problems beginners`,
    ];
    const all = [];
    for (const q of queries) {
      const { results } = await keenableSearch({
        query: q,
        objective: `研究「${keyword}」赛道当前热门话题、爆款形式与用户关注点，目标人群：${audience || "未指定"}，目标：${goal}。`,
        maxResults: 6,
        signal: req.signal,
      });
      all.push(...results.map((r) => tagThirdParty(
        { ...r, query: q, rawMetrics: { publishedAt: r.publishedAt || null } },
        { sourceName: "Keenable 实时搜索", collectedAt }
      )));
    }
    const seen = new Set();
    const results = all.filter((r) => !seen.has(r.url) && seen.add(r.url)).slice(0, 15);

    let fetched = "";
    let fetchedUrls = [];
    try {
      fetchedUrls = results.slice(0, 3).map((r) => r.url);
      fetched = await keenableFetch(fetchedUrls, req.signal);
    } catch (e) {
      if (e?.name === "AbortError") throw e; // 客户端取消不吞掉，立即停止
      fetchedUrls = []; /* 全文抓取失败不阻断主流程，如实记录为空 */
    }

    const base = {
      keyword, platform, audience, goal, results,
      searchedAt: collectedAt,
      evidence: {
        sourceCount: results.length,
        fetchedFullTextUrls: fetchedUrls,
        note: "来源为第三方搜索结果（附原始链接与采集时间）；话题评分为 AI 推断，综合分由公式计算",
      },
      quota: limits.quota,
    };
    if (!aiConfigured()) {
      return NextResponse.json({ ...base, ai: null, aiNote: AI_NOT_CONFIGURED_MSG });
    }
    const ai = await aiChat({
      system: "你是短视频内容策略分析师。只依据提供的真实搜索结果分析，不编造数据；不要直接给话题总分，只给各维度原始评估与依据。只输出 JSON。",
      signal: req.signal,
      user: `赛道关键词：${keyword}；平台：${platform || "不限"}；人群：${audience || "未指定"}；目标：${goal}。
搜索结果：${JSON.stringify(results.map((r) => ({ title: r.title, url: r.url, publishedAt: r.publishedAt, snippet: r.snippet })))}
全文摘录：${fetched.slice(0, 8000)}
输出 JSON：{"summary":"趋势判断一段话","topics":[{"name":"","why":"依据哪条结果","angle":"可执行选题角度","evidenceUrls":[],${DIMENSIONS_PROMPT}}],"audienceSignals":[{"signal":"用户关注点","source":"数据出处或链接"}]}`,
    });
    if (Array.isArray(ai.topics)) {
      ai.topics = ai.topics.map((t) => tagAiInferred({ ...t, scoring: scoreTopic(t.dimensions, weights) }));
      ai.topics = sortTopics(ai.topics); // 覆盖率校正排序（V2.1.1）
    }
    return NextResponse.json({ ...base, ai: tagAiInferred(ai) });
  } catch (e) {
    const { status, body } = errorResponse(e);
    return NextResponse.json(body, { status, headers: e.retryAfterSec ? { "Retry-After": String(e.retryAfterSec) } : {} });
  }
}
