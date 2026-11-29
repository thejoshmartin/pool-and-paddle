/**
 * Pure, non-UI logic for the research agent's "pp-shopping-results/v2" file — no React, no browser APIs — so it is
 * unit-tested in plain node (scripts/verify-agent-v2.mjs) and reused by App.jsx.
 *
 * v1 (shopping-logic.js `mergeResults`) is an additive research update and never changes statuses or creates purchases.
 * v2 is a SNAPSHOT of the whole master list plus what was actually bought: items keyed by master-list id (`itemId`, e.g.
 * "KT-03L"), `purchases[]` (one row per purchased line) and `orders[]`. This module turns it into a PLAN (a preview plus
 * the exact records to save) and never touches the network. The plan is safe to re-run:
 *   - items and purchases get deterministic ids (from the master id / order number + master id), so a second import
 *     upserts the same records instead of adding duplicates;
 *   - an existing purchase is never overwritten — only a blank quantity is filled in (a corrected file) — and an
 *     existing item is only moved forward (never back) and given a candidate it doesn't have yet;
 *   - nothing is ever deleted. Skipped items are hidden (`dismissed`) and kept; replaced seed items are hidden the same way.
 * Cost-seg: asset class is the trade-based SUGGESTION (the CPA decides), tax section and binder pocket stay blank, and
 * the placed-in-service date is the planned date passed in.
 */

import {
  SHOPPING_CATEGORIES, CATEGORY_TO_TRADE, ITEM_STATUSES, ZONES, emptyShoppingItem, emptyCandidate,
} from "./shopping-logic.js";
import {
  purchaseDefaults, suggestAssetClass, defaultAllowanceFor, defaultSubCategory, NOT_IN_ALLOWANCE, CONTRACTOR_PURCHASER,
} from "./purchases-logic.js";

export const RESULTS_V2_RE = /^pp-shopping-results\/v2(?:\.[\w.-]+)?$/;
export const V2_PLACED_IN_SERVICE = "2026-12-20";   // planned in-service date for the Black Friday buy
export const V2_APPROVER = "JM";                     // Josh approved every Approved line in the master list
export const V2_FALLBACK_ASSET_CLASS = "5-yr";        // for trades with no suggestion ("Other"): movable property — the CPA can change it
export const V2_PURCHASED_BY = "Josh";               // Purchased By has no "Josh and Kerry" option; the note carries it

// The agent's category names the app didn't have, folded into existing ones. (Beach & Outdoor Gear, Bedrooms & Furniture
// and Pool Furniture were added to SHOPPING_CATEGORIES instead.)
const CATEGORY_FOLD = { "Kitchen Tools": "Kitchen Tools & Utensils" };

// Hand-curated: seed item id → master-list id of the item that replaces it. A seed item is hidden on import only when its
// master item is in the file AND the seed item is untouched (see buildV2Plan).
export const SEED_TO_MASTER = {
  "sh-seed-dinner-plates-indoor": "DW-01", "sh-seed-dinner-plates-outdoor": "OD-01",
  "sh-seed-salad-dessert-plates-indoor": "DW-02", "sh-seed-salad-dessert-plates-outdoor": "OD-02",
  "sh-seed-all-purpose-bowls-indoor": "DW-03", "sh-seed-all-purpose-bowls-outdoor": "OD-03",
  "sh-seed-coffee-mugs-indoor": "DW-04",
  "sh-seed-everyday-tumblers-indoor": "GL-01", "sh-seed-everyday-tumblers-outdoor": "OD-04",
  "sh-seed-wine-glasses-indoor": "GL-02", "sh-seed-wine-glasses-outdoor": "OD-05",
  "sh-seed-juice-small-glasses-indoor": "GL-03", "sh-seed-kids-cups-with-lids-outdoor": "OD-06",
  "sh-seed-serving-platters-indoor": "SV-01", "sh-seed-serving-platters-outdoor": "OD-07",
  "sh-seed-serving-bowls-indoor": "SV-02", "sh-seed-serving-bowls-outdoor": "OD-08",
  "sh-seed-serving-utensils-indoor": "SV-03", "sh-seed-serving-utensils-outdoor": "OD-09",
  "sh-seed-dinner-forks": "FW-01", "sh-seed-salad-dessert-forks": "FW-02", "sh-seed-dinner-knives": "FW-03",
  "sh-seed-steak-knives": "FW-04", "sh-seed-teaspoons": "FW-05", "sh-seed-soup-dessert-spoons": "FW-06",
  "sh-seed-drip-coffee-maker": "SA-01", "sh-seed-single-serve-coffee-machine": "SA-02", "sh-seed-electric-kettle": "SA-03",
  "sh-seed-toaster": "SA-04", "sh-seed-electric-griddle": "SA-05", "sh-seed-slow-cooker": "SA-06",
  "sh-seed-multi-cooker": "SA-07", "sh-seed-air-fryer": "SA-08", "sh-seed-blender-indoor": "SA-09",
  "sh-seed-blender-outdoor": "SA-10", "sh-seed-food-processor": "SA-11", "sh-seed-hand-mixer": "SA-12",
  "sh-seed-ice-maker": "SA-15", "sh-seed-drink-dispenser": "OD-10",
  "sh-seed-bath-towel-sets": "LT-16", "sh-seed-bed-linen-sets": "LT-01", "sh-seed-pool-towels": "LT-20",
};

