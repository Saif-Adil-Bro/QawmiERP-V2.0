import { currentAppSession } from "./lib/current-app-session";
import {
  classifySubdomainHost,
  evaluateSpecialHostRequest,
  evaluateSubdomainRequest,
  extractHostFromHeaders,
  getSubdomainBaseDomain,
  HOST_ROLE_HEADER_NAME,
  isSubdomainTenantGuardedPath,
  PLATFORM_LOGIN_INTERNAL_PATH,
  PLATFORM_NOT_FOUND_INTERNAL_PATH,
  resolveSubdomainPublicRewrite,
  SIGNUP_PORTAL_INTERNAL_PATH,
  SUBDOMAIN_HEADER_NAME,
} from "./lib/subdomain";
import { resolveTenantByWebsiteSlug } from "./lib/public-website-server";
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

/**
 * কোনো path নির্দিষ্ট prefix-এর নিজে অথবা তার child কি না।
 *
 * ⛔ L-1 ফিক্স: আগে পাবলিক রুট বোঝাতে সবখানে `startsWith` ব্যবহার করা হতো — ফলে
 * ভবিষ্যতে `/portal-something` বা `/payroll` নামের রুট যোগ করলেই সেটি চুপচাপ পাবলিক
 * হয়ে যেত (অর্থাৎ বিনা লগইনে অ্যাক্সেসযোগ্য)। এখন `=== prefix` অথবা `prefix + "/"`
 * — অর্থাৎ কেবল রুটটি নিজে বা তার প্রকৃত সাব-রুট পাবলিক।
 */
