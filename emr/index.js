// Chendure Dental Care clinic app (staff + patients), stored in Supabase.
// Mounted by server.js. Does nothing until SUPABASE_URL and SUPABASE_SERVICE_KEY are set.

const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { createClient } = require("@supabase/supabase-js");
const U = require("./util");
const wa = require("./whatsapp");
const { billPage } = require("./bill");
const R = require("./rewards");
const C = require("./care");

const {
  SUPABASE_URL,
  SUPABASE_SERVICE_KEY,
  SESSION_SECRET,
  ADMIN_USERNAME,
  ADMIN_PIN,
  JOBS_KEY,
  PUBLIC_URL,
  ANDROID_PACKAGE = "com.chendure.dental",
  ANDROID_SHA256,          // signing-key fingerprint(s) from Play Console, comma-separated
} = process.env;

const enabled = Boolean(SUPABASE_URL && SUPABASE_SERVICE_KEY && SESSION_SECRET);
const db = enabled ? createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } }) : null;

function must(r) {
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

// ---------- sessions (signed, httpOnly cookies) ----------

const STAFF_HOURS = 12;
const PATIENT_DAYS = 30;

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("base64url");
  return `${body}.${mac}`;
}

function unsign(token) {
  const [body, mac] = String(token || "").split(".");
  if (!body || !mac) return null;
  const want = crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("base64url");
  if (mac.length !== want.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString());
    return p.exp > Date.now() ? p : null;
  } catch (_) {
    return null;
  }
}

function readCookie(req, name) {
  const m = (req.headers.cookie || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : "";
}

function setCookie(res, name, value, maxAgeSec) {
  res.append(
    "Set-Cookie",
    `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSec}`
  );
}

// ---------- rate limiting / lockout ----------

const buckets = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const hits = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (hits.length >= max) return true;
  hits.push(now);
  buckets.set(key, hits);
  if (buckets.size > 5000) buckets.clear();
  return false;
}
const ipOf = (req) => (req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim();

// ---------- auth middleware ----------

function staffOnly(...roles) {
  return (req, res, next) => {
    const s = unsign(readCookie(req, "cdc_staff"));
    if (!s || s.t !== "staff") return res.status(401).json({ error: "Please log in" });
    if (roles.length && !roles.includes(s.role) && s.role !== "admin") {
      return res.status(403).json({ error: "Not allowed for your role" });
    }
    req.staff = s;
    next();
  };
}

function patientOnly(req, res, next) {
  const s = unsign(readCookie(req, "cdc_patient"));
  if (!s || s.t !== "patient") return res.status(401).json({ error: "Please log in" });
  req.patientId = s.pid;
  next();
}

// Same-origin check for every write (cookies are SameSite=Strict too).
function sameOrigin(req, res, next) {
  if (req.method === "GET") return next();
  const origin = req.headers.origin;
  if (origin && origin !== `https://${req.headers.host}` && origin !== `http://${req.headers.host}`) {
    return res.status(403).json({ error: "Bad origin" });
  }
  next();
}

const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((err) => {
    if (err.status && err.status < 500 && !res.headersSent) return res.status(err.status).json({ error: err.message });
    console.error("EMR:", err.message);
    if (!res.headersSent) res.status(500).json({ error: "Something went wrong. Please try again." });
  });

const baseUrl = (req) => PUBLIC_URL || `https://${req.headers.host}`;

const str = (v, n = 200) => String(v ?? "").trim().slice(0, n);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const isoOrNull = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? v : null);

// ---------- shared data helpers ----------

async function upsertPatient({ name, phone, lang }) {
  const p10 = U.phone10(phone);
  if (!p10) throw new Error("bad phone");
  const found = must(await db.from("patients").select("*").eq("phone", p10).maybeSingle());
  if (found) {
    if (name && (!found.name || found.name === "Unknown")) {
      await db.from("patients").update({ name }).eq("id", found.id);
    }
    return found;
  }
  return must(
    await db.from("patients").insert({ name: name || "Unknown", phone: p10, lang: C.pickLang(lang) }).select().single()
  );
}

async function logMessage(patientId, kind, template, r) {
  await db.from("messages").insert({
    patient_id: patientId,
    kind,
    template,
    status: r.ok ? "sent" : r.skipped ? "skipped" : "failed",
    detail: r.ok ? null : String(r.text || r.reason || "").slice(0, 500),
  });
}

// ---------- referrals, credits, packages, loyalty ----------

async function getRules() {
  const row = must(await db.from("settings").select("value").eq("key", "rewards").maybeSingle());
  return R.cleanRules(row?.value || R.DEFAULTS);
}

// Find a patient by referral code, patient no (CDC-0001) or phone
async function findPatientByRef(ref) {
  const r = String(ref || "").trim();
  if (!r) return null;
  const phone = U.phone10(r);
  if (phone) return must(await db.from("patients").select("id, name, patient_no").eq("phone", phone).maybeSingle());
  const up = r.toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 20);
  if (/^CDC-\d+$/.test(up)) return must(await db.from("patients").select("id, name, patient_no").eq("patient_no", up).maybeSingle());
  return must(await db.from("patients").select("id, name, patient_no").eq("referral_code", up).maybeSingle());
}

async function paidCount(patientId) {
  const r = await db.from("invoices").select("id", { count: "exact", head: true }).eq("patient_id", patientId).eq("status", "paid");
  if (r.error) throw new Error(r.error.message);
  return r.count || 0;
}

const userError = (msg) => Object.assign(new Error(msg), { status: 400 });

// Link a new patient to the patient who referred them, and give the new patient their welcome credit.
// Only once, and only before the new patient has any paid bill.
async function setReferral(patient, ref) {
  if (!ref || patient.referred_by) return null;
  const by = await findPatientByRef(ref);
  if (!by) throw userError("Referred-by patient not found (use their phone, patient ID or referral code)");
  if (by.id === patient.id) throw userError("A patient can't refer themselves");
  if (await paidCount(patient.id)) throw userError("Referral can only be added before the first paid bill");
  const linked = must(await db.from("patients").update({ referred_by: by.id }).eq("id", patient.id).is("referred_by", null).select("id"));
  if (!linked.length) return null;
  const rules = await getRules();
  if (rules.ref_new_pct > 0) {
    must(await db.from("credits").insert({
      patient_id: patient.id, kind: "referral_new", percent: rules.ref_new_pct,
      note: `Referred by ${by.name}`, source_patient_id: by.id,
    }));
  }
  return by;
}

