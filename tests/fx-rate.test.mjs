import test from 'node:test';
import assert from 'node:assert/strict';
import { createPriceBook } from '../src/node/price-book.mjs';
import { parseFxReply, getTwdRate, setTwdRate } from '../src/core/twd.mjs';
import { fxLine, priceLine } from '../src/panel/breakdown.js';
import { startWorker } from '../src/worker.mjs';

const JSDELIVR = 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json';
const PAGES = 'https://latest.currency-api.pages.dev/v1/currencies/usd.min.json';
const body = (twd, date = '2026-12-09') => ({ date, usd: { twd, eur: 0.9 } });
const json = (b) => new Response(JSON.stringify(b), { status: 200 });

test('parseFxReply rounds to 2 decimals and rejects nonsense', () => {
  assert.deepEqual(parseFxReply(body(33.0347437)), { rate: 33.03, date: '2026-12-09' });
  assert.equal(parseFxReply({ usd: { twd: 31.5 } }).date, null);
  assert.throws(() => parseFxReply({ usd: {} }));
  assert.throws(() => parseFxReply(body(0.03)));
  assert.throws(() => parseFxReply(body(3303)));
});

test('fetchTwdRate uses jsDelivr, then falls back to Cloudflare', async () => {
  const seen = [];
  const book = createPriceBook({ fetch: async (url) => { seen.push(url); return json(body(32.5)); } });
  assert.equal((await book.fetchTwdRate()).rate, 32.5);
  assert.deepEqual(seen, [JSDELIVR]);

  const seen2 = [];
  const fallback = createPriceBook({ fetch: async (url) => { seen2.push(url); if (url === JSDELIVR) return new Response('x', { status: 503 }); return json(body(32.6)); } });
  assert.equal((await fallback.fetchTwdRate()).rate, 32.6);
  assert.deepEqual(seen2, [JSDELIVR, PAGES]);

  const dead = createPriceBook({ fetch: async () => { throw new Error('offline'); } });
  await assert.rejects(dead.fetchTwdRate());
});

test('fxLine and priceLine show the rate', () => {
  setTwdRate(32.9);
  assert.match(priceLine({ asOf: '2026-11-18', overlay: null, canUndo: false, overrides: null }), /匯率 1 美元＝32\.9/);
  assert.match(fxLine({ ok: true, rate: 33.03, date: '2026-12-09', source: '國際中間價' }), /已更新為 1 美元＝33\.03.*2026-12-09/);
  assert.match(fxLine({ ok: false, rate: 33.1, error: 'offline' }), /沿用 33\.1.*offline/);
  assert.equal(fxLine(undefined), '');
  setTwdRate(33.1);
});

function mock(fxImpl) {
  const m = { handlers: new Map(), calls: [], settings: { usdToTwd: '33.1' } };
  m.orca = {
    panels: { handle: (n, fn) => m.handlers.set(n, fn), post: () => {} },
    host: { call: async (method, args) => {
      m.calls.push([method, args]);
      if (method === 'settings.get') return { settings: m.settings };
      if (method === 'settings.set') { m.settings = { ...m.settings, [args.key]: args.value }; return { ok: true }; }
      if (method === 'workspace.list') return { workspaces: [] };
    } },
    log: () => {},
    events: { on: () => ({ dispose() {} }) },
  };
  const priceBook = {
    catalog: async () => ({ entries: [], aliases: {} }),
    status: async () => ({}),
    sync: async () => ({ diffId: 'd', rows: [], sources: [] }),
    preview: async () => ({ entries: [], aliases: {} }),
    fetchTwdRate: fxImpl,
  };
  return { m, priceBook };
}
const scanner = { pool: () => null, async scan() { return { records: [], files: 0, errors: 0, changed: false }; }, setExtraRoots() {}, async flush() {} };

test('prices.sync saves the fetched rate to settings', async () => {
  const { m, priceBook } = mock(async () => ({ rate: 32.88, date: '2026-12-09', source: 'x' }));
  const worker = startWorker(m.orca, scanner, { pollMs: 60_000, priceBook, statusBar: false });
  await worker.ready;
  const result = await m.handlers.get('prices.sync')();
  assert.equal(result.fx.ok, true);
  assert.equal(result.fx.rate, 32.88);
  assert.equal(getTwdRate(), 32.88);
  assert.equal(m.settings.usdToTwd, '32.88');
  await worker.stop();
  setTwdRate(33.1);
});

test('prices.sync keeps the old rate when the fetch fails', async () => {
  const { m, priceBook } = mock(async () => { throw new Error('offline'); });
  const worker = startWorker(m.orca, scanner, { pollMs: 60_000, priceBook, statusBar: false });
  await worker.ready;
  const result = await m.handlers.get('prices.sync')();
  assert.equal(result.fx.ok, false);
  assert.equal(result.fx.rate, 33.1);
  assert.ok(!m.calls.some(([method]) => method === 'settings.set'));
  await worker.stop();
});
