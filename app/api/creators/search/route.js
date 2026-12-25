import { NextResponse } from "next/server";
import { keenableSearch } from "@/lib/keenable";
import { aiChat, aiConfigured } from "@/lib/ai";
import { guardRequest, chargeQuota } from "@/lib/guard";
import { readJson, reqString, enumString, errorResponse } from "@/lib/validate";
import { tagThirdParty } from "@/lib/provenance";
import { parseRateRange } from "@/lib/parse";

export const dynamic = "force-dynamic";
// OpenNext Cloudflare 使用 Node.js runtime（nodejs_compat），不要改成 edge。
export const runtime = "nodejs";
export const maxDuration = 120;

// 第 2 步（降级通道）：未导入 EasyKOL 时，用 Keenable 搜索达人初筛（第三方数据）。
export async function POST(req) {
  try {
    const ctx = await guardRequest(req, "creators-search", { expensive: true });
    const { identity, limits } = ctx;
    const body = await readJson(req);
    const keyword = reqString(body.keyword, "关键词", { max: 60 });
    const platform = enumString(body.platform, "平台", ["tiktok", "xiaohongshu", "douyin", "bilibili", ""], "");
    const collectedAt = new Date().toISOString();
    await chargeQuota(ctx); // 校验通过后才扣每日额度
    const { results: raw } = await keenableSearch({
      query: `best ${keyword} creators ${platform} TikTok Instagram YouTube followers`,
      objective: `找出「${keyword}」赛道的海外达人，含平台、粉丝量与内容定位，用于竞品研究。`,
      maxResults: 8,
      signal: req.signal,
    });
    const results = raw.map((r) => tagThirdParty(r, { sourceName: "Keenable 实时搜索", collectedAt }));
    let items = [];
    if (aiConfigured()) {
      const ai = await aiChat({
        system: "从搜索结果中提取达人信息，只提取结果里明确写出的事实，不编造粉丝数。只输出 JSON。",
        signal: req.signal,
      user: `搜索结果：${JSON.stringify(results)}
输出 JSON：{"items":[{"name":"","platform":"","followers":数字或null,"views":null,"engagementRate":"如 15%-24% 或 null","positioning":"","url":""}]}`,
      });
      items = (ai.items || []).slice(0, 30).map((c) => tagThirdParty({
        name: String(c.name || "").slice(0, 80),
        platform: String(c.platform || "").slice(0, 40),
        followers: Number.isFinite(c.followers) && c.followers >= 0 ? c.followers : null,
        views: Number.isFinite(c.views) && c.views >= 0 ? c.views : null,
        engagementRate: parseRateRange(c.engagementRate)?.invalid ? null : parseRateRange(c.engagementRate),
        positioning: String(c.positioning || "").slice(0, 200),
        url: typeof c.url === "string" && c.url.startsWith("https://") ? c.url : "",
      }, { sourceName: "Keenable 搜索提取", collectedAt }));
    }
    return NextResponse.json({
      source: "keenable",
      sourceType: "third_party",
      collectedAt,
      items,
      results,
      quota: limits.quota,
      summary: "Keenable 初筛结果（第三方数据，非 EasyKOL）：只有公开搜索能拿到的信息，没有受众画像与商务邮箱。导入 EasyKOL 表格可获得平台侧指标。",
    });
  } catch (e) {
    const { status, body } = errorResponse(e);
    return NextResponse.json(body, { status, headers: e.retryAfterSec ? { "Retry-After": String(e.retryAfterSec) } : {} });
  }
}
