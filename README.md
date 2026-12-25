# AI爆款内容分析助手（独立站）

两种模式：**快捷创作**（输入关键词 → 自动热点研究 → 推荐选题 → 创作脚本，适合个人创作者）与**专业分析四步工作流**（Keenable 热点研究 → EasyKOL 达人导入 → Deepgram 转写拆解 → AI 选题文案生成），另有关键词分析、真实样本池、历史、收藏、Markdown 导出。移动端适配，可添加到手机主屏幕（PWA）。

## 技术栈与选择理由

- **Next.js（App Router）+ React**：前端页面与后端 API 路由在同一仓库，Vercel 官方框架，一键导入部署、自动 HTTPS、绑定域名全在网页完成；也兼容 Cloudflare（OpenNext 适配器部署到 Workers，入口在 Workers & Pages；旧 `@cloudflare/next-on-pages` 已弃用归档，不要再用）与任意 Node 服务器。
- **无数据库依赖起步**：本地用 JSON 文件存储，零配置跑通；上云后按下方路径换云数据库。
- **AI 走 OpenAI 兼容接口**：不绑定某一家模型，OpenAI / DeepSeek / 通义千问兼容模式 / Moonshot 等填环境变量即可切换。

## 本地运行

```bash
cd ai-viral-content-assistant
npm install
cp .env.example .env.local   # 填入 AI_API_KEY 等（不填也能跑搜索，AI 生成会提示未配置）
npm run dev                  # 打开 http://localhost:3000
```

生产模式：`npm run build && npm start`。

