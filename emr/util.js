// Small helpers shared by the clinic app.
const crypto = require("crypto");

const MONTHS = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];

function todayIST(offsetDays = 0) {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000 + offsetDays * 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

function iso(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

// Pick a year so the date is not in the past (callers rarely say the year).
function withYear(m, d) {
  const today = todayIST();
  const y = Number(today.slice(0, 4));
  const a = iso(y, m, d);
  if (a && a >= today) return a;
  return iso(y + 1, m, d) || a;
}

// Read what a caller or form said ("tomorrow", "18 December", "18/12/2026") as YYYY-MM-DD.
function parseDate(text) {
  const t = String(text || "").toLowerCase().trim();
  if (!t) return null;
  if (/\b(today|innaikku|inniki|indru|aaj)\b/.test(t)) return todayIST();
  if (/day after tomorrow|naalanniki|naalaanikku|parso/.test(t)) return todayIST(2);
  if (/\b(tomorrow|naalaikku|naalaiku|naalaki|naale|kal)\b/.test(t)) return todayIST(1);
  let m = t.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = t.match(/\b(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2,4}))?\b/);
  if (m) {
    const d = +m[1], mo = +m[2];
    if (m[3]) { let y = +m[3]; if (y < 100) y += 2000; return iso(y, mo, d); }
    return withYear(mo, d);
  }
  const mon = MONTHS.findIndex((x) => t.includes(x));
  const day = t.match(/\b(\d{1,2})(st|nd|rd|th)?\b/);
  if (mon >= 0 && day) {
    const y = t.match(/\b(20\d{2})\b/);
    return y ? iso(+y[1], mon + 1, +day[1]) : withYear(mon + 1, +day[1]);
  }
  return null;
}

// 10-digit Indian mobile, or "" if it does not look like one.
function phone10(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : "";
}

function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(pin), salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

function checkPin(pin, stored) {
  const [salt, hash] = String(stored || "").split(":");
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(String(pin), salt, 32);
  const want = Buffer.from(hash, "hex");
  return want.length === test.length && crypto.timingSafeEqual(want, test);
}

function money(n) {
  return "₹" + Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

function niceDate(isoDate) {
  if (!isoDate) return "";
  const [y, m, d] = isoDate.split("-").map(Number);
  return `${d} ${MONTHS[m - 1][0].toUpperCase()}${MONTHS[m - 1].slice(1)} ${y}`;
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

module.exports = { todayIST, parseDate, phone10, hashPin, checkPin, money, niceDate, esc };
