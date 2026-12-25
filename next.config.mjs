import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

// 本地 next dev 时注入 Cloudflare 平台代理（bindings/vars）；生产构建不生效。
initOpenNextCloudflareForDev();

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
};
export default nextConfig;
