// 可解释多维选题评分：AI 只提供各维度原始评估（0-100，标注 AI 推断），
// 综合分由本公式按权重计算，权重可调、自动归一化。纯函数，前后端共用。
export const DIMENSIONS = [
  { key: "trend", label: "话题趋势", desc: "该话题当前热度与上升势头（依据第三方搜索结果）" },
  { key: "demand", label: "用户需求", desc: "目标人群对该问题的真实需求强度（依据用户关注点信号）" },
  { key: "competition", label: "竞争机会", desc: "同类内容供给缺口，分数越高代表越蓝海" },
  { key: "accountFit", label: "账号匹配度", desc: "与账号定位及真实样本池历史表现的契合程度" },
  { key: "feasibility", label: "制作可行性", desc: "拍摄/制作成本与难度，分数越高越容易落地" },
];

export const DEFAULT_WEIGHTS = { trend: 30, demand: 25, competition: 20, accountFit: 15, feasibility: 10 };

export function normalizeWeights(weights) {
  const w = {};
  let sum = 0;
  for (const d of DIMENSIONS) {
    const v = Number(weights?.[d.key]);
    w[d.key] = Number.isFinite(v) && v > 0 ? v : 0;
    sum += w[d.key];
  }
  if (sum <= 0) return { ...DEFAULT_WEIGHTS };
  for (const d of DIMENSIONS) w[d.key] = Math.round((w[d.key] / sum) * 1000) / 10; // 百分比，保留1位
  return w;
}

// 缺失值必须保持缺失：null/undefined/空字符串/布尔值一律返回 null，
// 绝不能经 Number(null)===0、Number("")===0 被误转成 0 分参与计算
//（V2.1 修复：仅趋势 90、需求 null 时综合分被错误拉到 49.1）。
export function clampScore(v) {
  if (v === null || v === undefined || typeof v === "boolean") return null;
  if (typeof v === "string" && v.trim() === "") return null;
  if (typeof v !== "number" && typeof v !== "string") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n * 10) / 10));
}

// dims: { trend: {score, basis} | number, ... } basis 为该维依据说明（AI 给出，标注推断）
export function scoreTopic(dims, weights) {
  const w = normalizeWeights(weights);
  const breakdown = DIMENSIONS.map((d) => {
    const raw = dims?.[d.key];
    const score = clampScore(typeof raw === "object" && raw !== null ? raw.score : raw);
    const basis = typeof raw === "object" && raw !== null ? String(raw.basis || "") : "";
    return {
      key: d.key,
      label: d.label,
      score, // null = 该维无评估
      weight: w[d.key],
      contribution: score === null ? null : Math.round(score * w[d.key]) / 100,
      basis,
      sourceType: "ai_inferred",
    };
  });
  const scored = breakdown.filter((b) => b.score !== null);
  const weightUsed = scored.reduce((s, b) => s + b.weight, 0);
  // 缺维时按已有维度权重重新归一化，并在结果里明示，避免假装满分制可比
  const total = weightUsed > 0
    ? Math.round((scored.reduce((s, b) => s + b.score * b.weight, 0) / weightUsed) * 10) / 10
    : null;
  const missing = breakdown.filter((b) => b.score === null).map((b) => b.key);
  const evaluatedWeight = Math.round(weightUsed * 10) / 10;
  // V2.1.1 覆盖率校正排序分：综合分本身仍按已评估权重归一化（缺维不按 0 分），
  // 但跨选题排序时用 rankScore = 综合分 × √(覆盖权重/100) 降权低覆盖选题。
  // 理由：只评估一个维度（如趋势 90、覆盖 30%）的选题信息量远少于五维齐全者，
  // 直接比综合分会系统性高估它；平方根是温和降权——覆盖 30% 时 90 分按 49.3 排序，
  // 覆盖 90%（只缺最小权重维）时 85 分按 80.6 排序，接近完整评估，不一刀切垫底。
  const rankScore = total === null ? null : Math.round(total * Math.sqrt(evaluatedWeight / 100) * 10) / 10;
  return {
    total,
    rankScore,
    coverageTier: evaluatedWeight >= 80 ? "完整评估" : evaluatedWeight >= 50 ? "部分评估" : "低覆盖",
    weights: w,
    breakdown,
    missingDimensions: missing,
    // 缺维降级明示：综合分只按已评估维度权重归一化，覆盖权重越低越不可比
    evaluatedWeight,
    degraded: missing.length > 0,
    degradeNote: missing.length
      ? `缺失 ${missing.length} 个维度（${missing.join(",")}），综合分按已评估维度权重 ${Math.round(weightUsed * 10) / 10}% 重新归一化，缺失维度未按 0 分计入；与完整评分的选题比较时请注意覆盖差异`
      : "",
    formula: "综合分 = Σ(各维得分 × 权重) / Σ已评估维度权重；各维得分为 AI 推断，权重可调",
    sourceType: "ai_inferred",
  };
}