## 环境变量清单

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `AI_API_KEY` | 生成分析必填 | OpenAI 兼容服务的 API Key |
| `AI_BASE_URL` | 否 | 默认 `https://api.openai.com/v1`；DeepSeek 填 `https://api.deepseek.com/v1` 等 |
| `AI_MODEL` | 生成分析必填 | 如 `gpt-4o-mini`、`deepseek-chat` |
| `DEEPGRAM_API_KEY` | 否 | 服务端共用转写 Key。**不填更安全**：用户在网页设置里填自己的 Key，只存浏览器本地、按次转发，服务端不保存。填了则所有访客共用你的额度按分钟扣费 |
| `DATA_FILE` | 否 | 数据文件路径，默认本地 `./data/db.json` |
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` | 多用户必填 | Supabase 项目 URL 与 anon key，配置后启用登录+RLS 隔离 |
| `REQUIRE_AUTH` | 公开站建议 1 | 强制登录开关：1 时消耗资源的接口与记录接口未登录一律 401；0 不强制；不填则配置 Supabase 后默认强制、未配置本地单用户不强制 |
| `QUOTA_BACKEND` | 正式部署必填其一 | 限流/额度后端 `auto`（默认）/`upstash`/`supabase`/`memory`。V2.1.1 严格模式：指定 upstash/supabase 缺配置时 fail-closed 503，绝不静默回退内存；auto 在正式环境无持久化后端同样 fail-closed；仅显式 `memory` 允许正式环境内存计数 |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | 用 Upstash 时必填 | 跨实例原子计数，配置后优先于 Supabase 计数 |
| `RATE_LIMIT_EXPENSIVE_PER_MIN` / `RATE_LIMIT_GENERAL_PER_MIN` | 否 | 每分钟限流，默认 20 / 60 |
| `QUOTA_DAILY_EXPENSIVE` | 否 | 每人每天昂贵调用额度，默认 50 |

Keenable 使用公开端点免密钥（有速率限制）；EasyKOL 为导入模式（粘贴表格/上传 CSV），不需要 Key。

## 部署到 Vercel（推荐，免费档够用）

1. 把本目录推到你的 GitHub 仓库（私有仓库即可）。注意 `.env.local` 已被 `.gitignore` 忽略，不要把真实 Key 提交进仓库。
2. 打开 [vercel.com](https://vercel.com)，用 GitHub 登录 → **Add New → Project** → 选择该仓库 → Framework 自动识别 Next.js → 直接 **Deploy**。
3. 部署后进 **Project → Settings → Environment Variables**，添加 `AI_API_KEY`、`AI_BASE_URL`、`AI_MODEL`（及可选的 `DEEPGRAM_API_KEY`），然后 **Deployments → Redeploy** 使变量生效。
4. 打开分配的 `*.vercel.app` 域名验证；手机浏览器打开后用「添加到主屏幕」即可当 App 用。

不用 GitHub 也可：本地安装 Vercel CLI 后在目录里运行 `vercel` 按提示部署。

## 部署到 Cloudflare（Workers & Pages，OpenNext）

> 为什么不是 Pages 静态部署：本应用有 API 路由和服务端逻辑，Cloudflare 当前推荐全栈 Next.js 用 OpenNext 适配器部署到 Workers（仪表盘入口仍叫 Workers & Pages，Git 自动部署用 Workers Builds）；`@cloudflare/next-on-pages` 已弃用并归档。仓库已含 `wrangler.jsonc`（`nodejs_compat` + `global_fetch_strictly_public`、assets 绑定、自引用服务绑定）与 `open-next.config.ts`。本应用无 ISR、无 `next/image` 优化，暂不需要 R2 增量缓存和 Images 绑定。

### 方式一：连接 GitHub 自动部署（推荐）

1. Cloudflare 仪表盘 → **Workers & Pages** → **Create application** → 选择连接 Git 仓库（Workers Builds），授权并选择 `ai-viral-content-assistant` 仓库。
2. 构建设置填：
   - **Build command**：`npx opennextjs-cloudflare build`（或 `npm run cf:build`）
   - **Deploy command**：`npx opennextjs-cloudflare deploy`（或 `npm run cf:deploy`，注意它会再构建一次；用前者即可）
   - **Root directory**：`/`（仓库根目录）
   - 没有单独的 Output directory 要填：产物在 `.open-next/`（`worker.js` + `assets/`），由 `wrangler.jsonc` 声明，部署命令自动上传。
   - Worker 名称须与 `wrangler.jsonc` 的 `name` 一致（`ai-viral-content-assistant`），自引用服务绑定同名。
3. 环境变量：在该 Worker 的 **Settings → Variables and Secrets** 添加（密钥类选 Secret）。构建期变量（`NEXT_PUBLIC_*`）要在 Workers Builds 的构建环境变量里也填一份，因为它们在构建时注入前端。
4. 保存并触发部署；成功后得到 `*.workers.dev` 地址。之后每次推送 GitHub 主分支自动重新部署。

### 方式二：本地命令行部署

```bash
npm install
npx wrangler login   # 浏览器里登录你自己的 Cloudflare 账号
npm run cf:deploy    # 构建 OpenNext 产物并部署
```

本地预览生产产物：`npm run cf:preview`（或构建后 `npx wrangler dev`）。

### Cloudflare 环境变量与额度后端（重要）

- 必填：`AI_API_KEY`、`AI_MODEL`（可选 `AI_BASE_URL`、`DEEPGRAM_API_KEY`）。
- 多用户内测：`NEXT_PUBLIC_SUPABASE_URL`、`NEXT_PUBLIC_SUPABASE_ANON_KEY`（构建期 + 运行期都要有），并在 Supabase 执行迁移 0001+0002、把本站域名加入 Redirect URLs。
- 额度后端严格模式在 Cloudflare 同样生效：正式环境 `QUOTA_BACKEND=auto` 且未配持久化后端时，消耗资源的接口会 fail-closed 返回 503（status 显示 `backendOk=false`），这是预期保护不是故障。内测请二选一：
  - `QUOTA_BACKEND=upstash` + `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`（匿名也可用，推荐先行）；或
  - `QUOTA_BACKEND=supabase`（已执行迁移 0002、用户登录后按账号计数）。
  - 仅自己演示可显式 `QUOTA_BACKEND=memory`，多实例计数不一致，风险自担。
- 未配 Supabase 时记录存进程内存，Worker 重启/换实例即丢，仅供演示；正式内测必须配 Supabase。
- 部署后打开 `/api/status` 确认 `quota.backend` 为预期后端且 `quota.backendOk=true`。

### 绑定自有域名（Cloudflare）

Worker 的 **Settings → Domains & Routes** → **Add → Custom domain**，输入域名。域名 DNS 在 Cloudflare 时自动配好并签发 HTTPS；域名在其他注册商时按提示把 NS 切到 Cloudflare 或添加记录。绑定后记得把新域名加入 Supabase Redirect URLs。

## 绑定自有域名（Vercel）

1. 在域名注册商处购买域名（如 Cloudflare Registrar、阿里云、Namecheap）。
2. Vercel 项目 **Settings → Domains** → 输入你的域名（如 `viral.example.com` 或根域名）→ 按页面提示到注册商 DNS 添加记录：子域名加 CNAME 指向 `cname.vercel-dns.com`；根域名按提示加 A 记录。
3. 等 DNS 生效（几分钟到几小时），Vercel 自动签发 HTTPS 证书，之后用自己的域名访问即可。

## 数据存储

- 本地：`data/db.json` 持久保存历史/样本池/收藏。
- Vercel 无服务器环境文件系统是临时的，记录写 `/tmp`，重启或扩容会丢失——适合演示，不适合正式运营。
- V2 起已内置可选 Supabase 集成（见下方「启用 Supabase 多用户」）：配置后记录走 Postgres + RLS 按账号隔离；未配置时才是上面的本地 JSON 单用户模式。

## 成本说明

- **托管**：Vercel 免费档（Hobby）对个人项目通常够用；流量大或商用再升级 Pro（约 20 美元/月起，以官网为准）。
- **域名**：约 10–15 美元/年（.com），各注册商不同。
- **AI API**：按 token 量计费。一次完整工作流约 3–4 次模型调用，用 `gpt-4o-mini` / `deepseek-chat` 这类低价模型单次通常几分钱人民币量级；具体以服务商定价为准，建议在服务商后台设消费上限。
- **Deepgram**：转写按音频分钟计费（nova-3），新账号通常有免费额度；用用户自己的 Key 时费用由用户承担。
- **Keenable / EasyKOL 导入**：Keenable 公开端点免费（限速）；EasyKOL 导入不需要付费，深度数据取决于你的 EasyKOL 会员。

## 安全说明

- 所有密钥只放环境变量或用户浏览器本地，代码里没有任何真实密钥。
- 公开部署时若填了 `DEEPGRAM_API_KEY` 或 AI Key，访客调用会消耗你的额度；建议设消费上限，必要时在前面加登录/限流（后续迭代）。
- 达人商务邮箱等个人信息请勿公开抓取滥用；本工具只解析用户自己导入的数据。

## 目录结构

```
app/
  page.js                 前端单页（工作流/分析/样本池/历史/设置）
  layout.js, globals.css  布局与样式（移动端适配）
  api/
    status/               工具就绪状态
    hot-research/         第1步 Keenable 热点研究 + AI 总结
    creators/import/      第2步 EasyKOL 表格导入解析
    creators/search/      第2步降级 Keenable 达人初筛
    transcribe/           第3步 Deepgram 转写（URL/上传）
    breakdown/            第3步 AI 拆解
    synthesis/            第4步 综合选题文案
    analyze/              关键词分析
    quick/                快捷创作模式（一页生成选题+脚本）
    records/              历史/样本池/收藏 CRUD
