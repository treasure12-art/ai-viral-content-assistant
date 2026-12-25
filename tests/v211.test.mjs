// V2.1.1 单元测试（纯函数/逻辑，无网络）：node tests/v211.test.mjs
// 覆盖：评分覆盖率校正排序、额度后端严格模式解析、请求取消信号合并。
import assert from "node:assert/strict";
import { scoreTopic, sortTopics } from "../lib/scoring.js";
import { quotaBackendResolution } from "../lib/ratelimit.js";
import { combineSignals, isAbortError } from "../lib/abort.js";

let passed = 0;
const pending = [];
function t(name, fn) {
  try { const r = fn(); if (r?.then) pending.push(r.then(() => { passed++; console.log(`  ✓ ${name}`); }).catch((e) => { console.error(`  ✗ ${name}: ${e.message}`); process.exitCode = 1; }));
    else { passed++; console.log(`  ✓ ${name}`); } }
  catch (e) { console.error(`  ✗ ${name}: ${e.message}`); process.exitCode = 1; }
}

console.log("== V2.1.1 覆盖率校正排序 ==");

t("rankScore = 综合分 × √(覆盖/100)：单维 90 分覆盖 30% → 49.3", () => {
  const s = scoreTopic({ trend: 90 });
  assert.equal(s.total, 90);
  assert.equal(s.evaluatedWeight, 30);
  assert.equal(s.rankScore, 49.3);
  assert.equal(s.coverageTier, "低覆盖");
});

t("完整评估 rankScore = 综合分，覆盖档位正确", () => {
  const full = scoreTopic({ trend: 85, demand: 90, competition: 75, accountFit: 92, feasibility: 80 });
  assert.equal(full.rankScore, 84.8);
  assert.equal(full.coverageTier, "完整评估");
  const partial = scoreTopic({ trend: 90, demand: 80 }); // 覆盖 55
  assert.equal(partial.coverageTier, "部分评估");
  assert.equal(partial.rankScore, Math.round(partial.total * Math.sqrt(0.55) * 10) / 10);
});

t("单维高分选题不再排到完整评估选题前面", () => {
  const topics = [
    { title: "单维90", scoring: scoreTopic({ trend: 90 }) },
    { title: "完整84.8", scoring: scoreTopic({ trend: 85, demand: 90, competition: 75, accountFit: 92, feasibility: 80 }) },
    { title: "完整70", scoring: scoreTopic({ trend: 70, demand: 70, competition: 70, accountFit: 70, feasibility: 70 }) },
  ];
  const sorted = sortTopics(topics);
  assert.deepEqual(sorted.map((x) => x.title), ["完整84.8", "完整70", "单维90"]);
});

t("只缺最小权重维（覆盖90%）降权温和，仍可排前", () => {
  const topics = [
    { title: "完整80", scoring: scoreTopic({ trend: 80, demand: 80, competition: 80, accountFit: 80, feasibility: 80 }) },
    { title: "缺可行性95", scoring: scoreTopic({ trend: 95, demand: 95, competition: 95, accountFit: 95 }) },
  ];
  const sorted = sortTopics(topics);
  assert.equal(sorted[0].title, "缺可行性95"); // 95×√0.9≈90.1 > 80
});

t("无评分选题排最后，同分保持原顺序", () => {
  const topics = [
    { title: "无分", scoring: scoreTopic({}) },
    { title: "甲", scoring: scoreTopic({ trend: 80, demand: 80, competition: 80, accountFit: 80, feasibility: 80 }) },
    { title: "乙", scoring: scoreTopic({ trend: 80, demand: 80, competition: 80, accountFit: 80, feasibility: 80 }) },
  ];
  assert.deepEqual(sortTopics(topics).map((x) => x.title), ["甲", "乙", "无分"]);
});

console.log("== V2.1.1 额度后端严格模式 ==");
const local = { mode: "local" };
const loggedIn = { mode: "supabase", userId: "u1" };
const anon = { mode: "anonymous" };

