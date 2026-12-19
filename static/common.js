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
