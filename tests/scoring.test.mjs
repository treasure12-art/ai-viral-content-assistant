// 评分模型单元测试（纯函数，无网络）：node tests/scoring.test.mjs
// 重点回归 V2.1 缺失值 bug：维度 score=null 不得被转成 0 分。
import assert from "node:assert/strict";
import { scoreTopic, clampScore, normalizeWeights, poolMatchScore, outcomeDeviations } from "../lib/scoring.js";

let passed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}: ${e.message}`); process.exitCode = 1; }
}

console.log("== 评分模型单元测试 ==");

t("clampScore 缺失值保持缺失（null/undefined/空串/布尔）", () => {
  assert.equal(clampScore(null), null);
  assert.equal(clampScore(undefined), null);
  assert.equal(clampScore(""), null);
  assert.equal(clampScore("  "), null);
  assert.equal(clampScore(true), null);
  assert.equal(clampScore(false), null);
  assert.equal(clampScore(NaN), null);
  assert.equal(clampScore("abc"), null);
  assert.equal(clampScore({}), null);
});

t("clampScore 正常值钳制 0-100", () => {
  assert.equal(clampScore(0), 0); // 真实的 0 分仍然是 0
  assert.equal(clampScore(90), 90);
  assert.equal(clampScore("85.55"), 85.6);
  assert.equal(clampScore(150), 100);
  assert.equal(clampScore(-5), 0);
});

t("GPT 复现案例：仅趋势 90、需求 null、其余缺失 → 综合分 90 而非 49.1", () => {
  const s = scoreTopic({ trend: 90, demand: { score: null } });
  assert.equal(s.total, 90);
  assert.deepEqual(s.missingDimensions.sort(), ["accountFit", "competition", "demand", "feasibility"]);
  assert.equal(s.degraded, true);
  assert.equal(s.evaluatedWeight, 30);
  assert.match(s.degradeNote, /未按 0 分计入/);
  const demand = s.breakdown.find((b) => b.key === "demand");
  assert.equal(demand.score, null);
  assert.equal(demand.contribution, null);
});

t("全部维度缺失 → total 为 null，不假装 0 分", () => {
  const s = scoreTopic({ trend: { score: null }, demand: null });
  assert.equal(s.total, null);
  assert.equal(s.evaluatedWeight, 0);
});

t("完整五维与 GPT 示例一致：85/90/75/92/80 默认权重 → 84.8", () => {
  const s = scoreTopic({ trend: 85, demand: 90, competition: 75, accountFit: 92, feasibility: 80 });
  assert.equal(s.total, 84.8);
  assert.equal(s.degraded, false);
  assert.equal(s.evaluatedWeight, 100);
});

t("部分缺维按已评估权重归一化：趋势90(30)+需求80(25) → 85.5", () => {
  const s = scoreTopic({ trend: 90, demand: 80, competition: { score: null } });
  assert.equal(s.total, 85.5); // (90*30+80*25)/55
  assert.equal(s.evaluatedWeight, 55);
});

t("真实 0 分参与计算（与缺失区分）", () => {
  const s = scoreTopic({ trend: 90, demand: 0 });
  assert.equal(s.total, 49.1); // (90*30+0*25)/55，0 是真实评估才这样
  assert.ok(!s.missingDimensions.includes("demand"));
});

t("自定义权重归一化", () => {
  const w = normalizeWeights({ trend: 1, demand: 1, competition: 0, accountFit: 0, feasibility: 0 });
  assert.equal(w.trend, 50);
  assert.equal(w.demand, 50);
  const s = scoreTopic({ trend: 100, demand: 60 }, { trend: 1, demand: 1 });
  assert.equal(s.total, 80);
});

t("权重全 0/非法时回退默认权重", () => {
  assert.deepEqual(normalizeWeights({}), { trend: 30, demand: 25, competition: 20, accountFit: 15, feasibility: 10 });
  assert.deepEqual(normalizeWeights(null), { trend: 30, demand: 25, competition: 20, accountFit: 15, feasibility: 10 });
});

t("样本池不足 3 条不假装个性化", () => {
  const r = poolMatchScore("安全清单", [{ title: "安全清单", likes: 10, collects: 5, comments: 1 }], "solo travel");
  assert.equal(r.score, null);
});

t("推荐偏差计算", () => {
  const notes = [
    { title: "a", likes: 100, collects: 0, comments: 0, predictedScore: 90 },
    { title: "b", likes: 10, collects: 0, comments: 0, predictedScore: 50 },
  ];
  const d = outcomeDeviations(notes);
  assert.equal(d[0].actualPercentile, 100);
  assert.equal(d[0].deviation, 10);
});

console.log(`评分单元测试：通过 ${passed} 项${process.exitCode ? "（有失败）" : ""}`);
