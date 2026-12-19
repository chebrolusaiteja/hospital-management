const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let currentUser = null;
let patientsCache = [];
let chartPatients, chartDiseases;

function toast(msg, isError = false) {
  const el = document.createElement("div");
  el.className = `toast ${isError ? "error" : ""}`;
  el.textContent = msg;
  $("#toast-container").appendChild(el);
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

/* Modal */
function openModal(title, html) {
  $("#modal-title").textContent = title;
  $("#modal-body").innerHTML = html;
  $("#modal-overlay").classList.remove("hidden");
}
$("#modal-close").onclick = () => $("#modal-overlay").classList.add("hidden");

/* Theme */
if (localStorage.getItem("theme") === "dark") document.body.classList.add("dark");
$("#theme-toggle").onclick = () => {
  document.body.classList.toggle("dark");
  localStorage.setItem("theme", document.body.classList.contains("dark") ? "dark" : "light");
};

/* Tabs */
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll(".tab-btn, .tab-panel").forEach((e) => e.classList.remove("active"));
    btn.classList.add("active");
    $(`#tab-${btn.dataset.tab}`).classList.add("active");
  };
});

/* Auth */
async function checkAuth() {
  const { user } = await api("/api/me");
  if (user) {
    currentUser = user;
    $("#login-overlay").classList.add("hidden");
    $("#app").classList.remove("hidden");
    $("#role-badge").textContent = `${user.username} (${user.role})`;
    if (user.role === "Admin") $("#tab-staff-btn").classList.remove("hidden");
    loadAll();
  }
}

$("#login-form").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api("/api/login", {
      method: "POST",
      body: JSON.stringify({ username: $("#login-user").value, password: $("#login-pass").value }),
    });
    toast("Logged in");
    checkAuth();
  } catch (err) {
    toast(err.message, true);
  }
};

$("#logout-btn").onclick = async () => {
  await api("/api/logout", { method: "POST" });
  location.reload();
};

/* Dashboard */
async function loadDashboard() {
  const d = await api("/api/dashboard");
  $("#stat-patients").textContent = d.patients_count;
  $("#stat-doctors").textContent = d.doctors_count;
  $("#stat-today").textContent = d.today_appointments;
  $("#stat-emergencies").textContent = d.emergency_count;
  if (chartPatients) chartPatients.destroy();
  chartPatients = new Chart($("#chart-patients"), {
    type: "bar",
    data: {
      labels: d.patients_per_day.map((x) => x.day),
      datasets: [{ label: "Patients", data: d.patients_per_day.map((x) => x.count), backgroundColor: "#3b82f6" }],
    },
  });
  if (chartDiseases) chartDiseases.destroy();
  chartDiseases = new Chart($("#chart-diseases"), {
    type: "doughnut",
    data: {
      labels: d.common_diseases.map((x) => x.disease),
      datasets: [{ data: d.common_diseases.map((x) => x.count) }],
    },
  });
}

/* Patients */
async function loadPatients() {
  const q = encodeURIComponent($("#p-search").value);
  const rows = await api(`/api/patients?q=${q}`);
  patientsCache = rows;
  const canDelete = currentUser && (currentUser.role === "Admin" || currentUser.role === "Receptionist");
  $("#patients-body").innerHTML = rows
    .map(
      (p) => `<tr>
      <td>${p.id}</td><td>${esc(p.name)}</td><td>${p.age}</td><td>${esc(p.gender)}</td>
      <td>${esc(p.disease)}</td><td>${esc(p.phone || "")}</td>
      <td class="form-row">
        <button class="btn" onclick="editPatient(${p.id})">Edit</button>
        <button class="btn" onclick="viewHistory(${p.id})">History</button>
        <button class="btn" onclick="printInvoice(${p.id})">🖨️ Card</button>
        ${canDelete ? `<button class="btn danger" onclick="delPatient(${p.id})">Delete</button>` : ""}
      </td></tr>`
    )
    .join("");
  $("#a-patient").innerHTML = rows.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("");
}

window.editPatient = (id) => {
  const p = patientsCache.find((x) => x.id === id);
  if (!p) return;
  openModal(`Edit Patient #${p.id}`, `
    <form id="edit-p-form" class="modal-form">
      <input type="text" id="ep-name" value="${p.name}" required />
      <input type="number" id="ep-age" value="${p.age}" required />
      <select id="ep-gender">
        <option ${p.gender === "Male" ? "selected" : ""}>Male</option>
        <option ${p.gender === "Female" ? "selected" : ""}>Female</option>
        <option ${p.gender === "Other" ? "selected" : ""}>Other</option>
      </select>
      <input type="text" id="ep-disease" value="${p.disease}" required />
      <input type="text" id="ep-phone" value="${p.phone || ""}" placeholder="Phone" />
      <button type="submit" class="btn primary">Save Changes</button>
    </form>
  `);
  $("#edit-p-form").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api(`/api/patients/${id}`, {
        method: "PUT",
        body: JSON.stringify({
          name: $("#ep-name").value,
          age: $("#ep-age").value,
          gender: $("#ep-gender").value,
          disease: $("#ep-disease").value,
          phone: $("#ep-phone").value,
        }),
      });
      $("#modal-overlay").classList.add("hidden");
      toast("Patient updated");
      loadPatients();
      loadDashboard();
    } catch (err) {
      toast(err.message, true);
    }
  };
};

