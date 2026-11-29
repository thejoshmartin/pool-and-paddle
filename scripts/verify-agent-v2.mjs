/**
 * Agent results v2 sync + purchase sub-categories — no DB, no network. Run: node scripts/verify-agent-v2.mjs
 * Covers src/lib/agent-v2-logic.js (pure) and the sub-category additions to src/lib/purchases-logic.js.
 */
import assert from 'node:assert/strict';
import * as V2 from '../src/lib/agent-v2-logic.js';
import * as SH from '../src/lib/shopping-logic.js';
import * as RL from '../src/lib/receipt-logic.js';
import { PURCHASE_TRADES, buildCostSegCsv, defaultSubCategory, normalizePurchase } from '../src/lib/purchases-logic.js';

let passed = 0;
const section = (s) => console.log(s);
const ok = (name) => { passed += 1; console.log(`  ✓ ${name}`); };
const settings = SH.DEFAULT_SHOPPING_SETTINGS;
const seed = JSON.parse((await import('node:fs')).readFileSync(new URL('../src/shopping-seed.json', import.meta.url), 'utf8')).items;

const pick = (vendor, unitPrice, extra = {}) => ({ brand: 'B', product: 'Prod', vendor, url: `https://x.test/${vendor}`, unitPrice, packSize: 1, rating: '4.5', ratingCount: '1.9K', ...extra });
const item = (itemId, category, status, purchased, p = null, extra = {}) => ({ itemId, category, item: `Item ${itemId}`, zone: 'indoor', room: 'Kitchen', qty: null, status, landedTotal: 0, pick: p, purchased, ...extra });
const row = (itemId, orderNumber, store, paid, extra = {}) => ({ date: '2026-11-27', itemId, description: `Item ${itemId}`, store, orderNumber, qty: '1', paid, sparrowReimbursable: false, binderPocket: null, notes: '', cancelled: false, paidBy: 'Owner (Josh and Kerry); no reimbursement expected', ...extra });
const fixture = () => ({
  schema: 'pp-shopping-results/v2', generatedAt: '2026-11-28T20:17:55Z', propertyId: 'pp',
  items: [
    item('KT-21', 'Kitchen Tools', 'Approved', true, pick('Minoan', 82.82)),
    item('SA-03', 'Small Appliances', 'Approved', true, pick('Amazon', 50)),
    item('GR-12', 'Beach & Outdoor Gear', 'Approved', true, pick('CoolCabanas', 154)),
    item('CL-05', 'Cleaning & Laundry', 'Approved', false, pick('Amazon', 20)),
    item('SA-05', 'Small Appliances', 'Skipped', false),
    item('DW-01', 'Dinnerware', 'Owner selecting', false),
    item('SA-01', 'Small Appliances', 'To decide', false),
    item('FN-01', 'Bedrooms & Furniture', 'Approved', false, pick('Amazon', 300)),
    item('PF-01', 'Pool Furniture', 'To decide', false),
  ],
  purchases: [
    row('KT-21', 'M1', 'Minoan', 82.82, { qty: null }),
    row('SA-03', 'A1', 'Amazon', 100, { qty: '2' }),
    row('GR-12', 'C1', 'CoolCabanas', 308, { qty: '2', notes: 'Black Friday bundle; shipped to the Orlando home.' }),
    row('CL-05', 'A2', 'Amazon', 0, { cancelled: true }),
  ],
  orders: [],
});
const plan0 = (over = {}) => V2.buildV2Plan({ results: fixture(), items: [], purchases: [], settings, user: 'JM', ...over });
const byId = (saves, id) => saves.map(s => s.item || s.purchase).find(x => x.id === id);

section('validateResultsV2():');
{
  assert.equal(V2.validateResultsV2(fixture(), 'pp').ok, true);
  assert.equal(V2.isResultsV2(fixture()), true);
  assert.equal(V2.isResultsV2({ schema: 'pp-shopping-results/v1' }), false);
  assert.equal(V2.isResultsV2({ schema: 'pp-shopping-results/v2.1' }), true);
  assert.match(V2.validateResultsV2({ ...fixture(), propertyId: 'other' }, 'pp').error, /other/);
  assert.equal(V2.validateResultsV2({ ...fixture(), items: undefined }, 'pp').ok, false);
  assert.equal(V2.validateResultsV2({ ...fixture(), purchases: 'x' }, 'pp').ok, false);
  assert.equal(V2.validateResultsV2({ ...fixture(), generatedAt: '' }, 'pp').ok, false);
  ok('accepts v2 for this property; rejects other property / missing arrays / no generatedAt; v1 is not v2');
}