// 选题排序（V2.1.1）：按覆盖率校正后的 rankScore 降序，同分比覆盖权重，再比综合分，
// 最后保持原顺序（稳定排序）。无评分（total=null）的选题排最后。
// 前后端共用：服务端定稿排序，前端调权重时用同一函数重排，避免顺序与分数不一致。
export function sortTopics(topics) {
  return (topics || [])
    .map((t, i) => ({ t, i }))
    .sort((a, b) => {
      const sa = a.t?.scoring, sb = b.t?.scoring;
      const ra = sa?.rankScore ?? (sa?.total != null ? sa.total * Math.sqrt((sa.evaluatedWeight ?? 100) / 100) : null);
      const rb = sb?.rankScore ?? (sb?.total != null ? sb.total * Math.sqrt((sb.evaluatedWeight ?? 100) / 100) : null);
      if (ra === null && rb === null) return a.i - b.i;
      if (ra === null) return 1;
      if (rb === null) return -1;
      if (rb !== ra) return rb - ra;
      const ca = sa?.evaluatedWeight ?? 0, cb = sb?.evaluatedWeight ?? 0;
      if (cb !== ca) return cb - ca;
      return a.i - b.i;
    })
    .map(({ t }) => t);
}

// ---- 真实样本池闭环 ----
// 样本：{ title, likes, collects, comments, keyword?, topicTitle?, predictedScore? }
export function poolInsights(notes) {
  const valid = (notes || []).filter((n) => n && Number(n.likes) >= 0);
  if (!valid.length) return { sampleCount: 0 };
  const ratios = valid.filter((n) => n.likes > 0).map((n) => n.collects / n.likes);
  const engagements = valid.map((n) => (n.likes || 0) + (n.collects || 0) + (n.comments || 0));
  const sorted = [...engagements].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  // 高表现样本（互动量 >= 中位数）的标题词频，粗粒度中文分词：2-4字滑窗
  const freq = new Map();
  valid.forEach((n, i) => {
    if (engagements[i] < median) return;
    const t = String(n.title || "").replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, "");
    for (let len = 2; len <= 4; len++) {
      for (let j = 0; j + len <= t.length; j++) {
        const w = t.slice(j, j + len);
        freq.set(w, (freq.get(w) || 0) + 1);
      }
    }
  });
  const topTerms = [...freq.entries()]
    .filter(([w, c]) => c >= 2 && w.length >= 2)
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, 12)
    .map(([term, count]) => ({ term, count }));
  return {
    sampleCount: valid.length,
    avgCollectLikeRatio: ratios.length ? Math.round((ratios.reduce((a, b) => a + b, 0) / ratios.length) * 100) / 100 : null,
    medianEngagement: median,
    topTerms,
    sourceType: "user_imported",
  };
}

// 选题与样本池的匹配度：标题命中高表现词 + 赛道一致性，0-100。
// 样本 <3 时返回 null（数据不足，不假装个性化）。
export function poolMatchScore(topicTitle, notes, keyword) {
  const ins = poolInsights(notes);
  if (ins.sampleCount < 3) return { score: null, reason: `真实样本仅 ${ins.sampleCount} 条（需 ≥3），账号匹配度暂只用 AI 评估` };
  const title = String(topicTitle || "");
  const hits = ins.topTerms.filter(({ term }) => title.includes(term));
  let score = 40 + Math.min(40, hits.length * 12);
  const sameKeyword = (notes || []).some((n) => n.keyword && keyword && String(n.keyword).toLowerCase() === String(keyword).toLowerCase());
  if (sameKeyword) score += 10;
  if (ins.avgCollectLikeRatio !== null && ins.avgCollectLikeRatio >= 0.5 && /清单|攻略|教程|指南|方法|步骤/.test(title)) score += 10;
  return {
    score: Math.min(100, score),
    hits: hits.map((h) => h.term),
    reason: hits.length
      ? `标题命中样本池高表现词：${hits.map((h) => h.term).join("、")}${sameKeyword ? "；与样本同赛道" : ""}`
      : `标题未命中样本池高表现词${sameKeyword ? "，但与样本同赛道" : ""}`,
    sourceType: "user_imported",
  };
}

// 推荐 vs 实际偏差：预测分（0-100）对比实际互动在样本池中的百分位。
export function outcomeDeviations(notes) {
  const withPred = (notes || []).filter((n) => n && n.predictedScore !== null && n.predictedScore !== undefined);
  if (!withPred.length) return [];
  const engagements = (notes || []).map((n) => (n.likes || 0) + (n.collects || 0) + (n.comments || 0));
  return withPred.map((n) => {
    const eng = (n.likes || 0) + (n.collects || 0) + (n.comments || 0);
    const below = engagements.filter((e) => e < eng).length;
    const percentile = engagements.length > 1 ? Math.round((below / (engagements.length - 1)) * 100) : 50;
    return {
      title: n.title,
      topicTitle: n.topicTitle || "",
      predictedScore: n.predictedScore,
      engagement: eng,
      actualPercentile: percentile,
      deviation: Math.round((percentile - n.predictedScore) * 10) / 10,
    };
  });
}

// 给 AI 的维度评估指令：只评各维原始分并给依据，综合分由公式算，不让 AI 直接给总分。
export const DIMENSIONS_PROMPT =
  '"dimensions":{"trend":{"score":0-100,"basis":"依据哪条第三方结果"},"demand":{"score":0-100,"basis":"依据什么用户信号"},"competition":{"score":0-100,"basis":"供给缺口依据，越高越蓝海"},"accountFit":{"score":0-100,"basis":"与账号定位/样本的契合依据"},"feasibility":{"score":0-100,"basis":"制作难度依据，越高越易落地"}}';
