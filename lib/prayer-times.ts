export type PrayerCalculationMethod = "Karachi" | "MWL" | "Egypt";
export type AsrSchool = "Hanafi" | "Shafi";

export interface PrayerTimesConfig {
  districtId: string;
  method: PrayerCalculationMethod;
  asrSchool: AsrSchool;
}

export interface BangladeshDistrict {
  id: string;
  nameBn: string;
  nameEn: string;
  divisionBn: string;
  lat: number;
  lng: number;
}

export type PrayerSlotKey = "fajr" | "sunrise" | "dhuhr" | "asr" | "maghrib" | "isha";

export interface DailyPrayerTimes {
  date: string; // YYYY-MM-DD
  district: BangladeshDistrict;
  method: PrayerCalculationMethod;
  asrSchool: AsrSchool;
  /** Minutes from midnight in Asia/Dhaka (UTC+6) */
  minutes: Record<PrayerSlotKey, number>;
  /** 24-hour "HH:MM" strings in Asia/Dhaka */
  times24: Record<PrayerSlotKey, string>;
}

export interface NextPrayerInfo {
  key: PrayerSlotKey;
  labelBn: string;
  time24: string;
  remainingMinutes: number;
  isTomorrow: boolean;
}

export const PRAYER_TIMES_SETTINGS_NAMESPACE = "prayer_times" as const;
export const PRAYER_TIMES_CONFIG_KEY = "config" as const;
export const DHAKA_TZ_OFFSET_HOURS = 6;

export const DEFAULT_PRAYER_TIMES_CONFIG: PrayerTimesConfig = {
  districtId: "dhaka",
  method: "Karachi",
  asrSchool: "Hanafi",
};

export const PRAYER_SLOT_LABELS_BN: Record<PrayerSlotKey, string> = {
  fajr: "ফজর",
  sunrise: "সূর্যোদয়",
  dhuhr: "যোহর",
  asr: "আসর",
  maghrib: "মাগরিব",
  isha: "এশা",
};

export const PRAYER_METHOD_LABELS_BN: Record<PrayerCalculationMethod, string> = {
  Karachi: "Karachi পদ্ধতি",
  MWL: "MWL পদ্ধতি",
  Egypt: "Egypt পদ্ধতি",
};

export const ASR_SCHOOL_LABELS_BN: Record<AsrSchool, string> = {
  Hanafi: "হানাফি আসর",
  Shafi: "শাফেয়ী আসর",
};

const METHOD_ANGLES: Record<PrayerCalculationMethod, { fajr: number; isha: number }> = {
  Karachi: { fajr: 18, isha: 18 },
  MWL: { fajr: 18, isha: 17 },
  Egypt: { fajr: 19.5, isha: 17.5 },
};

/**
 * Built-in static table of all 64 districts of Bangladesh with coordinates.
 */