section('ids and categories:');
{
  assert.equal(V2.v2ItemId('KT-03L'), 'sh-v2-kt-03l');
  assert.equal(V2.v2ItemId('KT-03L'), V2.v2ItemId('kt-03l'));
  const pid = V2.v2PurchaseId('111-9298801-5518603', 'SA-03');
  assert.equal(pid, V2.v2PurchaseId('111-9298801-5518603', 'SA-03'));
  assert.notEqual(pid, V2.v2PurchaseId('111-9298801-5518603', 'SA-04'));
  assert.match(pid, /^pur-v2-[a-z0-9-]+$/);
  assert.equal(V2.normalizeV2Category('Kitchen Tools'), 'Kitchen Tools & Utensils');
  assert.equal(V2.normalizeV2Category('Bath'), 'Bath');
  assert.equal(V2.normalizeV2Category('Nonsense'), 'Other');
  for (const c of ['Beach & Outdoor Gear', 'Bedrooms & Furniture', 'Pool Furniture']) {
    assert.ok(SH.SHOPPING_CATEGORIES.includes(c), `${c} is a Shopping category`);
    assert.equal(SH.CATEGORY_TO_TRADE[c], 'Furniture / FF&E');
    assert.ok(PURCHASE_TRADES.includes(SH.CATEGORY_TO_TRADE[c]));
  }
  ok('deterministic ids; "Kitchen Tools" folds into Kitchen Tools & Utensils; three categories added with a valid trade');
}

section('buildV2Plan() — items:');
{
  const p = plan0();
  const ids = p.itemSaves.map(s => s.item.id).sort();
  assert.equal(ids.length, 9);
  const ky = byId(p.itemSaves, 'sh-v2-kt-21');
  assert.equal(ky.status, 'ordered'); assert.equal(ky.approvedBy, 'JM'); assert.equal(ky.approvedAt, '2026-11-28T20:17:55Z');
  assert.equal(ky.masterId, 'KT-21'); assert.equal(ky.category, 'Kitchen Tools & Utensils'); assert.equal(ky.userCreated, true);
  assert.equal(ky.candidates.length, 1); assert.equal(ky.selectedCandidateId, ky.candidates[0].id);
  assert.equal(ky.candidates[0].vendor, 'Minoan'); assert.equal(ky.candidates[0].vendorType, 'minoan'); assert.equal(ky.candidates[0].source, 'agent');
  assert.deepEqual(ky.purchaseIds, [V2.v2PurchaseId('M1', 'KT-21')]);
  assert.equal(byId(p.itemSaves, 'sh-v2-sa-03').candidates[0].vendorType, 'amazon');
  assert.equal(byId(p.itemSaves, 'sh-v2-cl-05').status, 'approved');           // approved but not bought (its only purchase row was cancelled)
  assert.deepEqual(byId(p.itemSaves, 'sh-v2-cl-05').purchaseIds, []);
  assert.equal(byId(p.itemSaves, 'sh-v2-cl-05').approvedBy, 'JM');
  assert.equal(byId(p.itemSaves, 'sh-v2-dw-01').status, 'shortlisted');
  assert.equal(byId(p.itemSaves, 'sh-v2-sa-01').status, 'researching');
  assert.equal(byId(p.itemSaves, 'sh-v2-sa-01').approvedBy, null);
  const sk = byId(p.itemSaves, 'sh-v2-sa-05');
  assert.equal(sk.dismissed, true); assert.equal(sk.status, 'researching'); assert.match(sk.notes, /Skipped/);
  assert.equal(byId(p.itemSaves, 'sh-v2-gr-12').category, 'Beach & Outdoor Gear');
  assert.equal(byId(p.itemSaves, 'sh-v2-pf-01').category, 'Pool Furniture');
  for (const s of p.itemSaves) assert.equal(SH.sanitizeShoppingItem(s.item, {}).ok, true, `${s.item.id} must pass the server sanitizer`);
  ok('statuses map (ordered/approved/shortlisted/researching/dismissed), JM approval, pick → selected candidate, ids pass the sanitizer');
}

