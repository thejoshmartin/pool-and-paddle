// Pure purchase / cost-seg domain logic — NO React, NO browser APIs — so it can be
// unit-tested in plain node (see scripts/verify-logic.mjs) and reused by App.jsx.
// Browser-dependent helpers (receipt upload/compress, localStorage cache) stay in App.jsx.

export const PURCHASE_TRADES = [
  "Flooring", "Shower/Bath Tile", "Kitchens", "Countertops", "Paint", "Decking",
  "Appliances", "Electrical", "Plumbing", "Drywall", "Furniture / FF&E",
  "Decor & Styling", "Linens & Soft Goods", "Electronics / AV", "Outdoor & Landscape",
  "Pool & Spa", "Small Appliances", "Kitchen & Dining", "Supplies & Consumables",
  "Window Treatments", "Closets & Shelving", "Other",
];
export const PURCHASED_BY_OPTIONS = ["Josh", "Kerry", "Sparrow (Contractor)", "Other"];
export const CONTRACTOR_PURCHASER = "Sparrow (Contractor)";
export const PAYMENT_METHODS = ["Credit Card", "ACH / Bank Transfer", "Minoan", "Check", "Cash", "Other"];
export const PURCHASE_STATUSES = ["Ordered", "Received", "Installed", "Return started", "Returned"];
export const DELIVERED_TO_OPTIONS = ["Home", "Storage", "Property", "Other"];
export const REIMBURSEMENT_STATUSES = ["none", "pending", "requested", "reimbursed"];
export const DOC_TYPES = ["receipt", "invoice", "statement", "quote"];
export const NOT_IN_ALLOWANCE = "Not in Allowance / Owner FF&E";
// Items Sparrow pays for that have no Exhibit B category (e.g. window shades). Shown on its own
// reconciliation line so each can be confirmed as inside the base contract price.
export const CONTRACTOR_SCOPE = "Contractor scope (base contract)";
// Seed list of vendors whose purchases Sparrow reimburses (via loan draws). Phase 2 moves this
// into shopping settings; the logic functions already take the list as a parameter.
export const DEFAULT_REIMBURSABLE_VENDORS = ["Minoan"];
export const ALLOWANCE_CATEGORIES = [
  { name: "Plumbing Fixtures", allowance: 22000 },
  { name: "Electrical Fixtures", allowance: 20000 },
  { name: "Tile/Flooring Material", allowance: 34500 },
  { name: "Cabinets", allowance: 60000 },
  { name: "Countertops", allowance: 20000 },
  { name: "Appliances", allowance: 25000 },
  { name: "Interior Hardware", allowance: 9000 },
  { name: "Shelving", allowance: 10500 },
  { name: "Landscape", allowance: 135000 },
  { name: "Pool & Spa", allowance: 100000 },
  { name: "Glass Shower Enclosures", allowance: 10000 },
];
export const EXHIBIT_B_TOTAL = 446000;
export const EXHIBIT_B_NAMES = ALLOWANCE_CATEGORIES.map(a => a.name);

// Cost-seg (Phase 3). Asset classes are SUGGESTIONS only — always confirmed with the CPA.
export const ASSET_CLASSES = ["5-yr", "7-yr", "15-yr", "27.5-yr", "supplies"];
const ASSET_CLASS_LABELS = { supplies: "Supplies / expense (confirm with CPA)" };
export function assetClassLabel(c) { return ASSET_CLASS_LABELS[c] || c; }
export const ASSET_CLASS_BY_TRADE = {
  "Appliances": "5-yr", "Furniture / FF&E": "5-yr", "Decor & Styling": "5-yr",
  "Linens & Soft Goods": "5-yr", "Electronics / AV": "5-yr",
  "Small Appliances": "5-yr", "Kitchen & Dining": "5-yr", "Window Treatments": "5-yr",
  "Supplies & Consumables": "supplies", "Closets & Shelving": "5-yr",   // built-in closets added after construction
  "Decking": "15-yr", "Outdoor & Landscape": "15-yr", "Pool & Spa": "15-yr",
  "Flooring": "27.5-yr", "Shower/Bath Tile": "27.5-yr", "Kitchens": "27.5-yr",
  "Countertops": "27.5-yr", "Paint": "27.5-yr", "Electrical": "27.5-yr",
  "Plumbing": "27.5-yr", "Drywall": "27.5-yr",
};
export function suggestAssetClass(trade) { return ASSET_CLASS_BY_TRADE[trade] || ""; }