export const BANGLADESH_DISTRICTS: ReadonlyArray<BangladeshDistrict> = [
  // Dhaka Division (13)
  { id: "dhaka", nameBn: "ঢাকা", nameEn: "Dhaka", divisionBn: "ঢাকা", lat: 23.8103, lng: 90.4125 },
  { id: "gazipur", nameBn: "গাজীপুর", nameEn: "Gazipur", divisionBn: "ঢাকা", lat: 23.9999, lng: 90.4203 },
  { id: "narayanganj", nameBn: "নারায়ণগঞ্জ", nameEn: "Narayanganj", divisionBn: "ঢাকা", lat: 23.6238, lng: 90.5 },
  { id: "narsingdi", nameBn: "নরসিংদী", nameEn: "Narsingdi", divisionBn: "ঢাকা", lat: 23.9322, lng: 90.7154 },
  { id: "munshiganj", nameBn: "মুন্সীগঞ্জ", nameEn: "Munshiganj", divisionBn: "ঢাকা", lat: 23.5422, lng: 90.5305 },
  { id: "manikganj", nameBn: "মানিকগঞ্জ", nameEn: "Manikganj", divisionBn: "ঢাকা", lat: 23.8617, lng: 90.0003 },
  { id: "tangail", nameBn: "টাঙ্গাইল", nameEn: "Tangail", divisionBn: "ঢাকা", lat: 24.2513, lng: 89.9167 },
  { id: "kishoreganj", nameBn: "কিশোরগঞ্জ", nameEn: "Kishoreganj", divisionBn: "ঢাকা", lat: 24.4449, lng: 90.7766 },
  { id: "faridpur", nameBn: "ফরিদপুর", nameEn: "Faridpur", divisionBn: "ঢাকা", lat: 23.607, lng: 89.8429 },
  { id: "gopalganj", nameBn: "গোপালগঞ্জ", nameEn: "Gopalganj", divisionBn: "ঢাকা", lat: 23.0051, lng: 89.8266 },
  { id: "madaripur", nameBn: "মাদারীপুর", nameEn: "Madaripur", divisionBn: "ঢাকা", lat: 23.1641, lng: 90.1897 },
  { id: "rajbari", nameBn: "রাজবাড়ী", nameEn: "Rajbari", divisionBn: "ঢাকা", lat: 23.7574, lng: 89.6445 },
  { id: "shariatpur", nameBn: "শরীয়তপুর", nameEn: "Shariatpur", divisionBn: "ঢাকা", lat: 23.2423, lng: 90.4348 },

  // Chattogram Division (11)
  { id: "chattogram", nameBn: "চট্টগ্রাম", nameEn: "Chattogram", divisionBn: "চট্টগ্রাম", lat: 22.3569, lng: 91.7832 },
  { id: "coxsbazar", nameBn: "কক্সবাজার", nameEn: "Cox's Bazar", divisionBn: "চট্টগ্রাম", lat: 21.4272, lng: 92.0058 },
  { id: "cumilla", nameBn: "কুমিল্লা", nameEn: "Cumilla", divisionBn: "চট্টগ্রাম", lat: 23.4607, lng: 91.1809 },
  { id: "brahmanbaria", nameBn: "ব্রাহ্মণবাড়িয়া", nameEn: "Brahmanbaria", divisionBn: "চট্টগ্রাম", lat: 23.9571, lng: 91.1119 },
  { id: "chandpur", nameBn: "চাঁদপুর", nameEn: "Chandpur", divisionBn: "চট্টগ্রাম", lat: 23.2333, lng: 90.6713 },
  { id: "noakhali", nameBn: "নোয়াখালী", nameEn: "Noakhali", divisionBn: "চট্টগ্রাম", lat: 22.8724, lng: 91.0973 },
  { id: "feni", nameBn: "ফেনী", nameEn: "Feni", divisionBn: "চট্টগ্রাম", lat: 23.0159, lng: 91.3976 },
  { id: "lakshmipur", nameBn: "লক্ষ্মীপুর", nameEn: "Lakshmipur", divisionBn: "চট্টগ্রাম", lat: 22.9447, lng: 90.8282 },
  { id: "rangamati", nameBn: "রাঙ্গামাটি", nameEn: "Rangamati", divisionBn: "চট্টগ্রাম", lat: 22.7324, lng: 92.2985 },
  { id: "khagrachhari", nameBn: "খাগড়াছড়ি", nameEn: "Khagrachhari", divisionBn: "চট্টগ্রাম", lat: 23.1193, lng: 91.9847 },
  { id: "bandarban", nameBn: "বান্দরবান", nameEn: "Bandarban", divisionBn: "চট্টগ্রাম", lat: 22.1953, lng: 92.2184 },

  // Sylhet Division (4)
  { id: "sylhet", nameBn: "সিলেট", nameEn: "Sylhet", divisionBn: "সিলেট", lat: 24.8949, lng: 91.8687 },
  { id: "moulvibazar", nameBn: "মৌলভীবাজার", nameEn: "Moulvibazar", divisionBn: "সিলেট", lat: 24.4829, lng: 91.7774 },
  { id: "habiganj", nameBn: "হবিগঞ্জ", nameEn: "Habiganj", divisionBn: "সিলেট", lat: 24.3749, lng: 91.4155 },
  { id: "sunamganj", nameBn: "সুনামগঞ্জ", nameEn: "Sunamganj", divisionBn: "সিলেট", lat: 25.0658, lng: 91.395 },

  // Rajshahi Division (8)
  { id: "rajshahi", nameBn: "রাজশাহী", nameEn: "Rajshahi", divisionBn: "রাজশাহী", lat: 24.3745, lng: 88.6042 },
  { id: "bogura", nameBn: "বগুড়া", nameEn: "Bogura", divisionBn: "রাজশাহী", lat: 24.8465, lng: 89.3773 },
  { id: "pabna", nameBn: "পাবনা", nameEn: "Pabna", divisionBn: "রাজশাহী", lat: 24.0064, lng: 89.2372 },
  { id: "sirajganj", nameBn: "সিরাজগঞ্জ", nameEn: "Sirajganj", divisionBn: "রাজশাহী", lat: 24.4534, lng: 89.7007 },
  { id: "natore", nameBn: "নাটোর", nameEn: "Natore", divisionBn: "রাজশাহী", lat: 24.4206, lng: 89.0 },
  { id: "naogaon", nameBn: "নওগাঁ", nameEn: "Naogaon", divisionBn: "রাজশাহী", lat: 24.8118, lng: 88.9466 },
  { id: "chapainawabganj", nameBn: "চাঁপাইনবাবগঞ্জ", nameEn: "Chapainawabganj", divisionBn: "রাজশাহী", lat: 24.5965, lng: 88.2775 },
  { id: "joypurhat", nameBn: "জয়পুরহাট", nameEn: "Joypurhat", divisionBn: "রাজশাহী", lat: 25.0968, lng: 89.0227 },

  // Khulna Division (10)
  { id: "khulna", nameBn: "খুলনা", nameEn: "Khulna", divisionBn: "খুলনা", lat: 22.8456, lng: 89.5403 },
  { id: "jashore", nameBn: "যশোর", nameEn: "Jashore", divisionBn: "খুলনা", lat: 23.1634, lng: 89.2182 },
  { id: "satkhira", nameBn: "সাতক্ষীরা", nameEn: "Satkhira", divisionBn: "খুলনা", lat: 22.7185, lng: 89.0705 },
  { id: "bagerhat", nameBn: "বাগেরহাট", nameEn: "Bagerhat", divisionBn: "খুলনা", lat: 22.6516, lng: 89.7859 },
  { id: "kushtia", nameBn: "কুষ্টিয়া", nameEn: "Kushtia", divisionBn: "খুলনা", lat: 23.9013, lng: 89.1205 },
  { id: "jhenaidah", nameBn: "ঝিনাইদহ", nameEn: "Jhenaidah", divisionBn: "খুলনা", lat: 23.5448, lng: 89.1539 },
  { id: "magura", nameBn: "মাগুরা", nameEn: "Magura", divisionBn: "খুলনা", lat: 23.4873, lng: 89.4199 },
  { id: "narail", nameBn: "নড়াইল", nameEn: "Narail", divisionBn: "খুলনা", lat: 23.1725, lng: 89.5127 },
  { id: "chuadanga", nameBn: "চুয়াডাঙ্গা", nameEn: "Chuadanga", divisionBn: "খুলনা", lat: 23.6402, lng: 88.8418 },
  { id: "meherpur", nameBn: "মেহেরপুর", nameEn: "Meherpur", divisionBn: "খুলনা", lat: 23.7622, lng: 88.6318 },

  // Barishal Division (6)
  { id: "barishal", nameBn: "বরিশাল", nameEn: "Barishal", divisionBn: "বরিশাল", lat: 22.701, lng: 90.3535 },
  { id: "bhola", nameBn: "ভোলা", nameEn: "Bhola", divisionBn: "বরিশাল", lat: 22.6859, lng: 90.6482 },
  { id: "patuakhali", nameBn: "পটুয়াখালী", nameEn: "Patuakhali", divisionBn: "বরিশাল", lat: 22.3596, lng: 90.3299 },
  { id: "pirojpur", nameBn: "পিরোজপুর", nameEn: "Pirojpur", divisionBn: "বরিশাল", lat: 22.5841, lng: 89.972 },
  { id: "jhalokati", nameBn: "ঝালকাঠি", nameEn: "Jhalokati", divisionBn: "বরিশাল", lat: 22.6406, lng: 90.1987 },
  { id: "barguna", nameBn: "বরগুনা", nameEn: "Barguna", divisionBn: "বরিশাল", lat: 22.1592, lng: 90.1256 },

  // Rangpur Division (8)
  { id: "rangpur", nameBn: "রংপুর", nameEn: "Rangpur", divisionBn: "রংপুর", lat: 25.7439, lng: 89.2752 },
  { id: "dinajpur", nameBn: "দিনাজপুর", nameEn: "Dinajpur", divisionBn: "রংপুর", lat: 25.6279, lng: 88.6332 },
  { id: "thakurgaon", nameBn: "ঠাকুরগাঁও", nameEn: "Thakurgaon", divisionBn: "রংপুর", lat: 26.0337, lng: 88.4617 },
  { id: "panchagarh", nameBn: "পঞ্চগড়", nameEn: "Panchagarh", divisionBn: "রংপুর", lat: 26.3411, lng: 88.5542 },
  { id: "nilphamari", nameBn: "নীলফামারী", nameEn: "Nilphamari", divisionBn: "রংপুর", lat: 25.9318, lng: 88.856 },
  { id: "lalmonirhat", nameBn: "লালমনিরহাট", nameEn: "Lalmonirhat", divisionBn: "রংপুর", lat: 25.9923, lng: 89.2847 },
  { id: "kurigram", nameBn: "কুড়িগ্রাম", nameEn: "Kurigram", divisionBn: "রংপুর", lat: 25.8054, lng: 89.6362 },
  { id: "gaibandha", nameBn: "গাইবান্ধা", nameEn: "Gaibandha", divisionBn: "রংপুর", lat: 25.3288, lng: 89.5281 },

  // Mymensingh Division (4)
  { id: "mymensingh", nameBn: "ময়মনসিংহ", nameEn: "Mymensingh", divisionBn: "ময়মনসিংহ", lat: 24.7471, lng: 90.4203 },
  { id: "jamalpur", nameBn: "জামালপুর", nameEn: "Jamalpur", divisionBn: "ময়মনসিংহ", lat: 24.9375, lng: 89.9378 },
  { id: "netrokona", nameBn: "নেত্রকোণা", nameEn: "Netrokona", divisionBn: "ময়মনসিংহ", lat: 24.8835, lng: 90.729 },
  { id: "sherpur", nameBn: "শেরপুর", nameEn: "Sherpur", divisionBn: "ময়মনসিংহ", lat: 25.0205, lng: 90.0153 },
];