section('buildV2Plan() — purchases:');
{
  const p = plan0();
  assert.equal(p.purchaseSaves.length, 3, 'cancelled row is skipped');
  assert.equal(p.summary.cancelledSkipped, 1);
  const m = byId(p.purchaseSaves, V2.v2PurchaseId('M1', 'KT-21'));
  assert.equal(m.invoiceNo, 'M1'); assert.equal(m.vendor, 'Minoan'); assert.equal(m.totalPaid, 82.82);
  assert.equal(m.qty, null); assert.equal(m.unitPrice, null);
  assert.equal(m.reimbursable, false); assert.equal(m.reimbursementStatus, 'none'); assert.equal(m.reimbursedBy, '');
  assert.equal(normalizePurchase(m).reimbursable, false, 'normalizePurchase must not re-default Minoan to reimbursable');
  assert.equal(m.ownerPurchased, true); assert.equal(m.purchasedBy, 'Josh');
  assert.equal(m.status, 'Ordered'); assert.equal(m.purchaseDate, '2026-11-27');
  assert.equal(m.trade, 'Kitchen & Dining'); assert.equal(m.assetClass, '5-yr');
  assert.equal(m.placedInServiceDate, '2026-12-20'); assert.equal(m.section, ''); assert.equal(m.binderPocket, '');
  assert.equal(m.subCategory, 'Kitchen Tools & Utensils');
  assert.equal(m.shoppingItemId, 'sh-v2-kt-21');
  assert.equal(m.docType, 'receipt'); assert.equal(m.paymentConfirmed, true);
  assert.match(m.notes, /tax, shipping and fees/i);
  const a = byId(p.purchaseSaves, V2.v2PurchaseId('A1', 'SA-03'));
  assert.equal(a.qty, 2); assert.equal(a.unitPrice, 50); assert.equal(a.totalPaid, 100);
  assert.equal(a.returnByDate, settings.vendorDefaults.amazon.holidayReturnBy);
  assert.equal(a.assetClass, '5-yr'); assert.equal(a.trade, 'Small Appliances');
  const c = byId(p.purchaseSaves, V2.v2PurchaseId('C1', 'GR-12'));
  assert.equal(c.trade, 'Furniture / FF&E'); assert.equal(c.subCategory, 'Beach & Outdoor Gear'); assert.equal(c.deliveredTo, 'Other');
  assert.equal(a.deliveredTo, '');
  assert.equal(a.orderGroupId, 'og-v2-a1'); assert.equal(a.lineNo, 1);
  assert.equal(p.summary.newPurchases, 3); assert.equal(p.summary.newPurchaseTotal, 490.82);
  ok('Minoan is owner-paid/not reimbursable, asset class suggested, in service 2026-12-20, section + binder blank, sub-category = Shopping category');
}

section('buildV2Plan() — every purchase can reach the CPA export:');
{
  const r = fixture();
  r.items.push(item('SF-01', 'Safety & First Aid', 'Approved', true, pick('Amazon', 20)), item('OT-02', 'Other', 'Approved', true, pick('Amazon', 20)));
  r.purchases.push(row('SF-01', 'A3', 'Amazon', 143.81), row('OT-02', 'A3', 'Amazon', 106.17));
  const p = V2.buildV2Plan({ results: r, items: [], purchases: [], settings });
  const sf = byId(p.purchaseSaves, V2.v2PurchaseId('A3', 'SF-01'));
  assert.equal(sf.trade, 'Other');
  assert.equal(sf.assetClass, '5-yr', 'a trade with no suggestion still gets a class so it appears in the CPA export');
  assert.equal(sf.section, '');
  assert.equal(byId(p.purchaseSaves, V2.v2PurchaseId('A3', 'OT-02')).assetClass, '5-yr');
  assert.equal(p.summary.defaultedClass, 2);
  assert.ok(p.warnings.some(w => /5-yr/.test(w) && /2 /.test(w)), 'the preview says how many were defaulted');
  for (const s of p.purchaseSaves.filter(x => x.kind === 'new')) assert.ok(s.purchase.assetClass && s.purchase.placedInServiceDate, `${s.purchase.id} is CPA-exportable`);
  assert.equal(plan0().summary.defaultedClass, 0);
  ok('trades with no suggested class fall back to 5-yr (flagged in the preview); every new purchase has class + in-service date');
}

