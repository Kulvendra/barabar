// Excel export. Loaded only when someone asks for a download, so the 900 KB library
// never slows down normal use.
import { decimals, minorToNumber } from "./money.js";
import { categoryName } from "./ui.js";

let loading;
function loadExcelJS() {
  if (window.ExcelJS) return Promise.resolve(window.ExcelJS);
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "/vendor/exceljs.min.js";
    s.onload = () => (window.ExcelJS ? resolve(window.ExcelJS) : reject(new Error("ExcelJS did not load")));
    s.onerror = () => { loading = null; reject(new Error("ExcelJS did not load")); };
    document.head.append(s);
  });
  return loading;
}

const SPLIT_LABEL = { equal: "Equally", shares: "By shares", percent: "By percentage", exact: "Exact amounts" };

export async function exportGroup({ group, members, records, net, sum, plan, nameOf }) {
  const ExcelJS = await loadExcelJS();
  const code = "INR";
  const d = decimals(code);
  const numFmt = d ? `#,##0.${"0".repeat(d)}` : "#,##0";
  const n = (minor) => minorToNumber(minor || 0, code);

  const wb = new ExcelJS.Workbook();
  wb.creator = "Barabar";
  wb.created = new Date();

  const head = (ws) => {
    const row = ws.getRow(1);
    row.font = { bold: true };
    row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE6F2EF" } };
    ws.views = [{ state: "frozen", ySplit: 1 }];
  };

  // Records
  const ws = wb.addWorksheet("Expenses");
  ws.columns = [
    { header: "Date", key: "date", width: 12 },
    { header: "Type", key: "type", width: 11 },
    { header: "Description", key: "title", width: 34 },
    { header: "Category", key: "category", width: 18 },
    { header: "Paid by", key: "paidBy", width: 18 },
    { header: `Amount (${code})`, key: "amount", width: 15, style: { numFmt } },
    { header: "Split", key: "split", width: 15 },
    ...members.map((m) => ({ header: `${m.name}'s share`, key: `m_${m.id}`, width: Math.max(14, m.name.length + 9), style: { numFmt } })),
    { header: "Notes", key: "notes", width: 30 },
  ];
  for (const r of records) {
    const isPay = r.kind === "settlement";
    const to = Object.keys(r.owed || {})[0];
    const row = {
      date: r.date,
      type: isPay ? "Payment" : "Expense",
      title: isPay ? `${nameOf(r.paidBy)} paid ${nameOf(to)}` : r.title,
      category: isPay ? "" : categoryName(r.category),
      paidBy: nameOf(r.paidBy),
      amount: n(r.amount),
      split: isPay ? "" : SPLIT_LABEL[r.splitMode] || "",
      notes: r.notes || "",
    };
    // A payment is money moving between two people, not a shared cost, so it has no shares.
    if (!isPay) for (const m of members) if (r.owed?.[m.id]) row[`m_${m.id}`] = n(r.owed[m.id]);
    ws.addRow(row);
  }
  head(ws);

  // Balances
  const wb2 = wb.addWorksheet("Balances");
  wb2.columns = [
    { header: "Member", key: "name", width: 22 },
    { header: `Paid (${code})`, key: "paid", width: 16, style: { numFmt } },
    { header: `Share (${code})`, key: "share", width: 16, style: { numFmt } },
    { header: `Balance (${code})`, key: "net", width: 16, style: { numFmt } },
    { header: "Status", key: "status", width: 16 },
  ];
  for (const m of members) {
    const v = net[m.id] || 0;
    wb2.addRow({ name: m.name, paid: n(sum.paid[m.id]), share: n(sum.share[m.id]), net: n(v), status: v > 0 ? "Gets back" : v < 0 ? "Owes" : "Settled" });
  }
  head(wb2);

  // Settle-up plan
  const wb3 = wb.addWorksheet("Settle up");
  wb3.columns = [
    { header: "From", key: "from", width: 22 },
    { header: "To", key: "to", width: 22 },
    { header: `Amount (${code})`, key: "amount", width: 16, style: { numFmt } },
  ];
  for (const p of plan) wb3.addRow({ from: nameOf(p.from), to: nameOf(p.to), amount: n(p.amount) });
  head(wb3);

  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const a = document.createElement("a");
  const safe = String(group.name).replace(/[^\p{L}\p{N} _-]+/gu, "").trim().slice(0, 40) || "group";
  a.href = URL.createObjectURL(blob);
  a.download = `${safe} - Barabar.xlsx`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
