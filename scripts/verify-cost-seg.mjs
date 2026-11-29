/**
 * Cost-seg: closets → 5-yr (+ one-time reclassification of saved records), editable funding source, and the
 * funding-source breakdown in the CPA CSV — no DB, no network. Run: node scripts/verify-cost-seg.mjs
 */
import assert from 'node:assert/strict';
import {
  suggestAssetClass, reclassifyPlan, ASSET_CLASS_RECLASSIFICATIONS, FUNDING_SOURCES, fundingSource, fundingSourcePatch,
  buildCostSegCsv, normalizePurchase, CONTRACTOR_PURCHASER,
} from '../src/lib/purchases-logic.js';

let passed = 0;
const section = (s) => console.log(s);
const ok = (name) => { passed += 1; console.log(`  ✓ ${name}`); };
const P = (over) => normalizePurchase({ id: `p-${Math.random().toString(36).slice(2, 7)}`, status: 'Ordered', totalPaid: 100, description: 'x', ownerPurchased: true, purchasedBy: 'Josh', reimbursable: false, ...over });

section('closets are 5-year (added after construction):');
{
  assert.equal(suggestAssetClass('Closets & Shelving'), '5-yr');
  assert.equal(suggestAssetClass('Window Treatments'), '5-yr');
  assert.equal(suggestAssetClass('Electrical'), '27.5-yr', 'fixtures stay 27.5-yr');
  assert.equal(suggestAssetClass('Plumbing'), '27.5-yr');
  ok('Closets & Shelving suggests 5-yr; other trades unchanged');
}

section('reclassifyPlan() — one-time, self-clearing update of saved closets:');
{
  const closet = P({ id: 'c1', trade: 'Closets & Shelving', assetClass: '27.5-yr' });
  const already = P({ id: 'c2', trade: 'Closets & Shelving', assetClass: '5-yr' });
  const deliberate = P({ id: 'c3', trade: 'Closets & Shelving', assetClass: '7-yr' });   // a class someone chose on purpose
  const lighting = P({ id: 'l1', trade: 'Electrical', assetClass: '27.5-yr' });
  const blank = P({ id: 'c4', trade: 'Closets & Shelving', assetClass: '' });
  const plan = reclassifyPlan([closet, already, deliberate, lighting, blank]);
  assert.deepEqual(plan.map(s => s.purchase.id), ['c1'], 'only closets still on the old default 27.5-yr');
  assert.equal(plan[0].purchase.assetClass, '5-yr');
  assert.deepEqual(Object.keys(plan[0].purchase).filter(k => JSON.stringify(plan[0].purchase[k]) !== JSON.stringify(closet[k])), ['assetClass'], 'nothing else changes');
  assert.equal(plan[0].rule.to, '5-yr');
  const after = [plan[0].purchase, already, deliberate, lighting, blank];
  assert.deepEqual(reclassifyPlan(after), [], 'once applied there is nothing left to do (the prompt goes away)');
  assert.deepEqual(reclassifyPlan([]), []);
  assert.deepEqual(reclassifyPlan(undefined), []);
  assert.ok(ASSET_CLASS_RECLASSIFICATIONS.some(r => r.trade === 'Closets & Shelving' && r.from === '27.5-yr' && r.to === '5-yr'));
  ok('moves 27.5-yr closets to 5-yr, leaves deliberate classes and other trades alone, changes only assetClass, then reports nothing');
}