// One-time corrections to a trade's suggested class. Saved purchases keep the class they were filed with, so when a
// suggestion changes the records already on file still carry the old one. A rule only matches a record still on the OLD
// default (`from`), so a class someone chose on purpose is never touched, and once applied the rule matches nothing.
export const ASSET_CLASS_RECLASSIFICATIONS = [
  { trade: "Closets & Shelving", from: "27.5-yr", to: "5-yr", label: "Built-in closets added after construction are 5-yr" },
];
export function reclassifyPlan(purchases, rules = ASSET_CLASS_RECLASSIFICATIONS) {
  const out = [];
  for (const p of purchases || []) {
    if (!p) continue;
    const rule = rules.find(r => p.trade === r.trade && p.assetClass === r.from);
    if (rule) out.push({ purchase: { ...p, assetClass: rule.to }, rule });
  }
  return out;
}

// Sub-category = a finer breakdown INSIDE an asset class for the cost-seg study (e.g. Dinnerware, Lighting). It rolls up to
// the asset class and never changes class totals. Free text; new purchases take their Shopping category.
const TRADE_SUBCATEGORY = {
  "Closets & Shelving": "Closets & Shelving", "Electrical": "Lighting", "Plumbing": "Plumbing Fixtures",
  "Window Treatments": "Window Treatments",
};
// Default sub-category for a purchase: the linked Shopping item's category (unless it is the catch-all "Other"), else a
// trade-based default. Returns "" when nothing sensible applies.
export function defaultSubCategory(p, linkedCategory) {
  if (linkedCategory && linkedCategory !== "Other") return linkedCategory;
  const trade = String((p && p.trade) || "");
  if (trade === "Furniture / FF&E") return /\b(bed|mattress)/i.test(String(p.description || "")) ? "Bedrooms & Furniture" : "Furniture";
  return TRADE_SUBCATEGORY[trade] || trade;
}

// Build a per-property cost-seg CSV: every purchase with BOTH an asset class and a
// placed-in-service date, grouped by asset class with subtotals, on NET cost (refunds
// subtracted). Fully Returned lines are excluded and listed in a trailing block. Section
// (§1245/1250) is included only when set. The header carries the "confirm with CPA"
// disclaimer and the contract-funded note.
// ── Funding source (who really funded the purchase) ─────────────────────────
// Derived from "Paid by" + "Reimbursable", so there is one place to set it. Contract-funded purchases are already inside
// the construction contract price and are not additional owner basis.
export const FUNDING_SOURCES = ["Owner direct", "Contract (reimbursed by Sparrow)", "Contract (paid by Sparrow)"];
// The fields to change so `fundingSource(...)` becomes `source`. Recorded reimbursement amounts, dates and draw numbers are
// history and are never erased; an existing reimbursement status is kept when staying reimbursable; an owner payer (Kerry)
// is kept, and switching away from Sparrow needs an owner so it defaults to Josh. Unknown source → no change.
export function fundingSourcePatch(d, source) {
  const wasSparrow = d && d.purchasedBy === CONTRACTOR_PURCHASER;
  const owner = wasSparrow ? { purchasedBy: "Josh" } : {};
  if (source === "Owner direct") return { ...owner, ownerPurchased: true, reimbursable: false, reimbursedBy: "", reimbursementStatus: "none" };
  if (source === "Contract (reimbursed by Sparrow)") {
    const st = d && d.reimbursementStatus && d.reimbursementStatus !== "none" ? d.reimbursementStatus : "pending";
    return { ...owner, ownerPurchased: true, reimbursable: true, reimbursedBy: CONTRACTOR_PURCHASER, reimbursementStatus: st };
  }
  if (source === "Contract (paid by Sparrow)") return { purchasedBy: CONTRACTOR_PURCHASER, ownerPurchased: false, reimbursable: false, reimbursedBy: "", reimbursementStatus: "none" };
  return {};
}