// ── helpers ──────────────────────────────────────────────────────────────────

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const slug = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const round4 = (n) => Math.round((Number(n) + Number.EPSILON) * 10000) / 10000;
const blankish = (v) => v === null || v === undefined || v === "";
const numOrNull = (v) => { if (blankish(v)) return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const posOrNull = (v) => { const n = numOrNull(v); return n !== null && n > 0 ? n : null; };
// "1.9K" → 1900, "1,598 (Keurig.com) + 7.2K" → 1598, "4.5 (Keurig.com) / 4.0 (Amazon)" → 4.5, "n/a" → null.
function leadingNumber(v) {
  const m = /^\s*(\d[\d,]*\.?\d*|\.\d+)\s*([kKmM])?/.exec(String(v ?? ""));
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(n)) return null;
  return m[2] ? n * (m[2].toLowerCase() === "k" ? 1000 : 1000000) : n;
}
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const packSizeOf = (v) => Math.max(1, numOrNull(v && v.pick && v.pick.packSize) || 1);
const vendorTypeFor = (vendor) => (/amazon/i.test(vendor) ? "amazon" : /minoan/i.test(vendor) ? "minoan" : "retail");

export const isResultsV2 = (json) => isObj(json) && typeof json.schema === "string" && RESULTS_V2_RE.test(json.schema);
export const v2ItemId = (masterId) => `sh-v2-${slug(masterId)}`;
export const v2PurchaseId = (orderNumber, masterId) => `pur-v2-${slug(orderNumber)}-${slug(masterId)}`;
const v2OrderGroupId = (orderNumber) => `og-v2-${slug(orderNumber)}`;
const v2CandidateId = (masterId) => `c-v2-${slug(masterId)}`;

export function normalizeV2Category(c) {
  if (SHOPPING_CATEGORIES.includes(c)) return c;
  return CATEGORY_FOLD[c] || "Other";
}

export function validateResultsV2(json, propertyId) {
  if (!isObj(json)) return { ok: false, error: "That file isn't a results file (expected a JSON object)." };
  if (!isResultsV2(json)) return { ok: false, error: `Unrecognized schema "${json.schema}" — expected pp-shopping-results/v2.` };
  if (json.propertyId !== propertyId) return { ok: false, error: `This results file is for property "${json.propertyId}", not "${propertyId}".` };
  if (typeof json.generatedAt !== "string" || !json.generatedAt) return { ok: false, error: "The results file has no generatedAt." };
  if (!Array.isArray(json.items)) return { ok: false, error: "The results file has no items list." };
  if (!Array.isArray(json.purchases)) return { ok: false, error: "The results file has no purchases list." };
  if (json.orders !== undefined && !Array.isArray(json.orders)) return { ok: false, error: "orders must be an array." };
  return { ok: true };
}

// ── the plan ─────────────────────────────────────────────────────────────────

