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
const isAdmin = () => state.staff && state.staff.role === "admin";
const LANG = { ta: "Tamil · தமிழ்", en: "English", hi: "Hindi · हिन्दी" };
const langOptions = (sel) => Object.entries(LANG).map(([k, l]) => `<option value="${k}" ${k === (sel || "ta") ? "selected" : ""}>${l}</option>`).join("");
const CARE_UI = {
  ta: { title: "சிகிச்சைக்குப் பின் கவனிக்க வேண்டியவை", warn: "அதிக இரத்தப்போக்கு, வீக்கம் அல்லது காய்ச்சல் இருந்தால் 90423 66909 என்ற எண்ணில் கிளினிக்கை அழைக்கவும்." },
  en: { title: "Care instructions", warn: "If you have heavy bleeding, swelling or fever, call the clinic on 90423 66909." },
  hi: { title: "इलाज के बाद ध्यान रखने वाली बातें", warn: "अधिक खून बहने, सूजन या बुखार होने पर क्लिनिक को 90423 66909 पर कॉल करें।" },
};
function careHtml(care, lang) {
  if (!care || !care.length) return "";
  const L = CARE_UI[lang] ? lang : "ta";
  return `<div class="care"><b>${CARE_UI[L].title}</b>${care.map((c) => `
    <div><b>${esc(c.name?.[L] || c.name?.en)}</b><ul>${String(c.text?.[L] || c.text?.en || "").split("\n").filter((x) => x.trim())
      .map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`).join("")}<div class="warn">${CARE_UI[L].warn}</div></div>`;
}
const shareLink = (code, pct) => "https://wa.me/?text=" + encodeURIComponent(
  `I get my dental treatment at Chendure Dental Care, Samalapuram. Tell them my referral code ${code} when you visit` +
  (Number(pct) ? ` and get ${Number(pct)}% off your first bill.` : ".") + " Book: https://chendure-dental-care.onrender.com");
const creditText = (c) => Number(c.percent) ? `${Number(c.percent)}% off your next bill` : `${money(c.amount)} off your next bill`;
const pkgLeft = (x) => Object.entries(x.remaining || {}).map(([n, k]) => `${esc(n)} × ${Number(k)}`).join(", ");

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
function closeModal() { $("#modal").classList.add("hidden"); $("#sheet").innerHTML = ""; $("#sheet").classList.remove("rx"); }
// Tapping outside closes a form, but never the prescription pad (a resting palm must not lose the writing)
$("#modal").addEventListener("click", (e) => { if (e.target.id === "modal" && !$("#sheet").classList.contains("rx")) closeModal(); });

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
  const lang = d.patient.lang || "ta";
  const rw = d.rewards || {};
  view.innerHTML = `
  <h2>Hello, ${esc(d.patient.name)}</h2>
  <div class="row between"><p class="muted small">Patient ID ${esc(d.patient.patient_no)}</p>
    <div><label>Message language</label><select id="p-lang">${langOptions(lang)}</select></div></div>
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
        ${careHtml(v.care, lang)}
      </div></div>`).join("") : `<p class="empty">Your visits will show here.</p>`}
  </div>
  ${d.patient.referral_code ? `<div class="card"><h3>Refer a friend</h3>
    <p class="small muted">Your referral code</p><div class="code">${esc(d.patient.referral_code)}</div>
    <p class="small">${Number(rw.ref_new_pct) ? `Your friend gets ${Number(rw.ref_new_pct)}% off their first bill. ` : ""}${Number(rw.ref_referrer_amount) ? `You get ${money(rw.ref_referrer_amount)} off once they pay their first bill.` : ""}</p>
    <a class="btn btn2" href="${shareLink(d.patient.referral_code, rw.ref_new_pct)}" target="_blank" rel="noopener">Share on WhatsApp</a></div>` : ""}
  ${(rw.credits || []).length || (rw.packages || []).length || rw.loyalty ? `<div class="card"><h3>Your offers</h3><ul class="list">
    ${(rw.credits || []).map((c) => `<li class="item"><div class="main"><div class="t">${creditText(c)}</div><div class="s">${esc(c.note || "")}</div></div></li>`).join("")}
    ${(rw.packages || []).map((x) => `<li class="item"><div class="main"><div class="t">Package: ${esc(x.name)}</div>
      <div class="s">${pkgLeft(x)}${Number(x.discount_pct) ? ` · ${Number(x.discount_pct)}% off other treatments` : ""} · valid till ${nice(x.valid_until)}</div></div></li>`).join("")}
    ${rw.loyalty ? `<li class="item"><div class="main"><div class="t">Regular patient: ${Number(rw.loyalty.pct)}% off</div>
      <div class="s">${rw.loyalty.eligible ? "You get this on your bills now" : `After ${rw.loyalty.needed} paid visits (you have ${rw.loyalty.paid})`}</div></div></li>` : ""}
  </ul></div>` : ""}
  ${(d.prescriptions || []).length ? `<div class="card"><h3>Your prescriptions</h3><ul class="list">${d.prescriptions.map((x) => `
    <li class="item"><div class="main"><div class="t">${nice(String(x.created_at).slice(0, 10))}</div><div class="s">${esc(x.doctor || "")}</div></div>
    <a class="btn sm btn2" href="${esc(x.url)}" target="_blank" rel="noopener">View</a></li>`).join("")}</ul></div>` : ""}
  <div class="card"><h3>Your bills</h3>
    ${d.invoices.length ? `<ul class="list">${d.invoices.map((i) => `
      <li class="item"><div class="main"><div class="t">${esc(i.invoice_no)} · ${money(i.total)}</div><div class="s">${nice(i.date)}</div></div>
      <span class="chip ${i.status}">${i.status}</span><a class="btn sm btn2" href="${esc(i.url)}" target="_blank" rel="noopener">View</a></li>`).join("")}</ul>`
      : `<p class="empty">No bills yet.</p>`}
  </div>
  ${past.length ? `<div class="card"><h3>Past appointments</h3><ul class="list">${past.slice(0, 10).map((a) => `
    <li class="item"><div class="main"><div class="t">${a.date ? nice(a.date) : esc(a.date_text || "")}</div><div class="s">${esc(a.reason || "")}</div></div>
    <span class="chip ${a.status}">${STATUS[a.status]}</span></li>`).join("")}</ul></div>` : ""}
  <a class="btn btn2 wide center" href="tel:+919042366909">📞 Call the clinic</a>`;
  $("#p-lang").onchange = (e) => act(null, async () => { await api("POST", "/patient/lang", { lang: e.target.value }); toast("Saved"); render(); });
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
    <div><label>WhatsApp language</label><select name="lang">${langOptions(p.lang)}</select></div></div>
    <label>Address</label><input name="address" value="${esc(p.address || "")}">
    <label>Medical history (allergies, BP, sugar, medicines)</label><textarea name="medical_history">${esc(p.medical_history || "")}</textarea>
    ${p.id ? `<label>Notes</label><textarea name="notes">${esc(p.notes || "")}</textarea>` : ""}
    ${!p.referred_by ? `<label>Referred by (their phone, patient ID or referral code) — optional</label>
      <input name="referred_by_ref" maxlength="40" autocomplete="off" placeholder="e.g. 98765 43210 or CDC-0012">` : ""}
    <div class="actions"><button type="button" class="btn2" data-act="close">Close</button><button type="submit">Save</button></div>
  </form>`);
  $("#f-pat").onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => {
    let r;
    try {
      r = p.id ? await api("PUT", "/staff/patients/" + p.id, form(e.target)) : await api("POST", "/staff/patients", form(e.target));
    } catch (err) {
      if (/^Patient saved, but/.test(err.message)) { toast(err.message, true); closeModal(); return render(); }
      throw err;
    }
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
      ${isDoctor() ? `<button class="sm" data-act="new-visit" data-pid="${p.id}">🦷 New visit</button>
      <button class="sm" data-act="rx-new" data-pid="${p.id}">✍️ Prescription</button>` : ""}
      <button class="sm btn2" data-act="new-bill" data-pid="${p.id}">₹ New bill</button>
      <button class="sm btn2" data-act="new-appt" data-pid="${p.id}">📅 Book</button>
      <button class="sm btn2" data-act="send-app" data-pid="${p.id}">📲 Send app link</button>
      <button class="sm btn2" data-act="sell-pkg" data-pid="${p.id}">🎁 Sell package</button>
    </div>
  </div>
  ${rewardsCard(d.rewards, p)}
  <div class="tabs">${[["visits", "Visits"], ["rx", "Prescriptions"], ["chart", "Dental chart"], ["bills", "Bills"], ["appts", "Appointments"]]
    .map(([k, l]) => `<button class="${tab === k ? "on" : ""}" data-act="tab" data-tab="${k}">${l}</button>`).join("")}</div>
  <div id="tab"></div>`;
  const box = $("#tab");
  if (tab === "visits") box.innerHTML = d.visits.length ? d.visits.map((v) => `
    <div class="card"><div class="row between"><b>${nice(v.visit_date)}${v.doctor ? " · " + esc(v.doctor) : ""}</b>
    ${isDoctor() ? `<button class="sm btn2" data-act="edit-visit" data-id="${v.id}">Edit</button>` : ""}</div>
    <dl class="kv">${[["Complaint", v.complaint], ["Findings", v.findings], ["Diagnosis", v.diagnosis], ["Treatment", v.treatment_done],
      ["Teeth", (v.teeth || []).join(", ")], ["Medicines", v.prescription], ["Advice", v.advice], ["Next visit", v.next_visit && nice(v.next_visit)]]
      .filter(([, x]) => x).map(([k, x]) => `<dt>${k}</dt><dd>${esc(x)}</dd>`).join("")}</dl>
    ${(v.care || []).length ? `<div class="row between"><span class="small muted">Care instructions: ${v.care.map((c) => esc(c.name?.en || c.topic)).join(", ")}
      ${v.care_sent_at ? " · sent ✓" : " · not sent"}</span>
      <button class="sm btn2" data-act="send-care" data-id="${v.id}">📲 Send care instructions</button></div>
      ${careHtml(v.care, p.lang)}` : ""}</div>`).join("")
    : `<div class="card empty">No visits yet.</div>`;
  if (tab === "rx") box.innerHTML = (d.prescriptions || []).length ? `<div class="card"><ul class="list">${d.prescriptions.map((x) => `
    <li class="item"><div class="main"><div class="t">${nice(String(x.created_at).slice(0, 10))} · ${esc(x.doctor || "")}</div>
    <div class="s">${x.sent_at ? "Sent on WhatsApp ✓" : "Not sent"}</div></div>
    <button class="sm btn2" data-act="rx-open" data-id="${x.id}">View</button>
    <button class="sm btn2" data-act="rx-send" data-id="${x.id}">📲 Send</button></li>`).join("")}</ul></div>`
    : `<div class="card empty">No prescriptions yet.${isDoctor() ? " Tap ✍️ Prescription to write one." : ""}</div>`;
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

// ---------- handwritten prescription pad ----------
const CLINIC = {
  name: "Chendure Dental Care", doctor: "Dr. K. Harichandrika",
  addr: "Annur–Karanampet Road, Samalapuram, Tamil Nadu 641663", phone: "90423 66909", hours: "9 AM – 9 PM, all days",
};
const RX_W = 1000, RX_H = 1414; // A4 shape

function rxDoctor() {
  const n = state.staff && state.staff.role === "doctor" ? String(state.staff.name || "").trim() : "";
  if (!n) return CLINIC.doctor;
  return /^dr\.?\s/i.test(n) ? n : "Dr. " + n;
}

function drawLetterhead(ctx, p, doctor) {
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, RX_W, RX_H);
  ctx.fillStyle = "#0e6b63"; ctx.fillRect(0, 0, RX_W, 150);
  ctx.fillStyle = "#fff"; ctx.textBaseline = "alphabetic";
  ctx.font = "bold 46px system-ui, sans-serif"; ctx.fillText("🦷 " + CLINIC.name, 40, 68);
  ctx.font = "600 26px system-ui, sans-serif"; ctx.fillText(doctor, 40, 108);
  ctx.font = "20px system-ui, sans-serif"; ctx.fillText(CLINIC.addr, 40, 136);
  ctx.textAlign = "right"; ctx.font = "600 26px system-ui, sans-serif"; ctx.fillText("📞 " + CLINIC.phone, RX_W - 40, 68);
  ctx.font = "20px system-ui, sans-serif"; ctx.fillText(CLINIC.hours, RX_W - 40, 104); ctx.textAlign = "left";
  // Patient details (filled in automatically)
  ctx.fillStyle = "#17302d"; ctx.font = "24px system-ui, sans-serif";
  const ageSex = [p.age ? p.age + " yrs" : "", p.gender || ""].filter(Boolean).join(" / ") || "-";
  ctx.fillText("Name: ", 40, 200); ctx.font = "bold 26px system-ui, sans-serif"; ctx.fillText(String(p.name || "").slice(0, 34), 120, 200);
  ctx.font = "24px system-ui, sans-serif"; ctx.textAlign = "right"; ctx.fillText("Date: " + nice(today()), RX_W - 40, 200); ctx.textAlign = "left";
  ctx.fillText("Age / Sex: " + ageSex, 40, 240); ctx.fillText("ID: " + (p.patient_no || "-"), 420, 240);
  ctx.textAlign = "right"; ctx.fillText("Ph: " + (p.phone || "-"), RX_W - 40, 240); ctx.textAlign = "left";
  let y = 262;
  if (p.medical_history) {
    ctx.fillStyle = "#b3261e"; ctx.font = "20px system-ui, sans-serif";
    ctx.fillText("⚠ " + String(p.medical_history).replace(/\s+/g, " ").slice(0, 80), 40, 282); y = 296;
  }
  ctx.strokeStyle = "#0e6b63"; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(40, y + 8); ctx.lineTo(RX_W - 40, y + 8); ctx.stroke();
  ctx.fillStyle = "#0e6b63"; ctx.font = "bold 64px serif"; ctx.fillText("℞", 40, y + 84);
  // Signature and footer
  ctx.strokeStyle = "#9bb3b0"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(RX_W - 380, RX_H - 120); ctx.lineTo(RX_W - 40, RX_H - 120); ctx.stroke();
  ctx.fillStyle = "#17302d"; ctx.font = "600 22px system-ui, sans-serif"; ctx.textAlign = "right";
  ctx.fillText(doctor, RX_W - 40, RX_H - 90); ctx.textAlign = "left";
  ctx.fillStyle = "#4b6461"; ctx.font = "18px system-ui, sans-serif";
  ctx.fillText("For any problem after treatment, call the clinic on " + CLINIC.phone + ".", 40, RX_H - 40);
}

function rxPad(pid) {
  const p = state.current && state.current.patient;
  if (!p || p.id !== pid) return toast("Open the patient first", true);
  const doctor = rxDoctor();
  openModal(`<div class="row between"><h2>✍️ Prescription · ${esc(p.name)}</h2><button class="sm btn2" data-act="close">Close</button></div>
    <div class="rx-tools">
      <button type="button" class="sm on" data-rx="pen" data-c="#1a237e">Blue</button>
      <button type="button" class="sm btn2" data-rx="pen" data-c="#111">Black</button>
      <button type="button" class="sm btn2" data-rx="pen" data-c="#c62828">Red</button>
      <button type="button" class="sm btn2" data-rx="size">Thin</button>
      <button type="button" class="sm btn2" data-rx="erase">Eraser</button>
      <button type="button" class="sm btn2" data-rx="undo">Undo</button>
      <button type="button" class="sm btn2" data-rx="clear">Clear</button>
    </div>
    <div class="rx-wrap"><canvas id="rx-bg" width="${RX_W}" height="${RX_H}"></canvas><canvas id="rx-ink" width="${RX_W}" height="${RX_H}"></canvas></div>
    <p class="small muted">Write with the stylus or finger. Patient details are filled in for you. Once a stylus is used, finger touches are ignored so your palm can rest on the screen.</p>
    <div class="actions"><button type="button" class="btn2" data-rx="save">Save only</button><button type="button" data-rx="send">Save &amp; send on WhatsApp</button></div>`);
  $("#sheet").classList.add("rx");
  const bg = $("#rx-bg"), ink = $("#rx-ink"), ctx = ink.getContext("2d");
  drawLetterhead(bg.getContext("2d"), p, doctor);

  const strokes = []; let cur = null, color = "#1a237e", thin = false, erase = false, penSeen = false;
  const pos = (e) => { const r = ink.getBoundingClientRect(); return [(e.clientX - r.left) * RX_W / r.width, (e.clientY - r.top) * RX_H / r.height, e.pressure || 0.5]; };
  const widthOf = (s, pr) => s.erase ? 34 : (s.thin ? 2.2 : 3.6) * (s.pen ? 0.6 + pr : 1);
  function seg(s, a, b) {
    ctx.globalCompositeOperation = s.erase ? "destination-out" : "source-over";
    ctx.strokeStyle = s.color; ctx.lineCap = ctx.lineJoin = "round"; ctx.lineWidth = widthOf(s, b[2]);
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
  }
  function redraw() {
    ctx.clearRect(0, 0, RX_W, RX_H);
    for (const s of strokes) { if (s.pts.length === 1) seg(s, s.pts[0], s.pts[0]); for (let i = 1; i < s.pts.length; i++) seg(s, s.pts[i - 1], s.pts[i]); }
    ctx.globalCompositeOperation = "source-over";
  }
  ink.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "pen") penSeen = true;
    if (penSeen && e.pointerType === "touch") return;
    e.preventDefault(); ink.setPointerCapture(e.pointerId);
    cur = { color, thin, erase, pen: e.pointerType === "pen", id: e.pointerId, pts: [pos(e)] }; strokes.push(cur); seg(cur, cur.pts[0], cur.pts[0]);
  });
  ink.addEventListener("pointermove", (e) => {
    if (!cur || e.pointerId !== cur.id) return;
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of evs) { const pt = pos(ev); seg(cur, cur.pts[cur.pts.length - 1], pt); cur.pts.push(pt); }
  });
  const end = (e) => { if (cur && e.pointerId === cur.id) { cur = null; ctx.globalCompositeOperation = "source-over"; } };
  ink.addEventListener("pointerup", end); ink.addEventListener("pointercancel", end);

  const tools = $(".rx-tools");
  tools.addEventListener("click", (e) => {
    const b = e.target.closest("[data-rx]"); if (!b) return;
    const k = b.dataset.rx;
    if (k === "pen") { color = b.dataset.c; erase = false; tools.querySelectorAll("[data-rx=pen],[data-rx=erase]").forEach((x) => x.className = "sm btn2"); b.className = "sm on"; }
    if (k === "erase") { erase = true; tools.querySelectorAll("[data-rx=pen]").forEach((x) => x.className = "sm btn2"); b.className = "sm on"; }
    if (k === "size") { thin = !thin; b.textContent = thin ? "Thick" : "Thin"; }
    if (k === "undo") { strokes.pop(); redraw(); }
    if (k === "clear") { if (!confirmTap(b)) return; strokes.length = 0; redraw(); }
  });

  const save = (send, btn) => act(btn, async () => {
    if (!strokes.some((s) => !s.erase)) throw new Error("Write the prescription first");
    const out = document.createElement("canvas"); out.width = RX_W; out.height = RX_H;
    const o = out.getContext("2d"); o.drawImage(bg, 0, 0); o.drawImage(ink, 0, 0);
    const r = await api("POST", `/staff/patients/${p.id}/rx`, { image: out.toDataURL("image/png"), send, doctor });
    if (send && !r.sent) toast("Saved, but WhatsApp did not send: " + (r.send_error || "try Send again"), true);
    else toast(send ? "Prescription sent on WhatsApp" : "Prescription saved");
    go(`#/staff/patient/${p.id}/rx`);
  });
  $("[data-rx=save]").onclick = (e) => save(false, e.currentTarget);
  $("[data-rx=send]").onclick = (e) => save(true, e.currentTarget);
}

