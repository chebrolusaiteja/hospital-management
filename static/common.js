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
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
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
