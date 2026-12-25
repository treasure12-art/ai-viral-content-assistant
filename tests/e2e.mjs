// 端到端测试：自起生产服务（需先 npm run build），用临时数据文件与低限流配置实测。
// 运行：npm run build && npm test
// SKIP_NETWORK=1 时跳过 Keenable 真实搜索用例（离线环境）。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = 3210;
const BASE = `http://127.0.0.1:${PORT}`;
const dataFile = path.join(os.tmpdir(), `ai-viral-e2e-${Date.now()}.json`);
let passed = 0, failed = 0;
const failures = [];

function check(name, cond, extra = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; failures.push(name); console.log(`  ✗ ${name} ${extra}`); }
}

async function req(method, p, body, headers = {}) {
  const res = await fetch(BASE + p, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, headers: res.headers };
}

const server = spawn("npm", ["start", "--", "-p", String(PORT)], {
  env: {
    ...process.env,
    DATA_FILE: dataFile,
    RATE_LIMIT_EXPENSIVE_PER_MIN: "5",
    RATE_LIMIT_GENERAL_PER_MIN: "100",
    QUOTA_DAILY_EXPENSIVE: "10",
    AI_API_KEY: "", AI_MODEL: "", DEEPGRAM_API_KEY: "",
    NEXT_PUBLIC_SUPABASE_URL: "", NEXT_PUBLIC_SUPABASE_ANON_KEY: "", REQUIRE_AUTH: "", QUOTA_BACKEND: "memory", UPSTASH_REDIS_REST_URL: "", UPSTASH_REDIS_REST_TOKEN: "",
  },
  stdio: "ignore",
  detached: true, // 独立进程组，结束时整组杀掉，避免 next-server 残留占端口
});

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + "/api/status"); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("服务启动超时");
}

