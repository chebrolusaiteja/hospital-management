const $ = (s) => document.querySelector(s);
let heapData = ["3:Alice", "1:Bob", "5:Charlie"];
let opdData = ["101:John", "102:Mary"];
let nextToken = 103;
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
    $("#login-overlay").classList.add("hidden");
    $("#app").classList.remove("hidden");
    $("#role-badge").textContent = `${user.username} (${user.role})`;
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
  $("#stat-doctors").textContent = d.doctors_count;
  $("#stat-today").textContent = d.today_appointments;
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
  $("#patients-body").innerHTML = rows
    .map(
      (p) => `<tr>
      <td>${p.id}</td><td>${p.name}</td><td>${p.age}</td><td>${p.gender}</td>
      <td>${p.disease}</td><td>${p.phone || ""}</td>
      <td>
        <button class="btn" onclick="window.print()">🖨️ Print</button>
        <button class="btn danger" onclick="delPatient(${p.id})">Delete</button>
      </td></tr>`
    )
    .join("");
  $("#a-patient").innerHTML = rows.map((p) => `<option value="${p.id}">${p.name}</option>`).join("");
}

window.delPatient = async (id) => {
  try {
    await api(`/api/patients/${id}`, { method: "DELETE" });
    toast("Patient deleted");
    loadPatients();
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
    .map((d) => `<tr><td>${d.id}</td><td>${d.name}</td><td>${d.specialization}</td><td>${d.phone || ""}</td></tr>`)
    .join("");
  $("#a-doctor").innerHTML = rows.map((d) => `<option value="${d.id}">${d.name} (${d.specialization})</option>`).join("");
}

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
    .map(
      (a) => `<tr><td>${a.id}</td><td>${a.patient_name}</td><td>${a.disease}</td><td>${a.doctor_name}</td><td>${a.appointment_date}</td><td>${a.status}</td></tr>`
    )
    .join("");
}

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

/* C Queues & DSA Lab */
function formatStepEnglish(op, step) {
  if (typeof step === "string") return step;
  if (op === "sort" && step.swap) {
    return `Swapped positions ${step.swap[0] + 1} and ${step.swap[1] + 1}. Current order: ${step.array.join(", ")}.`;
  }
  if (op === "bsearch" && step.mid !== undefined) {
    return `Checked middle position ${step.mid + 1} (ID ${step.mid_val}) while searching between positions ${step.low + 1} and ${step.high + 1}.`;
  }
  return String(step);
}

function renderReport(op, res, targetEl) {
  if (!targetEl) return;
  const stepsHtml = (res.steps || [])
    .map((s, i) => `<div class="step-item"><strong>Step ${i + 1}:</strong> ${formatStepEnglish(op, s)}</div>`)
    .join("");
  let summary = "";
  if (op === "heap") {
    const list = res.result.length
      ? res.result.map((x, idx) => `${idx + 1}. ${x.name} (Severity ${x.priority})`).join(" | ")
      : "No patients waiting in emergency.";
    summary = `Emergency Queue (${res.result.length} waiting): ${list}`;
  } else if (op === "queue") {
    const list = res.result.length
      ? res.result.map((x) => `Token #${x.token} (${x.name})`).join(" → ")
      : "No patients waiting in OPD.";
    summary = `OPD Waiting Line (${res.result.length} waiting): ${list}`;
  } else if (op === "sort") {
    summary = `Final Ordered List: ${res.result.join(", ")}`;
  } else if (op === "bsearch") {
    summary = res.result.found
      ? `Patient ID ${res.result.target} was found at position ${res.result.index + 1}.`
      : `Patient ID ${res.result.target} was not found in the records.`;
  } else if (op === "bst") {
    summary = `The patient record was ${res.result.found ? "found" : "not found"}. All indexed IDs in order: ${res.result.inorder.join(", ")}.`;
  } else if (op === "graph") {
    summary = `Fastest route: ${res.result.path.join(" → ")} (total walking distance: ${res.result.distance} units).`;
  } else if (op === "stack") {
    summary = res.result.length
      ? `Remaining recent actions: ${res.result.join(", ")}.`
      : "All recent actions have been undone.";
  }
  targetEl.innerHTML = `<div class="result-box">${summary}</div>${stepsHtml}`;
}

async function callDSA(op, args, outEl) {
  try {
    const res = await api(`/api/dsa/${op}`, { method: "POST", body: JSON.stringify({ args }) });
    renderReport(op, res, outEl || $("#dsa-visual"));
    return res;
  } catch (err) {
    toast(err.message, true);
  }
}

$("#heap-push").onclick = async () => {
  const res = await callDSA("heap", ["push", heapData.join(","), $("#heap-prio").value, $("#heap-name").value || "Patient"], $("#heap-out"));
  if (res) heapData = res.result.map((x) => `${x.priority}:${x.name}`);
};
$("#heap-pop").onclick = async () => {
  const res = await callDSA("heap", ["pop", heapData.join(",")], $("#heap-out"));
  if (res) heapData = res.result.map((x) => `${x.priority}:${x.name}`);
};

$("#opd-enq").onclick = async () => {
  const res = await callDSA("queue", ["enqueue", opdData.join(","), nextToken++, $("#opd-name").value || "Patient"], $("#opd-out"));
  if (res) opdData = res.result.map((x) => `${x.token}:${x.name}`);
};
$("#opd-deq").onclick = async () => {
  const res = await callDSA("queue", ["dequeue", opdData.join(",")], $("#opd-out"));
  if (res) opdData = res.result.map((x) => `${x.token}:${x.name}`);
};

$("#btn-sort").onclick = () => callDSA("sort", [$("#dsa-sort-in").value], $("#dsa-visual"));
$("#btn-bsearch").onclick = () => callDSA("bsearch", [$("#dsa-bs-arr").value, $("#dsa-bs-target").value], $("#dsa-visual"));
$("#btn-bst").onclick = () => callDSA("bst", [$("#dsa-bst-arr").value, $("#dsa-bst-target").value], $("#dsa-visual"));
$("#btn-graph").onclick = () => callDSA("graph", [$("#dsa-g-src").value, $("#dsa-g-dst").value], $("#dsa-visual"));
$("#btn-stack").onclick = () => callDSA("stack", [$("#dsa-stack-in").value, $("#dsa-stack-undo").value], $("#dsa-visual"));

function loadAll() {
  loadDashboard();
  loadPatients();
  loadDoctors();
  loadAppts();
}

checkAuth();
