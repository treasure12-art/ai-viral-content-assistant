import { NextResponse } from "next/server";
import { addRecord, listRecords, deleteRecord } from "@/lib/store";
import { requireUser } from "@/lib/supabase";
import { guardRequest } from "@/lib/guard";
import { readJson, enumString, reqString, optString, nonNegInt, score0to100, badRequest, errorResponse } from "@/lib/validate";

export const dynamic = "force-dynamic";
// OpenNext Cloudflare 使用 Node.js runtime（nodejs_compat），不要改成 edge。
export const runtime = "nodejs";

const TYPES = ["workflow", "analysis", "note", "favorite"];

// 按类型校验 payload，非法数据（负数/错误格式/超长）一律拦截，不进样本池。
function validatePayload(type, payload) {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw badRequest("payload 必须是对象");
  }
  if (JSON.stringify(payload).length > 500_000) throw badRequest("记录内容过大（上限 500KB）");
  if (type === "note") {
    return {
      title: reqString(payload.title, "样本标题", { max: 200 }),
      likes: nonNegInt(payload.likes, "点赞数", { required: true }),
      collects: nonNegInt(payload.collects, "收藏数", { required: true }),
      comments: nonNegInt(payload.comments, "评论数", { required: true }),
      keyword: optString(payload.keyword, "赛道关键词", { max: 60 }),
      topicTitle: optString(payload.topicTitle, "关联选题", { max: 200 }),
      predictedScore: score0to100(payload.predictedScore, "推荐预测分"),
      sourceType: "user_imported",
    };
  }
  if (type === "favorite") {
    return { ...payload, title: reqString(payload.title, "选题标题", { max: 200 }) };
  }
  // workflow / analysis：至少带关键词，防止串赛道空记录
  return { ...payload, keyword: reqString(payload.keyword, "关键词", { max: 60 }) };
}

export async function GET(req) {
  try {
    const { identity } = await guardRequest(req, "records");
    requireUser(identity);
    const typeParam = new URL(req.url).searchParams.get("type");
    const type = typeParam ? enumString(typeParam, "type", TYPES) : undefined;
    return NextResponse.json({ items: await listRecords(identity, type) });
  } catch (e) {
    const { status, body } = errorResponse(e);
    return NextResponse.json(body, { status });
  }
}

export async function POST(req) {
  try {
    const { identity } = await guardRequest(req, "records");
    requireUser(identity);
    const body = await readJson(req, { maxBytes: 600_000 });
    const type = enumString(body.type, "type", TYPES);
    const payload = validatePayload(type, body.payload);
    return NextResponse.json({ record: await addRecord(identity, type, payload) });
  } catch (e) {
    const { status, body } = errorResponse(e);
    return NextResponse.json(body, { status });
  }
}

export async function DELETE(req) {
  try {
    const { identity } = await guardRequest(req, "records");
    requireUser(identity);
    const id = new URL(req.url).searchParams.get("id");
    if (!id || id.length > 100) throw badRequest("缺少或不合法的 id");
    await deleteRecord(identity, id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    const { status, body } = errorResponse(e);
    return NextResponse.json(body, { status });
  }
}
