import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import {
  CLIENT_MAX_RAW_INPUT_BYTES,
  CLIENT_QUALITY_STEPS,
  fitDimensionsWithinBox,
  KB,
  MB,
  normalizeUploadType,
  planClientCompressionPasses,
  planServerReencodeSteps,
  SERVER_MAX_INCOMING_BYTES,
  SVG_REJECT_MESSAGE_BN,
  UPLOAD_LIMITS,
} from "@/lib/upload-limits";
import {
  buildUploadObjectPath,
  checkMadrasaUploadQuota,
  checkUploadRateLimit,
  createAwsSigV4Signature,
  decodeBase64ImagePayload,
  detectImageMagicFormat,
  getR2Config,
  handleServerImageUpload,
  IMMUTABLE_CACHE_CONTROL,
  processAndSanitizeImage,
  resetUploadRateLimitForTests,
  uploadToCloudflareR2,
} from "@/lib/upload-server";

const REPO_ROOT = path.resolve(__dirname, "../..");

beforeEach(() => {
  resetUploadRateLimitForTests();
});

// ============================================================================
// 1. Magic-Byte Format Detection & Base64 Guard
// ============================================================================

describe("Batch 30 — Magic-byte format detection & base64 validation", () => {
  it("detects JPEG, PNG, WebP, GIF, and SVG strictly from leading bytes and rejects fake/script/empty payloads", () => {
    // JPEG
    expect(detectImageMagicFormat(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]))?.format).toBe("jpeg");
    // PNG
    expect(
      detectImageMagicFormat(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))?.format
    ).toBe("png");
    // WebP
    expect(detectImageMagicFormat(Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ", "binary"))?.format).toBe(
      "webp"
    );
    // GIF87a & GIF89a
    expect(detectImageMagicFormat(Buffer.from("GIF87a\x01\x00", "binary"))?.format).toBe("gif");
    expect(detectImageMagicFormat(Buffer.from("GIF89a\x01\x00", "binary"))?.format).toBe("gif");
    // SVG (direct & XML-prefixed & UTF-8 BOM)
    expect(detectImageMagicFormat(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))?.format).toBe(
      "svg"
    );
    expect(
      detectImageMagicFormat(
        Buffer.from('\uFEFF<?xml version="1.0"?><svg><script>alert(1)</script></svg>')
      )?.format
    ).toBe("svg");

    // Non-image / dangerous / empty -> null
    expect(detectImageMagicFormat(Buffer.from("<!DOCTYPE html><script>alert(1)</script>"))).toBeNull();
    expect(detectImageMagicFormat(Buffer.from("PK\x03\x04\x14\x00\x00\x00", "binary"))).toBeNull();
    expect(detectImageMagicFormat(Buffer.from("%PDF-1.7\n"))).toBeNull();
    expect(detectImageMagicFormat(Buffer.alloc(0))).toBeNull();
    expect(detectImageMagicFormat(Buffer.from([0x01, 0x02]))).toBeNull();
  });

  it("rejects SVG and oversized (>8MB) payloads on base64 decode path before processing", () => {
    const svgB64 = `data:image/svg+xml;base64,${Buffer.from("<svg></svg>").toString("base64")}`;
    const svgRes = decodeBase64ImagePayload(svgB64);
    expect(svgRes.ok).toBe(false);
    if (!svgRes.ok) {
      expect(svgRes.status).toBe(415);
      expect(svgRes.error).toBe(SVG_REJECT_MESSAGE_BN);
    }

    // Oversized base64 (> 8 MB) rejected upfront with 413
    const hugeBase64 = "A".repeat(Math.ceil(((SERVER_MAX_INCOMING_BYTES + 1024) * 4) / 3));
    const hugeRes = decodeBase64ImagePayload(hugeBase64);
    expect(hugeRes.ok).toBe(false);
    if (!hugeRes.ok) {
      expect(hugeRes.status).toBe(413);
    }
  });
});

// ============================================================================
// 2. Upload Type Limits & Target-Size Compression Planners
// ============================================================================

