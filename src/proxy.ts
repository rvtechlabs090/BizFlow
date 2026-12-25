import { NextResponse, type NextRequest } from "next/server";
import { buildSecurityHeaders, generateNonce } from "@/lib/securityHeaders";

/**
 * Security headers ONLY (no auth logic). Next 16 renamed `middleware` to `proxy`; the deprecated
 * `middleware.ts` name is intentionally not used. Setting the CSP on the request too lets Next
 * stamp the nonce on its own scripts, which requires dynamic rendering (the root layout reads cookies).
 */
export function proxy(request: NextRequest) {
  const nonce = generateNonce();
  const headers = buildSecurityHeaders({ nonce, isProd: process.env.NODE_ENV === "production" });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  // Overwritten on every request (never trusted from the client): lets server code build a safe
  // `?next=` return path for unauthenticated deep links.
  requestHeaders.set("x-pathname", `${request.nextUrl.pathname}${request.nextUrl.search}`);
  requestHeaders.set("Content-Security-Policy", headers["Content-Security-Policy"]!);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  for (const [k, v] of Object.entries(headers)) response.headers.set(k, v);
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
