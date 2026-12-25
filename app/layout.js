import "./globals.css";

export const metadata = {
  title: "AI爆款内容分析助手",
  description: "热点研究、达人发现、转写拆解、选题生成四步工作流",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, statusBarStyle: "default", title: "爆款助手" },
};

export const viewport = { width: "device-width", initialScale: 1, themeColor: "#111827" };

export default function RootLayout({ children }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
