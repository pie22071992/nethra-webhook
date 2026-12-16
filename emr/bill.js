// Printable bill page (opened from the WhatsApp link).
const { esc, money, niceDate } = require("./util");

function billPage(inv) {
  const rows = (inv.items || []).map((i) => `
    <tr><td>${esc(i.name)}</td><td class="n">${esc(i.qty)}</td><td class="n">${money(i.price)}</td><td class="n">${money(i.qty * i.price)}</td></tr>`).join("");
  const due = Number(inv.total) - Number(inv.paid);
  const subtotal = (inv.items || []).reduce((s, i) => s + Number(i.qty) * Number(i.price), 0);
  const lines = Array.isArray(inv.discount_lines) ? inv.discount_lines.filter((l) => Number(l.amount) > 0) : [];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Bill ${esc(inv.invoice_no)} · Chendure Dental Care</title>
<style>
body{font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2a2a;background:#f3f6f5;margin:0;padding:24px}
.card{max-width:640px;margin:auto;background:#fff;border-radius:14px;padding:28px;box-shadow:0 2px 12px rgba(0,0,0,.06)}
h1{font-size:20px;margin:0;color:#0f6e63}.sub{color:#5b6b6a;font-size:13px}
.meta{display:flex;justify-content:space-between;gap:12px;margin:20px 0;flex-wrap:wrap}
table{width:100%;border-collapse:collapse;margin-top:8px}th,td{padding:9px 6px;border-bottom:1px solid #e6ecea;text-align:left}
th{font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#5b6b6a}.n{text-align:right}
.tot td{border:0;padding:4px 6px}.disc td{color:#0f6e4a}.big{font-size:18px;font-weight:700}
.badge{display:inline-block;padding:3px 10px;border-radius:99px;font-size:12px;font-weight:600}
.paid{background:#dcf3ea;color:#0f6e4a}.unpaid{background:#fdecea;color:#a3261a}.partial{background:#fff4d6;color:#8a5a00}
button{margin-top:22px;padding:10px 18px;border:0;border-radius:10px;background:#0f6e63;color:#fff;font-size:15px}
@media print{body{background:#fff;padding:0}.card{box-shadow:none}button{display:none}}
</style></head><body><div class="card">
<h1>Chendure Dental Care</h1>
<div class="sub">Annur – Karanampettai Road, Samalapuram – 641663 · Open 9 AM – 9 PM, all days</div>
<div class="meta">
  <div><b>${esc(inv.patient?.name)}</b><br><span class="sub">${esc(inv.patient?.patient_no)}</span></div>
  <div class="n"><b>${esc(inv.invoice_no)}</b><br><span class="sub">${niceDate(inv.date)}</span><br>
  <span class="badge ${esc(inv.status)}">${inv.status === "paid" ? "Paid" : inv.status === "partial" ? "Part paid" : "Unpaid"}</span></div>
</div>
<table><thead><tr><th>Treatment</th><th class="n">Qty</th><th class="n">Rate</th><th class="n">Amount</th></tr></thead>
<tbody>${rows}</tbody></table>
<table class="tot">
${(inv.items || []).length ? `<tr><td>Subtotal</td><td class="n">${money(subtotal)}</td></tr>` : ""}
${lines.length
    ? lines.map((l) => `<tr class="disc"><td>${esc(l.label)}</td><td class="n">− ${money(l.amount)}</td></tr>`).join("")
    : Number(inv.discount) ? `<tr class="disc"><td>Discount</td><td class="n">− ${money(inv.discount)}</td></tr>` : ""}
${Number(inv.discount) ? `<tr><td><b>You saved</b></td><td class="n"><b>${money(inv.discount)}</b></td></tr>` : ""}
<tr><td class="big">Total</td><td class="n big">${money(inv.total)}</td></tr>
<tr><td>Paid</td><td class="n">${money(inv.paid)}</td></tr>
${due > 0.001 ? `<tr><td><b>Balance due</b></td><td class="n"><b>${money(due)}</b></td></tr>` : ""}
</table>
<p class="sub" style="margin-top:22px">To save or print, use your browser's Share or Print option.</p>
</div></body></html>`;
}

module.exports = { billPage };