section('buildV2Plan() — re-import is safe:');
{
  const first = plan0();
  const items = first.itemSaves.map(s => s.item);
  const purchases = first.purchaseSaves.map(s => s.purchase);
  const again = plan0({ items, purchases });
  assert.equal(again.itemSaves.length, 0, 'no item changes on a second run');
  assert.equal(again.purchaseSaves.length, 0, 'no purchase changes on a second run');
  assert.equal(again.summary.newPurchases, 0);
  // a human edited a purchase after the first import: it is never overwritten
  const edited = purchases.map(x => (x.invoiceNo === 'A1' ? { ...x, binderPocket: '3', notes: 'mine', section: '1245', placedInServiceDate: '2027-01-05', assetClass: '7-yr' } : x));
  const third = plan0({ items, purchases: edited });
  assert.equal(third.purchaseSaves.length, 0);
  // an item a person moved on (received) is never moved back
  const moved = items.map(i => (i.id === 'sh-v2-sa-03' ? { ...i, status: 'received' } : i));
  assert.equal(plan0({ items: moved, purchases }).itemSaves.length, 0);
  ok('second run changes nothing; edited purchases and later statuses are left alone');
}

section('buildV2Plan() — a corrected file fills the blank quantities:');
{
  const first = plan0();
  const items = first.itemSaves.map(s => s.item);
  const purchases = first.purchaseSaves.map(s => s.purchase);
  const fixed = fixture();
  fixed.purchases[0].qty = '4';                       // KT-21 was null
  fixed.purchases[1].qty = '9';                       // SA-03 already has qty 2 — must not change
  const p = V2.buildV2Plan({ results: fixed, items, purchases, settings, user: 'JM' });
  assert.equal(p.purchaseSaves.length, 1);
  assert.equal(p.purchaseSaves[0].kind, 'fill');
  assert.equal(p.purchaseSaves[0].purchase.qty, 4);
  assert.equal(p.purchaseSaves[0].purchase.unitPrice, 20.705);
  assert.equal(p.purchaseSaves[0].purchase.totalPaid, 82.82);
  assert.equal(p.itemSaves.length, 0);
  ok('only blank quantities are filled (unit price = paid ÷ qty); known quantities never change');
}

