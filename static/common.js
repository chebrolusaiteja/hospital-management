const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function toast(msg, isError = false) {
  const el = document.createElement("div");
  el.className = `toast ${isError ? "error" : ""}`;
  el.textContent = msg;
  $("#toast-container")?.appendChild(el);
  setTimeout(() => el.remove(), 3000);
}

async function api(url, opts = {}) {
  const csrf = document.querySelector('meta[name="csrf-token"]')?.content || "";
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", "X-CSRFToken": csrf, ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

function openModal(title, html) {
  $("#modal-title").textContent = title;
  $("#modal-body").innerHTML = html;
  $("#modal-overlay").classList.remove("hidden");
}
function confirmAction(message, onConfirm) {
  openModal("Confirm Action", `
    <p class="muted" style="margin-bottom:16px;">${esc(message)}</p>
    <div class="form-row" style="justify-content:flex-end;">
      <button type="button" class="btn" id="cfm-cancel">Cancel</button>
      <button type="button" class="btn danger" id="cfm-ok">Confirm</button>
    </div>
  `);
  $("#cfm-cancel").onclick = () => $("#modal-overlay").classList.add("hidden");
  $("#cfm-ok").onclick = async () => {
    $("#modal-overlay").classList.add("hidden");
    await onConfirm();
  };
}
if ($("#modal-close")) {
  $("#modal-close").onclick = () => $("#modal-overlay").classList.add("hidden");
}

if (localStorage.getItem("theme") === "dark") document.body.classList.add("dark");
if ($("#theme-toggle")) {
  $("#theme-toggle").onclick = () => {
    document.body.classList.toggle("dark");
    localStorage.setItem("theme", document.body.classList.contains("dark") ? "dark" : "light");
  };
}

if ($("#logout-btn")) {
  $("#logout-btn").onclick = async () => {
    await api("/api/logout", { method: "POST" });
    location.href = "/login";
  };
}

document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll(".nav-btn, .panel").forEach((e) => e.classList.remove("active"));
    btn.classList.add("active");
    $(`#panel-${btn.dataset.panel}`)?.classList.add("active");
  };
});

function statusBadge(status) {
  const cls = status === "Completed" || status === "Approved" || status === "Assigned"
    ? "ok"
    : status === "Cancelled" || status === "Rejected"
    ? "err"
    : "warn";
  return `<span class="badge ${cls}">${esc(status)}</span>`;
}

function renderQueueReport(op, res, targetEl) {
  if (!targetEl) return;
  const stepsHtml = (res.steps || [])
    .map((s, i) => `<div class="step-item"><strong>Step ${i + 1}:</strong> ${esc(s)}</div>`)
    .join("");
  let summary = "";
  if (op === "heap") {
    const list = res.result.length
      ? res.result.map((x, idx) => `${idx + 1}. ${esc(x.name)} (Severity ${x.priority})`).join(" | ")
      : "No patients waiting in emergency.";
    summary = `Emergency Queue (${res.result.length} waiting): ${list}`;
  } else {
    const list = res.result.length
      ? res.result.map((x) => `Token #${x.token} (${esc(x.name)})`).join(" → ")
      : "No patients waiting in OPD.";
    summary = `OPD Waiting Line (${res.result.length} waiting): ${list}`;
  }
  targetEl.innerHTML = `<div class="result-box">${summary}</div>${stepsHtml}`;
}

function openPayModal(aid, onDone) {
  openModal(`Collect Payment — Appointment #${aid}`, `
    <form id="pay-modal-form" class="modal-form">
      <label class="muted">Consultation Fee ($)</label>
      <input id="pm-cons" type="number" step="0.01" value="50.00" required />
      <label class="muted">Lab / Procedure Fee ($)</label>
      <input id="pm-lab" type="number" step="0.01" value="0.00" required />
      <button type="submit" class="btn success">Confirm Payment</button>
    </form>
  `);
  $("#pay-modal-form").onsubmit = async (e) => {
    e.preventDefault();
    await api(`/api/appointments/${aid}/pay`, {
      method: "PATCH",
      body: JSON.stringify({ consultation_fee: $("#pm-cons").value, lab_fee: $("#pm-lab").value }),
    });
    $("#modal-overlay").classList.add("hidden");
    toast("Payment recorded");
    if (onDone) onDone();
  };
}