function rewardsCard(rw, p) {
  if (!rw) return "";
  const shareUrl = rw.referral_code ? shareLink(rw.referral_code, rw.ref_new_pct) : "";
  const items = [
    ...(rw.credits || []).map((c) => `<li class="item"><div class="main"><div class="t">${Number(c.percent) ? Number(c.percent) + "% off" : money(c.amount) + " off"}</div><div class="s">${esc(c.note || "")}</div></div><span class="chip confirmed">credit</span></li>`),
    ...(rw.packages || []).map((x) => `<li class="item"><div class="main"><div class="t">${esc(x.name)}</div><div class="s">${pkgLeft(x) || "—"}${Number(x.discount_pct) ? ` · ${Number(x.discount_pct)}% off others` : ""} · till ${nice(x.valid_until)}</div></div><span class="chip done">package</span></li>`),
  ];
  return `<div class="card"><div class="row between"><h3>Rewards</h3>
    ${rw.referral_code ? `<div class="row"><span class="small muted">Referral code</span> <span class="code">${esc(rw.referral_code)}</span>
      <a class="btn sm btn2" href="${shareUrl}" target="_blank" rel="noopener">Share</a></div>` : ""}</div>
    ${rw.referred_by ? `<p class="small">Referred by <a href="#/staff/patient/${esc(rw.referred_by.id)}">${esc(rw.referred_by.name)} (${esc(rw.referred_by.patient_no)})</a></p>` : ""}
    ${rw.loyalty?.on ? `<p class="small">Regular patient: ${rw.loyalty.paid} paid bill(s)${rw.loyalty.eligible ? ` · <b>${Number(rw.loyalty.pct)}% off applies</b>` : ` · ${Number(rw.loyalty.pct)}% off after ${rw.loyalty.needed}`}</p>` : ""}
    ${items.length ? `<ul class="list">${items.join("")}</ul>` : `<p class="empty small">No credits or packages.</p>`}</div>`;
}

