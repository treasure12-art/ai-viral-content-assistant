import { NextResponse } from "next/server";
import { parseCreators } from "@/lib/parse";
import { guardRequest } from "@/lib/guard";
import { readJson, reqString, badRequest, errorResponse } from "@/lib/validate";
import { tagUserImported } from "@/lib/provenance";

export const dynamic = "force-dynamic";
// OpenNext Cloudflare 使用 Node.js runtime（nodejs_compat），不要改成 edge。
export const runtime = "nodejs";

// 第 2 步（EasyKOL 通道）：解析用户导入的达人表格。互动率保留区间，异常值置空并警告。
export async function POST(req) {
  try {
    await guardRequest(req, "creators-import");
    const body = await readJson(req, { maxBytes: 600_000 });
    const text = reqString(body.text, "达人表格文本", { max: 500_000 });
    const parsed = parseCreators(text);
    if (!parsed.length) throw badRequest("未能解析出达人，请检查表格格式（需含昵称列）");
    if (parsed.length > 200) throw badRequest(`一次最多导入 200 位达人，收到 ${parsed.length} 位，请分批导入`);
    const collectedAt = new Date().toISOString();
    const warnings = parsed.flatMap((c) => c._warnings || []);
    const items = parsed.map(({ _warnings, ...c }) =>
      tagUserImported(c, { sourceName: "EasyKOL 表格导入", collectedAt }));
    return NextResponse.json({
      source: "easykol",
      sourceType: "user_imported",
      collectedAt,
      items,
      warnings,
      summary: `已从 EasyKOL 导入 ${items.length} 位达人（用户导入数据），含平台侧粉丝/播放/互动指标；互动率保留原始区间。`,
    });
  } catch (e) {
    const { status, body } = errorResponse(e);
    return NextResponse.json(body, { status });
  }
}
