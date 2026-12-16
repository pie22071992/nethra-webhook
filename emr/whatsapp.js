// WhatsApp templates for patients (reminders, follow-ups, bills, care instructions, login codes).
const U = require("./util");

const api = () => `https://graph.facebook.com/v21.0/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`;

async function post(body) {
  const { WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID } = process.env;
  if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_NUMBER_ID) return { ok: false, skipped: true, reason: "WhatsApp not set up" };
  try {
    const res = await fetch(api(), {
      method: "POST",
      headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", ...body }),
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text, reason: res.ok ? "" : `error ${res.status}` };
  } catch (err) {
    return { ok: false, status: 0, text: err.message, reason: err.message };
  }
}

// Send a body-only template. Tries the patient's language, then English
// (enVars, if given, are used for the English try, e.g. an English treatment name).
async function template(phone, name, lang, vars, enVars) {
  const p10 = U.phone10(phone);
  if (!p10) return { ok: false, skipped: true, reason: "no valid number" };
  const params = (list) => list.map((v) => ({ type: "text", text: String(v ?? "-").replace(/\s+/g, " ").slice(0, 300) || "-" }));
  const send = (code, list) => post({
    to: "91" + p10, type: "template",
    template: { name, language: { code }, components: [{ type: "body", parameters: params(list) }] },
  });
  const first = lang && lang !== "en" ? lang : "en";
  let r = await send(first, first === "en" && enVars ? enVars : vars);
  if (!r.ok && first !== "en") r = await send("en", enVars || vars);
  if (!r.ok) console.error(`WhatsApp ${name} to ..${p10.slice(-4)} failed: ${r.text?.slice(0, 300)}`);
  return r;
}

// Authentication template with a copy-code button (Meta's required format).
async function otp(phone, name, code) {
  const p10 = U.phone10(phone);
  if (!p10) return { ok: false, skipped: true, reason: "no valid number" };
  const r = await post({
    to: "91" + p10, type: "template",
    template: {
      name, language: { code: process.env.OTP_TEMPLATE_LANG || "en" },
      components: [
        { type: "body", parameters: [{ type: "text", text: code }] },
        { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] },
      ],
    },
  });
  if (!r.ok) console.error(`WhatsApp login code to ..${p10.slice(-4)} failed: ${r.text?.slice(0, 300)}`);
  return r;
}

module.exports = { template, otp };