section('buildV2Plan() — seed duplicates and sub-category backfill:');
{
  const seedItems = seed.map(s => ({ ...SH.emptyShoppingItem(), ...s }));
  const withCand = seedItems.map(s => (s.id === 'sh-seed-drip-coffee-maker' ? { ...s, candidates: [{ id: 'c1' }] } : s));
  const p = plan0({ items: withCand });
  const hidden = p.itemSaves.filter(s => s.kind === 'hide-seed').map(s => s.item.id);
  assert.ok(hidden.includes('sh-seed-electric-griddle'), 'griddle seed maps to SA-05, present in the file');
  assert.ok(hidden.includes('sh-seed-dinner-plates-indoor'), 'dinner plates (indoor) → DW-01');
  assert.ok(!hidden.includes('sh-seed-drip-coffee-maker'), 'a seed item with candidates is never hidden');
  assert.ok(!hidden.includes('sh-seed-toaster'), 'SA-04 is not in this file, so the toaster seed stays');
  const g = byId(p.itemSaves, 'sh-seed-electric-griddle');
  assert.equal(g.dismissed, true); assert.match(g.notes, /SA-05/);
  assert.equal(SH.sanitizeShoppingItem(g, {}).ok, true);
  const claimed = withCand.map(s => (s.id === 'sh-seed-electric-griddle' ? { ...s, claimedBy: 'KM' } : s));
  assert.ok(!plan0({ items: claimed }).itemSaves.some(s => s.item.id === 'sh-seed-electric-griddle'), 'claimed seed item is kept');
  // all 42 seed ids map to a real seed item
  const seedIds = new Set(seed.map(s => s.id));
  for (const k of Object.keys(V2.SEED_TO_MASTER)) assert.ok(seedIds.has(k), `${k} is a real seed id`);
  assert.equal(Object.keys(V2.SEED_TO_MASTER).length, seed.length);

  const closetItem = { ...SH.emptyShoppingItem(), id: 'sh-closet', category: 'Other', name: 'Closet' };
  const existing = [
    { ...normalizePurchase({ id: 'pur-1', trade: 'Closets & Shelving', description: 'Closet system', shoppingItemId: 'sh-closet', totalPaid: 100 }) },
    { ...normalizePurchase({ id: 'pur-2', trade: 'Electrical', description: 'Pendant', totalPaid: 100 }) },
    { ...normalizePurchase({ id: 'pur-3', trade: 'Furniture / FF&E', description: 'Dunphy Upholstered Platform Bed', totalPaid: 100 }) },
    { ...normalizePurchase({ id: 'pur-4', trade: 'Plumbing', description: 'Sink', totalPaid: 100, subCategory: 'My own' }) },
  ];
  const q = plan0({ items: [closetItem], purchases: existing });
  const bf = Object.fromEntries(q.purchaseSaves.filter(s => s.kind === 'backfill').map(s => [s.purchase.id, s.purchase.subCategory]));
  assert.deepEqual(bf, { 'pur-1': 'Closets & Shelving', 'pur-2': 'Lighting', 'pur-3': 'Bedrooms & Furniture' });
  assert.equal(q.summary.backfilled, 3);
  const untouched = q.purchaseSaves.find(s => s.purchase.id === 'pur-1').purchase;
  assert.equal(untouched.totalPaid, 100); assert.equal(untouched.assetClass, existing[0].assetClass);
  ok('safe seed duplicates are hidden (never ones with candidates/claims); existing purchases get a sub-category without any other change');
}

section('defaultSubCategory():');
{
  assert.equal(defaultSubCategory({ trade: 'Closets & Shelving' }, 'Other'), 'Closets & Shelving');
  assert.equal(defaultSubCategory({ trade: 'Kitchen & Dining' }, 'Dinnerware'), 'Dinnerware');
  assert.equal(defaultSubCategory({ trade: 'Electrical', description: 'Pendant' }), 'Lighting');
  assert.equal(defaultSubCategory({ trade: 'Plumbing' }), 'Plumbing Fixtures');
  assert.equal(defaultSubCategory({ trade: 'Furniture / FF&E', description: 'King Size Velvet Platform Bed' }), 'Bedrooms & Furniture');
  assert.equal(defaultSubCategory({ trade: 'Furniture / FF&E', description: 'Mattress - Bunk Room' }), 'Bedrooms & Furniture');
  assert.equal(defaultSubCategory({ trade: 'Furniture / FF&E', description: 'Sofa' }), 'Furniture');
  assert.equal(defaultSubCategory({ trade: 'Window Treatments' }), 'Window Treatments');
  assert.equal(defaultSubCategory({ trade: '' }), '');
  assert.equal(defaultSubCategory({ trade: 'Paint' }), 'Paint');
  ok('linked Shopping category wins unless it is "Other"; otherwise a trade-based default');
}

