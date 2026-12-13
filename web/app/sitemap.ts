import type { MetadataRoute } from "next";
import { SITE } from "@/lib/site";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  // Same form as the home page's canonical (Next.js renders "/" without a trailing slash).
  return [{ url: SITE.url, changeFrequency: "monthly", priority: 1 }];
}
