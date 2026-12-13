import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import SiteFooter from "@/components/SiteFooter";
import SiteHeader from "@/components/SiteHeader";
import { SITE } from "@/lib/site";
import "./globals.css";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });

// Complete titles on every page (a title template does not apply to the root page).
// public/og.png is rendered from assets/og.svg by scripts/render-og.py.
const OG_IMAGE = { url: "/og.png", width: 1200, height: 630, alt: "FRAMEUP, 흐린 영상을 선명하게 키우는 AI 업스케일러" };

export const metadata: Metadata = {
  metadataBase: new URL(SITE.url),
  title: SITE.title,
  description: SITE.description,
  alternates: { canonical: "/" },
  // public/manifest.json and its icons come from scripts/make-icons.py; app/favicon.ico and app/apple-icon.png too.
  manifest: "/manifest.json",
  openGraph: { type: "website", siteName: SITE.name, locale: "ko_KR", url: "/", title: SITE.title, description: SITE.description, images: [OG_IMAGE] },
  twitter: { card: "summary_large_image", title: SITE.title, description: SITE.description, images: [OG_IMAGE] },
};
export const viewport: Viewport = { themeColor: "#f6f6f7" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ko">
      <body className={`${inter.variable} antialiased`}>
        <SiteHeader />
        <main className="pt-10">{children}</main>
        <SiteFooter />
      </body>
    </html>
  );
}