export function buildCostSegCsv(purchases) {
  const order = { "5-yr": 1, "7-yr": 2, "15-yr": 3, "27.5-yr": 4, "supplies": 5 };
  const sub = (p) => String(p.subCategory || "").trim();
  // Sub-categories alphabetical inside an asset class, rows with none last.
  const subRank = (p) => (sub(p) === "" ? 1 : 0);
  const rows = purchases
    .filter(p => p.status !== "Returned" && p.assetClass && p.placedInServiceDate)
    .sort((a, b) => (order[a.assetClass] || 9) - (order[b.assetClass] || 9)
      || subRank(a) - subRank(b) || sub(a).localeCompare(sub(b))
      || (a.description || "").localeCompare(b.description || ""));
  const returned = purchases.filter(p => p.status === "Returned");
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const header = ["Asset Class", "Sub-category", "Description", "Vendor", "Invoice #", "Cost Basis (net of refunds)", "Placed In Service", "Section", "Room", "Trade", "Purchased By", "Owner/Contractor", "Funding Source"];
  const lines = [];
  lines.push(esc("Cost Segregation Export — asset classes are SUGGESTIONS; confirm all with your CPA / cost-seg engineer. Not tax advice."));
  lines.push(esc("Contract-funded items are already inside the construction contract price; do not add them to basis a second time."));
  lines.push(header.map(esc).join(","));
  // Sub-category subtotals are shown only for an asset class that actually uses sub-categories.
  const classUsesSubs = new Set(rows.filter(p => sub(p) !== "").map(p => p.assetClass));
  let lastClass = null, lastSub = null, classTotal = 0, subTotal = 0, grandTotal = 0;
  const blanks = (label, amt) => [esc(label), "", "", "", "", esc(amt), "", "", "", "", "", "", ""].join(",");
  const flushSub = () => { if (lastClass != null && classUsesSubs.has(lastClass)) lines.push(blanks(`${lastSub || "Uncategorized"} subtotal`, round2(subTotal))); };
  const flushClass = () => { if (lastClass != null) { flushSub(); lines.push(blanks(lastClass + " subtotal", round2(classTotal))); } };
  for (const p of rows) {
    if (p.assetClass !== lastClass) { flushClass(); lastClass = p.assetClass; lastSub = sub(p); classTotal = 0; subTotal = 0; }
    else if (sub(p) !== lastSub) { flushSub(); lastSub = sub(p); subTotal = 0; }
    const paid = netCost(p);
    classTotal += paid; subTotal += paid; grandTotal += paid;
    lines.push([
      esc(p.assetClass), esc(sub(p)), esc(p.description), esc(p.vendor), esc(p.invoiceNo), esc(paid),
      esc(p.placedInServiceDate), esc(p.section), esc(p.room), esc(p.trade),
      esc(p.purchasedBy), esc(p.ownerPurchased ? "Owner" : "Contractor"), esc(fundingSource(p)),
    ].join(","));
  }
  flushClass();
  lines.push(blanks("GRAND TOTAL", round2(grandTotal)));
  if (rows.length > 0) {
    const by = new Map();
    for (const p of rows) { const k = fundingSource(p); const e = by.get(k) || { n: 0, amt: 0 }; e.n += 1; e.amt += netCost(p); by.set(k, e); }
    lines.push("");
    lines.push(esc("By funding source — contract-funded items are already inside the construction contract price (not additional owner basis)"));
    lines.push(["Funding Source", "Rows", "Cost Basis (net of refunds)"].map(esc).join(","));
    let cn = 0, ca = 0;
    for (const k of FUNDING_SOURCES) {
      const e = by.get(k);
      if (!e) continue;
      lines.push([esc(k), esc(e.n), esc(round2(e.amt))].join(","));
      if (k !== "Owner direct") { cn += e.n; ca += e.amt; }
    }
    if (cn > 0) lines.push([esc("Contract-funded total (not owner basis)"), esc(cn), esc(round2(ca))].join(","));
  }
  if (returned.length > 0) {
    lines.push("");
    lines.push(esc("Returned (excluded)"));
    lines.push(["Description", "Vendor", "Invoice #", "Paid", "Refund", "Net not refunded"].map(esc).join(","));
    for (const p of returned) {
      lines.push([esc(p.description), esc(p.vendor), esc(p.invoiceNo), esc(round2(Number(p.totalPaid) || 0)), esc(round2(Number(p.refundAmount) || 0)), esc(netCost(p))].join(","));
    }
  }
  return { csv: lines.join("\n"), count: rows.length };
}

