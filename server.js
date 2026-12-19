// Nethra webhook for Chendure Dental Care
// Bolna posts call data here -> we save the appointment to Google Sheets
// and send the clinic a WhatsApp message.

const express = require("express");
const crypto = require("crypto");
const { google } = require("googleapis");
const emr = require("./emr");

const app = express();
// keep the raw body so Meta's signature can be checked
app.use(express.json({ limit: "2mb", verify: (req, _res, buf) => { req.rawBody = buf; } }));

const {
  PORT = 3000,
  WEBHOOK_SECRET,               // optional: add ?key=... to the webhook URL in Bolna
  GOOGLE_SERVICE_ACCOUNT_JSON,  // whole service-account JSON, pasted as one value
  SHEET_ID,                     // the long ID from the Google Sheet URL
  SHEET_TAB = "Appointments",   // tab name inside the sheet
  WHATSAPP_TOKEN,               // Meta WhatsApp Cloud API access token
  WHATSAPP_PHONE_NUMBER_ID,     // Meta "Phone number ID" (not the phone number)
  CLINIC_WHATSAPP_NUMBER,       // alert numbers with country code, digits only; several allowed, comma-separated: 919042366909,918072934199
  WHATSAPP_TEMPLATE_NAME,       // approved template name (recommended)
  WHATSAPP_TEMPLATE_LANG = "en",
} = process.env;

const CLINIC_NUMBERS = String(CLINIC_WHATSAPP_NUMBER || "")
  .split(",")
  .map((n) => n.replace(/\D/g, ""))
  .filter(Boolean);

// Send to every alert number; one failing number does not stop the others
async function toAllClinicNumbers(label, fn) {
  const errors = [];
  for (const to of CLINIC_NUMBERS) {
    try {
      await fn(to);
    } catch (err) {
      errors.push(`${to.slice(-4)}: ${err.message}`);
    }
  }
  if (errors.length) throw new Error(`${label} failed for ${errors.join(" | ")}`);
}

// Calls already handled (Bolna sends several updates per call)
const handled = new Set();

// ---------- helpers ----------

// Turn Bolna's nested extracted_data into { "Patient Name": "Ravi", ... }
function flattenExtractions(extracted) {
  const out = {};
  if (!extracted || typeof extracted !== "object") return out;
  for (const [key, value] of Object.entries(extracted)) {
    if (value && typeof value === "object" && !("subjective" in value) && !("objective" in value)) {
      // category -> extractions
      for (const [name, result] of Object.entries(value)) {
        out[name] = pickValue(result);
      }
    } else {
      out[key] = pickValue(value); // old flat shape
    }
  }
  return out;
}

function pickValue(result) {
  if (result === null || result === undefined) return "";
  if (typeof result !== "object") return String(result);
  return result.objective ?? result.subjective ?? "";
}

// Find a field even if the name is written slightly differently
function field(data, ...names) {
  const norm = (s) => s.toLowerCase().replace(/[^a-z]/g, "");
  const keys = Object.keys(data);
  for (const n of names) {
    const hit = keys.find((k) => norm(k) === norm(n));
    if (hit && data[hit]) return data[hit];
  }
  return "";
}

function nowIST() {
  return new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
}

// ---------- Google Sheets ----------

let sheetsClient;
function sheets() {
  if (!sheetsClient) {
    const creds = JSON.parse(GOOGLE_SERVICE_ACCOUNT_JSON);
    const auth = new google.auth.GoogleAuth({
      credentials: creds,
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });
    sheetsClient = google.sheets({ version: "v4", auth });
  }
  return sheetsClient;
}

async function alreadyInSheet(executionId) {
  const res = await sheets().spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: `${SHEET_TAB}!B:B`,
  });
  return (res.data.values || []).some((row) => row[0] === executionId);
}

async function saveToSheet(a) {
  await sheets().spreadsheets.values.append({
    spreadsheetId: SHEET_ID,
    range: `${SHEET_TAB}!A1`,
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values: [[
        a.receivedAt, a.executionId, a.name, a.phone, a.date, a.time,
        a.reason, a.callerNumber, a.summary, a.recordingUrl,
      ]],
    },
  });
}

