// Referral credits, packages and loyalty: the discount maths (no database here, so it can be tested).

const DEFAULTS = { ref_new_pct: 10, ref_referrer_amount: 200, loyalty_on: false, loyalty_visits: 5, loyalty_pct: 5 };

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (n) => Math.round(n * 100) / 100;
const clampPct = (v) => Math.min(100, Math.max(0, num(v)));

// Clean the admin's rules
function cleanRules(v = {}) {
  return {
    ref_new_pct: clampPct(v.ref_new_pct ?? DEFAULTS.ref_new_pct),
    ref_referrer_amount: Math.max(0, Math.min(100000, num(v.ref_referrer_amount ?? DEFAULTS.ref_referrer_amount))),
    loyalty_on: v.loyalty_on === true || v.loyalty_on === "true" || v.loyalty_on === "on" || v.loyalty_on === "1",
    loyalty_visits: Math.max(1, Math.min(100, Math.round(num(v.loyalty_visits ?? DEFAULTS.loyalty_visits)) || 1)),
    loyalty_pct: clampPct(v.loyalty_pct ?? DEFAULTS.loyalty_pct),
  };
}

// Clean a package the admin made
function cleanPackage(b = {}) {
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, 20)
    .map((i) => ({ name: String(i.name ?? "").trim().slice(0, 80), count: Math.max(0, Math.min(99, Math.round(num(i.count)))) }))
    .filter((i) => i.name && i.count > 0);
  return {
    name: String(b.name ?? "").trim().slice(0, 80),
    price: Math.max(0, num(b.price)),
    items,
    discount_pct: clampPct(b.discount_pct),
    validity_days: Math.max(1, Math.min(3650, Math.round(num(b.validity_days)) || 365)),
    active: b.active !== false && b.active !== "false",
  };
}

const sameName = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/*
 Work out the discounts for a bill.
   items:     [{name, qty, price}]
   packages:  patient's valid packages [{id, name, remaining:{treatment: n}, discount_pct}]
   credits:   patient's unused credits [{id, kind, amount, percent, note}]
   loyalty:   {eligible, pct}
   use:       which offers staff ticked: Set of "pkg" | "credit:<id>" | "loyalty"
   manual:    extra rupees off typed by staff
 Returns { subtotal, lines:[{label, amount, kind, ref}], discount, total, usedPackages:{id: remaining},
           usedCredits:[id], partialCredits:{id: balance left}, offers:[...] }
 Each line is capped so the total never goes below zero.
*/
function computeDiscounts({ items = [], packages = [], credits = [], loyalty = {}, use = null, manual = 0 }) {
  const ticked = (key) => !use || use.has(key);
  const subtotal = r2(items.reduce((s, i) => s + num(i.qty || 1) * num(i.price), 0));
  let left = subtotal;
  const lines = [];
  const offers = [];
  const usedPackages = {};
  const usedCredits = [];
  const partialCredits = {};

  const add = (line) => {
    const amount = r2(Math.min(left, Math.max(0, line.amount)));
    if (amount <= 0) return 0;
    left = r2(left - amount);
    lines.push({ ...line, amount });
    return amount;
  };

  // 1. Package treatments that are already paid for (applied automatically)
  const pkgs = packages.map((p) => ({ ...p, remaining: { ...(p.remaining || {}) } }));
  const covered = items.map(() => 0);
  items.forEach((it, k) => {
    let qty = Math.max(1, Math.round(num(it.qty) || 1));
    for (const p of pkgs) {
      if (qty <= 0) break;
      const key = Object.keys(p.remaining).find((n) => sameName(n, it.name));
      if (!key || num(p.remaining[key]) <= 0) continue;
      const n = Math.min(qty, num(p.remaining[key]));
      const amount = n * num(it.price);
      offers.push({ key: "pkg", label: `Package "${p.name}": ${it.name} × ${n}`, amount: r2(amount), auto: true });
      if (!ticked("pkg")) continue;
      p.remaining[key] = num(p.remaining[key]) - n;
      usedPackages[p.id] = p.remaining;
      qty -= n;
      covered[k] += n;
      add({ label: `Package "${p.name}": ${it.name} × ${n}`, amount, kind: "package", ref: p.id });
    }
  });

  // 2. Package percent off the other treatments (best one only)
  const best = pkgs.filter((p) => num(p.discount_pct) > 0).sort((a, b) => num(b.discount_pct) - num(a.discount_pct))[0];
  if (best) {
    const rest = items.reduce((s, it, k) => s + Math.max(0, Math.round(num(it.qty) || 1) - covered[k]) * num(it.price), 0);
    const amount = (rest * num(best.discount_pct)) / 100;
    if (amount > 0) {
      offers.push({ key: "pkg", label: `Package "${best.name}": ${num(best.discount_pct)}% off`, amount: r2(amount), auto: true });
      if (ticked("pkg")) {
        add({ label: `Package "${best.name}": ${num(best.discount_pct)}% off`, amount, kind: "package", ref: best.id });
        if (!usedPackages[best.id]) usedPackages[best.id] = best.remaining;
      }
    }
  }

  // 3. Regular-patient (loyalty) discount
  if (loyalty.eligible && num(loyalty.pct) > 0) {
    const amount = (left * num(loyalty.pct)) / 100;
    offers.push({ key: "loyalty", label: `Regular patient: ${num(loyalty.pct)}% off`, amount: r2(amount) });
    if (ticked("loyalty")) add({ label: `Regular patient: ${num(loyalty.pct)}% off`, amount, kind: "loyalty" });
  }

  // 4. Referral credits (percent ones first, then rupee ones)
  const sorted = [...credits].sort((a, b) => num(b.percent) - num(a.percent));
  for (const c of sorted) {
    const label = c.kind === "referral_new"
      ? `Referral welcome: ${num(c.percent) ? num(c.percent) + "% off" : "₹" + num(c.amount) + " off"}`
      : `Referral reward${c.note ? " (" + c.note + ")" : ""}`;
    const amount = num(c.percent) ? (left * num(c.percent)) / 100 : num(c.amount);
    offers.push({ key: `credit:${c.id}`, label, amount: r2(Math.min(amount, left)) });
    if (!ticked(`credit:${c.id}`)) continue;
    const got = add({ label, amount, kind: "credit", ref: c.id });
    if (got <= 0) continue;
    // A rupee credit bigger than the bill keeps its balance for next time
    if (!num(c.percent) && got < num(c.amount) - 0.001) partialCredits[c.id] = r2(num(c.amount) - got);
    else usedCredits.push(c.id);
  }

  // 5. Anything extra the staff typed in
  if (num(manual) > 0) add({ label: "Discount", amount: num(manual), kind: "manual" });

  const discount = r2(lines.reduce((s, l) => s + l.amount, 0));
  return { subtotal, lines, discount, total: r2(Math.max(0, subtotal - discount)), usedPackages, usedCredits, partialCredits, offers };
}

module.exports = { DEFAULTS, cleanRules, cleanPackage, computeDiscounts };
