/**
 * Client-safe pure label constants for the Kitab module (FOLLOWUP115 / FOLLOWUP116).
 *
 * Intentionally has ZERO server imports so `"use client"` components can import
 * these labels without pulling server-only chains (`next/headers`, `next/cache`)
 * into the client bundle.
 */

export const KITAB_INCLUDE_HIFZ_LABEL_BN =
  "হিফজ শিক্ষার্থীদেরও কিতাব তালিকায় দেখান";
