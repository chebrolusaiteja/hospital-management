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

if ($("#change-pwd-btn")) {
  $("#change-pwd-btn").onclick = () => {
    openModal("Change My Password", `
      <form id="chpwd-form" class="modal-form">
        <input id="cp-old" type="password" placeholder="Current Password" required />
        <input id="cp-new" type="password" placeholder="New Password (min 4 chars)" minlength="4" required />
        <button type="submit" class="btn primary">Update Password</button>
      </form>
    `);
    $("#chpwd-form").onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api("/api/change-password", {
          method: "POST",
          body: JSON.stringify({ current_password: $("#cp-old").value, new_password: $("#cp-new").value }),
        });
        $("#modal-overlay").classList.add("hidden");
        toast("Password changed successfully");
      } catch (err) { toast(err.message, true); }
    };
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

/* Smooth count-up motion for KPI numbers when updated */
const kpiObserver = new MutationObserver((mutations) => {
  mutations.forEach((m) => {
    const el = m.target;
    if (!el.classList?.contains("stat-num") || el.dataset.animating) return;
    const raw = el.textContent.trim();
    const prefix = raw.startsWith("$") ? "$" : "";
    const target = parseFloat(raw.replace(/[^0-9.]/g, ""));
    if (isNaN(target) || target === 0) return;
    el.dataset.animating = "1";
    const start = performance.now();
    const step = (now) => {
      const p = Math.min((now - start) / 480, 1);
      const val = target * (1 - Math.pow(1 - p, 3));
      el.textContent = prefix + (raw.includes(".") ? val.toFixed(2) : Math.round(val));
      if (p < 1) requestAnimationFrame(step);
      else { el.textContent = raw; delete el.dataset.animating; }
    };
    requestAnimationFrame(step);
  });
});
document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll(".stat-num").forEach((el) => kpiObserver.observe(el, { childList: true, characterData: true, subtree: true }));
});
