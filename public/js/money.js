// Money maths for Barabar. Pure functions, no DOM, no network.
// The app works in Indian rupees only; the `code` parameters default to INR.
// Every amount is an integer in the currency's minor unit (paise, cents),
// so splitting never loses or invents money through rounding.

export const SPLIT_MODES = ["equal", "shares", "percent", "exact"];

export const MAX_AMOUNT_MINOR = 100_000_000_000; // 1,000,000,000.00

const decimalsCache = new Map();
const formatCache = new Map();

/** Number of minor-unit digits for a currency (2 for INR, 0 for JPY). */
export function decimals(code = "INR") {
  if (!decimalsCache.has(code)) {
    let d = 2;
    try {
      d = new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits;
    } catch { /* unknown code: keep 2 */ }
    decimalsCache.set(code, d);
  }
  return decimalsCache.get(code);
}

/** Parse what a person typed ("1,234.5") into minor units. NaN when it is not a number. */
export function toMinor(input, code = "INR") {
  const s = String(input ?? "").trim().replace(/[,\s]/g, "");
  if (s === "" || s === "." || !/^\d*\.?\d*$/.test(s)) return NaN;
  const d = decimals(code);
  let [whole = "0", frac = ""] = s.split(".");
  if (whole === "") whole = "0";
  const extra = frac.slice(d);
  frac = frac.slice(0, d).padEnd(d, "0");
  let n = Number(whole) * 10 ** d + Number(frac || 0);
  if (extra && Number(extra[0]) >= 5) n += 1;
  return Number.isSafeInteger(n) ? n : NaN;
}

/** Minor units as a plain editable string ("1234.50"), with no symbol or grouping. */
export function minorToInput(minor, code = "INR") {
  const d = decimals(code);
  const neg = minor < 0;
  const digits = String(Math.abs(Math.trunc(minor))).padStart(d + 1, "0");
  const out = d === 0 ? digits : `${digits.slice(0, -d)}.${digits.slice(-d)}`;
  return neg ? `-${out}` : out;
}

/** Minor units as a major-unit number, for spreadsheets and charts only. */
export function minorToNumber(minor, code = "INR") {
  return minor / 10 ** decimals(code);
}

