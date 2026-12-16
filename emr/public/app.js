// Chendure Dental Care app: one app for patients and clinic staff.
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const view = $("#view");
const state = { staff: null, patient: null, treatments: [] };

// ---------- helpers ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => "₹" + Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const nice = (d) => { if (!d) return ""; const [y, m, x] = d.split("-").map(Number); return `${x} ${MON[m - 1]} ${y}`; };
const today = (o = 0) => new Date(Date.now() + 5.5 * 3600e3 + o * 86400e3).toISOString().slice(0, 10);
const t12 = (t) => {
  if (!/^\d{2}:\d{2}$/.test(t || "")) return esc(t || "");
  let [h, m] = t.split(":").map(Number); const ap = h >= 12 ? "PM" : "AM"; h = h % 12 || 12;
  return `${h}:${String(m).padStart(2, "0")} ${ap}`;
};
const STATUS = { booked: "Booked", confirmed: "Confirmed", arrived: "Arrived", done: "Done", cancelled: "Cancelled", no_show: "No-show" };
const SOURCE = { nethra: "Nethra call", website: "Website", patient_app: "App", reception: "Reception" };
const isDoctor = () => state.staff && ["doctor", "admin"].includes(state.staff.role);

async function api(method, url, body) {
  const res = await fetch("/api" + url, {
    method, credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch (_) {}
  if (res.status === 401 && !url.includes("/login") && !url.includes("/verify") && !url.includes("/me")) {
    state.staff = state.patient = null; go("#/");
  }
  if (!res.ok) throw new Error(data.error || "Something went wrong");
  return data;
}

let toastTimer;
function toast(msg, err) {
  const t = $("#toast"); t.textContent = msg; t.className = "toast" + (err ? " err" : "");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add("hidden"), 3200);
}

function openModal(html) { $("#sheet").innerHTML = html; $("#modal").classList.remove("hidden"); }
function closeModal() { $("#modal").classList.add("hidden"); $("#sheet").innerHTML = ""; }
$("#modal").addEventListener("click", (e) => { if (e.target.id === "modal") closeModal(); });

const form = (el) => Object.fromEntries(new FormData(el).entries());

// Run an action, show errors, and keep the button from double-clicking
async function act(btn, fn) {
  if (btn) btn.disabled = true;
  try { await fn(); } catch (e) { toast(e.message, true); } finally { if (btn) btn.disabled = false; }
}

// ---------- routing ----------
function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }
window.addEventListener("hashchange", render);

