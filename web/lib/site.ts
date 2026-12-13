// Site-wide values. NEXT_PUBLIC_SITE_URL is set in the Cloudflare Pages build settings
// (next.config.ts fails a Cloudflare build without it).
export const SITE = {
  name: "FRAMEUP",
  url: (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, ""),
  title: "무료 AI 동영상·이미지 업스케일러 | FRAMEUP",
  description: "업로드 없이 내 기기에서 바로 처리하는 무료 AI 동영상·이미지 확대와 노이즈 제거. 회원가입 없이 최대 4배까지 확대합니다.",
};
