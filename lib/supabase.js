// Supabase 可选集成（Auth + Postgres + RLS），零 SDK 依赖，走官方 REST 接口。
// 配置 NEXT_PUBLIC_SUPABASE_URL + NEXT_PUBLIC_SUPABASE_ANON_KEY 后启用多用户模式：
// - 前端邮箱魔法链接登录（/auth/v1/otp），access_token 存浏览器，请求带 Authorization: Bearer
// - 服务端用用户 token 调 PostgREST，RLS 策略保证只能读写自己的数据（见 supabase/migrations/）
// 未配置时为本地单用户模式（JSON 文件），不适合公开多用户，界面会明确标注。
import { HttpError } from "./validate.js";

export function supabaseConfigured() {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

export function supabasePublicConfig() {
  if (!supabaseConfigured()) return null;
  return {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/$/, ""),
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  };
}

// 是否强制登录（V2.1）：
// - REQUIRE_AUTH=1：强制。消耗资源的接口（AI 分析/热点研究/转写/拆解/选题/达人初筛/快捷创作）
//   与记录接口未登录一律 401。即使还没配 Supabase 也强制——此时无人能登录，等于先锁站，
//   适合「先部署、配好登录再开放」的场景。
// - REQUIRE_AUTH=0：不强制（本地单用户/演示用，公开站不推荐，匿名可消耗你的 API 额度）。
// - 未设置：配置了 Supabase 默认强制（可用旧变量 SUPABASE_REQUIRE_AUTH=0 放宽）；
//   未配置 Supabase 为本地单用户模式，不强制，界面明确标注。
export function authRequired() {
  if (process.env.REQUIRE_AUTH === "1") return true;
  if (process.env.REQUIRE_AUTH === "0") return false;
  if (!supabaseConfigured()) return false;
  return process.env.SUPABASE_REQUIRE_AUTH !== "0";
}

export function authModeNote() {
  if (process.env.REQUIRE_AUTH === "1" && !supabaseConfigured()) {
    return "已强制登录（REQUIRE_AUTH=1）但尚未配置 Supabase：消耗资源的接口当前全部返回 401，配好 Supabase 登录后开放";
  }
  if (authRequired()) return "已强制登录：消耗资源的接口与记录接口未登录返回 401，匿名用户无法消耗 API 额度";
  if (supabaseConfigured()) return "已配置 Supabase 但未强制登录（REQUIRE_AUTH=0）：匿名用户仍可调用消耗资源的接口，公开站不推荐";
  return "本地单用户模式未强制登录：仅适合本机使用，公开部署前请配置 Supabase 并保持强制登录";
}

function bearerToken(req) {
  const h = req.headers.get("authorization") || "";
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : "";
}

// 解析请求身份：{ userId, email, token, mode: 'supabase'|'local'|'anonymous' }
export async function resolveIdentity(req) {
  if (!supabaseConfigured()) return { userId: "local", email: null, token: "", mode: "local" };
  const token = bearerToken(req);
  if (!token) return { userId: null, email: null, token: "", mode: "anonymous" };
  const { url, anonKey } = supabasePublicConfig();
  const res = await fetch(`${url}/auth/v1/user`, {
    headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new HttpError(401, "登录状态已失效，请重新登录");
  const user = await res.json();
  if (!user?.id) throw new HttpError(401, "登录状态已失效，请重新登录");
  return { userId: user.id, email: user.email || null, token, mode: "supabase" };
}

export function requireUser(identity) {
  if (authRequired() && identity.mode !== "supabase") {
    throw new HttpError(401, "请先登录：本站已强制登录，历史/样本池/收藏按账号隔离保存");
  }
  return identity;
}

// 消耗资源接口的强制认证（V2.1）：与记录接口同一开关，匿名不得消耗 API 额度。
export function requireAuthForExpensive(identity) {
  if (authRequired() && identity.mode !== "supabase") {
    throw new HttpError(
      401,
      supabaseConfigured()
        ? "请先登录：AI 分析/热点研究/转写等消耗资源的接口须登录后使用，匿名调用已关闭"
        : "本站已强制登录（REQUIRE_AUTH=1）但尚未配置 Supabase 登录，消耗资源的接口暂不开放"
    );
  }
  return identity;
}

// 用用户 token 访问 PostgREST，RLS 在数据库层强制隔离。
export async function supabaseRest(identity, path, { method = "GET", body, prefer } = {}) {
  const { url, anonKey } = supabasePublicConfig();
  const res = await fetch(`${url}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${identity.token}`,
      "Content-Type": "application/json",
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    throw new HttpError(502, `Supabase 数据接口返回 HTTP ${res.status}：${detail}（请确认已执行 supabase/migrations 里的 SQL）`);
  }
  if (res.status === 204) return null;
  return res.json().catch(() => null);
}
