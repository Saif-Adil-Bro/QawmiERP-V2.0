(function () {
  "use strict";

  var RESERVED_SLUGS = {
    www: true,
    api: true,
    app: true,
    admin: true,
    platform: true,
    signup: true,
    register: true,
    login: true,
    dashboard: true,
    portal: true,
    mail: true,
    ftp: true,
    static: true,
    assets: true,
    donate: true,
    admission: true,
    verify: true,
    pay: true,
  };

  // Mobile navigation toggle
  var menuToggle = document.getElementById("menuToggle");
  var mobileNav = document.getElementById("mobileNav");
  if (menuToggle && mobileNav) {
    menuToggle.addEventListener("click", function () {
      var isOpen = menuToggle.getAttribute("aria-expanded") === "true";
      menuToggle.setAttribute("aria-expanded", String(!isOpen));
      mobileNav.hidden = isOpen;
    });

    var mobileLinks = mobileNav.querySelectorAll("a");
    for (var i = 0; i < mobileLinks.length; i++) {
      mobileLinks[i].addEventListener("click", function () {
        menuToggle.setAttribute("aria-expanded", "false");
        mobileNav.hidden = true;
      });
    }
  }

  // Interactive workspace preview tabs
  var tabButtons = document.querySelectorAll(".tab-btn[data-tab]");
  var tabPanels = document.querySelectorAll(".tab-panel[data-panel]");
  var previewUrlText = document.getElementById("previewUrlText");

  var tabUrls = {
    website: "https://jamia-example.qawmierp.shop",
    admin: "https://jamia-example.qawmierp.shop/dashboard",
    portal: "https://jamia-example.qawmierp.shop/portal",
  };

  function activateTab(tabKey) {
    for (var j = 0; j < tabButtons.length; j++) {
      var btn = tabButtons[j];
      var match = btn.getAttribute("data-tab") === tabKey;
      btn.classList.toggle("is-active", match);
      btn.setAttribute("aria-selected", String(match));
    }
    for (var k = 0; k < tabPanels.length; k++) {
      var panel = tabPanels[k];
      var isPanel = panel.getAttribute("data-panel") === tabKey;
      panel.classList.toggle("is-active", isPanel);
      panel.hidden = !isPanel;
    }
    if (previewUrlText && tabUrls[tabKey]) {
      previewUrlText.textContent = tabUrls[tabKey];
    }
  }

  for (var t = 0; t < tabButtons.length; t++) {
    tabButtons[t].addEventListener("click", function (ev) {
      var key = ev.currentTarget.getAttribute("data-tab");
      if (key) activateTab(key);
    });
  }

  // Live subdomain URL previewer
  var slugInput = document.getElementById("slugTryInput");
  var slugHint = document.getElementById("slugTryHint");
  var routeHome = document.getElementById("routeHome");
  var routeAdmission = document.getElementById("routeAdmission");
  var routeDonate = document.getElementById("routeDonate");
  var routeLogin = document.getElementById("routeLogin");

  function sanitizeSlug(raw) {
    return String(raw || "")
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48);
  }

  function updateSubdomainPreview() {
    if (!slugInput) return;
    var raw = String(slugInput.value || "").trim().toLowerCase();
    var clean = sanitizeSlug(raw);
    var displaySlug = clean || "your-madrasa";
    var base = "https://" + displaySlug + ".qawmierp.shop";

    if (routeHome) routeHome.textContent = base;
    if (routeAdmission) routeAdmission.textContent = base + "/admission";
    if (routeDonate) routeDonate.textContent = base + "/donate";
    if (routeLogin) routeLogin.textContent = base + "/login";

    if (!slugHint) return;
    if (!clean || clean.length < 3) {
      slugHint.textContent = "স্লাগ কমপক্ষে ৩ অক্ষরের হতে হবে (ইংরেজি a–z, 0–9 ও হাইফেন)।";
      slugHint.classList.add("is-error");
    } else if (RESERVED_SLUGS[clean]) {
      slugHint.textContent = "‘" + clean + "’ সিস্টেমের জন্য সংরক্ষিত — অনুগ্রহ করে অন্য নাম বেছে নিন।";
      slugHint.classList.add("is-error");
    } else {
      slugHint.textContent =
        "চূড়ান্ত স্লাগটি নিবন্ধন আবেদনের সময় যাচাই করা হবে (ইংরেজি a–z, 0–9 ও হাইফেন)।";
      slugHint.classList.remove("is-error");
    }
  }

  if (slugInput) {
    slugInput.addEventListener("input", updateSubdomainPreview);
    updateSubdomainPreview();
  }

  // Footer year
  var yearEl = document.getElementById("footerYear");
  if (yearEl) {
    var yr = new Date().getFullYear();
    if (yr >= 2026) yearEl.textContent = String(yr);
  }
})();
