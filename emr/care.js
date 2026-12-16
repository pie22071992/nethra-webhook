// Care instructions after treatment: pick topics from the treatment text, and the public care page.
const { esc, niceDate } = require("./util");

const LANGS = ["ta", "en", "hi"];
const pickLang = (v) => (LANGS.includes(v) ? v : "ta");

const FOOTER = {
  en: "If you have heavy bleeding, swelling or fever, call the clinic on 90423 66909.",
  ta: "அதிக இரத்தப்போக்கு, வீக்கம் அல்லது காய்ச்சல் இருந்தால் 90423 66909 என்ற எண்ணில் கிளினிக்கை அழைக்கவும்.",
  hi: "अधिक खून बहने, सूजन या बुखार होने पर क्लिनिक को 90423 66909 पर कॉल करें।",
};

const TITLE = {
  en: "Care instructions", ta: "சிகிச்சைக்குப் பின் கவனிக்க வேண்டியவை", hi: "इलाज के बाद ध्यान रखने वाली बातें",
};

// Topics whose keywords appear (as words) in the doctor's treatment text
function matchCare(text, list) {
  const t = ` ${String(text || "").toLowerCase().replace(/[^a-z0-9஀-௿ऀ-ॿ]+/g, " ")} `;
  if (!t.trim()) return [];
  return (list || []).filter((c) => c.active !== false && String(c.keywords || "")
    .split(",").map((k) => k.trim().toLowerCase()).filter(Boolean)
    .some((k) => t.includes(` ${k.replace(/[^a-z0-9஀-௿ऀ-ॿ]+/g, " ").trim()} `)));
}

// What gets stored on the visit (a copy, so later edits of the list don't change old visits)
const snapshot = (c) => ({
  topic: c.topic,
  name: { en: c.name_en, ta: c.name_ta || c.name_en, hi: c.name_hi || c.name_en },
  text: { en: c.text_en, ta: c.text_ta || c.text_en, hi: c.text_hi || c.text_en },
});

// Treatment name(s) for the WhatsApp message
const careNames = (care, lang) => (care || []).map((c) => c.name?.[pickLang(lang)] || c.name?.en || c.topic).join(", ");

function carePage(visit, patient, langWanted) {
  const lang = pickLang(langWanted || patient?.lang);
  const other = LANGS.filter((l) => l !== lang);
  const label = { ta: "தமிழ்", en: "English", hi: "हिन्दी" };
  const blocks = (visit.care || []).map((c) => `
    <h2>${esc(c.name?.[lang] || c.name?.en)}</h2>
    <ul>${String(c.text?.[lang] || c.text?.en || "").split("\n").map((l) => l.trim()).filter(Boolean).map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`).join("");
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(TITLE[lang])} · Chendure Dental Care</title>
<style>
body{font:16px/1.6 system-ui,-apple-system,Segoe UI,Roboto,"Noto Sans Tamil","Noto Sans Devanagari",sans-serif;color:#1d2a2a;background:#f3f6f5;margin:0;padding:20px}
.card{max-width:640px;margin:auto;background:#fff;border-radius:14px;padding:24px;box-shadow:0 2px 12px rgba(0,0,0,.06)}
h1{font-size:20px;margin:0;color:#0f6e63}h2{font-size:17px;margin:22px 0 6px}.sub{color:#5b6b6a;font-size:13px}
li{margin:6px 0}.warn{margin-top:22px;padding:12px 14px;border-radius:10px;background:#fdecea;color:#8a1f14;font-weight:600}
.langs a{color:#0f6e63;margin-right:14px;font-size:14px}a.call{display:inline-block;margin-top:14px;padding:10px 18px;border-radius:10px;background:#0f6e63;color:#fff;text-decoration:none}
</style></head><body><div class="card">
<h1>Chendure Dental Care</h1>
<div class="sub">${esc(patient?.name || "")} · ${niceDate(visit.visit_date)}</div>
<p class="langs">${other.map((l) => `<a href="?lang=${l}">${label[l]}</a>`).join("")}</p>
<h1 style="font-size:18px;color:#1d2a2a">${esc(TITLE[lang])}</h1>
${blocks || `<p>—</p>`}
<div class="warn">${esc(FOOTER[lang])}</div>
<a class="call" href="tel:+919042366909">📞 90423 66909</a>
</div></body></html>`;
}

module.exports = { LANGS, pickLang, FOOTER, TITLE, matchCare, snapshot, careNames, carePage };
