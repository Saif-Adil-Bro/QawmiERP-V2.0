import { REGISTRATION_PENDING_NOTICE_BN } from "@/lib/platform-admin";

export const REGISTRATION_RETRY_ERROR_BN =
  "নিবন্ধন সম্পন্ন করতে সময় লাগছে বা সংযোগে সমস্যা হয়েছে। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।";

export interface RegistrationActionOutcome {
  success?: boolean;
  pending?: boolean;
  message?: string;
  prefix?: string;
  error?: string;
}

export interface RegistrationRecheckOutcome {
  landed: boolean;
  pending?: boolean;
  message?: string;
}

/**
 * Orchestrates public madrasa self-registration submission with safe timeout
 * handling and post-timeout/network-error verification:
 *   1. Gives the server action a generous window (default 45s) instead of
 *      aborting prematurely at 8s.
 *   2. If a transport error or timeout occurs, runs a server-side re-check for
 *      whether the registration actually landed in the last few minutes; if so,
 *      resolves to the exact pending-approval notice instead of showing a false
 *      failure.
 *   3. Never exposes internal diagnostic strings to public applicants.
 */
export async function submitRegistrationWithRecovery(params: {
  adminEmail: string;
  submitFn: () => Promise<RegistrationActionOutcome>;
  recheckFn: (adminEmail: string) => Promise<RegistrationRecheckOutcome>;
  timeoutMs?: number;
}): Promise<RegistrationActionOutcome> {
  const timeoutMs = params.timeoutMs ?? 45_000;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("REGISTRATION_TIMEOUT")), timeoutMs);
  });

  try {
    const result = await Promise.race([params.submitFn(), timeoutPromise]);
    if (timer) clearTimeout(timer);
    if (result && (result.success || result.error)) {
      return result;
    }
    return { error: REGISTRATION_RETRY_ERROR_BN };
  } catch {
    if (timer) clearTimeout(timer);
    const cleanEmail = String(params.adminEmail || "").trim().toLowerCase();
    if (cleanEmail) {
      try {
        const recheck = await params.recheckFn(cleanEmail);
        if (recheck?.landed) {
          return {
            success: true,
            pending: recheck.pending !== false,
            message: recheck.message || REGISTRATION_PENDING_NOTICE_BN,
          };
        }
      } catch {
        // Fall through to plain Bengali retry error
      }
    }
    return { error: REGISTRATION_RETRY_ERROR_BN };
  }
}
