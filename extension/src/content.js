// Isolated world. Headless by design: no injected page UI. It receives decoded
// gRPC-Web frames from the MAIN-world hook, persists them per-account in
// chrome.storage.local (so switching accounts — which reloads the SPA —
// accumulates every bucket), and serves the toolbar popup: summary, one-click
// auto-capture, and file exports. All data stays on this machine.
(function () {
  'use strict';

  const MAP = window.__XTB_MAP;
  const EXP = window.__XTB_EXPORT;
  const KEY = 'xtbExport:v1';
  const HKEY = 'xtbExport:history';
  const HISTORY_MAX = 400;

  const state = { retirement: [], caps: {}, person: null, cash: null, closed: null, history: [] };
  const openStreams = new Map();
  const historyQueries = new Map();
  let storageFailed = false;

  const capKey = (method, account) => method + '|' + (account ? account.accountNo : 'unknown');

  function persist() {
    try {
      const { history, ...captured } = state;
      chrome.storage.local.set({ [KEY]: captured, [HKEY]: history }, () => {
        storageFailed = !!chrome.runtime.lastError;
      });
    } catch (e) {
      /* storage unavailable */
    }
  }

  // Streaming subscriptions re-post on every frame; coalesce the writes so a
  // burst of frames results in one storage.set instead of dozens.
  let persistTimer = null;
  function schedulePersist() {
    if (persistTimer) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      persist();
    }, 300);
  }

  function load(cb) {
    try {
      chrome.storage.local.get([KEY, HKEY], (r) => {
        const s = r && r[KEY];
        if (s) {
          state.retirement = s.retirement || [];
          state.caps = s.caps || {};
          state.person = s.person || null;
          state.cash = s.cash || null;
          state.closed = s.closed || null;
        }
        state.history = (r && r[HKEY]) || [];
        cb();
      });
    } catch (e) {
      cb();
    }
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.source !== 'xtb-export') return;
    if (d.kind === 'end') openStreams.delete(d.stream);
    if (d.kind === 'capture') ingest(d.method, d.decoded, d.account, d.request, d.stream);
  });

  const HISTORY = {
    cash: {
      tab: ['Operacje got\u00f3wkowe', 'Cash operations'],
      feature: 'xs6-cash-operations-feature',
      pageSize: 'f5',
      page: 'f6',
      amount: 'f8',
      drop: ['f5', 'f10'],
    },
    closed: {
      tab: ['Zamkni\u0119te pozycje', 'Closed positions'],
      feature: 'xs6-closed-positions-feature',
      pageSize: 'f4',
      page: 'f5',
      amount: 'f20',
      drop: ['f7', 'f21'],
    },
  };

  function ingestHistory(kind, part, frames, account, request) {
    if (!request) return;
    const table = HISTORY[kind];
    const plain = part === 'Total' ? ['f1', 'f2'] : ['f1', 'f2', table.pageSize, table.page];
    if (Object.keys(request).some((f) => !plain.includes(f))) return;
    const id = kind + request.f1;
    if (!historyQueries.has(id)) historyQueries.set(id, { kind, from: request.f1, rows: {}, total: null, done: false, account });
    const query = historyQueries.get(id);
    const message = frames[frames.length - 1];
    if (part === 'Total') {
      query.total = MAP.money(message.f1);
      return;
    }
    const rows = [].concat(message.f1 || []);
    for (const row of rows) query.rows[row.f1] = row;
    if (message.f2 || message.f3) query.xtbWarning = true;
    if (rows.length < request[table.pageSize]) query.done = true;
  }

  const hasPlans = (f) => f.f1 && f.f1.f1 && f.f1.f1.f1;

  function ingest(method, frames, account, request, stream) {
    const key = MAP.match(method);
    const history = key.match(/^(cash|closed)(Page|Total)$/);
    if (history) return ingestHistory(history[1], history[2], frames, account, request);
    if (key === 'person') {
      state.person = frames[frames.length - 1];
      return;
    }
    if (key === 'retirement') state.retirement = MAP.mapRetirementAccounts(frames);
    if (key === 'positions' || key === 'savings' || key === 'balance') {
      let latest = (openStreams.get(stream) || []).concat(frames);
      if (key === 'positions') latest = [{ f2: MAP.mergeGroups(latest) }];
      else if (key === 'savings' && latest.some(hasPlans)) latest = latest.filter(hasPlans).slice(-1);
      else latest = latest.slice(-1);
      openStreams.set(stream, latest);
      state.caps[capKey(method, account)] = { method, key, account: account || null, stream, frames: latest, receivedAt: new Date().toISOString() };
    }
    schedulePersist();
  }

  function bucketOf(accountNo) {
    const r = state.retirement.find((a) => String(a.accountId) === String(accountNo));
    return r ? r.bucket : 'My Transactions';
  }

  // Plans v2 carry no currency; they live under the main account, whose
  // currency xStation keeps in localStorage.
  function accountCurrency() {
    try {
      const a = JSON.parse(localStorage.getItem('lastAccountIpax') || 'null');
      return (a && a.currency) || null;
    } catch (e) {
      return null;
    }
  }

  const STALE_MS = 10 * 60 * 1000;

  function warnAboutGaps(accounts, buckets, times) {
    if (storageFailed) MAP.warn('storage: Chrome could not save the captured data');
    if (!accounts.length) MAP.warn('accounts: xStation account list was not captured');

    const newest = Math.max(...times.map((t) => t.at));
    for (const t of times)
      if (newest - t.at > STALE_MS) MAP.warn(t.bucket + ': older data than the rest, from ' + new Date(t.at).toISOString().slice(0, 16).replace('T', ' ') + ' UTC');

    const expected = {};
    for (const a of accounts) for (const [bucket, value] of Object.entries(a.values)) expected[bucket] = (expected[bucket] || 0) + value;
    for (const [bucket, value] of Object.entries(expected)) {
      if (!buckets[bucket]) MAP.warn(bucket + ': not captured, xStation shows ' + MAP.round(value));
      else if (Math.abs(buckets[bucket].value - value) > Math.max(5, value * 0.02))
        MAP.warn(bucket + ': exported value ' + buckets[bucket].value + ' differs from xStation ' + MAP.round(value));
    }
    if (new Set(accounts.filter((a) => Object.keys(a.values).length).map((a) => a.currency)).size > 1)
      MAP.warn('summary: accounts in different currencies are added together');

    for (const [name, table] of [['cash operations and dividends', state.cash], ['closed positions', state.closed]]) {
      if (!table) MAP.warn(name + ': history was not captured');
      else if (table.problem) MAP.warn(name + ': ' + table.problem);
    }
  }

  function buildSnapshot() {
    MAP.resetWarnings();
    const accounts = MAP.mapPersonSummary(state.person);
    const positions = [];
    const balances = [];
    const times = [];
    let savings = null;

    for (const rec of Object.values(state.caps)) {
      const accountNo = rec.account && rec.account.accountNo;
      const bucket = bucketOf(accountNo);
      const at = openStreams.has(rec.stream) ? Date.now() : Date.parse(rec.receivedAt);
      if (rec.key === 'positions') {
        const rows = MAP.mapPositions(rec.frames);
        rows.forEach((p) => positions.push({ bucket, accountNo, ...p }));
        if (rows.length) times.push({ bucket, at });
      } else if (rec.key === 'balance') {
        balances.push({ bucket, accountNo, ...MAP.mapBalance(rec.frames) });
        times.push({ bucket, at });
      } else if (rec.key === 'savings') {
        savings = MAP.mapSavings(rec.frames, accountCurrency());
        if (savings.plans.length) times.push({ bucket: 'Investment Plans', at });
      }
    }
    for (const a of accounts) if (a.values['My Transactions']) balances.push({ bucket: 'My Transactions', accountNo: a.accountNo, ...a.balance });

    const agg = {};
    for (const bal of balances) if (bal.equity) agg[bal.bucket] = { marketValue: 0, cost: 0, netPL: 0, positions: 0 };
    for (const p of positions) {
      const b = (agg[p.bucket] = agg[p.bucket] || { marketValue: 0, cost: 0, netPL: 0, positions: 0 });
      b.marketValue += p.marketValue || 0;
      b.cost += p.cost || 0;
      b.netPL += p.netPL || 0;
      b.positions += 1;
    }
    if (savings) {
      agg['Investment Plans'] = {
        marketValue: savings.totalValue, // already includes plan cash
        cost: savings.totalValue - savings.totalPL,
        netPL: savings.totalPL,
        positions: (savings.plans || []).reduce((n, pl) => n + (pl.holdings || []).length, 0),
      };
    }
    // Free cash per bucket, from the captured balances — xStation's account
    // value = holdings market value + free funds, so add it in.
    const freeByBucket = {};
    for (const bal of balances) freeByBucket[bal.bucket] = (freeByBucket[bal.bucket] || 0) + (bal.freeFunds || 0);

    const buckets = {};
    const total = { marketValue: 0, freeFunds: 0, value: 0, cost: 0, netPL: 0 };
    for (const [b, v] of Object.entries(agg)) {
      const free = freeByBucket[b] || 0;
      buckets[b] = {
        value: MAP.round(v.marketValue + free),
        marketValue: MAP.round(v.marketValue),
        freeFunds: MAP.round(free),
        cost: MAP.round(v.cost),
        netPL: MAP.round(v.netPL),
        positions: v.positions,
      };
      total.marketValue += v.marketValue;
      total.freeFunds += free;
      total.value += v.marketValue + free;
      total.cost += v.cost;
      total.netPL += v.netPL;
    }

    warnAboutGaps(accounts, buckets, times);
    const cash = Object.values((state.cash && state.cash.rows) || {});
    const closed = Object.values((state.closed && state.closed.rows) || {});

    return {
      capturedAt: new Date(Math.min(Date.now(), ...times.map((t) => t.at))).toISOString(),
      origin: location.origin,
      summary: {
        buckets,
        total: {
          value: MAP.round(total.value),
          marketValue: MAP.round(total.marketValue),
          freeFunds: MAP.round(total.freeFunds),
          cost: MAP.round(total.cost),
          netPL: MAP.round(total.netPL),
        },
      },
      retirementAccounts: state.retirement,
      positions,
      balances,
      investmentPlans: savings,
      dividends: MAP.mapDividends(cash, state.retirement),
      cashOperations: MAP.mapCashOperations(cash, state.retirement),
      closedPositions: MAP.mapClosedPositions(closed, state.retirement),
      warnings: MAP.getWarnings(),
    };
  }

  function summaryPayload() {
    const snap = buildSnapshot();
    const ccy =
      (snap.positions.find((p) => p.currency) || {}).currency ||
      (snap.balances.find((b) => b.currency) || {}).currency ||
      (snap.investmentPlans && snap.investmentPlans.currency) ||
      '';
    return {
      accounts: snap.retirementAccounts,
      buckets: snap.summary.buckets,
      total: snap.summary.total,
      currency: ccy,
      hasSavings: !!snap.investmentPlans,
      positionsCount: snap.positions.length,
      historyCount: (state.history || []).length,
      warnings: snap.warnings,
      capturedAt: snap.capturedAt,
      dividends: recentDividends(snap.dividends),
      cashOperationsCount: snap.cashOperations.length,
      closedPositionsCount: snap.closedPositions.length,
    };
  }

  function recentDividends(rows) {
    const since = new Date();
    since.setFullYear(since.getFullYear() - 1);
    const from = since.toISOString().slice(0, 10);
    const net = rows.filter((d) => d.paidOn > from).reduce((s, d) => s + d.net, 0);
    return { count: rows.length, last12Months: MAP.round(net) };
  }

  // ---- History (#2): one snapshot per day, for value-over-time analysis ---
  function recordHistory() {
    const snap = buildSnapshot();
    if (!Object.keys(snap.summary.buckets).length) return; // nothing captured yet
    const now = new Date().toISOString();
    const day = now.slice(0, 10);
    const entry = { date: day, ts: now, total: snap.summary.total, buckets: snap.summary.buckets };
    state.history = (state.history || []).filter((e) => e.date !== day);
    state.history.push(entry);
    state.history.sort((a, b) => (a.ts < b.ts ? -1 : 1));
    if (state.history.length > HISTORY_MAX) state.history = state.history.slice(-HISTORY_MAX);
    persist();
  }

  function historyRows() {
    const val = (o) => (o.value != null ? o.value : o.marketValue);
    const rows = [];
    for (const e of state.history || []) {
      rows.push({ date: e.date, bucket: 'TOTAL', value: val(e.total), marketValue: e.total.marketValue, cost: e.total.cost, netPL: e.total.netPL });
      for (const [b, v] of Object.entries(e.buckets || {})) {
        rows.push({ date: e.date, bucket: b, value: val(v), marketValue: v.marketValue, cost: v.cost, netPL: v.netPL });
      }
    }
    return rows;
  }

  // ---- Auto-navigation ("capture all") -----------------------------------
  // Only match inside the left sidebar (x < SIDEBAR_MAX). The same labels
  // ("IKE", "Moje Transakcje"…) also appear as dashboard tiles and, once the
  // terminal is open, as text in tables (e.g. "IKE" in the closed-positions
  // source column) — clicking those does nothing, which was skipping buckets.
  const SIDEBAR_MAX = 220;
  function deepFindByText(text, maxLeft) {
    const stack = [document];
    while (stack.length) {
      const root = stack.pop();
      const els = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for (const el of els) {
        if (el.childElementCount === 0 && (el.textContent || '').trim() === text) {
          if (maxLeft == null) return el;
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.left < maxLeft) return el;
        }
        if (el.shadowRoot) stack.push(el.shadowRoot);
      }
    }
    return null;
  }

  function deepQuery(selector, texts) {
    const stack = [document];
    while (stack.length) {
      const root = stack.pop();
      for (const el of root.querySelectorAll(selector)) {
        if (texts && !texts.includes(el.textContent.trim())) continue;
        if (el.getBoundingClientRect().width > 0) return el;
      }
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) stack.push(el.shadowRoot);
    }
    return null;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let capturing = false;

  async function waitFor(probe, ms) {
    const end = Date.now() + (ms || 10000);
    while (Date.now() < end) {
      const found = probe();
      if (found) return found;
      await sleep(200);
    }
    return null;
  }

  async function clickWhenReady(selector, texts) {
    const el = await waitFor(() => deepQuery(selector, texts));
    if (!el) throw new Error('could not find ' + (texts ? texts.join(' / ') : selector) + ' in xStation');
    el.click();
  }

  const WHOLE_HISTORY_FROM = Date.UTC(2007, 0, 1);

  const TABS = '.history-control button';

  async function openTab(table) {
    const dateButton = () => deepQuery(table.feature + ' pds-datepicker-input-from button');
    for (let attempt = 0; attempt < 4; attempt++) {
      await clickWhenReady(TABS, table.tab);
      const button = await waitFor(dateButton, 3000);
      if (button) return button;
    }
    throw new Error('could not open ' + table.tab[1] + ' in xStation');
  }

  async function openHistory() {
    const start = deepFindByText('Start', SIDEBAR_MAX) || deepFindByText('Home', SIDEBAR_MAX);
    if (start) start.click();
    const entry = await waitFor(() => deepQuery(TABS) || deepQuery('.tile-title, .layout-item-tabs-header-tab', ['Historia', 'History', 'Historia konta', 'Account history']));
    if (!entry) throw new Error('could not find the History view in xStation');
    entry.click();
  }

  async function readHistory(kind) {
    const table = HISTORY[kind];
    historyQueries.clear();
    await openTab(kind === 'cash' ? HISTORY.closed : HISTORY.cash);
    (await openTab(table)).click();
    await clickWhenReady('pds-action-list-item', ['Wszystko', 'All']);
    const count = (q) => Object.keys(q.rows).length;
    const ready = (q) => q.kind === kind && q.from < WHOLE_HISTORY_FROM && (q.total !== null || (q.done && !count(q)));
    const query = await waitFor(() => [...historyQueries.values()].find(ready));
    if (!query) throw new Error('the full date range did not load');

    while (!query.done) {
      const before = count(query);
      const loader = await waitFor(() => query.done || deepQuery(table.feature + ' tr pds-loader'));
      if (query.done || !loader) break;
      loader.closest('tr').dispatchEvent(new Event('visible'));
      if (!(await waitFor(() => query.done || count(query) > before))) break;
    }

    const rows = Object.values(query.rows);
    const sum = MAP.round(rows.reduce((s, row) => s + MAP.money(row[table.amount]), 0));
    let problem = null;
    if (!query.done) problem = 'history stopped loading after ' + rows.length + ' rows';
    else if (Math.abs(sum - (query.total || 0)) > 0.005) problem = 'rows do not add up to the xStation total, history may be incomplete';
    else if (query.xtbWarning) problem = 'xStation reported that the history may be incomplete';
    const merged = { ...(state[kind] && state[kind].rows) };
    for (const row of rows) merged[row.f1] = { ...slim(kind, row), viewedAccountNo: query.account && query.account.accountNo };
    return { rows: merged, problem };
  }

  function slim(kind, row) {
    const copy = { ...row };
    for (const f of HISTORY[kind].drop) if (f !== 'f10' || !MAP.isDividend(row)) delete copy[f];
    return copy;
  }

  async function captureHistory() {
    let failure = null;
    await openHistory().catch((e) => (failure = e));
    for (const kind of ['closed', 'cash']) {
      try {
        if (failure) throw failure;
        state[kind] = await readHistory(kind).catch(() => readHistory(kind));
      } catch (e) {
        state[kind] = { rows: {}, ...state[kind], problem: 'history not refreshed: ' + e.message };
      }
    }
    persist();
  }

  async function captureAll(dwellMs) {
    if (capturing) return;
    capturing = true;
    const dwell = dwellMs || 3500;
    // Match the xStation sidebar label in either the Polish or English UI.
    const targets = [
      ['My Transactions', 'Moje Transakcje', 'Transactions'],
      ['IKE'],
      ['IKZE'],
      ['Investment Plans', 'Plany Inwestycyjne', 'Savings Plans'],
    ];
    try {
      for (const candidates of targets) {
        let el = null;
        for (const t of candidates) {
          el = deepFindByText(t, SIDEBAR_MAX);
          if (el) break;
        }
        if (el) {
          el.click();
          await sleep(dwell);
        }
      }
      await captureHistory();
    } finally {
      capturing = false;
    }
  }

  // ---- Exports (run in page context so downloads work) -------------------
  const stamp = (at) => (at || new Date().toISOString()).replace(/[:.]/g, '-').slice(0, 19);

  function exportJSON() {
    const snap = buildSnapshot();
    snap.history = state.history || [];
    EXP.download('xtb-portfolio-' + stamp(snap.capturedAt) + '.json', EXP.toJSON(snap), 'application/json');
  }

  function exportPositionsCSV() {
    const rows = buildSnapshot().positions;
    if (!rows.length) return false;
    const cols = ['bucket', 'accountNo', 'symbol', 'name', 'currency', 'volume', 'price', 'avgCost', 'marketValue', 'cost', 'netPL', 'plPct', 'swap', 'openTimeFirst', 'openTimeLast', 'instrumentId'];
    EXP.download('xtb-positions-' + stamp() + '.csv', EXP.toCSV(rows, cols), 'text/csv');
    return true;
  }

  function planRows(savings) {
    if (!savings || !savings.plans) return [];
    const rows = [];
    for (const p of savings.plans) {
      (p.holdings || []).forEach((h) =>
        rows.push({
          plan: p.name,
          planId: p.planId,
          planValue: p.currentValue,
          planInvested: p.invested,
          planCash: p.cash,
          planPL: p.netPL,
          planUnbalanced: p.unbalanced,
          symbol: h.symbol,
          name: h.name,
          currentPct: h.currentPct,
          targetPct: h.targetPct,
          cost: h.cost,
          value: h.value,
          netPL: h.netPL,
          plPct: h.plPct,
        })
      );
    }
    return rows;
  }

  function exportPlansCSV() {
    const rows = planRows(buildSnapshot().investmentPlans);
    if (!rows.length) return false;
    EXP.download('xtb-plans-' + stamp() + '.csv', EXP.toCSV(rows), 'text/csv');
    return true;
  }

  function exportRowsCSV(field, name) {
    const rows = buildSnapshot()[field];
    if (!rows.length) return false;
    EXP.download('xtb-' + name + '-' + stamp() + '.csv', EXP.toCSV(rows), 'text/csv');
    return true;
  }

  function exportHistoryCSV() {
    const rows = historyRows();
    if (!rows.length) return false;
    EXP.download('xtb-history-' + stamp() + '.csv', EXP.toCSV(rows, ['date', 'bucket', 'value', 'marketValue', 'cost', 'netPL']), 'text/csv');
    return true;
  }

  function doClear() {
    state.retirement = [];
    state.caps = {};
    state.person = null;
    state.cash = null;
    state.closed = null;
    persist();
  }

  // ---- Popup bridge ------------------------------------------------------
  try {
    chrome.runtime.onMessage.addListener((msg, sender, reply) => {
      if (!msg || !msg.type) return;
      switch (msg.type) {
        case 'xtb-summary':
          reply(summaryPayload());
          return false;
        case 'xtb-capture-all':
          captureAll().then(() => {
            recordHistory();
            reply({ ok: true, summary: summaryPayload() });
          });
          return true; // async reply
        case 'xtb-export-json':
          exportJSON();
          reply({ ok: true });
          return false;
        case 'xtb-export-positions':
          reply({ ok: exportPositionsCSV() });
          return false;
        case 'xtb-export-plans':
          reply({ ok: exportPlansCSV() });
          return false;
        case 'xtb-export-dividends':
          reply({ ok: exportRowsCSV('dividends', 'dividends') });
          return false;
        case 'xtb-export-cash':
          reply({ ok: exportRowsCSV('cashOperations', 'cash-operations') });
          return false;
        case 'xtb-export-closed':
          reply({ ok: exportRowsCSV('closedPositions', 'closed-positions') });
          return false;
        case 'xtb-export-history':
          reply({ ok: exportHistoryCSV() });
          return false;
        case 'xtb-clear':
          doClear();
          reply({ ok: true, summary: summaryPayload() });
          return false;
        default:
          reply({ ok: false });
          return false;
      }
    });
  } catch (e) {
    /* not in an extension context */
  }

  load(() => {});
})();
