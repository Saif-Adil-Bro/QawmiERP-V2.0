"use server";

import { revalidatePath } from "next/cache";
import { writeGuard } from "@/lib/action-authorization";
import {
  getStructuredMadrasaSetting,
  saveStructuredMadrasaSetting,
} from "@/lib/structured-config";
import {
  DEFAULT_PRAYER_TIMES_CONFIG,
  PRAYER_TIMES_CONFIG_KEY,
  PRAYER_TIMES_SETTINGS_NAMESPACE,
  sanitizePrayerTimesConfig,
  type AsrSchool,
  type PrayerCalculationMethod,
  type PrayerTimesConfig,
} from "@/lib/prayer-times";

export async function getPrayerTimesConfig(
  madrasaId: string,
): Promise<PrayerTimesConfig> {
  if (!madrasaId) return { ...DEFAULT_PRAYER_TIMES_CONFIG };
  try {
    const res = await getStructuredMadrasaSetting<PrayerTimesConfig>(
      madrasaId,
      PRAYER_TIMES_SETTINGS_NAMESPACE,
      PRAYER_TIMES_CONFIG_KEY,
    );
    if (!res.found || !res.value) {
      return { ...DEFAULT_PRAYER_TIMES_CONFIG };
    }
    return sanitizePrayerTimesConfig(res.value);
  } catch (err) {
    console.error("[getPrayerTimesConfig] failed, using default Dhaka/Karachi/Hanafi:", err);
    return { ...DEFAULT_PRAYER_TIMES_CONFIG };
  }
}

export async function savePrayerTimesConfig(input: {
  districtId: string;
  method: PrayerCalculationMethod;
  asrSchool: AsrSchool;
}): Promise<{ success?: boolean; config?: PrayerTimesConfig; error?: string }> {
  const guard = await writeGuard("generic");
  if (!guard.allowed) return guard.fallback;
  if (!guard.madrasaId) return { error: "প্রতিষ্ঠান পাওয়া যায়নি।" };

  const sanitized = sanitizePrayerTimesConfig(input);
  const saved = await saveStructuredMadrasaSetting(
    guard.madrasaId,
    PRAYER_TIMES_SETTINGS_NAMESPACE,
    PRAYER_TIMES_CONFIG_KEY,
    sanitized,
    guard.userId || null,
  );

  if (!saved.ok) {
    return { error: "নামাজের সময়ের সেটিংস সংরক্ষণ করা যায়নি।" };
  }

  revalidatePath("/dashboard");
  return { success: true, config: sanitized };
}
