import { NextResponse } from "next/server";
import { guardRequest, chargeQuota } from "@/lib/guard";
import { readJson, httpsUrl, badRequest, HttpError, errorResponse } from "@/lib/validate";
import { combineSignals } from "@/lib/abort";

export const dynamic = "force-dynamic";
// OpenNext Cloudflare 使用 Node.js runtime（nodejs_compat），不要改成 edge。
export const runtime = "nodejs";
export const maxDuration = 300;

// 上传上限：Vercel 函数请求体上限 4.5MB，留余量设 4MB；大文件请用音频直链或先压缩/抽音频。
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const ALLOWED_MIME = /^(audio\/|video\/mp4|video\/webm|application\/octet-stream)/;

// 第 3 步前半：Deepgram 转写（nova-3，按音频分钟计费）。
// Key 优先级：用户浏览器本地保存并随请求发送的 Key > 服务端环境变量。服务端不保存用户 Key。
// Deepgram 要求 Authorization: Token <key>（不是 Bearer）。
export async function POST(req) {
  try {
    const ctx = await guardRequest(req, "transcribe", { expensive: true });
    const { identity, limits } = ctx;
    const ctype = req.headers.get("content-type") || "";
    let audioUrl = "";
    let userKey = "";
    let file = null;
    if (ctype.includes("multipart/form-data")) {
      const len = Number(req.headers.get("content-length") || 0);
      if (len > MAX_UPLOAD_BYTES + 100_000) {
        throw new HttpError(413, "音频文件过大：部署平台（Vercel）请求体上限 4.5MB，本站限制上传 4MB。请改用音频直链 URL，或先把视频抽成音频/压缩后再上传。");
      }
      const form = await req.formData();
      file = form.get("file");
      userKey = String(form.get("deepgramKey") || "");
      if (file && typeof file.size === "number") {
        if (file.size > MAX_UPLOAD_BYTES) {
          throw new HttpError(413, `音频文件 ${(file.size / 1048576).toFixed(1)}MB 超过 4MB 上限（Vercel 请求体上限 4.5MB）。请改用音频直链 URL，或压缩后再上传。`);
        }
        if (file.type && !ALLOWED_MIME.test(file.type)) {
          throw badRequest(`不支持的文件类型 ${file.type}，请上传音频文件（mp3/wav/m4a 等）或 mp4 视频`);
        }
      }
    } else {
      const body = await readJson(req);
      if (body.audioUrl) audioUrl = httpsUrl(body.audioUrl, "音频直链");
      userKey = typeof body.deepgramKey === "string" ? body.deepgramKey.trim() : "";
      if (userKey.length > 200) throw badRequest("Deepgram Key 格式不合法");
    }
    const key = userKey || process.env.DEEPGRAM_API_KEY;
    if (!key) {
      throw badRequest("未配置 Deepgram Key：请在「设置」里填你自己的 Key（只存浏览器本地），或直接粘贴已有转写文本拆解。");
    }
    await chargeQuota(ctx); // 校验通过后才扣每日额度
    const endpoint = "https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&punctuate=true";
    // V2.1.1：客户端取消时同步取消 Deepgram 请求（注意：已开始转写的计费以 Deepgram 为准）
    const combined = combineSignals([req.signal], 280000);
    let res;
    if (file && typeof file.arrayBuffer === "function") {
      res = await fetch(endpoint, {
        method: "POST",
        headers: { Authorization: `Token ${key}`, "Content-Type": file.type || "audio/mpeg" },
        body: Buffer.from(await file.arrayBuffer()),
        signal: combined.signal,
      });
    } else if (audioUrl) {
      res = await fetch(endpoint, {
        method: "POST",
        headers: { Authorization: `Token ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ url: audioUrl }),
        signal: combined.signal,
      });
    } else {
      throw badRequest("请提供音频直链 URL 或上传音频文件");
    }
    const data = await res.json().catch(() => ({}));
    combined.cleanup();
    if (!res.ok) {
      throw new HttpError(502, `Deepgram 返回 HTTP ${res.status}：${data?.err_msg || data?.message || "请检查 Key 与音频链接"}`);
    }
    const alt = data?.results?.channels?.[0]?.alternatives?.[0];
    return NextResponse.json({
      transcript: alt?.transcript || "",
      durationSec: data?.metadata?.duration ?? null,
      sourceType: "third_party",
      sourceName: "Deepgram nova-3 转写",
      collectedAt: new Date().toISOString(),
      quota: limits.quota,
      note: "转写按音频分钟计费，费用从该 Key 所属 Deepgram 账户扣除。",
    });
  } catch (e) {
    const { status, body } = errorResponse(e);
    return NextResponse.json(body, { status, headers: e.retryAfterSec ? { "Retry-After": String(e.retryAfterSec) } : {} });
  }
}