/** Minor units as display text, e.g. "₹1,23,456.50". */
export function formatMoney(minor, code = "INR") {
  if (!formatCache.has(code)) {
    let f;
    try {
      f = new Intl.NumberFormat("en-IN", { style: "currency", currency: code });
    } catch {
      f = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    formatCache.set(code, f);
  }
  return formatCache.get(code).format(minorToNumber(minor || 0, code));
}

export function currencySymbol(code = "INR") {
  try {
    const parts = new Intl.NumberFormat("en-IN", { style: "currency", currency: code }).formatToParts(0);
    return parts.find((p) => p.type === "currency")?.value ?? code;
  } catch {
    return code;
  }
}

/**
 * Split `total` minor units in proportion to `weights`, exactly.
 * Uses the largest-remainder method: everyone gets the rounded-down share and
 * the leftover units go to the largest fractional parts (earlier entries win ties).
 * The result always adds up to `total`.
 */
export function allocate(total, weights) {
  const SCALE = 1_000_000;
  const w = weights.map((x) => BigInt(Math.round(Math.max(0, Number(x) || 0) * SCALE)));
  const sum = w.reduce((a, b) => a + b, 0n);
  if (sum === 0n || !Number.isSafeInteger(total) || total <= 0) return weights.map(() => 0);
  const T = BigInt(total);
  const base = w.map((x) => (T * x) / sum);
  const rem = w.map((x, i) => ({ i, r: (T * x) % sum }));
  const left = Number(T - base.reduce((a, b) => a + b, 0n));
  rem.sort((a, b) => (b.r > a.r ? 1 : b.r < a.r ? -1 : a.i - b.i));
  const out = base.map(Number);
  for (let k = 0; k < left; k++) out[rem[k].i] += 1;
  return out;
}

/**
 * Work out what each person owes for one expense.
 *   equal:   input[id] truthy  -> included
 *   shares:  input[id] = number of shares
 *   percent: input[id] = percentage, must total 100
 *   exact:   input[id] = minor units, must total `amount`
 * Returns { owed: {id: minor}, error: string|null }. `owed` only holds non-zero entries.
 */
export function computeOwed({ amount, mode, input = {}, memberIds }) {
  const owed = {};
  if (!Number.isSafeInteger(amount) || amount <= 0) return { owed, error: "Enter an amount greater than zero." };
  if (amount > MAX_AMOUNT_MINOR) return { owed, error: "That amount is too large." };
  const num = (id) => {
    const v = Number(input[id]);
    return Number.isFinite(v) && v > 0 ? v : 0;
  };

  if (mode === "equal") {
    const ids = memberIds.filter((id) => !!input[id]);
    if (!ids.length) return { owed, error: "Choose at least one person to split with." };
    allocate(amount, ids.map(() => 1)).forEach((v, i) => { if (v) owed[ids[i]] = v; });
    return { owed, error: null };
  }

  if (mode === "shares") {
    const ids = memberIds.filter((id) => num(id) > 0);
    if (!ids.length) return { owed, error: "Give at least one person a share." };
    allocate(amount, ids.map(num)).forEach((v, i) => { if (v) owed[ids[i]] = v; });
    return { owed, error: null };
  }

  if (mode === "percent") {
    const ids = memberIds.filter((id) => num(id) > 0);
    const total = ids.reduce((a, id) => a + num(id), 0);
    if (Math.abs(total - 100) > 0.005) {
      return { owed, error: `Percentages add up to ${trimNumber(total)}%, not 100%.` };
    }
    allocate(amount, ids.map(num)).forEach((v, i) => { if (v) owed[ids[i]] = v; });
    return { owed, error: null };
  }

  if (mode === "exact") {
    let total = 0;
    for (const id of memberIds) {
      const v = Number(input[id]);
      if (Number.isSafeInteger(v) && v > 0) { owed[id] = v; total += v; }
    }
    if (total !== amount) {
      return { owed, error: total < amount ? "The amounts add up to less than the total." : "The amounts add up to more than the total." };
    }
    return { owed, error: null };
  }

  return { owed, error: "Unknown split type." };
}

export function trimNumber(n) {
  return String(Math.round(n * 100) / 100);
}

/**
 * Net position of every member across all records.
 * Positive = the group owes them, negative = they owe the group. Always sums to zero.
 * A settlement is stored like an expense paid by the payer and owed entirely by the
 * recipient, so one rule covers both.
 */
export function computeBalances(records, memberIds = []) {
  const net = {};
  for (const id of memberIds) net[id] = 0;
  for (const r of records) {
    if (!r || !Number.isSafeInteger(r.amount)) continue;
    net[r.paidBy] = (net[r.paidBy] || 0) + r.amount;
    for (const [id, v] of Object.entries(r.owed || {})) net[id] = (net[id] || 0) - v;
  }
  return net;
}

const byAmountThenId = (a, b) => b.amount - a.amount || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Fewest-payments plan to clear all balances.
 * First pairs up people whose debt and credit match exactly, then repeatedly has the
 * largest debtor pay the largest creditor. Never needs more than (people - 1) payments.
 */
export function simplifyDebts(net) {
  const debtors = [];
  const creditors = [];
  for (const [id, v] of Object.entries(net)) {
    if (v < 0) debtors.push({ id, amount: -v });
    else if (v > 0) creditors.push({ id, amount: v });
  }
  debtors.sort(byAmountThenId);
  creditors.sort(byAmountThenId);
  const out = [];

  for (const d of debtors) {
    const c = creditors.find((x) => x.amount === d.amount && x.amount > 0);
    if (c) {
      out.push({ from: d.id, to: c.id, amount: d.amount });
      c.amount = 0;
      d.amount = 0;
    }
  }

  let ds = debtors.filter((x) => x.amount > 0);
  let cs = creditors.filter((x) => x.amount > 0);
  while (ds.length && cs.length) {
    ds.sort(byAmountThenId);
    cs.sort(byAmountThenId);
    const d = ds[0];
    const c = cs[0];
    const pay = Math.min(d.amount, c.amount);
    out.push({ from: d.id, to: c.id, amount: pay });
    d.amount -= pay;
    c.amount -= pay;
    ds = ds.filter((x) => x.amount > 0);
    cs = cs.filter((x) => x.amount > 0);
  }
  return out.sort((a, b) => b.amount - a.amount || (a.from < b.from ? -1 : 1));
}

/**
 * Debts kept between the people who actually shared each expense (no re-routing).
 * Each pair is netted against each other, nothing more.
 */
export function pairwiseDebts(records) {
  const pair = new Map();
  for (const r of records) {
    if (!r || !Number.isSafeInteger(r.amount)) continue;
    for (const [id, v] of Object.entries(r.owed || {})) {
      if (id === r.paidBy || !v) continue;
      const [a, b] = id < r.paidBy ? [id, r.paidBy] : [r.paidBy, id];
      const key = `${a}|${b}`;
      // Positive means `a` owes `b`.
      pair.set(key, (pair.get(key) || 0) + (id === a ? v : -v));
    }
  }
  const out = [];
  for (const [key, v] of pair) {
    if (!v) continue;
    const [a, b] = key.split("|");
    out.push(v > 0 ? { from: a, to: b, amount: v } : { from: b, to: a, amount: -v });
  }
  return out.sort((a, b) => b.amount - a.amount || (a.from < b.from ? -1 : 1));
}

/** Spending totals. Settlements are payments between members, not spending, so they are left out. */
export function summarize(records, memberIds = []) {
  const paid = {};
  const share = {};
  const byCategory = {};
  for (const id of memberIds) { paid[id] = 0; share[id] = 0; }
  let total = 0;
  let count = 0;
  for (const r of records) {
    if (!r || r.kind === "settlement" || !Number.isSafeInteger(r.amount)) continue;
    total += r.amount;
    count += 1;
    paid[r.paidBy] = (paid[r.paidBy] || 0) + r.amount;
    for (const [id, v] of Object.entries(r.owed || {})) share[id] = (share[id] || 0) + v;
    const c = r.category || "general";
    byCategory[c] = (byCategory[c] || 0) + r.amount;
  }
  return { total, count, paid, share, byCategory };
}