describe("Batch 30 — Upload type limits & target-size loop planning", () => {
  it("enforces exact spec byte & dimension caps per type", () => {
    expect(UPLOAD_LIMITS.logo.maxBytes).toBe(500 * KB);
    expect(UPLOAD_LIMITS.logo.maxWidth).toBe(1024);
    expect(UPLOAD_LIMITS.logo.preserveAlpha).toBe(true);

    expect(UPLOAD_LIMITS.signature.maxBytes).toBe(200 * KB);
    expect(UPLOAD_LIMITS.signature.maxWidth).toBe(800);
    expect(UPLOAD_LIMITS.signature.maxHeight).toBe(400);
    expect(UPLOAD_LIMITS.signature.preserveAlpha).toBe(true);

    expect(UPLOAD_LIMITS.profile.maxBytes).toBe(300 * KB);
    expect(UPLOAD_LIMITS.profile.maxWidth).toBe(800);
    expect(UPLOAD_LIMITS.profile.minDimension).toBe(320);
    expect(UPLOAD_LIMITS.profile.preserveAlpha).toBe(false);

    expect(UPLOAD_LIMITS.general.maxBytes).toBe(400 * KB);
    expect(UPLOAD_LIMITS.general.maxWidth).toBe(1600);
    expect(UPLOAD_LIMITS.general.preserveAlpha).toBe(false);

    expect(CLIENT_MAX_RAW_INPUT_BYTES).toBe(25 * MB);
    expect(SERVER_MAX_INCOMING_BYTES).toBe(8 * MB);
    expect(normalizeUploadType("PROFILE")).toBe("profile");
    expect(normalizeUploadType("unknown")).toBe("general");
  });

  it("plans client 4-pass 0.8x dimension shrink with quality ladder [0.85..0.46] and respects 320px profile floor", () => {
    // 4000x3000 camera photo -> profile capped at 800x600 without enlargement
    expect(fitDimensionsWithinBox(4000, 3000, 800, 800)).toEqual({ width: 800, height: 600 });
    // Small 200x150 image is NEVER enlarged
    expect(fitDimensionsWithinBox(200, 150, 800, 800)).toEqual({ width: 200, height: 150 });

    const profilePasses = planClientCompressionPasses(4000, 3000, "profile");
    expect(profilePasses).toHaveLength(4);
    expect(profilePasses[0]).toEqual({
      pass: 0,
      width: 800,
      height: 600,
      qualities: CLIENT_QUALITY_STEPS,
    });
    expect(profilePasses[1].width).toBe(640);
    expect(profilePasses[2].width).toBe(512);
    expect(profilePasses[3].width).toBe(410);
    expect(profilePasses.every((p) => p.width >= 320)).toBe(true);

    // Small 360x360 profile photo stops shrinking cleanly at 320px floor (no duplicate passes)
    const smallProfilePasses = planClientCompressionPasses(360, 360, "profile");
    expect(smallProfilePasses[0].width).toBe(360);
    expect(smallProfilePasses[1].width).toBe(320);
    expect(smallProfilePasses).toHaveLength(2);

    // Server re-encode has exactly 3 steps
    const serverSteps = planServerReencodeSteps(2400, 1800, "general");
    expect(serverSteps).toHaveLength(3);
    expect(serverSteps.map((s) => s.quality)).toEqual([82, 68, 54]);
    expect(serverSteps[0].width).toBe(1600);
    expect(serverSteps[1].width).toBe(1280);
    expect(serverSteps[2].width).toBe(1024);
  });
});

// ============================================================================
// 3. Real Sharp Re-Encode, EXIF Stripping & Logo Circle Mask
// ============================================================================

