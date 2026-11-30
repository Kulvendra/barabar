import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allocate, computeOwed, computeBalances, simplifyDebts, pairwiseDebts, summarize,
  toMinor, minorToInput, formatMoney, decimals,
} from "../public/js/money.js";

const sum = (a) => a.reduce((x, y) => x + y, 0);
const sumValues = (o) => sum(Object.values(o));

test("toMinor parses what people type", () => {
  assert.equal(toMinor("1,234.5"), 123450);
  assert.equal(toMinor("0.1"), 10);
  assert.equal(toMinor(".5"), 50);
  assert.equal(toMinor("12."), 1200);
  assert.equal(toMinor("19.999"), 2000);
  assert.equal(toMinor("19.994"), 1999);
  assert.equal(toMinor("0.29"), 29); // 0.29 * 100 is 28.999… in floating point
  assert.equal(toMinor("1000", "JPY"), 1000);
  assert.ok(Number.isNaN(toMinor("")));
  assert.ok(Number.isNaN(toMinor("abc")));
  assert.ok(Number.isNaN(toMinor("-5")));
  assert.ok(Number.isNaN(toMinor("1e3")));
});

test("minorToInput round-trips", () => {
  for (const n of [0, 1, 9, 10, 99, 100, 123450, 99999999]) {
    assert.equal(toMinor(minorToInput(n)), n);
  }
  assert.equal(minorToInput(5), "0.05");
  assert.equal(minorToInput(1500, "JPY"), "1500");
  assert.equal(decimals("JPY"), 0);
});

test("formatMoney uses Indian grouping", () => {
  assert.equal(formatMoney(12345650, "INR"), "₹1,23,456.50");
});