// When a referred patient's first bill is fully paid, the referrer gets their credit.
async function rewardReferrer(patientId) {
  const p = must(await db.from("patients").select("id, name, referred_by, referral_rewarded").eq("id", patientId).single());
  if (!p.referred_by || p.referral_rewarded) return;
  const done = must(await db.from("patients").update({ referral_rewarded: true }).eq("id", p.id).eq("referral_rewarded", false).select("id"));
  if (!done.length) return; // already done by another request
  const rules = await getRules();
  if (rules.ref_referrer_amount > 0) {
    must(await db.from("credits").insert({
      patient_id: p.referred_by, kind: "referral_referrer", amount: rules.ref_referrer_amount,
      note: `Referred ${p.name}`, source_patient_id: p.id,
    }));
  }
}

// Everything a bill needs to know: valid packages, unused credits, loyalty
async function rewardsFor(patientId) {
  const [pk, cr, rules, paid] = await Promise.all([
    db.from("patient_packages").select("*").eq("patient_id", patientId).gte("valid_until", U.todayIST()).order("created_at"),
    db.from("credits").select("*").eq("patient_id", patientId).is("used_invoice_id", null).order("created_at"),
    getRules(),
    paidCount(patientId),
  ]);
  const loyalty = {
    on: rules.loyalty_on, pct: rules.loyalty_pct, needed: rules.loyalty_visits, paid,
    eligible: rules.loyalty_on && rules.loyalty_pct > 0 && paid >= rules.loyalty_visits,
  };
  return { packages: must(pk), credits: must(cr), loyalty, rules };
}

// ---------- care instructions ----------

async function careFor(treatmentText) {
  if (!String(treatmentText || "").trim()) return [];
  const list = must(await db.from("care_instructions").select("*").eq("active", true));
  return C.matchCare(treatmentText, list).map(C.snapshot);
}

async function sendCare(visitId, base) {
  const v = must(await db.from("visits").select("id, care, care_token, patient:patients(id, name, phone, lang)").eq("id", visitId).single());
  if (!(v.care || []).length) return { ok: false, skipped: true, reason: "No care instructions on this visit" };
  const tpl = process.env.CARE_TEMPLATE || "care_instructions";
  const lang = C.pickLang(v.patient.lang);
  const link = `${base}/care/${v.care_token}`;
  const r = await wa.template(v.patient.phone, tpl, lang,
    [v.patient.name, C.careNames(v.care, lang), link], [v.patient.name, C.careNames(v.care, "en"), link]);
  await logMessage(v.patient.id, "care", tpl, r);
  if (r.ok) await db.from("visits").update({ care_sent_at: new Date().toISOString() }).eq("id", v.id);
  return r;
}

// ---------- handwritten prescriptions ----------

async function sendRx(rxId, base) {
  const rx = must(await db.from("prescriptions").select("id, token, patient:patients(id, name, phone, lang)").eq("id", rxId).single());
  const tpl = process.env.RX_TEMPLATE || "prescription_ready";
  const link = `${base}/rx/${rx.token}`;
  const r = await wa.template(rx.patient.phone, tpl, C.pickLang(rx.patient.lang), [rx.patient.name, link]);
  await logMessage(rx.patient.id, "prescription", tpl, r);
  if (r.ok) await db.from("prescriptions").update({ sent_at: new Date().toISOString() }).eq("id", rx.id);
  return r;
}

const RX_TEXT = {
  ta: { title: "மருந்துச் சீட்டு", print: "அச்சிட / சேமிக்க: உலாவி மெனுவில் Print அல்லது Download அழுத்தவும்." },
  en: { title: "Prescription", print: "To print or save, use your browser's Print or Download option." },
  hi: { title: "पर्चा", print: "प्रिंट या सेव करने के लिए ब्राउज़र में Print या Download चुनें।" },
};

function rxPage(rx) {
  const L = RX_TEXT[rx.patient?.lang] ? rx.patient.lang : "en";
  const e = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  return `<!doctype html><html lang="${L}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${RX_TEXT[L].title} · Chendure Dental Care</title>
<style>body{margin:0;background:#eef3f2;font-family:system-ui,sans-serif;color:#17302d}main{max-width:820px;margin:0 auto;padding:14px}
h1{font-size:18px;margin:6px 0 10px}img{width:100%;height:auto;background:#fff;border-radius:10px;box-shadow:0 2px 10px rgba(0,0,0,.08)}
p{font-size:13px;color:#4b6461}@media print{body{background:#fff}main{padding:0}h1,p{display:none}img{box-shadow:none;border-radius:0}}</style></head>
<body><main><h1>${RX_TEXT[L].title} · ${e(rx.patient?.name)}</h1><img src="${rx.image}" alt="${RX_TEXT[L].title}"><p>${RX_TEXT[L].print}</p></main></body></html>`;
}

// Called by server.js after Nethra or the website books an appointment.
async function recordBooking(a) {
  if (!enabled) return;
  try {
    const phone = U.phone10(a.phone) || U.phone10(a.callerNumber);
    if (!phone) return console.log(`EMR: booking ${a.executionId} has no valid phone, not added`);
    const p = await upsertPatient({ name: a.name, phone, lang: a.lang });
    const r = await db.from("appointments").upsert(
      {
        patient_id: p.id,
        date: U.parseDate(a.date),
        date_text: str(a.date, 60),
        time: str(a.time, 30),
        reason: str(a.reason, 200),
        source: String(a.executionId).startsWith("web-") ? "website" : "nethra",
        external_id: a.executionId,
      },
      { onConflict: "external_id", ignoreDuplicates: true }
    );
    must(r);
    console.log(`EMR: booking ${a.executionId} added for ${p.patient_no}`);
  } catch (err) {
    console.error(`EMR: booking ${a.executionId}:`, err.message);
  }
}