function isSameOrChildPath(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

const PUBLIC_ROUTE_PREFIXES = [
  "/s",
  "/admission",
  "/verify",
  "/pay",
  "/donate",
  "/portal",
  "/fonts",
  "/login",
  "/signup",
  "/register",
  "/auth",
  SIGNUP_PORTAL_INTERNAL_PATH,
  PLATFORM_LOGIN_INTERNAL_PATH,
  PLATFORM_NOT_FOUND_INTERNAL_PATH,
];

function copySetCookies(from: NextResponse, to: NextResponse): NextResponse {
  const setCookies = from.headers.getSetCookie();
  for (const cookie of setCookies) {
    to.headers.append("set-cookie", cookie);
  }
  return to;
}

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const isApiRoute = isSameOrChildPath(pathname, "/api");

  const baseDomain = getSubdomainBaseDomain();
  const host = extractHostFromHeaders(request.headers);
  const hostInfo = classifySubdomainHost(host, baseDomain);
  const subdomainSlug = hostInfo.role === "tenant" ? hostInfo.slug : null;

  // Forward verified host role, resolved tenant subdomain slug & pathname to downstream Server Components
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(HOST_ROLE_HEADER_NAME, hostInfo.role);
  requestHeaders.set("x-qawmi-pathname", pathname);
  if (subdomainSlug) {
    requestHeaders.set(SUBDOMAIN_HEADER_NAME, subdomainSlug);
  } else {
    requestHeaders.delete(SUBDOMAIN_HEADER_NAME);
  }

  // Dedicated host isolation for `signup.<baseDomain>` and `platform.<baseDomain>` (FOLLOWUP85)
  const specialHostDecision = evaluateSpecialHostRequest({
    host,
    baseDomain,
    pathname,
  });

  if (specialHostDecision.action === "not-found-api") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (specialHostDecision.action === "not-found-page") {
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = specialHostDecision.rewritePath;
    return NextResponse.rewrite(rewriteUrl, {
      request: { headers: requestHeaders },
    });
  }
  if (specialHostDecision.action === "redirect-root") {
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = specialHostDecision.redirectPath;
    redirectUrl.search = "";
    return NextResponse.redirect(redirectUrl);
  }
  if (specialHostDecision.action === "rewrite") {
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = specialHostDecision.rewritePath;
    return NextResponse.rewrite(rewriteUrl, {
      request: { headers: requestHeaders },
    });
  }
  if (specialHostDecision.role === "signup" && specialHostDecision.action === "pass") {
    return NextResponse.next({
      request: { headers: requestHeaders },
    });
  }

  // On a tenant subdomain, rewrite `/` and public-website paths directly to `/s/<slug>...`
  // (never redirect; never touch `/api/*`).
  if (subdomainSlug && !isApiRoute) {
    const publicRewritePath = resolveSubdomainPublicRewrite(pathname, subdomainSlug);
    if (publicRewritePath) {
      const rewriteUrl = request.nextUrl.clone();
      rewriteUrl.pathname = publicRewritePath;
      return NextResponse.rewrite(rewriteUrl, {
        request: { headers: requestHeaders },
      });
    }
  }

  let supabaseResponse = NextResponse.next({
    request: { headers: requestHeaders },
  });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!supabaseUrl || !supabaseKey) {
    // If keys are missing, pass through
    return supabaseResponse;
  }

  // Redirect any legacy /portal/donate links directly to standalone /donate page
  if (isSameOrChildPath(pathname, "/portal/donate")) {
    const url = request.nextUrl.clone();
    url.pathname = "/donate";
    return NextResponse.redirect(url);
  }

  const isAuthRoute =
    isSameOrChildPath(pathname, "/login") ||
    isSameOrChildPath(pathname, "/signup") ||
    isSameOrChildPath(pathname, "/register") ||
    pathname === "/";
  const isPublicRoute = PUBLIC_ROUTE_PREFIXES.some((prefix) =>
    isSameOrChildPath(pathname, prefix)
  );
  const isGuardedSubdomainPage =
    Boolean(subdomainSlug) && !isApiRoute && isSubdomainTenantGuardedPath(pathname);

  // Next.js marks client-side soft-navigations (Link clicks / prefetches that
  // fetch just the RSC payload instead of a full document) with this header.
  //
  // ⛔ HI-7(খ) ফিক্স: আগে ক্লায়েন্ট-নিয়ন্ত্রিত `RSC: 1` হেডার দেখলেই middleware
  // **সব** auth চেক এড়িয়ে যেত — অর্থাৎ `curl -H "RSC: 1" https://app/dashboard`
  // দিয়ে যে কেউ সার্ভার-রেন্ডার করা পেজের পেলোড চেয়ে নিতে পারত। এখন বাইপাস নেই;
  // পারফরম্যান্স সমস্যার (প্রতি ক্লিকে নেটওয়ার্ক round-trip) আসল সমাধান হলো
  // `getClaims()` — যেটি JWT লোকালি ভেরিফাই করে, Supabase সার্ভারে হিট করে না
  // (এই পারফরম্যান্স-সমাধানটিই MD-7 রিপোর্টে প্রস্তাব করা হয়েছিল — এখন বাস্তবায়িত)।
  // লোকাল verification সম্ভব না হলে (symmetric HS256 key) getClaims নিজেই নীরবে
  // নেটওয়ার্ক round-trip করে ফেলে ব্যবহার করে — অর্থাৎ সুরক্ষা কখনো বাদ পড়ে না।
  const isSoftNavigation = request.headers.get("RSC") === "1";

  let user: { id: string; email?: string | null; user_metadata?: any } | null = null;
  let activeAppSession: Awaited<ReturnType<typeof currentAppSession>> = null;

  try {
    const rememberVal = request.cookies.get("qawmi_remember_me")?.value;
    const persistentMaxAge = rememberVal === "0" ? 60 * 60 * 24 * 1 : 60 * 60 * 24 * 365;

    const supabase = createServerClient(supabaseUrl, supabaseKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => {
            request.cookies.set(name, value);
          });
          supabaseResponse = NextResponse.next({
            request: { headers: requestHeaders },
          });
          cookiesToSet.forEach(({ name, value, options }) => {
            supabaseResponse.cookies.set(name, value, {
              ...options,
              path: options?.path ?? "/",
              sameSite: "lax",
              secure: process.env.NODE_ENV === "production",
              maxAge: options?.maxAge ?? persistentMaxAge, // persistent cookie
            });
          });
        },
      },
    });

    if (isSoftNavigation) {
      // লোকাল JWT যাচাই — নেটওয়ার্ক round-trip ছাড়াই (দ্রুত soft navigation)
      const { data: claimsData, error: claimsError } = await supabase.auth.getClaims();
      const claims: any = claimsData?.claims;
      if (!claimsError && claims?.sub) {
        user = {
          id: claims.sub as string,
          email: (claims.email as string) ?? null,
          user_metadata: claims.user_metadata ?? {},
        };
      }
    }

    if (!user) {
      // hard navigation (বা লোকাল claims পাওয়া যায়নি) হলে Supabase সার্ভারের কাছে যাচাই
      const { data, error } = await supabase.auth.getUser();
      user = error ? null : data?.user || null;
    }

    // API routes authenticate their own cookie/Bearer transport. Protected page
    // navigations (including RSC) use the same issuer-bound lookup as the layouts.
    if (user && !isApiRoute && ((!isPublicRoute && !isAuthRoute) || isGuardedSubdomainPage)) {
      activeAppSession = await currentAppSession(supabase);
      if (activeAppSession?.user_id !== user.id) {
        activeAppSession = null;
        if (!isPublicRoute && !isAuthRoute) {
          user = null;
        }
      }
    }
  } catch (error) {
    console.warn("Middleware Supabase auth validation warning:", error);
    user = null;
    activeAppSession = null;
  }

  if (!user && !isAuthRoute && !isApiRoute && !isPublicRoute) {
    const url = request.nextUrl.clone();
    url.pathname = hostInfo.role === "platform" ? "/" : "/login";
    url.search = "";
    const redirectResponse = NextResponse.redirect(url);
    return copySetCookies(supabaseResponse, redirectResponse);
  }

  // On a tenant subdomain, enforce that an authenticated user's session madrasa_id
  // matches the subdomain tenant before serving any dashboard/portal page route.
  if (subdomainSlug && isGuardedSubdomainPage && activeAppSession?.madrasa_id) {
    try {
      const subdomainTenant = await resolveTenantByWebsiteSlug(subdomainSlug);
      const decision = evaluateSubdomainRequest({
        host,
        baseDomain,
        pathname,
        sessionMadrasaId: activeAppSession.madrasa_id,
        subdomainMadrasaId: subdomainTenant?.madrasaId ?? null,
      });

      if (decision.action === "mismatch-block") {
        const rewriteUrl = request.nextUrl.clone();
        rewriteUrl.pathname = decision.rewritePath;
        const rewriteResponse = NextResponse.rewrite(rewriteUrl, {
          request: { headers: requestHeaders },
        });
        return copySetCookies(supabaseResponse, rewriteResponse);
      }
    } catch (err) {
      console.warn("Middleware subdomain tenant resolution warning:", err);
    }
  }

  // Layouts resolve the complete server-owned role set; never send an inactive
  // session away from /login or infer a role from editable Auth metadata here.
  return supabaseResponse;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|sw\\.js$|offline\\.html$|offline-portal\\.js$|offline-hifz\\.js$|hifz\\.css$|fonts/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ttf|woff|woff2|otf|eot)$).*)',
  ],
};