// ---------- WhatsApp (Meta Cloud API) ----------

async function sendWhatsApp(a) {
  return toAllClinicNumbers("Clinic alert", (to) => sendWhatsAppTo(to, a));
}

async function sendWhatsAppTo(to, a) {
  const url = `https://graph.facebook.com/v21.0/${WHATSAPP_PHONE_NUMBER_ID}/messages`;

  let body;
  if (WHATSAPP_TEMPLATE_NAME) {
    // Template body must have 5 variables in this order:
    // {{1}} name, {{2}} phone, {{3}} date, {{4}} time, {{5}} reason
    const p = [a.name, a.phone, a.date, a.time, a.reason].map((t) => ({
      type: "text",
      text: (t || "-").toString().slice(0, 200),
    }));
    body = {
      messaging_product: "whatsapp",
      to,
      type: "template",
      template: {
        name: WHATSAPP_TEMPLATE_NAME,
        language: { code: WHATSAPP_TEMPLATE_LANG },
        components: [{ type: "body", parameters: p }],
      },
    };
  } else {
    // Plain text only arrives if the clinic messaged this number in the last 24 hours
    body = {
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: {
        body:
          `New appointment from Nethra\n` +
          `Name: ${a.name || "-"}\nPhone: ${a.phone || "-"}\n` +
          `Date: ${a.date || "-"}\nTime: ${a.time || "-"}\nReason: ${a.reason || "-"}`,
      },
    };
  }

  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`WhatsApp error ${res.status}: ${text}`);
  try {
    const id = JSON.parse(text).messages?.[0]?.id;
    if (id) console.log(`WhatsApp message id: ${id}`);
  } catch (_) {}
}

// ---------- Patient confirmation (template: appointment_confirmation) ----------
// Template body variables: {{1}} name, {{2}} date, {{3}} time

function toWhatsAppNumber(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (d.length === 10 && /^[6-9]/.test(d)) return "91" + d;
  if (d.length === 12 && d.startsWith("91")) return d;
  return "";
}

// Pick the patient's language: "ta" (Tamil) or "en" (English).
// Uses an explicit hint (website form / Bolna "Language" extraction) or Tamil script in the transcript.
// Default is Tamil, since most patients of the clinic speak Tamil.
function pickLanguage(hint, transcript) {
  const h = String(hint || "").toLowerCase();
  if (/english|^en$/.test(h)) return "en";
  if (/tamil|தமிழ்|^ta$/.test(h)) return "ta";
  if (/hindi|हिन्दी|हिंदी|^hi$/.test(h)) return "hi";
  const userLines = String(transcript || "")
    .split("\n")
    .filter((l) => /^user:/i.test(l))
    .join(" ");
  if (/[஀-௿]/.test(userLines)) return "ta";
  if (/[ऀ-ॿ]/.test(userLines)) return "hi";
  return process.env.PATIENT_DEFAULT_LANG || "ta";
}