// ---------- scheduled jobs (called by n8n) ----------

async function jobReminders() {
  const tomorrow = U.todayIST(1);
  const rows = must(
    await db.from("appointments")
      .select("id, date, time, patient:patients(id, name, phone, lang)")
      .eq("date", tomorrow).in("status", ["booked", "confirmed"]).is("reminder_sent_at", null)
  );
  let sent = 0;
  for (const a of rows) {
    const tpl = process.env.REMINDER_TEMPLATE || "appointment_reminder";
    const r = await wa.template(a.patient.phone, tpl, a.patient.lang, [a.patient.name, U.niceDate(a.date), a.time || "-"]);
    await logMessage(a.patient.id, "reminder", tpl, r);
    if (r.ok) { sent++; await db.from("appointments").update({ reminder_sent_at: new Date().toISOString() }).eq("id", a.id); }
  }
  return { checked: rows.length, sent };
}

async function jobFollowups() {
  // "How are you feeling?" two days after a treatment visit
  const day = U.todayIST(-2);
  const rows = must(
    await db.from("visits")
      .select("id, treatment_done, patient:patients(id, name, phone, lang)")
      .eq("visit_date", day).is("followup_sent_at", null)
  );
  let sent = 0;
  for (const v of rows.filter((x) => x.treatment_done)) {
    const tpl = process.env.FOLLOWUP_TEMPLATE || "treatment_followup";
    const r = await wa.template(v.patient.phone, tpl, v.patient.lang, [v.patient.name]);
    await logMessage(v.patient.id, "followup", tpl, r);
    if (r.ok) { sent++; await db.from("visits").update({ followup_sent_at: new Date().toISOString() }).eq("id", v.id); }
  }
  return { checked: rows.length, sent };
}

async function jobReviews() {
  // Next review visit the doctor set, reminded the day before
  const tomorrow = U.todayIST(1);
  const rows = must(
    await db.from("visits")
      .select("id, next_visit, patient:patients(id, name, phone, lang)")
      .eq("next_visit", tomorrow).is("review_reminder_sent_at", null)
  );
  let sent = 0;
  for (const v of rows) {
    const tpl = process.env.REVIEW_TEMPLATE || "review_reminder";
    const r = await wa.template(v.patient.phone, tpl, v.patient.lang, [v.patient.name, U.niceDate(v.next_visit)]);
    await logMessage(v.patient.id, "review", tpl, r);
    if (r.ok) { sent++; await db.from("visits").update({ review_reminder_sent_at: new Date().toISOString() }).eq("id", v.id); }
  }
  return { checked: rows.length, sent };
}

// ---------- OTP for patients ----------

const otps = new Map(); // phone -> { hash, exp, tries }

// ---------- routes ----------