async function sellPackage(pid) {
  const pkgs = await api("GET", "/staff/packages");
  if (!pkgs.length) return toast(isAdmin() ? "Make a package first in More" : "No packages yet. Ask the admin to add one.", true);
  openModal(`<h2>Sell a package</h2><form id="f-sell">
    <label>Package</label><select name="package_id">${pkgs.filter((x) => x.active).map((x) => `<option value="${x.id}">${esc(x.name)} · ${money(x.price)}</option>`).join("")}</select>
    <ul class="list">${pkgs.filter((x) => x.active).map((x) => `<li class="item"><div class="main"><div class="t">${esc(x.name)}</div>
      <div class="s">${(x.items || []).map((i) => `${esc(i.name)} × ${i.count}`).join(", ") || "—"}${Number(x.discount_pct) ? ` · ${Number(x.discount_pct)}% off other treatments` : ""} · ${x.validity_days} days</div></div></li>`).join("")}</ul>
    <p class="small muted">This makes a bill for the package. The package starts today.</p>
    <div class="actions"><button type="button" class="btn2" data-act="close">Close</button><button type="submit">Sell</button></div></form>`);
  $("#f-sell").onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => {
    const r = await api("POST", `/staff/patients/${pid}/packages`, form(e.target));
    toast("Package started"); billMenu(r.invoice.id, r.invoice);
  }); };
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
    <label>Treatment done (care instructions are picked from this, e.g. "extraction 38", "RCT 46")</label><textarea name="treatment_done">${esc(v.treatment_done || "")}</textarea>
    <label>Medicines</label><textarea name="prescription" placeholder="One per line: name, dose, how many days">${esc(v.prescription || "")}</textarea>
    <label>Advice</label><input name="advice" value="${esc(v.advice || "")}">
    <label>Next visit (patient gets a WhatsApp reminder the day before)</label><input type="date" name="next_visit" value="${esc(v.next_visit || "")}">
    <div class="actions"><button type="button" class="btn2" data-act="close">Close</button><button type="submit">Save visit</button></div></form>`);
  $("#f-visit").onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => {
    const b = form(e.target);
    b.teeth = String(b.teeth || "").split(/[^\d]+/).filter(Boolean).map(Number);
    const r = v.id ? await api("PUT", "/staff/visits/" + v.id, b) : await api("POST", "/staff/visits", { ...b, patient_id: pid, appointment_id: aid || null });
    const n = (r.care || []).length;
    if (n && r.care_sent_at) toast("Visit saved · care instructions sent on WhatsApp");
    else if (n) toast("Visit saved · care instructions not sent: " + (r.care_send_error || "try Send"), true);
    else toast("Visit saved");
    closeModal(); go("#/staff/patient/" + pid + "/visits");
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
    <div id="b-offers"></div>
    <div class="grid2"><div><label>Extra discount ₹</label><input id="b-disc" inputmode="decimal" value="0"></div><div class="total" id="b-total">₹0</div></div>
    <div class="actions"><button type="button" class="btn2" data-act="close">Close</button><button id="b-save">Save bill</button></div>`);
  const off = new Set(); // offers staff unticked
  let offerKeys = [];
  const useList = () => offerKeys.filter((k) => !off.has(k));
  const draw = () => {
    $("#b-rows").innerHTML = items.map((i, k) => `<div class="bill-row">
      <input data-k="${k}" data-f="name" value="${esc(i.name)}"><input data-k="${k}" data-f="qty" inputmode="numeric" value="${i.qty}">
      <input data-k="${k}" data-f="price" inputmode="decimal" value="${i.price}"><button class="sm danger" data-k="${k}" data-f="del">✕</button></div>`).join("");
    total();
  };
  let seq = 0, timer;
  const total = () => { clearTimeout(timer); timer = setTimeout(preview, 250); };
  const preview = async () => {
    const my = ++seq;
    const clean = items.filter((i) => String(i.name).trim());
    let r;
    try { r = await api("POST", "/staff/invoices/preview", { patient_id: pid, items: clean, discount: $("#b-disc").value, use: offerKeys.length ? useList() : null }); }
    catch (e) { return toast(e.message, true); }
    if (my !== seq || !$("#b-offers")) return;
    offerKeys = [...new Set(r.offers.map((o) => o.key))];
    $("#b-offers").innerHTML = r.offers.length ? `<h3>Offers</h3>${r.offers.map((o) => `
      <label class="offer"><input type="checkbox" data-key="${esc(o.key)}" ${off.has(o.key) ? "" : "checked"}>
      <span>${esc(o.label)}</span><span class="amt">− ${money(o.amount)}</span></label>`).join("")}` : "";
    $("#b-total").textContent = money(r.total);
  };
  $("#b-offers").onchange = (e) => { const k = e.target.dataset.key; if (!k) return; if (e.target.checked) off.delete(k); else off.add(k); total(); };
  $("#b-add").onchange = (e) => {
    const o = e.target.selectedOptions[0]; if (!o.value) return;
    items.push({ name: o.value === "__other" ? "" : o.value, qty: 1, price: Number(o.dataset.p) || 0 });
    e.target.value = ""; draw();
  };
  $("#b-rows").oninput = (e) => { const k = e.target.dataset.k, f = e.target.dataset.f; if (k !== undefined && f !== "del") { items[k][f] = e.target.value; total(); } };
  $("#b-rows").onclick = (e) => { if (e.target.dataset.f === "del") { items.splice(Number(e.target.dataset.k), 1); draw(); } };
  $("#b-disc").oninput = total;
  $("#b-save").onclick = (e) => act(e.target, async () => {
    clearTimeout(timer); await preview(); // staff see the final offers before saving
    const inv = await api("POST", "/staff/invoices", { patient_id: pid, items, discount: $("#b-disc").value, use: offerKeys.length ? useList() : [] });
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
  const [msgs, staff, treatments, rules, pkgs, care] = await Promise.all([
    api("GET", "/staff/messages"), admin ? api("GET", "/staff/staff") : [], admin ? api("GET", "/staff/treatments") : [],
    admin ? api("GET", "/staff/rewards") : null, admin ? api("GET", "/staff/packages") : [], admin ? api("GET", "/staff/care") : [],
  ]);
  state.pkgs = pkgs; state.care = care;
  view.innerHTML = `
  ${admin ? `<div class="card"><div class="row between"><h3>Staff logins</h3><button class="sm" data-act="add-staff">+ Add</button></div>
    <ul class="list">${staff.map((s) => `<li class="item"><div class="main"><div class="t">${esc(s.name)}</div><div class="s">${esc(s.username)} · ${esc(s.role)}</div></div>
    <button class="sm ${s.active ? "danger" : "btn2"}" data-act="staff-toggle" data-id="${s.id}" data-on="${s.active ? 0 : 1}">${s.active ? "Disable" : "Enable"}</button></li>`).join("") || `<p class="empty">No staff yet. Add doctors and reception.</p>`}</ul></div>
  <div class="card"><div class="row between"><h3>Price list</h3><button class="sm" data-act="add-price">+ Add</button></div>
    <ul class="list">${treatments.map((t) => `<li class="item tap" data-act="edit-price" data-name="${esc(t.name)}" data-price="${t.price}"><div class="main">${esc(t.name)}</div><b>${Number(t.price) ? money(t.price) : "set price"}</b></li>`).join("")}</ul></div>
  <div class="card"><h3>Referral and regular-patient discounts</h3><form id="f-rules">
    <div class="grid2"><div><label>New patient (referred) gets % off first bill</label><input name="ref_new_pct" inputmode="decimal" value="${rules.ref_new_pct}"></div>
    <div><label>Referrer gets ₹ credit (after friend's first bill is paid)</label><input name="ref_referrer_amount" inputmode="decimal" value="${rules.ref_referrer_amount}"></div></div>
    <label class="check"><input type="checkbox" name="loyalty_on" ${rules.loyalty_on ? "checked" : ""}> Regular-patient discount on</label>
    <div class="grid2"><div><label>After how many paid bills</label><input name="loyalty_visits" inputmode="numeric" value="${rules.loyalty_visits}"></div>
    <div><label>% off for regular patients</label><input name="loyalty_pct" inputmode="decimal" value="${rules.loyalty_pct}"></div></div>
    <p class="small muted">Set a value to 0 to turn that discount off. Staff can untick any offer on a bill.</p>
    <div class="actions"><button type="submit">Save</button></div></form></div>
  <div class="card"><div class="row between"><h3>Packages</h3><button class="sm" data-act="add-pkg">+ Add</button></div>
    <ul class="list">${pkgs.map((x) => `<li class="item tap" data-act="edit-pkg" data-id="${x.id}"><div class="main"><div class="t">${esc(x.name)} · ${money(x.price)}</div>
      <div class="s">${(x.items || []).map((i) => `${esc(i.name)} × ${i.count}`).join(", ") || "—"}${Number(x.discount_pct) ? ` · ${Number(x.discount_pct)}% off others` : ""} · ${x.validity_days} days</div></div>
      ${x.active ? "" : `<span class="chip cancelled">off</span>`}</li>`).join("") || `<p class="empty">No packages yet. Example: "Family cleaning pack".</p>`}</ul></div>
  <div class="card"><div class="row between"><h3>Care instructions</h3><button class="sm" data-act="add-care">+ Add</button></div>
    <p class="small muted">Sent on WhatsApp and shown in the patient app when the doctor's "Treatment done" has one of the keywords.</p>
    <ul class="list">${care.map((c) => `<li class="item tap" data-act="edit-care" data-id="${c.id}"><div class="main"><div class="t">${esc(c.name_en)}</div>
      <div class="s">${esc(c.keywords)}</div></div>${c.active ? "" : `<span class="chip cancelled">off</span>`}</li>`).join("") || `<p class="empty">No care instructions yet.</p>`}</ul></div>` : ""}
  <div class="card"><h3>WhatsApp messages sent</h3><ul class="list">${msgs.map((m) => `
    <li class="item"><div class="main"><div class="t">${esc(m.patient?.name || "-")} · ${esc(m.kind)}</div>
    <div class="s">${new Date(m.created_at).toLocaleString("en-IN")}${m.detail ? " · " + esc(m.detail) : ""}</div></div>
    <span class="chip ${m.status === "sent" ? "done" : "cancelled"}">${esc(m.status)}</span></li>`).join("") || `<p class="empty">Nothing yet.</p>`}</ul></div>`;
  const fr = $("#f-rules");
  if (fr) fr.onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => {
    const b = form(e.target); b.loyalty_on = Boolean(b.loyalty_on);
    await api("PUT", "/staff/rewards", b); toast("Saved");
  }); };
}