describe("Batch 30 — Server sharp re-encode, EXIF strip & logo circular mask", () => {
  it("strips EXIF/GPS metadata on profile upload and compresses within 300KB WebP", async () => {
    const jpegWithExif = await sharp({
      create: { width: 1200, height: 900, channels: 3, background: { r: 24, g: 112, b: 84 } },
    })
      .withExif({
        IFD0: { Make: "TestCam", Model: "SecretGPSModel", ImageDescription: "PrivateLocation" },
      })
      .jpeg({ quality: 92 })
      .toBuffer();

    const preMeta = await sharp(jpegWithExif).metadata();
    expect(preMeta.exif).toBeDefined();

    const res = await processAndSanitizeImage(jpegWithExif, "profile");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.mimeType).toBe("image/webp");
      expect(res.ext).toBe("webp");
      expect(res.bytes).toBeLessThanOrEqual(UPLOAD_LIMITS.profile.maxBytes);
      expect(res.width).toBeLessThanOrEqual(800);
      expect(res.height).toBeLessThanOrEqual(800);

      const postMeta = await sharp(res.buffer).metadata();
      expect(postMeta.format).toBe("webp");
      expect(postMeta.exif).toBeUndefined();
    }
  });

  it("preserves logo trim + circular alpha mask while guaranteeing output <= 500KB", async () => {
    const logoPng = await sharp({
      create: { width: 600, height: 600, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } },
    })
      .composite([
        {
          input: Buffer.from(
            '<svg width="400" height="400" xmlns="http://www.w3.org/2000/svg"><rect x="40" y="40" width="320" height="320" rx="40" fill="#047857"/></svg>'
          ),
          gravity: "center",
        },
      ])
      .png()
      .toBuffer();

    const res = await processAndSanitizeImage(logoPng, "logo");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.bytes).toBeLessThanOrEqual(UPLOAD_LIMITS.logo.maxBytes);
      expect(res.width).toBe(res.height); // square circular seal
      const outMeta = await sharp(res.buffer).metadata();
      expect(outMeta.hasAlpha).toBe(true);
    }
  });

  it("rejects spoofed script files (415), SVG files (415), and corrupted image bytes (422)", async () => {
    const fakeScript = Buffer.from("<script>alert('xss')</script>");
    const scriptRes = await processAndSanitizeImage(fakeScript, "profile");
    expect(scriptRes.ok).toBe(false);
    if (!scriptRes.ok) expect(scriptRes.status).toBe(415);

    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>');
    const svgRes = await processAndSanitizeImage(svgBuf, "logo");
    expect(svgRes.ok).toBe(false);
    if (!svgRes.ok) {
      expect(svgRes.status).toBe(415);
      expect(svgRes.error).toBe(SVG_REJECT_MESSAGE_BN);
    }

    const corruptJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xde, 0xad, 0xbe, 0xef]);
    const corruptRes = await processAndSanitizeImage(corruptJpeg, "profile");
    expect(corruptRes.ok).toBe(false);
    if (!corruptRes.ok) expect(corruptRes.status).toBe(422);
  });
});

// ============================================================================
// 4. AWS SigV4 Official Test Vector & Env-Gated Cloudflare R2
// ============================================================================

describe("Batch 30 — AWS SigV4 signing vector & env-gated Cloudflare R2", () => {
  it("matches the official AWS S3 SigV4 PutObject reference test vector byte-for-byte", () => {
    // Official AWS S3 Signature Version 4 "Example: PUT Object" test vector
    const signed = createAwsSigV4Signature({
      method: "PUT",
      host: "examplebucket.s3.amazonaws.com",
      path: "/test$file.text",
      headers: {
        date: "Fri, 24 May 2013 00:00:00 GMT",
        "x-amz-storage-class": "REDUCED_REDUNDANCY",
      },
      payload: "Welcome to Amazon S3.",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      region: "us-east-1",
      service: "s3",
      now: new Date("2013-05-24T00:00:00.000Z"),
    });

    expect(signed.payloadHash).toBe(
      "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072"
    );
    expect(signed.signedHeaders).toBe(
      "date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class"
    );
    expect(signed.signature).toBe(
      "98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd"
    );
    expect(signed.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class, Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd"
    );
  });

  it("skips R2 cleanly when any of the 5 env vars is missing, and sends immutable SigV4 PutObject when all 5 exist", async () => {
    const partialEnv = {
      R2_ACCOUNT_ID: "acc123",
      R2_ACCESS_KEY_ID: "key123",
      R2_SECRET_ACCESS_KEY: "sec123",
      R2_BUCKET: "qawmierp-uploads",
      // R2_PUBLIC_BASE_URL intentionally omitted
    };
    expect(getR2Config(partialEnv)).toBeNull();

    const fetchMock = vi.fn();
    const skipped = await uploadToCloudflareR2(
      { buffer: Buffer.from("abc"), objectPath: "m1/profile/2026/12/u.webp", mimeType: "image/webp" },
      { fetchFn: fetchMock as any, env: partialEnv }
    );
    expect(skipped).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    const fullEnv = {
      ...partialEnv,
      R2_PUBLIC_BASE_URL: "https://images.qawmierp.shop/",
    };
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));

    const uploaded = await uploadToCloudflareR2(
      {
        buffer: Buffer.from("webp-bytes"),
        objectPath: "m1/profile/2026/12/1111-2222.webp",
        mimeType: "image/webp",
        now: new Date("2026-12-31T01:00:00.000Z"),
      },
      { fetchFn: fetchMock as any, env: fullEnv }
    );
    expect(uploaded).toEqual({
      url: "https://images.qawmierp.shop/m1/profile/2026/12/1111-2222.webp",
      provider: "r2",
      path: "m1/profile/2026/12/1111-2222.webp",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [reqUrl, reqInit] = fetchMock.mock.calls[0];
    expect(reqUrl).toBe(
      "https://acc123.r2.cloudflarestorage.com/qawmierp-uploads/m1/profile/2026/12/1111-2222.webp"
    );
    expect(reqInit.method).toBe("PUT");
    expect(reqInit.headers["Cache-Control"]).toBe(IMMUTABLE_CACHE_CONTROL);
    expect(reqInit.headers["Content-Disposition"]).toBe("inline");
    expect(reqInit.headers["Content-Type"]).toBe("image/webp");
    expect(String(reqInit.headers.Authorization)).toContain("/auto/s3/aws4_request");
  });
});

