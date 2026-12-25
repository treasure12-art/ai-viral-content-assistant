// Supabase 双账号数据隔离验证脚本（V2.1）
//
// 为什么要你自己跑：本站原则是不接入任何个人账户、不代注册账号。
// 真实双账号隔离必须用你自己的 Supabase 项目和两个测试账号验证，本脚本不保存、不打印 token。
//
// 准备：
// 1. 已在 Supabase 执行 0001_init.sql 与 0002_usage_counters.sql，站点已配置
//    NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY 并部署（或本地 npm start）。
// 2. 用两个不同邮箱在站点「设置」页各登录一次，分别从浏览器控制台取 token：
//      localStorage.getItem("sb_access_token")
//    （token 有时效，取完尽快运行；不要把 token 发给任何人或提交进仓库。）
// 3. 运行：
//      APP_BASE_URL=https://你的域名 TOKEN_A=<账号A的token> TOKEN_B=<账号B的token> \
//        node scripts/verify-supabase-isolation.mjs
//    本地站点把 APP_BASE_URL 换成 http://localhost:3000。
//
// 脚本会做（全部通过才算隔离成立）：
// - 无 token 调用记录接口与昂贵接口（快捷创作）应返回 401（强制认证生效）
// - A 写入一条带唯一标记的样本，A 能读到，B 读不到
// - B 尝试删除 A 的记录后，A 的记录仍在
// - A 删除自己的记录成功（清理测试数据）
//
// 未提供 token 时只做逻辑自检并打印上述步骤，不会假装已验证真实隔离。

const BASE = (process.env.APP_BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const TOKEN_A = process.env.TOKEN_A || "";
const TOKEN_B = process.env.TOKEN_B || "";

let passed = 0, failed = 0;
function check(name, cond, extra = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${extra}`); }
}

async function req(method, path, { token, body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

if (!TOKEN_A || !TOKEN_B) {
  console.log("未提供 TOKEN_A / TOKEN_B：只做逻辑自检，真实双账号隔离尚未验证。");
  console.log("请按本文件头部注释，用两个测试账号登录取 token 后重新运行。");
  // 逻辑自检：请求构造与断言辅助函数本身无误（不触网、不冒充真实验证）
  const marker = `isolation-check-${Date.now()}`;
  check("自检：唯一标记生成", marker.startsWith("isolation-check-"));
  check("自检：目标地址已解析", /^https?:\/\//.test(BASE), BASE);
  console.log(`\n自检完成（通过 ${passed}）。真实隔离待你提供双账号 token 后运行本脚本验证。`);
  process.exit(0);
}

console.log(`验证目标：${BASE}（token 不打印）`);
const marker = `isolation-check-${Date.now()}`;
let recordId = null;

try {
  console.log("== 强制认证（无 token 应 401）==");
  let r = await req("GET", "/api/records?type=note");
  check("无 token 读记录返回 401", r.status === 401, `实际 ${r.status}`);
  r = await req("POST", "/api/quick", { body: { keyword: "solo travel" } });
  check("无 token 调用快捷创作（昂贵接口）返回 401", r.status === 401, `实际 ${r.status}`);
  r = await req("POST", "/api/hot-research", { body: { keyword: "solo travel" } });
  check("无 token 调用热点研究返回 401", r.status === 401, `实际 ${r.status}`);

  console.log("== 双账号隔离 ==");
  r = await req("POST", "/api/records", {
    token: TOKEN_A,
    body: { type: "note", payload: { title: marker, likes: 1, collects: 1, comments: 0 } },
  });
  check("账号 A 写入样本成功", r.status === 200 && Boolean(r.data.record?.id), `实际 ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
  recordId = r.data.record?.id;

  r = await req("GET", "/api/records?type=note", { token: TOKEN_A });
  check("账号 A 能读到自己的样本", (r.data.items || []).some((x) => x.payload?.title === marker));

  r = await req("GET", "/api/records?type=note", { token: TOKEN_B });
  check("账号 B 读不到 A 的样本", r.status === 200 && !(r.data.items || []).some((x) => x.payload?.title === marker),
    `实际 ${r.status}`);

  if (recordId) {
    await req("DELETE", `/api/records?id=${encodeURIComponent(recordId)}`, { token: TOKEN_B });
    r = await req("GET", "/api/records?type=note", { token: TOKEN_A });
    check("账号 B 删除后 A 的样本仍在（删不掉别人的）",
      (r.data.items || []).some((x) => x.payload?.title === marker));
  }
} finally {
  if (recordId) {
    const r = await req("DELETE", `/api/records?id=${encodeURIComponent(recordId)}`, { token: TOKEN_A });
    check("清理：账号 A 删除自己的测试样本", r.status === 200, `实际 ${r.status}`);
  }
}

console.log(`\n结果：通过 ${passed}，失败 ${failed}`);
if (failed) {
  console.log("隔离未完全成立：请确认已执行 0001/0002 迁移、REQUIRE_AUTH 未设为 0、两个 token 来自不同账号且未过期。");
  process.exit(1);
}
console.log("双账号隔离与强制认证验证通过。");