function pkgForm(x = { items: [], validity_days: 365, active: true }) {
  if (!state.treatments.length) api("GET", "/staff/treatments").then((t) => { state.treatments = t; }).catch(() => {});
  const rows = (x.items || []).concat([{ name: "", count: "" }, { name: "", count: "" }]);
  const row = (i) => `<div class="pkg-row"><input list="tl" class="pi-name" value="${esc(i.name)}" placeholder="Treatment"><input class="pi-count" inputmode="numeric" value="${esc(i.count)}" placeholder="Times"><span></span></div>`;
  openModal(`<h2>${x.id ? "Edit package" : "New package"}</h2><form id="f-pkg">
    <label>Name</label><input name="name" value="${esc(x.name || "")}" ${x.id ? "readonly" : ""} required maxlength="80">
    <div class="grid2"><div><label>Price ₹</label><input name="price" inputmode="decimal" value="${esc(x.price ?? "")}" required></div>
    <div><label>Valid for (days)</label><input name="validity_days" inputmode="numeric" value="${esc(x.validity_days)}"></div></div>
    <label>Treatments included (free while the package is valid)</label><div id="pi">${rows.map(row).join("")}</div>
    <button type="button" class="sm btn2" data-act="pkg-row">+ Row</button>
    <datalist id="tl">${state.treatments.map((t) => `<option value="${esc(t.name)}">`).join("")}</datalist>
    <label>% off all other treatments while valid (optional)</label><input name="discount_pct" inputmode="decimal" value="${esc(x.discount_pct || 0)}">
    <label class="check"><input type="checkbox" name="active" ${x.active !== false ? "checked" : ""}> Can be sold</label>
    <div class="actions"><button type="button" class="btn2" data-act="close">Close</button><button type="submit">Save</button></div></form>`);
  $("#f-pkg").onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => {
    const b = form(e.target);
    b.active = Boolean(b.active);
    b.items = [...document.querySelectorAll("#pi .pkg-row")].map((r) => ({ name: $(".pi-name", r).value.trim(), count: Number($(".pi-count", r).value) || 0 }))
      .filter((i) => i.name && i.count > 0);
    await api("POST", "/staff/packages", b); toast("Saved"); render();
  }); };
}

