// 模型返回 JSON 容错解析：修复常见损坏（代码围栏、前后杂文、尾逗号、
// 字符串内未转义换行/控制字符、截断未闭合），修不好返回 null 由调用方重试。
export function parseJsonLoose(content) {
  if (!content || typeof content !== "string") return null;
  let s = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = s.indexOf("{");
  if (start < 0) return null;
  s = s.slice(start);
  const candidates = [s];
  // 去掉尾部杂文：截到最后一个 }
  const last = s.lastIndexOf("}");
  if (last > 0) candidates.push(s.slice(0, last + 1));
  for (const c of candidates) {
    for (const variant of [c, repair(c)]) {
      try { return JSON.parse(variant); } catch {}
    }
  }
  return null;
}

function repair(s) {
  let out = "";
  let inStr = false;
  let esc = false;
  const stack = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) { out += ch; esc = false; continue; }
      if (ch === "\\") { out += ch; esc = true; continue; }
      if (ch === '"') { out += ch; inStr = false; continue; }
      if (ch === "\n") { out += "\\n"; continue; }
      if (ch === "\r") { out += "\\r"; continue; }
      if (ch === "\t") { out += "\\t"; continue; }
      if (ch < " ") continue; // 其他控制字符丢弃
      out += ch;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === "{" || ch === "[") { stack.push(ch === "{" ? "}" : "]"); out += ch; continue; }
    if (ch === "}" || ch === "]") {
      // 尾逗号：闭合前去掉逗号
      out = out.replace(/,\s*$/, "");
      if (stack.length && stack[stack.length - 1] === ch) stack.pop();
      out += ch;
      continue;
    }
    out += ch;
  }
  if (inStr) out += '"';
  out = out.replace(/,\s*$/, "");
  // 截断修复：补齐未闭合括号（若停在冒号后补 null，停在逗号后去逗号）
  if (/:\s*$/.test(out)) out += "null";
  out = out.replace(/,\s*$/, "");
  while (stack.length) out += stack.pop();
  return out;
}