section('buildCostSegCsv() — sub-categories roll up to the asset class:');
{
  const base = { status: 'Ordered', placedInServiceDate: '2026-12-20', section: '', ownerPurchased: true, purchasedBy: 'Josh', vendor: 'V', invoiceNo: '1', room: '', trade: 'Kitchen & Dining' };
  const { csv, count } = buildCostSegCsv([
    { ...base, assetClass: '5-yr', subCategory: 'Flatware', description: 'Forks', totalPaid: 100 },
    { ...base, assetClass: '5-yr', subCategory: 'Dinnerware', description: 'Plates', totalPaid: 200 },
    { ...base, assetClass: '5-yr', subCategory: 'Dinnerware', description: 'Bowls', totalPaid: 50 },
    { ...base, assetClass: '5-yr', subCategory: '', description: 'Misc', totalPaid: 5 },
    { ...base, assetClass: '15-yr', subCategory: 'Pool Furniture', description: 'Chaise', totalPaid: 1000 },
  ]);
  assert.equal(count, 5);
  const lines = csv.split('\n');
  assert.ok(/Sub-category/.test(lines[2]), 'header has a Sub-category column');
  const at = (re) => lines.findIndex(l => re.test(l));
  assert.ok(at(/Dinnerware subtotal/) > at(/"Bowls"/), 'sub-category subtotal follows its rows');
  assert.ok(at(/5-yr subtotal/) > at(/Flatware subtotal/), 'class subtotal follows its sub-category subtotals');
  assert.match(lines[at(/Dinnerware subtotal/)], /250/);
  assert.match(lines[at(/Flatware subtotal/)], /100/);
  assert.match(lines[at(/Uncategorized subtotal/)], /5/);
  assert.match(lines[at(/5-yr subtotal/)], /355/);
  assert.match(lines[at(/15-yr subtotal/)], /1000/);
  assert.match(lines[at(/GRAND TOTAL/)], /1355/);
  assert.ok(at(/Dinnerware subtotal/) < at(/Flatware subtotal/), 'sub-categories alphabetical, Uncategorized last');
  assert.ok(at(/Flatware subtotal/) < at(/Uncategorized subtotal/));
  ok('rows → sub-category subtotal → asset-class subtotal → grand total; class totals unchanged');
}

section('review fix — the file counts PACKS; purchases record PIECES:');
{
  const r = fixture();
  r.items.push(item('FW-01', 'Flatware', 'Approved', true, pick('Amazon', 79.99, { packSize: 12 })));
  r.purchases.push(row('FW-01', 'A9', 'Amazon', 339.12, { qty: '4' }));
  const p = V2.buildV2Plan({ results: r, items: [], purchases: [], settings });
  const pur = byId(p.purchaseSaves, V2.v2PurchaseId('A9', 'FW-01'));
  assert.equal(pur.qty, 48, '4 packs of 12 = 48 pieces (the app counts forks, not packs, for meals-covered)');
  assert.equal(pur.unitPrice, 7.065);
  assert.ok(Math.abs(pur.qty * pur.unitPrice - pur.totalPaid) < 0.005, 'qty × unit price still equals what was paid');
  assert.match(pur.notes, /4 packs of 12/);
  const it = byId(p.itemSaves, 'sh-v2-fw-01');
  assert.equal(it.candidates[0].qtyToBuy, 4, 'the candidate counts packs');
  assert.equal(it.candidates[0].packSize, 12);
  assert.equal(it.candidates[0].unitPrice, 79.99);
  assert.equal(it.qtyRule.fixedQty, 48);
  assert.equal(SH.landedTotal(it.candidates[0], settings) > 319.96, true, 'landed total is per-pack price × packs, not × pieces');
  assert.ok(SH.merchandise(it.candidates[0]) < 330, 'not 12× too high');
  // a corrected file filling a blank quantity converts the same way
  const blank = V2.buildV2Plan({ results: { ...r, purchases: r.purchases.map(x => (x.itemId === 'FW-01' ? { ...x, qty: null } : x)) }, items: [], purchases: [], settings });
  const stored = blank.purchaseSaves.map(x => x.purchase);
  const filled = V2.buildV2Plan({ results: r, items: blank.itemSaves.map(x => x.item), purchases: stored, settings });
  const f = filled.purchaseSaves.find(x => x.kind === 'fill').purchase;
  assert.equal(f.qty, 48); assert.equal(f.unitPrice, 7.065);
  // pack size 1 is unchanged
  assert.equal(byId(plan0().purchaseSaves, V2.v2PurchaseId('A1', 'SA-03')).qty, 2);
  ok('qty = packs × pack size, unit price = paid ÷ pieces; candidate keeps packs; a corrected file converts the same way');
}