async function sendTemplateTo(to, tpl, lang, params) {
  const res = await fetch(`https://graph.facebook.com/v21.0/${WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "template",
      template: { name: tpl, language: { code: lang }, components: [{ type: "body", parameters: params }] },
    }),
  });
  return { ok: res.ok, status: res.status, text: await res.text() };
}

async function sendPatientConfirmation(a) {
  const tpl = process.env.PATIENT_TEMPLATE_NAME;
  if (!tpl) return;
  const to = toWhatsAppNumber(a.phone) || toWhatsAppNumber(a.callerNumber);
  if (!to) {
    console.log(`Patient confirmation skipped: no valid number (${a.phone || "-"})`);
    return;
  }
  const p = [a.name || "-", a.date || "-", a.time || "-"].map((t) => ({
    type: "text",
    text: t.toString().slice(0, 100),
  }));
  const masked = `${to.slice(0, 4)}******${to.slice(-2)}`;
  const lang = a.lang || "ta";
  let r = await sendTemplateTo(to, tpl, lang, p);
  if (!r.ok && lang !== "en") {
    // e.g. Tamil version not approved yet -> fall back to English
    console.log(`Patient confirmation (${lang}) failed ${r.status}, retrying in English`);
    r = await sendTemplateTo(to, tpl, "en", p);
    if (r.ok) return console.log(`Patient confirmation sent (en) to ${masked}`);
  }
  if (!r.ok) throw new Error(`Patient WhatsApp error ${r.status}: ${r.text}`);
  console.log(`Patient confirmation sent (${lang}) to ${masked}`);
}

// ---------- routes ----------

emr.setup(app, { notifyClinic: (a) => sendWhatsApp(a) });

app.get("/", (_req, res) => res.send("Nethra webhook is running"));

// ---------- Meta WhatsApp status webhook ----------
// Meta calls this to report whether each message was sent, delivered, read or failed.

app.get("/meta-webhook", (req, res) => {
  const { META_VERIFY_TOKEN } = process.env;
  if (
    req.query["hub.mode"] === "subscribe" &&
    META_VERIFY_TOKEN &&
    req.query["hub.verify_token"] === META_VERIFY_TOKEN
  ) {
    return res.status(200).send(req.query["hub.challenge"]);
  }
  res.sendStatus(403);
});

// ---------- Forward patient replies to the clinic ----------
// Patients who reply to 81487 41036 are forwarded to every CLINIC_WHATSAPP_NUMBER.
// 1) plain text (only delivered if the clinic messaged 81487 41036 in the last 24 h)
// 2) otherwise template REPLY_TEMPLATE_NAME (default "patient_reply"):
//    {{1}} patient name, {{2}} patient number, {{3}} message

const seenIncoming = new Set();
const forwardHits = new Map(); // per-sender rate limit

function oneLine(t, max) {
  return String(t || "").replace(/\s+/g, " ").trim().slice(0, max) || "-";
}

function describeIncoming(m) {
  switch (m.type) {
    case "text": return m.text?.body;
    case "button": return m.button?.text;
    case "interactive":
      return m.interactive?.button_reply?.title || m.interactive?.list_reply?.title;
    case "image": return `[Photo] ${m.image?.caption || ""}`;
    case "video": return `[Video] ${m.video?.caption || ""}`;
    case "document": return `[Document] ${m.document?.filename || ""}`;
    case "audio": return m.audio?.voice ? "[Voice note]" : "[Audio]";
    case "location": return `[Location] ${m.location?.name || ""} ${m.location?.latitude},${m.location?.longitude}`;
    case "sticker": return "[Sticker]";
    case "reaction": return `[Reaction ${m.reaction?.emoji || ""}]`;
    default: return `[${m.type}]`;
  }
}

async function postMessage(body) {
  const res = await fetch(`https://graph.facebook.com/v21.0/${WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", ...body }),
  });
  return { ok: res.ok, status: res.status, text: await res.text() };
}

async function forwardToClinic(from, name, text) {
  return toAllClinicNumbers("Forward", (to) => forwardTo(to, from, name, text));
}

async function forwardTo(to, from, name, text) {
  const num = `+${from}`;
  const msg = oneLine(text, 900);
  const masked = `${from.slice(0, 4)}******${from.slice(-2)}`;

  let r = await postMessage({
    to,
    type: "text",
    text: { body: `Patient reply\nFrom: ${oneLine(name, 60)} (${num})\nMessage: ${msg}\n\nReply on WhatsApp: https://wa.me/${from}` },
  });
  if (r.ok) return console.log(`Forwarded reply from ${masked} to ..${to.slice(-4)} (text)`);

  const tpl = process.env.REPLY_TEMPLATE_NAME || "patient_reply";
  r = await postMessage({
    to,
    type: "template",
    template: {
      name: tpl,
      language: { code: process.env.REPLY_TEMPLATE_LANG || "en" },
      components: [{
        type: "body",
        parameters: [oneLine(name, 60), num, msg].map((t) => ({ type: "text", text: t })),
      }],
    },
  });
  if (!r.ok) throw new Error(`Forward error ${r.status}: ${r.text}`);
  console.log(`Forwarded reply from ${masked} to ..${to.slice(-4)} (template)`);
}

