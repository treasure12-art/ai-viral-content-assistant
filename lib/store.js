// 记录存储（历史/样本池/收藏/工作流）。
// - 配置了 Supabase 且用户已登录：走 Postgres + RLS，按账号隔离（多用户内测模式）。
// - 未配置 Supabase：本地 JSON 文件单用户模式，不适合公开多用户（界面与 README 均有标注）。
//   本地：./data/db.json；Vercel 等无服务器环境文件系统临时，写 /tmp，重启会丢。
//   Cloudflare Workers 无可写持久文件系统：文件读写失败时回退进程内存（重启/换实例即丢），
//   仅供未配 Supabase 的演示；正式内测必须配 Supabase。
import fs from "node:fs";
import path from "node:path";
import { supabaseConfigured, supabaseRest } from "./supabase.js";

let memoryDb = null; // Workers 等无文件系统环境的回退

function dbPath() {
  if (process.env.DATA_FILE) return process.env.DATA_FILE;
  if (process.env.VERCEL) return "/tmp/ai-viral-db.json";
  return path.join(process.cwd(), "data", "db.json");
}

function readDb() {
  if (memoryDb) return memoryDb;
  try {
    return JSON.parse(fs.readFileSync(dbPath(), "utf8"));
  } catch {
    return { records: [] };
  }
}

function writeDb(db) {
  try {
    const p = dbPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(db, null, 2));
  } catch {
    memoryDb = db;
  }
}

function useSupabase(identity) {
  return supabaseConfigured() && identity?.mode === "supabase";
}

export async function addRecord(identity, type, payload) {
  if (useSupabase(identity)) {
    const rows = await supabaseRest(identity, "records", {
      method: "POST",
      prefer: "return=representation",
      body: { user_id: identity.userId, type, payload },
    });
    const r = rows?.[0];
    return { id: r.id, type: r.type, payload: r.payload, createdAt: r.created_at };
  }
  const db = readDb();
  const record = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    ownerId: identity?.userId || "local",
    type,
    payload,
    createdAt: new Date().toISOString(),
  };
  db.records.unshift(record);
  db.records = db.records.slice(0, 500);
  writeDb(db);
  return record;
}

export async function listRecords(identity, type) {
  if (useSupabase(identity)) {
    const q = `records?select=id,type,payload,created_at&order=created_at.desc&limit=500${type ? `&type=eq.${encodeURIComponent(type)}` : ""}`;
    const rows = await supabaseRest(identity, q);
    return (rows || []).map((r) => ({ id: r.id, type: r.type, payload: r.payload, createdAt: r.created_at }));
  }
  const db = readDb();
  const owner = identity?.userId || "local";
  return db.records.filter((r) => (r.ownerId || "local") === owner && (!type || r.type === type));
}

export async function deleteRecord(identity, id) {
  if (useSupabase(identity)) {
    await supabaseRest(identity, `records?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
    return;
  }
  const db = readDb();
  const owner = identity?.userId || "local";
  db.records = db.records.filter((r) => !(r.id === id && (r.ownerId || "local") === owner));
  writeDb(db);
}