const routes = [
  [/^#\/$/, welcome],
  [/^#\/patient\/login$/, patientLogin],
  [/^#\/me$/, patientHome],
  [/^#\/staff\/login$/, staffLogin],
  [/^#\/staff\/today$/, staffToday],
  [/^#\/staff\/patients$/, staffPatients],
  [/^#\/staff\/patient\/([\w-]+)(?:\/(\w+))?$/, staffPatient],
  [/^#\/staff\/more$/, staffMore],
];

async function render() {
  const h = location.hash || "#/";
  closeModal();
  for (const [re, fn] of routes) {
    const m = h.match(re);
    if (m) { try { await fn(...m.slice(1)); } catch (e) { view.innerHTML = `<div class="card alert">${esc(e.message)}</div>`; } return; }
  }
  go("#/");
}

function header() {
  const who = $("#who");
  if (state.staff) who.innerHTML = `${esc(state.staff.name)} · ${esc(state.staff.role)}<button data-act="staff-logout">Log out</button>`;
  else if (state.patient) who.innerHTML = `<button data-act="patient-logout">Log out</button>`;
  else who.innerHTML = "";
  const nav = $("#nav");
  if (state.staff) {
    const h = location.hash;
    nav.innerHTML = [
      ["#/staff/today", "📅", "Today"], ["#/staff/patients", "👥", "Patients"], ["#/staff/more", "⚙️", "More"],
    ].map(([href, i, l]) => `<a href="${href}" class="${h.startsWith(href) ? "on" : ""}"><i>${i}</i>${l}</a>`).join("");
    nav.classList.remove("hidden");
  } else nav.classList.add("hidden");
}

// ---------- welcome ----------
async function welcome() {
  if (!state.staff) try { state.staff = await api("GET", "/staff/me"); } catch (_) {}
  if (state.staff) return go("#/staff/today");
  if (!state.patient) try { await api("GET", "/patient/me"); state.patient = true; } catch (_) {}
  if (state.patient) return go("#/me");
  header();
  view.innerHTML = `
  <div class="welcome">
    <h2>Vanakkam! 🙏</h2>
    <p class="muted">Book appointments, see your treatment and bills.</p>
    <a class="btn big" href="#/patient/login">I'm a patient</a>
    <a class="btn btn2 big" href="#/staff/login">Clinic staff</a>
    <p class="small muted">Chendure Dental Care · Samalapuram · 9 AM – 9 PM, all days</p>
  </div>`;
}

// ---------- patient side ----------
function patientLogin() {
  header();
  view.innerHTML = `
  <div class="welcome card">
    <h2>Patient login</h2>
    <form id="f-phone">
      <label>Your mobile number</label>
      <input name="phone" inputmode="numeric" autocomplete="tel" maxlength="14" placeholder="10-digit number" required>
      <button class="wide" type="submit">Send code on WhatsApp</button>
    </form>
    <form id="f-code" class="hidden">
      <label>6-digit code from WhatsApp</label>
      <input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required>
      <button class="wide" type="submit">Log in</button>
      <button class="btn3" type="button" data-act="code-back">Change number</button>
    </form>
    <p class="small muted">First time? Your number is added when you book with the clinic or Nethra. Call the clinic if the code doesn't come.</p>
    <a class="btn3" href="#/">← Back</a>
  </div>`;
  let phone = "";
  $("#f-phone").onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => {
    phone = form(e.target).phone;
    await api("POST", "/patient/code", { phone });
    $("#f-phone").classList.add("hidden"); $("#f-code").classList.remove("hidden"); $("#f-code input").focus();
    toast("If this number is registered, a code was sent on WhatsApp");
  }); };
  $("#f-code").onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => {
    await api("POST", "/patient/verify", { phone, code: form(e.target).code });
    state.patient = true; go("#/me");
  }); };
}

async function patientHome() {
  let d;
  try { d = await api("GET", "/patient/me"); } catch (_) { state.patient = null; return go("#/patient/login"); }
  state.patient = true; header();
  const up = d.appointments.filter((a) => ["booked", "confirmed"].includes(a.status) && (!a.date || a.date >= today()));
  const past = d.appointments.filter((a) => !up.includes(a));
  view.innerHTML = `
  <h2>Hello, ${esc(d.patient.name)}</h2>
  <p class="muted small">Patient ID ${esc(d.patient.patient_no)}</p>
  <div class="card">
    <div class="row between"><h3>Your appointments</h3><button class="sm" data-act="p-book">+ Book</button></div>
    ${up.length ? `<ul class="list">${up.map((a) => `
      <li class="item"><div class="main"><div class="t">${a.date ? nice(a.date) : esc(a.date_text || "Date to be confirmed")} · ${t12(a.time)}</div>
      <div class="s">${esc(a.reason || "Dental visit")}</div></div>
      <span class="chip ${a.status}">${STATUS[a.status]}</span>
      <button class="sm danger" data-act="p-cancel" data-id="${a.id}">Cancel</button></li>`).join("")}</ul>`
      : `<p class="empty">No upcoming appointment.</p>`}
  </div>
  <div class="card"><h3>Your treatment</h3>
    ${d.visits.length ? d.visits.map((v) => `
      <div class="item"><div class="main">
        <div class="t">${nice(v.visit_date)}${v.doctor ? " · " + esc(v.doctor) : ""}</div>
        ${v.treatment_done ? `<div>${esc(v.treatment_done)}</div>` : ""}
        ${v.prescription ? `<div class="s"><b>Medicines:</b> ${esc(v.prescription)}</div>` : ""}
        ${v.advice ? `<div class="s"><b>Advice:</b> ${esc(v.advice)}</div>` : ""}
        ${v.next_visit ? `<div class="s"><b>Next visit:</b> ${nice(v.next_visit)}</div>` : ""}
      </div></div>`).join("") : `<p class="empty">Your visits will show here.</p>`}
  </div>
  <div class="card"><h3>Your bills</h3>
    ${d.invoices.length ? `<ul class="list">${d.invoices.map((i) => `
      <li class="item"><div class="main"><div class="t">${esc(i.invoice_no)} · ${money(i.total)}</div><div class="s">${nice(i.date)}</div></div>
      <span class="chip ${i.status}">${i.status}</span><a class="btn sm btn2" href="${esc(i.url)}" target="_blank" rel="noopener">View</a></li>`).join("")}</ul>`
      : `<p class="empty">No bills yet.</p>`}
  </div>
  ${past.length ? `<div class="card"><h3>Past appointments</h3><ul class="list">${past.slice(0, 10).map((a) => `
    <li class="item"><div class="main"><div class="t">${a.date ? nice(a.date) : esc(a.date_text || "")}</div><div class="s">${esc(a.reason || "")}</div></div>
    <span class="chip ${a.status}">${STATUS[a.status]}</span></li>`).join("")}</ul></div>` : ""}
  <a class="btn btn2 wide center" href="tel:+917965861808">📞 Call the clinic</a>`;
}

function timeOptions(sel) {
  const out = [];
  for (let h = 9; h <= 20; h++) for (const m of ["00", "30"]) {
    const v = `${String(h).padStart(2, "0")}:${m}`; out.push(`<option value="${v}" ${v === sel ? "selected" : ""}>${t12(v)}</option>`);
  }
  return out.join("");
}

function patientBook() {
  openModal(`<h2>Book an appointment</h2>
  <form id="f-book">
    <div class="grid2"><div><label>Date</label><input type="date" name="date" min="${today()}" value="${today(1)}" required></div>
    <div><label>Time</label><select name="time">${timeOptions("10:00")}</select></div></div>
    <label>What's the problem? (optional)</label>
    <input name="reason" maxlength="200" placeholder="Tooth pain, cleaning, checkup…">
    <p class="small muted">The clinic will call you to confirm.</p>
    <div class="actions"><button type="button" class="btn2" data-act="close">Close</button><button type="submit">Book</button></div>
  </form>`);
  $("#f-book").onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => {
    await api("POST", "/patient/appointments", form(e.target)); toast("Booked! The clinic will confirm."); render();
  }); };
}

// ---------- staff side ----------
function staffLogin() {
  header();
  view.innerHTML = `
  <div class="welcome card">
    <h2>Staff login</h2>
    <form id="f-login">
      <label>Username</label><input name="username" autocomplete="username" autocapitalize="none" required>
      <label>PIN</label><input name="pin" type="password" inputmode="numeric" autocomplete="current-password" required>
      <button class="wide" type="submit">Log in</button>
    </form>
    <a class="btn3" href="#/">← Back</a>
  </div>`;
  $("#f-login").onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => {
    state.staff = await api("POST", "/staff/login", form(e.target)); go("#/staff/today");
  }); };
}