test("allocate never loses a paisa", () => {
  assert.deepEqual(allocate(10000, [1, 1, 1]), [3334, 3333, 3333]);
  assert.deepEqual(allocate(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(allocate(1, [1, 1, 1]), [1, 0, 0]);
  assert.deepEqual(allocate(1000, [2, 1, 1]), [500, 250, 250]);
  assert.deepEqual(allocate(1000, [0, 0]), [0, 0]);
  assert.deepEqual(allocate(999, [50, 30, 20]), [499, 300, 200]); // 499.5, 299.7, 199.8: the two largest fractions round up
});

test("allocate is exact for large totals and awkward weights", () => {
  let seed = 42;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  for (let i = 0; i < 2000; i++) {
    const n = 1 + Math.floor(rnd() * 12);
    const total = 1 + Math.floor(rnd() * 5_000_000_000);
    const weights = Array.from({ length: n }, () => Math.round(rnd() * 10000) / 100);
    if (sum(weights) === 0) weights[0] = 1;
    const parts = allocate(total, weights);
    assert.equal(sum(parts), total);
    assert.ok(parts.every((p) => Number.isInteger(p) && p >= 0));
  }
});

const ids = ["a", "b", "c"];

test("computeOwed: equal", () => {
  const { owed, error } = computeOwed({ amount: 10000, mode: "equal", input: { a: true, b: true, c: true }, memberIds: ids });
  assert.equal(error, null);
  assert.deepEqual(owed, { a: 3334, b: 3333, c: 3333 });
  const two = computeOwed({ amount: 500, mode: "equal", input: { a: true, c: true }, memberIds: ids });
  assert.deepEqual(two.owed, { a: 250, c: 250 });
  assert.ok(computeOwed({ amount: 500, mode: "equal", input: {}, memberIds: ids }).error);
});

test("computeOwed: shares", () => {
  const { owed, error } = computeOwed({ amount: 9000, mode: "shares", input: { a: 2, b: 1, c: 0 }, memberIds: ids });
  assert.equal(error, null);
  assert.deepEqual(owed, { a: 6000, b: 3000 });
});

test("computeOwed: percent must total 100", () => {
  const ok = computeOwed({ amount: 20000, mode: "percent", input: { a: 50, b: 30, c: 20 }, memberIds: ids });
  assert.equal(ok.error, null);
  assert.deepEqual(ok.owed, { a: 10000, b: 6000, c: 4000 });
  const thirds = computeOwed({ amount: 100, mode: "percent", input: { a: 33.34, b: 33.33, c: 33.33 }, memberIds: ids });
  assert.equal(thirds.error, null);
  assert.equal(sumValues(thirds.owed), 100);
  assert.match(computeOwed({ amount: 20000, mode: "percent", input: { a: 50, b: 30 }, memberIds: ids }).error, /80%/);
});

test("computeOwed: exact must total the amount", () => {
  const ok = computeOwed({ amount: 1000, mode: "exact", input: { a: 700, b: 300 }, memberIds: ids });
  assert.equal(ok.error, null);
  assert.deepEqual(ok.owed, { a: 700, b: 300 });
  assert.match(computeOwed({ amount: 1000, mode: "exact", input: { a: 700 }, memberIds: ids }).error, /less/);
  assert.match(computeOwed({ amount: 1000, mode: "exact", input: { a: 700, b: 400 }, memberIds: ids }).error, /more/);
});

test("computeOwed rejects bad amounts", () => {
  assert.ok(computeOwed({ amount: 0, mode: "equal", input: { a: true }, memberIds: ids }).error);
  assert.ok(computeOwed({ amount: NaN, mode: "equal", input: { a: true }, memberIds: ids }).error);
  assert.ok(computeOwed({ amount: 1e15, mode: "equal", input: { a: true }, memberIds: ids }).error);
});

const expense = (paidBy, amount, owed, extra = {}) => ({ kind: "expense", paidBy, amount, owed, ...extra });
const settlement = (from, to, amount) => ({ kind: "settlement", paidBy: from, amount, owed: { [to]: amount } });

test("balances sum to zero and settlements clear them", () => {
  const records = [
    expense("a", 9000, { a: 3000, b: 3000, c: 3000 }),
    expense("b", 3000, { a: 1500, b: 1500 }),
  ];
  const net = computeBalances(records, ids);
  assert.deepEqual(net, { a: 4500, b: -1500, c: -3000 });
  assert.equal(sumValues(net), 0);

  const plan = simplifyDebts(net);
  assert.deepEqual(plan, [
    { from: "c", to: "a", amount: 3000 },
    { from: "b", to: "a", amount: 1500 },
  ]);

  const after = computeBalances([...records, ...plan.map((p) => settlement(p.from, p.to, p.amount))], ids);
  assert.deepEqual(after, { a: 0, b: 0, c: 0 });
});

test("simplifyDebts re-routes a chain into one payment", () => {
  // a owes b 100, b owes c 100  ->  a pays c 100
  const records = [expense("b", 100, { a: 100 }), expense("c", 100, { b: 100 })];
  assert.deepEqual(simplifyDebts(computeBalances(records)), [{ from: "a", to: "c", amount: 100 }]);
  assert.equal(pairwiseDebts(records).length, 2);
});

test("simplifyDebts prefers exact matches", () => {
  const plan = simplifyDebts({ a: -500, b: -300, c: 300, d: 500 });
  assert.equal(plan.length, 2);
  assert.deepEqual(plan, [
    { from: "a", to: "d", amount: 500 },
    { from: "b", to: "c", amount: 300 },
  ]);
});

test("pairwiseDebts nets each pair", () => {
  const records = [expense("a", 1000, { a: 500, b: 500 }), expense("b", 600, { a: 300, b: 300 })];
  assert.deepEqual(pairwiseDebts(records), [{ from: "b", to: "a", amount: 200 }]);
});

test("random groups: every plan settles everyone in at most n-1 payments", () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let round = 0; round < 500; round++) {
    const n = 2 + Math.floor(rnd() * 9);
    const members = Array.from({ length: n }, (_, i) => `m${i}`);
    const records = [];
    for (let k = 0; k < 1 + Math.floor(rnd() * 25); k++) {
      const amount = 1 + Math.floor(rnd() * 500000);
      const mode = ["equal", "shares", "percent"][Math.floor(rnd() * 2)];
      const input = {};
      members.forEach((m) => { input[m] = mode === "equal" ? rnd() > 0.3 : Math.floor(rnd() * 4); });
      const { owed, error } = computeOwed({ amount, mode, input, memberIds: members });
      if (error) continue;
      assert.equal(sumValues(owed), amount);
      records.push(expense(members[Math.floor(rnd() * n)], amount, owed));
    }
    const net = computeBalances(records, members);
    assert.equal(sumValues(net), 0);

    for (const plan of [simplifyDebts(net), pairwiseDebts(records)]) {
      assert.ok(plan.every((p) => p.amount > 0 && p.from !== p.to));
      const after = computeBalances([...records, ...plan.map((p) => settlement(p.from, p.to, p.amount))], members);
      assert.ok(Object.values(after).every((v) => v === 0), "plan must clear every balance");
    }
    assert.ok(simplifyDebts(net).length <= Math.max(0, n - 1));
  }
});

test("summarize leaves settlements out of spending", () => {
  const s = summarize([
    expense("a", 9000, { a: 3000, b: 3000, c: 3000 }, { category: "food" }),
    expense("b", 1000, { b: 1000 }, { category: "travel" }),
    settlement("c", "a", 3000),
  ], ids);
  assert.equal(s.total, 10000);
  assert.equal(s.count, 2);
  assert.deepEqual(s.paid, { a: 9000, b: 1000, c: 0 });
  assert.deepEqual(s.share, { a: 3000, b: 4000, c: 3000 });
  assert.deepEqual(s.byCategory, { food: 9000, travel: 1000 });
});