window.viewHistory = async (id) => {
  const p = patientsCache.find((x) => x.id === id);
  const rows = await api(`/api/patients/${id}/history`);
  const html = rows.length
    ? rows.map((a) => `<div class="step-item"><strong>${a.appointment_date}</strong> — Dr. ${a.doctor_name} (${a.specialization}) • <em>${a.status}</em><br/><span class="muted">${a.notes || "No notes"}</span></div>`).join("")
    : `<p class="muted">No past appointments found for ${p ? p.name : "this patient"}.</p>`;
  openModal(`Appointment History — ${p ? p.name : ""}`, `<div class="dsa-visual">${html}</div>`);
};

window.printInvoice = async (id) => {
  const p = patientsCache.find((x) => x.id === id);
  if (!p) return;
  const hist = await api(`/api/patients/${id}/history`);
  const lastDoc = hist.length ? `${hist[0].doctor_name} (${hist[0].specialization})` : "General OPD";
  openModal("🏥 MediCore Patient Card & Invoice", `
    <div class="invoice-box">
      <p><strong>Patient ID:</strong> #${p.id}</p>
      <p><strong>Name:</strong> ${p.name} (${p.age} yrs, ${p.gender})</p>
      <p><strong>Phone:</strong> ${p.phone || "N/A"}</p>
      <p><strong>Diagnosis:</strong> ${p.disease}</p>
      <p><strong>Consulting Doctor:</strong> ${lastDoc}</p>
      <hr/>
      <p><strong>Consultation Fee:</strong> $50.00</p>
      <p><strong>Registration &amp; Lab:</strong> $25.00</p>
      <p><strong>Total Due:</strong> $75.00</p>
    </div>
    <button class="btn primary no-print" style="margin-top:12px;" onclick="window.print()">🖨️ Print Now</button>
  `);
};

window.delPatient = async (id) => {
  try {
    await api(`/api/patients/${id}`, { method: "DELETE" });
    toast("Patient deleted");
    loadPatients();
    loadDashboard();
  } catch (err) {
    toast(err.message, true);
  }
};

$("#patient-form").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api("/api/patients", {
      method: "POST",
      body: JSON.stringify({
        name: $("#p-name").value,
        age: $("#p-age").value,
        gender: $("#p-gender").value,
        disease: $("#p-disease").value,
        phone: $("#p-phone").value,
      }),
    });
    e.target.reset();
    toast("Patient added");
    loadPatients();
    loadDashboard();
  } catch (err) {
    toast(err.message, true);
  }
};
$("#p-search").oninput = loadPatients;

/* Doctors */
async function loadDoctors() {
  const q = encodeURIComponent($("#d-search").value);
  const rows = await api(`/api/doctors?q=${q}`);
  $("#doctors-body").innerHTML = rows
    .map(
      (d) => `<tr>
      <td>${d.id}</td><td>${esc(d.name)}</td><td>${esc(d.specialization)}</td><td>${esc(d.phone || "")}</td>
      <td><span class="badge ${d.available ? "ok" : "off"}">${d.available ? "Available" : "Unavailable"}</span></td>
      <td><button class="btn" onclick="toggleDoc(${d.id})">Toggle</button></td></tr>`
    )
    .join("");
  $("#a-doctor").innerHTML = rows
    .filter((d) => d.available)
    .map((d) => `<option value="${d.id}">${esc(d.name)} (${esc(d.specialization)})</option>`)
    .join("");
}

window.toggleDoc = async (id) => {
  await api(`/api/doctors/${id}/availability`, { method: "PATCH" });
  toast("Doctor availability updated");
  loadDoctors();
};

$("#doctor-form").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api("/api/doctors", {
      method: "POST",
      body: JSON.stringify({ name: $("#d-name").value, specialization: $("#d-spec").value, phone: $("#d-phone").value }),
    });
    e.target.reset();
    toast("Doctor added");
    loadDoctors();
    loadDashboard();
  } catch (err) {
    toast(err.message, true);
  }
};
$("#d-search").oninput = loadDoctors;