function validMetaSignature(req) {
  const secret = process.env.META_APP_SECRET;
  if (!secret) return true; // not configured yet
  const sig = req.get("x-hub-signature-256") || "";
  const expected = "sha256=" + crypto.createHmac("sha256", secret).update(req.rawBody || "").digest("hex");
  return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

app.post("/meta-webhook", async (req, res) => {
  if (!validMetaSignature(req)) {
    console.log("meta-webhook: bad signature, ignored");
    return res.sendStatus(401);
  }
  res.sendStatus(200);
  try {
    for (const entry of req.body?.entry || []) {
      for (const change of entry.changes || []) {
        const v = change.value || {};
        for (const s of v.statuses || []) {
          const errs = (s.errors || [])
            .map((e) => `${e.code} ${e.title || ""} ${e.error_data?.details || e.message || ""}`.trim())
            .join(" | ");
          console.log(
            `WA status: ${s.status} to ${s.recipient_id} id ${s.id}` + (errs ? ` ERROR: ${errs}` : "")
          );
        }
        if (v.metadata?.phone_number_id && v.metadata.phone_number_id !== WHATSAPP_PHONE_NUMBER_ID) continue;
        for (const m of v.messages || []) {
          console.log(`WA incoming: ${m.type}`);
          if (!m.from || !m.id || seenIncoming.has(m.id)) continue;
          seenIncoming.add(m.id);
          if (seenIncoming.size > 2000) seenIncoming.clear();
          if (CLINIC_NUMBERS.includes(m.from)) continue; // clinic/doctor itself, don't loop
          if (m.type === "reaction" || m.type === "unsupported") continue;

          const now = Date.now();
          const hits = (forwardHits.get(m.from) || []).filter((t) => now - t < 10 * 60 * 1000);
          if (hits.length >= 10) { console.log("Forward skipped: rate limit"); continue; }
          forwardHits.set(m.from, [...hits, now]);

          const contact = (v.contacts || []).find((c) => c.wa_id === m.from);
          try {
            await forwardToClinic(m.from, contact?.profile?.name, describeIncoming(m));
          } catch (err) {
            console.error(err.message);
          }
        }
      }
    }
  } catch (err) {
    console.error("meta-webhook:", err.message);
  }
});

app.post("/webhook", async (req, res) => {
  if (WEBHOOK_SECRET && req.query.key !== WEBHOOK_SECRET) {
    return res.status(401).send("unauthorized");
  }
  res.status(200).send("ok"); // reply to Bolna fast, then do the work

  const ex = req.body || {};
  try {
    if (ex.status !== "completed") return;            // wait for the final update
    if (!ex.id || handled.has(ex.id)) return;          // skip repeats
    handled.add(ex.id);

    const transcript = ex.transcript || "";
    if (!/^user:/m.test(transcript)) return;           // caller never spoke

    const data = flattenExtractions(ex.extracted_data);
    const tel = ex.telephony_data || {};

    const appt = {
      receivedAt: nowIST(),
      executionId: ex.id,
      name: field(data, "Patient Name", "Name"),
      phone: field(data, "Phone Number", "Phone", "Mobile") || ex.user_number || tel.from_number || "",
      date: field(data, "Appointment Date", "Date"),
      time: field(data, "Appointment Time", "Time"),
      reason: field(data, "Reason", "Treatment", "Problem", "Call Reason"),
      callerNumber: ex.user_number || tel.from_number || "",
      summary: ex.summary || "",
      recordingUrl: tel.recording_url || "",
      lang: pickLanguage(field(data, "Language", "Preferred Language", "Patient Language"), transcript),
    };

    // Only act if an appointment was actually booked
    if (!appt.date && !appt.time) {
      console.log(`Call ${ex.id}: no appointment details, skipped`);
      return;
    }

    if (await alreadyInSheet(ex.id)) return;          // safe after a restart
    await saveToSheet(appt);
    console.log(`Call ${ex.id}: saved to sheet`);
    await emr.recordBooking(appt);

    try {
      await sendWhatsApp(appt);
      console.log(`Call ${ex.id}: WhatsApp sent`);
    } catch (err) {
      console.error(`Call ${ex.id}: clinic WhatsApp:`, err.message);
    }
    try {
      await sendPatientConfirmation(appt);
    } catch (err) {
      console.error(`Call ${ex.id}: patient confirmation:`, err.message);
    }
  } catch (err) {
    console.error(`Call ${ex.id}:`, err.message);
  }
});

// ---------- Praveen's personal call screener ----------
// Bolna agent "Praveen Call Screener" posts here after each call.
// A WhatsApp summary goes to Praveen's own number.
// Template (default "call_summary", English) body variables:
// {{1}} caller name, {{2}} caller number, {{3}} category, {{4}} message, {{5}} callback preference

const SCREENER_AGENT_ID = process.env.SCREENER_AGENT_ID || "c0914561-b959-468c-9008-c8b8d6bf53e0";
const SCREENER_TO = String(process.env.SCREENER_WHATSAPP_NUMBER || "919686083069").replace(/\D/g, "");

app.post("/screener-webhook", async (req, res) => {
  const ex = req.body || {};
  if (ex.agent_id && ex.agent_id !== SCREENER_AGENT_ID) return res.status(403).send("wrong agent");
  res.status(200).send("ok");

  try {
    if (ex.status !== "completed") return;
    if (!ex.id || handled.has(ex.id)) return;
    handled.add(ex.id);

    const transcript = ex.transcript || "";
    if (!/^user:/m.test(transcript)) return;           // caller never spoke

    const data = flattenExtractions(ex.extracted_data);
    const tel = ex.telephony_data || {};
    const callerNumber = ex.user_number || tel.from_number || "";
    const given = field(data, "Phone Number", "Phone");
    const category = (field(data, "Category") || "normal").toLowerCase();
    const label = category.includes("urgent") ? "URGENT" : category.includes("spam") ? "Spam" : "Normal";

    const p = [
      field(data, "Caller Name", "Name") || "Unknown",
      /\d{6,}/.test(given) ? given : callerNumber || "-",
      label,
      field(data, "Message") || ex.summary || "-",
      field(data, "Callback Preference") || "-",
    ].map((t) => ({ type: "text", text: oneLine(String(t), 300) || "-" }));

    const tpl = process.env.SCREENER_TEMPLATE_NAME || "call_summary";
    const r = await sendTemplateTo(SCREENER_TO, tpl, process.env.SCREENER_TEMPLATE_LANG || "en", p);
    if (!r.ok) throw new Error(`WhatsApp error ${r.status}: ${r.text}`);
    console.log(`Screener call ${ex.id}: summary sent (${label})`);
  } catch (err) {
    console.error(`Screener call ${ex.id}:`, err.message);
  }
});

// ---------- Website booking form ----------
// The clinic website (chendure-dental-care.onrender.com) posts here.

const SITE_ORIGINS = ["https://chendure-dental-care.onrender.com"];
const recentIps = new Map(); // simple rate limit: 5 requests / 10 min per IP

app.use("/website-booking", (req, res, next) => {
  const origin = req.headers.origin;
  if (SITE_ORIGINS.includes(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.post("/website-booking", async (req, res) => {
  const b = req.body || {};
  const clean = (v, n = 100) => String(v || "").replace(/[\r\n]+/g, " ").trim().slice(0, n);

  if (b.website) return res.json({ ok: true }); // honeypot field filled = bot

  const ip = (req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim();
  const now = Date.now();
  const hits = (recentIps.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (hits.length >= 5) return res.status(429).json({ ok: false, error: "Too many requests" });
  recentIps.set(ip, [...hits, now]);

  const appt = {
    receivedAt: nowIST(),
    executionId: `web-${now}`,
    name: clean(b.name, 60),
    phone: clean(b.phone, 20),
    date: clean(b.date, 20),
    time: clean(b.time, 20),
    reason: clean(b.reason, 60),
    callerNumber: "website",
    summary: clean(b.note, 300),
    recordingUrl: "",
    lang: pickLanguage(clean(b.lang, 10), ""),
  };
  if (!appt.name || !/^[0-9+\s-]{8,16}$/.test(appt.phone) || !appt.date) {
    return res.status(400).json({ ok: false, error: "Name, phone and date are required" });
  }

  try {
    await saveToSheet(appt);
    console.log(`Website booking ${appt.executionId}: saved to sheet`);
    await emr.recordBooking(appt);
  } catch (err) {
    console.error(`Website booking ${appt.executionId}: sheet error:`, err.message);
    return res.status(500).json({ ok: false, error: "Could not save booking" });
  }
  res.json({ ok: true });
  try {
    await sendWhatsApp(appt);
    console.log(`Website booking ${appt.executionId}: WhatsApp sent`);
  } catch (err) {
    console.error(`Website booking ${appt.executionId}: WhatsApp error:`, err.message);
  }
  try {
    await sendPatientConfirmation(appt);
  } catch (err) {
    console.error(`Website booking ${appt.executionId}: patient confirmation:`, err.message);
  }
});

// ---------- One-time Cloud API registration of the phone number ----------
// Set REGISTER_PHONE=1 in Render to register WHATSAPP_PHONE_NUMBER_ID on startup.
// A random 6-digit two-step PIN is used (not logged); it can be changed later in WhatsApp Manager.
async function diag() {
  const g = async (path) => {
    try {
      const r = await fetch(`https://graph.facebook.com/v21.0/${path}`, {
        headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` },
      });
      console.log(`DIAG ${path.split("?")[0]}: ${r.status} ${(await r.text()).slice(0, 600)}`);
    } catch (e) {
      console.log(`DIAG ${path} error: ${e.message}`);
    }
  };
  await g("me?fields=id,name");
  await g("me/permissions");
  try {
    const r = await fetch(
      `https://graph.facebook.com/v21.0/${WHATSAPP_PHONE_NUMBER_ID}?fields=display_phone_number,verified_name,code_verification_status,name_status,status,platform_type`,
      { headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` } }
    );
    const j = await r.json();
    console.log(`DIAG phone: ${JSON.stringify(j).slice(0, 600)}`);
    return j;
  } catch (e) {
    console.log(`DIAG phone error: ${e.message}`);
    return {};
  }
}

async function registerPhone() {
  if (process.env.REGISTER_PHONE !== "1") return;
  const phone = await diag();
  if (phone.status === "CONNECTED") {
    console.log("Phone already connected, skipping register");
    return;
  }
  const waba = process.env.WHATSAPP_WABA_ID || "1891642862016884";
  try {
    const s = await fetch(`https://graph.facebook.com/v21.0/${waba}/subscribed_apps`, {
      method: "POST",
      headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    });
    console.log(`WABA subscribe ${waba}: ${s.status} ${await s.text()}`);
    const l = await fetch(`https://graph.facebook.com/v21.0/${waba}/subscribed_apps`, {
      headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    });
    console.log(`WABA apps: ${l.status} ${(await l.text()).slice(0, 400)}`);
  } catch (e) {
    console.error("WABA subscribe error:", e.message);
  }
  const pin = String(require("crypto").randomInt(100000, 1000000));
  try {
    const r = await fetch(`https://graph.facebook.com/v21.0/${WHATSAPP_PHONE_NUMBER_ID}/register`, {
      method: "POST",
      headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", pin }),
    });
    console.log(`Phone register ${WHATSAPP_PHONE_NUMBER_ID}: ${r.status} ${await r.text()}`);
  } catch (err) {
    console.error("Phone register error:", err.message);
  }
}

app.listen(PORT, () => {
  console.log(`Listening on ${PORT}`);
  registerPhone();
});