// ============================================================================
// 5. Rate Limiting, Quota (Fail-Soft) & Full Server Upload Pipeline
// ============================================================================

describe("Batch 30 — Rate limit windows, fail-soft quota & full upload pipeline", () => {
  it("enforces 30/hr per user, 60/hr per madrasa, 10/hr per public admission IP, resets after 1h, and bypasses platform admin", () => {
    const t0 = 1_700_000_000_000;

    // Public admission IP: 10 allowed, 11th denied
    for (let i = 0; i < 10; i++) {
      expect(
        checkUploadRateLimit({
          madrasaId: "m-pub",
          clientIp: "203.0.113.5",
          isPublicAdmission: true,
          nowMs: t0 + i * 1000,
        }).allowed
      ).toBe(true);
    }
    const pubBlocked = checkUploadRateLimit({
      madrasaId: "m-pub",
      clientIp: "203.0.113.5",
      isPublicAdmission: true,
      nowMs: t0 + 20_000,
    });
    expect(pubBlocked.allowed).toBe(false);
    expect(pubBlocked.bucket).toBe("public_ip");

    // After 1 hour window -> allowed again
    expect(
      checkUploadRateLimit({
        madrasaId: "m-pub",
        clientIp: "203.0.113.5",
        isPublicAdmission: true,
        nowMs: t0 + 60 * 60 * 1000 + 5000,
      }).allowed
    ).toBe(true);

    // Per-user 30/hr & per-madrasa 60/hr across multiple users
    for (let i = 0; i < 30; i++) {
      expect(
        checkUploadRateLimit({ madrasaId: "m-rate", userId: "u-1", nowMs: t0 + i }).allowed
      ).toBe(true);
    }
    const u1Blocked = checkUploadRateLimit({ madrasaId: "m-rate", userId: "u-1", nowMs: t0 + 50 });
    expect(u1Blocked.allowed).toBe(false);
    expect(u1Blocked.bucket).toBe("user");

    // Second user in same madrasa can still upload 30 more (reaching 60 total for m-rate)
    for (let i = 0; i < 30; i++) {
      expect(
        checkUploadRateLimit({ madrasaId: "m-rate", userId: "u-2", nowMs: t0 + 100 + i }).allowed
      ).toBe(true);
    }
    // Third user hits the 60/hr madrasa cap
    const mBlocked = checkUploadRateLimit({ madrasaId: "m-rate", userId: "u-3", nowMs: t0 + 200 });
    expect(mBlocked.allowed).toBe(false);
    expect(mBlocked.bucket).toBe("madrasa");

    // Platform admin always bypasses
    expect(
      checkUploadRateLimit({
        madrasaId: "m-rate",
        userId: "u-1",
        isPlatformAdmin: true,
        nowMs: t0 + 201,
      }).allowed
    ).toBe(true);
  });

  it("enforces per-madrasa storage quota (r2+supabase only) and stays fail-soft if upload_usage table is missing", async () => {
    const quotaDb = {
      from: () => {
        const b: any = {
          select: () => b,
          eq: () => b,
          in: () => b,
          then: (resolve: any) =>
            Promise.resolve({
              data: [{ bytes: 800 * KB }, { bytes: 150 * KB }],
              error: null,
            }).then(resolve),
        };
        return b;
      },
    };

    // 950KB used out of 1000KB cap -> adding 40KB allowed, adding 100KB blocked
    const okQuota = await checkMadrasaUploadQuota("m-1", 40 * KB, {
      dbClient: quotaDb,
      env: { UPLOAD_QUOTA_BYTES_PER_MADRASA: String(1000 * KB) },
    });
    expect(okQuota.allowed).toBe(true);
    expect(okQuota.usedBytes).toBe(950 * KB);

    const overQuota = await checkMadrasaUploadQuota("m-1", 100 * KB, {
      dbClient: quotaDb,
      env: { UPLOAD_QUOTA_BYTES_PER_MADRASA: String(1000 * KB) },
    });
    expect(overQuota.allowed).toBe(false);
    expect(overQuota.error).toContain("কোটা");

    // Missing table (pre-migration 42P01) -> fail-soft allowed!
    const missingTableDb = {
      from: () => {
        const b: any = {
          select: () => b,
          eq: () => b,
          in: () => b,
          then: (resolve: any) =>
            Promise.resolve({
              data: null,
              error: { code: "42P01", message: 'relation "public.upload_usage" does not exist' },
            }).then(resolve),
        };
        return b;
      },
    };
    const failSoft = await checkMadrasaUploadQuota("m-1", 100 * KB, {
      dbClient: missingTableDb,
      env: { UPLOAD_QUOTA_BYTES_PER_MADRASA: String(1000 * KB) },
    });
    expect(failSoft.allowed).toBe(true);
    expect(failSoft.failSoft).toBe(true);
  });

  it("runs R2 first -> fallback chain -> 503 error (never data URL) and writes canonical path + usage row", async () => {
    const validPng = await sharp({
      create: { width: 400, height: 400, channels: 3, background: { r: 12, g: 90, b: 60 } },
    })
      .png()
      .toBuffer();

    const usageInserts: any[] = [];
    const fakeDb = {
      from: (table: string) => {
        const b: any = {
          select: () => b,
          eq: () => b,
          in: () => b,
          insert: (payload: any) => {
            if (table === "upload_usage") usageInserts.push(payload);
            return Promise.resolve({ error: null });
          },
          then: (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve),
        };
        return b;
      },
      storage: {
        createBucket: vi.fn(async () => ({ error: null })),
        from: () => ({
          upload: vi.fn(async () => ({ data: null, error: { message: "supabase down" } })),
          getPublicUrl: vi.fn(() => ({ data: { publicUrl: "" } })),
        }),
      },
    };

    const fixedNow = new Date("2026-12-31T02:00:00.000Z");
    expect(
      buildUploadObjectPath("madrasa-42", "profile", "webp", fixedNow, "11111111-2222-3333-4444-555555555555")
    ).toBe("madrasa-42/profile/2026/12/11111111-2222-3333-4444-555555555555.webp");

    // 1. R2 configured & succeeds -> provider 'r2', usage row persisted
    const r2Fetch = vi.fn(async () => new Response(null, { status: 200 }));
    const r2Res = await handleServerImageUpload(
      {
        rawBuffer: validPng,
        uploadType: "profile",
        madrasaId: "madrasa-42",
        userId: "user-7",
      },
      {
        dbClient: fakeDb,
        fetchFn: r2Fetch as any,
        now: fixedNow,
        uuid: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        env: {
          R2_ACCOUNT_ID: "acc",
          R2_ACCESS_KEY_ID: "key",
          R2_SECRET_ACCESS_KEY: "sec",
          R2_BUCKET: "qawmierp-uploads",
          R2_PUBLIC_BASE_URL: "https://images.qawmierp.shop",
        },
      }
    );
    expect(r2Res.ok).toBe(true);
    if (r2Res.ok) {
      expect(r2Res.provider).toBe("r2");
      expect(r2Res.url).toBe(
        "https://images.qawmierp.shop/madrasa-42/profile/2026/12/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.webp"
      );
      expect(r2Res.bytes).toBeLessThanOrEqual(UPLOAD_LIMITS.profile.maxBytes);
    }
    expect(usageInserts).toHaveLength(1);
    expect(usageInserts[0].provider).toBe("r2");
    expect(usageInserts[0].upload_type).toBe("profile");

    // 2. R2 env unset -> falls back cleanly to iili.io (fail-soft)
    const iiliFetch = vi.fn(async () =>
      new Response(JSON.stringify({ image: { url: "https://iili.io/test.webp" } }), { status: 200 })
    );
    const fbRes = await handleServerImageUpload(
      {
        rawBuffer: validPng,
        uploadType: "general",
        madrasaId: "madrasa-42",
        userId: "user-7",
      },
      {
        dbClient: fakeDb,
        fetchFn: iiliFetch as any,
        now: fixedNow,
        env: { FREEIMAGE_API_KEY: "srv-key" },
      }
    );
    expect(fbRes.ok).toBe(true);
    if (fbRes.ok) {
      expect(fbRes.provider).toBe("iili.io");
      expect(fbRes.url).toBe("https://iili.io/test.webp");
    }

    // 3. ALL providers fail -> 503 Bengali error, NEVER data: URL
    const allFailFetch = vi.fn(async () => new Response("down", { status: 503 }));
    const failRes = await handleServerImageUpload(
      {
        rawBuffer: validPng,
        uploadType: "general",
        madrasaId: "madrasa-42",
        userId: "user-7",
      },
      {
        dbClient: fakeDb,
        fetchFn: allFailFetch as any,
        now: fixedNow,
        env: {},
      }
    );
    expect(failRes.ok).toBe(false);
    if (!failRes.ok) {
      expect(failRes.status).toBe(503);
      expect(failRes.error).not.toContain("data:image");
    }
  });
});