section('review fix — fill/backfill write ONLY the changed fields:');
{
  const raw = { id: 'pur-old', trade: 'Electrical', description: 'Pendant', vendor: 'Minoan', ownerPurchased: true, totalPaid: 10 };   // pre-Phase-1: no reimbursable field
  const p = plan0({ purchases: [raw] });
  const bf = p.purchaseSaves.find(x => x.kind === 'backfill').purchase;
  assert.deepEqual(bf, { ...raw, subCategory: 'Lighting' }, 'backfill must not add defaults (e.g. the legacy Minoan reimbursable default)');
  assert.equal('reimbursable' in bf, false);
  const first = plan0();
  const rows = first.purchaseSaves.map(x => x.purchase);
  const old = rows.map(x => (x.invoiceNo === 'M1' ? { ...x, qty: null, unitPrice: null } : x));
  delete old.find(x => x.invoiceNo === 'M1').notes;
  const fixed = fixture(); fixed.purchases[0].qty = '4';
  const f = V2.buildV2Plan({ results: fixed, items: first.itemSaves.map(x => x.item), purchases: old, settings }).purchaseSaves.find(x => x.kind === 'fill').purchase;
  const before = old.find(x => x.invoiceNo === 'M1');
  assert.deepEqual(Object.keys(f).filter(k => JSON.stringify(f[k]) !== JSON.stringify(before[k])).sort(), ['qty', 'unitPrice']);
  ok('a backfill changes only subCategory and a fill only qty + unitPrice');
}

section('review fix — the backfill is opt-in after the first import:');
{
  const first = plan0();
  assert.equal(first.summary.backfillByDefault, true, 'a first import (new items/purchases) offers the backfill on by default');
  const items = first.itemSaves.map(x => x.item), purchases = first.purchaseSaves.map(x => x.purchase);
  const blank = { ...normalizePurchase({ id: 'pur-blank', trade: 'Electrical', description: 'Pendant', totalPaid: 1 }) };
  const again = plan0({ items, purchases: [...purchases, blank] });
  assert.equal(again.summary.backfilled, 1);
  assert.equal(again.summary.backfillByDefault, false, 'a later import does not re-fill a cleared sub-category unless asked');
  const withIt = V2.selectV2Saves(again, { backfill: true });
  const without = V2.selectV2Saves(again, { backfill: false });
  assert.equal(withIt.purchaseSaves.length, 1); assert.equal(withIt.total, 1);
  assert.equal(without.purchaseSaves.length, 0); assert.equal(without.total, 0);
  const firstWithout = V2.selectV2Saves(plan0({ purchases: [blank] }), { backfill: false });
  assert.ok(firstWithout.purchaseSaves.every(x => x.kind !== 'backfill'));
  assert.equal(firstWithout.itemSaves.length, plan0().itemSaves.length);
  ok('selectV2Saves(plan, { backfill }) filters the backfill; default is on only when the import adds new records');
}

section('review fix — an existing item under another id keeps a valid link:');
{
  const custom = { ...SH.emptyShoppingItem(), id: 'sh-custom-1', masterId: 'KT-21', name: 'Dish rack', category: 'Kitchen Tools & Utensils', status: 'researching', userCreated: true };
  const p = plan0({ items: [custom] });
  const pur = byId(p.purchaseSaves, V2.v2PurchaseId('M1', 'KT-21'));
  assert.equal(pur.shoppingItemId, 'sh-custom-1', 'purchase points at the item that exists, not a new sh-v2 id');
  assert.ok(!p.itemSaves.some(s => s.item.id === 'sh-v2-kt-21'), 'no duplicate item is created');
  const upd = byId(p.itemSaves, 'sh-custom-1');
  assert.ok(upd.purchaseIds.includes(pur.id));
  assert.equal(upd.status, 'ordered');
  const dismissed = { ...custom, dismissed: true };
  const q = plan0({ items: [dismissed] });
  assert.equal(byId(q.itemSaves, 'sh-custom-1').dismissed, false, 'an approved/ordered item is never left hidden');
  assert.equal(SH.sanitizeShoppingItem(byId(q.itemSaves, 'sh-custom-1'), {}).ok, true);
  ok('purchases link to the existing item id; a dismissed item that is now ordered/approved is unhidden');
}

