// EasyKOL 达人表格解析：支持粘贴的 TSV（从网页复制）与 CSV/TSV 文件文本。
function splitRow(line, delim) {
  const cells = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuote) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQuote = false;
      else cur += ch;
    } else if (ch === '"') inQuote = true;
    else if (ch === delim) { cells.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

// "7.16万" -> 71600, "1.9M" -> 1900000, "15%" -> 15, "4,800" -> 4800
export function parseNumber(v) {
  if (v == null) return null;
  const s = String(v).replace(/,/g, "").trim();
  const m = s.match(/(-?[\d.]+)\s*(万|亿|k|K|m|M|%)?/);
  if (!m) return null;
  let n = parseFloat(m[1]);
  const unit = m[2];
  if (unit === "万") n *= 1e4;
  else if (unit === "亿") n *= 1e8;
  else if (unit === "k" || unit === "K") n *= 1e3;
  else if (unit === "m" || unit === "M") n *= 1e6;
  return Math.round(n * 100) / 100;
}

const HEADER_MAP = [
  ["name", /昵称|达人|名称|name|creator|账号/i],
  ["platform", /平台|platform/i],
  ["followers", /粉丝|followers|fans/i],
  ["views", /播放|views|plays/i],
  ["engagementRate", /互动|engagement|\ber\b/i],
  ["positioning", /定位|简介|标签|positioning|bio/i],
  ["url", /主页|链接|url|link/i],
];

export function parseCreators(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const delim = lines[0].includes("\t") ? "\t" : ",";
  const rows = lines.map((l) => splitRow(l, delim));
  let colMap = null;
  let start = 0;
  const header = rows[0];
  const mapped = {};
  header.forEach((h, i) => {
    for (const [field, re] of HEADER_MAP) {
      if (re.test(h) && mapped[field] === undefined) mapped[field] = i;
    }
  });
  if (mapped.name !== undefined) {
    colMap = mapped;
    start = 1;
  } else {
    // 无表头时按默认列序：昵称 平台 粉丝 播放 互动 定位 链接
    colMap = { name: 0, platform: 1, followers: 2, views: 3, engagementRate: 4, positioning: 5, url: 6 };
  }
  const items = [];
  for (const row of rows.slice(start)) {
    const name = row[colMap.name];
    if (!name) continue;
    const urlCell = colMap.url !== undefined ? row[colMap.url] || "" : "";
    const url = urlCell.match(/https?:\/\/\S+/)?.[0] || row.join(" ").match(/https?:\/\/\S+/)?.[0] || "";
    const followers = colMap.followers !== undefined ? parseNumber(row[colMap.followers]) : null;
    const views = colMap.views !== undefined ? parseNumber(row[colMap.views]) : null;
    const rate = colMap.engagementRate !== undefined ? parseRateRange(row[colMap.engagementRate]) : null;
    items.push({
      name: String(name).slice(0, 80),
      platform: colMap.platform !== undefined ? String(row[colMap.platform] || "").slice(0, 40) : "",
      followers: followers !== null && followers < 0 ? null : followers,
      views: views !== null && views < 0 ? null : views,
      engagementRate: rate && !rate.invalid ? rate : null, // 区间对象 {min,max,raw}
      engagementRateRaw: rate?.raw || "",
      positioning: colMap.positioning !== undefined ? String(row[colMap.positioning] || "").slice(0, 200) : "",
      url,
      sourceType: "user_imported",
      _warnings: [
        ...(followers !== null && followers < 0 ? [`${name} 粉丝量为负数，已置空`] : []),
        ...(views !== null && views < 0 ? [`${name} 播放量为负数，已置空`] : []),
        ...(rate?.invalid ? [`${name} 互动率「${rate.raw}」超出 0-100%，已置空`] : []),
      ],
    });
  }
  return items;
}

// 互动率区间解析："15%-24%" -> {min:15,max:24,raw:"15%-24%"}；"15%" -> {min:15,max:15}
// 保留区间原样，不压成单数字，避免误解统计含义。负数/超100 返回 null 并由调用方记 warning。
export function parseRateRange(v) {
  if (v == null || String(v).trim() === "") return null;
  const raw = String(v).trim();
  // 只把数字之间的连字符当区间分隔符，避免把 "15%-24%" 误读为负数；"-5%" 的负号保留
  const normalized = raw.replace(/(\d)%?\s*[-–~—]\s*(?=\d)/g, "$1|");
  const nums = (normalized.match(/-?[\d.]+/g) || []).map(Number).filter((n) => Number.isFinite(n));
  if (!nums.length) return null;
  if (nums.some((n) => n < 0 || n > 100)) return { invalid: true, raw };
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  return { min, max, raw };
}

export function formatRateRange(r) {
  if (!r) return "—";
  if (typeof r === "number") return `${r}%`;
  return r.min === r.max ? `${r.min}%` : `${r.min}%–${r.max}%`;
}
