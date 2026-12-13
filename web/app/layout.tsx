import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import SiteFooter from "@/components/SiteFooter";
import SiteHeader from "@/components/SiteHeader";
import "./globals.css";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "무료 AI 동영상·이미지 업스케일러 | FRAMEUP",
  description: "업로드 없이 내 기기에서 바로 처리하는 무료 AI 동영상·이미지 확대와 노이즈 제거",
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