export function getDistrictById(id?: string | null): BangladeshDistrict {
  const found = BANGLADESH_DISTRICTS.find((d) => d.id === id);
  return found || BANGLADESH_DISTRICTS[0];
}

export function sanitizePrayerTimesConfig(
  raw?: Partial<PrayerTimesConfig> | null,
): PrayerTimesConfig {
  const district = getDistrictById(raw?.districtId);
  const method: PrayerCalculationMethod =
    raw?.method === "MWL" || raw?.method === "Egypt" || raw?.method === "Karachi"
      ? raw.method
      : DEFAULT_PRAYER_TIMES_CONFIG.method;
  const asrSchool: AsrSchool =
    raw?.asrSchool === "Shafi" || raw?.asrSchool === "Hanafi"
      ? raw.asrSchool
      : DEFAULT_PRAYER_TIMES_CONFIG.asrSchool;
  return {
    districtId: district.id,
    method,
    asrSchool,
  };
}

// --- Solar-position math helpers (degrees) ---
const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;
const dsin = (d: number) => Math.sin(d * D2R);
const dcos = (d: number) => Math.cos(d * D2R);
const dtan = (d: number) => Math.tan(d * D2R);
const darcsin = (x: number) => Math.asin(Math.max(-1, Math.min(1, x))) * R2D;
const darccos = (x: number) => Math.acos(Math.max(-1, Math.min(1, x))) * R2D;
const darctan2 = (y: number, x: number) => Math.atan2(y, x) * R2D;
const darccot = (x: number) => Math.atan(1 / x) * R2D;

