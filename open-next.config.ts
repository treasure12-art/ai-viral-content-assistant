// OpenNext Cloudflare 适配器配置。
// 本应用无 ISR，暂不启用 R2 增量缓存；将来启用 ISR 时再按
// https://opennext.js.org/cloudflare/caching 配置 r2IncrementalCache 并在
// wrangler.jsonc 增加 NEXT_INC_CACHE_R2_BUCKET 绑定。
import { defineCloudflareConfig } from "@opennextjs/cloudflare";

export default defineCloudflareConfig();