// ============================================================================
// 6. Client/Server Boundary, Key Removal, Admission & Migration Hygiene
// ============================================================================

describe("Batch 30 — Client/server boundary, zero NEXT_PUBLIC upload keys & migration hygiene", () => {
  it("removes direct third-party client uploads, NEXT_PUBLIC keys, and data URL fallbacks", () => {
    const helperSrc = fs.readFileSync(path.join(REPO_ROOT, "lib/uploadHelper.ts"), "utf8");
    expect(helperSrc).not.toContain("NEXT_PUBLIC_FREEIMAGE_API_KEY");
    expect(helperSrc).not.toContain("NEXT_PUBLIC_IMGBB_API_KEY");
    expect(helperSrc).not.toContain("freeimage.host");
    expect(helperSrc).not.toContain("api.imgbb.com");
    expect(helperSrc).not.toContain("upload-server");
    expect(helperSrc).not.toContain('provider: "local"');
    expect(helperSrc).toContain('apiUrl("/api/upload-image")');

    const uploaderSrc = fs.readFileSync(path.join(REPO_ROOT, "components/ImageUploader.tsx"), "utf8");
    expect(uploaderSrc).toContain('type = "profile"');
    expect(uploaderSrc).not.toContain("upload-server");

    const admissionSrc = fs.readFileSync(path.join(REPO_ROOT, "app/admission/page.tsx"), "utf8");
    expect(admissionSrc).toContain("uploadImageAuto");
    expect(admissionSrc).not.toContain("photo_url: base64");
    expect(admissionSrc).not.toContain("upload-server");

    const routeSrc = fs.readFileSync(path.join(REPO_ROOT, "app/api/upload-image/route.ts"), "utf8");
    expect(routeSrc).not.toContain("local-data-url");
    expect(routeSrc).toContain("handleServerImageUpload");

    const mobileRouteSrc = fs.readFileSync(path.join(REPO_ROOT, "app/api/mobile/upload/route.ts"), "utf8");
    expect(mobileRouteSrc).toContain("handleServerImageUpload");

    const envExample = fs.readFileSync(path.join(REPO_ROOT, ".env.example"), "utf8");
    expect(envExample).not.toContain("NEXT_PUBLIC_FREEIMAGE_API_KEY");
    expect(envExample).not.toContain("NEXT_PUBLIC_IMGBB_API_KEY");
    expect(envExample).toContain("R2_ACCOUNT_ID=");
    expect(envExample).toContain("R2_ACCESS_KEY_ID=");
    expect(envExample).toContain("R2_SECRET_ACCESS_KEY=");
    expect(envExample).toContain("R2_BUCKET=");
    expect(envExample).toContain("R2_PUBLIC_BASE_URL=");
    expect(envExample).toContain("UPLOAD_QUOTA_BYTES_PER_MADRASA=");

    const sql = fs.readFileSync(
      path.join(REPO_ROOT, "supabase_followup174_upload_usage_migration.sql"),
      "utf8"
    );
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.upload_usage");
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("TO service_role");
  });
});