function buildCandidate(pick, masterId, qtyToBuy, generatedAt) {
  const c = emptyCandidate();
  const rating = leadingNumber(pick.rating), count = leadingNumber(pick.ratingCount);
  return Object.assign(c, {
    id: v2CandidateId(masterId), vendor: String(pick.vendor || ""), vendorType: vendorTypeFor(pick.vendor),
    url: String(pick.url || ""), brand: String(pick.brand || ""), model: String(pick.product || ""),
    unitPrice: numOrNull(pick.unitPrice), packSize: Math.max(1, numOrNull(pick.packSize) || 1), qtyToBuy,
    rating, ratingCount: count, source: "agent", checkedAt: generatedAt,
    notes: [pick.rating ? `Rating ${pick.rating}` : "", pick.ratingCount ? `(${pick.ratingCount} ratings)` : ""].filter(Boolean).join(" ") || "",
  });
}

function splitStore(store) {
  const m = /^(.+?)\s*\((.+)\)\s*$/.exec(String(store || "").trim());
  return m ? { vendor: m[1].trim(), sourceVendor: m[2].trim() } : { vendor: String(store || "").trim(), sourceVendor: "" };
}

/**
 * @param results   the parsed v2 file (validate first)
 * @param items     the CURRENT merged Shopping list (saved + seed)
 * @param purchases the CURRENT saved purchases (raw — not normalized — so a backfill writes only the sub-category)
 * @param settings  Shopping settings (Amazon holiday return-by date)
 * @returns { itemSaves:[{kind:'new'|'update'|'hide-seed', item}], purchaseSaves:[{kind:'new'|'fill'|'backfill', purchase}], summary, warnings }
 */