/* Auto-wrap tables for mobile scroll & ensure accessible labels on placeholder-only inputs */
document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll("table").forEach((tbl) => {
    if (!tbl.parentElement.classList.contains("table-wrap")) {
      const wrap = document.createElement("div");
      wrap.className = "table-wrap";
      tbl.parentNode.insertBefore(wrap, tbl);
      wrap.appendChild(tbl);
    }
  });
  document.querySelectorAll("input, select, textarea").forEach((el) => {
    if (!el.getAttribute("aria-label")) {
      const label = el.getAttribute("placeholder") || el.id || "Input";
      el.setAttribute("aria-label", label);
    }
  });
});


// ---------- Multilingual Care Assistant ----------
(() => {
  const fab = document.getElementById("ast-fab");
  const box = document.getElementById("assistant-box");
  const closeBtn = document.getElementById("ast-close");
  const langSel = document.getElementById("ast-lang");
  const log = document.getElementById("ast-log");
  const form = document.getElementById("ast-form");
  const input = document.getElementById("ast-input");
  if (!fab || !box || !log) return;

  const I18N = {
    en: {
      greet: "Hello! I am the MediCore Assistant. Choose a language above or ask about appointments, prescriptions, labs, or hospital facilities.",
      book: "To book a visit, go to Overview & Visits, pick your date, preferred department, and symptoms, then click Request Appointment.",
      rx: "Open Prescriptions or Lab & Diagnostics in the left sidebar to view your medications, lab results, or download your Health Summary.",
      emerg: "Open Hospital Facilities in the sidebar for live Ward & Bed availability, 24/7 Emergency queue, OPD tokens, and Specialist Directory.",
      fallback: "I can help with booking appointments, prescriptions, lab results, billing invoices, and hospital facilities. Try the quick buttons above!",
    },
    hi: {
      greet: "नमस्ते! मैं MediCore सहायक हूँ। ऊपर अपनी भाषा चुनें या अपॉइंटमेंट, दवाइयों, लैब रिपोर्ट और अस्पताल की सुविधाओं के बारे में पूछें।",
      book: "अपॉइंटमेंट बुक करने के लिए 'Overview & Visits' पर जाएं, तारीख, विभाग और लक्षण चुनें और 'Request Appointment' दबाएं।",
      rx: "अपनी दवाइयाँ और लैब रिपोर्ट देखने के लिए बाईं ओर 'Prescriptions' या 'Lab & Diagnostics' खोलें।",
      emerg: "वार्ड और बेड की उपलब्धता, 24/7 इमरजेंसी और डॉक्टरों की सूची देखने के लिए 'Hospital Facilities' खोलें।",
      fallback: "मैं अपॉइंटमेंट, प्रिस्क्रिप्शन, लैब रिपोर्ट, बिल और अस्पताल सुविधाओं में मदद कर सकता हूँ। ऊपर दिए गए बटन आज़माएं!",
    },
    te: {
      greet: "నమస్కారం! నేను MediCore సహాయకుడిని. పైన మీ భాషను ఎంచుకోండి లేదా అపాయింట్‌మెంట్లు, మందులు, ల్యాబ్ రిపోర్టులు మరియు ఆసుపత్రి సౌకర్యాల గురించి అడగండి.",
      book: "అపాయింట్‌మెంట్ బుక్ చేయడానికి 'Overview & Visits' లో తేదీ, విభాగం మరియు లక్షణాలు నమోదు చేసి 'Request Appointment' క్లిక్ చేయండి.",
      rx: "మీ మందులు మరియు ల్యాబ్ ఫలితాలను చూడటానికి ఎడమవైపు 'Prescriptions' లేదా 'Lab & Diagnostics' తెరవండి.",
      emerg: "వార్డు & బెడ్ల లభ్యత, 24/7 ఎమర్జెన్సీ మరియు డాక్టర్ల వివరాల కోసం 'Hospital Facilities' చూడండి.",
      fallback: "అపాయింట్‌మెంట్లు, ప్రిస్క్రిప్షన్లు, ల్యాబ్ రిపోర్టులు, బిల్లులు మరియు ఆసుపత్రి సౌకర్యాలపై నేను సహాయం చేయగలను!",
    },
    ta: {
      greet: "வணக்கம்! நான் MediCore உதவியாளர். மேலே உங்கள் மொழியைத் தேர்ந்தெடுத்து, சந்திப்புகள், மருந்துகள், ஆய்வக முடிவுகள் பற்றி கேளுங்கள்.",
      book: "சந்திப்பு முன்பதிவு செய்ய 'Overview & Visits' பகுதியில் தேதி, துறை மற்றும் அறிகுறிகளை உள்ளிட்டு 'Request Appointment' அழுத்தவும்.",
      rx: "உங்கள் மருந்துகள் மற்றும் ஆய்வக முடிவுகளைப் பார்க்க 'Prescriptions' அல்லது 'Lab & Diagnostics' திறக்கவும்.",
      emerg: "வார்டு படுக்கை விவரங்கள், 24/7 அவசர சிகிச்சை மற்றும் மருத்துவர் பட்டியலுக்கு 'Hospital Facilities' பார்க்கவும்.",
      fallback: "சந்திப்புகள், மருந்துச் சீட்டுகள், ஆய்வக அறிக்கைகள் மற்றும் மருத்துவமனை வசதிகள் குறித்து நான் உதவ முடியும்!",
    },
    es: {
      greet: "¡Hola! Soy el Asistente de MediCore. Elige tu idioma arriba o pregunta sobre citas, recetas, análisis o instalaciones.",
      book: "Para pedir una cita, ve a Overview & Visits, elige fecha, departamento y síntomas, y pulsa Request Appointment.",
      rx: "Abre Prescriptions o Lab & Diagnostics en el menú izquierdo para ver tus medicamentos, resultados o descargar tu resumen.",
      emerg: "Abre Hospital Facilities para ver camas disponibles, urgencias 24/7, cola OPD y el directorio de especialistas.",
      fallback: "Puedo ayudarte con citas, recetas, análisis, facturas e instalaciones del hospital.",
    },
    fr: {
      greet: "Bonjour ! Je suis l'assistant MediCore. Choisissez votre langue ci-dessus ou posez une question sur les rendez-vous, ordonnances ou services.",
      book: "Pour prendre rendez-vous, allez dans Overview & Visits, choisissez la date, le service et vos symptômes, puis cliquez sur Request Appointment.",
      rx: "Ouvrez Prescriptions ou Lab & Diagnostics dans le menu pour voir vos ordonnances, analyses ou télécharger votre dossier.",
      emerg: "Ouvrez Hospital Facilities pour voir les lits disponibles, les urgences 24/7 et l'annuaire des spécialistes.",
      fallback: "Je peux vous aider pour les rendez-vous, ordonnances, analyses, factures et services de l'hôpital.",
    },
    ar: {
      greet: "مرحباً! أنا مساعد MediCore. اختر لغتك أعلاه أو اسأل عن المواعيد والوصفات الطبية والمختبر ومرافق المستشفى.",
      book: "لحجز موعد، انتقل إلى Overview & Visits واختر التاريخ والقسم والأعراض ثم اضغط Request Appointment.",
      rx: "افتح Prescriptions أو Lab & Diagnostics في القائمة لعرض الأدوية ونتائج المختبر.",
      emerg: "افتح Hospital Facilities لمعرفة الأسرّة المتاحة والطوارئ على مدار الساعة ودليل الأطباء.",
      fallback: "يمكنني مساعدتك في حجز المواعيد والوصفات الطبية والفواتير ومرافق المستشفى.",
    },
    kn: {
      greet: "ನಮಸ್ಕಾರ! ನಾನು MediCore ಸಹಾಯಕ. ಮೇಲೆ ನಿಮ್ಮ ಭಾಷೆಯನ್ನು ಆಯ್ಕೆಮಾಡಿ ಅಥವಾ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್, ಔಷಧಿ ಮತ್ತು ಆಸ್ಪತ್ರೆ ಸೌಲಭ್ಯಗಳ ಬಗ್ಗೆ ಕೇಳಿ.",
      book: "ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಬುಕ್ ಮಾಡಲು 'Overview & Visits' ಗೆ ಹೋಗಿ ದಿನಾಂಕ, ವಿಭಾಗ ಮತ್ತು ಲಕ್ಷಣಗಳನ್ನು ನಮೂದಿಸಿ.",
      rx: "ನಿಮ್ಮ ಔಷಧಿಗಳು ಮತ್ತು ಲ್ಯಾಬ್ ವರದಿಗಳನ್ನು ನೋಡಲು 'Prescriptions' ಅಥವಾ 'Lab & Diagnostics' ತೆರೆಯಿರಿ.",
      emerg: "ವಾರ್ಡ್ ಹಾಸಿಗೆಗಳು, 24/7 ತುರ್ತು ಚಿಕಿತ್ಸೆ ಮತ್ತು ವೈದ್ಯರ ಪಟ್ಟಿಗಾಗಿ 'Hospital Facilities' ನೋಡಿ.",
      fallback: "ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್, ಪ್ರಿಸ್ಕ್ರಿಪ್ಷನ್, ಲ್ಯಾಬ್ ವರದಿಗಳು ಮತ್ತು ಆಸ್ಪತ್ರೆ ಸೌಲಭ್ಯಗಳ ಕುರಿತು ನಾನು ಸಹಾಯ ಮಾಡಬಲ್ಲೆ!",
    },
    ml: {
      greet: "നമസ്കാരം! ഞാൻ MediCore സഹായിയാണ്. മുകളിൽ നിങ്ങളുടെ ഭാഷ തിരഞ്ഞെടുക്കുക അല്ലെങ്കിൽ അപ്പോയിന്റ്മെന്റുകളെയും സൗകര്യങ്ങളെയും കുറിച്ച് ചോദിക്കുക.",
      book: "അപ്പോയിന്റ്മെന്റ് ബുക്ക് ചെയ്യാൻ 'Overview & Visits' തുറന്ന് തീയതിയും വിഭാഗവും ലക്ഷണങ്ങളും നൽകുക.",
      rx: "നിങ്ങളുടെ മരുന്നുകളും ലാബ് ഫലങ്ങളും കാണാൻ 'Prescriptions' അല്ലെങ്കിൽ 'Lab & Diagnostics' തുറക്കുക.",
      emerg: "വാർഡ് ബെഡുകൾ, 24/7 എമർജൻസി, ഡോക്ടർമാരുടെ വിവരങ്ങൾ എന്നിവയ്ക്കായി 'Hospital Facilities' കാണുക.",
      fallback: "അപ്പോയിന്റ്മെന്റുകൾ, മരുന്നുകൾ, ലാബ് റിപ്പോർട്ടുകൾ, ബില്ലുകൾ എന്നിവയിൽ എനിക്ക് സഹായിക്കാനാകും!",
    },
    bn: {
      greet: "নমস্কার! আমি MediCore সহকারী। উপরে আপনার ভাষা বেছে নিন অথবা অ্যাপয়েন্টমেন্ট, ওষুধ, ল্যাব রিপোর্ট এবং হাসপাতালের সুবিধা সম্পর্কে জিজ্ঞাসা করুন।",
      book: "অ্যাপয়েন্টমেন্ট বুক করতে 'Overview & Visits'-এ গিয়ে তারিখ, বিভাগ এবং লক্ষণ লিখে 'Request Appointment' ক্লিক করুন।",
      rx: "আপনার ওষুধ এবং ল্যাব রিপোর্ট দেখতে 'Prescriptions' বা 'Lab & Diagnostics' খুলুন।",
      emerg: "ওয়ার্ড বেড, ২৪/৭ ইমার্জেন্সি এবং ডাক্তারদের তালিকার জন্য 'Hospital Facilities' দেখুন।",
      fallback: "আমি অ্যাপয়েন্টমেন্ট, প্রেসক্রিপশন, ল্যাব রিপোর্ট, বিল এবং হাসপাতালের সুবিধা নিয়ে সাহায্য করতে পারি!",
    },
    mr: {
      greet: "नमस्कार! मी MediCore सहाय्यक आहे. वर तुमची भाषा निवडा किंवा अपॉइंटमेंट, औषधे, लॅब रिपोर्ट आणि रुग्णालय सुविधांबद्दल विचारा.",
      book: "अपॉइंटमेंट बुक करण्यासाठी 'Overview & Visits' मध्ये तारीख, विभाग आणि लक्षणे भरून 'Request Appointment' दाबा.",
      rx: "तुमची औषधे आणि लॅब रिपोर्ट पाहण्यासाठी 'Prescriptions' किंवा 'Lab & Diagnostics' उघडा.",
      emerg: "वॉर्ड बेड्स, 24/7 इमर्जन्सी आणि डॉक्टरांच्या माहितीसाठी 'Hospital Facilities' पहा.",
      fallback: "मी अपॉइंटमेंट, प्रिस्क्रिप्शन, लॅब रिपोर्ट, बिले आणि रुग्णालय सुविधांबाबत मदत करू शकतो!",
    },
    gu: {
      greet: "નમસ્તે! હું MediCore સહાયક છું. ઉપર તમારી ભાષા પસંદ કરો અથવા એપોઇન્ટમેન્ટ, દવાઓ, લેબ રિપોર્ટ અને હોસ્પિટલ સુવિધાઓ વિશે પૂછો.",
      book: "એપોઇન્ટમેન્ટ બુક કરવા માટે 'Overview & Visits' માં તારીખ, વિભાગ અને લક્ષણો દાખલ કરી 'Request Appointment' દબાવો.",
      rx: "તમારી દવાઓ અને લેબ રિપોર્ટ જોવા માટે 'Prescriptions' અથવા 'Lab & Diagnostics' ખોલો.",
      emerg: "વોર્ડ બેડ, 24/7 ઇમરજન્સી અને ડોક્ટરોની યાદી માટે 'Hospital Facilities' જુઓ.",
      fallback: "હું એપોઇન્ટમેન્ટ, પ્રિસ્ક્રિપ્શન, લેબ રિપોર્ટ, બિલ અને હોસ્પિટલ સુવિધાઓમાં મદદ કરી શકું છું!",
    },
    pa: {
      greet: "ਸਤ ਸ੍ਰੀ ਅਕਾਲ! ਮੈਂ MediCore ਸਹਾਇਕ ਹਾਂ। ਉੱਪਰ ਆਪਣੀ ਭਾਸ਼ਾ ਚੁਣੋ ਜਾਂ ਅਪਾਇੰਟਮੈਂਟ, ਦਵਾਈਆਂ, ਲੈਬ ਰਿਪੋਰਟ ਅਤੇ ਹਸਪਤਾਲ ਦੀਆਂ ਸਹੂਲਤਾਂ ਬਾਰੇ ਪੁੱਛੋ।",
      book: "ਅਪਾਇੰਟਮੈਂਟ ਬੁੱਕ ਕਰਨ ਲਈ 'Overview & Visits' ਵਿੱਚ ਮਿਤੀ, ਵਿਭਾਗ ਅਤੇ ਲੱਛਣ ਭਰ ਕੇ 'Request Appointment' ਦਬਾਓ।",
      rx: "ਆਪਣੀਆਂ ਦਵਾਈਆਂ ਅਤੇ ਲੈਬ ਰਿਪੋਰਟਾਂ ਦੇਖਣ ਲਈ 'Prescriptions' ਜਾਂ 'Lab & Diagnostics' ਖੋਲ੍ਹੋ।",
      emerg: "ਵਾਰਡ ਬੈੱਡ, 24/7 ਐਮਰਜੈਂਸੀ ਅਤੇ ਡਾਕਟਰਾਂ ਦੀ ਸੂਚੀ ਲਈ 'Hospital Facilities' ਦੇਖੋ।",
      fallback: "ਮੈਂ ਅਪਾਇੰਟਮੈਂਟ, ਦਵਾਈਆਂ, ਲੈਬ ਰਿਪੋਰਟਾਂ, ਬਿੱਲਾਂ ਅਤੇ ਹਸਪਤਾਲ ਦੀਆਂ ਸਹੂਲਤਾਂ ਵਿੱਚ ਮਦਦ ਕਰ ਸਕਦਾ ਹਾਂ!",
    },
  };

  function addMsg(text, isUser = false) {
    const div = document.createElement("div");
    div.style.cssText = `padding:8px 11px;border-radius:10px;max-width:90%;${
      isUser
        ? "align-self:flex-end;background:var(--primary);color:#fff;"
        : "align-self:flex-start;background:var(--surface-2);border:1px solid var(--border);"
    }`;
    div.textContent = text;
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
  }

  function replyTopic(topic) {
    const dict = I18N[langSel.value] || I18N.en;
    const uname = box.dataset.userName ? `${box.dataset.userName} — ` : "";
    const msg = topic === "greet" ? `${uname}${dict.greet}` : (dict[topic] || dict.fallback);
    addMsg(msg, false);
  }

  fab.addEventListener("click", () => {
    box.classList.toggle("hidden");
    if (!log.children.length) replyTopic("greet");
  });
  closeBtn?.addEventListener("click", () => box.classList.add("hidden"));
  langSel?.addEventListener("change", () => {
    log.innerHTML = "";
    replyTopic("greet");
  });
  box.querySelectorAll(".ast-q").forEach((btn) => {
    btn.addEventListener("click", () => {
      addMsg(btn.textContent, true);
      replyTopic(btn.dataset.topic);
    });
  });
  form?.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) return;
    addMsg(q, true);
    input.value = "";
    const low = q.toLowerCase();
    if (low.includes("book") || low.includes("appoint") || low.includes("visit") || low.includes("cita") || low.includes("rendez")) replyTopic("book");
    else if (low.includes("rx") || low.includes("presc") || low.includes("lab") || low.includes("med") || low.includes("test")) replyTopic("rx");
    else if (low.includes("bed") || low.includes("emerg") || low.includes("facil") || low.includes("doc") || low.includes("ward")) replyTopic("emerg");
    else replyTopic("fallback");
  });
})();
