// Zero-dependency test runner. Loads decode.js + mappers.js in a sandbox with a
// `window` shim and checks the decoder, the field mappers, and the schema-drift
// invariants (#5). All fixtures are synthetic. Run: node test/run.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function loadWindow(files) {
  const sandbox = { window: {}, TextDecoder, DataView, BigInt, Math, Date, Number, Array, Object, JSON, Uint8Array, ArrayBuffer, console };
  vm.createContext(sandbox);
  for (const f of files) vm.runInContext(fs.readFileSync(f, 'utf8'), sandbox, { filename: f });
  return sandbox.window;
}

const root = path.join(__dirname, '..', 'extension', 'src');
const win = loadWindow([path.join(root, 'decode.js'), path.join(root, 'cash-types.js'), path.join(root, 'mappers.js')]);
const DEC = win.__XTB_DECODE;
const MAP = win.__XTB_MAP;

let pass = 0;
const fails = [];
const ok = (cond, msg) => (cond ? pass++ : fails.push(msg));
const eq = (a, b, msg) => ok(a === b, `${msg} (got ${a}, want ${b})`);
const near = (a, b, msg, tol) => ok(Math.abs(a - b) <= (tol || 0.001), `${msg} (got ${a}, want ${b})`);

// ---- protobuf/grpc-web encoders (test fixtures) -------------------------
function varint(n) {
  let bi = BigInt(n);
  if (bi < 0n) bi += 1n << 64n; // two's complement, like real protobuf
  const out = [];
  do {
    let b = Number(bi & 0x7fn);
    bi >>= 7n;
    if (bi > 0n) b |= 0x80;
    out.push(b);
  } while (bi > 0n);
  return out;
}
const tag = (field, wire) => varint((BigInt(field) << 3n) | BigInt(wire));
const vfield = (field, n) => [...tag(field, 0), ...varint(n)];
const lenDelim = (field, bytes) => [...tag(field, 2), ...varint(bytes.length), ...bytes];
const strField = (field, s) => lenDelim(field, [...Buffer.from(s, 'utf8')]);
const cat = (...parts) => [].concat(...parts);
function grpcFrame(bytes) {
  const len = bytes.length;
  return Uint8Array.from([0, (len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255, ...bytes]);
}

// ---- decoder + signed/decimal -------------------------------------------
{
  const m = cat(vfield(1, 300), vfield(2, -2434), strField(3, 'TEST.DE'), lenDelim(4, cat(vfield(1, 7845), vfield(2, 4))));
  const d = DEC.dataFrames(grpcFrame(m)).map((f) => DEC.decode(f.payload))[0];
  eq(d.f1, 300, 'decode positive varint');
  eq(d.f3, 'TEST.DE', 'decode string');
  near(MAP.money(d.f2), -24.34, 'signed money handles negative varint');
  near(MAP.decimal(d.f4), 0.7845, 'decimal {unscaled,scale}');
}

// ---- positions: lots sum to aggregate, no false warnings ----------------
// Synthetic: 10 units, value 10000, cost 8000, so P/L 2000. Two lots (4 + 6).
const posGroup = {
  f2: {
    f1: { f1: { f1: 99001, f2: 'TEST.US', f3: 'Test Instrument', f4: 'TEST.US, Test Inc', f5: 'logo', f8: 'PLN' } },
    f2: [
      { f2: { f1: 120000, f2: 25.0, f5: 600000 }, f3: { f1: { f1: 40000, f2: 4 }, f10: 1700000000000 } },
      { f2: { f1: 80000, f2: 25.0, f5: 400000 }, f3: { f1: { f1: 60000, f2: 4 }, f10: 1700000100000 } },
    ],
    f3: { f1: { f1: 100000, f2: 4 }, f2: 1000000, f3: 200000, f4: 25.0, f5: 100.0, f7: 0, f8: 800000 },
  },
};
{
  MAP.resetWarnings();
  const rows = MAP.mapPositions([{ f2: [posGroup] }]);
  eq(rows.length, 1, 'one position');
  const r = rows[0];
  eq(r.symbol, 'TEST.US', 'position symbol');
  near(r.volume, 10.0, 'position volume');
  near(r.marketValue, 10000.0, 'position marketValue');
  near(r.cost, 8000.0, 'position cost');
  near(r.netPL, 2000.0, 'position netPL');
  eq(r.lots.length, 2, 'two lots');
  near(r.lots[0].volume + r.lots[1].volume, r.volume, 'lots sum to volume');
  near(r.lots[0].netPL + r.lots[1].netPL, r.netPL, 'lots sum to netPL', 0.02);
  ok(!!r.lots[0].openTime, 'lot has open time');
  eq(MAP.getWarnings().length, 0, 'no warnings for consistent data');
}

// ---- #5 schema drift: broken P/L invariant raises a warning -------------
{
  const bad = JSON.parse(JSON.stringify(posGroup));
  bad.f2.f3.f3 = 999999; // netPL no longer equals value - cost
  MAP.resetWarnings();
  MAP.mapPositions([{ f2: [bad] }]);
  ok(MAP.getWarnings().some((w) => /P\/L/.test(w)), 'warns when P/L != value - cost');
}

// ---- balance invariant ---------------------------------------------------
{
  MAP.resetWarnings();
  const b = MAP.mapBalance([{ f1: 1000000, f2: 200000, f3: 990000, f4: 10000, f6: 'PLN' }]);
  near(b.equity, 10000.0, 'balance equity');
  near(b.marketValue, 9900.0, 'balance marketValue');
  near(b.freeFunds, 100.0, 'balance freeFunds');
  eq(MAP.getWarnings().length, 0, 'balance invariant holds');
  MAP.resetWarnings();
  MAP.mapBalance([{ f1: 9999999, f2: 0, f3: 990000, f4: 10000, f6: 'PLN' }]);
  ok(MAP.getWarnings().some((w) => /equity/.test(w)), 'warns when equity != mv + free');
}

// ---- savings / plans (saving.v2) ----------------------------------------
// Synthetic: one plan worth 5000.00 = holding 4900.00 + cash 100.00; holding
// cost 4000.00, P/L 900.00. Second plan is at a loss (negative scaled money).
const amt = (v) => ({ f1: v, f2: 2 });
const planV2 = {
  f1: 1, f2: 50000009, f3: 'Growth', f4: 1, f9: 1,
  f5: amt(500000), f6: { f1: amt(90000), f2: 21.95 }, f7: { f1: amt(10000), f2: 2.0 },
  f10: [{ f1: { f1: 99002, f2: 'Test ETF', f3: 'TEST.UK', f4: 2 }, f2: { f1: 98.0, f2: 100 }, f3: amt(490000), f4: { f1: amt(90000), f2: 22.5 }, f5: amt(400000) }],
  f12: 1700000000000, f13: 1700000100000,
};
const lossPlan = {
  f1: 2, f3: 'Dip', f4: 1,
  f5: amt(9000), f6: { f1: amt(-1000), f2: -10 }, f7: { f1: amt(0), f2: 0 },
  f10: [{ f1: { f1: 99003, f2: 'Other', f3: 'OTHR.DE' }, f2: { f1: 100, f2: 100 }, f3: amt(9000), f4: { f1: amt(-1000), f2: -10 }, f5: amt(10000) }],
};
const savV2 = (plans, total, pl) => ({ f1: { f1: { f1: plans, f2: { f1: amt(pl), f2: 0 }, f4: amt(total) } } });
{
  // Round-trip the negative scaled money through the real decoder.
  const d = DEC.decode(Uint8Array.from(lenDelim(1, cat(vfield(1, -1000), vfield(2, 2)))));
  near(MAP.amount(d.f1), -10.0, 'signed scaled money handles negative unscaled');

  MAP.resetWarnings();
  const s = MAP.mapSavings([savV2([], 0, 0), savV2([planV2, lossPlan], 509000, 89000)], 'PLN');
  near(s.totalValue, 5090.0, 'plans total value (last frame wins)');
  near(s.totalPL, 890.0, 'plans total P/L');
  eq(s.currency, 'PLN', 'plans currency comes from the account');
  eq(s.plans.length, 2, 'two plans');
  const p = s.plans[0];
  eq(p.name, 'Growth', 'plan name');
  eq(p.accountNo, 50000009, 'plan account number');
  eq(p.unbalanced, true, 'plan unbalanced flag');
  near(p.currentValue, 5000.0, 'plan value');
  near(p.cash, 100.0, 'plan cash');
  near(p.invested, 4100.0, 'plan invested = value - P/L');
  ok(!!p.createdAt && !!p.updatedAt, 'plan timestamps');
  const h = p.holdings[0];
  eq(h.symbol, 'TEST.UK', 'holding symbol');
  eq(h.name, 'Test ETF', 'holding name');
  near(h.currentPct, 98.0, 'holding current %');
  near(h.targetPct, 100, 'holding target %');
  near(h.value, 4900.0, 'holding value');
  near(h.cost, 4000.0, 'holding cost');
  near(h.netPL, 900.0, 'holding netPL');
  near(h.value + p.cash, p.currentValue, 'holdings + cash = plan value');
  near(s.plans[1].netPL, -10.0, 'loss plan negative P/L');
  eq(s.plans[1].unbalanced, false, 'plan without f9 is balanced');
  eq(MAP.getWarnings().length, 0, 'plans invariants hold');

  MAP.resetWarnings();
  MAP.mapSavings([savV2([planV2], 999999, 900)], 'PLN');
  ok(MAP.getWarnings().some((w) => /total value/.test(w)), 'warns when plan total != sum of plans');

  eq(MAP.match('pl.xtb.ipax.pub.grpc.investmentplan.saving.v2.InvestmentPlanService/SubscribeInvestmentPlans'), 'savings', 'v2 plans method routes to savings');
  eq(MAP.match('pl.xtb.ipax.pub.grpc.investmentplan.assignment.v1.InvestmentPlanFlagsService/SubscribeInvestmentPlanFlags'), 'other', 'plan flags stream is ignored');
}

// ---- retirement accounts -------------------------------------------------
{
  const r = MAP.mapRetirementAccounts([{ f1: [{ f1: 1, f3: { f1: 50000001, f2: 'SRV1' } }, { f1: 2, f3: { f1: 50000002, f2: 'SRV1' } }] }]);
  eq(r.length, 2, 'two retirement accounts');
  eq(r[0].bucket, 'IKE', 'type 1 -> IKE');
  eq(r[1].bucket, 'IKZE', 'type 2 -> IKZE');
  eq(r[0].accountId, 50000001, 'IKE account id');
}

{
  const op = (id, type, amount, source, at, comment) => ({ f1: id, f2: 'Test Inc', f3: 'TEST.US, Test Inc - class A', f6: 'PLN', f7: type, f8: amount, f9: at, f10: comment, f11: source, f12: id, viewedAccountNo: '50000000' });
  const retirement = [{ bucket: 'IKE', accountId: 50000001 }];
  const wire = cat(vfield(1, 900002), strField(2, 'Test Inc'), strField(3, 'TEST.US, Test Inc - class A'), strField(6, 'PLN'), vfield(7, 35), vfield(8, -150), vfield(9, 1767222000000), strField(10, 'TEST.US USD WHT 15%'), vfield(11, 1), vfield(12, 900002));
  const tax = { ...DEC.decode(Uint8Array.from(lenDelim(1, wire))).f1, viewedAccountNo: '50000000' };

  MAP.resetWarnings();
  const rows = MAP.mapDividends(
    [op(900003, 9, 700, 5, 1767312000000, 'TEST.US USD 0.5/ SHR'), tax, op(900001, 9, 1000, 1, 1767221999000, 'TEST.US USD 0.5/ SHR'), op(900004, 51, 999, 1, 1767312000000, 'Interest'), op(900005, 9, 300, 2, 1767400000000, 'TEST.US USD 0.5/ SHR')],
    retirement
  );
  eq(rows.map((r) => r.id).join(), '900001,900002,900003,900005', 'dividends sorted by time, other operations dropped');
  eq(rows[0].type, 'dividend', 'dividend type');
  eq(rows[0].paidOn, '2025-12-31', 'dividend date before Warsaw midnight');
  eq(rows[1].paidOn, '2026-01-01', 'dividend date uses the Warsaw day');
  eq(rows[0].symbol, 'TEST.US', 'dividend symbol');
  near(rows[0].gross, 10.0, 'dividend gross');
  eq(rows[0].tax, null, 'dividend row carries no tax');
  eq(rows[1].type, 'withholding_tax', 'withholding tax is its own row');
  eq(rows[1].gross, null, 'tax row carries no gross');
  near(rows[1].tax, -1.5, 'withholding tax is negative');
  near(rows[1].net, -1.5, 'tax row net');
  eq(rows[0].accountNo, '50000000', 'My Transactions account number');
  eq(rows[2].bucket + rows[2].accountNo, 'IKE50000001', 'IKE bucket and account number');
  eq(rows[3].bucket, 'Investment Plans', 'plans bucket');
  eq(rows[3].accountNo, null, 'plan account number is unknown');
  eq(MAP.getWarnings().length, 0, 'known dividends raise no warning');

  MAP.mapDividends([op(900006, 9, 100, 99, 1767312000000, 'x')], retirement);
  ok(MAP.getWarnings().some((w) => /source 99/.test(w)), 'warns on an unknown account source');
  eq(MAP.match('v1.PortfolioCashOperationService/GetCashOperationsNetProfit'), 'cashTotal', 'cash total routes');
  eq(MAP.match('v1.PortfolioCashOperationService/GetCashOperations'), 'cashPage', 'cash operations route');
}

{
  const group = (id, extra, lots, agg) => ({ f1: { f1: { f1: id } }, f2: { ...extra, f2: lots, f3: agg } });
  const instrument = (id, symbol) => ({ f1: { f1: { f1: id, f2: symbol, f3: symbol, f4: symbol, f8: 'PLN' } } });
  const lot = (id, value, pl) => ({ f1: id, f2: { f1: pl, f2: 10, f5: value } });
  const detail = (volume) => ({ f3: { f1: { f1: volume, f2: 0 }, f10: 1700000000000 } });
  const agg = (volume, value, pl) => ({ f1: { f1: volume, f2: 0 }, f2: value, f3: pl, f8: value - pl });
  const first = { f1: 2, f2: [group(1, instrument(1, 'AAA'), [{ ...lot(11, 40000, 4000), ...detail(4) }, { ...lot(12, 60000, 6000), ...detail(6) }], agg(10, 100000, 10000)), group(2, instrument(2, 'BBB'), { ...lot(21, 5000, 0), ...detail(1) }, agg(1, 5000, 0))] };
  const priceTick = { f1: 2, f2: group(1, {}, lot(11, 44000, 8000), agg(10, 104000, 14000)) };
  const buy = { f1: 2, f2: group(3, instrument(3, 'CCC'), { ...lot(31, 7000, 0), ...detail(7) }, agg(7, 7000, 0)) };
  const partialClose = { f1: 3, f2: group(1, {}, { f1: 12 }, agg(4, 44000, 8000)) };
  const fullClose = { f1: 3, f2: group(2, {}, { f1: 21 }, {}) };

  MAP.resetWarnings();
  const ticked = MAP.mapPositions([first, priceTick]);
  eq(ticked.length, 2, 'price tick keeps every position');
  eq(ticked[0].symbol, 'AAA', 'price tick without an instrument keeps the old one');
  near(ticked[0].marketValue, 1040, 'price tick updates the value');
  eq(ticked[0].lots.length, 2, 'price tick keeps lots it does not mention');
  near(ticked[0].lots[0].volume, 4, 'price tick keeps lot details');
  near(ticked[0].lots[0].marketValue, 440, 'price tick updates the lot value');

  const after = MAP.mapPositions([{ f2: MAP.mergeGroups([first, priceTick, buy]) }, partialClose, fullClose]);
  eq(after.map((p) => p.symbol).join(), 'AAA,CCC', 'new buy is added and a fully closed position is dropped');
  near(after[0].volume, 4, 'partial close updates the volume');
  eq(after[0].lots.length, 1, 'partial close removes the closed lot');
  eq(MAP.getWarnings().length, 0, 'merging events raises no warning');

  MAP.mapPositions([{ f2: [{ f1: { f2: { f1: 5 } }, f3: { f1: {} } }] }]);
  ok(MAP.getWarnings().some((w) => /CFD/.test(w)), 'warns that CFD positions are not exported');
}

{
  for (const name of ['\u017babka', '\u015anie\u017cka', 'Soci\u00e9t\u00e9', 'L\u2019Or\u00e9al'])
    eq(DEC.decode(Uint8Array.from(strField(3, name))).f3, name, 'decodes ' + name);
}

{
  MAP.resetWarnings();
  const cash = MAP.mapCashOperations([{ f1: 2, f6: 'PLN', f7: 1, f8: 50000, f9: 1767312000000, f10: 'secret payment reference', f11: 1, viewedAccountNo: '50000000' }, { f1: 1, f3: 'TEST.US, Test Inc', f6: 'PLN', f7: 28, f8: -1000, f9: 1767222000000, f11: 6 }], [{ bucket: 'IKZE', accountId: 50000002 }]);
  eq(cash.map((c) => c.type).join(), 'stock_purchase,deposit', 'cash operation types, sorted by time');
  ok(!JSON.stringify(cash).includes('secret'), 'cash operations leave payment comments out');
  eq(cash[0].bucket + cash[0].accountNo + cash[0].symbol, 'IKZE50000002TEST.US', 'cash operation account and symbol');
  eq(cash[1].symbol, null, 'deposit has no symbol');

  const [closed] = MAP.mapClosedPositions([{ f1: 7, f2: 8, f4: 'Test Inc', f5: 'TEST.US, Test Inc', f8: 1, f10: 1200, f11: 'PLN', f12: { f1: 15, f2: 1 }, f13: 1767222000000, f14: 10.5, f15: 1767312000000, f16: 11.5, f17: 1, f18: -100, f20: 1100, f26: { f1: 10000, f2: 11200 }, viewedAccountNo: '50000000' }], []);
  eq(closed.symbol + closed.side + closed.accountNo, 'TEST.USbuy50000000', 'closed position identity');
  near(closed.volume, 1.5, 'closed position volume');
  near(closed.closeValue - closed.openValue, closed.grossPL, 'closed position gross result');
  near(closed.netPL, 11, 'closed position net result');
  eq(MAP.getWarnings().length, 0, 'known history rows raise no warning');
}

const capture = require('./capture.js');

capture({ DEC, eq, near, ok, cat, vfield, strField, lenDelim, grpcFrame }).then(report);

function report() {
// ---- report --------------------------------------------------------------
if (fails.length) {
  console.error(`\n${fails.length} FAILED:`);
  fails.forEach((f) => console.error('  ✗ ' + f));
  console.error(`\n${pass} passed, ${fails.length} failed`);
  process.exit(1);
}
console.log(`✓ all ${pass} assertions passed`);
}