lib/
  keenable.js             Keenable 公开 MCP 客户端
  ai.js                   OpenAI 兼容 AI 调用（环境变量配置）
  parse.js                达人表格解析（万/M/% 等单位）
  store.js                JSON 文件存储（可换云数据库）
public/
  manifest.webmanifest    PWA 清单
  sw.js                   Service Worker（API 不缓存）
  icons/                  主屏幕图标
```

## V2 更新（安全内测版）

针对外部评审指出的 P0/P1 问题，V2 做了以下改造（四步工作流保留不变）：

- **可选 Supabase 多用户**：配置后启用邮箱魔法链接登录 + Postgres 持久化 + RLS 数据隔离；未配置时本地单用户模式，界面顶部有明确标注，不适合公开多用户。
- **API 限流与额度**：昂贵接口（热点/分析/拆解/选题/转写）默认每分钟 20 次、每人每天 50 次（IP 或登录用户维度），超限返回 429 并说明原因；非法请求不扣额度。内存实现单实例有效，多实例请换 Redis/Upstash（改 `lib/ratelimit.js` 的 Map 读写即可）。
- **输入校验**：样本池负数/小数/超长、超长关键词、非 https 音频链接、超大请求体等全部拦截并返回明确错误；音频上传上限 4MB（Vercel 请求体上限 4.5MB），超限提示改用直链。
- **证据链与来源标注**：全站数据分三类标注——第三方数据（Keenable/Deepgram，附原始链接、发布日期、采集时间）、用户导入（EasyKOL 表格、样本池）、AI 推断（维度评估、选题文案）。导出的 Markdown 报告含证据来源清单。EasyKOL 互动率保留原始区间（如 15%–24%），不压成单数字。
- **可解释多维评分**：选题评分改为五维模型（话题趋势 30 / 用户需求 25 / 竞争机会 20 / 账号匹配度 15 / 制作可行性 10，权重可调、自动归一化）。AI 只给各维原始评估与依据，综合分由公式计算并展示每维贡献；缺维时明示并按已有维度归一化。
- **样本池闭环**：样本池参与第 4 步账号匹配度（样本 ≥3 条时与 AI 评估各占一半）与选题排序；录入发布表现和推荐预测分后，可回看推荐 vs 实际偏差。
- **真实连通性检查**：工具状态对 Keenable 做真实探活（缓存 60 秒），不可达如实显示。
- **防串赛道**：更换关键词/平台自动清空上一赛道的下游结果。
- **端到端测试**：`npm run build && npm test`，自起服务实测校验、导入、区间保留、诚实降级、上传限制、真实搜索证据链、限流额度、记录增删（32 项）。离线环境可用 `SKIP_NETWORK=1 npm test` 跳过真实搜索用例。

### 启用 Supabase 多用户（内测前必做）

1. 在 [supabase.com](https://supabase.com) 建项目（免费档即可）。
2. 控制台 **SQL Editor** 执行 `supabase/migrations/0001_init.sql`（建 `records`/`usage_events` 表并启用 RLS）。
3. 控制台 **Authentication → URL Configuration** 把本站域名（如 `https://你的域名` 和本地 `http://localhost:3000`）加入 Redirect URLs，否则魔法链接跳不回来。
4. **Settings → API** 复制 Project URL 与 anon public key，填入部署环境变量 `NEXT_PUBLIC_SUPABASE_URL`、`NEXT_PUBLIC_SUPABASE_ANON_KEY`，重新部署。
5. 打开站点「设置」页，用邮箱收魔法链接登录；登录后历史/样本池/收藏按账号隔离，未登录不能读写记录（`SUPABASE_REQUIRE_AUTH=0` 可放宽，不推荐公开站）。

