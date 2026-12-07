# QawmiERP Apex Promotional Site (`qawmierp.shop`)

This folder contains the standalone, zero-build static promotional site for the apex domain `https://qawmierp.shop`. It is maintained as three files (`index.html`, `styles.css`, `script.js`) split from the director-supplied single-file v2 (`qawmierp-promo-v2-offline.html`).

- It is **not** wired into the Next.js build (`app/` or `next.config.*`).
- It has **zero** npm dependencies and requires **no** build command.
- Its registration and demo-request CTAs point to `https://signup.qawmierp.shop` (demo access is gated behind signup and admin approval).

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Bengali-first official branding page for QawmiERP (with 6 featured module cards linking to `features.html`) |
| `features.html` | Dedicated standalone page for the full searchable 32-module feature directory ("সব ফিচার ও মডিউল") |
| `styles.css` | Responsive editorial stylesheet (0px mobile horizontal overflow at 320–390px) |
| `script.js` | Mobile menu, hero & dashboard role tabs, count-up, FAQ & 32-module accordions, module live search, scroll effects, and live `<slug>.qawmierp.shop` URL preview |
| `_headers` | Cloudflare Pages security headers |

---

## Cloudflare Pages Deployment & DNS Handoff Steps

> **CRITICAL:** Do **NOT** delete, edit, or override the existing wildcard DNS record **`*` (CNAME → Railway)**. That wildcard record powers `platform.qawmierp.shop`, `signup.qawmierp.shop`, and every tenant subdomain `<slug>.qawmierp.shop`.

### Step 1 — Create the Cloudflare Pages project
1. Open the **Cloudflare Dashboard** → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**.
2. Select repository `Saif-Adil-Bro/QawmiERP-V2.0` and production branch `main`.
3. Configure build settings:
   - **Framework preset:** `None`
   - **Build command:** *(leave completely empty)*
   - **Build output directory:** `promo-site`
4. Click **Save and Deploy**. Verify the generated `*.pages.dev` preview loads cleanly.

### Step 2 — Attach custom apex domain (`qawmierp.shop`)
1. Inside the new Cloudflare Pages project, open **Custom domains** → **Set up a custom domain**.
2. Enter `qawmierp.shop` and click **Continue**.
3. Cloudflare will automatically offer to create (or flatten) the apex **`CNAME` record for `@` (`qawmierp.shop`) → `<your-project>.pages.dev`** (Proxied, orange cloud ON).
   - If an old `@` (`A`, `AAAA`, or `CNAME`) record exists pointing elsewhere, replace **only the `@` record** — **never touch the `*` wildcard CNAME record**.
4. Confirm and wait for the SSL certificate status to show **Active**.

### Step 3 — Optional `www.qawmierp.shop` redirect to apex
1. In **Cloudflare Dashboard → DNS → Records**, confirm:
   - `@` (`qawmierp.shop`) → `CNAME` to `<your-project>.pages.dev` (Proxied)
   - `*` (`*.qawmierp.shop`) → **UNCHANGED** `CNAME` to Railway (serves `platform`, `signup`, and all `<slug>.qawmierp.shop`)
2. (Optional) Add `www.qawmierp.shop` as a second custom domain on the same Pages project, or add a Cloudflare **Redirect Rule**:
   - When Hostname equals `www.qawmierp.shop` → Dynamic 301 redirect to `https://qawmierp.shop` preserving path.

### Step 4 — Post-handoff verification checklist
- `https://qawmierp.shop` → loads this static promotional site (Cloudflare Pages).
- `https://signup.qawmierp.shop` → loads the QawmiERP registration application form (Railway).
- `https://platform.qawmierp.shop` → loads the standalone QawmiERP Platform Admin login (Railway).
