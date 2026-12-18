import { buildSitemapResponse } from "@/lib/siteUrl";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return buildSitemapResponse(request);
}