function setup(app, { notifyClinic } = {}) {
  // Security headers for every page
  app.use((req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Referrer-Policy", "no-referrer");
    res.set("X-Frame-Options", "DENY");
    res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    res.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    next();
  });

  // Play Store app (Trusted Web Activity) proves it owns this site with this file
  app.get("/.well-known/assetlinks.json", (_req, res) => {
    const prints = String(ANDROID_SHA256 || "").split(",").map((s) => s.trim()).filter(Boolean);
    res.json(prints.length ? [{
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: prints },
    }] : []);
  });

  const appDir = path.join(__dirname, "public");
  app.use("/app", (req, res, next) => {
    res.set(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    );
    res.set("Cache-Control", "no-cache");
    next();
  }, express.static(appDir, { index: "index.html" }));

  // Bill link sent on WhatsApp (long random token, no login needed)
  app.get("/bill/:token", wrap(async (req, res) => {
    if (!enabled || !/^[a-f0-9]{64}$/.test(req.params.token)) return res.status(404).send("Not found");
    const inv = must(await db.from("invoices").select("*, patient:patients(name, phone, patient_no)").eq("token", req.params.token).maybeSingle());
    if (!inv) return res.status(404).send("Not found");
    res.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'");
    res.set("Cache-Control", "private, no-store");
    res.send(billPage(inv));
  }));

  // Care instructions link sent on WhatsApp (long random token, no login needed)
  app.get("/care/:token", wrap(async (req, res) => {
    if (!enabled || !/^[a-f0-9]{64}$/.test(req.params.token)) return res.status(404).send("Not found");
    const v = must(await db.from("visits").select("visit_date, care, patient:patients(name, lang)").eq("care_token", req.params.token).maybeSingle());
    if (!v || !(v.care || []).length) return res.status(404).send("Not found");
    res.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'");
    res.set("Cache-Control", "private, no-store");
    res.send(C.carePage(v, v.patient, req.query.lang));
  }));

  // Prescription link sent on WhatsApp (long random token, no login needed)
  app.get("/rx/:token", wrap(async (req, res) => {
    if (!enabled || !/^[a-f0-9]{64}$/.test(req.params.token)) return res.status(404).send("Not found");
    const rx = must(await db.from("prescriptions").select("image, patient:patients(name, lang)").eq("token", req.params.token).maybeSingle());
    if (!rx) return res.status(404).send("Not found");
    res.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
    res.set("Cache-Control", "private, no-store");
    res.send(rxPage(rx));
  }));

  const api = express.Router();
  api.use((req, res, next) => {
    if (!enabled) return res.status(503).json({ error: "Clinic app not set up yet (Supabase keys missing)" });
    res.set("Cache-Control", "no-store");
    next();
  });
  api.use(sameOrigin);

  // ----- staff login -----
  api.post("/staff/login", wrap(async (req, res) => {
    const username = str(req.body.username, 40).toLowerCase();
    const pin = str(req.body.pin, 20);
    if (limited(`login-ip:${ipOf(req)}`, 10, 15 * 60e3) || limited(`login-u:${username}`, 5, 15 * 60e3)) {
      return res.status(429).json({ error: "Too many tries. Wait 15 minutes." });
    }
    let user = null;
    if (ADMIN_USERNAME && ADMIN_PIN && username === ADMIN_USERNAME.toLowerCase() && pin.length === ADMIN_PIN.length &&
        crypto.timingSafeEqual(Buffer.from(pin), Buffer.from(ADMIN_PIN))) {
      user = { id: null, name: "Admin", role: "admin" };
    } else {
      const s = must(await db.from("staff").select("*").eq("username", username).eq("active", true).maybeSingle());
      if (s && U.checkPin(pin, s.pin_hash)) user = s;
    }
    if (!user) return res.status(401).json({ error: "Wrong username or PIN" });
    setCookie(res, "cdc_staff", sign({ t: "staff", id: user.id, name: user.name, role: user.role, exp: Date.now() + STAFF_HOURS * 3600e3 }), STAFF_HOURS * 3600);
    res.json({ name: user.name, role: user.role });
  }));

  api.post("/staff/logout", (req, res) => { setCookie(res, "cdc_staff", "", 0); res.json({ ok: true }); });
  api.get("/staff/me", staffOnly(), (req, res) => res.json({ name: req.staff.name, role: req.staff.role }));

  // ----- today / dashboard -----
  api.get("/staff/day", staffOnly(), wrap(async (req, res) => {
    const date = isoOrNull(req.query.date) || U.todayIST();
    const appts = must(await db.from("appointments")
      .select("*, patient:patients(id, name, phone, patient_no)").eq("date", date).order("time"));
    const undated = must(await db.from("appointments")
      .select("*, patient:patients(id, name, phone, patient_no)").is("date", null).in("status", ["booked", "confirmed"])
      .order("created_at", { ascending: false }).limit(20));
    const unpaid = must(await db.from("invoices").select("total, paid").neq("status", "paid"));
    const todayPay = must(await db.from("payments").select("amount").gte("paid_at", `${date}T00:00:00+05:30`).lte("paid_at", `${date}T23:59:59+05:30`));
    res.json({
      date, appointments: appts, undated,
      dues: unpaid.reduce((s, i) => s + num(i.total) - num(i.paid), 0),
      collected: todayPay.reduce((s, p) => s + num(p.amount), 0),
    });
  }));

  // ----- patients -----
  api.get("/staff/patients", staffOnly(), wrap(async (req, res) => {
    const q = str(req.query.q, 40).replace(/[%,()]/g, "");
    let query = db.from("patients").select("id, patient_no, name, phone, age, gender").order("created_at", { ascending: false }).limit(50);
    if (q) query = query.or(`name.ilike.%${q}%,phone.ilike.%${q}%,patient_no.ilike.%${q}%`);
    res.json(must(await query));
  }));

  api.post("/staff/patients", staffOnly(), wrap(async (req, res) => {
    const phone = U.phone10(req.body.phone);
    if (!phone || !str(req.body.name)) return res.status(400).json({ error: "Name and a 10-digit mobile number are needed" });
    const exists = must(await db.from("patients").select("id").eq("phone", phone).maybeSingle());
    if (exists) return res.status(409).json({ error: "A patient with this number already exists", id: exists.id });
    const p = must(await db.from("patients").insert({
      name: str(req.body.name, 80), phone, gender: str(req.body.gender, 10) || null,
      age: num(req.body.age) || null, address: str(req.body.address, 300) || null,
      medical_history: str(req.body.medical_history, 1000) || null, lang: C.pickLang(req.body.lang),
    }).select().single());
    if (str(req.body.referred_by_ref, 40)) {
      try { await setReferral(p, str(req.body.referred_by_ref, 40)); }
      catch (e) { return res.status(e.status || 500).json({ error: `Patient saved, but: ${e.message}`, id: p.id }); }
    }
    res.json(p);
  }));

  api.get("/staff/patients/:id", staffOnly(), wrap(async (req, res) => {
    const id = req.params.id;
    const [p, appts, visits, teeth, invoices, rxs] = await Promise.all([
      db.from("patients").select("*").eq("id", id).maybeSingle(),
      db.from("appointments").select("*").eq("patient_id", id).order("date", { ascending: false, nullsFirst: true }),
      db.from("visits").select("*").eq("patient_id", id).order("visit_date", { ascending: false }),
      db.from("tooth_records").select("*").eq("patient_id", id),
      db.from("invoices").select("*").eq("patient_id", id).order("created_at", { ascending: false }),
      db.from("prescriptions").select("id, visit_id, doctor, sent_at, created_at").eq("patient_id", id).order("created_at", { ascending: false }),
    ]);
    const patient = must(p);
    if (!patient) return res.status(404).json({ error: "Patient not found" });
    delete patient.portal_token;
    const clinical = ["doctor", "admin"].includes(req.staff.role);
    const rw = await rewardsFor(id);
    const referredBy = patient.referred_by
      ? must(await db.from("patients").select("id, name, patient_no").eq("id", patient.referred_by).maybeSingle()) : null;
    res.json({
      rewards: {
        packages: rw.packages, credits: rw.credits, loyalty: rw.loyalty, referred_by: referredBy,
        referral_code: patient.referral_code, ref_new_pct: rw.rules.ref_new_pct,
      },
      patient, appointments: must(appts), teeth: must(teeth), invoices: must(invoices), prescriptions: must(rxs),
      visits: must(visits).map((v) => (clinical ? v : {
        id: v.id, visit_date: v.visit_date, doctor: v.doctor, treatment_done: v.treatment_done, next_visit: v.next_visit,
        care: v.care, care_sent_at: v.care_sent_at,
      })),
    });
  }));

  api.put("/staff/patients/:id", staffOnly(), wrap(async (req, res) => {
    const upd = {};
    if (req.body.name !== undefined) upd.name = str(req.body.name, 80);
    if (req.body.phone !== undefined) {
      const p = U.phone10(req.body.phone);
      if (!p) return res.status(400).json({ error: "Enter a 10-digit mobile number" });
      upd.phone = p;
    }
    for (const k of ["gender", "address", "medical_history", "notes"]) if (req.body[k] !== undefined) upd[k] = str(req.body[k], 1000) || null;
    if (req.body.age !== undefined) upd.age = num(req.body.age) || null;
    if (req.body.lang !== undefined) upd.lang = C.pickLang(req.body.lang);
    const p = must(await db.from("patients").update(upd).eq("id", req.params.id).select().single());
    if (str(req.body.referred_by_ref, 40)) await setReferral(p, str(req.body.referred_by_ref, 40));
    res.json(p);
  }));

  api.put("/staff/patients/:id/teeth/:tooth", staffOnly("doctor"), wrap(async (req, res) => {
    const tooth = num(req.params.tooth);
    if (!(tooth >= 11 && tooth <= 85)) return res.status(400).json({ error: "Bad tooth number" });
    const condition = str(req.body.condition, 40);
    if (!condition || condition === "healthy") {
      must(await db.from("tooth_records").delete().eq("patient_id", req.params.id).eq("tooth", tooth));
      return res.json({ ok: true });
    }
    res.json(must(await db.from("tooth_records").upsert({
      patient_id: req.params.id, tooth, condition, note: str(req.body.note, 300) || null, updated_at: new Date().toISOString(),
    }).select().single()));
  }));

  // Send the patient their app link on WhatsApp
  api.post("/staff/patients/:id/send-app", staffOnly(), wrap(async (req, res) => {
    const p = must(await db.from("patients").select("*").eq("id", req.params.id).single());
    const tpl = process.env.PORTAL_TEMPLATE || "patient_app_link";
    const r = await wa.template(p.phone, tpl, p.lang, [p.name, `${baseUrl(req)}/app/`]);
    await logMessage(p.id, "portal", tpl, r);
    if (!r.ok) return res.status(502).json({ error: "WhatsApp did not send: " + (r.reason || r.status) });
    res.json({ ok: true });
  }));

  // ----- appointments -----
  api.post("/staff/appointments", staffOnly(), wrap(async (req, res) => {
    const date = isoOrNull(req.body.date);
    if (!req.body.patient_id || !date) return res.status(400).json({ error: "Pick a patient and a date" });
    res.json(must(await db.from("appointments").insert({
      patient_id: req.body.patient_id, date, time: str(req.body.time, 30), doctor: str(req.body.doctor, 60) || null,
      reason: str(req.body.reason, 200), status: "confirmed", source: "reception",
    }).select().single()));
  }));

  api.patch("/staff/appointments/:id", staffOnly(), wrap(async (req, res) => {
    const upd = {};
    if (req.body.status) {
      if (!["booked", "confirmed", "arrived", "done", "cancelled", "no_show"].includes(req.body.status)) return res.status(400).json({ error: "Bad status" });
      upd.status = req.body.status;
    }
    if (req.body.date !== undefined) { upd.date = isoOrNull(req.body.date); upd.reminder_sent_at = null; }
    if (req.body.time !== undefined) upd.time = str(req.body.time, 30);
    if (req.body.doctor !== undefined) upd.doctor = str(req.body.doctor, 60) || null;
    res.json(must(await db.from("appointments").update(upd).eq("id", req.params.id).select().single()));
  }));

  // ----- visits (doctor) -----
  const visitFields = (b) => ({
    doctor: str(b.doctor, 60) || null, complaint: str(b.complaint, 1000) || null, findings: str(b.findings, 2000) || null,
    diagnosis: str(b.diagnosis, 1000) || null, treatment_done: str(b.treatment_done, 1000) || null,
    teeth: Array.isArray(b.teeth) ? b.teeth.map(num).filter((t) => t >= 11 && t <= 85).slice(0, 52) : [],
    prescription: str(b.prescription, 2000) || null, advice: str(b.advice, 1000) || null, next_visit: isoOrNull(b.next_visit),
  });

  // Treatment done -> attach matching care instructions and send them once on WhatsApp
  async function careAfterSave(v, req) {
    if (!(v.care || []).length || v.care_sent_at) return v;
    const r = await sendCare(v.id, baseUrl(req)).catch((e) => ({ ok: false, reason: e.message }));
    return { ...v, care_sent_at: r.ok ? new Date().toISOString() : null, care_send_error: r.ok ? undefined : (r.reason || "not sent") };
  }

  api.post("/staff/visits", staffOnly("doctor"), wrap(async (req, res) => {
    if (!req.body.patient_id) return res.status(400).json({ error: "No patient" });
    const fields = visitFields(req.body);
    const v = must(await db.from("visits").insert({
      ...fields, care: await careFor(fields.treatment_done), patient_id: req.body.patient_id, appointment_id: req.body.appointment_id || null,
      visit_date: isoOrNull(req.body.visit_date) || U.todayIST(), created_by: req.staff.id,
    }).select().single());
    if (req.body.appointment_id) await db.from("appointments").update({ status: "done" }).eq("id", req.body.appointment_id);
    res.json(await careAfterSave(v, req));
  }));

  api.put("/staff/visits/:id", staffOnly("doctor"), wrap(async (req, res) => {
    const fields = visitFields(req.body);
    const old = must(await db.from("visits").select("care").eq("id", req.params.id).single());
    const care = await careFor(fields.treatment_done);
    const topics = (list) => JSON.stringify((list || []).map((c) => c.topic).sort());
    // Different topics than before -> send again with the new list
    const upd = { ...fields, care, ...(topics(old.care) === topics(care) ? {} : { care_sent_at: null }) };
    const v = must(await db.from("visits").update(upd).eq("id", req.params.id).select().single());
    res.json(await careAfterSave(v, req));
  }));

  api.post("/staff/visits/:id/send-care", staffOnly(), wrap(async (req, res) => {
    const r = await sendCare(req.params.id, baseUrl(req));
    if (!r.ok) return res.status(r.skipped ? 400 : 502).json({ error: r.skipped ? r.reason : "WhatsApp did not send: " + (r.reason || r.status) });
    res.json({ ok: true });
  }));

  // ----- handwritten prescription pad (doctor) -----
  api.post("/staff/patients/:id/rx", staffOnly("doctor"), wrap(async (req, res) => {
    const image = String(req.body.image || "");
    if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(image) || image.length > 1_500_000) {
      return res.status(400).json({ error: "The prescription page could not be read. Please try again." });
    }
    const p = must(await db.from("patients").select("id").eq("id", req.params.id).maybeSingle());
    if (!p) return res.status(404).json({ error: "Patient not found" });
    const rx = must(await db.from("prescriptions").insert({
      patient_id: p.id, visit_id: req.body.visit_id || null, image,
      doctor: str(req.body.doctor, 80) || req.staff.name || null, created_by: req.staff.id,
    }).select("id, doctor, sent_at, created_at").single());
    if (!req.body.send) return res.json({ ...rx, sent: false });
    const r = await sendRx(rx.id, baseUrl(req)).catch((e) => ({ ok: false, reason: e.message }));
    res.json({ ...rx, sent: r.ok, send_error: r.ok ? undefined : (r.reason || "not sent") });
  }));

  api.post("/staff/rx/:id/send", staffOnly(), wrap(async (req, res) => {
    const r = await sendRx(req.params.id, baseUrl(req));
    if (!r.ok) return res.status(502).json({ error: "WhatsApp did not send: " + (r.reason || r.status) });
    res.json({ ok: true });
  }));

  api.get("/staff/rx/:id/link", staffOnly(), wrap(async (req, res) => {
    const rx = must(await db.from("prescriptions").select("token").eq("id", req.params.id).single());
    res.json({ url: `${baseUrl(req)}/rx/${rx.token}` });
  }));

  // ----- care instruction list (admin edits) -----
  api.get("/staff/care", staffOnly(), wrap(async (_req, res) => {
    res.json(must(await db.from("care_instructions").select("*").order("name_en")));
  }));

  api.post("/staff/care", staffOnly("admin"), wrap(async (req, res) => {
    const b = req.body;
    const name_en = str(b.name_en, 80);
    if (!name_en) return res.status(400).json({ error: "English name needed" });
    const topic = str(b.topic, 40) || name_en.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40);
    const row = {
      topic, name_en, name_ta: str(b.name_ta, 80), name_hi: str(b.name_hi, 80),
      keywords: str(b.keywords, 300).toLowerCase(),
      text_en: str(b.text_en, 3000), text_ta: str(b.text_ta, 3000), text_hi: str(b.text_hi, 3000),
      active: b.active !== false && b.active !== "false", updated_at: new Date().toISOString(),
    };
    res.json(must(await db.from("care_instructions").upsert(row, { onConflict: "topic" }).select().single()));
  }));

  // ----- billing -----
  api.get("/staff/treatments", staffOnly(), wrap(async (_req, res) => {
    res.json(must(await db.from("treatments").select("*").eq("active", true).order("name")));
  }));

  api.post("/staff/treatments", staffOnly("admin"), wrap(async (req, res) => {
    const name = str(req.body.name, 80);
    if (!name) return res.status(400).json({ error: "Name needed" });
    res.json(must(await db.from("treatments").upsert({ name, price: num(req.body.price), active: req.body.active !== false }, { onConflict: "name" }).select().single()));
  }));

  const cleanItems = (items) => (Array.isArray(items) ? items : []).slice(0, 30)
    .map((i) => ({ name: str(i.name, 80), qty: Math.max(1, Math.round(num(i.qty) || 1)), price: Math.max(0, num(i.price)) }))
    .filter((i) => i.name);

  // Offers for a bill (package treatments are applied automatically; other offers start ticked and can be unticked)
  const useSet = (u) => (Array.isArray(u) ? new Set(u.map((x) => str(x, 60))) : null);

  api.post("/staff/invoices/preview", staffOnly(), wrap(async (req, res) => {
    if (!req.body.patient_id) return res.status(400).json({ error: "No patient" });
    const rw = await rewardsFor(req.body.patient_id);
    const out = R.computeDiscounts({
      items: cleanItems(req.body.items), packages: rw.packages, credits: rw.credits, loyalty: rw.loyalty,
      use: useSet(req.body.use), manual: Math.max(0, num(req.body.discount)),
    });
    res.json({ subtotal: out.subtotal, lines: out.lines, discount: out.discount, total: out.total, offers: out.offers });
  }));

  api.post("/staff/invoices", staffOnly(), wrap(async (req, res) => {
    const items = cleanItems(req.body.items);
    if (!req.body.patient_id || !items.length) return res.status(400).json({ error: "Add at least one item" });
    const rw = await rewardsFor(req.body.patient_id);
    // The server works the discounts out again: amounts sent from the phone are never trusted.
    const out = R.computeDiscounts({
      items, packages: rw.packages, credits: rw.credits, loyalty: rw.loyalty,
      use: useSet(req.body.use), manual: Math.max(0, num(req.body.discount)),
    });
    const inv = must(await db.from("invoices").insert({
      patient_id: req.body.patient_id, visit_id: req.body.visit_id || null, items,
      discount: out.discount, discount_lines: out.lines, total: out.total,
    }).select().single());
    for (const [ppId, remaining] of Object.entries(out.usedPackages)) {
      await db.from("patient_packages").update({ remaining }).eq("id", ppId).eq("patient_id", req.body.patient_id);
    }
    for (const cId of out.usedCredits) {
      await db.from("credits").update({ used_invoice_id: inv.id, used_at: new Date().toISOString() }).eq("id", cId).is("used_invoice_id", null);
    }
    for (const [cId, left] of Object.entries(out.partialCredits)) {
      await db.from("credits").update({ amount: left }).eq("id", cId).is("used_invoice_id", null);
    }
    res.json(inv);
  }));

  api.post("/staff/invoices/:id/pay", staffOnly(), wrap(async (req, res) => {
    const amount = Math.round(num(req.body.amount) * 100) / 100;
    if (amount <= 0) return res.status(400).json({ error: "Enter the amount paid" });
    const inv = must(await db.from("invoices").select("*").eq("id", req.params.id).single());
    const due = num(inv.total) - num(inv.paid);
    if (amount > due + 0.001) return res.status(400).json({ error: `Only ${U.money(due)} is due` });
    must(await db.from("payments").insert({ invoice_id: inv.id, amount, method: ["cash", "upi", "card"].includes(req.body.method) ? req.body.method : "cash" }));
    const paid = num(inv.paid) + amount;
    const updated = must(await db.from("invoices").update({ paid, status: paid >= num(inv.total) - 0.001 ? "paid" : "partial" }).eq("id", inv.id).select().single());
    if (updated.status === "paid") await rewardReferrer(inv.patient_id).catch((e) => console.error("EMR referral reward:", e.message));
    res.json(updated);
  }));

  api.post("/staff/invoices/:id/send", staffOnly(), wrap(async (req, res) => {
    const inv = must(await db.from("invoices").select("*, patient:patients(id, name, phone, lang)").eq("id", req.params.id).single());
    const tpl = process.env.BILL_TEMPLATE || "bill_ready";
    const r = await wa.template(inv.patient.phone, tpl, inv.patient.lang,
      [inv.patient.name, inv.invoice_no, U.money(inv.total), `${baseUrl(req)}/bill/${inv.token}`]);
    await logMessage(inv.patient.id, "bill", tpl, r);
    if (!r.ok) return res.status(502).json({ error: "WhatsApp did not send: " + (r.reason || r.status) });
    await db.from("invoices").update({ sent_at: new Date().toISOString() }).eq("id", inv.id);
    res.json({ ok: true });
  }));

  api.get("/staff/invoices/:id/link", staffOnly(), wrap(async (req, res) => {
    const inv = must(await db.from("invoices").select("token").eq("id", req.params.id).single());
    res.json({ url: `${baseUrl(req)}/bill/${inv.token}` });
  }));

  // ----- rewards settings (admin changes, everyone reads) -----
  api.get("/staff/rewards", staffOnly(), wrap(async (_req, res) => res.json(await getRules())));

  api.put("/staff/rewards", staffOnly("admin"), wrap(async (req, res) => {
    const value = R.cleanRules(req.body);
    must(await db.from("settings").upsert({ key: "rewards", value, updated_at: new Date().toISOString() }, { onConflict: "key" }));
    res.json(value);
  }));

  // ----- packages -----
  api.get("/staff/packages", staffOnly(), wrap(async (req, res) => {
    let q = db.from("packages").select("*").order("name");
    if (req.staff.role !== "admin") q = q.eq("active", true);
    res.json(must(await q));
  }));

  api.post("/staff/packages", staffOnly("admin"), wrap(async (req, res) => {
    const pkg = R.cleanPackage(req.body);
    if (!pkg.name) return res.status(400).json({ error: "Package name needed" });
    if (!pkg.items.length && !pkg.discount_pct) return res.status(400).json({ error: "Add treatments or a % discount" });
    res.json(must(await db.from("packages").upsert(pkg, { onConflict: "name" }).select().single()));
  }));

  // Sell a package: makes a bill for it and starts the package for the patient
  api.post("/staff/patients/:id/packages", staffOnly(), wrap(async (req, res) => {
    const pkg = must(await db.from("packages").select("*").eq("id", str(req.body.package_id, 40)).eq("active", true).maybeSingle());
    if (!pkg) return res.status(404).json({ error: "Package not found" });
    const items = [{ name: `Package: ${pkg.name}`, qty: 1, price: num(pkg.price) }];
    const inv = must(await db.from("invoices").insert({
      patient_id: req.params.id, items, discount: 0, discount_lines: [], total: num(pkg.price),
    }).select().single());
    const remaining = Object.fromEntries((pkg.items || []).map((i) => [i.name, num(i.count)]));
    const valid = new Date(Date.parse(U.todayIST() + "T00:00:00Z") + num(pkg.validity_days) * 86400e3).toISOString().slice(0, 10);
    const pp = must(await db.from("patient_packages").insert({
      patient_id: req.params.id, package_id: pkg.id, name: pkg.name, remaining,
      discount_pct: num(pkg.discount_pct), valid_until: valid, invoice_id: inv.id,
    }).select().single());
    res.json({ invoice: inv, package: pp });
  }));

  // ----- staff accounts (admin) -----
  api.get("/staff/staff", staffOnly("admin"), wrap(async (_req, res) => {
    res.json(must(await db.from("staff").select("id, name, username, role, active").order("name")));
  }));

  api.post("/staff/staff", staffOnly("admin"), wrap(async (req, res) => {
    const username = str(req.body.username, 40).toLowerCase();
    const pin = str(req.body.pin, 20);
    if (!/^[a-z0-9._]{3,40}$/.test(username)) return res.status(400).json({ error: "Username: 3+ letters or numbers" });
    if (!/^\d{6,12}$/.test(pin)) return res.status(400).json({ error: "PIN must be 6 to 12 digits" });
    if (!["doctor", "reception", "admin"].includes(req.body.role)) return res.status(400).json({ error: "Pick a role" });
    const row = { name: str(req.body.name, 60) || username, username, role: req.body.role, pin_hash: U.hashPin(pin), active: true };
    res.json(must(await db.from("staff").upsert(row, { onConflict: "username" }).select("id, name, username, role, active").single()));
  }));

  api.patch("/staff/staff/:id", staffOnly("admin"), wrap(async (req, res) => {
    res.json(must(await db.from("staff").update({ active: Boolean(req.body.active) }).eq("id", req.params.id).select("id, name, username, role, active").single()));
  }));

  api.get("/staff/messages", staffOnly(), wrap(async (_req, res) => {
    res.json(must(await db.from("messages").select("*, patient:patients(name)").order("created_at", { ascending: false }).limit(100)));
  }));

  // ----- patient login with a WhatsApp code -----
  api.post("/patient/code", wrap(async (req, res) => {
    const phone = U.phone10(req.body.phone);
    if (!phone) return res.status(400).json({ error: "Enter your 10-digit mobile number" });
    if (limited(`otp-ip:${ipOf(req)}`, 10, 60 * 60e3) || limited(`otp-p:${phone}`, 3, 15 * 60e3)) {
      return res.status(429).json({ error: "Too many codes. Try again in 15 minutes." });
    }
    const p = must(await db.from("patients").select("id, lang").eq("phone", phone).maybeSingle());
    // Same answer whether or not the number is registered, so numbers can't be probed.
    if (p) {
      const code = String(crypto.randomInt(100000, 1000000));
      otps.set(phone, { hash: crypto.createHash("sha256").update(code + SESSION_SECRET).digest("hex"), exp: Date.now() + 5 * 60e3, tries: 0 });
      const tpl = process.env.OTP_TEMPLATE || "login_code";
      const r = await wa.otp(phone, tpl, code);
      await logMessage(p.id, "login_code", tpl, r);
    }
    res.json({ ok: true });
  }));

  api.post("/patient/verify", wrap(async (req, res) => {
    const phone = U.phone10(req.body.phone);
    const code = str(req.body.code, 6);
    const o = otps.get(phone);
    if (!o || o.exp < Date.now() || o.tries >= 5) {
      otps.delete(phone);
      return res.status(401).json({ error: "Code expired. Ask for a new one." });
    }
    o.tries++;
    const h = crypto.createHash("sha256").update(code + SESSION_SECRET).digest("hex");
    if (!crypto.timingSafeEqual(Buffer.from(h), Buffer.from(o.hash))) return res.status(401).json({ error: "Wrong code" });
    otps.delete(phone);
    const p = must(await db.from("patients").select("id, name").eq("phone", phone).single());
    setCookie(res, "cdc_patient", sign({ t: "patient", pid: p.id, exp: Date.now() + PATIENT_DAYS * 86400e3 }), PATIENT_DAYS * 86400);
    res.json({ name: p.name });
  }));

  api.post("/patient/logout", (req, res) => { setCookie(res, "cdc_patient", "", 0); res.json({ ok: true }); });

  api.get("/patient/me", patientOnly, wrap(async (req, res) => {
    const id = req.patientId;
    const [p, appts, visits, invoices, rxs] = await Promise.all([
      db.from("patients").select("name, phone, patient_no, lang, referral_code").eq("id", id).single(),
      db.from("appointments").select("id, date, date_text, time, reason, status").eq("patient_id", id).order("date", { ascending: false, nullsFirst: true }).limit(30),
      db.from("visits").select("visit_date, doctor, treatment_done, prescription, advice, next_visit, care, care_token").eq("patient_id", id).order("visit_date", { ascending: false }).limit(30),
      db.from("invoices").select("invoice_no, date, total, paid, status, token").eq("patient_id", id).order("created_at", { ascending: false }).limit(30),
      db.from("prescriptions").select("doctor, created_at, token").eq("patient_id", id).order("created_at", { ascending: false }).limit(30),
    ]);
    const rw = await rewardsFor(id);
    res.json({
      patient: must(p), appointments: must(appts),
      visits: must(visits).map((v) => ({ ...v, care_url: (v.care || []).length ? `/care/${v.care_token}` : null, care_token: undefined })),
      invoices: must(invoices).map((i) => ({ ...i, url: `/bill/${i.token}`, token: undefined })),
      prescriptions: must(rxs).map((x) => ({ doctor: x.doctor, created_at: x.created_at, url: `/rx/${x.token}` })),
      rewards: {
        ref_new_pct: rw.rules.ref_new_pct, ref_referrer_amount: rw.rules.ref_referrer_amount,
        credits: rw.credits.map((c) => ({ kind: c.kind, amount: c.amount, percent: c.percent, note: c.note })),
        packages: rw.packages.map((x) => ({ name: x.name, remaining: x.remaining, discount_pct: x.discount_pct, valid_until: x.valid_until })),
        loyalty: rw.loyalty.on ? { pct: rw.loyalty.pct, needed: rw.loyalty.needed, paid: rw.loyalty.paid, eligible: rw.loyalty.eligible } : null,
      },
    });
  }));

  api.post("/patient/lang", patientOnly, wrap(async (req, res) => {
    const lang = C.pickLang(req.body.lang);
    must(await db.from("patients").update({ lang }).eq("id", req.patientId));
    res.json({ lang });
  }));

  api.post("/patient/appointments", patientOnly, wrap(async (req, res) => {
    const date = isoOrNull(req.body.date);
    if (!date || date < U.todayIST()) return res.status(400).json({ error: "Pick a date from today" });
    if (limited(`book:${req.patientId}`, 5, 24 * 3600e3)) return res.status(429).json({ error: "Please call the clinic for more bookings today" });
    const time = str(req.body.time, 10);
    if (!/^\d{2}:\d{2}$/.test(time) || time < "09:00" || time > "20:30") return res.status(400).json({ error: "Clinic is open 9 AM to 9 PM" });
    const appt = must(await db.from("appointments").insert({
      patient_id: req.patientId, date, time, reason: str(req.body.reason, 200), status: "booked", source: "patient_app",
    }).select("id, date, time, reason, status").single());
    const p = must(await db.from("patients").select("name, phone").eq("id", req.patientId).single());
    if (notifyClinic) notifyClinic({ name: p.name, phone: p.phone, date: U.niceDate(date), time, reason: appt.reason || "Booked in app" }).catch((e) => console.error("EMR clinic alert:", e.message));
    res.json(appt);
  }));

  api.post("/patient/appointments/:id/cancel", patientOnly, wrap(async (req, res) => {
    const r = must(await db.from("appointments").update({ status: "cancelled" })
      .eq("id", req.params.id).eq("patient_id", req.patientId).in("status", ["booked", "confirmed"]).select("id"));
    if (!r.length) return res.status(404).json({ error: "Appointment not found" });
    res.json({ ok: true });
  }));

  app.use("/api", api);

  // ----- jobs for n8n: POST /jobs/run?task=all  with header x-jobs-key -----
  app.post("/jobs/run", wrap(async (req, res) => {
    const key = req.get("x-jobs-key") || "";
    if (!enabled || !JOBS_KEY || key.length !== JOBS_KEY.length || !crypto.timingSafeEqual(Buffer.from(key), Buffer.from(JOBS_KEY))) {
      return res.status(401).json({ error: "unauthorized" });
    }
    const task = String(req.query.task || "all");
    const out = {};
    if (task === "all" || task === "reminders") out.reminders = await jobReminders();
    if (task === "all" || task === "followups") out.followups = await jobFollowups();
    if (task === "all" || task === "reviews") out.reviews = await jobReviews();
    console.log("Jobs:", JSON.stringify(out));
    res.json(out);
  }));

  console.log(enabled ? "Clinic app: on" : "Clinic app: off (set SUPABASE_URL, SUPABASE_SERVICE_KEY, SESSION_SECRET)");
}

module.exports = { setup, recordBooking, _test: { sign, unsign } };
