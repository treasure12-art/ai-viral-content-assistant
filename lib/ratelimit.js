// API 限流 + 每日额度（V2.1 跨实例持久化）。
//
// 后端选择（QUOTA_BACKEND=auto|upstash|supabase|memory，默认 auto）：
// 1. Upstash Redis：配置 UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN 后启用。
//    用 Lua 脚本原子 INCR+EXPIRE，多实例共享同一计数，并发下不会超扣。
// 2. Supabase Postgres：已配置 Supabase 且用户已登录时启用，调用迁移 0002 的
//    consume_usage() 数据库函数：INSERT ... ON CONFLICT DO UPDATE 原子递增并返回计数，
//    行级锁串行化并发请求，只有计数 ≤ 上限的请求能继续，防并发超扣。
//    函数校验计数键必须以 auth.uid() 开头，用户无法给别人刷额度。
// 3. 内存回退：都未配置时用进程内 Map。单实例有效；Vercel 多实例下各实例计数不一致，
//    全局额度可能被放大——status 接口与界面会明确标注，公开内测请配置上面任一后端。
//
// 持久化后端调用失败时 fail-closed（503 并说明配置问题），不静默放行消耗额度；
// 如需临时回退可显式设 QUOTA_BACKEND=memory（自担多实例不一致风险）。
//
// V2.1.1 严格模式：显式指定 QUOTA_BACKEND=upstash/supabase 但缺配置时，
// 绝不静默回退内存——直接判定配置错误并 fail-closed（503），status 醒目显示。
// auto 模式下，正式环境（NODE_ENV=production / 已配 Supabase / REQUIRE_AUTH=1）
// 若无任何持久化后端同样 fail-closed；仅本地开发 auto 才回退内存并标注。
// 只有显式 QUOTA_BACKEND=memory 才允许在正式环境用内存计数。
import { HttpError } from "./validate.js";
import { supabaseRest } from "./supabase.js";

const buckets = new Map(); // 内存回退：key -> { count, resetAt }