t("显式 upstash 缺配置 → misconfigured fail-closed，不回退内存", () => {
  const r = quotaBackendResolution(local, { QUOTA_BACKEND: "upstash" });
  assert.equal(r.ok, false);
  assert.equal(r.backend, "misconfigured");
  assert.match(r.error, /UPSTASH_REDIS_REST_URL/);
});

t("显式 upstash 配置齐全 → upstash", () => {
  const r = quotaBackendResolution(local, {
    QUOTA_BACKEND: "upstash",
    UPSTASH_REDIS_REST_URL: "https://example.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "x",
  });
  assert.equal(r.ok, true);
  assert.equal(r.backend, "upstash");
});

t("显式 supabase 缺配置 → misconfigured", () => {
  const r = quotaBackendResolution(loggedIn, { QUOTA_BACKEND: "supabase" });
  assert.equal(r.ok, false);
  assert.match(r.error, /NEXT_PUBLIC_SUPABASE_URL/);
});

t("显式 supabase 已配置但未登录 → misconfigured（无法按用户计数）", () => {
  const r = quotaBackendResolution(anon, {
    QUOTA_BACKEND: "supabase",
    NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /未登录/);
});

t("显式 supabase 已配置且已登录 → supabase", () => {
  const r = quotaBackendResolution(loggedIn, {
    QUOTA_BACKEND: "supabase",
    NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
  });
  assert.equal(r.ok, true);
  assert.equal(r.backend, "supabase");
});

t("显式 memory 在正式环境也允许（用户自担风险）", () => {
  const r = quotaBackendResolution(local, { QUOTA_BACKEND: "memory", NODE_ENV: "production" });
  assert.equal(r.ok, true);
  assert.equal(r.backend, "memory");
});

t("auto 正式环境无持久化后端 → misconfigured fail-closed", () => {
  const r = quotaBackendResolution(local, { QUOTA_BACKEND: "auto", NODE_ENV: "production" });
  assert.equal(r.ok, false);
  assert.equal(r.backend, "misconfigured");
  assert.match(r.error, /QUOTA_BACKEND=memory/);
});

t("auto 本地开发无后端 → 内存回退并标注", () => {
  const r = quotaBackendResolution(local, { QUOTA_BACKEND: "auto", NODE_ENV: "development" });
  assert.equal(r.ok, true);
  assert.equal(r.backend, "memory");
  assert.match(r.note, /本地开发/);
});

t("auto 已配 Upstash 优先于 Supabase", () => {
  const r = quotaBackendResolution(loggedIn, {
    QUOTA_BACKEND: "auto",
    UPSTASH_REDIS_REST_URL: "https://example.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "x",
    NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
  });
  assert.equal(r.backend, "upstash");
});

t("非法 QUOTA_BACKEND 值 → misconfigured", () => {
  const r = quotaBackendResolution(local, { QUOTA_BACKEND: "redis" });
  assert.equal(r.ok, false);
  assert.match(r.error, /不合法/);
});

console.log("== V2.1.1 请求取消信号 ==");

t("combineSignals：外部取消同步传导", () => {
  const c = new AbortController();
  const combined = combineSignals([c.signal], 60000);
  assert.equal(combined.signal.aborted, false);
  c.abort();
  assert.equal(combined.signal.aborted, true);
  combined.cleanup();
});

t("combineSignals：已取消的信号立即生效", () => {
  const c = new AbortController();
  c.abort();
  const combined = combineSignals([c.signal], 60000);
  assert.equal(combined.signal.aborted, true);
  combined.cleanup();
});

t("combineSignals：超时触发 TimeoutError", async () => {
  const combined = combineSignals([], 20);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(combined.signal.aborted, true);
  assert.equal(combined.signal.reason?.name, "TimeoutError");
  combined.cleanup();
});

t("isAbortError 识别", () => {
  const e = new Error("aborted"); e.name = "AbortError";
  assert.equal(isAbortError(e), true);
  assert.equal(isAbortError(new Error("other")), false);
});

await Promise.all(pending);
console.log(`V2.1.1 单元测试：通过 ${passed} 项${process.exitCode ? "（有失败）" : ""}`);
