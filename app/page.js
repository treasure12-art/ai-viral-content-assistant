"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { DIMENSIONS, DEFAULT_WEIGHTS, normalizeWeights, scoreTopic, sortTopics, poolInsights, outcomeDeviations } from "@/lib/scoring";
import { formatRateRange } from "@/lib/parse";

const SOURCE_LABEL = { third_party: "第三方数据", user_imported: "用户导入", ai_inferred: "AI 推断" };
function Badge({ type }) {
  if (!type) return null;
  return <span className={`badge ${type}`}>{SOURCE_LABEL[type] || type}</span>;
}

function authHeaders() {
  const t = typeof window !== "undefined" ? localStorage.getItem("sb_access_token") : "";
  return t ? { Authorization: `Bearer ${t}` } : {};
}

async function api(path, body, signal) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(body),
    signal, // V2.1.1：切换关键词时取消在途请求，旧结果不得覆盖新界面
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 HTTP ${res.status}`);
  return data;
}

function fmtNum(n) {
  if (n == null) return "—";
  if (n >= 10000) return (n / 10000).toFixed(2).replace(/\.?0+$/, "") + "万";
  return String(n);
}

// 可解释评分展示：综合分 + 各维得分/权重/依据，权重变化实时重算
function Scoring({ topic, weights }) {
  const s = useMemo(
    () => (topic.dimensions ? scoreTopic(topic.dimensions, weights) : topic.scoring),
    [topic, weights]
  );
  if (!s) return null;
  return (
    <div>
      <p style={{ margin: "4px 0" }}>
        <b>综合分 {s.total ?? "—"}</b>
        <span className="muted">（公式计算，各维为 AI 推断；覆盖权重 {s.evaluatedWeight ?? 100}%（{s.coverageTier || "完整评估"}），排序分 {s.rankScore ?? s.total ?? "—"}{s.degraded ? `；${s.degradeNote}` : ""}）</span>
        <Badge type="ai_inferred" />
      </p>
      {s.breakdown.map((b) => (
        <div key={b.key}>
          <div className="scorebar">
            <span>{b.label}</span>
            <div className="track"><div className="fill" style={{ width: `${b.score ?? 0}%` }} /></div>
            <span>{b.score ?? "—"} 分 · 权重 {b.weight}%</span>
          </div>
          {b.basis && <p className="muted" style={{ margin: "0 0 6px 92px" }}>{b.basis}</p>}
        </div>
      ))}
      {topic.poolMatch && <p className="muted">样本池匹配：{topic.poolMatch.reason}<Badge type="user_imported" /></p>}
    </div>
  );
}

export default function Home() {
  const [tab, setTab] = useState("quick");
  const [status, setStatus] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");

  const [keyword, setKeyword] = useState("solo travel");
  const [platform, setPlatform] = useState("tiktok");
  const [audience, setAudience] = useState("");
  const [goal, setGoal] = useState("涨粉");
  const [weights, setWeights] = useState({ ...DEFAULT_WEIGHTS });
  const [hot, setHot] = useState(null);
  const [creatorText, setCreatorText] = useState("");
  const [creators, setCreators] = useState(null);
  const [audioUrl, setAudioUrl] = useState("");
  const [transcript, setTranscript] = useState("");
  const [breakdown, setBreakdown] = useState(null);
  const [synthesis, setSynthesis] = useState(null);
  const [poolInfo, setPoolInfo] = useState(null);

  const [analysis, setAnalysis] = useState(null);
  const [quick, setQuick] = useState(null);
  const [note, setNote] = useState({ title: "", likes: "", collects: "", comments: "", keyword: "", topicTitle: "", predictedScore: "" });
  const [records, setRecords] = useState([]);

  // V2.1.1 竞态双保险：请求序号 + AbortController + 关键词/平台快照校验。
  // 切换关键词/平台、退出登录、发起新请求都会作废旧请求，旧结果回来直接丢弃。
  const requestSeqRef = useRef(0);
  const controllersRef = useRef(new Set());
  const keywordRef = useRef(keyword);
  const platformRef = useRef(platform);
  const statusSeqRef = useRef(0);
  const recordsSeqRef = useRef(0);
  function invalidateRequests() {
    requestSeqRef.current += 1;
    controllersRef.current.forEach((c) => c.abort());
    controllersRef.current.clear();
    setBusy("");
  }

  const [dgKey, setDgKey] = useState("");
  const [email, setEmail] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [password, setPassword] = useState("");
  const [user, setUser] = useState(null);

  // 更换赛道/平台时清空下游结果，防止不同赛道数据串在一起
  function clearDownstream() {
    invalidateRequests(); // 先取消在途旧请求，再清结果
    if (hot || creators || breakdown || synthesis || analysis || quick || transcript || creatorText) {
      setNotice("赛道已变更，上一赛道的热点/达人/拆解/选题/快捷结果已清空，避免串数据。");
    }
    setHot(null); setCreators(null); setBreakdown(null); setSynthesis(null); setAnalysis(null);
    setPoolInfo(null); setQuick(null); setCreatorText(""); setAudioUrl(""); setTranscript("");
  }

  // 退出登录/切换账号：清空全部本地状态与缓存，防止下一个用户看到上一账号数据
  async function clearLocalState(reason) {
    invalidateRequests();
    statusSeqRef.current += 1; recordsSeqRef.current += 1;
    localStorage.removeItem("sb_access_token");
    localStorage.removeItem("sb_refresh_token");
    localStorage.removeItem("sb_expires_at");
    localStorage.removeItem("deepgramKey");
    setUser(null); setEmail(""); setDgKey("");
    setHot(null); setCreators(null); setBreakdown(null); setSynthesis(null); setAnalysis(null);
    setQuick(null); setPoolInfo(null); setCreatorText(""); setAudioUrl(""); setTranscript("");
    setRecords([]); setErr("");
    try {
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch { /* 缓存清理失败不阻断退出 */ }
    setNotice(reason);
    loadStatus();
  }

  async function loadStatus() {
    const seq = ++statusSeqRef.current;
    const r = await fetch("/api/status", { headers: authHeaders() }).then((x) => x.json()).catch(() => null);
    if (seq !== statusSeqRef.current) return; // 旧状态响应丢弃
    setStatus(r);
    setUser(r?.auth?.user || null);
  }

  async function loadRecords() {
    const seq = ++recordsSeqRef.current;
    const r = await fetch("/api/records", { headers: authHeaders() }).then((x) => x.json()).catch(() => ({ items: [] }));
    if (seq !== recordsSeqRef.current) return;
    setRecords(r.items || []);
    if (r.error) setErr(r.error);
  }

  useEffect(() => {
    // Supabase 回跳处理：成功带 access_token，失败带 error/error_code。
    // 旧版只认成功、把失败静默吞掉，表现为“点了链接跳回来还是没登录、也没报错”。
    const hash = window.location.hash.slice(1);
    if (hash) {
      const p = new URLSearchParams(hash);
      const t = p.get("access_token");
      const errCode = p.get("error_code") || p.get("error");
      if (t) {
        setHot(null); setCreators(null); setBreakdown(null); setSynthesis(null);
        setAnalysis(null); setQuick(null); setRecords([]);
        localStorage.setItem("sb_access_token", t);
        const rt = p.get("refresh_token");
        if (rt) localStorage.setItem("sb_refresh_token", rt);
        const exp = Number(p.get("expires_in") || 3600);
        localStorage.setItem("sb_expires_at", String(Date.now() + exp * 1000));
        history.replaceState(null, "", window.location.pathname);
        setNotice("登录成功，历史/样本池/收藏将按你的账号隔离保存。");
      } else if (errCode) {
        history.replaceState(null, "", window.location.pathname);
        setErr(errCode.includes("expired") || errCode.includes("otp")
          ? "登录链接已失效（可能被邮箱 App 预览时提前用掉，或已过期）。请重新发送，并优先用邮件里的 6 位验证码登录。"
          : `登录失败（${errCode}）。请重新发送验证码再试。`);
      }
    }
    setDgKey(localStorage.getItem("deepgramKey") || "");
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
    // access_token 约 1 小时过期：过期时用 refresh_token 静默续期，避免“过一会儿又没登录”
    (async () => {
      try {
        const exp = Number(localStorage.getItem("sb_expires_at") || 0);
        const rt = localStorage.getItem("sb_refresh_token");
        if (rt && exp && Date.now() > exp - 60000) {
          const st = await fetch("/api/status").then((x) => x.json()).catch(() => null);
          const cfg = st?.auth?.supabase;
          if (cfg) {
            const res = await fetch(`${cfg.url}/auth/v1/token?grant_type=refresh_token`, {
              method: "POST",
              headers: { apikey: cfg.anonKey, "Content-Type": "application/json" },
              body: JSON.stringify({ refresh_token: rt }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.access_token) {
              localStorage.setItem("sb_access_token", data.access_token);
              if (data.refresh_token) localStorage.setItem("sb_refresh_token", data.refresh_token);
              localStorage.setItem("sb_expires_at", String(Date.now() + Number(data.expires_in || 3600) * 1000));
            }
          }
        }
      } catch { /* 续期失败不阻断，状态接口会如实显示未登录 */ }
      loadStatus();
      loadRecords();
    })();
  }, []);

  async function run(label, fn) {
    // 新请求作废旧请求：序号递增 + 取消全部在途请求
    const seq = ++requestSeqRef.current;
    controllersRef.current.forEach((c) => c.abort());
    controllersRef.current.clear();
    const controller = new AbortController();
    controllersRef.current.add(controller);
    const kwSnapshot = keywordRef.current;
    const pfSnapshot = platformRef.current;
    const ctx = {
      signal: controller.signal,
      // 回写前校验：序号未变、未取消、关键词/平台与发起时一致，三者全过才允许更新界面
      isCurrent: () =>
        seq === requestSeqRef.current &&
        !controller.signal.aborted &&
        keywordRef.current === kwSnapshot &&
        platformRef.current === pfSnapshot,
    };
    setErr(""); setBusy(label);
    try {
      await fn(ctx);
    } catch (e) {
      if (ctx.isCurrent() && e?.name !== "AbortError") setErr(e.message);
    } finally {
      controllersRef.current.delete(controller);
      if (seq === requestSeqRef.current) { setBusy(""); loadStatus(); }
    }
  }

  const stepState = [
    hot ? "done" : "",
    creators ? (creators.source === "easykol" ? "done" : "degraded") : "",
    breakdown ? "done" : "",
    synthesis ? "done" : "",
  ];

  // 调权重后按覆盖率校正排序分实时重排，与服务端定稿排序同一函数
  const sortedByWeights = (list) =>
    sortTopics((list || []).map((t) => ({ ...t, scoring: t.dimensions ? scoreTopic(t.dimensions, weights) : t.scoring })));

  const notes = records.filter((r) => r.type === "note").map((r) => r.payload);
  const insights = useMemo(() => poolInsights(notes), [records]);
  const deviations = useMemo(() => outcomeDeviations(notes), [records]);
  const normW = normalizeWeights(weights);

  function exportReport() {
    const lines = [];
    lines.push(`# ${keyword} 四步工作流报告`, "", `生成时间：${new Date().toLocaleString()}`, `平台：${platform}；人群：${audience || "未指定"}；目标：${goal}`, "");
    lines.push("## 1 热点研究", hot?.ai?.summary || "（未生成 AI 总结）", "");
    sortedByWeights(hot?.ai?.topics).forEach((t) => {
      const s = t.dimensions ? scoreTopic(t.dimensions, weights) : t.scoring;
      lines.push(`### ${t.name}（综合分 ${s?.total ?? "—"}，AI 推断，公式计算）`, t.why || "", `角度：${t.angle || ""}`);
      (s?.breakdown || []).forEach((b) => lines.push(`- ${b.label} ${b.score ?? "—"} 分 × 权重 ${b.weight}%：${b.basis || ""}`));
      lines.push("");
    });
    lines.push(`### 证据来源清单（第三方数据，采集于 ${hot?.searchedAt || "未知"}）`);
    (hot?.results || []).forEach((r) => lines.push(`- [${r.title}](${r.url})｜发布：${r.publishedAt || "未知"}｜采集：${r.collectedAt || hot?.searchedAt || ""}｜来源：${r.sourceName || "Keenable"}`));
    lines.push("", `## 2 达人（来源：${creators?.source || "无"}，${SOURCE_LABEL[creators?.sourceType] || ""}，采集于 ${creators?.collectedAt || "未知"}）`);
    (creators?.items || []).forEach((c) => lines.push(`- ${c.name}｜${c.platform}｜粉丝 ${fmtNum(c.followers)}｜播放 ${fmtNum(c.views)}｜互动率 ${formatRateRange(c.engagementRate)}｜${c.positioning || ""} ${c.url || ""}`));
    lines.push("", "## 3 转写拆解（AI 推断）", breakdown ? JSON.stringify(breakdown, null, 2) : "（未拆解）", "");
    lines.push("## 4 综合选题（AI 推断，公式评分）");
    if (synthesis) {
      lines.push(synthesis.headline || "", synthesis.summary || "", "");
      sortedByWeights(synthesis.topicIdeas).forEach((t, i) => {
        const s = t.dimensions ? scoreTopic(t.dimensions, weights) : t.scoring;
        lines.push(`### ${i + 1}. ${t.title}（综合分 ${s?.total ?? "—"}）`, `钩子：${t.hook || ""}`, `形式：${t.format || ""}`, `依据：${t.basedOn || ""}`);
        (s?.breakdown || []).forEach((b) => lines.push(`- ${b.label} ${b.score ?? "—"} 分 × 权重 ${b.weight}%：${b.basis || ""}`));
        if (t.poolMatch) lines.push(`- 样本池匹配（用户导入）：${t.poolMatch.reason}`);
        lines.push(...(t.outline || []).map((o) => `- ${o}`), "");
      });
      (synthesis.copyDrafts || []).forEach((c) => lines.push(`### 文案草稿：${c.title}`, c.body || "", (c.hashtags || []).join(" "), ""));
      lines.push("### 执行计划", ...(synthesis.actionPlan || []).map((a) => `- ${a}`), "", "### 风险提示", ...(synthesis.risks || []).map((a) => `- ${a}`));
    } else lines.push("（未生成）");
    lines.push("", "## 数据来源说明", "- 第三方数据：Keenable 实时搜索/Deepgram 转写，附原始链接与采集时间", "- 用户导入：EasyKOL 表格与真实样本池录入", "- AI 推断：话题各维评估、选题与文案；综合分由权重公式计算，不是平台真实指标");
    const blob = new Blob([lines.join("\n")], { type: "text/markdown" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${keyword}-workflow-report.md`;
    a.click();
  }

  return (
    <div className="wrap">
      <header>
        <h1>AI爆款内容分析助手</h1>
        <p>Keenable 热点研究 → EasyKOL 达人导入 → Deepgram 转写拆解 → AI 选题生成</p>
      </header>

      {status && (
        <div className={`banner ${status.quota && status.quota.backendOk === false ? "danger" : status.mode === "multi-user" ? "multi" : "local"}`}>
          {status.modeNote}
          {status.quota && (status.quota.backendOk === false
            ? <>　<strong>⚠️ 额度后端配置错误（指定 {status.quota.requestedBackend}，实际未启用）：{status.quota.backendError} 消耗资源的接口已暂停，不会静默回退内存计数。</strong></>
            : <>　今日昂贵调用额度：已用 {status.quota.used}/{status.quota.limit}，剩余 {status.quota.remaining}（实际后端：{status.quota.backend}；{status.quota.backendNote}）。</>)}
          {user && <>　已登录：{user.email}</>}
        </div>
      )}
      {notice && <div className="note" style={{ marginBottom: 14 }}>{notice}</div>}

      <div className="tabs">
        {[["quick", "快捷创作"], ["workflow", "专业分析（四步）"], ["analyze", "关键词分析"], ["pool", "真实样本池"], ["history", "历史与收藏"], ["settings", "设置"]].map(([k, label]) => (
          <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>

      {err && <div className="err">{err}</div>}


      {tab === "quick" && (
        <div className="card">
          <h2>快捷创作模式</h2>
          <p className="muted">适合个人创作者：输入关键词，自动研究热点、推荐选题并生成可直接拍的脚本。需要达人导入、转写拆解和自定义权重时，切到「专业分析（四步）」。</p>
          <label>关键词（变更会清空已有结果，避免串赛道）</label>
          <input value={keyword} onChange={(e) => { keywordRef.current = e.target.value; setKeyword(e.target.value); clearDownstream(); }} placeholder="如 solo travel" />
          <div className="row">
            <div><label>平台</label>
              <select value={platform} onChange={(e) => { platformRef.current = e.target.value; setPlatform(e.target.value); clearDownstream(); }}>
                <option value="xiaohongshu">小红书</option><option value="tiktok">TikTok</option>
                <option value="douyin">抖音</option><option value="bilibili">B站</option>
              </select></div>
            <div><label>目标</label>
              <select value={goal} onChange={(e) => setGoal(e.target.value)}>
                <option>涨粉</option><option>带货</option><option>引流</option><option>品牌</option>
              </select></div>
          </div>
          <label>目标人群（可选）</label>
          <input value={audience} onChange={(e) => setAudience(e.target.value)} placeholder="如 想尝试独自旅行的女性新手" />
          <button className="btn" disabled={!!busy} onClick={() => run("quick", async (ctx) => {
            const d = await api("/api/quick", { keyword, platform, audience, goal, weights }, ctx.signal);
            if (!ctx.isCurrent()) return;
            setQuick(d);
            loadRecords();
          })}>{busy === "quick" ? "研究热点并生成中…" : "一键生成选题与脚本"}</button>
          {quick?.aiNote && <p className="note">{quick.aiNote}</p>}
          {quick?.ai?.summary && <><h3>趋势判断<Badge type="ai_inferred" /></h3><pre>{quick.ai.summary}</pre></>}
          {sortedByWeights(quick?.ai?.topics).map((t, i) => (
            <div key={i}><h3>{i + 1}. {t.title}</h3>
              <Scoring topic={t} weights={weights} />
              <pre>钩子：{t.hook}{"\n"}角度：{t.angle}{"\n"}依据：{t.why}</pre></div>
          ))}
          {quick?.ai?.scriptNote && <p className="note">{quick.ai.scriptNote}</p>}
          {quick?.ai?.script && <><h3>创作脚本（对应排序第一选题）：{quick.ai.script.topicTitle}<Badge type="ai_inferred" /></h3>
            <pre>封面字：{quick.ai.script.coverText}{"\n"}{quick.ai.script.body}{"\n"}{(quick.ai.script.hashtags || []).join(" ")}</pre>
            {(quick.ai.script.shootingTips || []).length > 0 && <><h3>拍摄提示</h3><pre>{quick.ai.script.shootingTips.join("\n")}</pre></>}</>}
          {quick?.results?.length > 0 && <><h3>证据来源（{quick.results.length} 条，采集于 {quick.searchedAt}）<Badge type="third_party" /></h3>
            {quick.results.map((r, i) => <p className="src" key={i}>· <a href={r.url} target="_blank" rel="noreferrer">{r.title}</a> <span className="muted">发布 {r.publishedAt || "未知"}｜{r.sourceName}</span></p>)}</>}
        </div>
      )}

      {tab === "workflow" && (
        <>
          <div className="steps">
            {["1 热点研究", "2 达人发现", "3 转写拆解", "4 选题生成"].map((s, i) => (
              <div key={s} className={`step ${stepState[i]}`}>{s}</div>
            ))}
          </div>

          <div className="card">
            <h2>赛道设置</h2>
            <label>关键词（变更会清空已有结果，避免串赛道）</label>
            <input value={keyword} onChange={(e) => { keywordRef.current = e.target.value; setKeyword(e.target.value); clearDownstream(); }} placeholder="如 solo travel" />
            <div className="row">
              <div><label>平台</label>
                <select value={platform} onChange={(e) => { platformRef.current = e.target.value; setPlatform(e.target.value); clearDownstream(); }}>
                  <option value="tiktok">TikTok</option><option value="xiaohongshu">小红书</option>
                  <option value="douyin">抖音</option><option value="bilibili">B站</option>
                </select></div>
              <div><label>目标</label>
                <select value={goal} onChange={(e) => setGoal(e.target.value)}>
                  <option>涨粉</option><option>带货</option><option>引流</option><option>品牌</option>
                </select></div>
            </div>
            <label>目标人群（可选）</label>
            <input value={audience} onChange={(e) => setAudience(e.target.value)} placeholder="如 想尝试独自旅行的女性新手" />
            <h3>选题评分权重（自动归一化，实时重算综合分）</h3>
            {DIMENSIONS.map((d) => (
              <div key={d.key} className="scorebar">
                <span>{d.label}</span>
                <input type="range" min="0" max="60" value={weights[d.key]}
                  onChange={(e) => setWeights({ ...weights, [d.key]: Number(e.target.value) })} />
                <span>{normW[d.key]}%</span>
              </div>
            ))}
            <button className="btn ghost" onClick={() => setWeights({ ...DEFAULT_WEIGHTS })}>恢复默认权重</button>
            <p className="muted">综合分 = Σ(各维得分 × 权重)。各维得分是 AI 推断并附依据，账号匹配度在样本池 ≥3 条时与真实样本匹配各占一半。</p>
          </div>

          <div className="card">
            <h2>第 1 步：Keenable 热点研究<Badge type="third_party" /></h2>
            <button className="btn" disabled={!!busy} onClick={() => run("hot", async (ctx) => {
              const d = await api("/api/hot-research", { keyword, platform, audience, goal, weights }, ctx.signal);
              if (!ctx.isCurrent()) return;
              setHot(d);
            })}>{busy === "hot" ? "搜索中…" : "开始热点研究"}</button>
            {hot?.aiNote && <p className="note">{hot.aiNote}</p>}
            {hot?.ai?.summary && <><h3>趋势判断<Badge type="ai_inferred" /></h3><pre>{hot.ai.summary}</pre></>}
            {sortedByWeights(hot?.ai?.topics).map((t, i) => (
              <div key={i}><h3>{t.name}</h3><pre>{t.why}{"\n"}角度：{t.angle}</pre><Scoring topic={t} weights={weights} /></div>
            ))}
            {(hot?.ai?.audienceSignals || []).length > 0 && <><h3>用户关注点</h3>
              {hot.ai.audienceSignals.map((s, i) => <p className="src" key={i}>· {typeof s === "string" ? s : `${s.signal}（出处：${s.source || "未注明"}）`}</p>)}</>}
            {hot?.results?.length > 0 && <><h3>证据来源（{hot.results.length} 条，采集于 {hot.searchedAt}）<Badge type="third_party" /></h3>
              {hot.results.map((r, i) => <p className="src" key={i}>· <a href={r.url} target="_blank" rel="noreferrer">{r.title}</a> <span className="muted">发布 {r.publishedAt || "未知"}｜{r.sourceName}</span></p>)}</>}
          </div>

          <div className="card">
            <h2>第 2 步：达人发现（EasyKOL 导入优先）<Badge type="user_imported" /></h2>
            <label>粘贴 EasyKOL 导出的达人表格（TSV/CSV；互动率可写区间如 15%-24%，会原样保留）</label>
            <textarea value={creatorText} onChange={(e) => setCreatorText(e.target.value)} placeholder={"昵称\t平台\t粉丝量\t播放量\t互动率\t定位\t主页链接"} />
            <button className="btn" disabled={!!busy} onClick={() => run("imp", async (ctx) => {
              const d = await api("/api/creators/import", { text: creatorText }, ctx.signal);
              if (!ctx.isCurrent()) return;
              setCreators(d);
            })}>{busy === "imp" ? "解析中…" : "导入 EasyKOL 数据"}</button>
            <button className="btn ghost" disabled={!!busy} onClick={() => run("cs", async (ctx) => {
              const d = await api("/api/creators/search", { keyword, platform }, ctx.signal);
              if (!ctx.isCurrent()) return;
              setCreators(d);
            })}>{busy === "cs" ? "搜索中…" : "没数据？用 Keenable 初筛"}</button>
            {creators && <><p className="muted">{creators.summary}（采集于 {creators.collectedAt}）<Badge type={creators.sourceType} /></p>
              {(creators.warnings || []).map((w, i) => <p className="note" key={i}>{w}</p>)}
              <table><thead><tr><th>达人</th><th>平台</th><th>粉丝</th><th>播放</th><th>互动率</th><th>定位</th></tr></thead>
              <tbody>{(creators.items || []).map((c, i) => (
                <tr key={i}><td>{c.url ? <a href={c.url} target="_blank" rel="noreferrer">{c.name}</a> : c.name}</td>
                <td>{c.platform}</td><td>{fmtNum(c.followers)}</td><td>{fmtNum(c.views)}</td>
                <td>{formatRateRange(c.engagementRate)}</td><td>{c.positioning}</td></tr>
              ))}</tbody></table></>}
          </div>

          <div className="card">
            <h2>第 3 步：Deepgram 转写拆解</h2>
            <label>音频直链 URL（转写按分钟计费，扣 Key 所属账户）</label>
            <input value={audioUrl} onChange={(e) => setAudioUrl(e.target.value)} placeholder="https://…/episode.mp3" />
            <button className="btn" disabled={!!busy} onClick={() => run("tr", async (ctx) => {
              const d = await api("/api/transcribe", { audioUrl, deepgramKey: dgKey }, ctx.signal);
              if (!ctx.isCurrent()) return;
              setTranscript(d.transcript);
            })}>{busy === "tr" ? "转写中…" : "转写音频"}</button>
            <label>或上传音频文件（上限 4MB，Vercel 请求体上限 4.5MB；大文件请用直链）</label>
            <input type="file" accept="audio/*,video/mp4" onChange={(e) => {
              const f = e.target.files?.[0]; if (!f) return;
              if (f.size > 4 * 1024 * 1024) { setErr(`文件 ${(f.size / 1048576).toFixed(1)}MB 超过 4MB 上传上限，请改用音频直链 URL 或先压缩/抽音频。`); return; }
              run("tr", async (ctx) => {
                const form = new FormData(); form.append("file", f); form.append("deepgramKey", dgKey);
                const res = await fetch("/api/transcribe", { method: "POST", headers: authHeaders(), body: form, signal: ctx.signal });
                const d = await res.json(); if (!res.ok) throw new Error(d.error || "转写失败");
                if (!ctx.isCurrent()) return;
                setTranscript(d.transcript);
              });
            }} />
            <label>转写文本（也可直接粘贴已有文稿）</label>
            <textarea value={transcript} onChange={(e) => setTranscript(e.target.value)} style={{ minHeight: 140 }} />
            <button className="btn" disabled={!!busy} onClick={() => run("bd", async (ctx) => {
              const d = await api("/api/breakdown", { transcript, title: keyword }, ctx.signal);
              if (!ctx.isCurrent()) return;
              setBreakdown(d.breakdown);
            })}>{busy === "bd" ? "拆解中…" : "AI 拆解钩子与结构"}</button>
            {breakdown && <><Badge type="ai_inferred" /><pre>{JSON.stringify(breakdown, null, 2)}</pre></>}
          </div>

          <div className="card">
            <h2>第 4 步：综合选题与文案<Badge type="ai_inferred" /></h2>
            <p className="muted">会读取你的真实样本池（当前 {insights.sampleCount} 条）参与账号匹配度与排序{insights.sampleCount < 3 ? "；样本不足 3 条时暂只用 AI 评估" : ""}。</p>
            <button className="btn" disabled={!!busy} onClick={() => run("syn", async (ctx) => {
              const d = await api("/api/synthesis", { keyword, platform, audience, goal, hot, creators, breakdown, weights }, ctx.signal);
              if (!ctx.isCurrent()) return;
              setSynthesis(d.synthesis); setPoolInfo(d.pool);
              await api("/api/records", { type: "workflow", payload: { keyword, platform, hot, creators, breakdown, synthesis: d.synthesis } }, ctx.signal);
              if (!ctx.isCurrent()) return;
              loadRecords();
            })}>{busy === "syn" ? "生成中…" : "生成选题与文案"}</button>
            <button className="btn ghost" onClick={exportReport}>导出 Markdown 报告（含证据来源）</button>
            {poolInfo?.deviations?.length > 0 && <><h3>历史推荐偏差回看<Badge type="user_imported" /></h3>
              {poolInfo.deviations.map((d, i) => <p className="src" key={i}>· {d.title}：预测 {d.predictedScore} 分，实际互动百分位 {d.actualPercentile}，偏差 {d.deviation > 0 ? "+" : ""}{d.deviation}</p>)}</>}
            {synthesis && <>
              <h3>{synthesis.headline}</h3><pre>{synthesis.summary}</pre>
              {sortedByWeights(synthesis.topicIdeas).map((t, i) => (
                <div key={i}><h3>{i + 1}. {t.title}</h3>
                  <Scoring topic={t} weights={weights} />
                  <pre>钩子：{t.hook}{"\n"}形式：{t.format}{"\n"}依据：{t.basedOn}{"\n"}{(t.outline || []).join("\n")}</pre>
                  <button className="btn ghost" onClick={() => run("fav", async (ctx) => {
                    await api("/api/records", { type: "favorite", payload: t }, ctx.signal);
                    if (!ctx.isCurrent()) return;
                    loadRecords();
                  })}>收藏选题</button></div>
              ))}
              {(synthesis.copyDrafts || []).map((c, i) => (
                <div key={i}><h3>文案草稿：{c.title}</h3><pre>{c.body}{"\n"}{(c.hashtags || []).join(" ")}</pre></div>
              ))}
              <h3>执行计划</h3><pre>{(synthesis.actionPlan || []).join("\n")}</pre>
              {(synthesis.risks || []).length > 0 && <><h3>风险提示</h3><pre>{synthesis.risks.join("\n")}</pre></>}
            </>}
          </div>
        </>
      )}

      {tab === "analyze" && (
        <div className="card">
          <h2>关键词分析</h2>
          <label>关键词</label>
          <input value={keyword} onChange={(e) => { keywordRef.current = e.target.value; setKeyword(e.target.value); clearDownstream(); }} />
          <button className="btn" disabled={!!busy} onClick={() => run("an", async (ctx) => {
            const d = await api("/api/analyze", { keyword, platform, audience, goal, weights }, ctx.signal);
            if (!ctx.isCurrent()) return;
            setAnalysis(d);
            await api("/api/records", { type: "analysis", payload: d }, ctx.signal);
            if (!ctx.isCurrent()) return;
            loadRecords();
          })}>{busy === "an" ? "分析中…" : "开始分析"}</button>
          {analysis?.aiNote && <p className="note">{analysis.aiNote}</p>}
          {analysis?.ai && <><h3>分析结果<Badge type="ai_inferred" /></h3><pre>{analysis.ai.summary}</pre>
            {sortedByWeights(analysis.ai.topicIdeas).map((t, i) => (
              <div key={i}><h3>{t.title}</h3><Scoring topic={t} weights={weights} /><pre>{t.angle}</pre></div>
            ))}
            <pre>{JSON.stringify({ topics: analysis.ai.topics, audienceConcerns: analysis.ai.audienceConcerns, titlePatterns: analysis.ai.titlePatterns, contentFeatures: analysis.ai.contentFeatures }, null, 2)}</pre></>}
          {analysis?.results?.length > 0 && <><h3>证据来源<Badge type="third_party" /></h3>
            {analysis.results.map((r, i) => <p className="src" key={i}>· <a href={r.url} target="_blank" rel="noreferrer">{r.title}</a> <span className="muted">发布 {r.publishedAt || "未知"}｜采集 {r.collectedAt || analysis.searchedAt}</span></p>)}</>}
        </div>
      )}

      {tab === "pool" && (
        <div className="card">
          <h2>真实样本池<Badge type="user_imported" /></h2>
          <p className="muted">录入真实爆款或你自己发布后的表现。样本会参与第 4 步账号匹配度与选题排序；填了「推荐预测分」还能回看推荐偏差。负数/非整数会被拦截。</p>
          <label>标题</label><input value={note.title} onChange={(e) => setNote({ ...note, title: e.target.value })} />
          <div className="row">
            <div><label>点赞</label><input inputMode="numeric" value={note.likes} onChange={(e) => setNote({ ...note, likes: e.target.value })} /></div>
            <div><label>收藏</label><input inputMode="numeric" value={note.collects} onChange={(e) => setNote({ ...note, collects: e.target.value })} /></div>
          </div>
          <div className="row">
            <div><label>评论</label><input inputMode="numeric" value={note.comments} onChange={(e) => setNote({ ...note, comments: e.target.value })} /></div>
            <div><label>赛道关键词</label><input value={note.keyword} onChange={(e) => setNote({ ...note, keyword: e.target.value })} placeholder="如 solo travel" /></div>
          </div>
          <div className="row">
            <div><label>关联选题（可选）</label><input value={note.topicTitle} onChange={(e) => setNote({ ...note, topicTitle: e.target.value })} /></div>
            <div><label>推荐预测分 0-100（可选）</label><input inputMode="decimal" value={note.predictedScore} onChange={(e) => setNote({ ...note, predictedScore: e.target.value })} /></div>
          </div>
          <button className="btn" onClick={() => run("note", async (ctx) => {
            await api("/api/records", { type: "note", payload: note }, ctx.signal);
            if (!ctx.isCurrent()) return;
            setNote({ title: "", likes: "", collects: "", comments: "", keyword: "", topicTitle: "", predictedScore: "" });
            loadRecords();
          })}>加入样本池</button>
          <p className="muted">样本 {insights.sampleCount} 条
            {insights.avgCollectLikeRatio != null && <>｜平均收藏/点赞 {insights.avgCollectLikeRatio}</>}
            {insights.medianEngagement != null && <>｜互动中位数 {insights.medianEngagement}</>}
            {insights.topTerms?.length > 0 && <>｜高表现词：{insights.topTerms.map((t) => t.term).join("、")}</>}
          </p>
          <table><thead><tr><th>标题</th><th>点赞</th><th>收藏</th><th>评论</th><th>收藏/点赞</th><th>预测分</th></tr></thead>
            <tbody>{notes.map((n, i) => (
              <tr key={i}><td>{n.title}</td><td>{n.likes}</td><td>{n.collects}</td><td>{n.comments}</td>
              <td>{n.likes > 0 ? (n.collects / n.likes).toFixed(2) : "—"}</td><td>{n.predictedScore ?? "—"}</td></tr>
            ))}</tbody></table>
          {deviations.length > 0 && <><h3>推荐 vs 实际偏差</h3>
            {deviations.map((d, i) => <p className="src" key={i}>· {d.title}：预测 {d.predictedScore}，实际互动 {d.engagement}（样本百分位 {d.actualPercentile}），偏差 {d.deviation > 0 ? "+" : ""}{d.deviation}{Math.abs(d.deviation) >= 30 ? "（偏差较大，建议复盘该选题维度评估）" : ""}</p>)}</>}
        </div>
      )}

      {tab === "history" && (
        <div className="card">
          <h2>历史与收藏</h2>
          {records.length === 0 && <p className="muted">暂无记录。跑完一次工作流或收藏选题后会出现在这里。</p>}
          {records.map((r) => (
            <div key={r.id} style={{ borderBottom: "1px solid #e5e7eb", padding: "10px 0" }}>
              <span className="pill">{r.type}</span> <span className="muted">{new Date(r.createdAt).toLocaleString()}</span>
              <pre>{(r.payload?.keyword || r.payload?.title || JSON.stringify(r.payload)).toString().slice(0, 200)}</pre>
              <button className="btn ghost" onClick={() => run("del", async (ctx) => {
                const res = await fetch(`/api/records?id=${r.id}`, { method: "DELETE", headers: authHeaders(), signal: ctx.signal });
                const d = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(d.error || "删除失败");
                if (!ctx.isCurrent()) return;
                loadRecords();
              })}>删除</button>
            </div>
          ))}
        </div>
      )}

      {tab === "settings" && (
        <div className="card">
          <h2>设置与工具状态</h2>
          {status && Object.entries(status.tools).map(([k, v]) => (
            <p key={k}><b>{k}</b>：{v.ready ? "✅ 就绪" : "⚠️ 未就绪"} <span className="muted">{v.note}</span></p>
          ))}
          {status?.quota && (status.quota.backendOk === false
            ? <p className="err">⚠️ 额度后端配置错误：指定 {status.quota.requestedBackend}，实际未启用。{status.quota.backendError} 消耗资源的接口已 fail-closed 暂停，请按 README 检查环境变量（不会静默回退内存）。</p>
            : <p className="muted">今日昂贵调用额度：已用 {status.quota.used}/{status.quota.limit}，剩余 {status.quota.remaining}（实际后端：{status.quota.backend}；热点/分析/拆解/选题/转写/快捷创作计数，超限会明确提示；{status.quota.backendNote}）。</p>)}

          <h3>账号登录（Supabase）</h3>
          {status?.auth?.supabase ? (
            user ? (
              <><p>已登录：{user.email}，数据按账号隔离保存。</p>
              <button className="btn ghost" onClick={() => clearLocalState("已退出登录，本地状态、记录缓存与本机保存的 Deepgram Key 已清空。")}>退出登录</button></>
            ) : (
              <><label>邮箱（发送 6 位验证码 + 登录链接，无需密码）</label>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
              <button className="btn" disabled={!!busy} onClick={() => run("login", async (ctx) => {
                const { url, anonKey } = status.auth.supabase;
                const res = await fetch(`${url}/auth/v1/otp`, {
                  method: "POST",
                  headers: { apikey: anonKey, "Content-Type": "application/json" },
                  body: JSON.stringify({ email, create_user: true, options: { email_redirect_to: window.location.origin } }),
                  signal: ctx.signal,
                });
                if (!res.ok) throw new Error(`发送登录链接失败 HTTP ${res.status}，请检查邮箱与 Supabase 配置`);
                setNotice("已发送到邮箱：优先把邮件里的 6 位验证码填到下面登录（链接容易被邮箱 App 提前用掉）。");
              })}>{busy === "login" ? "发送中…" : "发送验证码"}</button>
              <label>密码（推荐：邮箱+密码，不依赖邮件链接）</label>
              <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="至少 6 位，自己设一个" />
              <button className="btn" disabled={!!busy} onClick={() => run("pwlogin", async (ctx) => {
                if (!email.trim() || password.length < 6) throw new Error("填邮箱和至少 6 位密码");
                const { url, anonKey } = status.auth.supabase;
                const res = await fetch(`${url}/auth/v1/token?grant_type=password`, {
                  method: "POST",
                  headers: { apikey: anonKey, "Content-Type": "application/json" },
                  body: JSON.stringify({ email: email.trim(), password }),
                  signal: ctx.signal,
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data.access_token) throw new Error(data.msg || data.error_description || "登录失败：没注册过先点下面注册，密码不对就换一个再试");
                localStorage.setItem("sb_access_token", data.access_token);
                if (data.refresh_token) localStorage.setItem("sb_refresh_token", data.refresh_token);
                localStorage.setItem("sb_expires_at", String(Date.now() + Number(data.expires_in || 3600) * 1000));
                setPassword("");
                setNotice("登录成功，历史/样本池/收藏将按你的账号隔离保存。");
                loadStatus(); loadRecords();
              })}>{busy === "pwlogin" ? "登录中…" : "邮箱密码登录"}</button>
              <button className="btn ghost" disabled={!!busy} onClick={() => run("signup", async (ctx) => {
                if (!email.trim() || password.length < 6) throw new Error("填邮箱和至少 6 位密码再注册");
                const { url, anonKey } = status.auth.supabase;
                const res = await fetch(`${url}/auth/v1/signup`, {
                  method: "POST",
                  headers: { apikey: anonKey, "Content-Type": "application/json" },
                  body: JSON.stringify({ email: email.trim(), password }),
                  signal: ctx.signal,
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.msg || data.error_description || `注册失败 HTTP ${res.status}`);
                if (data.access_token) {
                  localStorage.setItem("sb_access_token", data.access_token);
                  if (data.refresh_token) localStorage.setItem("sb_refresh_token", data.refresh_token);
                  localStorage.setItem("sb_expires_at", String(Date.now() + Number(data.expires_in || 3600) * 1000));
                  setPassword("");
                  setNotice("注册并登录成功。");
                  loadStatus(); loadRecords();
                } else {
                  setNotice("注册已提交，但 Supabase 还开着邮箱确认：需先在后台关掉 Confirm email，或点确认邮件后再用密码登录。");
                }
              })}>{busy === "signup" ? "注册中…" : "没账号？用上面邮箱密码注册"}</button>
              <label>6 位验证码（在邮件里）</label>
              <input inputMode="numeric" autoComplete="one-time-code" value={otpCode} onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 8))} placeholder="例如 123456" />
              <button className="btn" disabled={!!busy} onClick={() => run("verify", async (ctx) => {
                if (!email.trim()) throw new Error("先填邮箱，再填验证码");
                if (otpCode.trim().length < 6) throw new Error("验证码不完整，请看邮件里的 6 位数字");
                const { url, anonKey } = status.auth.supabase;
                const res = await fetch(`${url}/auth/v1/verify`, {
                  method: "POST",
                  headers: { apikey: anonKey, "Content-Type": "application/json" },
                  body: JSON.stringify({ type: "email", email: email.trim(), token: otpCode.trim() }),
                  signal: ctx.signal,
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data.access_token) throw new Error(data.msg || data.error_description || "验证码不对或已过期，请重新发送");
                setHot(null); setCreators(null); setBreakdown(null); setSynthesis(null);
                setAnalysis(null); setQuick(null); setRecords([]);
                localStorage.setItem("sb_access_token", data.access_token);
                if (data.refresh_token) localStorage.setItem("sb_refresh_token", data.refresh_token);
                localStorage.setItem("sb_expires_at", String(Date.now() + Number(data.expires_in || 3600) * 1000));
                setOtpCode("");
                setNotice("登录成功，历史/样本池/收藏将按你的账号隔离保存。");
                loadStatus(); loadRecords();
              })}>{busy === "verify" ? "登录中…" : "用验证码登录"}</button></>
            )
          ) : (
            <p className="note">当前为本地单用户模式，未启用登录。配置 Supabase 环境变量并执行迁移 SQL 后，这里会出现邮箱登录，数据按账号隔离。公开给陌生用户前务必先完成这一步。</p>
          )}

          <label>我的 Deepgram API Key（只保存在这台设备的浏览器里，不上传保存）</label>
          <input type="password" value={dgKey} onChange={(e) => setDgKey(e.target.value)} placeholder="填入后转写扣你自己的额度" />
          <button className="btn" onClick={() => { localStorage.setItem("deepgramKey", dgKey); setNotice("Deepgram Key 已保存到本机浏览器。"); }}>保存到本机</button>
          <button className="btn ghost" onClick={() => { localStorage.removeItem("deepgramKey"); setDgKey(""); }}>清除</button>
          <p className="muted">添加到手机主屏幕：浏览器菜单 →「添加到主屏幕」，即可像 App 一样打开。</p>
          <p className="muted">数据来源标注：<Badge type="third_party" /> 搜索/转写附链接与采集时间；<Badge type="user_imported" /> EasyKOL 导入与样本池；<Badge type="ai_inferred" /> 评分维度、选题与文案。</p>
        </div>
      )}
    </div>
  );
}