function envInt(name, fallback) {
  const n = parseInt(process.env[name] || "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function rateLimitConfig() {
  return {
    expensivePerMinute: envInt("RATE_LIMIT_EXPENSIVE_PER_MIN", 20),
    generalPerMinute: envInt("RATE_LIMIT_GENERAL_PER_MIN", 60),
    dailyExpensiveQuota: envInt("QUOTA_DAILY_EXPENSIVE", 50),
  };
}

export function clientIp(req) {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return req.headers.get("x-real-ip") || "unknown";
}

function upstashConfigured(env = process.env) {
  return Boolean(env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN);
}

function supabaseEnvConfigured(env = process.env) {
  return Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

// 解析实际启用的额度后端。返回 { requested, backend, ok, strict, error, note }：
// ok=false 表示配置错误，counter() 会 fail-closed 抛 503，status 界面醒目提示。
// env 参数供单元测试注入，生产代码用默认 process.env。
export function quotaBackendResolution(identity, env = process.env) {
  const requested = String(env.QUOTA_BACKEND || "auto").trim().toLowerCase() || "auto";
  const formal = env.NODE_ENV === "production" || supabaseEnvConfigured(env) || env.REQUIRE_AUTH === "1";
  const misconfigured = (error) => ({
    requested, backend: "misconfigured", ok: false, strict: true, error,
    note: `⚠️ 额度后端配置错误：${error} 已 fail-closed 暂停消耗资源的接口，不会静默回退内存计数。`,
  });
  if (requested === "memory") {
    return {
      requested, backend: "memory", ok: true, strict: false, error: null,
      note: "限流/额度为内存计数（显式 QUOTA_BACKEND=memory）：单实例有效，Vercel 多实例下全局额度可能不一致；公开内测请改配 Upstash 或 Supabase（迁移 0002）",
    };
  }
  if (requested === "upstash") {
    if (!upstashConfigured(env)) {
      return misconfigured("已指定 QUOTA_BACKEND=upstash，但缺少 UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN。请补齐配置，或显式改设 QUOTA_BACKEND=memory（自担多实例不一致风险）。");
    }
    return { requested, backend: "upstash", ok: true, strict: true, error: null, note: "限流/额度走 Upstash Redis 原子计数，多实例一致" };
  }
  if (requested === "supabase") {
    if (!supabaseEnvConfigured(env)) {
      return misconfigured("已指定 QUOTA_BACKEND=supabase，但缺少 NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY。请补齐配置并执行迁移 0002，或显式改设 QUOTA_BACKEND=memory。");
    }
    if (identity?.mode !== "supabase") {
      return misconfigured("已指定 QUOTA_BACKEND=supabase，但当前请求未登录，无法按用户计数。消耗资源的接口须登录后使用；如需匿名可用请改配 Upstash。");
    }
    return { requested, backend: "supabase", ok: true, strict: true, error: null, note: "限流/额度走 Supabase 数据库原子计数（consume_usage），多实例一致" };
  }
  if (requested !== "auto") {
    return misconfigured(`QUOTA_BACKEND=${requested} 不合法，可选 auto / upstash / supabase / memory。`);
  }
  // auto：优先持久化后端
  if (upstashConfigured(env)) {
    return { requested, backend: "upstash", ok: true, strict: false, error: null, note: "限流/额度走 Upstash Redis 原子计数，多实例一致" };
  }
  if (supabaseEnvConfigured(env) && identity?.mode === "supabase") {
    return { requested, backend: "supabase", ok: true, strict: false, error: null, note: "限流/额度走 Supabase 数据库原子计数（consume_usage），多实例一致" };
  }
  if (formal) {
    return misconfigured(
      "正式环境未配置任何持久化额度后端（Upstash 或 Supabase 计数）。请配置 UPSTASH_REDIS_REST_URL/TOKEN，或配置 Supabase 并执行迁移 0002 后登录使用；" +
      "若确认单实例运行，可显式设 QUOTA_BACKEND=memory（多实例计数不一致，风险自担）。"
    );
  }
  return {
    requested, backend: "memory", ok: true, strict: false, error: null,
    note: "限流/额度为内存计数（本地开发 auto 回退）：单实例有效；正式部署请配置 Upstash/Supabase，或显式设 QUOTA_BACKEND=memory",
  };
}

export function quotaBackend(identity) {
  return quotaBackendResolution(identity).backend;
}

export function quotaBackendNote(backend) {
  if (backend === "upstash") return "限流/额度走 Upstash Redis 原子计数，多实例一致";
  if (backend === "supabase") return "限流/额度走 Supabase 数据库原子计数（consume_usage），多实例一致";
  if (backend === "misconfigured") return "⚠️ 额度后端配置错误，已 fail-closed，不会静默回退内存计数";
  return "限流/额度为内存计数：单实例有效，Vercel 多实例下全局额度可能不一致；公开内测请配置 Upstash 或 Supabase（迁移 0002）";
}

function memoryConsume(key, windowSec) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now >= b.resetAt) {
    b = { count: 0, resetAt: now + windowSec * 1000 };
    buckets.set(key, b);
  }
  b.count += 1;
  return b.count;
}
function memoryPeek(key) {
  const b = buckets.get(key);
  return b && Date.now() < b.resetAt ? b.count : 0;
}

const INCR_SCRIPT =
  "local c = redis.call('INCR', KEYS[1]) " +
  "if c == 1 or redis.call('TTL', KEYS[1]) == -1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end " +
  "return c";

async function upstashConsume(key, windowSec) {
  const base = process.env.UPSTASH_REDIS_REST_URL.replace(/\/$/, "");
  const res = await fetch(
    `${base}/eval/${encodeURIComponent(INCR_SCRIPT)}/1/${encodeURIComponent(key)}/${windowSec}`,
    {
      headers: { Authorization: `Bearer ${process.env.UPSTASH_REDIS_REST_TOKEN}` },
      signal: AbortSignal.timeout(10000),
    }
  );
  if (!res.ok) throw new Error(`Upstash 返回 HTTP ${res.status}`);
  const data = await res.json();
  const count = Number(data?.result);
  if (!Number.isFinite(count)) throw new Error("Upstash 返回格式异常");
  return count;
}

