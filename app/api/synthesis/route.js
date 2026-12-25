import { NextResponse } from "next/server";
import { aiChat } from "@/lib/ai";
import { guardRequest, chargeQuota } from "@/lib/guard";
import { listRecords } from "@/lib/store";
import { readJson, reqString, optString, enumString, errorResponse } from "@/lib/validate";
import { tagAiInferred } from "@/lib/provenance";
import { scoreTopic, sortTopics, clampScore, poolInsights, poolMatchScore, outcomeDeviations, DIMENSIONS_PROMPT } from "@/lib/scoring";

export const dynamic = "force-dynamic";
// OpenNext Cloudflare 使用 Node.js runtime（nodejs_compat），不要改成 edge。
export const runtime = "nodejs";
export const maxDuration = 120;

// 第 4 步：综合前三步 + 真实样本池生成选题。
// 评分：AI 给各维原始评估；账号匹配度在样本 ≥3 时与样本池匹配分各占一半；
// 综合分由可解释公式计算并按分排序。样本池同时回看历史推荐偏差。
export async function POST(req) {
  try {
    const ctx = await guardRequest(req, "synthesis", { expensive: true });
    const { identity, limits } = ctx;
    const body = await readJson(req, { maxBytes: 600_000 });
    const keyword = reqString(body.keyword, "关键词", { max: 60 });
    const platform = enumString(body.platform, "平台", ["tiktok", "xiaohongshu", "douyin", "bilibili", ""], "");
    const audience = optString(body.audience, "目标人群", { max: 80 });
    const goal = optString(body.goal, "目标", { max: 40 }) || "涨粉";
    const { hot, creators, breakdown } = body;
    const weights = body.weights && typeof body.weights === "object" ? body.weights : undefined;
    await chargeQuota(ctx); // 校验通过后才扣每日额度

    // 真实样本池（用户导入数据）：登录/本地模式均按当前身份读取，读不到不阻断
    let notes = [];
    try {
      const recs = await listRecords(identity, "note");
      notes = recs.map((r) => r.payload).filter(Boolean);
    } catch { notes = []; }
    const insights = poolInsights(notes);
    const deviations = outcomeDeviations(notes);

    const synthesis = await aiChat({
      system: "你是内容策略顾问。只依据提供的热点、达人、拆解与样本池数据生成建议，不编造指标；不要直接给选题总分，只给各维度原始评估与依据。只输出 JSON。",
      signal: req.signal,
      user: `赛道：${keyword}；平台：${platform || "不限"}；人群：${audience || "未指定"}；目标：${goal}。
热点研究：${JSON.stringify(hot?.ai || hot?.results?.slice(0, 8) || null).slice(0, 12000)}
达人数据（来源 ${creators?.source || "无"}，${creators?.sourceType || "未知"}）：${JSON.stringify(creators?.items || []).slice(0, 6000)}
转写拆解：${JSON.stringify(breakdown || null).slice(0, 6000)}
真实样本池洞察（用户导入，${insights.sampleCount} 条）：${JSON.stringify(insights).slice(0, 2000)}
输出 JSON：{"headline":"一句话核心判断","summary":"综合分析","topicIdeas":[{"title":"","angle":"","hook":"前2秒画面大字","format":"","outline":[],"basedOn":"依据哪一步数据",${DIMENSIONS_PROMPT}}],"copyDrafts":[{"title":"","coverText":"","body":"可直接拍的口播稿","hashtags":[]}],"actionPlan":["五步执行计划"],"risks":["风险提示"]}`,
    });

    if (Array.isArray(synthesis.topicIdeas)) {
      synthesis.topicIdeas = synthesis.topicIdeas.map((t) => {
        const dims = { ...(t.dimensions || {}) };
        const pool = poolMatchScore(t.title, notes, keyword);
        if (pool.score !== null) {
          // clampScore 保证 AI 给 null 时保持缺失，不被 Number(null)=0 误当 0 分混合
          const aiFit = clampScore(dims.accountFit?.score);
          const blended = aiFit !== null ? Math.round((aiFit + pool.score) / 2) : pool.score;
          dims.accountFit = {
            score: blended,
            basis: `AI评估 ${aiFit !== null ? aiFit : "无"} 与样本池匹配 ${pool.score} 各占一半。${pool.reason}`,
          };
        }
        return tagAiInferred({ ...t, dimensions: dims, poolMatch: pool, scoring: scoreTopic(dims, weights) });
      });
      synthesis.topicIdeas = sortTopics(synthesis.topicIdeas); // 覆盖率校正排序（V2.1.1）
    }

    return NextResponse.json({
      synthesis: tagAiInferred(synthesis),
      pool: { insights, deviations },
      quota: limits.quota,
    });
  } catch (e) {
    const { status, body } = errorResponse(e);
    return NextResponse.json(body, { status, headers: e.retryAfterSec ? { "Retry-After": String(e.retryAfterSec) } : {} });
  }
}
