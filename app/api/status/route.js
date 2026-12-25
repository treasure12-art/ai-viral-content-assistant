import { NextResponse } from "next/server";
import { aiConfigured } from "@/lib/ai";
import { keenablePing } from "@/lib/keenable";
import { supabaseConfigured, supabasePublicConfig, authRequired, authModeNote, resolveIdentity } from "@/lib/supabase";
import { rateLimitConfig, quotaSnapshot, clientIp } from "@/lib/ratelimit";
import { SOURCE_TYPES } from "@/lib/provenance";

export const dynamic = "force-dynamic";
// OpenNext Cloudflare 使用 Node.js runtime（nodejs_compat），不要改成 edge。
export const runtime = "nodejs";

// 工具状态：Keenable 做真实探活（缓存 60 秒），不可达如实显示，不假装就绪。
export async function GET(req) {
  const ping = await keenablePing();
  let identity = { mode: "local", email: null };
  try { identity = await resolveIdentity(req); } catch { identity = { mode: "anonymous", email: null }; }
  const identityKey = identity.userId || `ip:${clientIp(req)}`;
  return NextResponse.json({
    ok: true,
    version: "2.1.1",
    mode: supabaseConfigured() ? "multi-user" : "local-single-user",
    modeNote: (supabaseConfigured()
      ? "已启用 Supabase 多用户模式：登录后历史/样本池/收藏按账号隔离（RLS）。"
      : "本地单用户模式：数据存本机 JSON 文件，不适合公开多用户；配置 Supabase 后启用登录与数据隔离。") + authModeNote(),
    auth: {
      required: authRequired(),
      supabase: supabasePublicConfig(), // 仅公开 anon 配置，供前端魔法链接登录
      user: identity.mode === "supabase" ? { email: identity.email } : null,
    },
    quota: await quotaSnapshot({ identity, identityKey }),
    rateLimits: rateLimitConfig(),
    sourceTypes: SOURCE_TYPES,
    tools: {
      keenable: {
        ready: ping.reachable,
        checkedAt: ping.checkedAt,
        note: ping.reachable
          ? `公开端点可达（探活 ${ping.latencyMs}ms），免密钥，有速率限制`
          : `公开端点当前不可达：${ping.error}。热点研究与达人初筛暂时无法使用`,
      },
      easykol: { ready: true, note: "导入模式：粘贴表格或上传 CSV；未导入时降级 Keenable 初筛" },
      deepgram: {
        ready: Boolean(process.env.DEEPGRAM_API_KEY),
        note: process.env.DEEPGRAM_API_KEY
          ? "服务端已配置 Key（共用额度，按分钟计费）"
          : "服务端未配置 Key，用户可在设置里填自己的 Key（只存浏览器本地）或粘贴转写文本",
      },
      ai: {
        ready: aiConfigured(),
        note: aiConfigured()
          ? `已配置模型 ${process.env.AI_MODEL}`
          : "未配置：设置 AI_API_KEY / AI_BASE_URL / AI_MODEL 后才能生成分析",
      },
    },
  });
}
