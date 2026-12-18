import { getRequestSiteUrl } from "@/lib/siteUrl";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const siteUrl = getRequestSiteUrl(request);

  const body = `User-Agent: *
Allow: /

Sitemap: ${siteUrl}/sitemapgirgit
Sitemap: ${siteUrl}/sitemap.xml
`;

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=300",
    },
  });
}