export function newPurchaseId() {
  return `pur-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
export function fmtUSD(n) {
  const v = Number(n) || 0;
  return v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
}

export function purchaseDefaults() {
  return {
    finishItemId: null, furnitureId: null, description: "", trade: "", room: "",
    vendor: "", invoiceNo: "", purchasedBy: "", ownerPurchased: true, paymentMethod: "",
    qty: null, unitPrice: null, tax: null, shipping: null, totalPaid: null,
    allowanceCategory: NOT_IN_ALLOWANCE, status: "Ordered", purchaseDate: "", receivedDate: "",
    placedInServiceDate: "", assetClass: "", subCategory: "", section: "",
    warranty: false, warrantyTerm: "", registered: false, binderPocket: "",
    receipts: [], notes: "", userCreated: true,
    // Returns (refundAutoFilled: true while refundAmount was filled in automatically by choosing Returned)
    returnByDate: "", returnPolicyNote: "", refundAmount: null, refundDate: "", refundAutoFilled: false,
    restockingFee: null, returnShippingCost: null, keepConfirmed: false,
    // Receiving
    inspected: false, inspectedDate: "", deliveredTo: "",
    // Order grouping
    orderGroupId: null, lineNo: null,
    // Reimbursement (Sparrow reimburses owner-paid purchases via loan draws)
    reimbursable: false, reimbursedBy: "", reimbursementStatus: "none",
    reimbursedAmount: null, reimbursedDate: "", drawNo: "",
    // Marketplace / payment proof
    sourceVendor: "", fees: null, discount: null, docType: "", paymentConfirmed: false, lienWaiverReceived: false,
    // Shopping tab link (the shopping item this purchase was promoted from)
    shoppingItemId: null,
  };
}

export function emptyPurchase() {
  return { id: newPurchaseId(), ...purchaseDefaults() };
}

// Fill any missing fields on a saved record (in memory only — nothing is written back).
// A pre-Phase-1 record has no reimbursement fields at all; an owner-paid purchase from a
// reimbursable vendor (Minoan) is treated as reimbursable/pending in memory (persisted on its next
// save). Explicitly saved values — including reimbursable:false — are never overridden.
export function normalizePurchase(p) {
  const out = { ...purchaseDefaults(), ...p };
  if (p && p.reimbursable === undefined && out.ownerPurchased) {
    Object.assign(out, reimbursementDefaultsFor(out.vendor, out.purchasedBy));
  }
  return out;
}

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// Money actually spent: paid minus refunded, never negative.
export function netCost(p) {
  return Math.max(0, round2((Number(p && p.totalPaid) || 0) - (Number(p && p.refundAmount) || 0)));
}

// Trades where an owner (Josh/Kerry) buy is not drawn from any Exhibit B allowance.
const OWNER_FFE_TRADES = [
  "Small Appliances", "Kitchen & Dining", "Supplies & Consumables", "Window Treatments",
  "Furniture / FF&E", "Decor & Styling", "Linens & Soft Goods", "Electronics / AV",
];
// Sparrow-paid trades with no Exhibit B equivalent also fall under base-contract scope.
const NO_EXHIBIT_B_TRADES = [...OWNER_FFE_TRADES, "Paint", "Decking", "Doors", "Drywall", "Other"];
const TRADE_ALLOWANCE = {
  "Closets & Shelving": "Shelving", "Electrical": "Electrical Fixtures", "Plumbing": "Plumbing Fixtures",
};

// Suggested allowance category for a (trade, payer) pair, or null for "no default — user picks".
export function defaultAllowanceFor(trade, purchasedBy) {
  const owner = purchasedBy === "Josh" || purchasedBy === "Kerry";
  if (owner && OWNER_FFE_TRADES.includes(trade)) return NOT_IN_ALLOWANCE;
  if (TRADE_ALLOWANCE[trade]) return TRADE_ALLOWANCE[trade];
  if (purchasedBy === CONTRACTOR_PURCHASER && NO_EXHIBIT_B_TRADES.includes(trade)) return CONTRACTOR_SCOPE;
  return null;
}

// Reimbursement defaults for a vendor. Nothing to reimburse when Sparrow paid directly.
export function reimbursementDefaultsFor(vendor, purchasedBy, vendors = DEFAULT_REIMBURSABLE_VENDORS) {
  const v = String(vendor || "").trim().toLowerCase();
  const match = v !== "" && vendors.some(x => String(x).trim().toLowerCase() === v);
  if (match && purchasedBy !== CONTRACTOR_PURCHASER) {
    return { reimbursable: true, reimbursedBy: CONTRACTOR_PURCHASER, reimbursementStatus: "pending" };
  }
  return { reimbursable: false, reimbursedBy: "", reimbursementStatus: "none" };
}

// Reimbursement fields to set when "Paid by" changes on a purchase. Sparrow paying clears them; moving from Sparrow to an
// owner for a reimbursable vendor turns "Due from Sparrow" on — only if nothing is recorded yet (never overwrites a status,
// amount or draw already entered) and ONLY from Sparrow: an owner-to-owner switch must never re-apply a default over a
// deliberate "not reimbursable". Returns {} when nothing should change.
export function payerChangePatch(d, newPayer, vendors = DEFAULT_REIMBURSABLE_VENDORS) {
  if (newPayer === CONTRACTOR_PURCHASER) return reimbursementDefaultsFor(d.vendor, newPayer, vendors);
  if (d.purchasedBy !== CONTRACTOR_PURCHASER || !newPayer) return {};
  const untouched = !d.reimbursable && (d.reimbursementStatus || "none") === "none" && !d.drawNo;
  if (!untouched) return {};
  const def = reimbursementDefaultsFor(d.vendor, newPayer, vendors);
  return def.reimbursable ? def : {};
}

// Badge for statements/quotes (which are not proof of payment). Null when nothing to flag.
export function paymentBadge(p) {
  if (!p || (p.docType !== "statement" && p.docType !== "quote")) return null;
  if (p.purchasedBy === CONTRACTOR_PURCHASER) return p.lienWaiverReceived ? null : "Contractor-paid: confirm in draw";
  return p.paymentConfirmed ? null : "Unpaid / no proof of payment";
}

// Totals for the stat cards, on net cost (refunds subtracted).
export function summarizePurchases(purchases) {
  let total = 0, owner = 0, contractor = 0;
  const byTrade = {};
  for (const p of purchases) {
    const amt = netCost(p);
    total += amt;
    if (p.ownerPurchased) owner += amt; else contractor += amt;
    if (p.trade) byTrade[p.trade] = round2((byTrade[p.trade] || 0) + amt);
  }
  return { total: round2(total), owner: round2(owner), contractor: round2(contractor), byTrade };
}

// Where the money came from: paid by Sparrow directly, paid by the owner then reimbursed by
// Sparrow (loan draws), or owner direct.
export function fundingSource(p) {
  if (!p || !p.ownerPurchased) return "Contract (paid by Sparrow)";
  return p.reimbursable ? "Contract (reimbursed by Sparrow)" : "Owner direct";
}

const sumNet = (list) => round2(list.reduce((s, p) => s + netCost(p), 0));

// "Due from Sparrow": reimbursable purchases not yet reimbursed, on net cost (fully refunded
// lines drop out). reimbursedAmount is informational only.
export function reimbursementsDue(purchases) {
  // Only owner-paid purchases can be owed by Sparrow; a Sparrow-paid line flagged reimbursable is not.
  const list = purchases.filter(p => p.ownerPurchased && p.reimbursable && p.reimbursementStatus !== "reimbursed" && netCost(p) > 0);
  return { total: sumNet(list), purchases: list };
}

// Owner-paid purchases charged to an Exhibit B category and NOT reimbursable: a credit the owners
// should settle with Sparrow in writing.
export function allowanceCredits(purchases) {
  const list = purchases.filter(p => p.ownerPurchased && !p.reimbursable && EXHIBIT_B_NAMES.includes(p.allowanceCategory) && netCost(p) > 0);
  return { total: sumNet(list), purchases: list };
}

// Exhibit B reconciliation. Each category splits spend by funding source; reimbursed items with
// no Exhibit B category count against the lump-sum pool; contractor-scope spend is listed
// separately (confirm it is in the base contract) and is NOT charged to the pool.
export function allowancePool(purchases, allowances = ALLOWANCE_CATEGORIES) {
  const names = allowances.map(a => a.name);
  const rows = allowances.map(a => {
    const mine = purchases.filter(p => p.allowanceCategory === a.name);
    const by = (src) => sumNet(mine.filter(p => fundingSource(p) === src));
    const paidBySparrow = by("Contract (paid by Sparrow)");
    const reimbursedToOwner = by("Contract (reimbursed by Sparrow)");
    const ownerDirect = by("Owner direct");
    const spent = round2(paidBySparrow + reimbursedToOwner + ownerDirect);
    return {
      name: a.name, allowance: a.allowance, paidBySparrow, reimbursedToOwner, ownerDirect, spent,
      remaining: round2(a.allowance - spent),
      pct: a.allowance ? Math.round((spent / a.allowance) * 100) : 0,
    };
  });
  const noCat = purchases.filter(p => p.ownerPurchased && p.reimbursable && !names.includes(p.allowanceCategory) && p.allowanceCategory !== CONTRACTOR_SCOPE);
  // Contractor scope: tagged so, or Sparrow-paid and outside every Exhibit B category.
  const scope = purchases.filter(p => p.allowanceCategory === CONTRACTOR_SCOPE || (!p.ownerPurchased && !names.includes(p.allowanceCategory)));
  const poolTotal = round2(allowances.reduce((s, a) => s + a.allowance, 0));
  const reimbursedNoCategory = { total: sumNet(noCat), purchases: noCat };
  const poolCharged = round2(rows.reduce((s, r) => s + r.spent, 0) + reimbursedNoCategory.total);
  return {
    rows,
    contractorScope: { total: sumNet(scope), purchases: scope },
    reimbursedNoCategory,
    poolTotal, poolCharged, poolRemaining: round2(poolTotal - poolCharged),
  };
}

// ── Returns, dates, order grouping ───────────────────────────────────────────

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

// Today's date as YYYY-MM-DD from the LOCAL clock (toISOString would flip a day in the evening).
export function localISODate(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Whole days from fromISO to toISO; null if either is not a valid YYYY-MM-DD.
export function daysBetween(fromISO, toISO) {
  if (!ISO_RE.test(fromISO || "") || !ISO_RE.test(toISO || "")) return null;
  const utc = (iso) => { const [y, m, d] = iso.split("-").map(Number); return Date.UTC(y, m - 1, d); };
  const diff = Math.round((utc(toISO) - utc(fromISO)) / 86400000);
  return Number.isNaN(diff) ? null : diff;
}

// Purchases whose return window closes from today through today+days (soonest first),
// excluding Returned and ones the owners already decided to keep. Closed windows are not listed.
export function returnsClosingSoon(purchases, todayISO, days = 14) {
  return purchases
    .map((p, i) => ({ p, i, left: daysBetween(todayISO, p.returnByDate) }))
    .filter(({ p, left }) => left !== null && left >= 0 && left <= days && p.status !== "Returned" && !p.keepConfirmed)
    .sort((a, b) => a.left - b.left || a.i - b.i)
    .map(({ p }) => p);
}

export function newOrderGroupId() {
  return `og-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// Group purchases that share an orderGroupId. A group sits where its first member appeared;
// its lines sort by lineNo (unnumbered lines after numbered ones, in input order); one-member
// groups render as a plain single.
export function groupByOrder(purchases) {
  const members = {};
  for (const p of purchases) {
    if (p.orderGroupId) (members[p.orderGroupId] = members[p.orderGroupId] || []).push(p);
  }
  const out = [];
  const emitted = new Set();
  for (const p of purchases) {
    const gid = p.orderGroupId;
    if (!gid || members[gid].length < 2) { out.push({ kind: "single", purchase: p }); continue; }
    if (emitted.has(gid)) continue;
    emitted.add(gid);
    const lines = members[gid]
      .map((m, i) => ({ m, i }))
      .sort((a, b) => {
        const an = a.m.lineNo == null, bn = b.m.lineNo == null;
        if (an !== bn) return an ? 1 : -1;
        return (an ? 0 : a.m.lineNo - b.m.lineNo) || a.i - b.i;
      })
      .map(x => x.m);
    out.push({ kind: "order", orderGroupId: gid, purchases: lines, subtotal: round2(lines.reduce((s, m) => s + netCost(m), 0)) });
  }
  return out;
}

// Patch for a Status change in the purchase form. Moving to Returned pre-fills the refund with the
// amount paid (when none is entered) and flags it as automatic (`refundAutoFilled`, stored on the
// record); moving away from Returned undoes ONLY an automatic fill — even after a Save and reopen —
// so a mis-tap never zeroes a purchase, and a refund the owner typed is never cleared.
export function statusChangePatch(d, nextStatus) {
  const patch = { status: nextStatus };
  const paid = Number(d.totalPaid);
  if (nextStatus === "Returned" && d.status !== "Returned" && d.refundAmount == null && Number.isFinite(paid) && paid > 0) {
    patch.refundAmount = round2(paid);
    patch.refundAutoFilled = true;
  } else if (d.status === "Returned" && nextStatus !== "Returned" && d.refundAutoFilled) {
    patch.refundAmount = null;
    patch.refundAutoFilled = false;
  }
  return patch;
}

// Whether the form's smart defaults (allowance category, reimbursement) start out "touched" — i.e.
// must NOT follow trade/payer/vendor edits. A record that has already been through an owner Save
// (fresh === false) always starts touched, so editing it never silently re-applies a default over a
// deliberate choice (even when the choice equals the default). A fresh record (new form, promote,
// add-line) follows the defaults until the owner sets the field, or already carries non-default values.
export function formDefaultsTouched(d, fresh) {
  if (!fresh) return { allowance: true, reimb: true };
  return {
    allowance: !!d.allowanceCategory && d.allowanceCategory !== NOT_IN_ALLOWANCE,
    reimb: !!d.reimbursable || (d.reimbursementStatus || "none") !== "none" || !!d.drawNo,
  };
}

// What qty × unit price + tax + shipping + fees − discount comes to (dollars, cent-rounded) — the form's "total paid" hint.
export function purchaseComputedTotal(d) {
  const n = (v) => Number(v) || 0;
  return Math.round((n(d.qty) * n(d.unitPrice) + n(d.tax) + n(d.shipping) + n(d.fees) - n(d.discount)) * 100) / 100;
}
// Offer "use $X" only when the total really differs — not for a one-cent rounding gap (e.g. 22 × $442.3636).
export function totalSuggestionNeeded(d) {
  const c = purchaseComputedTotal(d);
  return c > 0 && Math.abs((Number(d.totalPaid) || 0) - c) > 0.011;
}