function fixAngle(a: number): number {
  const r = a - 360 * Math.floor(a / 360);
  return r < 0 ? r + 360 : r;
}

function fixHour(h: number): number {
  const r = h - 24 * Math.floor(h / 24);
  return r < 0 ? r + 24 : r;
}

function julianDate(year: number, month: number, day: number): number {
  let y = year;
  let m = month;
  if (m <= 2) {
    y -= 1;
    m += 12;
  }
  const A = Math.floor(y / 100);
  const B = 2 - A + Math.floor(A / 4);
  return (
    Math.floor(365.25 * (y + 4716)) +
    Math.floor(30.6001 * (m + 1)) +
    day +
    B -
    1524.5
  );
}

function sunPosition(jd: number): { declination: number; equation: number } {
  const D = jd - 2451545.0;
  const g = fixAngle(357.529 + 0.98560028 * D);
  const q = fixAngle(280.459 + 0.98564736 * D);
  const L = fixAngle(q + 1.915 * dsin(g) + 0.02 * dsin(2 * g));
  const e = 23.439 - 0.00000036 * D;
  const RA = darctan2(dcos(e) * dsin(L), dcos(L)) / 15;
  const equation = q / 15 - fixHour(RA);
  const declination = darcsin(dsin(e) * dsin(L));
  return { declination, equation };
}