export function buildV2Plan({ results, items = [], purchases = [], settings, placedInServiceDate = V2_PLACED_IN_SERVICE }) {
  const generatedAt = results.generatedAt;
  const warnings = [];
  const v2Items = (results.items || []).filter(i => isObj(i) && i.itemId);
  const v2ById = new Map(v2Items.map(i => [i.itemId, i]));
  const allRows = (results.purchases || []).filter(isObj);
  const cancelledSkipped = allRows.filter(r => r.cancelled).length;
  const live = allRows.filter(r => !r.cancelled);
  const rowsByItem = new Map();
  const orphanRows = [];
  for (const r of live) {
    if (!v2ById.has(r.itemId)) { orphanRows.push(r); continue; }
    if (!rowsByItem.has(r.itemId)) rowsByItem.set(r.itemId, []);
    rowsByItem.get(r.itemId).push(r);
  }
  if (orphanRows.length) warnings.push(`${orphanRows.length} purchase row${orphanRows.length > 1 ? "s" : ""} point at an item that isn't in the file and were skipped: ${orphanRows.map(r => r.itemId).join(", ")}.`);

  // Purchase ids are deterministic (order + item). Two rows for the same order and item (e.g. two shipments) get a stable
  // numeric suffix so the second never overwrites the first.
  const rowId = new Map();
  const idCount = new Map();
  let sharedIdRows = 0, noOrderRows = 0;
  for (const r of live) {
    if (!v2ById.has(r.itemId)) continue;
    const base = v2PurchaseId(r.orderNumber, r.itemId);
    const n = (idCount.get(base) || 0) + 1; idCount.set(base, n);
    rowId.set(r, n === 1 ? base : `${base}-${n}`);
    if (n > 1) sharedIdRows += 1;
    if (!String(r.orderNumber || "").trim()) noOrderRows += 1;
  }
  if (sharedIdRows) warnings.push(`${sharedIdRows} purchase row${sharedIdRows > 1 ? "s share" : " shares"} the same order and item with an earlier row; ${sharedIdRows > 1 ? "they import" : "it imports"} as separate purchases.`);
  if (noOrderRows) warnings.push(`${noOrderRows} purchase row${noOrderRows > 1 ? "s have" : " has"} no order number, so ${noOrderRows > 1 ? "they are" : "it is"} not grouped into an order.`);

  const itemsById = new Map((items || []).filter(Boolean).map(i => [i.id, i]));
  const itemsByMaster = new Map((items || []).filter(i => i && i.masterId).map(i => [String(i.masterId).toLowerCase(), i]));
  const purchasesById = new Map((purchases || []).filter(Boolean).map(p => [p.id, p]));
  const itemSaves = [], purchaseSaves = [];
  const statusCounts = {};
  const itemIdFor = new Map();   // master id → the id of the Shopping item that really exists (or will be created)
  let categoryFolds = 0;

  // Items
  for (const v of v2Items) {
    const id = v2ItemId(v.itemId);
    const rows = rowsByItem.get(v.itemId) || [];
    const purchaseIds = rows.map(r => rowId.get(r));
    const bought = rows.length > 0;
    let target, approved = false, dismissed = false;
    if (v.status === "Approved") { target = bought ? "ordered" : "approved"; approved = true; }
    else if (v.status === "Owner selecting") target = "shortlisted";
    else if (v.status === "Skipped") { target = "researching"; dismissed = true; }
    else target = "researching";
    const category = normalizeV2Category(v.category);
    if (category !== v.category && CATEGORY_FOLD[v.category]) categoryFolds += 1;
    // The file's quantities count PACKS (units bought); a candidate counts packs, a Purchase and the item's quantity count pieces.
    const qtySum = rows.reduce((n, r) => n + (posOrNull(r.qty) || 0), 0);
    const cand = isObj(v.pick) ? buildCandidate(v.pick, v.itemId, qtySum > 0 ? qtySum : 1, generatedAt) : null;
    const existing = itemsById.get(id) || itemsByMaster.get(String(v.itemId).toLowerCase());
    itemIdFor.set(v.itemId, existing ? existing.id : id);

    if (!existing) {
      const it = emptyShoppingItem();
      Object.assign(it, {
        id, masterId: v.itemId, name: String(v.item || v.itemId).trim().slice(0, 120), category, room: String(v.room || ""),
        zone: ZONES.includes(v.zone) ? v.zone : "both", status: target,
        approvedBy: approved ? V2_APPROVER : null, approvedAt: approved ? generatedAt : null,
        qtyRule: { basis: "fixed", multiplier: 1, fixedQty: qtySum > 0 ? qtySum * packSizeOf(v) : 1 },
        candidates: cand ? [cand] : [], selectedCandidateId: cand ? cand.id : null,
        purchaseIds, userCreated: true,
        notes: dismissed ? `Skipped in the agent's master list (${generatedAt.slice(0, 10)}).` : "",
      });
      if (dismissed) it.dismissed = true;
      statusCounts[dismissed ? "skipped (hidden)" : target] = (statusCounts[dismissed ? "skipped (hidden)" : target] || 0) + 1;
      itemSaves.push({ kind: "new", item: it });
      continue;
    }

    // Existing item (a re-import): only move forward, add what's missing, never overwrite.
    const next = { ...existing };
    let changed = false;
    if (!next.masterId) { next.masterId = v.itemId; changed = true; }
    const cands = Array.isArray(next.candidates) ? next.candidates : [];
    if (cand && !cands.some(c => c && (c.id === cand.id || (c.vendor === cand.vendor && c.url && c.url === cand.url)))) {
      next.candidates = [...cands, cand]; changed = true;
      if (!next.selectedCandidateId) next.selectedCandidateId = cand.id;
    }
    const have = Array.isArray(next.purchaseIds) ? next.purchaseIds : [];
    const missing = purchaseIds.filter(p => !have.includes(p));
    if (missing.length) { next.purchaseIds = [...have, ...missing]; changed = true; }
    if (ITEM_STATUSES.indexOf(target) > ITEM_STATUSES.indexOf(next.status)) {
      next.status = target; changed = true;
      if (approved && !next.approvedBy) { next.approvedBy = V2_APPROVER; next.approvedAt = generatedAt; }
    }
    // An item that is approved or ordered must never stay hidden; a Skipped line only hides an untouched, unbought item.
    if (next.dismissed && ["approved", "ordered"].includes(target)) { next.dismissed = false; changed = true; }
    else if (dismissed && !next.dismissed && ["researching", "shortlisted"].includes(next.status) && !next.claimedBy && !bought) { next.dismissed = true; changed = true; }
    if (changed) itemSaves.push({ kind: "update", item: next });
  }

  // Seed duplicates: hide an untouched seed item whose replacement is in this file.
  for (const [seedId, masterId] of Object.entries(SEED_TO_MASTER)) {
    const s = itemsById.get(seedId);
    if (!s || s.dismissed || !v2ById.has(masterId)) continue;
    const untouched = s.status === "researching" && !(s.candidates || []).length && !s.claimedBy && !s.selectedCandidateId && !(s.purchaseIds || []).length;
    if (!untouched) continue;
    const note = `Replaced by ${masterId} in the agent v2 import (${generatedAt.slice(0, 10)}).`;
    itemSaves.push({ kind: "hide-seed", item: { ...s, dismissed: true, notes: s.notes ? `${s.notes} ${note}` : note } });
  }

  // Purchases
  let newPurchaseTotal = 0, filledQty = 0, missingQty = 0, defaultedClass = 0, badDates = 0;
  const lineNo = new Map();
  const fillById = new Map();
  for (const r of live) {
    if (!v2ById.has(r.itemId)) continue;
    const id = rowId.get(r);
    const v = v2ById.get(r.itemId);
    const packs = posOrNull(r.qty);
    const packSize = packSizeOf(v);
    const qty = packs === null ? null : packs * packSize;   // pieces
    const paid = numOrNull(r.paid);
    const existing = purchasesById.get(id);
    if (existing) {
      if (blankish(existing.qty) && qty !== null && paid !== null) {
        const fill = { kind: "fill", purchase: { ...existing, qty, unitPrice: blankish(existing.unitPrice) ? round4(paid / qty) : existing.unitPrice } };
        purchaseSaves.push(fill); fillById.set(id, fill);
        filledQty += 1;
      }
      continue;
    }
    const category = normalizeV2Category(v.category);
    const trade = CATEGORY_TO_TRADE[category] || "Other";
    const { vendor, sourceVendor } = splitStore(r.store);
    const hasOrder = !!String(r.orderNumber || "").trim();
    const n = (lineNo.get(r.orderNumber) || 0) + 1; lineNo.set(r.orderNumber, n);
    const dateOk = ISO_DATE.test(String(r.date || ""));
    if (r.date && !dateOk) badDates += 1;
    const notes = [
      String(r.notes || "").trim(),
      packSize > 1 && packs !== null ? `Quantity is in pieces: ${packs} packs of ${packSize}.` : "",
      "Amount paid includes this line's share of the order's tax, shipping and fees (allocated by the agent).",
      r.paidBy ? `${String(r.paidBy).replace(/;.*$/, "").trim()}${/no reimbursement/i.test(r.paidBy) ? "; no reimbursement expected" : ""}.` : "",
      qty === null ? "Quantity was not in the agent file — fill it in." : "",
    ].filter(Boolean).join(" ");
    const sparrow = r.sparrowReimbursable === true;
    // Without a class a purchase silently drops out of the CPA export, so a trade with no suggestion gets the fallback.
    let assetClass = suggestAssetClass(trade);
    if (!assetClass) { assetClass = V2_FALLBACK_ASSET_CLASS; defaultedClass += 1; }
    const purchase = {
      id, ...purchaseDefaults(),
      shoppingItemId: itemIdFor.get(v.itemId),
      description: String(r.description || v.item || "").trim(),
      trade, room: String(v.room || ""), vendor, sourceVendor, invoiceNo: String(r.orderNumber || ""),
      purchasedBy: V2_PURCHASED_BY, ownerPurchased: true, paymentMethod: "",
      qty, unitPrice: qty !== null && paid !== null ? round4(paid / qty) : null, totalPaid: paid,
      allowanceCategory: defaultAllowanceFor(trade, V2_PURCHASED_BY) || NOT_IN_ALLOWANCE,
      status: "Ordered", purchaseDate: dateOk ? String(r.date) : "",
      placedInServiceDate, assetClass, section: "", binderPocket: String(r.binderPocket || ""),
      subCategory: defaultSubCategory({ trade, description: r.description }, category),
      reimbursable: sparrow, reimbursedBy: sparrow ? CONTRACTOR_PURCHASER : "", reimbursementStatus: sparrow ? "pending" : "none",
      returnByDate: /amazon/i.test(vendor) ? String(settings?.vendorDefaults?.amazon?.holidayReturnBy || "") : "",
      deliveredTo: /orlando/i.test(String(r.notes || "")) ? "Other" : "",
      docType: "receipt", paymentConfirmed: true,
      orderGroupId: hasOrder ? v2OrderGroupId(r.orderNumber) : null, lineNo: hasOrder ? n : null,
      notes, userCreated: true,
    };
    purchaseSaves.push({ kind: "new", purchase });
    newPurchaseTotal += paid || 0;
    if (qty === null) missingQty += 1;
  }

  // Backfill a sub-category on purchases that already exist and have none (nothing else changes).
  let backfilled = 0;
  for (const p of purchases || []) {
    if (!p || !blankish(p.subCategory) && String(p.subCategory).trim() !== "") continue;
    const linked = p.shoppingItemId ? itemsById.get(p.shoppingItemId) : null;
    const sub = defaultSubCategory(p, linked ? linked.category : "");
    if (!sub) continue;
    const pending = fillById.get(p.id);
    if (pending) pending.purchase.subCategory = sub;   // already being written (qty fill): one write, never two racing ones
    else purchaseSaves.push({ kind: "backfill", purchase: { ...p, subCategory: sub } });
    backfilled += 1;
  }

  const kinds = (arr, k) => arr.filter(s => s.kind === k).length;

  // Cross-check the file against itself.
  if (Array.isArray(results.orders) && results.orders.length) {
    const sums = new Map();
    for (const r of live) sums.set(r.orderNumber, round2((sums.get(r.orderNumber) || 0) + (numOrNull(r.paid) || 0)));
    const off = results.orders.filter(o => o && sums.has(o.orderNumber) && Math.abs(sums.get(o.orderNumber) - Number(o.total)) > 0.011);
    if (off.length) warnings.push(`Order total doesn't match the sum of its lines for: ${off.map(o => o.orderNumber).join(", ")}.`);
  }
  if (defaultedClass) warnings.push(`${defaultedClass} new purchase${defaultedClass > 1 ? "s" : ""} (trade "Other") had no suggested asset class, so ${defaultedClass > 1 ? "they were" : "it was"} set to ${V2_FALLBACK_ASSET_CLASS} to appear in the CPA export — the CPA can change ${defaultedClass > 1 ? "them" : "it"}.`);
  if (badDates) warnings.push(`${badDates} purchase date${badDates > 1 ? "s are" : " is"} not in YYYY-MM-DD form, so ${badDates > 1 ? "they were" : "it was"} left blank — set ${badDates > 1 ? "them" : "it"} by hand.`);
  if (missingQty) warnings.push(`${missingQty} new purchase row${missingQty > 1 ? "s have" : " has"} no quantity in the file — they import with a blank quantity (a corrected file fills them in).`);

  return {
    itemSaves, purchaseSaves, warnings,
    summary: {
      newItems: kinds(itemSaves, "new"), updatedItems: kinds(itemSaves, "update"), hiddenSeed: kinds(itemSaves, "hide-seed"),
      newPurchases: kinds(purchaseSaves, "new"), newPurchaseTotal: round2(newPurchaseTotal), filledQty, backfilled,
      cancelledSkipped, missingQty, defaultedClass, badDates, categoryFolds, statusCounts,
      // First import (it adds records): offer the sub-category backfill on. Later imports leave existing purchases alone
      // unless asked, so a sub-category someone cleared on purpose is not refilled.
      backfillByDefault: kinds(itemSaves, "new") + kinds(purchaseSaves, "new") > 0,
      orders: new Set(live.filter(r => v2ById.has(r.itemId)).map(r => r.orderNumber)).size,
    },
  };
}

/**
 * The saves to actually make: everything except the sub-category backfill, which is a choice in the preview
 * (default: on only when this import adds new records).
 */
export function selectV2Saves(plan, { backfill } = {}) {
  const withBackfill = backfill === undefined ? plan.summary.backfillByDefault : !!backfill;
  const purchaseSaves = plan.purchaseSaves.filter(s => withBackfill || s.kind !== "backfill");
  return { itemSaves: plan.itemSaves, purchaseSaves, total: plan.itemSaves.length + purchaseSaves.length };
}
