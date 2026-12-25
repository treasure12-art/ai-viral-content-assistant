import { NextResponse } from "next/server";
import { keenableSearch } from "@/lib/keenable";
import { aiChat, aiConfigured, AI_NOT_CONFIGURED_MSG } from "@/lib/ai";
import { guardRequest, chargeQuota } from "@/lib/guard";
import { listRecords, addRecord } from "@/lib/store";
import { readJson, reqString, optString, enumString, errorResponse } from "@/lib/validate";
import { tagThirdParty, tagAiInferred } from "@/lib/provenance";
import { scoreTopic, sortTopics, clampScore, poolInsights, poolMatchScore, DIMENSIONS_PROMPT } from "@/lib/scoring";

export const dynamic = "force-dynamic";
// OpenNext Cloudflare 使用 Node.js runtime（nodejs_compat），不要改成 edge。
export const runtime = "nodejs";
export const maxDuration = 120;

// 快捷创作模式（V2.1，面向普通创作者）：输入关键词 → 自动热点研究 → 推荐选题 → 创作脚本，一页完成。
// 复用专业模式的 Keenable 搜索、可解释评分与真实样本池；数据来源标注与证据链接不丢。
// 消耗资源接口：走 guardRequest 强制认证 + 限流 + 每日额度，与专业模式一致。
export async function POST(req) {
  try {
    const ctx = await guardRequest(req, "quick", { expensive: true });
    const { identity, limits } = ctx;
    const body = await readJson(req);
    const keyword = reqString(body.keyword, "关键词", { max: 60 });
    const platform = enumString(body.platform, "平台", ["tiktok", "xiaohongshu", "douyin", "bilibili", ""], "xiaohongshu");
    const audience = optString(body.audience, "目标人群", { max: 80 });
    const goal = optString(body.goal, "目标", { max: 40 }) || "涨粉";
    const weights = body.weights && typeof body.weights === "object" ? body.weights : undefined;
    await chargeQuota(ctx); // 校验通过后才扣每日额度

    const collectedAt = new Date().toISOString();
    const queries = [
      `${keyword} trending viral topics ${platform} recent`,
      `${keyword} 热门话题 爆款 选题 用户关注点`,
    ];
    const all = [];
    for (const q of queries) {
      const { results } = await keenableSearch({
        query: q,
        objective: `为普通创作者快速研究「${keyword}」当前热门话题与用户关注点，目标人群：${audience || "未指定"}，目标：${goal}。`,
        maxResults: 6,
        signal: req.signal,
      });
      all.push(...results.map((r) => tagThirdParty(
        { ...r, query: q, rawMetrics: { publishedAt: r.publishedAt || null } },
        { sourceName: "Keenable 实时搜索", collectedAt }
      )));
    }
    const seen = new Set();
    const results = all.filter((r) => !seen.has(r.url) && seen.add(r.url)).slice(0, 12);

    const base = {
      mode: "quick",
      keyword, platform, audience, goal, results,
      searchedAt: collectedAt,
      evidence: {
        sourceCount: results.length,
        note: "来源为第三方搜索结果（附原始链接与采集时间）；选题评分为 AI 推断，综合分由公式计算，缺维明示",
      },
      quota: limits.quota,
    };
    if (!aiConfigured()) {
      return NextResponse.json({ ...base, ai: null, aiNote: AI_NOT_CONFIGURED_MSG });
    }

    // 真实样本池参与账号匹配度（与专业模式第 4 步一致），读不到不阻断
    let notes = [];
    try {
      const recs = await listRecords(identity, "note");
      notes = recs.map((r) => r.payload).filter(Boolean);
    } catch { notes = []; }
    const insights = poolInsights(notes);

    // V2.1.1 一致性修复：两阶段生成。先只生成选题 → 程序评分排序定稿 →
    // 再为排序第一的选题单独生成脚本并绑定 topicId，避免 AI 文案与重排序结果对不上。
    // 代价是多一次 AI 调用（成本在 README 说明）；第二阶段失败时保留选题、脚本如实标注失败。
    const ai = await aiChat({
      system: "你是面向个人创作者的内容策略助手。只依据提供的真实搜索结果，不编造数据；不要直接给选题总分，只给各维度原始评估与依据。只输出 JSON。",
      signal: req.signal,
      user: `赛道关键词：${keyword}；平台：${platform}；人群：${audience || "未指定"}；目标：${goal}。
搜索结果：${JSON.stringify(results.map((r) => ({ title: r.title, url: r.url, publishedAt: r.publishedAt, snippet: r.snippet })))}
真实样本池洞察（用户导入，${insights.sampleCount} 条）：${JSON.stringify(insights).slice(0, 1500)}
输出 JSON：{"summary":"一句话趋势判断","topics":[{"title":"推荐选题","angle":"切入角度","hook":"前2秒画面大字","why":"依据哪条结果","evidenceUrls":[],${DIMENSIONS_PROMPT}}]}`,
    });

    if (Array.isArray(ai.topics)) {
      ai.topics = ai.topics.map((t, i) => {
        const dims = { ...(t.dimensions || {}) };
        const pool = poolMatchScore(t.title, notes, keyword);
        if (pool.score !== null) {
          const aiFit = clampScore(dims.accountFit?.score);
          dims.accountFit = {
            score: aiFit !== null ? Math.round((aiFit + pool.score) / 2) : pool.score,
            basis: `AI评估 ${aiFit !== null ? aiFit : "无"} 与样本池匹配 ${pool.score} 各占一半。${pool.reason}`,
          };
        }
        // topicId 在排序前绑定，排序后脚本与选题靠 id 对应，不靠标题猜测
        return tagAiInferred({ ...t, id: `topic-${i + 1}`, dimensions: dims, poolMatch: pool, scoring: scoreTopic(dims, weights) });
      });
      ai.topics = sortTopics(ai.topics); // 覆盖率校正排序（V2.1.1）
    }

    const topTopic = Array.isArray(ai.topics) ? ai.topics[0] : null;
    ai.script = null;
    if (topTopic) {
      try {
        const scriptAi = await aiChat({
          system: "你是短视频脚本作者。为指定的这一个选题写可直接拍摄的口播稿，只依据给定的选题信息与搜索结果，不编造数据。只输出 JSON。",
          signal: req.signal,
          user: `赛道关键词：${keyword}；平台：${platform}；人群：${audience || "未指定"}；目标：${goal}。
已定稿选题（排序第一）：${JSON.stringify({ id: topTopic.id, title: topTopic.title, angle: topTopic.angle, hook: topTopic.hook, why: topTopic.why, evidenceUrls: topTopic.evidenceUrls || [] })}
搜索结果：${JSON.stringify(results.map((r) => ({ title: r.title, url: r.url, snippet: r.snippet })))}
输出 JSON：{"script":{"coverText":"封面字","body":"可直接拍的口播稿，含开头钩子与结尾互动引导","hashtags":[],"shootingTips":["拍摄提示"]}}`,
        });
        if (scriptAi.script) {
          // 服务端强制绑定：topicId/topicTitle 以定稿选题为准，不信任 AI 回填
          ai.script = tagAiInferred({ ...scriptAi.script, topicId: topTopic.id, topicTitle: topTopic.title });
        } else {
          ai.scriptNote = "脚本生成返回为空，选题已保留，可重试或切专业模式生成文案。";
        }
      } catch (e) {
        if (e?.name === "AbortError") throw e;
        ai.scriptNote = `脚本生成失败（选题已保留）：${e.message}`;
      }
    }

    const payload = { ...base, ai: tagAiInferred(ai), pool: { insights } };
    // 保存到历史（失败不阻断结果返回，如未登录本地模式外的情况）
    try {
      await addRecord(identity, "workflow", { keyword, platform, mode: "quick", quick: payload });
    } catch { /* 记录保存失败不影响本次创作结果 */ }
    return NextResponse.json(payload);
  } catch (e) {
    const { status, body } = errorResponse(e);
    return NextResponse.json(body, { status, headers: e.retryAfterSec ? { "Retry-After": String(e.retryAfterSec) } : {} });
  }
}
