// 输入校验工具：所有 API 入口统一走这里，非法输入返回 400 并说明原因，不进业务逻辑。
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function badRequest(msg) {
  return new HttpError(400, msg);
}

export async function readJson(req, { maxBytes = 1_000_000 } = {}) {
  const text = await req.text();
  if (text.length > maxBytes) {
    throw new HttpError(413, `请求体过大（上限 ${Math.round(maxBytes / 1024)}KB），请删减后重试`);
  }
  if (!text.trim()) return {};
  try {
    const v = JSON.parse(text);
    if (v === null || typeof v !== "object" || Array.isArray(v)) throw badRequest("请求体必须是 JSON 对象");
    return v;
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw badRequest("请求体不是有效 JSON");
  }
}

export function reqString(v, field, { max = 200, min = 1 } = {}) {
  if (typeof v !== "string" || v.trim().length < min) throw badRequest(`请填写${field}`);
  const s = v.trim();
  if (s.length > max) throw badRequest(`${field}过长（上限 ${max} 字）`);
  return s;
}

export function optString(v, field, { max = 200 } = {}) {
  if (v === undefined || v === null || v === "") return "";
  if (typeof v !== "string") throw badRequest(`${field}必须是文本`);
  const s = v.trim();
  if (s.length > max) throw badRequest(`${field}过长（上限 ${max} 字）`);
  return s;
}

export function enumString(v, field, allowed, fallback) {
  if (v === undefined || v === null || v === "") {
    if (fallback !== undefined) return fallback;
    throw badRequest(`请填写${field}`);
  }
  if (!allowed.includes(v)) throw badRequest(`${field}不合法，可选：${allowed.join(" / ")}`);
  return v;
}

// 非负整数（点赞/收藏/评论等真实指标）：拒绝负数、小数、非数字字符串、超大值。
export function nonNegInt(v, field, { max = 1_000_000_000, required = false } = {}) {
  if (v === undefined || v === null || v === "") {
    if (required) throw badRequest(`请填写${field}`);
    return null;
  }
  const n = typeof v === "number" ? v : Number(String(v).trim());
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw badRequest(`${field}必须是整数，收到：${v}`);
  if (n < 0) throw badRequest(`${field}不能为负数`);
  if (n > max) throw badRequest(`${field}超出合理范围（上限 ${max}）`);
  return n;
}

export function score0to100(v, field) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw badRequest(`${field}必须是 0-100 的数字`);
  return Math.round(n * 10) / 10;
}

export function httpsUrl(v, field) {
  const s = reqString(v, field, { max: 2000 });
  let u;
  try { u = new URL(s); } catch { throw badRequest(`${field}不是有效链接`); }
  if (u.protocol !== "https:") throw badRequest(`${field}必须是 https 链接`);
  return s;
}

export function errorResponse(e) {
  // 客户端已取消（切换关键词/断开）：499 表示请求被客户端中止，不当服务器错误
  if (e?.name === "AbortError" || e?.code === "ABORT_ERR" || e?.cause?.name === "AbortError") {
    return { status: 499, body: { error: "请求已取消（赛道已变更或连接断开）", cancelled: true } };
  }
  const status = e?.status || (e?.code === "AI_NOT_CONFIGURED" ? 503 : 500);
  return { status, body: { error: e?.message || "服务器错误" } };
}
