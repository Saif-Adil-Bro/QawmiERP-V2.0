(function () {
  "use strict";

  var RESERVED_SLUGS = {
    www: true, api: true, app: true, admin: true, platform: true,
    signup: true, register: true, login: true, dashboard: true, portal: true,
    mail: true, ftp: true, static: true, assets: true, donate: true,
    admission: true, verify: true, pay: true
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

  function toBengaliDigits(val) {
    return String(val).replace(/\d/g, function (d) {
      return BN_DIGITS[Number(d)] || d;
    });
  }

  function formatBengaliInteger(num) {
    var n = Math.max(0, Math.round(Number(num) || 0));
    try {
      return new Intl.NumberFormat("bn-BD").format(n);
    } catch (e) {
      return toBengaliDigits(n);
    }
  }

  // Desktop cursor glow
  var cursorGlow = document.getElementById("cursorGlow");
  if (
    cursorGlow &&
    !prefersReducedMotion &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(hover: hover) and (pointer: fine)").matches
  ) {
    document.addEventListener("mousemove", function (ev) {
      cursorGlow.style.left = ev.clientX + "px";
      cursorGlow.style.top = ev.clientY + "px";
      if (!cursorGlow.classList.contains("is-active")) {
        cursorGlow.classList.add("is-active");
      }
    }, { passive: true });

    document.addEventListener("mouseleave", function () {
      cursorGlow.classList.remove("is-active");
    });
  }

  // Mobile navigation toggle + resize & Escape close
  var menuToggle = document.getElementById("menuToggle");
  var mobileNav = document.getElementById("mobileNav");
  if (menuToggle && mobileNav) {
    function closeMobileNav() {
      menuToggle.setAttribute("aria-expanded", "false");
      mobileNav.hidden = true;
    }

    menuToggle.addEventListener("click", function () {
      var isOpen = menuToggle.getAttribute("aria-expanded") === "true";
      menuToggle.setAttribute("aria-expanded", String(!isOpen));
      mobileNav.hidden = isOpen;
    });

    var mobileLinks = mobileNav.querySelectorAll("a");
    for (var i = 0; i < mobileLinks.length; i++) {
      mobileLinks[i].addEventListener("click", closeMobileNav);
    }

    window.addEventListener("resize", function () {
      if (window.innerWidth > 960 && !mobileNav.hidden) {
        closeMobileNav();
      }
    });

    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape" && !mobileNav.hidden) {
        closeMobileNav();
        menuToggle.focus();
      }
    });
  }

  // Hero workspace preview tabs
  var tabButtons = document.querySelectorAll(".tab-btn[data-tab]");
  var tabPanels = document.querySelectorAll(".tab-panel[data-panel]");
  var previewUrlText = document.getElementById("previewUrlText");

  var tabUrls = {
    website: "https://jamia-example.qawmierp.shop",
    admin: "https://jamia-example.qawmierp.shop/dashboard",
    portal: "https://jamia-example.qawmierp.shop/portal"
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

  // Dashboard Role Tabs & Dynamic Bar Chart
  var roleTabs = document.querySelectorAll(".role-tab[data-role]");
  var rolePanels = document.querySelectorAll(".role-panel[data-role-panel]");
  var mockRoleBadge = document.getElementById("mockRoleBadge");
  var mockHighlightLabel = document.getElementById("mockHighlightLabel");
  var mockHighlightValue = document.getElementById("mockHighlightValue");
  var mockKpiItems = document.querySelectorAll(".mock-kpi-item[data-kpi-card]");
  var chartTitleEl = document.getElementById("mockChartTitle");
  var legendPrimaryEl = document.getElementById("legendPrimary");
  var legendSecondaryEl = document.getElementById("legendSecondary");
  var barCols = document.querySelectorAll(".mock-bars-grid .mock-bar-col");
  var barIncomeEls = document.querySelectorAll(".mock-bars-grid .bar-income");
  var barExpenseEls = document.querySelectorAll(".mock-bars-grid .bar-expense");

  var ROLE_MOCK_CONFIG = {
    muhtamim: {
      badge: "দৃশ্যপট: মুহতামিম ড্যাশবোর্ড",
      label: "পুরো প্রতিষ্ঠানের মাসিক উদ্বৃত্ত (নমুনা)",
      value: "৳ ১,৪৫,০০০ · উপস্থিতি ৯৪%",
      highlightKpis: { income: true, students: true, attendance: true },
      chartTitle: "মাসিক আয় ও ব্যয়ের তুলনা (নমুনা চিত্র)",
      legend1: "আয়",
      legend2: "ব্যয়",
      series1: [68, 74, 64, 82, 78, 92],
      series2: [50, 54, 48, 58, 55, 64]
    },
    accountant: {
      badge: "দৃশ্যপট: হিসাবরক্ষক প্যানেল",
      label: "চলতি মাসে ফি ও অনুদান আদায় (নমুনা)",
      value: "৳ ৪,৮৫,০০০ · আদায় হার ৯১%",
      highlightKpis: { income: true, expense: true },
      chartTitle: "মাসিক ফি আদায় বনাম ব্যয় (নমুনা চিত্র)",
      legend1: "আদায়",
      legend2: "ব্যয়",
      series1: [76, 84, 72, 88, 90, 95],
      series2: [46, 52, 49, 54, 53, 59]
    },
    teacher: {
      badge: "দৃশ্যপট: শিক্ষক পোর্টাল",
      label: "আজকের উপস্থিত শিক্ষার্থী (নমুনা)",
      value: "৩০১ / ৩২০ জন · উপস্থিতি ৯৪%",
      highlightKpis: { attendance: true, students: true },
      chartTitle: "মাসভিত্তিক গড় উপস্থিতি ও মূল্যায়ন (নমুনা চিত্র)",
      legend1: "উপস্থিতি",
      legend2: "মূল্যায়ন",
      series1: [88, 91, 86, 94, 92, 96],
      series2: [72, 75, 70, 80, 78, 84]
    },
    guardian: {
      badge: "দৃশ্যপট: অভিভাবক পোর্টাল",
      label: "শিক্ষার্থীর মাসিক হাজিরা ও ফলাফল (নমুনা)",
      value: "উপস্থিতি ৯৬% · বকেয়া ৳ ০",
      highlightKpis: { attendance: true },
      chartTitle: "শিক্ষার্থীর হাজিরা ও সবক অগ্রগতি (নমুনা চিত্র)",
      legend1: "হাজিরা",
      legend2: "সবক",
      series1: [92, 95, 90, 96, 94, 98],
      series2: [78, 82, 80, 86, 88, 91]
    }
  };

  function activateRoleTab(roleKey, focusTab) {
    var config = ROLE_MOCK_CONFIG[roleKey] || ROLE_MOCK_CONFIG.muhtamim;

    for (var r = 0; r < roleTabs.length; r++) {
      var rBtn = roleTabs[r];
      var isMatch = rBtn.getAttribute("data-role") === roleKey;
      rBtn.classList.toggle("is-active", isMatch);
      rBtn.setAttribute("aria-selected", String(isMatch));
      if (isMatch && focusTab) rBtn.focus();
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
    if (chartTitleEl) chartTitleEl.textContent = config.chartTitle;
    if (legendPrimaryEl) legendPrimaryEl.textContent = config.legend1;
    if (legendSecondaryEl) legendSecondaryEl.textContent = config.legend2;

    for (var m = 0; m < mockKpiItems.length; m++) {
      var kpiEl = mockKpiItems[m];
      var kpiKey = kpiEl.getAttribute("data-kpi-card");
      kpiEl.classList.toggle("is-highlighted", Boolean(kpiKey && config.highlightKpis[kpiKey]));
    }

    for (var b = 0; b < barIncomeEls.length; b++) {
      var v1 = config.series1[b];
      var v2 = config.series2[b];
      if (v1 !== undefined) barIncomeEls[b].style.height = v1 + "%";
      if (barExpenseEls[b] && v2 !== undefined) barExpenseEls[b].style.height = v2 + "%";
      if (barCols[b] && v1 !== undefined && v2 !== undefined) {
        barCols[b].setAttribute("data-tip", toBengaliDigits(v1) + "% / " + toBengaliDigits(v2) + "%");
      }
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

  // Generic Bengali Count-Up helper
  function animateCountGroup(nodes) {
    if (!nodes || nodes.length === 0) return;

    function setFinal() {
      for (var c = 0; c < nodes.length; c++) {
        var node = nodes[c];
        var target = Number(node.getAttribute("data-count-target") || 0);
        var prefix = node.getAttribute("data-count-prefix") || "";
        var suffix = node.getAttribute("data-count-suffix") || "";
        node.textContent = prefix + formatBengaliInteger(target) + suffix;
      }
    }

    if (prefersReducedMotion || typeof window.requestAnimationFrame !== "function") {
      setFinal();
      return;
    }

    var durationMs = 1100;
    var startTime = null;
    function step(timestamp) {
      if (!startTime) startTime = timestamp;
      var progress = Math.min(1, (timestamp - startTime) / durationMs);
      var eased = 1 - Math.pow(1 - progress, 3);
      for (var c = 0; c < nodes.length; c++) {
        var node = nodes[c];
        var target = Number(node.getAttribute("data-count-target") || 0);
        var prefix = node.getAttribute("data-count-prefix") || "";
        var suffix = node.getAttribute("data-count-suffix") || "";
        node.textContent = prefix + formatBengaliInteger(Math.round(target * eased)) + suffix;
      }
      if (progress < 1) {
        window.requestAnimationFrame(step);
      } else {
        setFinal();
      }
    }
    window.requestAnimationFrame(step);
  }

  function observeCountSection(containerEl, selector) {
    if (!containerEl) return;
    var nodes = containerEl.querySelectorAll(selector);
    if (nodes.length === 0) return;
    var done = false;
    if (prefersReducedMotion || typeof window.IntersectionObserver !== "function") {
      animateCountGroup(nodes);
      return;
    }
    var obs = new IntersectionObserver(function (entries) {
      for (var e = 0; e < entries.length; e++) {
        if (entries[e].isIntersecting && !done) {
          done = true;
          animateCountGroup(nodes);
          obs.disconnect();
          break;
        }
      }
    }, { threshold: 0.15 });
    obs.observe(containerEl);
  }

  observeCountSection(document.getElementById("mockDashboardCard"), ".mock-kpi-value[data-count-target]");
  observeCountSection(document.querySelector(".stats-marquee"), ".stat-num[data-count-target]");

  // Accessible FAQ Accordion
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
      /* smooth grid accordion: panel stays in DOM, .is-open drives 0fr->1fr */
      if (item) item.classList.toggle("is-open", nextExpanded);
    });
  }

  // Accessible 32-Module Feature Catalog Accordion + Live Search Filter (FOLLOWUP103 / FOLLOWUP106)
  var moduleCards = document.querySelectorAll(".module-card");
  var moduleTriggers = document.querySelectorAll(".module-trigger[aria-controls]");
  var moduleSearchInput = document.getElementById("moduleSearchInput");
  var moduleSearchClear = document.getElementById("moduleSearchClear");
  var modulesCountEl = document.getElementById("modulesCount");
  var modulesEmptyEl = document.getElementById("modulesEmptyState");
  var modulesResetBtn = document.getElementById("modulesResetSearch");
  var modulesToggleAllBtn = document.getElementById("modulesToggleAll");

  if (moduleCards.length > 0 && (moduleTriggers.length > 0 || moduleSearchInput)) {
    function setModuleExpanded(trigger, expanded) {
      if (!trigger) return;
      var panelId = trigger.getAttribute("aria-controls");
      var panel = panelId ? document.getElementById(panelId) : null;
      var card = trigger.closest ? trigger.closest(".module-card") : null;
      var labelEl = trigger.querySelector(".module-trigger-label");

      trigger.setAttribute("aria-expanded", String(expanded));
      if (panel) panel.hidden = !expanded;
      if (card) card.classList.toggle("is-open", expanded);
      if (labelEl) labelEl.textContent = expanded ? "সংক্ষিপ্ত করুন" : "বিস্তারিত";
    }

    function syncToggleAllLabel() {
      if (!modulesToggleAllBtn || moduleTriggers.length === 0) return;
      var anyClosed = false;
      for (var i = 0; i < moduleCards.length; i++) {
        if (moduleCards[i].hidden) continue;
        var tr = moduleCards[i].querySelector(".module-trigger[aria-controls]");
        if (tr && tr.getAttribute("aria-expanded") !== "true") {
          anyClosed = true;
          break;
        }
      }
      modulesToggleAllBtn.textContent = anyClosed ? "সব বিস্তারিত খুলুন" : "সব বন্ধ করুন";
    }

    for (var mt = 0; mt < moduleTriggers.length; mt++) {
      moduleTriggers[mt].addEventListener("click", function (ev) {
        var trigger = ev.currentTarget;
        var isOpen = trigger.getAttribute("aria-expanded") === "true";
        setModuleExpanded(trigger, !isOpen);
        syncToggleAllLabel();
      });
    }

    if (modulesToggleAllBtn && moduleTriggers.length > 0) {
      modulesToggleAllBtn.addEventListener("click", function () {
        var shouldOpen = false;
        for (var i = 0; i < moduleCards.length; i++) {
          if (moduleCards[i].hidden) continue;
          var tr = moduleCards[i].querySelector(".module-trigger[aria-controls]");
          if (tr && tr.getAttribute("aria-expanded") !== "true") {
            shouldOpen = true;
            break;
          }
        }
        for (var j = 0; j < moduleCards.length; j++) {
          if (moduleCards[j].hidden) continue;
          var tr2 = moduleCards[j].querySelector(".module-trigger[aria-controls]");
          if (tr2) setModuleExpanded(tr2, shouldOpen);
        }
        syncToggleAllLabel();
      });
    }

    function applyModuleFilter() {
      var rawQuery = moduleSearchInput ? String(moduleSearchInput.value || "").trim() : "";
      var query = rawQuery.toLowerCase();
      var visibleCount = 0;

      for (var i = 0; i < moduleCards.length; i++) {
        var card = moduleCards[i];
        var haystack = (card.textContent || "").toLowerCase();
        var extraKeywords = (card.getAttribute("data-keywords") || "").toLowerCase();
        var matched = !query || haystack.indexOf(query) !== -1 || extraKeywords.indexOf(query) !== -1;
        card.hidden = !matched;
        if (matched) visibleCount++;
      }

      if (moduleSearchClear) moduleSearchClear.hidden = !rawQuery;
      if (modulesEmptyEl) modulesEmptyEl.hidden = visibleCount > 0;
      if (modulesCountEl) {
        modulesCountEl.textContent = rawQuery
          ? toBengaliDigits(visibleCount) + " / " + toBengaliDigits(moduleCards.length) + "টি মডিউল"
          : "মোট " + toBengaliDigits(moduleCards.length) + "টি মডিউল";
      }
      syncToggleAllLabel();
    }

    if (moduleSearchInput) {
      moduleSearchInput.addEventListener("input", applyModuleFilter);
      applyModuleFilter();
    }

    if (moduleSearchClear && moduleSearchInput) {
      moduleSearchClear.addEventListener("click", function () {
        moduleSearchInput.value = "";
        applyModuleFilter();
        moduleSearchInput.focus();
      });
    }

    if (modulesResetBtn && moduleSearchInput) {
      modulesResetBtn.addEventListener("click", function () {
        moduleSearchInput.value = "";
        applyModuleFilter();
        moduleSearchInput.focus();
      });
    }
  }

  // Scroll-Reveal (mobile-friendly threshold)
  var revealElements = document.querySelectorAll(".reveal-on-scroll");
  if (
    !prefersReducedMotion &&
    typeof window.IntersectionObserver === "function" &&
    revealElements.length > 0
  ) {
    document.documentElement.classList.add("js-reveal-ready");
    var revealObserver = new IntersectionObserver(function (entries) {
      for (var re = 0; re < entries.length; re++) {
        if (entries[re].isIntersecting) {
          entries[re].target.classList.add("is-visible");
          revealObserver.unobserve(entries[re].target);
        }
      }
    }, { threshold: 0.02, rootMargin: "0px 0px -10px 0px" });

    for (var rv = 0; rv < revealElements.length; rv++) {
      revealObserver.observe(revealElements[rv]);
    }
  }

  // Sticky Header Elevation, Scroll Progress & Back-to-Top
  var siteHeader = document.getElementById("siteHeader");
  var backToTop = document.getElementById("backToTop");

  function handleScrollEffects() {
    var scrollY = window.scrollY || window.pageYOffset || 0;
    if (siteHeader) siteHeader.classList.toggle("is-scrolled", scrollY > 12);
    var docHeight = document.documentElement.scrollHeight - window.innerHeight;
    var pct = docHeight > 0 ? Math.min(100, (scrollY / docHeight) * 100) : 0;
    document.documentElement.style.setProperty("--scroll-progress", pct.toFixed(2) + "%");
    if (backToTop) backToTop.hidden = scrollY < 420;
  }

  window.addEventListener("scroll", handleScrollEffects, { passive: true });
  handleScrollEffects();

  if (backToTop) {
    backToTop.addEventListener("click", function () {
      window.scrollTo({ top: 0, behavior: prefersReducedMotion ? "auto" : "smooth" });
    });
  }

  // Scrollspy Navigation
  var navLinks = document.querySelectorAll("[data-nav-link]");
  var spySectionIds = ["features", "dashboard-preview", "website", "security", "process", "pricing", "faq"];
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
      if (match) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
  }

  if (typeof window.IntersectionObserver === "function" && spySections.length > 0) {
    var spyObserver = new IntersectionObserver(function (entries) {
      for (var sp = 0; sp < entries.length; sp++) {
        if (entries[sp].isIntersecting && entries[sp].target.id) {
          setActiveNavSection(entries[sp].target.id);
        }
      }
    }, { rootMargin: "-28% 0px -60% 0px", threshold: 0 });

    for (var sc = 0; sc < spySections.length; sc++) {
      spyObserver.observe(spySections[sc]);
    }
  }

  // Mouse-follow spotlight on desktop cards
  if (
    !prefersReducedMotion &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(hover: hover) and (pointer: fine)").matches
  ) {
    var glowCards = document.querySelectorAll(".bento-card, .timeline-content, .security-item");
    for (var g = 0; g < glowCards.length; g++) {
      glowCards[g].addEventListener("mousemove", function (ev) {
        var rect = ev.currentTarget.getBoundingClientRect();
        ev.currentTarget.style.setProperty("--mx", ev.clientX - rect.left + "px");
        ev.currentTarget.style.setProperty("--my", ev.clientY - rect.top + "px");
      });
    }
  }

  // Subdomain Live Preview + Browser Mockup URL + Theme Switcher + Copy
  var slugInput = document.getElementById("slugTryInput");
  var slugHint = document.getElementById("slugTryHint");
  var browserMockupUrl = document.getElementById("browserMockupUrl");
  var routeHome = document.getElementById("routeHome");
  var routeAdmission = document.getElementById("routeAdmission");
  var routeDonate = document.getElementById("routeDonate");
  var routeLogin = document.getElementById("routeLogin");
  var subdomainCard = document.getElementById("subdomainCard");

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
    var displaySlug = clean || "jamia-madania";
    var base = "https://" + displaySlug + ".qawmierp.shop";

    if (browserMockupUrl) browserMockupUrl.textContent = base;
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
      slugHint.textContent = "চূড়ান্ত স্লাগটি নিবন্ধন আবেদনের সময় যাচাই করা হবে (ইংরেজি a–z, 0–9 ও হাইফেন)।";
      slugHint.classList.remove("is-error");
    }
  }

  if (slugInput) {
    slugInput.addEventListener("input", updateSubdomainPreview);
    updateSubdomainPreview();
  }

  var themeDots = document.querySelectorAll(".theme-dot");
  for (var td = 0; td < themeDots.length; td++) {
    themeDots[td].addEventListener("click", function (ev) {
      var btn = ev.currentTarget;
      var accent = btn.getAttribute("data-theme-color");
      var soft = btn.getAttribute("data-theme-soft");
      var border = btn.getAttribute("data-theme-border");
      for (var x = 0; x < themeDots.length; x++) {
        themeDots[x].classList.toggle("is-active", themeDots[x] === btn);
      }
      if (subdomainCard && accent && soft && border) {
        subdomainCard.style.setProperty("--preview-accent", accent);
        subdomainCard.style.setProperty("--preview-soft", soft);
        subdomainCard.style.setProperty("--preview-border", border);
      }
    });
  }

  function copyTextToClipboard(text, onDone) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(text).then(onDone).catch(function () { fallbackCopy(text, onDone); });
    } else {
      fallbackCopy(text, onDone);
    }
  }

  function fallbackCopy(text, onDone) {
    try {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      onDone();
    } catch (e) {}
  }

  var routeCodes = document.querySelectorAll(".mock-route-row code");
  for (var rc = 0; rc < routeCodes.length; rc++) {
    routeCodes[rc].setAttribute("title", "কপি করতে ক্লিক করুন");
    (function (el) {
      function triggerCopy() {
        var text = el.textContent || "";
        if (!text || el.classList.contains("is-copied")) return;
        copyTextToClipboard(text, function () {
          var original = text;
          el.classList.add("is-copied");
          el.textContent = "কপি হয়েছে ✓";
          window.setTimeout(function () {
            el.classList.remove("is-copied");
            el.textContent = original;
          }, 1200);
        });
      }
      el.addEventListener("click", triggerCopy);
      el.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          triggerCopy();
        }
      });
    })(routeCodes[rc]);
  }

  // Footer year
  var yearEl = document.getElementById("footerYear");
  if (yearEl) {
    var yr = new Date().getFullYear();
    if (yr >= 2026) yearEl.textContent = String(yr);
  }

  // YouTube lite facade: load iframe only on click
  var videoFacade = document.getElementById("videoFacade");
  var videoPlayBtn = document.getElementById("videoPlayBtn");
  if (videoFacade && videoPlayBtn) {
    videoPlayBtn.addEventListener("click", function () {
      var vid = videoFacade.getAttribute("data-video-id");
      if (!vid) return;
      var iframe = document.createElement("iframe");
      iframe.src = "https://www.youtube-nocookie.com/embed/" + vid + "?autoplay=1&rel=0";
      iframe.title = "QawmiERP টিউটোরিয়াল পর্ব ১";
      iframe.allow = "accelerometer; autoplay; encrypted-media; picture-in-picture";
      iframe.allowFullscreen = true;
      videoFacade.innerHTML = "";
      videoFacade.appendChild(iframe);
    });
  }
})();