注意：anon key 是公开密钥，可以暴露在前端，数据安全靠 RLS；**不要**把 service_role key 填进任何环境变量或代码。

### 内测前检查清单

- [ ] Supabase 已配置、迁移 SQL 已执行、Redirect URLs 已加本站域名
- [ ] 用两个不同邮箱登录验证隔离：运行 `scripts/verify-supabase-isolation.mjs`（见 V2.1 说明），A 的记录 B 看不到、删不掉，无 token 调昂贵接口 401
- [ ] `AI_API_KEY` 已设消费上限；`QUOTA_DAILY_EXPENSIVE` 按预算调好
- [ ] 决定 Deepgram 策略：用户自填 Key（推荐）或服务端共用并设上限
- [ ] `npm run build && npm test` 全绿
- [ ] 隐私说明：告知用户上传音视频与达人数据的用途；达人联系方式不公开
- [ ] 支付/会员：V2 未做，先验证留存与付费意愿再开发


## V2.1 更新（内测前修复）

针对 V2 验收指出的四个关键问题：

- **付费 API 强制身份认证**：配置 Supabase 后，AI 分析、热点研究、转写、拆解、选题生成、达人初筛、快捷创作等消耗资源的接口未登录一律返回 401，匿名用户无法消耗你的 API 额度。`REQUIRE_AUTH=1` 可无条件强制（未配 Supabase 时等于先锁站，配好登录再开放）；`REQUIRE_AUTH=0` 放宽（本地单用户/演示，公开站不推荐）；本地单用户未配置模式保持可用，界面与 `/api/status` 明确标注当前认证状态。
- **跨实例持久化限流与额度**：`QUOTA_BACKEND=auto` 时优先 Upstash Redis（Lua 脚本原子 INCR+EXPIRE），其次 Supabase 数据库计数（迁移 `0002_usage_counters.sql` 的 `consume_usage()`：`INSERT ... ON CONFLICT DO UPDATE` 原子递增，行级锁串行化并发，只有计数 ≤ 上限的请求放行，防并发超扣；函数校验计数键前缀为 `auth.uid()`，无法刷别人额度），都未配置回退内存并在界面/status 明确标注多实例不一致。持久化后端故障时昂贵接口 fail-closed 返回 503 并说明配置问题，不静默放行；临时回退设 `QUOTA_BACKEND=memory`。
- **评分模型缺失值修复**：维度得分为 `null` 时此前被 `Number(null)===0` 误转 0 分（仅趋势 90、需求 null 时综合分错误降为 49.1），现按缺失处理：综合分按已评估维度权重重新归一化，界面与导出明示缺维与覆盖权重；真实 0 分仍参与计算。新增评分单元测试 `tests/scoring.test.mjs`（11 项，含 GPT 复现案例），已纳入 `npm test`。
- **状态清理防串数据**：切换关键词/平台清空热点、达人（含导入表格）、转写、拆解、选题、分析与快捷结果；退出登录清空全部本地状态、记录缓存、Service Worker 缓存与本机保存的 Deepgram Key；切换账号登录时先清上一账号残留。
- **快捷创作模式**：新增默认页签，输入关键词一页完成自动热点研究 → 推荐选题（可解释评分）→ 创作脚本，复用专业模式的搜索、评分、样本池与来源标注；专业分析四步模式完整保留。
- **双账号隔离验证脚本**：`scripts/verify-supabase-isolation.mjs`。本站不接入个人账户、不代注册，真实隔离需你用自己的 Supabase 项目和两个测试账号运行：两邮箱分别登录后从浏览器控制台取 `localStorage.getItem("sb_access_token")`，运行 `APP_BASE_URL=https://你的域名 TOKEN_A=... TOKEN_B=... node scripts/verify-supabase-isolation.mjs`，脚本验证无 token 401、A 写 B 不可见、B 删不掉 A、并清理测试数据。未提供 token 时只做逻辑自检并明确提示尚未真实验证。

