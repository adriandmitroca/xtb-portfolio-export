'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = (name) => path.join(__dirname, '..', 'extension', 'src', name);
const tick = (ms) => new Promise((r) => setTimeout(r, ms || 0));

module.exports = async function captureTests({ eq, near, ok, cat, vfield, strField, lenDelim, grpcFrame }) {
  function page({ clicks = {}, stored = {} } = {}) {
    const listeners = [];
    let onMessage = null;
    let respond = null;
    const downloads = [];
    const window = {
      location: { origin: 'https://xstation5.xtb.com' },
      addEventListener: (type, fn) => type === 'message' && listeners.push(fn),
      postMessage: (data) => setTimeout(() => listeners.forEach((fn) => fn({ source: window, data })), 0),
      fetch: (input) => Promise.resolve(respond(input)),
    };
    const elements = () => Object.entries(clicks).map(([text, onClick]) => {
      const el = {
        textContent: text,
        childElementCount: 0,
        getBoundingClientRect: () => ({ width: 10, left: 10 }),
        click: onClick,
        closest: () => ({ dispatchEvent: onClick }),
      };
      return el;
    });
    const sandbox = {
      window, location: window.location, console, setTimeout, clearTimeout, performance, atob, URL,
      TextDecoder, DataView, Uint8Array, Response, Request, Event,
      localStorage: { getItem: () => null },
      document: {
        querySelectorAll: (selector) => elements().filter((el) => selector === '*' || (el.textContent.startsWith('#') ? selector.includes(el.textContent.slice(1)) : !selector.includes('loader') && !selector.includes('datepicker'))),
      },
      chrome: {
        runtime: { onMessage: { addListener: (fn) => (onMessage = fn) } },
        storage: { local: { get: (keys, cb) => cb(JSON.parse(JSON.stringify(stored))), set: (o, cb) => { Object.assign(stored, JSON.parse(JSON.stringify(o))); cb(); } } },
      },
    };
    vm.createContext(sandbox);
    for (const f of ['decode.js', 'inject.js', 'cash-types.js', 'mappers.js', 'export.js', 'content.js'])
      vm.runInContext(fs.readFileSync(src(f), 'utf8'), sandbox, { filename: f });
    window.__XTB_EXPORT.download = (name, text) => downloads.push({ name, text });
    return {
      stored,
      send: (type) => new Promise((resolve) => onMessage({ type }, null, resolve)),
      call: (service, response, { account = 50000000, request = [] } = {}) => {
        const token = 'x.' + Buffer.from(JSON.stringify({ acn: account })).toString('base64url') + '.x';
        respond = () => new Response(response);
        return window.fetch(new Request('https://ipax.xtb.com/pl.xtb.v1.' + service, { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: grpcFrame(request) }));
      },
      export: async function () {
        await this.send('xtb-export-json');
        const last = downloads[downloads.length - 1];
        return { name: last.name, json: JSON.parse(last.text) };
      },
    };
  }

  const decimal = (field, n, scale) => lenDelim(field, cat(vfield(1, n), vfield(2, scale)));
  const position = (id, symbol, value) =>
    lenDelim(2, cat(
      lenDelim(1, lenDelim(1, vfield(1, id))),
      lenDelim(2, cat(
        symbol ? lenDelim(1, lenDelim(1, cat(vfield(1, id), strField(2, symbol), strField(3, symbol), strField(4, symbol), strField(8, 'PLN')))) : [],
        lenDelim(3, cat(decimal(1, 1, 0), vfield(2, value), vfield(3, 0), vfield(8, value)))
      ))
    ));
  const positions = (...groups) => grpcFrame(cat(vfield(1, 2), ...groups));
  const part = (type, value) => lenDelim(11, cat(vfield(1, value), vfield(3, type)));
  const person = (...accounts) => grpcFrame(cat(...accounts.map((a) => lenDelim(1, a))));
  const main = (value, free, ...parts) => cat(vfield(1, 50000000), vfield(4, free), strField(8, 'PLN'), lenDelim(10, vfield(1, value)), part(1, value), ...parts);
  const retirement = grpcFrame(lenDelim(1, cat(vfield(1, 1), lenDelim(3, cat(vfield(1, 50000001), strField(2, 'SRV'))))));
  const balance = (equity, value, free) => grpcFrame(cat(vfield(1, equity), vfield(3, value), vfield(4, free), strField(6, 'PLN')));

  {
    const p = page();
    await p.call('MainAccountService/GetRetirementAccounts', retirement);
    await tick(20);
    await p.call('PositionService/SubscribePortfolioPositionGroups', new ReadableStream({
      start(c) {
        const a = positions(position(1, 'AAA', 100000), position(2, 'BBB', 50000));
        c.enqueue(a.slice(0, 9));
        c.enqueue(a.slice(9));
        c.enqueue(positions(position(1, null, 110000)));
      },
    }));
    await p.call('RetirePortfolioService/GetAccountBalance', balance(30000, 0, 30000), { account: 50000001 });
    await p.call('BalanceSummaryService/SubscribePersonSummary', person(main(180000, 20000, part(3, 30000))));
    await tick(30);
    const { json } = await p.export();
    eq(json.positions.length, 2, 'stream split across chunks and followed by an update keeps both positions');
    near(json.positions[0].marketValue, 1100, 'the newest price wins');
    near(json.summary.buckets['My Transactions'].freeFunds, 200, 'free cash of the main account is included');
    near(json.summary.buckets['My Transactions'].value, 1800, 'main account value includes free cash');
    near(json.summary.buckets.IKE.value, 300, 'an account with cash only stays in the summary');
    near(json.summary.total.value, 2100, 'total includes all cash');
    ok(!json.warnings.some((w) => /IKE|My Transactions/.test(w)), 'no account warning when values match xStation: ' + json.warnings);
  }

  {
    const p = page();
    await p.call('MainAccountService/GetRetirementAccounts', retirement);
    await p.call('BalanceSummaryService/SubscribePersonSummary', person(main(180000, 20000, part(3, 30000))));
    await p.call('PositionService/SubscribePortfolioPositionGroups', positions(position(1, 'AAA', 100000)));
    await tick(30);
    const { json } = await p.export();
    ok(json.warnings.some((w) => /^IKE: not captured/.test(w)), 'warns about an account that was not captured');
    ok(json.warnings.some((w) => /^My Transactions: exported value 1200 differs/.test(w)), 'warns when the value differs from xStation');
    ok(json.warnings.some((w) => /history was not captured/.test(w)), 'warns when history was not captured');
  }

  {
    const first = page();
    await first.call('PositionService/SubscribePortfolioPositionGroups', positions(position(1, 'AAA', 100000)));
    await tick(400);
    const old = '2026-01-02T03:04:05.000Z';
    for (const cap of Object.values(first.stored['xtbExport:v1'].caps)) cap.receivedAt = old;
    const p = page({ stored: first.stored });
    const { name, json } = await p.export();
    eq(json.capturedAt, old, 'capturedAt is the time of the data, not of the export');
    eq(name, 'xtb-portfolio-2026-01-02T03-04-05.json', 'file name uses the capture time');
    await p.call('RetirePortfolioService/GetAccountBalance', balance(30000, 0, 30000), { account: 50000001 });
    await tick(20);
    const mixed = (await p.export()).json;
    ok(mixed.warnings.some((w) => /older data than the rest/.test(w)), 'warns when accounts were captured at different times');
  }

  const from = Date.UTC(2006, 0, 1);
  const operation = (id, type, amount) => lenDelim(1, cat(vfield(1, id), strField(2, 'Test Inc'), strField(3, 'TEST.US, Test Inc'), strField(6, 'PLN'), vfield(7, type), vfield(8, amount), vfield(9, Date.now() - 86400000), strField(10, 'TEST.US USD 0.5/ SHR'), vfield(11, 1)));
  const range = (...extra) => cat(vfield(1, from), vfield(2, Date.now()), ...extra);
  async function captureHistory(total) {
    const p = page({
      clicks: {
        'Closed positions': () => (kind = 'closed'),
        'Cash operations': () => (kind = 'cash'),
        '#datepicker': () => {},
        All: async () => {
          if (kind === 'closed') return p.call('PortfolioClosedPositionService/GetClosedPositions', grpcFrame([]), { request: range(vfield(4, 2)) });
          await p.call('PortfolioCashOperationService/GetCashOperations', grpcFrame(cat(operation(1, 9, 1000), operation(2, 35, -150))), { request: range(vfield(5, 2)) });
          await p.call('PortfolioCashOperationService/GetCashOperationsNetProfit', grpcFrame(cat(vfield(1, total), strField(2, 'PLN'))), { request: range() });
        },
        '#loader': () => p.call('PortfolioCashOperationService/GetCashOperations', grpcFrame(operation(3, 1, 50000)), { request: range(vfield(5, 2), vfield(6, 1)) }),
      },
    });
    let kind = null;
    const captured = await p.send('xtb-capture-all');
    return { summary: captured.summary, json: (await p.export()).json };
  }

  const [good, short] = await Promise.all([captureHistory(50850), captureHistory(99900)]);
  eq(good.json.cashOperations.length, 3, 'pages through the whole cash history');
  eq(good.json.dividends.length, 2, 'dividends come from the cash history');
  ok(!good.json.warnings.some((w) => /cash|closed/.test(w)), 'no history warning when the sum matches: ' + good.json.warnings);
  near(good.summary.dividends.last12Months, 8.5, 'popup shows dividends net of tax');
  ok(short.json.warnings.some((w) => /do not add up/.test(w)), 'warns when the history does not add up to the xStation total');
};