async function needStaff() {
  if (!state.staff) state.staff = await api("GET", "/staff/me").catch(() => null);
  if (!state.staff) { go("#/staff/login"); return false; }
  header(); return true;
}

let dayShown = today();
async function staffToday() {
  if (!(await needStaff())) return;
  const d = await api("GET", "/staff/day?date=" + dayShown);
  const live = d.appointments.filter((a) => !["cancelled"].includes(a.status));
  view.innerHTML = `
  <div class="row between">
    <div class="row"><button class="sm btn2" data-act="day" data-o="-1">‹</button>
    <input type="date" id="day" value="${d.date}" class="grow"><button class="sm btn2" data-act="day" data-o="1">›</button></div>
    <div class="row"><button class="sm btn2" data-act="new-patient">+ Patient</button><button class="sm" data-act="new-appt">+ Appointment</button></div>
  </div>
  <div class="stats" ><div class="stat"><b>${live.length}</b><span>Appointments</span></div>
    <div class="stat"><b>${money(d.collected)}</b><span>Collected</span></div>
    <div class="stat"><b>${money(d.dues)}</b><span>All dues</span></div></div>
  ${d.undated.length ? `<div class="card"><h3>Needs a date (${d.undated.length})</h3>
    <p class="small muted">Nethra couldn't read the date. Call and set it.</p><ul class="list">${d.undated.map((a) => `
    <li class="item"><div class="main tap" data-act="open-patient" data-id="${a.patient.id}"><div class="t">${esc(a.patient.name)}</div>
    <div class="s">Said: "${esc(a.date_text || "-")}" ${esc(a.time || "")} · ${esc(a.reason || "")} · ${esc(a.patient.phone)}</div></div>
    <a class="btn sm btn2" href="tel:+91${esc(a.patient.phone)}">Call</a>
    <button class="sm" data-act="set-date" data-id="${a.id}">Set date</button></li>`).join("")}</ul></div>` : ""}
  <div class="card"><h3>${d.date === today() ? "Today" : nice(d.date)}</h3>
  ${d.appointments.length ? `<ul class="list">${d.appointments.map((a) => `
    <li class="item"><div class="time">${t12(a.time) || "—"}</div>
      <div class="main tap" data-act="open-patient" data-id="${a.patient.id}">
        <div class="t">${esc(a.patient.name)} <span class="chip src">${SOURCE[a.source] || esc(a.source)}</span></div>
        <div class="s">${esc(a.reason || "")} · ${esc(a.patient.phone)} · ${esc(a.patient.patient_no)}</div></div>
      <span class="chip ${a.status}">${STATUS[a.status]}</span>
      <button class="sm btn2" data-act="appt-menu" data-id="${a.id}" data-pid="${a.patient.id}">⋯</button></li>`).join("")}</ul>`
    : `<p class="empty">No appointments.</p>`}</div>`;
  $("#day").onchange = (e) => { dayShown = e.target.value || today(); staffToday(); };
  state.dayAppts = d.appointments.concat(d.undated);
}

function apptMenu(id, pid) {
  const a = (state.dayAppts || []).find((x) => x.id === id) || {};
  openModal(`<h2>${esc(a.patient?.name || "Appointment")}</h2>
  <p class="muted">${a.date ? nice(a.date) : ""} ${t12(a.time)} · ${esc(a.reason || "")}</p>
  <div class="grid2">
    <button data-act="appt-status" data-id="${id}" data-s="arrived">✅ Arrived</button>
    <button class="btn2" data-act="appt-status" data-id="${id}" data-s="confirmed">Confirmed</button>
    ${isDoctor() ? `<button data-act="new-visit" data-pid="${pid}" data-aid="${id}">🦷 Start visit</button>` : ""}
    <button class="btn2" data-act="new-bill" data-pid="${pid}">₹ New bill</button>
    <button class="btn2" data-act="set-date" data-id="${id}">Change date / time</button>
    <button class="btn2" data-act="appt-status" data-id="${id}" data-s="done">Done</button>
    <button class="danger" data-act="appt-status" data-id="${id}" data-s="no_show">No-show</button>
    <button class="danger" data-act="appt-status" data-id="${id}" data-s="cancelled">Cancel</button>
  </div>
  <div class="actions"><a class="btn btn2" href="tel:+91${esc(a.patient?.phone || "")}">📞 Call</a><button class="btn2" data-act="close">Close</button></div>`);
}

function setDate(id) {
  const a = (state.dayAppts || []).concat(state.patientAppts || []).find((x) => x.id === id) || {};
  openModal(`<h2>Set date and time</h2>
  <form id="f-date"><div class="grid2"><div><label>Date</label><input type="date" name="date" value="${a.date || today(1)}" required></div>
  <div><label>Time</label><select name="time">${timeOptions(a.time)}</select></div></div>
  <div class="actions"><button type="button" class="btn2" data-act="close">Close</button><button type="submit">Save</button></div></form>`);
  $("#f-date").onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => {
    await api("PATCH", "/staff/appointments/" + id, { ...form(e.target), status: "confirmed" }); toast("Saved"); render();
  }); };
}

async function staffPatients() {
  if (!(await needStaff())) return;
  view.innerHTML = `
  <div class="row"><input id="q" class="grow" placeholder="Search name, phone or ID" autocomplete="off"><button data-act="new-patient">+ New</button></div>
  <div class="card" id="results"><p class="empty">Loading…</p></div>`;
  const load = async () => {
    const rows = await api("GET", "/staff/patients?q=" + encodeURIComponent($("#q").value));
    $("#results").innerHTML = rows.length ? `<ul class="list">${rows.map((p) => `
      <li class="item tap" data-act="open-patient" data-id="${p.id}"><div class="main"><div class="t">${esc(p.name)}</div>
      <div class="s">${esc(p.patient_no)} · ${esc(p.phone)}${p.age ? " · " + p.age + " yrs" : ""}</div></div><span>›</span></li>`).join("")}</ul>`
      : `<p class="empty">No patients found.</p>`;
  };
  let t; $("#q").oninput = () => { clearTimeout(t); t = setTimeout(() => load().catch((e) => toast(e.message, true)), 250); };
  await load();
}

function patientForm(p = {}) {
  openModal(`<h2>${p.id ? "Edit patient" : "New patient"}</h2>
  <form id="f-pat">
    <label>Name</label><input name="name" value="${esc(p.name || "")}" required maxlength="80">
    <div class="grid2"><div><label>Mobile</label><input name="phone" inputmode="numeric" value="${esc(p.phone || "")}" required></div>
    <div><label>Age</label><input name="age" inputmode="numeric" value="${esc(p.age || "")}"></div></div>
    <div class="grid2"><div><label>Gender</label><select name="gender"><option value="">—</option>
      ${["Male", "Female", "Other"].map((g) => `<option ${p.gender === g ? "selected" : ""}>${g}</option>`).join("")}</select></div>
    <div><label>WhatsApp language</label><select name="lang"><option value="ta" ${p.lang !== "en" ? "selected" : ""}>Tamil</option><option value="en" ${p.lang === "en" ? "selected" : ""}>English</option></select></div></div>
    <label>Address</label><input name="address" value="${esc(p.address || "")}">
    <label>Medical history (allergies, BP, sugar, medicines)</label><textarea name="medical_history">${esc(p.medical_history || "")}</textarea>
    ${p.id ? `<label>Notes</label><textarea name="notes">${esc(p.notes || "")}</textarea>` : ""}
    <div class="actions"><button type="button" class="btn2" data-act="close">Close</button><button type="submit">Save</button></div>
  </form>`);
  $("#f-pat").onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => {
    const r = p.id ? await api("PUT", "/staff/patients/" + p.id, form(e.target)) : await api("POST", "/staff/patients", form(e.target));
    toast("Saved"); closeModal(); go("#/staff/patient/" + r.id);
  }); };
}

async function newAppt(pid) {
  let pick = "";
  if (!pid) pick = `<label>Patient (search name or phone)</label><input id="ap-q" autocomplete="off"><select name="patient_id" id="ap-p" required></select>`;
  openModal(`<h2>New appointment</h2><form id="f-ap">${pick}
    <div class="grid2"><div><label>Date</label><input type="date" name="date" value="${today()}" required></div>
    <div><label>Time</label><select name="time">${timeOptions("10:00")}</select></div></div>
    <label>Doctor</label><select name="doctor"><option value="">Duty doctor</option>
      ${["Dr. K. Harichandrika", "Dr. Ashwath", "Dr. Sanjay", "Dr. Mohan Pradeep", "Dr. Venkat", "Dr. Vignesh Prabhu", "Dr. Ruban Charles"].map((n) => `<option>${n}</option>`).join("")}</select>
    <label>Reason</label><input name="reason" maxlength="200">
    <div class="actions"><button type="button" class="btn2" data-act="close">Close</button><button type="submit">Book</button></div></form>`);
  if (!pid) {
    const fill = async () => {
      const rows = await api("GET", "/staff/patients?q=" + encodeURIComponent($("#ap-q").value));
      $("#ap-p").innerHTML = rows.map((p) => `<option value="${p.id}">${esc(p.name)} · ${esc(p.phone)}</option>`).join("") || `<option value="">No match — add the patient first</option>`;
    };
    let t; $("#ap-q").oninput = () => { clearTimeout(t); t = setTimeout(fill, 250); }; fill();
  }
  $("#f-ap").onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => {
    const body = form(e.target); if (pid) body.patient_id = pid;
    await api("POST", "/staff/appointments", body); toast("Appointment booked"); render();
  }); };
}

// ----- patient profile -----
async function staffPatient(id, tab = "visits") {
  if (!(await needStaff())) return;
  const d = await api("GET", "/staff/patients/" + id);
  const p = d.patient;
  state.current = d; state.patientAppts = d.appointments;
  const dues = d.invoices.reduce((s, i) => s + Number(i.total) - Number(i.paid), 0);
  view.innerHTML = `
  <a class="btn3" href="#/staff/patients">← Patients</a>
  <div class="card">
    <div class="row between"><div><h2>${esc(p.name)}</h2>
    <div class="muted small">${esc(p.patient_no)} · <a href="tel:+91${esc(p.phone)}">${esc(p.phone)}</a>${p.age ? " · " + p.age + " yrs" : ""}${p.gender ? " · " + esc(p.gender) : ""}</div></div>
    <button class="sm btn2" data-act="edit-patient">Edit</button></div>
    ${p.medical_history ? `<div class="alert">⚠️ ${esc(p.medical_history)}</div>` : ""}
    ${dues > 0 ? `<div class="note">Balance due: <b>${money(dues)}</b></div>` : ""}
    <div class="row" >
      ${isDoctor() ? `<button class="sm" data-act="new-visit" data-pid="${p.id}">🦷 New visit</button>` : ""}
      <button class="sm btn2" data-act="new-bill" data-pid="${p.id}">₹ New bill</button>
      <button class="sm btn2" data-act="new-appt" data-pid="${p.id}">📅 Book</button>
      <button class="sm btn2" data-act="send-app" data-pid="${p.id}">📲 Send app link</button>
    </div>
  </div>
  <div class="tabs">${[["visits", "Visits"], ["chart", "Dental chart"], ["bills", "Bills"], ["appts", "Appointments"]]
    .map(([k, l]) => `<button class="${tab === k ? "on" : ""}" data-act="tab" data-tab="${k}">${l}</button>`).join("")}</div>
  <div id="tab"></div>`;
  const box = $("#tab");
  if (tab === "visits") box.innerHTML = d.visits.length ? d.visits.map((v) => `
    <div class="card"><div class="row between"><b>${nice(v.visit_date)}${v.doctor ? " · " + esc(v.doctor) : ""}</b>
    ${isDoctor() ? `<button class="sm btn2" data-act="edit-visit" data-id="${v.id}">Edit</button>` : ""}</div>
    <dl class="kv">${[["Complaint", v.complaint], ["Findings", v.findings], ["Diagnosis", v.diagnosis], ["Treatment", v.treatment_done],
      ["Teeth", (v.teeth || []).join(", ")], ["Medicines", v.prescription], ["Advice", v.advice], ["Next visit", v.next_visit && nice(v.next_visit)]]
      .filter(([, x]) => x).map(([k, x]) => `<dt>${k}</dt><dd>${esc(x)}</dd>`).join("")}</dl></div>`).join("")
    : `<div class="card empty">No visits yet.</div>`;
  if (tab === "chart") box.innerHTML = chartHtml(d.teeth);
  if (tab === "bills") box.innerHTML = d.invoices.length ? `<div class="card"><ul class="list">${d.invoices.map((i) => `
    <li class="item"><div class="main"><div class="t">${esc(i.invoice_no)} · ${money(i.total)}</div>
    <div class="s">${nice(i.date)} · ${(i.items || []).map((x) => esc(x.name)).join(", ")}${i.sent_at ? " · sent ✓" : ""}</div></div>
    <span class="chip ${i.status}">${i.status}</span>
    <button class="sm btn2" data-act="bill-menu" data-id="${i.id}">⋯</button></li>`).join("")}</ul></div>`
    : `<div class="card empty">No bills yet.</div>`;
  if (tab === "appts") box.innerHTML = d.appointments.length ? `<div class="card"><ul class="list">${d.appointments.map((a) => `
    <li class="item"><div class="main"><div class="t">${a.date ? nice(a.date) : "Date not set"} ${t12(a.time)}</div>
    <div class="s">${esc(a.reason || "")} · ${SOURCE[a.source] || esc(a.source)}${a.date_text && !a.date ? ` · said "${esc(a.date_text)}"` : ""}</div></div>
    <span class="chip ${a.status}">${STATUS[a.status]}</span><button class="sm btn2" data-act="set-date" data-id="${a.id}">Change</button></li>`).join("")}</ul></div>`
    : `<div class="card empty">No appointments.</div>`;
}

// ----- dental chart (FDI numbering) -----
const COND = { healthy: "Healthy", caries: "Decay", filled: "Filled", rct: "Root canal", crown: "Crown", missing: "Missing", extract: "To extract", implant: "Implant", mobile: "Mobile", other: "Other" };
let kidsChart = false;
function chartHtml(teeth) {
  const map = Object.fromEntries(teeth.map((t) => [t.tooth, t]));
  const btn = (n) => { const t = map[n]; return `<button class="tooth ${t ? esc(t.condition) : ""}" data-act="tooth" data-n="${n}" title="${t ? esc(COND[t.condition] + (t.note ? ": " + t.note : "")) : ""}">${n}</button>`; };
  const seq = (a, b) => { const r = []; if (a > b) for (let i = a; i >= b; i--) r.push(i); else for (let i = a; i <= b; i++) r.push(i); return r; };
  const [ul, ur, ll, lr] = kidsChart ? [seq(55, 51), seq(61, 65), seq(85, 81), seq(71, 75)] : [seq(18, 11), seq(21, 28), seq(48, 41), seq(31, 38)];
  const notes = teeth.filter((t) => t.note);
  return `<div class="card"><div class="row between"><b>Patient's right ← → left</b>
    <button class="sm btn2" data-act="kids">${kidsChart ? "Adult teeth" : "Child teeth"}</button></div>
    <div class="chart"><div class="jaw">${ul.map(btn).join("")}<span class="mid"></span>${ur.map(btn).join("")}</div>
    <div class="jaw lower">${ll.map(btn).join("")}<span class="mid"></span>${lr.map(btn).join("")}</div></div>
    <div class="legend">${Object.entries(COND).filter(([k]) => k !== "healthy").map(([k, l]) => `<span class="tooth ${k}">${l}</span>`).join("")}</div>
    ${notes.length ? `<h3>Notes</h3><dl class="kv">${notes.map((t) => `<dt>Tooth ${t.tooth}</dt><dd>${esc(COND[t.condition])}: ${esc(t.note)}</dd>`).join("")}</dl>` : ""}
    ${isDoctor() ? `<p class="small muted">Tap a tooth to mark it.</p>` : ""}</div>`;
}

function toothEdit(n) {
  if (!isDoctor()) return toast("Only doctors can change the chart", true);
  const t = state.current.teeth.find((x) => x.tooth === n) || {};
  openModal(`<h2>Tooth ${n}</h2><form id="f-tooth">
    <label>Condition</label><select name="condition">${Object.entries(COND).map(([k, l]) => `<option value="${k}" ${t.condition === k ? "selected" : ""}>${l}</option>`).join("")}</select>
    <label>Note</label><input name="note" value="${esc(t.note || "")}" maxlength="300">
    <div class="actions"><button type="button" class="btn2" data-act="close">Close</button><button type="submit">Save</button></div></form>`);
  $("#f-tooth").onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => {
    await api("PUT", `/staff/patients/${state.current.patient.id}/teeth/${n}`, form(e.target)); closeModal(); staffPatient(state.current.patient.id, "chart");
  }); };
}

// ----- visit form -----
function visitForm(pid, aid, v = {}) {
  openModal(`<h2>${v.id ? "Edit visit" : "New visit"}</h2><form id="f-visit">
    <div class="grid2"><div><label>Doctor</label><input name="doctor" value="${esc(v.doctor || state.staff.name)}"></div>
    <div><label>Teeth (e.g. 36, 46)</label><input name="teeth" value="${esc((v.teeth || []).join(", "))}"></div></div>
    <label>Complaint</label><textarea name="complaint">${esc(v.complaint || "")}</textarea>
    <label>Findings</label><textarea name="findings">${esc(v.findings || "")}</textarea>
    <label>Diagnosis</label><input name="diagnosis" value="${esc(v.diagnosis || "")}">
    <label>Treatment done</label><textarea name="treatment_done">${esc(v.treatment_done || "")}</textarea>
    <label>Medicines</label><textarea name="prescription" placeholder="One per line: name, dose, how many days">${esc(v.prescription || "")}</textarea>
    <label>Advice</label><input name="advice" value="${esc(v.advice || "")}">
    <label>Next visit (patient gets a WhatsApp reminder the day before)</label><input type="date" name="next_visit" value="${esc(v.next_visit || "")}">
    <div class="actions"><button type="button" class="btn2" data-act="close">Close</button><button type="submit">Save visit</button></div></form>`);
  $("#f-visit").onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => {
    const b = form(e.target);
    b.teeth = String(b.teeth || "").split(/[^\d]+/).filter(Boolean).map(Number);
    if (v.id) await api("PUT", "/staff/visits/" + v.id, b);
    else await api("POST", "/staff/visits", { ...b, patient_id: pid, appointment_id: aid || null });
    toast("Visit saved"); closeModal(); go("#/staff/patient/" + pid + "/visits");
  }); };
}

// ----- billing -----
async function billForm(pid) {
  if (!state.treatments.length) state.treatments = await api("GET", "/staff/treatments");
  const items = [];
  openModal(`<h2>New bill</h2>
    <label>Add treatment</label><select id="b-add"><option value="">Choose…</option>
      ${state.treatments.map((t) => `<option value="${esc(t.name)}" data-p="${t.price}">${esc(t.name)}${Number(t.price) ? " · " + money(t.price) : ""}</option>`).join("")}
      <option value="__other">Other…</option></select>
    <div id="b-rows" ></div>
    <div class="grid2"><div><label>Discount ₹</label><input id="b-disc" inputmode="decimal" value="0"></div><div class="total" id="b-total">₹0</div></div>
    <div class="actions"><button type="button" class="btn2" data-act="close">Close</button><button id="b-save">Save bill</button></div>`);
  const draw = () => {
    $("#b-rows").innerHTML = items.map((i, k) => `<div class="bill-row">
      <input data-k="${k}" data-f="name" value="${esc(i.name)}"><input data-k="${k}" data-f="qty" inputmode="numeric" value="${i.qty}">
      <input data-k="${k}" data-f="price" inputmode="decimal" value="${i.price}"><button class="sm danger" data-k="${k}" data-f="del">✕</button></div>`).join("");
    total();
  };
  const total = () => {
    const sub = items.reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.price) || 0), 0);
    $("#b-total").textContent = money(Math.max(0, sub - (Number($("#b-disc").value) || 0)));
  };
  $("#b-add").onchange = (e) => {
    const o = e.target.selectedOptions[0]; if (!o.value) return;
    items.push({ name: o.value === "__other" ? "" : o.value, qty: 1, price: Number(o.dataset.p) || 0 });
    e.target.value = ""; draw();
  };
  $("#b-rows").oninput = (e) => { const k = e.target.dataset.k, f = e.target.dataset.f; if (k !== undefined && f !== "del") { items[k][f] = e.target.value; total(); } };
  $("#b-rows").onclick = (e) => { if (e.target.dataset.f === "del") { items.splice(Number(e.target.dataset.k), 1); draw(); } };
  $("#b-disc").oninput = total;
  $("#b-save").onclick = (e) => act(e.target, async () => {
    const inv = await api("POST", "/staff/invoices", { patient_id: pid, items, discount: $("#b-disc").value });
    toast("Bill " + inv.invoice_no + " saved"); billMenu(inv.id, inv);
  });
}

function billMenu(id, inv) {
  inv = inv || (state.current?.invoices || []).find((x) => x.id === id) || {};
  const due = Number(inv.total) - Number(inv.paid);
  openModal(`<h2>${esc(inv.invoice_no || "Bill")} · ${money(inv.total)}</h2>
    <p class="muted">Paid ${money(inv.paid)}${due > 0 ? ` · Due <b>${money(due)}</b>` : ""}</p>
    ${due > 0 ? `<form id="f-pay" class="grid2"><div><label>Amount paid</label><input name="amount" inputmode="decimal" value="${due}"></div>
      <div><label>Method</label><select name="method"><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option></select></div>
      <button type="submit" class="wide">Record payment</button></form>` : `<p class="chip paid">Fully paid</p>`}
    <div class="actions"><button class="btn2" data-act="bill-open" data-id="${id}">Open bill</button>
    <button data-act="bill-send" data-id="${id}">📲 Send on WhatsApp</button><button class="btn2" data-act="close-refresh">Done</button></div>`);
  const f = $("#f-pay");
  if (f) f.onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => {
    const r = await api("POST", `/staff/invoices/${id}/pay`, form(e.target)); toast("Payment saved"); billMenu(id, r);
  }); };
}

// ----- more (settings) -----
async function staffMore() {
  if (!(await needStaff())) return;
  const admin = state.staff.role === "admin";
  const [msgs, staff, treatments] = await Promise.all([
    api("GET", "/staff/messages"), admin ? api("GET", "/staff/staff") : [], admin ? api("GET", "/staff/treatments") : [],
  ]);
  view.innerHTML = `
  ${admin ? `<div class="card"><div class="row between"><h3>Staff logins</h3><button class="sm" data-act="add-staff">+ Add</button></div>
    <ul class="list">${staff.map((s) => `<li class="item"><div class="main"><div class="t">${esc(s.name)}</div><div class="s">${esc(s.username)} · ${esc(s.role)}</div></div>
    <button class="sm ${s.active ? "danger" : "btn2"}" data-act="staff-toggle" data-id="${s.id}" data-on="${s.active ? 0 : 1}">${s.active ? "Disable" : "Enable"}</button></li>`).join("") || `<p class="empty">No staff yet. Add doctors and reception.</p>`}</ul></div>
  <div class="card"><div class="row between"><h3>Price list</h3><button class="sm" data-act="add-price">+ Add</button></div>
    <ul class="list">${treatments.map((t) => `<li class="item tap" data-act="edit-price" data-name="${esc(t.name)}" data-price="${t.price}"><div class="main">${esc(t.name)}</div><b>${Number(t.price) ? money(t.price) : "set price"}</b></li>`).join("")}</ul></div>` : ""}
  <div class="card"><h3>WhatsApp messages sent</h3><ul class="list">${msgs.map((m) => `
    <li class="item"><div class="main"><div class="t">${esc(m.patient?.name || "-")} · ${esc(m.kind)}</div>
    <div class="s">${new Date(m.created_at).toLocaleString("en-IN")}${m.detail ? " · " + esc(m.detail) : ""}</div></div>
    <span class="chip ${m.status === "sent" ? "done" : "cancelled"}">${esc(m.status)}</span></li>`).join("") || `<p class="empty">Nothing yet.</p>`}</ul></div>`;
}

function staffForm() {
  openModal(`<h2>Add staff</h2><form id="f-staff">
    <label>Name</label><input name="name" required><label>Username</label><input name="username" autocapitalize="none" required>
    <label>Role</label><select name="role"><option value="reception">Reception</option><option value="doctor">Doctor</option><option value="admin">Admin</option></select>
    <label>PIN (6 to 12 digits)</label><input name="pin" type="password" inputmode="numeric" required minlength="6">
    <p class="small muted">Same username again resets that person's PIN.</p>
    <div class="actions"><button type="button" class="btn2" data-act="close">Close</button><button type="submit">Save</button></div></form>`);
  $("#f-staff").onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => { await api("POST", "/staff/staff", form(e.target)); toast("Saved"); render(); }); };
}

function priceForm(name = "", price = "") {
  openModal(`<h2>${name ? esc(name) : "New treatment"}</h2><form id="f-price">
    <label>Name</label><input name="name" value="${esc(name)}" ${name ? "readonly" : ""} required>
    <label>Price ₹</label><input name="price" inputmode="decimal" value="${esc(price)}">
    <div class="actions">${name ? `<button type="button" class="danger" data-act="price-off" data-name="${esc(name)}">Remove</button>` : ""}
    <button type="button" class="btn2" data-act="close">Close</button><button type="submit">Save</button></div></form>`);
  $("#f-price").onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => {
    await api("POST", "/staff/treatments", form(e.target)); state.treatments = []; toast("Saved"); render();
  }); };
}

// ---------- one click handler for everything ----------
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]"); if (!el) return;
  const a = el.dataset.act, id = el.dataset.id, pid = el.dataset.pid;
  const run = (fn) => act(el.tagName === "BUTTON" ? el : null, fn);
  switch (a) {
    case "close": return closeModal();
    case "close-refresh": closeModal(); return render();
    case "staff-logout": return run(async () => { await api("POST", "/staff/logout"); state.staff = null; go("#/"); });
    case "patient-logout": return run(async () => { await api("POST", "/patient/logout"); state.patient = null; go("#/"); });
    case "code-back": $("#f-code").classList.add("hidden"); return $("#f-phone").classList.remove("hidden");
    case "p-book": return patientBook();
    case "p-cancel": if (!confirmTap(el)) return; return run(async () => { await api("POST", `/patient/appointments/${id}/cancel`); toast("Cancelled"); render(); });
    case "day": dayShown = new Date(new Date(dayShown).getTime() + Number(el.dataset.o) * 86400e3).toISOString().slice(0, 10); return staffToday();
    case "new-patient": return patientForm();
    case "edit-patient": return patientForm(state.current.patient);
    case "new-appt": return newAppt(pid);
    case "open-patient": return go("#/staff/patient/" + id);
    case "appt-menu": return apptMenu(id, pid);
    case "set-date": return setDate(id);
    case "appt-status": return run(async () => { await api("PATCH", "/staff/appointments/" + id, { status: el.dataset.s }); toast(STATUS[el.dataset.s]); render(); });
    case "tab": return go(`#/staff/patient/${state.current.patient.id}/${el.dataset.tab}`);
    case "tooth": return toothEdit(Number(el.dataset.n));
    case "kids": kidsChart = !kidsChart; $("#tab").innerHTML = chartHtml(state.current.teeth); return;
    case "new-visit": return visitForm(pid, el.dataset.aid);
    case "edit-visit": return visitForm(state.current.patient.id, null, state.current.visits.find((v) => v.id === id));
    case "new-bill": return run(() => billForm(pid));
    case "bill-menu": return billMenu(id);
    case "bill-open": return run(async () => { const r = await api("GET", `/staff/invoices/${id}/link`); window.open(r.url, "_blank", "noopener"); });
    case "bill-send": return run(async () => { await api("POST", `/staff/invoices/${id}/send`); toast("Bill sent on WhatsApp"); });
    case "send-app": return run(async () => { await api("POST", `/staff/patients/${pid}/send-app`); toast("App link sent on WhatsApp"); });
    case "add-staff": return staffForm();
    case "staff-toggle": return run(async () => { await api("PATCH", "/staff/staff/" + id, { active: el.dataset.on === "1" }); render(); });
    case "add-price": return priceForm();
    case "edit-price": return priceForm(el.dataset.name, el.dataset.price);
    case "price-off": return run(async () => { await api("POST", "/staff/treatments", { name: el.dataset.name, price: 0, active: false }); state.treatments = []; render(); });
  }
});

// Tap twice to confirm (no browser pop-ups)
function confirmTap(el) {
  if (el.dataset.sure) return true;
  el.dataset.sure = "1"; const old = el.textContent; el.textContent = "Tap again";
  setTimeout(() => { delete el.dataset.sure; el.textContent = old; }, 3000);
  return false;
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/app/sw.js", { scope: "/app/" }).catch(() => {});
render();