function careForm(c = { active: true }) {
  openModal(`<h2>${c.id ? esc(c.name_en) : "New care instructions"}</h2><form id="f-care">
    <label>Name (English)</label><input name="name_en" value="${esc(c.name_en || "")}" required maxlength="80">
    <div class="grid2"><div><label>Name (Tamil)</label><input name="name_ta" value="${esc(c.name_ta || "")}"></div>
    <div><label>Name (Hindi)</label><input name="name_hi" value="${esc(c.name_hi || "")}"></div></div>
    <label>Keywords in "Treatment done" (comma-separated)</label><input name="keywords" value="${esc(c.keywords || "")}" placeholder="extraction, extract, wisdom">
    <label>Instructions in English (one per line)</label><textarea name="text_en">${esc(c.text_en || "")}</textarea>
    <label>Instructions in Tamil (one per line)</label><textarea name="text_ta">${esc(c.text_ta || "")}</textarea>
    <label>Instructions in Hindi (one per line)</label><textarea name="text_hi">${esc(c.text_hi || "")}</textarea>
    <p class="small muted">"Call the clinic on 90423 66909 if heavy bleeding, swelling or fever" is always added.</p>
    <label class="check"><input type="checkbox" name="active" ${c.active !== false ? "checked" : ""}> In use</label>
    <input type="hidden" name="topic" value="${esc(c.topic || "")}">
    <div class="actions"><button type="button" class="btn2" data-act="close">Close</button><button type="submit">Save</button></div></form>`);
  $("#f-care").onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => {
    const b = form(e.target); b.active = Boolean(b.active);
    await api("POST", "/staff/care", b); toast("Saved"); render();
  }); };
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
    case "sell-pkg": return run(() => sellPackage(pid));
    case "send-care": return run(async () => { await api("POST", `/staff/visits/${id}/send-care`); toast("Care instructions sent on WhatsApp"); render(); });
    case "add-pkg": return pkgForm();
    case "edit-pkg": return pkgForm((state.pkgs || []).find((x) => x.id === id));
    case "pkg-row": return $("#pi").insertAdjacentHTML("beforeend", `<div class="pkg-row"><input list="tl" class="pi-name" placeholder="Treatment"><input class="pi-count" inputmode="numeric" placeholder="Times"><span></span></div>`);
    case "rx-new": return rxPad(pid);
    case "rx-open": return run(async () => { const r = await api("GET", `/staff/rx/${id}/link`); window.open(r.url, "_blank", "noopener"); });
    case "rx-send": return run(async () => { await api("POST", `/staff/rx/${id}/send`); toast("Prescription sent on WhatsApp"); render(); });
    case "add-care": return careForm();
    case "edit-care": return careForm((state.care || []).find((x) => x.id === id));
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
