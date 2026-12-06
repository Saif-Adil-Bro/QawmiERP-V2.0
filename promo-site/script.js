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

  var BN_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];

  var prefersReducedMotion = false;
  try {
    prefersReducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch (e) {
    prefersReducedMotion = false;
  }

  function formatBengaliInteger(num) {
    var n = Math.max(0, Math.round(Number(num) || 0));
    try {
      return new Intl.NumberFormat("bn-BD").format(n);
    } catch (e) {
      return String(n).replace(/\d/g, function (d) {
        return BN_DIGITS[Number(d)] || d;
      });
    }
  }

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

  // Interactive workspace preview tabs (Hero)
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

  // Part A: Dashboard Preview Role Tabs & Mock Card Highlighting
  var roleTabs = document.querySelectorAll(".role-tab[data-role]");
  var rolePanels = document.querySelectorAll(".role-panel[data-role-panel]");
  var mockRoleBadge = document.getElementById("mockRoleBadge");
  var mockHighlightLabel = document.getElementById("mockHighlightLabel");
  var mockHighlightValue = document.getElementById("mockHighlightValue");
  var mockKpiItems = document.querySelectorAll(".mock-kpi-item[data-kpi-card]");

  var ROLE_MOCK_CONFIG = {
    muhtamim: {
      badge: "দৃশ্যপট: মুহতামিম ড্যাশবোর্ড",
      label: "পুরো প্রতিষ্ঠানের মাসিক উদ্বৃত্ত (নমুনা)",
      value: "৳ ১,৪৫,০০০ · উপস্থিতি ৯৪%",
      highlightKpis: { income: true, students: true },
    },
    accountant: {
      badge: "দৃশ্যপট: হিসাবরক্ষক প্যানেল",
      label: "চলতি মাসে ফি ও অনুদান আদায় (নমুনা)",
      value: "৳ ৪,৮৫,০০০ · আদায় হার ৯১%",
      highlightKpis: { income: true, expense: true },
    },
    teacher: {
      badge: "দৃশ্যপট: শিক্ষক পোর্টাল",
      label: "আজকের উপস্থিত শিক্ষার্থী (নমুনা)",
      value: "৩০১ / ৩২০ জন · উপস্থিতি ৯৪%",
      highlightKpis: { attendance: true, students: true },
    },
    guardian: {
      badge: "দৃশ্যপট: অভিভাবক পোর্টাল",
      label: "শিক্ষার্থীর মাসিক হাজিরা ও ফলাফল (নমুনা)",
      value: "উপস্থিতি ৯৬% · বকেয়া ৳ ০",
      highlightKpis: { attendance: true },
    },
  };

  function activateRoleTab(roleKey, focusTab) {
    var config = ROLE_MOCK_CONFIG[roleKey] || ROLE_MOCK_CONFIG.muhtamim;

    for (var r = 0; r < roleTabs.length; r++) {
      var rBtn = roleTabs[r];
      var isMatch = rBtn.getAttribute("data-role") === roleKey;
      rBtn.classList.toggle("is-active", isMatch);
      rBtn.setAttribute("aria-selected", String(isMatch));
      if (isMatch && focusTab) {
        rBtn.focus();
      }
    }

    for (var p = 0; p < rolePanels.length; p++) {
      var rPanel = rolePanels[p];
      var isPanelMatch = rPanel.getAttribute("data-role-panel") === roleKey;
      rPanel.classList.toggle("is-active", isPanelMatch);
      rPanel.hidden = !isPanelMatch;
    }

    if (mockRoleBadge) mockRoleBadge.textContent = config.badge;
    if (mockHighlightLabel) mockHighlightLabel.textContent = config.label;
    if (mockHighlightValue) mockHighlightValue.textContent = config.value;

    for (var m = 0; m < mockKpiItems.length; m++) {
      var kpiEl = mockKpiItems[m];
      var kpiKey = kpiEl.getAttribute("data-kpi-card");
      kpiEl.classList.toggle(
        "is-highlighted",
        Boolean(kpiKey && config.highlightKpis[kpiKey])
      );
    }
  }

  for (var rt = 0; rt < roleTabs.length; rt++) {
    roleTabs[rt].addEventListener("click", function (ev) {
      var key = ev.currentTarget.getAttribute("data-role");
      if (key) activateRoleTab(key, false);
    });

    roleTabs[rt].addEventListener("keydown", function (ev) {
      if (ev.key !== "ArrowRight" && ev.key !== "ArrowLeft") return;
      ev.preventDefault();
      var currentIdx = Array.prototype.indexOf.call(roleTabs, ev.currentTarget);
      if (currentIdx === -1) return;
      var delta = ev.key === "ArrowRight" ? 1 : -1;
      var nextIdx = (currentIdx + delta + roleTabs.length) % roleTabs.length;
      var nextRole = roleTabs[nextIdx].getAttribute("data-role");
      if (nextRole) activateRoleTab(nextRole, true);
    });
  }

  // Part A: Count-Up Animation in Bengali Numerals for Mock Dashboard Numbers
  var countNodes = document.querySelectorAll(".mock-kpi-value[data-count-target]");
  var hasAnimatedCounts = false;

  function renderFinalCountValues() {
    for (var c = 0; c < countNodes.length; c++) {
      var node = countNodes[c];
      var target = Number(node.getAttribute("data-count-target") || 0);
      var prefix = node.getAttribute("data-count-prefix") || "";
      var suffix = node.getAttribute("data-count-suffix") || "";
      node.textContent = prefix + formatBengaliInteger(target) + suffix;
    }
  }

  function runCountUpAnimation() {
    if (hasAnimatedCounts) return;
    hasAnimatedCounts = true;

    if (prefersReducedMotion || typeof window.requestAnimationFrame !== "function") {
      renderFinalCountValues();
      return;
    }

    var durationMs = 1100;
    var startTime = null;

    function step(timestamp) {
      if (!startTime) startTime = timestamp;
      var elapsed = timestamp - startTime;
      var progress = Math.min(1, elapsed / durationMs);
      var eased = 1 - Math.pow(1 - progress, 3);

      for (var c = 0; c < countNodes.length; c++) {
        var node = countNodes[c];
        var target = Number(node.getAttribute("data-count-target") || 0);
        var prefix = node.getAttribute("data-count-prefix") || "";
        var suffix = node.getAttribute("data-count-suffix") || "";
        var currentVal = Math.round(target * eased);
        node.textContent = prefix + formatBengaliInteger(currentVal) + suffix;
      }

      if (progress < 1) {
        window.requestAnimationFrame(step);
      } else {
        renderFinalCountValues();
      }
    }

    window.requestAnimationFrame(step);
  }

  var mockDashboardCard = document.getElementById("mockDashboardCard");
  if (mockDashboardCard && countNodes.length > 0) {
    if (prefersReducedMotion || typeof window.IntersectionObserver !== "function") {
      renderFinalCountValues();
    } else {
      var countObserver = new IntersectionObserver(
        function (entries) {
          for (var e = 0; e < entries.length; e++) {
            if (entries[e].isIntersecting) {
              runCountUpAnimation();
              countObserver.disconnect();
              break;
            }
          }
        },
        { threshold: 0.25 }
      );
      countObserver.observe(mockDashboardCard);
    }
  }

  // Part B: Accessible FAQ Accordion
  var faqTriggers = document.querySelectorAll(".faq-trigger[aria-controls]");
  for (var fq = 0; fq < faqTriggers.length; fq++) {
    faqTriggers[fq].addEventListener("click", function (ev) {
      var trigger = ev.currentTarget;
      var isExpanded = trigger.getAttribute("aria-expanded") === "true";
      var nextExpanded = !isExpanded;
      var panelId = trigger.getAttribute("aria-controls");
      var panel = panelId ? document.getElementById(panelId) : null;
      var item = trigger.closest ? trigger.closest(".faq-item") : null;

      trigger.setAttribute("aria-expanded", String(nextExpanded));
      if (panel) {
        panel.hidden = !nextExpanded;
      }
      if (item) {
        item.classList.toggle("is-open", nextExpanded);
      }
    });
  }

  // Part C: Progressive-Enhancement Scroll-Reveal
  var revealElements = document.querySelectorAll(".reveal-on-scroll");
  if (
    !prefersReducedMotion &&
    typeof window.IntersectionObserver === "function" &&
    revealElements.length > 0
  ) {
    document.documentElement.classList.add("js-reveal-ready");
    var revealObserver = new IntersectionObserver(
      function (entries) {
        for (var re = 0; re < entries.length; re++) {
          if (entries[re].isIntersecting) {
            entries[re].target.classList.add("is-visible");
            revealObserver.unobserve(entries[re].target);
          }
        }
      },
      { threshold: 0.12, rootMargin: "0px 0px -40px 0px" }
    );

    for (var rv = 0; rv < revealElements.length; rv++) {
      revealObserver.observe(revealElements[rv]);
    }
  }

  // Part C: Sticky Header Elevation & Scrollspy Navigation
  var siteHeader = document.getElementById("siteHeader");
  function updateHeaderScrolledState() {
    if (!siteHeader) return;
    siteHeader.classList.toggle("is-scrolled", window.scrollY > 12);
  }
  window.addEventListener("scroll", updateHeaderScrolledState, { passive: true });
  updateHeaderScrolledState();

  var navLinks = document.querySelectorAll("[data-nav-link]");
  var spySectionIds = [
    "features",
    "dashboard-preview",
    "website",
    "security",
    "process",
    "faq",
  ];
  var spySections = [];
  for (var s = 0; s < spySectionIds.length; s++) {
    var secEl = document.getElementById(spySectionIds[s]);
    if (secEl) spySections.push(secEl);
  }

  function setActiveNavSection(activeId) {
    for (var n = 0; n < navLinks.length; n++) {
      var link = navLinks[n];
      var match = link.getAttribute("data-nav-link") === activeId;
      link.classList.toggle("is-active", match);
      if (match) {
        link.setAttribute("aria-current", "true");
      } else {
        link.removeAttribute("aria-current");
      }
    }
  }

  if (typeof window.IntersectionObserver === "function" && spySections.length > 0) {
    var spyObserver = new IntersectionObserver(
      function (entries) {
        for (var sp = 0; sp < entries.length; sp++) {
          if (entries[sp].isIntersecting && entries[sp].target.id) {
            setActiveNavSection(entries[sp].target.id);
          }
        }
      },
      { rootMargin: "-28% 0px -60% 0px", threshold: 0 }
    );

    for (var sc = 0; sc < spySections.length; sc++) {
      spyObserver.observe(spySections[sc]);
    }
  }

  // Live subdomain URL previewer (preserved intact)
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