section('fundingSourcePatch() — funding source is editable and always consistent:');
{
  assert.deepEqual(FUNDING_SOURCES, ['Owner direct', 'Contract (reimbursed by Sparrow)', 'Contract (paid by Sparrow)']);
  const bases = [
    P({ purchasedBy: 'Josh', reimbursable: false }),
    P({ purchasedBy: 'Kerry', reimbursable: true, reimbursedBy: CONTRACTOR_PURCHASER, reimbursementStatus: 'requested', reimbursedAmount: 10, drawNo: '3' }),
    P({ purchasedBy: CONTRACTOR_PURCHASER, ownerPurchased: false }),
  ];
  for (const b of bases) for (const target of FUNDING_SOURCES) {
    const next = { ...b, ...fundingSourcePatch(b, target) };
    assert.equal(fundingSource(next), target, `${fundingSource(b)} → ${target}`);
  }
  const k = bases[1];
  assert.equal(fundingSourcePatch(k, 'Owner direct').purchasedBy, undefined, 'an owner payer is kept (Kerry stays Kerry)');
  const toDirect = { ...k, ...fundingSourcePatch(k, 'Owner direct') };
  assert.equal(toDirect.reimbursable, false); assert.equal(toDirect.reimbursementStatus, 'none'); assert.equal(toDirect.reimbursedBy, '');
  assert.equal(toDirect.reimbursedAmount, 10); assert.equal(toDirect.drawNo, '3', 'recorded amounts/draw are history, never erased');
  const fromSparrow = { ...bases[2], ...fundingSourcePatch(bases[2], 'Owner direct') };
  assert.equal(fromSparrow.purchasedBy, 'Josh', 'switching from Sparrow to an owner needs an owner; default Josh');
  assert.equal(fromSparrow.ownerPurchased, true);
  const reimb = { ...bases[0], ...fundingSourcePatch(bases[0], 'Contract (reimbursed by Sparrow)') };
  assert.equal(reimb.reimbursable, true); assert.equal(reimb.reimbursedBy, CONTRACTOR_PURCHASER); assert.equal(reimb.reimbursementStatus, 'pending');
  const keepStatus = { ...k, ...fundingSourcePatch(k, 'Contract (reimbursed by Sparrow)') };
  assert.equal(keepStatus.reimbursementStatus, 'requested', 'an existing reimbursement status is not reset to pending');
  const toSparrow = { ...k, ...fundingSourcePatch(k, 'Contract (paid by Sparrow)') };
  assert.equal(toSparrow.purchasedBy, CONTRACTOR_PURCHASER); assert.equal(toSparrow.ownerPurchased, false);
  assert.equal(toSparrow.reimbursable, false); assert.equal(toSparrow.reimbursementStatus, 'none');
  assert.deepEqual(fundingSourcePatch(k, 'nonsense'), {});
  assert.deepEqual(fundingSourcePatch(k, k && fundingSource(k)).reimbursable, true, 'choosing the current source is harmless');
  ok('every source → every source ends up on the chosen source; owner payer and recorded amounts are kept; unknown source is a no-op');
}

section('buildCostSegCsv() — breakdown by funding source:');
{
  const base = { placedInServiceDate: '2026-12-20', assetClass: '5-yr', subCategory: 'Dinnerware', section: '', vendor: 'V', invoiceNo: '1', room: '', trade: 'Kitchen & Dining' };
  const direct = (d, n) => P({ ...base, description: d, totalPaid: n });
  const reimb = (d, n) => P({ ...base, description: d, totalPaid: n, reimbursable: true, reimbursedBy: CONTRACTOR_PURCHASER, reimbursementStatus: 'pending' });
  const paid = (d, n) => P({ ...base, description: d, totalPaid: n, purchasedBy: CONTRACTOR_PURCHASER, ownerPurchased: false });
  const { csv } = buildCostSegCsv([direct('a', 100), direct('b', 50.5), reimb('c', 20), paid('d', 300)]);
  const lines = csv.split('\n');
  const at = (re) => lines.findIndex(l => re.test(l));
  const head = at(/By funding source/);
  assert.ok(head > at(/GRAND TOTAL/), 'the breakdown follows the grand total');
  assert.ok(/already inside the (construction )?contract price/i.test(lines[head]) || /already inside the (construction )?contract price/i.test(lines[head + 1]), 'it says contract-funded items are not owner basis');
  const row = (name) => lines.find(l => l.startsWith(`"${name}"`));
  assert.match(row('Owner direct'), /"2","150.5"/);
  assert.match(row('Contract (reimbursed by Sparrow)'), /"1","20"/);
  assert.match(row('Contract (paid by Sparrow)'), /"1","300"/);
  assert.ok(at(/^"Owner direct"/) < at(/^"Contract \(reimbursed/) && at(/^"Contract \(reimbursed/) < at(/^"Contract \(paid/), 'owner direct first');
  assert.match(lines.find(l => /^"Contract-funded total/.test(l)), /"320"/);
  const only = buildCostSegCsv([direct('a', 5)]).csv;
  assert.ok(!/Contract \(paid by Sparrow\)"/.test(only.split('By funding source')[1] || ''), 'sources with no rows are left out');
  assert.equal(buildCostSegCsv([]).csv.includes('By funding source'), false, 'no rows → no breakdown');
  // the grand total is unchanged
  assert.match(lines.find(l => /^"GRAND TOTAL"/.test(l)), /"470.5"/);
  ok('Owner direct / contract-funded subtotals + contract-funded total after the grand total; grand total unchanged');
}

console.log(`\n${passed} cost-seg checks passed`);
