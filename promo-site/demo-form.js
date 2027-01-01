(function () {
  "use strict";

  // ===== EmailJS config — বস key দিলে এখানে বসবে =====
  // Public Key / Service ID / Template ID public, code-এ রাখা যায়।
  var EMAILJS_CONFIG = {
    publicKey: "-lc1xwxWp2UGJB0c2",
    serviceId: "service_5s9jwo4",
    notificationTemplateId: "template_tijw704", // আমাদের কাছে যাবে (template-এ To ঠিক করা)
    autoReplyTemplateId: "template_bk1l9xg" // আবেদনকারীর কাছে ধন্যবাদ + WhatsApp 01600989555
  };
  var WHATSAPP_NUMBER = "8801600989555";
  // ===== Google Sheet — app-side endpoint, signup sheet-এর আলাদা DemoRequests tab-এ লেখে =====
  // ব্যর্থ হলেও form ভাঙবে না (EmailJS/WhatsApp পথ চলবে)।
  var SHEET_WEBHOOK_URL = "https://signup.qawmierp.shop/api/demo-request";

  var form = document.getElementById("demoRequestForm");
  if (!form) return;
  var btn = document.getElementById("demoSubmitBtn");
  var errBox = document.getElementById("demoFormError");
  var okBox = document.getElementById("demoFormSuccess");
  var waBtn = document.getElementById("demoWhatsAppFallback");
  var lastSubmit = 0;

  // Preset বার্তা: chip চাপলে textarea-তে বসে, তারপর নিজের মতো বদলে লেখা যায়
  var messageBox = document.getElementById("demoMessage");
  var chips = form.querySelectorAll(".demo-chip");
  chips.forEach(function (chip) {
    chip.addEventListener("click", function () {
      chips.forEach(function (c) { c.classList.remove("active"); });
      chip.classList.add("active");
      if (messageBox) { messageBox.value = chip.getAttribute("data-preset"); messageBox.focus(); }
    });
  });
  if (messageBox) messageBox.addEventListener("input", function () {
    chips.forEach(function (c) {
      if (messageBox.value !== c.getAttribute("data-preset")) c.classList.remove("active");
    });
  });

  function toEnglishDigits(s) {
    return String(s || "").replace(/[০-৯]/g, function (d) {
      return "০১২৩৪৫৬৭৮৯".indexOf(d);
    });
  }

  function normalizeBdPhone(raw) {
    var p = toEnglishDigits(raw).replace(/[\s\-()]/g, "");
    if (p.indexOf("+880") === 0) p = "0" + p.slice(4);
    else if (p.indexOf("880") === 0 && p.length === 13) p = "0" + p.slice(3);
    return /^01[3-9]\d{8}$/.test(p) ? p : null;
  }

  function showError(msg) {
    errBox.textContent = msg;
    errBox.hidden = false;
    okBox.hidden = true;
  }

  function whatsAppLink(data) {
    var text =
      "আসসালামু আলাইকুম, ফ্রি ডেমো চাই।\n" +
      "মাদরাসা: " + data.madrasa_name + "\n" +
      "নাম: " + data.contact_person + "\n" +
      "মোবাইল: " + data.phone + "\n" +
      "Email: " + data.email +
      (data.student_count ? "\nছাত্রসংখ্যা: " + data.student_count : "") +
      (data.message ? "\nবার্তা: " + data.message : "");
    return "https://wa.me/" + WHATSAPP_NUMBER + "?text=" + encodeURIComponent(text);
  }

  function offerWhatsApp(data, msg) {
    showError(msg);
    waBtn.href = whatsAppLink(data);
    waBtn.hidden = false;
  }

  function sendEmailJs(templateId, params) {
    return fetch("https://api.emailjs.com/api/v1.0/email/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        service_id: EMAILJS_CONFIG.serviceId,
        template_id: templateId,
        user_id: EMAILJS_CONFIG.publicKey,
        template_params: params
      })
    }).then(function (res) {
      if (!res.ok) throw new Error("EmailJS " + res.status);
      return res;
    });
  }

  function sendToSheet(data) {
    if (!SHEET_WEBHOOK_URL) return; // placeholder খালি — form ভাঙবে না
    try {
      fetch(SHEET_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          submitted_at: new Date().toISOString(),
          madrasa_name: data.madrasa_name,
          contact_person: data.contact_person,
          phone: data.phone,
          email: data.email,
          student_count: data.student_count || "",
          message: data.message || "",
          source: "qawmierp.shop demo form"
        })
      }).catch(function () { /* Sheet ব্যর্থ হলেও আবেদন আটকাবে না */ });
    } catch (e) { /* ignore */ }
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    errBox.hidden = true;
    okBox.hidden = true;

    var fd = new FormData(form);
    if (String(fd.get("company_website") || "").trim()) return; // honeypot: bot

    var data = {
      madrasa_name: String(fd.get("madrasa_name") || "").trim(),
      contact_person: String(fd.get("contact_person") || "").trim(),
      phone: normalizeBdPhone(fd.get("phone")),
      email: String(fd.get("email") || "").trim(),
      student_count: String(fd.get("student_count") || "").trim(),
      message: String(fd.get("message") || "").trim()
    };

    if (!data.madrasa_name) return showError("মাদরাসার নাম দিন।");
    if (!data.contact_person) return showError("যোগাযোগের ব্যক্তির নাম দিন।");
    if (!data.phone) return showError("সঠিক বাংলাদেশি মোবাইল নম্বর দিন (যেমন 01XXXXXXXXX)।");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) return showError("সঠিক email দিন।");

    var now = Date.now();
    if (now - lastSubmit < 60000) {
      return offerWhatsApp(data, "একটু আগে আবেদন পাঠানো হয়েছে। জরুরি হলে WhatsApp করুন।");
    }

    sendToSheet(data); // প্রতিটা বৈধ আবেদন Sheet-এও যাবে (URL বসানো থাকলে)

    var configured =
      EMAILJS_CONFIG.publicKey && EMAILJS_CONFIG.serviceId &&
      EMAILJS_CONFIG.notificationTemplateId && EMAILJS_CONFIG.autoReplyTemplateId;

    if (!configured) {
      // Key এখনো বসেনি — ভাঙা form নয়, WhatsApp বিকল্পে পাঠাও
      return offerWhatsApp(data, "আবেদনটি WhatsApp-এ পাঠান, আমরা যোগাযোগ করব।");
    }

    btn.disabled = true;
    var originalText = btn.textContent;
    btn.textContent = "পাঠানো হচ্ছে…";

    var params = {
      madrasa_name: data.madrasa_name,
      contact_person: data.contact_person,
      phone: data.phone,
      email: data.email,
      reply_to: data.email,
      contact_email: "MuslimsLibrary@proton.me",
      student_count: data.student_count || "জানানো হয়নি",
      message: data.message || "-",
      whatsapp_number: "01600989555"
    };

    sendEmailJs(EMAILJS_CONFIG.notificationTemplateId, params)
      .then(function () {
        return sendEmailJs(EMAILJS_CONFIG.autoReplyTemplateId, params).catch(function () {
          return null; // auto-reply ব্যর্থ হলেও আবেদন পৌঁছেছে
        });
      })
      .then(function () {
        lastSubmit = Date.now();
        okBox.textContent = "ধন্যবাদ! আপনার আবেদন পেয়েছি। শীঘ্রই যোগাযোগ করা হবে। জরুরি হলে WhatsApp করুন 01600989555 (সকাল ৯টা – রাত ৯টা)।";
        okBox.hidden = false;
        waBtn.hidden = true;
        form.reset(); chips.forEach(function (c) { c.classList.remove("active"); });
      })
      .catch(function () {
        offerWhatsApp(data, "দুঃখিত, আবেদন পাঠানো যায়নি। WhatsApp-এ পাঠান, আমরা যোগাযোগ করব।");
      })
      .then(function () {
        btn.disabled = false;
        btn.textContent = originalText;
      });
  });
})();
