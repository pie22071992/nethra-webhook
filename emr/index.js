// Chendure Dental Care clinic app (staff + patients), stored in Supabase.
// Mounted by server.js. Does nothing until SUPABASE_URL and SUPABASE_SERVICE_KEY are set.

const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { createClient } = require("@supabase/supabase-js");
const U = require("./util");
const wa = require("./whatsapp");
const { billPage } = require("./bill");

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
    await db.from("patients").insert({ name: name || "Unknown", phone: p10, lang: lang || "ta" }).select().single()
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

async function invoiceTotals(items, discount) {
  const sub = (items || []).reduce((s, i) => s + num(i.qty || 1) * num(i.price), 0);
  return Math.max(0, Math.round((sub - num(discount)) * 100) / 100);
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
      medical_history: str(req.body.medical_history, 1000) || null, lang: req.body.lang === "en" ? "en" : "ta",
    }).select().single());
    res.json(p);
  }));

  api.get("/staff/patients/:id", staffOnly(), wrap(async (req, res) => {
    const id = req.params.id;
    const [p, appts, visits, teeth, invoices] = await Promise.all([
      db.from("patients").select("*").eq("id", id).maybeSingle(),
      db.from("appointments").select("*").eq("patient_id", id).order("date", { ascending: false, nullsFirst: true }),
      db.from("visits").select("*").eq("patient_id", id).order("visit_date", { ascending: false }),
      db.from("tooth_records").select("*").eq("patient_id", id),
      db.from("invoices").select("*").eq("patient_id", id).order("created_at", { ascending: false }),
    ]);
    const patient = must(p);
    if (!patient) return res.status(404).json({ error: "Patient not found" });
    delete patient.portal_token;
    const clinical = ["doctor", "admin"].includes(req.staff.role);
    res.json({
      patient, appointments: must(appts), teeth: must(teeth), invoices: must(invoices),
      visits: must(visits).map((v) => (clinical ? v : {
        id: v.id, visit_date: v.visit_date, doctor: v.doctor, treatment_done: v.treatment_done, next_visit: v.next_visit,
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
    if (req.body.lang !== undefined) upd.lang = req.body.lang === "en" ? "en" : "ta";
    res.json(must(await db.from("patients").update(upd).eq("id", req.params.id).select().single()));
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

  api.post("/staff/visits", staffOnly("doctor"), wrap(async (req, res) => {
    if (!req.body.patient_id) return res.status(400).json({ error: "No patient" });
    const v = must(await db.from("visits").insert({
      ...visitFields(req.body), patient_id: req.body.patient_id, appointment_id: req.body.appointment_id || null,
      visit_date: isoOrNull(req.body.visit_date) || U.todayIST(), created_by: req.staff.id,
    }).select().single());
    if (req.body.appointment_id) await db.from("appointments").update({ status: "done" }).eq("id", req.body.appointment_id);
    res.json(v);
  }));

  api.put("/staff/visits/:id", staffOnly("doctor"), wrap(async (req, res) => {
    res.json(must(await db.from("visits").update(visitFields(req.body)).eq("id", req.params.id).select().single()));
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

  api.post("/staff/invoices", staffOnly(), wrap(async (req, res) => {
    const items = cleanItems(req.body.items);
    if (!req.body.patient_id || !items.length) return res.status(400).json({ error: "Add at least one item" });
    const discount = Math.max(0, num(req.body.discount));
    const total = await invoiceTotals(items, discount);
    res.json(must(await db.from("invoices").insert({
      patient_id: req.body.patient_id, visit_id: req.body.visit_id || null, items, discount, total,
    }).select().single()));
  }));

  api.post("/staff/invoices/:id/pay", staffOnly(), wrap(async (req, res) => {
    const amount = Math.round(num(req.body.amount) * 100) / 100;
    if (amount <= 0) return res.status(400).json({ error: "Enter the amount paid" });
    const inv = must(await db.from("invoices").select("*").eq("id", req.params.id).single());
    const due = num(inv.total) - num(inv.paid);
    if (amount > due + 0.001) return res.status(400).json({ error: `Only ${U.money(due)} is due` });
    must(await db.from("payments").insert({ invoice_id: inv.id, amount, method: ["cash", "upi", "card"].includes(req.body.method) ? req.body.method : "cash" }));
    const paid = num(inv.paid) + amount;
    res.json(must(await db.from("invoices").update({ paid, status: paid >= num(inv.total) - 0.001 ? "paid" : "partial" }).eq("id", inv.id).select().single()));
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
    const [p, appts, visits, invoices] = await Promise.all([
      db.from("patients").select("name, phone, patient_no, lang").eq("id", id).single(),
      db.from("appointments").select("id, date, date_text, time, reason, status").eq("patient_id", id).order("date", { ascending: false, nullsFirst: true }).limit(30),
      db.from("visits").select("visit_date, doctor, treatment_done, prescription, advice, next_visit").eq("patient_id", id).order("visit_date", { ascending: false }).limit(30),
      db.from("invoices").select("invoice_no, date, total, paid, status, token").eq("patient_id", id).order("created_at", { ascending: false }).limit(30),
    ]);
    res.json({
      patient: must(p), appointments: must(appts), visits: must(visits),
      invoices: must(invoices).map((i) => ({ ...i, url: `/bill/${i.token}`, token: undefined })),
    });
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