async function upstashPeek(key) {
  const base = process.env.UPSTASH_REDIS_REST_URL.replace(/\/$/, "");
  const res = await fetch(`${base}/get/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${process.env.UPSTASH_REDIS_REST_TOKEN}` },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Upstash 返回 HTTP ${res.status}`);
  const data = await res.json();
  return Number(data?.result) || 0;
}

async function supabaseConsume(identity, key, windowStartISO) {
  const count = await supabaseRest(identity, "rpc/consume_usage", {
    method: "POST",
    body: { p_key: key, p_window_start: windowStartISO },
  });
  const n = Number(count);
  if (!Number.isFinite(n)) throw new Error("consume_usage 返回格式异常");
  return n;
}

async function supabasePeek(identity, key, windowStartISO) {
  const count = await supabaseRest(identity, "rpc/peek_usage", {
    method: "POST",
    body: { p_key: key, p_window_start: windowStartISO },
  });
  return Number(count) || 0;
}

async function counter({ identity, identityKey, kind, bucket, windowSec, windowStartISO, consume }) {
  const resolution = quotaBackendResolution(identity);
  if (!resolution.ok) {
    // V2.1.1 严格模式：指定后端缺配置时 fail-closed，绝不静默回退内存
    throw new HttpError(503, `限流/额度后端配置错误，已暂停该接口以防额度失控：${resolution.error}`);
  }
  const backend = resolution.backend;
  const memKey = `${kind}:${bucket}:${identityKey}:${windowStartISO}`;
  try {
    if (backend === "upstash") {
      const key = `aiva:${memKey}`;
      return { backend, count: consume ? await upstashConsume(key, windowSec) : await upstashPeek(key) };
    }
    if (backend === "supabase") {
      const key = `${identity.userId}:${kind}:${bucket}`;
      return {
        backend,
        count: consume
          ? await supabaseConsume(identity, key, windowStartISO)
          : await supabasePeek(identity, key, windowStartISO),
      };
    }
  } catch (e) {
    throw new HttpError(
      503,
      `限流/额度后端（${backend}）调用失败，已暂停消耗资源的接口以防额度失控：${e.message}。` +
        (backend === "supabase"
          ? "请确认已在 Supabase 执行 supabase/migrations/0002_usage_counters.sql；临时回退可设 QUOTA_BACKEND=memory（多实例计数不一致）。"
          : "请检查 UPSTASH_REDIS_REST_URL/TOKEN 配置；临时回退可设 QUOTA_BACKEND=memory（多实例计数不一致）。")
    );
  }
  return { backend, count: consume ? memoryConsume(memKey, windowSec) : memoryPeek(memKey) };
}

function minuteWindow() {
  const d = new Date();
  d.setUTCSeconds(0, 0);
  return d.toISOString();
}
function dayWindow() {
  return new Date().toISOString().slice(0, 10) + "T00:00:00.000Z";
}

export async function checkRateLimit(ctx, bucket, { expensive = false } = {}) {
  const cfg = rateLimitConfig();
  const limit = expensive ? cfg.expensivePerMinute : cfg.generalPerMinute;
  const { backend, count } = await counter({
    ...ctx, kind: "rate", bucket, windowSec: 60, windowStartISO: minuteWindow(), consume: true,
  });
  if (count > limit) {
    const retryAfterSec = Math.max(1, 60 - new Date().getUTCSeconds());
    const err = new HttpError(429, `请求过于频繁（${bucket} 每分钟上限 ${limit} 次），请 ${retryAfterSec} 秒后重试`);
    err.retryAfterSec = retryAfterSec;
    throw err;
  }
  return { limit, remaining: limit - count, backend };
}

export async function checkDailyQuota(ctx) {
  const cfg = rateLimitConfig();
  const { backend, count } = await counter({
    ...ctx, kind: "quota", bucket: "daily", windowSec: 86400, windowStartISO: dayWindow(), consume: true,
  });
  if (count > cfg.dailyExpensiveQuota) {
    throw new HttpError(
      429,
      `今日分析额度已用完（每日 ${cfg.dailyExpensiveQuota} 次昂贵调用：热点研究/分析/拆解/选题/转写/快捷创作），明天再来，或联系管理员调整 QUOTA_DAILY_EXPENSIVE`
    );
  }
  return { limit: cfg.dailyExpensiveQuota, used: count, remaining: cfg.dailyExpensiveQuota - count, backend };
}

export async function quotaSnapshot(ctx) {
  const cfg = rateLimitConfig();
  const resolution = quotaBackendResolution(ctx.identity);
  if (!resolution.ok) {
    // 配置错误如实上报（status 界面醒目显示），不假装额度正常
    return {
      limit: cfg.dailyExpensiveQuota,
      used: null,
      remaining: null,
      backend: resolution.backend,
      requestedBackend: resolution.requested,
      backendOk: false,
      backendError: resolution.error,
      backendNote: resolution.note,
    };
  }
  let used = 0;
  let peekError = null;
  try {
    const r = await counter({
      ...ctx, kind: "quota", bucket: "daily", windowSec: 86400, windowStartISO: dayWindow(), consume: false,
    });
    used = r.count;
  } catch (e) {
    peekError = e.message;
  }
  return {
    limit: cfg.dailyExpensiveQuota,
    used: peekError ? null : used,
    remaining: peekError ? null : Math.max(0, cfg.dailyExpensiveQuota - used),
    backend: resolution.backend,
    requestedBackend: resolution.requested,
    backendOk: !peekError,
    backendError: peekError,
    backendNote: peekError ? `⚠️ 额度后端读取失败：${peekError}` : resolution.note,
  };
}