try {
  await waitReady();
  console.log("== 状态与模式 ==");
  const home = await fetch(BASE + "/");
  check("首页 200", home.status === 200);
  const st = await req("GET", "/api/status");
  check("status 返回本地单用户模式", st.data.mode === "local-single-user", JSON.stringify(st.data.mode));
  check("status 含额度信息", typeof st.data.quota?.remaining === "number");
  check("Keenable 探活有真实结果字段", typeof st.data.tools?.keenable?.ready === "boolean" && Boolean(st.data.tools.keenable.checkedAt));
  check("AI 未配置如实显示", st.data.tools?.ai?.ready === false);
  check("status 标注额度后端为内存且说明多实例不一致", st.data.quota?.backend === "memory" && /多实例/.test(st.data.quota?.backendNote || ""));
  check("status 报告额度后端实际启用状态", st.data.quota?.backendOk === true && st.data.quota?.requestedBackend === "memory");
  check("本地模式不强制登录且有标注", st.data.auth?.required === false && /本地单用户/.test(st.data.modeNote || ""));
  check("版本 2.1.1", st.data.version === "2.1.1");

  console.log("== 输入校验 ==");
  let r = await req("POST", "/api/records", { type: "note", payload: { title: "负数样本", likes: -5, collects: 1, comments: 1 } });
  check("样本池负数被拦截 400", r.status === 400 && /负数/.test(r.data.error), JSON.stringify(r.data));
  r = await req("POST", "/api/records", { type: "note", payload: { title: "小数样本", likes: 1.5, collects: 1, comments: 1 } });
  check("样本池小数被拦截 400", r.status === 400);
  r = await req("POST", "/api/records", { type: "note", payload: { title: "", likes: 1, collects: 1, comments: 1 } });
  check("样本池空标题被拦截 400", r.status === 400);
  r = await req("POST", "/api/records", { type: "note", payload: { title: "预测分超限", likes: 1, collects: 1, comments: 1, predictedScore: 150 } });
  check("预测分超 100 被拦截 400", r.status === 400);
  r = await req("POST", "/api/records", { type: "evil", payload: {} });
  check("非法记录类型被拦截 400", r.status === 400);
  r = await req("POST", "/api/hot-research", { keyword: "x".repeat(100) });
  check("超长关键词被拦截 400", r.status === 400);
  r = await req("POST", "/api/transcribe", { audioUrl: "http://example.com/a.mp3" });
  check("非 https 音频链接被拦截 400", r.status === 400);
  r = await req("POST", "/api/breakdown", { transcript: "" });
  check("空转写被拦截 400", r.status === 400);

  console.log("== 样本池闭环数据 ==");
  const notes = [
    { title: "女生独自旅行安全清单", likes: 1000, collects: 800, comments: 100, keyword: "solo travel", topicTitle: "入住安全检查", predictedScore: 90 },
    { title: "独自旅行酒店安全指南", likes: 500, collects: 400, comments: 50, keyword: "solo travel", predictedScore: 60 },
    { title: "一个人吃饭日常", likes: 100, collects: 20, comments: 30, keyword: "solo travel", predictedScore: 80 },
  ];
  for (const n of notes) {
    r = await req("POST", "/api/records", { type: "note", payload: n });
    check(`样本写入：${n.title}`, r.status === 200 && r.data.record.payload.sourceType === "user_imported");
  }
  r = await req("GET", "/api/records?type=note");
  check("样本池读取 3 条", r.data.items?.length === 3);

  console.log("== EasyKOL 导入与区间保留 ==");
  const tsv = "昵称\t平台\t粉丝量\t播放量\t互动率\t定位\t主页链接\nkristian\tTikTok\t7.16万\t4.73万\t15%-24%\t独自旅行\thttps://www.tiktok.com/@kristianc0rnelius\nbad\tTikTok\t-100\t100\t150%\t异常行\t";
  r = await req("POST", "/api/creators/import", { text: tsv });
  check("导入 2 位达人", r.data.items?.length === 2, JSON.stringify(r.data).slice(0, 200));
  check("粉丝 7.16万→71600", r.data.items?.[0]?.followers === 71600);
  check("互动率区间保留 15-24", r.data.items?.[0]?.engagementRate?.min === 15 && r.data.items?.[0]?.engagementRate?.max === 24);
  check("异常行负粉丝置空并警告", r.data.items?.[1]?.followers === null && r.data.warnings?.length >= 2);
  check("导入数据标注 user_imported 且带采集时间", r.data.sourceType === "user_imported" && Boolean(r.data.collectedAt));

  console.log("== 无 Key 时的诚实降级 ==");
  r = await req("POST", "/api/breakdown", { transcript: "这是一段足够长的转写文本，用于测试无 AI Key 时的提示。" });
  check("无 AI Key 拆解返回 503 明确提示", r.status === 503 && /AI 尚未配置/.test(r.data.error));
  r = await req("POST", "/api/transcribe", { audioUrl: "https://example.com/a.mp3" });
  check("无 Deepgram Key 转写返回 400 明确提示", r.status === 400 && /Deepgram/.test(r.data.error));

  console.log("== 音频上传大小限制 ==");
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(4 * 1024 * 1024 + 1024)], { type: "audio/mpeg" }), "big.mp3");
  const up = await fetch(BASE + "/api/transcribe", { method: "POST", body: form });
  const upData = await up.json().catch(() => ({}));
  check("超 4MB 上传返回 413 并说明 Vercel 上限", up.status === 413 && /4\.5MB/.test(upData.error || ""), JSON.stringify(upData));

  if (!process.env.SKIP_NETWORK) {
    console.log("== Keenable 真实搜索（证据链）==");
    r = await req("POST", "/api/hot-research", { keyword: "solo travel", platform: "tiktok" });
    if (r.status === 200) {
      check("热点研究返回来源", (r.data.results?.length || 0) > 0, `results=${r.data.results?.length}`);
      check("来源带链接/采集时间/第三方标注", r.data.results?.every((x) => x.url && x.collectedAt && x.sourceType === "third_party"));
      check("无 AI Key 时只给来源不假装总结", r.data.ai === null && Boolean(r.data.aiNote));
    } else {
      console.log(`  ! Keenable 当前不可达（HTTP ${r.status}：${r.data.error}），跳过断言（不算失败）`);
    }
  }

  if (!process.env.SKIP_NETWORK) {
    console.log("== 快捷创作模式 ==");
    r = await req("POST", "/api/quick", { keyword: "solo travel", platform: "xiaohongshu" });
    if (r.status === 200) {
      check("快捷模式返回带来源标注的证据", (r.data.results?.length || 0) > 0 && r.data.results.every((x) => x.url && x.sourceType === "third_party" && x.collectedAt));
      check("快捷模式无 AI Key 时诚实降级不假装生成", r.data.ai === null && Boolean(r.data.aiNote));
    } else {
      console.log(`  ! 快捷模式当前不可达（HTTP ${r.status}：${r.data.error}），跳过断言（不算失败）`);
    }
  }
  r = await req("POST", "/api/quick", { keyword: "x".repeat(100) });
  check("快捷模式超长关键词被拦截 400", r.status === 400);

  console.log("== 限流与额度 ==");
  // 已用昂贵调用若干次（上限 5/分钟、额度 3/天）：继续打 breakdown 直到 429
  let got429 = false, quotaMsg = false;
  for (let i = 0; i < 8; i++) {
    r = await req("POST", "/api/breakdown", { transcript: "限流测试文本，足够长。" });
    if (r.status === 429) { got429 = true; if (/额度|频繁/.test(r.data.error)) quotaMsg = true; break; }
  }
  check("昂贵接口触发 429 限流/额度", got429);
  check("429 提示说明原因", quotaMsg);

  console.log("== 记录删除 ==");
  r = await req("GET", "/api/records?type=note");
  const id = r.data.items?.[0]?.id;
  r = await req("DELETE", `/api/records?id=${id}`);
  check("删除记录成功", r.status === 200);
  r = await req("GET", "/api/records?type=note");
  check("删除后剩 2 条", r.data.items?.length === 2);
  console.log("== 强制认证 REQUIRE_AUTH=1（第二实例）==");
  const authPort = PORT + 1;
  const authServer = spawn("npm", ["start", "--", "-p", String(authPort)], {
    env: {
      ...process.env, DATA_FILE: dataFile + ".auth",
      AI_API_KEY: "", DEEPGRAM_API_KEY: "",
      NEXT_PUBLIC_SUPABASE_URL: "", NEXT_PUBLIC_SUPABASE_ANON_KEY: "",
      REQUIRE_AUTH: "1", QUOTA_BACKEND: "memory",
    },
    stdio: "ignore", detached: true,
  });
  try {
    let ready = false;
    for (let i = 0; i < 60 && !ready; i++) {
      try { const x = await fetch(`http://127.0.0.1:${authPort}/api/status`); ready = x.ok; } catch {}
      if (!ready) await new Promise((res) => setTimeout(res, 1000));
    }
    check("强制认证实例启动", ready);
    const areq = async (method, path, body) => {
      const res = await fetch(`http://127.0.0.1:${authPort}${path}`, {
        method, headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, data: await res.json().catch(() => ({})) };
    };
    let ar = await areq("GET", "/api/status");
    check("status 报告强制登录", ar.data.auth?.required === true && /强制登录/.test(ar.data.modeNote || ""));
    ar = await areq("POST", "/api/quick", { keyword: "solo travel" });
    check("未登录快捷创作返回 401", ar.status === 401, JSON.stringify(ar.data));
    ar = await areq("POST", "/api/hot-research", { keyword: "solo travel" });
    check("未登录热点研究返回 401", ar.status === 401);
    ar = await areq("POST", "/api/breakdown", { transcript: "足够长的转写文本用于认证测试。" });
    check("未登录 AI 拆解返回 401", ar.status === 401);
    ar = await areq("POST", "/api/transcribe", { audioUrl: "https://example.com/a.mp3" });
    check("未登录转写返回 401", ar.status === 401);
    ar = await areq("POST", "/api/analyze", { keyword: "solo travel" });
    check("未登录关键词分析返回 401", ar.status === 401);
    ar = await areq("GET", "/api/records?type=note");
    check("未登录读记录返回 401", ar.status === 401);
  } finally {
    try { process.kill(-authServer.pid, "SIGTERM"); } catch { authServer.kill("SIGTERM"); }
    try { fs.unlinkSync(dataFile + ".auth"); } catch {}
  }

  console.log("== 额度后端严格模式 QUOTA_BACKEND=upstash 缺配置（第三实例）==");
  const strictPort = PORT + 2;
  const strictServer = spawn("npm", ["start", "--", "-p", String(strictPort)], {
    env: {
      ...process.env, DATA_FILE: dataFile + ".strict",
      AI_API_KEY: "", DEEPGRAM_API_KEY: "",
      NEXT_PUBLIC_SUPABASE_URL: "", NEXT_PUBLIC_SUPABASE_ANON_KEY: "",
      REQUIRE_AUTH: "", QUOTA_BACKEND: "upstash",
      UPSTASH_REDIS_REST_URL: "", UPSTASH_REDIS_REST_TOKEN: "",
    },
    stdio: "ignore", detached: true,
  });
  try {
    let ready = false;
    for (let i = 0; i < 60 && !ready; i++) {
      try { const x = await fetch(`http://127.0.0.1:${strictPort}/api/status`); ready = x.ok; } catch {}
      if (!ready) await new Promise((res) => setTimeout(res, 1000));
    }
    check("严格模式实例启动", ready);
    const sreq = async (method, path, body) => {
      const res = await fetch(`http://127.0.0.1:${strictPort}${path}`, {
        method, headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, data: await res.json().catch(() => ({})) };
    };
    let sr = await sreq("GET", "/api/status");
    check("status 醒目报告额度后端配置错误", sr.data.quota?.backend === "misconfigured" && sr.data.quota?.backendOk === false && /UPSTASH/.test(sr.data.quota?.backendError || ""), JSON.stringify(sr.data.quota));
    check("配置错误时额度数字为 null 不假装正常", sr.data.quota?.used === null && sr.data.quota?.remaining === null);
    sr = await sreq("POST", "/api/breakdown", { transcript: "足够长的转写文本用于严格模式测试。" });
    check("指定后端缺配置时昂贵接口 fail-closed 503", sr.status === 503 && /配置错误/.test(sr.data.error || ""), JSON.stringify(sr.data));
    sr = await sreq("POST", "/api/quick", { keyword: "solo travel" });
    check("快捷创作同样 fail-closed 503，不静默回退内存", sr.status === 503);
  } finally {
    try { process.kill(-strictServer.pid, "SIGTERM"); } catch { strictServer.kill("SIGTERM"); }
    try { fs.unlinkSync(dataFile + ".strict"); } catch {}
  }
} finally {
  try { process.kill(-server.pid, "SIGTERM"); } catch { server.kill("SIGTERM"); }
  try { fs.unlinkSync(dataFile); } catch {}
}

console.log(`\n结果：通过 ${passed}，失败 ${failed}`);
if (failed) { console.log("失败项：", failures.join("；")); process.exit(1); }
