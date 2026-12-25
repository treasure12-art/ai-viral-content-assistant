// 路由统一守卫：身份解析 + 强制认证（昂贵接口）+ 限流；
// 每日额度在输入校验通过后才扣（chargeQuota），避免非法请求白白消耗用户额度。
import { resolveIdentity, requireAuthForExpensive } from "./supabase.js";
import { checkRateLimit, checkDailyQuota, clientIp } from "./ratelimit.js";

export async function guardRequest(req, bucket, { expensive = false } = {}) {
  const identity = await resolveIdentity(req);
  // V2.1：消耗资源的接口强制登录（配置 Supabase 默认强制，或 REQUIRE_AUTH=1 强制；
  // 本地单用户未配置模式不强制，界面/status 明确标注）。先认证后限流，
  // 匿名请求在消耗任何额度/外部 API 之前就被 401 拦下。
  if (expensive) requireAuthForExpensive(identity);
  const key = identity.userId || `ip:${clientIp(req)}`;
  const ctx = { identity, identityKey: key, limits: { rateLimit: null, quota: null } };
  ctx.limits.rateLimit = await checkRateLimit(ctx, bucket, { expensive });
  return ctx;
}

export async function chargeQuota(ctx) {
  ctx.limits.quota = await checkDailyQuota(ctx);
  return ctx.limits.quota;
}
