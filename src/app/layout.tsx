import type { Metadata } from "next";
import { I18nProvider } from "@/components/i18n-provider";
import WriteFab from "@/components/WriteFab";
import { isLoggedIn } from "@/lib/auth";
import { getI18n } from "@/lib/i18n";
import { getSettings } from "@/lib/settings";
import { siteOrigin } from "@/lib/site-url";
import "./globals.css";

/** 站点级元信息全部来自设置，不在代码里写死 */
export async function generateMetadata(): Promise<Metadata> {
  const s = await getSettings();
  const title = s.seoTitle || s.siteName;
  const description = s.seoDescription || s.description;
  const keywords = s.seoKeywords
    ? s.seoKeywords
        .split(/[,，]/)
        .map((word) => word.trim())
        .filter(Boolean)
    : undefined;
  // 站点地址：NEXT_PUBLIC_SITE_URL > ORIGIN > Vercel 提供的域名 > 本地
  // （用 siteOrigin() 统一口径，别在这里另算一套——否则配了 ORIGIN
  //   却没配 NEXT_PUBLIC_SITE_URL 时，canonical 会指向 localhost）
  const siteUrl =
    siteOrigin() !== "http://localhost:3000"
      ? siteOrigin()
      : process.env.VERCEL_URL
        ? `https://${process.env.VERCEL_URL}`
        : "http://localhost:3000";
  // 分享卡片图：设置页填了就用填的，没填用仓库里的渐变彩色图标
  const images = s.ogImage
    ? [s.ogImage]
    : [new URL("/icon-color.png", siteUrl).toString()];
  // 搜索引擎验证：标题由站长自己标记，映射成引擎要求的 meta name 后输出。
  // 标题本身就是标准 meta name（或别的自定义名）时原样输出。
  const engineNames: [RegExp, string][] = [
    [/google|谷歌/i, "google-site-verification"],
    [/baidu|百度/i, "baidu-site-verification"],
    [/bing|必应/i, "msvalidate.01"],
    [/yandex/i, "yandex-verification"],
    [/360|奇虎/i, "360-site-verification"],
    [/sogou|搜狗/i, "sogou-site-verification"],
  ];
  const verification: Record<string, string> = {};
  for (const item of s.searchVerifications) {
    if (!item.title || !item.token) continue;
    const hit = engineNames.find(([re]) => re.test(item.title));
    verification[hit ? hit[1] : item.title] = item.token;
  }

  // 设置页填了就用填的，没填用仓库里的默认图标：
  // 白底黑字做标签栏图标，黑底白字给 iOS，渐变彩色留给分享卡片
  const faviconIsPng = /\.png(\?|$)/i.test(s.favicon);
  const icons = s.favicon
    ? {
        icon: [{ url: s.favicon }],
        // iOS 只认 PNG/JPEG 当主屏图标；其它格式回退到默认的黑底白字
        apple: [
          {
            url: faviconIsPng ? s.favicon : "/apple-touch-icon.png",
            sizes: "180x180",
          },
        ],
      }
    : {
        icon: [
          { url: "/favicon.ico", sizes: "16x16 24x24 32x32 48x48 64x64 128x128 256x256" },
          { url: "/icon.svg", type: "image/svg+xml" },
        ],
        apple: [{ url: "/apple-touch-icon.png", sizes: "180x180" }],
      };

  return {
    metadataBase: new URL(siteUrl),
    // 页面有自己的标题时直接用它，不追加站点名；没设置时才回退到站点名。
    title,
    description,
    keywords,
    other: verification,
    authors: s.author ? [{ name: s.author }] : undefined,
    icons,
    // 首页的规范地址。带着 ?page=2、?tag=xxx 的那些页面由各自的
    // generateMetadata 给出自己的 canonical，避免重复内容分散权重。
    alternates: { canonical: "/" },
    openGraph: {
      title,
      description,
      type: "website",
      url: "/",
      images,
    },
    twitter: {
      card: images ? "summary_large_image" : "summary",
      title,
      description,
      images,
    },
  };
}

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const [loggedIn, i18n, settings] = await Promise.all([
    isLoggedIn(),
    getI18n(),
    getSettings(),
  ]);

  return (
    // 字号走 inline style：SSR 第一帧就带上用户设的值，不用等 CSS/JS 闪一下。
    // css 里的 16px 只是兜底；rem 全相对 html，所以这一处就带动全站等比缩放。
    <html lang={i18n.locale} style={{ fontSize: `${settings.fontSize}px` }}>
      <head>
        {/* 手动外观要在首次绘制前生效，避免深浅色闪一下 */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem('inslog-theme');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t;}catch(e){}})();`,
          }}
        />
      </head>
      <body>
        <I18nProvider dict={i18n.dict}>
          <WriteFab visible={loggedIn} />
          {children}
        </I18nProvider>
      </body>
    </html>
  );
}
