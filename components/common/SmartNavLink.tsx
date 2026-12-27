"use client";

import type { ComponentProps, FocusEvent, MouseEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { shouldAutoPrefetchRoute } from "@/lib/nav-prefetch";

// Deduplicate hover/focus intent prefetches per session (bounded to avoid unbounded growth)
const warmedIntentHrefs = new Set<string>();
const MAX_WARMED_HREFS = 200;

export type SmartNavLinkProps = Omit<ComponentProps<typeof Link>, "href" | "prefetch"> & {
  href: string;
  /** Override automatic primary-vs-secondary prefetch selection if needed. */
  prefetch?: boolean;
};

/**
 * Navigation `<Link>` wrapper that keeps primary routes auto-prefetched (partial loading boundary)
 * while setting `prefetch={false}` on secondary links and warming them on hover/focus intent.
 */
export default function SmartNavLink({
  href,
  prefetch,
  onMouseEnter,
  onFocus,
  ...rest
}: SmartNavLinkProps) {
  const router = useRouter();
  const isPrimary = shouldAutoPrefetchRoute(href);
  const resolvedPrefetch = prefetch !== undefined ? prefetch : isPrimary ? undefined : false;

  const warmOnIntent = () => {
    if (resolvedPrefetch !== false) return;
    if (!href || !href.startsWith("/") || href.startsWith("//")) return;
    if (warmedIntentHrefs.has(href)) return;
    if (typeof router?.prefetch !== "function") return;

    if (warmedIntentHrefs.size >= MAX_WARMED_HREFS) {
      warmedIntentHrefs.clear();
    }
    warmedIntentHrefs.add(href);
    try {
      router.prefetch(href);
    } catch {
      // Ignore prefetch transport errors
    }
  };

  const handleMouseEnter = (e: MouseEvent<HTMLAnchorElement>) => {
    warmOnIntent();
    onMouseEnter?.(e);
  };

  const handleFocus = (e: FocusEvent<HTMLAnchorElement>) => {
    warmOnIntent();
    onFocus?.(e);
  };

  return (
    <Link
      href={href}
      prefetch={resolvedPrefetch}
      onMouseEnter={handleMouseEnter}
      onFocus={handleFocus}
      {...rest}
    />
  );
}