### V2.1 内测前检查清单（增补）

- [ ] Supabase 依次执行 `0001_init.sql` 与 `0002_usage_counters.sql`
- [ ] `REQUIRE_AUTH` 保持强制（不填或填 1，不要填 0）；无 token 调用昂贵接口实测 401
- [ ] 额度后端已持久化：Upstash 已配置，或 Supabase 计数已启用（status 里 `quota.backend` 不是 memory）
- [ ] 双账号隔离脚本实测通过
- [ ] `npm run build && npm test` 全绿（评分单元测试 + 端到端，含强制认证实例）

## V2.1.1 更新（内测前小修）

GPT 验收 V2.1（8.5/10）后留下的四个小问题，本版逐个处理，不做大功能、不做支付：

- **请求竞态修复**：分析过程中切换关键词/平台时，旧请求被 AbortController 取消，且回写前校验请求序号 + 关键词/平台快照，旧结果回来直接丢弃，不会覆盖新界面。服务端同步把客户端取消信号透传给 Keenable / AI / Deepgram 上游请求，停止继续消耗额度（已开始的 Deepgram 转写计费以其规则为准）；取消返回 499 而非服务器错误。
- **额度后端严格模式**：显式 `QUOTA_BACKEND=upstash` 或 `supabase` 但缺配置（或 supabase 未登录无法按用户计数）时，绝不静默回退内存——昂贵接口 fail-closed 返回 503 并说明缺什么，`/api/status` 与界面横幅醒目显示「指定后端 / 实际未启用 / 错误原因」，额度数字显示为 null 不假装正常。`auto` 在正式环境（生产部署、已配 Supabase 或 `REQUIRE_AUTH=1`）无持久化后端时同样 fail-closed；仅本地开发 auto 回退内存并标注。只有显式 `QUOTA_BACKEND=memory` 才允许正式环境内存计数。部署后务必打开 status 确认 `quota.backend` 是你预期的后端、`quota.backendOk=true`。
- **评分覆盖率校正排序**：综合分仍按已评估维度归一化（缺维不按 0 分），但跨选题排序改用排序分 `rankScore = 综合分 × √(覆盖权重/100)`。只评估一个维度（如趋势 90、覆盖 30%）的选题排序分 49.3，不再排到五维齐全的 70 分选题前面；只缺最小权重维（覆盖 90%）降权温和。界面展示覆盖权重、覆盖档位（完整/部分/低覆盖）与排序分；调权重时前端用同一排序函数实时重排。
- **快捷模式一致性**：改为两阶段生成——先生成选题，程序评分排序定稿，再为排序第一的选题单独生成脚本，脚本以 `topicId` 绑定选题且标题由服务端强制回填，不再出现 AI 文案与重排序结果对不上。代价是快捷模式多一次 AI 调用（单次成本约翻倍，仍在低价模型几分钱量级，内测时记录单次成本验证）；第二阶段失败时保留选题并如实标注脚本失败。无 AI Key 时仍只展示真实搜索来源，不假装生成。
- **测试**：新增 `tests/v211.test.mjs`（19 项：覆盖率排序、严格模式解析、取消信号），端到端新增严格模式实例（指定 upstash 缺配置时 status 报错、昂贵接口 503）。`npm run build && npm test` 全跑。

### V2.1.1 内测前检查（增补）

- [ ] 部署后打开 `/api/status`：`quota.backend` 是预期后端（upstash/supabase），`quota.backendOk=true`，不是 memory/misconfigured
- [ ] 若用 `QUOTA_BACKEND=auto` 正式部署，确认已配 Upstash 或 Supabase 计数，否则接口会 fail-closed 503（这是预期行为，不是故障）
- [ ] 快捷模式实测一次：脚本标题与排序第一选题一致；记录单次分析成本（两阶段共两次 AI 调用）
