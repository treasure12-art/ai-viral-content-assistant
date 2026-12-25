// 数据来源三分类：全站统一标注，避免把 AI 推断当真实数据。
// third_party 第三方数据（Keenable 搜索、平台公开页等，附链接与采集时间）
// user_imported 用户导入数据（EasyKOL 表格、真实样本池录入）
// ai_inferred AI 推断（话题热度各维评估、选题文案等，无真实指标支撑）
export const SOURCE_TYPES = {
  third_party: { label: "第三方数据", desc: "来自公开搜索/第三方平台，附原始链接与采集时间" },
  user_imported: { label: "用户导入", desc: "用户从 EasyKOL 导出或手动录入的真实指标" },
  ai_inferred: { label: "AI 推断", desc: "大模型基于已有材料评估生成，不是平台真实指标" },
};

export function tagThirdParty(item, { sourceName, collectedAt }) {
  return { ...item, sourceType: "third_party", sourceName, collectedAt };
}

export function tagUserImported(item, { sourceName, collectedAt }) {
  return { ...item, sourceType: "user_imported", sourceName, collectedAt };
}

export function tagAiInferred(item) {
  return { ...item, sourceType: "ai_inferred" };
}