section('review fix — two rows for the same order + item both import:');
{
  const r = fixture();
  r.purchases.push(row('SA-03', 'A1', 'Amazon', 40, { qty: '1', date: '2026-11-28' }));   // a second shipment, same order, same item
  const p = V2.buildV2Plan({ results: r, items: [], purchases: [], settings });
  const ids = p.purchaseSaves.map(x => x.purchase.id);
  assert.equal(new Set(ids).size, ids.length, 'no two purchases share an id');
  assert.equal(p.summary.newPurchases, 4);
  assert.equal(p.summary.newPurchaseTotal, 530.82);
  assert.ok(p.warnings.some(w => /same order and item/i.test(w)));
  assert.equal(byId(p.itemSaves, 'sh-v2-sa-03').purchaseIds.length, 2);
  assert.equal(byId(p.itemSaves, 'sh-v2-sa-03').candidates[0].qtyToBuy, 3);
  const again = V2.buildV2Plan({ results: r, items: p.itemSaves.map(x => x.item), purchases: p.purchaseSaves.map(x => x.purchase), settings });
  assert.equal(again.itemSaves.length + again.purchaseSaves.length, 0, 'still idempotent');
  assert.equal(V2.buildV2Plan({ results: fixture(), items: [], purchases: [], settings }).warnings.some(w => /same order and item/i.test(w)), false);
  const noOrder = fixture(); noOrder.purchases[1].orderNumber = '';
  const w = V2.buildV2Plan({ results: noOrder, items: [], purchases: [], settings });
  assert.ok(w.warnings.some(x => /no order number/i.test(x)));
  assert.equal(byId(w.purchaseSaves, V2.v2PurchaseId('', 'SA-03')).orderGroupId, null);
  ok('colliding ids get a stable suffix (nothing is overwritten, still idempotent) and the preview warns');
}

section('review fix — dates must be ISO:');
{
  const r = fixture();
  r.purchases[0].date = 'Nov 28';
  r.purchases[1].date = '2026-11-28';
  const p = V2.buildV2Plan({ results: r, items: [], purchases: [], settings });
  assert.equal(byId(p.purchaseSaves, V2.v2PurchaseId('M1', 'KT-21')).purchaseDate, '');
  assert.equal(byId(p.purchaseSaves, V2.v2PurchaseId('A1', 'SA-03')).purchaseDate, '2026-11-28');
  assert.ok(p.warnings.some(w => /date/i.test(w) && /1 /.test(w)));
  ok('a non-ISO purchase date is left blank (and flagged) instead of stored');
}

section('review fix — new purchases from other paths get a sub-category too:');
{
  const it = { ...SH.emptyShoppingItem(), id: 'sh-x', name: 'Dinner forks', category: 'Flatware' };
  const cand = { ...SH.emptyCandidate(), vendor: 'Amazon', unitPrice: 10, qtyToBuy: 1 };
  assert.equal(SH.buildPurchaseFromShopping(it, cand, settings).subCategory, 'Flatware');
  assert.equal(SH.buildPurchaseFromShopping({ ...it, category: 'Other' }, cand, settings).subCategory, 'Other', 'catch-all falls back to the trade');
  const rec = { id: 'ri-1', status: 'extracted', receipt: { pathname: 'receipts/pp/inbox/ri-1/a.pdf', name: 'a.pdf', contentType: 'application/pdf' },
    extraction: { docType: 'receipt', vendor: 'Amazon', orderNo: '1', paidDate: '2026-11-27', tax: 0, shipping: 0, fees: 0, discounts: 0,
      lines: [{ lineNo: 1, description: 'Forks', qty: 2, unitPrice: 5, lineTotal: 10, suggestedTrade: 'Kitchen & Dining', suggestedCategory: 'Flatware', decision: 'accept', matchItemId: null }] } };
  const [pur] = RL.buildPurchasesFromInbox({ record: rec, order: { purchasedBy: 'Josh', paymentMethod: 'Credit Card' }, shoppingItems: [], settings, propertyInServiceDate: '' });
  assert.equal(pur.subCategory, 'Flatware');
  ok('Mark purchased and Receipt Inbox filing set subCategory from the Shopping category (else the trade default)');
}

console.log(`\n${passed} agent-v2 checks passed`);