function midDay(jDate: number, timeFraction: number): number {
  const eqt = sunPosition(jDate + timeFraction).equation;
  return fixHour(12 - eqt);
}

function sunAngleTime(
  jDate: number,
  angle: number,
  timeFraction: number,
  lat: number,
  direction: "ccw" | "cw",
): number {
  const decl = sunPosition(jDate + timeFraction).declination;
  const noon = midDay(jDate, timeFraction);
  const cosVal = (-dsin(angle) - dsin(decl) * dsin(lat)) / (dcos(decl) * dcos(lat));
  const t = (1 / 15) * darccos(cosVal);
  return noon + (direction === "ccw" ? -t : t);
}

function asrTime(
  jDate: number,
  shadowFactor: number,
  timeFraction: number,
  lat: number,
): number {
  const decl = sunPosition(jDate + timeFraction).declination;
  const angle = -darccot(shadowFactor + dtan(Math.abs(lat - decl)));
  return sunAngleTime(jDate, angle, timeFraction, lat, "cw");
}

function formatMinutes24(totalMinutes: number): string {
  const norm = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const hh = Math.floor(norm / 60);
  const mm = norm % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

/**
 * Calculates daily prayer times (Fajr, Sunrise, Dhuhr, Asr, Maghrib, Isha)
 * for a given date (`YYYY-MM-DD`), district/coordinates, method, and Asr school
 * using the standard PrayTimes solar-position algorithm (Asia/Dhaka UTC+6).
 */
export function calculatePrayerTimesForDate(params: {
  date: string; // YYYY-MM-DD
  config?: Partial<PrayerTimesConfig> | null;
  tzOffsetHours?: number;
}): DailyPrayerTimes {
  const cfg = sanitizePrayerTimesConfig(params.config);
  const district = getDistrictById(cfg.districtId);
  const tz = params.tzOffsetHours ?? DHAKA_TZ_OFFSET_HOURS;

  const match = String(params.date || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  const year = match ? Number(match[1]) : 2026;
  const month = match ? Number(match[2]) : 1;
  const day = match ? Number(match[3]) : 1;

  const jDate = julianDate(year, month, day) - district.lng / (15 * 24);
  const angles = METHOD_ANGLES[cfg.method];
  const asrFactor = cfg.asrSchool === "Hanafi" ? 2 : 1;

  let times = {
    fajr: 5 / 24,
    sunrise: 6 / 24,
    dhuhr: 12 / 24,
    asr: 13 / 24,
    maghrib: 18 / 24,
    isha: 18 / 24,
  };

  // 2 iterations give sub-second convergence
  for (let i = 0; i < 2; i++) {
    const fajr = sunAngleTime(jDate, angles.fajr, times.fajr, district.lat, "ccw");
    const sunrise = sunAngleTime(jDate, 0.833, times.sunrise, district.lat, "ccw");
    const dhuhr = midDay(jDate, times.dhuhr);
    const asr = asrTime(jDate, asrFactor, times.asr, district.lat);
    const maghrib = sunAngleTime(jDate, 0.833, times.maghrib, district.lat, "cw");
    const isha = sunAngleTime(jDate, angles.isha, times.isha, district.lat, "cw");

    times = {
      fajr: fajr / 24,
      sunrise: sunrise / 24,
      dhuhr: dhuhr / 24,
      asr: asr / 24,
      maghrib: maghrib / 24,
      isha: isha / 24,
    };
  }

  const tzAdjust = tz - district.lng / 15;
  const toLocalMinutes = (dayFrac: number) =>
    Math.round(fixHour(dayFrac * 24 + tzAdjust) * 60);

  const minutes: Record<PrayerSlotKey, number> = {
    fajr: toLocalMinutes(times.fajr),
    sunrise: toLocalMinutes(times.sunrise),
    dhuhr: toLocalMinutes(times.dhuhr),
    asr: toLocalMinutes(times.asr),
    maghrib: toLocalMinutes(times.maghrib),
    isha: toLocalMinutes(times.isha),
  };

  const times24: Record<PrayerSlotKey, string> = {
    fajr: formatMinutes24(minutes.fajr),
    sunrise: formatMinutes24(minutes.sunrise),
    dhuhr: formatMinutes24(minutes.dhuhr),
    asr: formatMinutes24(minutes.asr),
    maghrib: formatMinutes24(minutes.maghrib),
    isha: formatMinutes24(minutes.isha),
  };

  return {
    date: `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    district,
    method: cfg.method,
    asrSchool: cfg.asrSchool,
    minutes,
    times24,
  };
}

/**
 * Determines the next prayer/slot and remaining minutes given today's times,
 * tomorrow's Fajr minutes, and the current Dhaka minute-of-day (0..1439).
 */
export function getNextPrayerInfo(
  today: DailyPrayerTimes,
  tomorrowFajrMinutes: number,
  nowDhakaMinutes: number,
): NextPrayerInfo {
  const order: PrayerSlotKey[] = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"];
  for (const key of order) {
    if (today.minutes[key] > nowDhakaMinutes) {
      return {
        key,
        labelBn: PRAYER_SLOT_LABELS_BN[key],
        time24: today.times24[key],
        remainingMinutes: today.minutes[key] - nowDhakaMinutes,
        isTomorrow: false,
      };
    }
  }
  const remaining = Math.max(0, 1440 - nowDhakaMinutes + tomorrowFajrMinutes);
  return {
    key: "fajr",
    labelBn: PRAYER_SLOT_LABELS_BN.fajr,
    time24: formatMinutes24(tomorrowFajrMinutes),
    remainingMinutes: remaining,
    isTomorrow: true,
  };
}

export function addDaysIso(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