/* Appointments */
async function loadAppts() {
  const q = encodeURIComponent($("#a-search").value);
  const today = $("#a-today").checked ? "true" : "false";
  const rows = await api(`/api/appointments?q=${q}&today=${today}`);
  $("#appts-body").innerHTML = rows
    .map((a) => {
      const cls = a.status === "Completed" ? "ok" : a.status === "Cancelled" ? "err" : "warn";
      return `<tr>
        <td>${a.id}</td><td>${a.patient_name}</td><td>${a.disease}</td><td>${a.doctor_name}</td>
        <td>${a.appointment_date}</td><td><span class="badge ${cls}">${a.status}</span></td>
        <td class="form-row">
          <button class="btn success" onclick="setApptStatus(${a.id}, 'Completed')">Complete</button>
          <button class="btn danger" onclick="setApptStatus(${a.id}, 'Cancelled')">Cancel</button>
        </td></tr>`;
    })
    .join("");
}

window.setApptStatus = async (id, status) => {
  await api(`/api/appointments/${id}`, { method: "PATCH", body: JSON.stringify({ status }) });
  toast(`Appointment marked ${status}`);
  loadAppts();
};

$("#appt-form").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api("/api/appointments", {
      method: "POST",
      body: JSON.stringify({
        patient_id: $("#a-patient").value,
        doctor_id: $("#a-doctor").value,
        appointment_date: $("#a-date").value,
        notes: $("#a-notes").value,
      }),
    });
    toast("Appointment booked");
    loadAppts();
    loadDashboard();
  } catch (err) {
    toast(err.message, true);
  }
};
$("#a-search").oninput = loadAppts;
$("#a-today").onchange = loadAppts;

/* Persisted C Queues (Emergency & OPD) */
function renderReport(op, res, targetEl) {
  if (!targetEl) return;
  const stepsHtml = (res.steps || [])
    .map((s, i) => `<div class="step-item"><strong>Step ${i + 1}:</strong> ${s}</div>`)
    .join("");
  let summary = "";
  if (op === "heap") {
    const list = res.result.length
      ? res.result.map((x, idx) => `${idx + 1}. ${esc(x.name)} (Severity ${x.priority})`).join(" | ")
      : "No patients waiting in emergency.";
    summary = `Emergency Queue (${res.result.length} waiting): ${list}`;
  } else if (op === "queue") {
    const list = res.result.length
      ? res.result.map((x) => `Token #${x.token} (${esc(x.name)})`).join(" → ")
      : "No patients waiting in OPD.";
    summary = `OPD Waiting Line (${res.result.length} waiting): ${list}`;
  }
  targetEl.innerHTML = `<div class="result-box">${summary}</div>${stepsHtml}`;
}

async function loadQueues() {
  const heapRes = await api("/api/queues/emergency");
  renderReport("heap", heapRes, $("#heap-out"));
  const opdRes = await api("/api/queues/opd");
  renderReport("queue", opdRes, $("#opd-out"));
}

$("#heap-push").onclick = async () => {
  const res = await api("/api/queues/emergency", {
    method: "POST",
    body: JSON.stringify({ action: "push", priority: $("#heap-prio").value, name: $("#heap-name").value || "Patient" }),
  });
  $("#heap-name").value = "";
  renderReport("heap", res, $("#heap-out"));
  loadDashboard();
};
$("#heap-pop").onclick = async () => {
  const res = await api("/api/queues/emergency", { method: "POST", body: JSON.stringify({ action: "pop" }) });
  renderReport("heap", res, $("#heap-out"));
  loadDashboard();
};

$("#opd-enq").onclick = async () => {
  const res = await api("/api/queues/opd", {
    method: "POST",
    body: JSON.stringify({ action: "enqueue", name: $("#opd-name").value || "Patient" }),
  });
  $("#opd-name").value = "";
  renderReport("queue", res, $("#opd-out"));
};
$("#opd-deq").onclick = async () => {
  const res = await api("/api/queues/opd", { method: "POST", body: JSON.stringify({ action: "dequeue" }) });
  renderReport("queue", res, $("#opd-out"));
};

/* Staff Accounts (Admin) */
async function loadStaff() {
  if (!currentUser || currentUser.role !== "Admin") return;
  const rows = await api("/api/users");
  $("#staff-body").innerHTML = rows
    .map((u) => `<tr><td>${u.id}</td><td>${u.username}</td><td><span class="badge">${u.role}</span></td></tr>`)
    .join("");
}

$("#staff-form").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api("/api/users", {
      method: "POST",
      body: JSON.stringify({ username: $("#u-name").value, password: $("#u-pass").value, role: $("#u-role").value }),
    });
    e.target.reset();
    toast("Staff account created");
    loadStaff();
  } catch (err) {
    toast(err.message, true);
  }
};

function loadAll() {
  loadDashboard();
  loadPatients();
  loadDoctors();
  loadAppts();
  loadQueues();
  loadStaff();
}

checkAuth();
