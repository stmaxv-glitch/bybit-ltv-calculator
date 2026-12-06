import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const basePrices = { BTC: 92000, ETH: 3200, SOL: 150, XRP: 2.2, XAUT: 3500 };
const allowed = ['BTC', 'ETH', 'SOL', 'XRP', 'XAUT', 'USDT', 'USDC'];
const projectRoot = process.cwd();
const CACHE_UPGRADE_RELEASES = [
  { name: 'v3', commit: '3ba145464f7ffc23827db38a0260d18eead27389' },
  { name: 'F5', commit: '2877b331885c7e97f946092c486778b2dd751a53' }
];
const webkitMouseTransforms = new WeakMap();

function collateralBody(ratios = {}) {
  return { retCode: 0, retMsg: 'OK', time: Date.now(), result: {
    currencyLiquidationList: allowed.map((currency, index) => ({ currency, liquidationOrder: index + 1 })),
    collateralRatioConfigList: [
      ...['BTC', 'ETH', 'SOL', 'XRP'].map((coin) => ({ currencies: coin, collateralRatioList: [{ minValue: '0', maxValue: '99999999999', collateralRatio: String(ratios[coin] ?? 0.95) }] })),
      { currencies: 'XAUT', collateralRatioList: [{ minValue: '0', maxValue: '200000', collateralRatio: '0.9' }, { minValue: '200000', maxValue: '750000', collateralRatio: '0.85' }, { minValue: '750000', maxValue: '99999999999', collateralRatio: '0.8' }] },
      { currencies: 'USDT', collateralRatioList: [{ minValue: '0', maxValue: '99999999999', collateralRatio: String(ratios.USDT ?? 0.98) }] },
      { currencies: 'USDC', collateralRatioList: [{ minValue: '0', maxValue: '99999999999', collateralRatio: String(ratios.USDC ?? 0.98) }] }
    ]
  } };
}

function tickers(category, config) {
  const prices = { ...basePrices, ...config.prices };
  const list = [];
  for (const [coin, value] of Object.entries(prices)) {
    if (config.missingPrices.has(coin)) continue;
    if (category === 'linear') list.push({ symbol: `${coin}USDT`, indexPrice: String(value) });
    else list.push({ symbol: `${coin}USDT`, lastPrice: String(value), usdIndexPrice: String(value) });
  }
  if (!config.missingPrices.has('USDC')) list.push({ symbol: 'USDCUSDT', lastPrice: String(config.stablePair), usdIndexPrice: String(config.stableUsd) });
  return { retCode: 0, retMsg: 'OK', time: Date.now(), result: { category, list } };
}

async function mockBybit(page, options = {}) {
  const config = {
    offline: Boolean(options.offline),
    stableUsd: options.stableUsd ?? 1,
    stablePair: options.stablePair ?? 1,
    prices: { ...(options.prices || {}), ...(options.tinyBtcPrice ? { BTC: options.tinyBtcPrice } : {}) },
    missingPrices: new Set(options.missingPrices || []),
    ratios: { ...(options.ratios || {}) },
    changingBtcRatio: Boolean(options.changingBtcRatio),
    collateralCalls: 0,
    requests: []
  };
  await page.route('https://api.bybit.com/v5/**', async (route) => {
    const url = new URL(route.request().url());
    config.requests.push(url.href);
    if (config.offline) return route.fulfill({ status: 200, json: { retCode: 10006, retMsg: 'market unavailable', result: {} } });
    if (url.pathname.endsWith('/market/tickers')) {
      return route.fulfill({ json: tickers(url.searchParams.get('category'), config) });
    }
    if (url.pathname.endsWith('/crypto-loan-common/collateral-data')) {
      config.collateralCalls++;
      const ratios = { ...config.ratios };
      if (config.changingBtcRatio) ratios.BTC = config.collateralCalls > 1 ? 0.8 : 0.95;
      return route.fulfill({ json: collateralBody(ratios) });
    }
    return route.fulfill({ status: 404, json: { retCode: 10001, retMsg: 'unexpected endpoint' } });
  });
  return {
    setOffline(value) { config.offline = value; },
    omitPrice(coin) { config.missingPrices.add(coin); },
    setRatio(coin, ratio) { config.ratios[coin] = ratio; config.changingBtcRatio = false; },
    setPrice(coin, price) { config.prices[coin] = price; },
    requestCount() { return config.requests.length; },
    collateralCalls() { return config.collateralCalls; }
  };
}

async function start(page, options = {}) {
  const errors = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const nativeSetInterval = window.setInterval.bind(window);
    const nativeSetTimeout = window.setTimeout.bind(window);
    window.__intervalDelays = [];
    window.setInterval = (callback, delay, ...args) => {
      window.__intervalDelays.push(delay);
      if (delay === 15000) { window.__marketTick = () => callback(...args); return 0; }
      return nativeSetInterval(callback, delay, ...args);
    };
    window.setTimeout = (callback, delay, ...args) => {
      if (delay > 20000) { window.__freshnessExpiry = () => callback(...args); return 0; }
      return nativeSetTimeout(callback, delay, ...args);
    };
  });
  const api = await mockBybit(page, options);
  await page.goto('/');
  await expect(page.locator('#editor-market-status.ok, #editor-market-status.warn')).toBeVisible();
  await expect(page.locator('#editor-screen')).toBeVisible();
  return { errors, api };
}

async function installFetchBybitMock(page) {
  const config = { prices: {}, missingPrices: new Set(), stablePair: 1, stableUsd: 1 };
  const responses = {
    linear: tickers('linear', config),
    spot: tickers('spot', config),
    collateral: collateralBody()
  };
  await page.addInitScript((mockResponses) => {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const requestUrl = typeof input === 'string' ? input : input.url;
      const url = new URL(requestUrl, window.location.href);
      if (url.hostname !== 'api.bybit.com') return nativeFetch(input, init);
      let payload = null;
      if (url.pathname.endsWith('/market/tickers')) payload = url.searchParams.get('category') === 'linear' ? mockResponses.linear : mockResponses.spot;
      else if (url.pathname.endsWith('/crypto-loan-common/collateral-data')) payload = mockResponses.collateral;
      return new Response(JSON.stringify(payload || { retCode: 10001, retMsg: 'unexpected endpoint', result: {} }), {
        status: payload ? 200 : 404,
        headers: { 'content-type': 'application/json' }
      });
    };
  }, responses);
}

async function startCacheUpgradeServer(distDirectory, previousRelease) {
  const commit = previousRelease.commit;
  execFileSync('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd: projectRoot });
  const sourceFiles = execFileSync('git', ['ls-tree', '-r', '--name-only', commit, '--', 'src'], { cwd: projectRoot, encoding: 'utf8' })
    .split('\n').filter((file) => file.endsWith('.js'));
  const legacyFiles = new Map();
  for (const file of ['index.html', 'styles.css', '.nojekyll', ...sourceFiles]) {
    legacyFiles.set(`/${file}`, execFileSync('git', ['show', `${commit}:${file}`], { cwd: projectRoot }));
  }
  const requests = [];
  let release = 'previous';
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    const requestedRelease = release;
    requests.push({ release: requestedRelease, pathname });
    try {
      const filePath = pathname === '/' ? '/index.html' : pathname;
      const body = requestedRelease === 'previous'
        ? legacyFiles.get(filePath)
        : await readFile(path.resolve(distDirectory, `.${filePath}`));
      if (!body) {
        response.writeHead(404, { 'cache-control': 'no-store' });
        response.end('Not found');
        return;
      }
      const extension = path.extname(filePath);
      const contentType = extension === '.html' ? 'text/html; charset=utf-8'
        : extension === '.css' ? 'text/css; charset=utf-8'
          : extension === '.js' ? 'text/javascript; charset=utf-8'
            : 'application/octet-stream';
      const isIndex = filePath === '/index.html' || filePath === '/';
      const cacheControl = isIndex ? 'no-cache, must-revalidate'
        : requestedRelease === 'previous' ? 'public, max-age=3600'
          : filePath.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
      response.writeHead(200, { 'content-type': contentType, 'cache-control': cacheControl });
      response.end(body);
    } catch (error) {
      response.writeHead(500, { 'cache-control': 'no-store' });
      response.end(error.message);
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/`,
    requests,
    useCurrentVersion() { release = 'current'; },
    close() { return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
  };
}

async function chooseAsset(row, coin) {
  const input = row.locator('[data-field="coin"]');
  await input.fill(coin);
  await input.press('Tab');
  await expect(input).toHaveValue(coin);
}
async function activate(page, selector) {
  const locator = typeof selector === 'string' ? page.locator(selector) : selector;
  await expect(locator).toBeVisible();
  await expect(locator).toBeEnabled();
  await locator.focus();
  await locator.press('Enter');
}
async function armTrustedClickCapture(page) {
  await page.evaluate(() => {
    window.__lastTrustedClick = null;
    document.addEventListener('click', (event) => {
      const button = event.target instanceof Element ? event.target.closest('button') : null;
      window.__lastTrustedClick = {
        trusted: event.isTrusted,
        buttonId: button?.id || '',
        portfolioId: button?.dataset.portfolioId || ''
      };
    }, { once: true, capture: true });
  });
}
async function assertTrustedClickOn(page, locator) {
  const expected = await locator.evaluate((element) => ({ id: element.id || '', portfolioId: element.dataset.portfolioId || '' }));
  const actual = await page.evaluate(() => window.__lastTrustedClick);
  expect(actual?.trusted).toBe(true);
  expect(actual?.buttonId).toBe(expected.id);
  expect(actual?.portfolioId).toBe(expected.portfolioId);
}
async function tap(page, selector) {
  const locator = typeof selector === 'string' ? page.locator(selector) : selector;
  await expect(locator).toBeVisible();
  await expect(locator).toBeEnabled();
  const box = await locator.boundingBox();
  if (!box) throw new Error('Cannot tap a control without a visible bounding box.');
  await armTrustedClickCapture(page);
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await assertTrustedClickOn(page, locator);
}
async function pointerClick(page, selector) {
  const locator = typeof selector === 'string' ? page.locator(selector) : selector;
  await expect(locator).toBeVisible();
  await expect(locator).toBeEnabled();
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error('Cannot click a control without a visible bounding box.');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const browserName = page.context().browser()?.browserType().name();
  let transform = { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 };
  if (browserName === 'webkit') {
    transform = webkitMouseTransforms.get(page);
    if (!transform) {
      // The bundled headless WebKit places its view off-screen and maps input
      // coordinates through a scale/offset. Measure that mapping using real
      // clicks in the empty left gutter, then convert the target CSS point.
      await page.evaluate(() => {
        window.__mouseClickSamples = [];
        document.addEventListener('click', (event) => {
          window.__mouseClickSamples.push({ x: event.clientX, y: event.clientY, trusted: event.isTrusted });
        }, true);
      });
      await page.mouse.click(2, 2);
      await page.mouse.click(150, 130);
      const samples = await page.evaluate(() => window.__mouseClickSamples);
      if (samples.length < 2 || !samples[0].trusted || !samples[1].trusted) throw new Error('Could not calibrate WebKit mouse coordinates using trusted clicks.');
      const scaleX = (samples[1].x - samples[0].x) / 148;
      const scaleY = (samples[1].y - samples[0].y) / 128;
      if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || Math.abs(scaleX) < 0.1 || Math.abs(scaleY) < 0.1) {
        throw new Error('WebKit mouse coordinate calibration was invalid.');
      }
      transform = {
        scaleX,
        scaleY,
        offsetX: samples[0].x - scaleX * 2,
        offsetY: samples[0].y - scaleY * 2
      };
      webkitMouseTransforms.set(page, transform);
    }
  }
  const clickX = (x - transform.offsetX) / transform.scaleX;
  const clickY = (y - transform.offsetY) / transform.scaleY;
  await armTrustedClickCapture(page);
  await page.mouse.click(clickX, clickY);
  await assertTrustedClickOn(page, locator);
}
async function confirmPortfolio(page, { name = 'Main', ltv = '70', assets = [['BTC', '1']] } = {}) {
  await page.locator('#portfolio-name').fill(name);
  for (let index = 0; index < assets.length; index++) {
    if (index > 0) await activate(page, '#add-asset');
    const row = page.locator('#asset-list .entry-card').nth(index);
    await chooseAsset(row, assets[index][0]);
    await row.locator('[data-field="quantity"]').fill(assets[index][1]);
  }
  await page.locator('#current-ltv').fill(ltv);
  await activate(page, '#confirm-portfolio');
  if (!(await page.locator('#monitor-screen').isVisible())) {
    const diagnostics = await page.evaluate(() => ({
      error: document.querySelector('#editor-error').textContent,
      errorHidden: document.querySelector('#editor-error').hidden,
      ticker: document.querySelector('[data-field="coin"]')?.value,
      quantity: document.querySelector('[data-field="quantity"]')?.value,
      ltv: document.querySelector('#current-ltv').value,
      stored: localStorage.getItem('bybit-ltv-calculator.current.v4')
    }));
    throw new Error(`Financial confirmation did not leave the editor: ${JSON.stringify(diagnostics)}`);
  }
  await expect(page.locator('#monitor-screen')).toBeVisible();
  await expect(page.locator('#metric-ltv')).not.toHaveText('—');
}
async function setTheme(page, theme) {
  const root = page.locator('html');
  if (await root.getAttribute('data-theme') !== theme) await activate(page, '#theme-toggle');
  await expect(root).toHaveAttribute('data-theme', theme);
}
async function confirmLegacyV3Portfolio(page, { ltv = '70', assets = [['BTC', '0.5'], ['ETH', '2']] } = {}) {
  await expect(page.locator('#market-status-text')).toContainText(/XAUT|assets|активов|aktywa/i);
  await expect(page.locator('#asset-list .entry-card')).toHaveCount(1);
  for (let index = 0; index < assets.length; index++) {
    if (index > 0) await activate(page, '#add-asset');
    const row = page.locator('#asset-list .entry-card').nth(index);
    await chooseAsset(row, assets[index][0]);
    await row.locator('[data-field="quantity"]').fill(assets[index][1]);
  }
  await page.locator('#current-ltv').fill(ltv);
  await activate(page, '#confirm-reference');
  await expect(page.locator('#liquidation-prices .threshold-card')).toHaveCount(assets.length * 3);
}
async function createSecondPortfolio(page, { name = 'Second', coin = 'ETH', quantity = '10', ltv = '70' } = {}) {
  const plus = page.locator('#add-portfolio');
  await activate(page, plus);
  await confirmPortfolio(page, { name, ltv, assets: [[coin, quantity]] });
}

test('joint monitor calculates the 70% BTC control and uses compact rows instead of asset cards', async ({ page }) => {
  const { errors } = await start(page);
  await confirmPortfolio(page, { name: 'BTC position', ltv: '70', assets: [['BTC', '1']] });
  await expect(page.locator('#metric-ltv')).toContainText('70');
  const joint = await page.locator('#joint-risk .risk-column-value').allTextContents();
  expect(joint[0]).toMatch(/17[,.]65%/);
  expect(joint[1]).toMatch(/24[,.]73%/);
  expect(joint[2]).toMatch(/26[,.]32%/);
  await expect(page.locator('#monitor-assets .asset-row')).toHaveCount(1);
  await expect(page.locator('#monitor-assets .asset-risk-card')).toHaveCount(0);
  await expect(page.locator('#monitor-assets .liquidation-price')).toContainText(/67[ ., ]789/);
  await expect(page.locator('#monitor-critical')).toBeHidden();
  expect(errors).toEqual([]);
});

test('joint threshold columns show gross USD collateral values from the unrounded solver multipliers', async ({ page }) => {
  const { errors } = await start(page, { prices: { BTC: 100000 } });
  await page.locator('#language').selectOption('en');
  await confirmPortfolio(page, { name: 'Threshold values', ltv: '70', assets: [['BTC', '1']] });
  await expect(page.locator('#joint-risk .risk-column-gross-value')).toHaveText(['$82,353', '$75,269', '$73,684']);
  await expect(page.locator('#joint-risk .risk-column-value')).toHaveText(['−17.65%', '−24.73%', '−26.32%']);
  await expect(page.locator('#joint-risk .risk-column-gross-value')).toHaveCount(3);
  expect(errors).toEqual([]);
});

test('threshold gross values account for a downward crossing of the XAUT collateral tier', async ({ page }) => {
  const { errors } = await start(page);
  await page.locator('#language').selectOption('en');
  await confirmPortfolio(page, { name: 'Tier crossing', ltv: '70', assets: [['XAUT', '60']] });
  await expect(page.locator('#joint-risk .risk-column-gross-value')).toHaveText(['$172,484', '$157,646', '$154,327']);
  expect(errors).toEqual([]);
});

test('threshold gross values update with market prices and portfolio selection', async ({ page }) => {
  const { errors, api } = await start(page, { prices: { BTC: 100000, ETH: 4000 }, ratios: { BTC: 0.95, ETH: 0.8 } });
  await page.locator('#language').selectOption('en');
  await confirmPortfolio(page, { name: 'Main', ltv: '70', assets: [['BTC', '1'], ['ETH', '10']] });
  const initialValues = await page.locator('#joint-risk .risk-column-gross-value').allTextContents();
  api.setPrice('ETH', 8000);
  await activate(page, '#refresh-market');
  await expect.poll(api.requestCount).toBe(6);
  await expect(page.locator('#monitor-assets .current-price').nth(1)).toContainText('8,000');
  const refreshedValues = await page.locator('#joint-risk .risk-column-gross-value').allTextContents();
  expect(refreshedValues).not.toEqual(initialValues);

  await createSecondPortfolio(page, { name: 'Second', coin: 'XRP', quantity: '1000', ltv: '65' });
  const secondValues = await page.locator('#joint-risk .risk-column-gross-value').allTextContents();
  expect(secondValues).not.toEqual(refreshedValues);
  await activate(page, page.locator('#portfolio-tabs [data-portfolio-id]').first());
  await expect(page.locator('#joint-risk .risk-column-gross-value')).toHaveText(refreshedValues);
  expect(errors).toEqual([]);
});

test('threshold gross values are dashes for no-risk, reached, and unavailable states', async ({ page }) => {
  const { errors, api } = await start(page);
  await page.locator('#language').selectOption('en');
  await confirmPortfolio(page, { name: 'No debt', ltv: '0', assets: [['BTC', '1']] });
  await expect(page.locator('#joint-risk .risk-column-value')).toHaveText(['No risk', 'No risk', 'No risk']);
  await expect(page.locator('#joint-risk .risk-column-gross-value')).toHaveText(['—', '—', '—']);

  await createSecondPortfolio(page, { name: 'Reached', coin: 'ETH', quantity: '1', ltv: '96' });
  await expect(page.locator('#joint-risk .risk-column-value')).toHaveText([
    'Threshold reached at current LTV', 'Threshold reached at current LTV', 'Threshold reached at current LTV'
  ]);
  await expect(page.locator('#joint-risk .risk-column-gross-value')).toHaveText(['—', '—', '—']);

  await activate(page, page.locator('#portfolio-tabs [data-portfolio-id]').first());
  api.setOffline(true);
  await activate(page, '#refresh-market');
  await expect(page.locator('#metric-ltv')).toHaveText('—');
  await expect(page.locator('#joint-risk .risk-column-gross-value')).toHaveText(['—', '—', '—']);
  expect(errors).toEqual([]);
});

for (const baseline of CACHE_UPGRADE_RELEASES) {
  test(`cached ${baseline.name} profile upgrades from pinned ${baseline.commit.slice(0, 7)} without clearing cache or financial storage`, async ({ browser }) => {
    const server = await startCacheUpgradeServer(path.join(projectRoot, 'dist'), baseline);
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const errors = [];
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await installFetchBybitMock(page);
      await page.goto(server.url);
      let sourceFinancials;
      let sourceStorage;
      if (baseline.name === 'v3') {
        await confirmLegacyV3Portfolio(page);
        sourceStorage = await page.evaluate(() => localStorage.getItem('bybit-ltv-calculator.current.v3'));
        const v3Record = JSON.parse(sourceStorage);
        sourceFinancials = {
          ltvInput: v3Record.ltvInput,
          reference: v3Record.reference,
          collateral: v3Record.portfolio.collateral.map(({ id, coin, quantity }) => ({ id, coin, quantity }))
        };
        expect(v3Record.schemaVersion).toBe(3);
      } else {
        await expect(page.locator('#editor-market-status.ok')).toBeVisible();
        await confirmPortfolio(page, { name: 'Cached F5 portfolio', ltv: '70', assets: [['BTC', '0.5'], ['ETH', '2']] });
        sourceStorage = await page.evaluate(() => localStorage.getItem('bybit-ltv-calculator.current.v4'));
        const v4Store = JSON.parse(sourceStorage);
        const v4Record = v4Store.portfolios[0];
        sourceFinancials = {
          ltvInput: v4Record.ltvInput,
          reference: v4Record.reference,
          collateral: v4Record.portfolio.collateral.map(({ id, coin, quantity }) => ({ id, coin, quantity }))
        };
        expect(v4Record.name).toBe('Cached F5 portfolio');
      }
      expect(sourceFinancials.collateral).toHaveLength(2);
      expect(sourceFinancials.reference.debtValue).toBeGreaterThan(0);
      expect(server.requests.some((request) => request.release === 'previous' && request.pathname === '/styles.css')).toBe(true);
      expect(server.requests.some((request) => request.release === 'previous' && request.pathname === '/src/app.js')).toBe(true);

      server.useCurrentVersion();
      const response = await page.reload({ waitUntil: 'domcontentloaded' });
      expect(response?.status()).toBe(200);
      await expect(page.locator('#monitor-screen')).toBeVisible();
      await expect(page.locator('#market-status.ok')).toBeVisible();
      await expect(page.locator('#startup-error')).toBeHidden();
      await expect(page.locator('#metric-ltv')).toContainText('70');

      const migrated = await page.evaluate(() => ({
        v3Raw: localStorage.getItem('bybit-ltv-calculator.current.v3'),
        v4Raw: localStorage.getItem('bybit-ltv-calculator.current.v4')
      }));
      if (baseline.name === 'v3') expect(migrated.v3Raw).toBe(sourceStorage);
      const nextStore = JSON.parse(migrated.v4Raw);
      const nextRecord = nextStore.portfolios[0];
      expect(nextRecord.ltvInput).toBe(sourceFinancials.ltvInput);
      expect(nextRecord.reference).toEqual(sourceFinancials.reference);
      expect(nextRecord.reference.debtValue).toBe(sourceFinancials.reference.debtValue);
      expect(nextRecord.portfolio.collateral.map(({ id, coin, quantity }) => ({ id, coin, quantity }))).toEqual(sourceFinancials.collateral);

      const runtime = await page.evaluate(() => ({
        assetDirectory: new URL(document.querySelector('link[rel="stylesheet"]').href).pathname.match(/\/assets\/([a-f0-9]{64})\//)?.[1],
        resources: performance.getEntriesByType('resource').map((entry) => new URL(entry.name).pathname)
          .filter((name) => name.endsWith('.js') || name.endsWith('.css'))
      }));
      expect(runtime.assetDirectory).toMatch(/^[a-f0-9]{64}$/);
      expect(runtime.resources.filter((name) => name.endsWith('.js')).length).toBeGreaterThanOrEqual(6);
      expect(runtime.resources.every((name) => name.startsWith(`/assets/${runtime.assetDirectory}/`))).toBe(true);
      const currentAssetRequests = server.requests.filter((request) => request.release === 'current'
        && (request.pathname.endsWith('.js') || request.pathname.endsWith('.css')));
      expect(currentAssetRequests.length).toBeGreaterThanOrEqual(7);
      expect(currentAssetRequests.every((request) => request.pathname.startsWith(`/assets/${runtime.assetDirectory}/`))).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      await server.close();
    }
  });
}

test('initialization failure leaves a clear localized recovery message instead of an empty screen', async ({ page }) => {
  const errors = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.addInitScript(() => {
    const getElementById = document.getElementById.bind(document);
    document.getElementById = (id) => id === 'language' ? null : getElementById(id);
  });
  await page.goto('/');
  await expect.poll(() => errors.some((message) => message.includes('Calculator initialization failed'))).toBe(true);
  await expect(page.locator('#startup-error')).toBeVisible();
  await expect(page.locator('#startup-error')).toContainText('Не удалось запустить калькулятор');
  await expect(page.locator('#startup-error a')).toBeVisible();
  await expect(page.locator('#monitor-screen')).toBeHidden();
  await expect(page.locator('#editor-screen')).toBeHidden();
});

test('a missing imported JavaScript module leaves the static recovery message visible', async ({ page }) => {
  await page.route(/\/assets\/[a-f0-9]{64}\/src\/math\.js$/, (route) => route.abort());
  await page.goto('/');
  await expect(page.locator('#startup-error')).toBeVisible();
  await expect(page.locator('#startup-error')).toContainText('Не удалось запустить калькулятор');
  await expect(page.locator('#startup-error a')).toBeVisible();
  await expect(page.locator('#monitor-screen')).toBeHidden();
  await expect(page.locator('#editor-screen')).toBeHidden();
});

test('portfolio tabs and the fixed add button work at 320, 360, 390, and 430 pixel widths', async ({ browser }) => {
  for (const width of [320, 360, 390, 430]) {
    const page = await browser.newPage({ viewport: { width, height: 780 } });
    const { errors } = await start(page);
    await page.locator('#language').selectOption('en');
    await confirmPortfolio(page, { name: 'First', ltv: '60', assets: [['BTC', '1']] });
    await expect(page.locator('#portfolio-tabs')).toBeVisible();
    await expect(page.locator('#portfolio-tabs [data-portfolio-id]')).toHaveCount(1);
    const add = page.locator('#add-portfolio');
    await expect(add).toBeVisible();
    await expect(add).toBeEnabled();
    await expect(add).toHaveAttribute('aria-label', 'Add portfolio');
    await activate(page, add);
    await expect(page.locator('#editor-screen')).toBeVisible();
    await expect(page.locator('#portfolio-tabs')).toBeHidden();
    await expect(add).toBeHidden();
    await confirmPortfolio(page, { name: `Second ${width}`, ltv: '65', assets: [['ETH', '2']] });
    await expect(page.locator('#portfolio-tabs [data-portfolio-id]')).toHaveCount(2);
    await expect(add).toHaveAttribute('aria-label', 'Add portfolio');
    await expect(add).toBeVisible();
    await expect(add).toBeEnabled();
    const position = await page.evaluate(() => {
      const nav = document.querySelector('#portfolio-tabs').getBoundingClientRect();
      const button = document.querySelector('#add-portfolio').getBoundingClientRect();
      return { navRight: nav.right, buttonRight: button.right, width: button.width, height: button.height, documentWidth: document.documentElement.scrollWidth };
    });
    expect(position.buttonRight).toBeCloseTo(position.navRight, 0);
    expect(position.width).toBe(44);
    expect(position.height).toBe(44);
    expect(position.documentWidth).toBeLessThanOrEqual(width);
    expect(errors).toEqual([]);
    await page.close();
  }
});

test('long portfolio names remain selectable and only the tab list scrolls', async ({ page }) => {
  const { errors } = await start(page);
  await page.setViewportSize({ width: 320, height: 640 });
  const firstName = 'Primary long portfolio name for mobile display and scrolling';
  const secondName = 'Second portfolio with a longer descriptive name';
  await confirmPortfolio(page, { name: firstName, ltv: '60', assets: [['BTC', '1']] });
  await createSecondPortfolio(page, { name: secondName, coin: 'ETH', quantity: '2', ltv: '65' });
  await expect(page.locator('#portfolio-tabs [data-portfolio-id].active')).toHaveAttribute('title', secondName);
  await activate(page, page.locator('#portfolio-tabs [data-portfolio-id]').first());
  await expect(page.locator('#portfolio-tabs [data-portfolio-id].active')).toHaveAttribute('title', firstName);
  const layout = await page.evaluate(() => {
    const root = document.querySelector('#portfolio-tabs').getBoundingClientRect();
    const list = document.querySelector('#portfolio-tab-list').getBoundingClientRect();
    const active = document.querySelector('#portfolio-tabs [data-portfolio-id].active').getBoundingClientRect();
    const plus = document.querySelector('#add-portfolio').getBoundingClientRect();
    return { viewport: innerWidth, documentWidth: document.documentElement.scrollWidth, rootRight: root.right, listLeft: list.left, listRight: list.right, activeLeft: active.left, activeRight: active.right, plusRight: plus.right, plusWidth: plus.width };
  });
  expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewport);
  expect(layout.plusWidth).toBe(44);
  expect(layout.plusRight).toBeCloseTo(layout.rootRight, 0);
  expect(layout.activeLeft).toBeGreaterThanOrEqual(layout.listLeft - 1);
  expect(layout.activeRight).toBeLessThanOrEqual(layout.listRight + 1);
  expect(errors).toEqual([]);
});

test('theme toggle persists after reload and does not change an editor draft', async ({ page }) => {
  const { errors } = await start(page);
  await page.locator('#language').selectOption('en');
  await confirmPortfolio(page, { name: 'Confirmed name', ltv: '70', assets: [['BTC', '1']] });
  const savedBefore = await page.evaluate(() => localStorage.getItem('bybit-ltv-calculator.current.v4'));
  await activate(page, '#edit-open');
  await page.locator('#portfolio-name').fill('Unconfirmed draft name');
  await page.locator('#current-ltv').fill('72');
  await activate(page, '#theme-toggle');
  await expect(page.locator('#editor-screen')).toBeVisible();
  await expect(page.locator('#portfolio-name')).toHaveValue('Unconfirmed draft name');
  await expect(page.locator('#current-ltv')).toHaveValue('72');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await page.evaluate(() => localStorage.getItem('bybit-ltv-calculator.current.v4'))).toBe(savedBefore);
  await expect(page.locator('#theme-toggle')).toHaveAttribute('aria-label', 'Switch to dark theme');
  await page.reload();
  await expect(page.locator('#monitor-screen')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('#portfolio-tabs [data-portfolio-id]')).toHaveText(['Confirmed name']);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0].reference.ltv)).toBe(70);
  expect(errors).toEqual([]);
});

test('real pointer clicks and touchscreen taps activate the theme, refresh, add, and portfolio controls', async ({ browser, page }) => {
  const mousePage = page;
  const mouseRun = await start(mousePage);
  await mousePage.locator('#language').selectOption('en');
  await confirmPortfolio(mousePage, { name: 'Mouse first', ltv: '60', assets: [['BTC', '1']] });

  await pointerClick(mousePage, '#theme-toggle');
  await expect(mousePage.locator('html')).toHaveAttribute('data-theme', 'light');
  await pointerClick(mousePage, '#theme-toggle');
  await expect(mousePage.locator('html')).toHaveAttribute('data-theme', 'dark');
  let requests = mouseRun.api.requestCount();
  await pointerClick(mousePage, '#refresh-market');
  await expect.poll(() => mouseRun.api.requestCount(), { timeout: 4000 }).toBeGreaterThan(requests);
  await pointerClick(mousePage, '#add-portfolio');
  await expect(mousePage.locator('#editor-screen')).toBeVisible();
  await confirmPortfolio(mousePage, { name: 'Mouse second', ltv: '65', assets: [['ETH', '2']] });
  await pointerClick(mousePage, mousePage.locator('#portfolio-tabs [data-portfolio-id]').first());
  await expect(mousePage.locator('#portfolio-tabs [data-portfolio-id].active')).toHaveText('Mouse first');
  expect(mouseRun.errors).toEqual([]);

  const touchContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const touchPage = await touchContext.newPage();
  const touchRun = await start(touchPage);
  await touchPage.locator('#language').selectOption('en');
  await confirmPortfolio(touchPage, { name: 'Touch first', ltv: '60', assets: [['BTC', '1']] });

  requests = touchRun.api.requestCount();
  await tap(touchPage, '#refresh-market');
  await expect.poll(() => touchRun.api.requestCount()).toBe(requests + 3);
  await tap(touchPage, '#theme-toggle');
  await expect(touchPage.locator('html')).toHaveAttribute('data-theme', 'light');
  await tap(touchPage, '#theme-toggle');
  await expect(touchPage.locator('html')).toHaveAttribute('data-theme', 'dark');
  await tap(touchPage, '#add-portfolio');
  await expect(touchPage.locator('#editor-screen')).toBeVisible();
  await confirmPortfolio(touchPage, { name: 'Touch second', ltv: '65', assets: [['ETH', '2']] });
  await tap(touchPage, touchPage.locator('#portfolio-tabs [data-portfolio-id]').first());
  await expect(touchPage.locator('#portfolio-tabs [data-portfolio-id].active')).toHaveText('Touch first');
  expect(touchRun.errors).toEqual([]);
  await touchContext.close();
});

test('portfolio navigation stays visible for one portfolio and returns to an empty editor after deletion', async ({ page }) => {
  const { errors } = await start(page);
  await expect(page.locator('#portfolio-tabs')).toBeHidden();
  await expect(page.locator('#add-portfolio')).toBeHidden();
  await confirmPortfolio(page, { name: 'First portfolio', ltv: '60', assets: [['BTC', '1']] });
  await expect(page.locator('#portfolio-tabs')).toBeVisible();
  await expect(page.locator('#portfolio-tabs [data-portfolio-id]')).toHaveText(['First portfolio']);
  await createSecondPortfolio(page, { name: 'Second portfolio', coin: 'ETH', quantity: '2', ltv: '65' });
  await expect(page.locator('#portfolio-tabs [data-portfolio-id]')).toHaveCount(2);
  await activate(page, '#edit-open');
  await activate(page, '#delete-open');
  await activate(page, '#delete-confirm-button');
  await expect(page.locator('#portfolio-tabs')).toBeVisible();
  await expect(page.locator('#portfolio-tabs [data-portfolio-id]')).toHaveText(['First portfolio']);
  await expect(page.locator('#add-portfolio')).toBeVisible();
  await activate(page, '#edit-open');
  await activate(page, '#delete-open');
  await activate(page, '#delete-confirm-button');
  await expect(page.locator('#editor-screen')).toBeVisible();
  await expect(page.locator('#portfolio-tabs')).toBeHidden();
  await expect(page.locator('#add-portfolio')).toBeHidden();
  expect(errors).toEqual([]);
});

test('asset details preserve the individual-solver limit when that asset cannot reach a threshold at zero', async ({ page }) => {
  const { errors } = await start(page, { ratios: { BTC: 0 } });
  await confirmPortfolio(page, { name: 'Joint position', ltv: '50', assets: [['BTC', '1'], ['ETH', '10']] });
  await activate(page, page.locator('#monitor-assets .asset-row').first().locator('[data-action="toggle-asset-details"]'));
  await expect(page.locator('#monitor-assets .asset-details-content').first()).toContainText('Падения только этого актива до нуля недостаточно');
  expect(errors).toEqual([]);
});

test('expanded asset details show actual zero values and dashes for unavailable market values', async ({ page }) => {
  const { errors, api } = await start(page);
  await page.locator('#language').selectOption('en');
  await confirmPortfolio(page, { name: 'Zero and missing details', ltv: '70', assets: [['BTC', '0'], ['ETH', '1']] });
  const btcRow = page.locator('#monitor-assets .asset-row').first();
  await activate(page, btcRow.locator('[data-action="toggle-asset-details"]'));
  const values = page.locator('#monitor-assets .asset-details-content > div > strong');
  await expect(values).toHaveText(['0', '$0.00', '$0.00']);

  api.setOffline(true);
  await activate(page, '#refresh-market');
  await expect(page.locator('#metric-ltv')).toHaveText('—');
  await expect(page.locator('#monitor-assets .asset-details-row')).toHaveCount(1);
  await expect(values).toHaveText(['0', '—', '—']);
  expect(errors).toEqual([]);
});

test('five-asset compact portfolio displays the joint scenario, tabs, responsive layout, and captures review screenshots', async ({ page }) => {
  const { errors } = await start(page);
  const riskColors = {
    dark: ['rgb(250, 204, 21)', 'rgb(251, 146, 60)', 'rgb(239, 68, 68)'],
    light: ['rgb(161, 98, 7)', 'rgb(194, 65, 12)', 'rgb(220, 38, 38)']
  };
  const assets = [['BTC', '0.5'], ['ETH', '10'], ['SOL', '100'], ['XRP', '5000'], ['XAUT', '1']];
  await confirmPortfolio(page, { name: 'Основной', ltv: '70', assets });
  await createSecondPortfolio(page, { name: 'Портфель 2', coin: 'ETH', quantity: '2', ltv: '65' });
  await activate(page, page.locator('#portfolio-tabs [data-portfolio-id]').first());
  await expect(page.locator('#monitor-assets .asset-row')).toHaveCount(5);
  await expect(page.locator('.asset-table thead th')).toHaveCount(3);
  await expect(page.locator('#monitor-assets .asset-row').first().locator('td')).toHaveCount(3);
  await expect(page.locator('#portfolio-tabs [data-portfolio-id]')).toHaveCount(2);
  await expect(page.locator('.joint-risk h2')).toContainText(/USD/);
  for (const locale of ['ru', 'en', 'uk', 'pl']) {
    await page.locator('#language').selectOption(locale);
    for (const theme of ['dark', 'light']) {
      await setTheme(page, theme);
      const thresholdAmountStyles = await page.locator('#joint-risk .risk-column-gross-value').evaluateAll((elements) => elements.map((element) => {
        const style = getComputedStyle(element);
        return { fontSize: style.fontSize, fontWeight: style.fontWeight, color: style.color };
      }));
      expect(thresholdAmountStyles).toEqual(riskColors[theme].map((color) => ({ fontSize: '18px', fontWeight: '600', color })));
      for (const [width, height] of [[320, 568], [360, 640], [390, 700], [430, 780], [1280, 900]]) {
        await page.setViewportSize({ width, height });
        const size = await page.evaluate(() => ({
          viewport: innerWidth, document: document.documentElement.scrollWidth, body: document.body.scrollWidth,
          pricesOverflow: [...document.querySelectorAll('#monitor-assets .asset-price')].some((element) => element.scrollWidth > element.clientWidth + 1),
          tableColumns: [...document.querySelectorAll('.asset-table thead th')].map((element) => element.getBoundingClientRect().width),
          headerControls: [...document.querySelectorAll('#refresh-market, #theme-toggle, #language')].map((element) => ({ width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height })),
          headerIcons: [...document.querySelectorAll('#refresh-market svg, #theme-toggle svg')].filter((element) => !element.hasAttribute('hidden')).map((element) => ({ width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height })),
          shortAssetTargets: [...document.querySelectorAll('#monitor-assets .asset-summary')]
            .filter((element) => element.getBoundingClientRect().height < 44)
            .map((element) => element.getBoundingClientRect().toJSON()),
          unsupportedTypography: [...document.querySelectorAll('html, body, body *')]
            .filter((element) => element.getClientRects().length)
            .map((element) => {
              const style = getComputedStyle(element);
              return { fontSize: Number.parseFloat(style.fontSize), fontWeight: Number.parseInt(style.fontWeight, 10), lineHeight: Number.parseFloat(style.lineHeight) };
            })
            .filter(({ fontSize, fontWeight, lineHeight }) => {
              const matchedSize = [15, 18, 32].find((allowed) => Math.abs(fontSize - allowed) < 0.02);
              const ratio = matchedSize === 15 ? 1.3 : matchedSize === 18 ? 1.25 : matchedSize === 32 ? 1.1 : null;
              return ratio === null || ![400, 600, 700].includes(fontWeight) || Math.abs(lineHeight - matchedSize * ratio) > 0.03;
            }),
          offenders: [...document.querySelectorAll('body *')]
            .filter((element) => element.getClientRects().length && !element.matches('.portfolio-tabs') && !element.closest('.portfolio-tabs'))
            .map((element) => ({ node: `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${element.className && typeof element.className === 'string' ? `.${element.className.trim().replaceAll(' ', '.')}` : ''}`, rect: element.getBoundingClientRect().toJSON(), scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }))
            .filter((item) => item.rect.right > innerWidth + 1).sort((a, b) => b.rect.right - a.rect.right).slice(0, 8),
          rightEdge: Math.max(...[...document.querySelectorAll('body *')]
            .filter((element) => element.getClientRects().length && !element.matches('.portfolio-tabs') && !element.closest('.portfolio-tabs'))
            .map((element) => element.getBoundingClientRect().right))
        }));
        expect(size.document).toBeLessThanOrEqual(size.viewport + 1);
        expect(size.body).toBeLessThanOrEqual(size.viewport + 1);
        expect(size.pricesOverflow).toBe(false);
        expect(size.unsupportedTypography, JSON.stringify({ width, locale, theme, typography: size.unsupportedTypography })).toEqual([]);
        expect(size.tableColumns).toHaveLength(3);
        expect(size.headerControls).toHaveLength(3);
        for (const control of size.headerControls) {
          expect(control.width).toBe(44);
          expect(control.height).toBe(44);
        }
        for (const icon of size.headerIcons) {
          expect(icon.width).toBe(24);
          expect(icon.height).toBe(24);
        }
        expect(size.shortAssetTargets).toEqual([]);
        const tableWidth = size.tableColumns.reduce((sum, width) => sum + width, 0);
        expect(size.tableColumns[0] / tableWidth).toBeCloseTo(0.4, 1);
        expect(size.tableColumns[1] / tableWidth).toBeCloseTo(0.3, 1);
        expect(size.tableColumns[2] / tableWidth).toBeCloseTo(0.3, 1);
        const columnLabels = await page.locator('.asset-table thead th').allTextContents();
        expect(columnLabels).toHaveLength(3);
        expect(columnLabels.join(' ')).not.toMatch(/Entry|Вход|Вхід|Wejście/i);
        expect(size.rightEdge, JSON.stringify({ width, locale, theme, offenders: size.offenders })).toBeLessThanOrEqual(size.viewport + 1);
        const maxMonitorHeight = width === 390 && height === 700 ? 840
          : width === 430 && height === 780 ? 920
            : width === 1280 && height === 900 ? 900 : null;
        if (maxMonitorHeight !== null) {
          const heightInfo = await page.evaluate(() => ({
            scroll: document.documentElement.scrollHeight,
            viewport: innerWidth,
            viewportHeight: innerHeight
          }));
          expect(heightInfo.scroll, JSON.stringify({ width, height, locale, theme, maxMonitorHeight, heightInfo }))
            .toBeLessThanOrEqual(maxMonitorHeight);
        }
      }
    }
  }
  await page.setViewportSize({ width: 390, height: 700 });
  await page.locator('#language').selectOption('ru');
  await setTheme(page, 'dark');
  await page.locator('html').screenshot({ path: '/tmp/bybit-ltv-f5-monitor-dark.png' });
  await activate(page, '#edit-open');
  await page.screenshot({ path: '/tmp/bybit-ltv-f5-editor.png', fullPage: true });
  await activate(page, '#cancel-edit');
  await setTheme(page, 'light');
  await page.locator('html').screenshot({ path: '/tmp/bybit-ltv-f5-monitor-light.png' });
  expect(errors).toEqual([]);
});

test('typography stays on the 15/18/32 px scale and the editor actions remain usable in one row', async ({ page }) => {
  const { errors } = await start(page);
  await confirmPortfolio(page, { name: 'Typography', ltv: '70', assets: [['BTC', '1']] });
  await activate(page, '#edit-open');

  for (const locale of ['ru', 'en', 'uk', 'pl']) {
    await page.locator('#language').selectOption(locale);
    for (const theme of ['dark', 'light']) {
      await setTheme(page, theme);
      for (const [width, height] of [[320, 568], [360, 640], [390, 700], [430, 780], [1280, 900]]) {
        await page.setViewportSize({ width, height });
        const editorMetrics = await page.evaluate(() => {
          const allowedSizes = [15, 18, 32];
          const allowedWeights = [400, 600, 700];
          const elements = [...document.querySelectorAll('html, body, body *')]
            .filter((element) => element.getClientRects().length)
            .map((element) => {
              const style = getComputedStyle(element);
              return { size: Number.parseFloat(style.fontSize), weight: Number.parseInt(style.fontWeight, 10), lineHeight: Number.parseFloat(style.lineHeight) };
            });
          const actionRow = document.querySelector('.editor-actions');
          const buttons = [...actionRow.querySelectorAll('button:not([hidden])')].map((element) => ({
            id: element.id,
            rect: element.getBoundingClientRect().toJSON(),
            label: element.getAttribute('aria-label'),
            title: element.title,
            text: element.textContent.trim()
          }));
          const remove = document.querySelector('#delete-open');
          return {
            viewport: innerWidth,
            documentWidth: document.documentElement.scrollWidth,
            bodyWidth: document.body.scrollWidth,
            invalidSizes: elements.filter(({ size }) => !allowedSizes.some((allowed) => Math.abs(size - allowed) < 0.02)),
            invalidWeights: elements.filter(({ weight }) => !allowedWeights.includes(weight)),
            invalidLineHeights: elements.filter(({ size, lineHeight }) => {
              const match = allowedSizes.find((allowed) => Math.abs(size - allowed) < 0.02);
              const ratio = match === 15 ? 1.3 : match === 18 ? 1.25 : match === 32 ? 1.1 : null;
              return ratio === null || Math.abs(lineHeight - match * ratio) > 0.03;
            }),
            buttons,
            actionRow: actionRow.getBoundingClientRect().toJSON(),
            deleteButton: remove.getBoundingClientRect().toJSON(),
            deleteBorder: getComputedStyle(remove).borderTopColor,
            deleteText: getComputedStyle(remove).color
          };
        });
        expect(editorMetrics.invalidSizes, JSON.stringify({ width, locale, theme, editorMetrics })).toEqual([]);
        expect(editorMetrics.invalidWeights, JSON.stringify({ width, locale, theme, editorMetrics })).toEqual([]);
        expect(editorMetrics.invalidLineHeights, JSON.stringify({ width, locale, theme, editorMetrics })).toEqual([]);
        expect(editorMetrics.documentWidth).toBeLessThanOrEqual(width + 1);
        expect(editorMetrics.bodyWidth).toBeLessThanOrEqual(width + 1);
        expect(editorMetrics.buttons.map(({ id }) => id)).toEqual(['cancel-edit', 'save-name', 'confirm-portfolio']);
        expect(editorMetrics.buttons.map(({ rect }) => rect.top).every((top) => Math.abs(top - editorMetrics.buttons[0].rect.top) < 1)).toBe(true);
        expect(editorMetrics.buttons.every(({ rect }) => rect.height >= 44)).toBe(true);
        expect(editorMetrics.buttons.every(({ label, title, text }) => label && title === label && label.trim() !== text)).toBe(true);
        expect(Math.abs(editorMetrics.deleteButton.width - editorMetrics.actionRow.width)).toBeLessThan(1);
        expect(editorMetrics.deleteButton.height).toBeGreaterThanOrEqual(44);
        expect(editorMetrics.deleteBorder).toBe(editorMetrics.deleteText);
      }
    }
  }

  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0].reference);
  await page.locator('#portfolio-name').fill('Typography renamed');
  await activate(page, '#save-name');
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0]);
  expect(after.name).toBe('Typography renamed');
  expect(after.reference).toEqual(before);
  await activate(page, '#edit-open');
  await activate(page, '#delete-open');
  await expect(page.locator('#delete-confirm')).toBeVisible();
  await activate(page, '#delete-cancel-button');
  await expect(page.locator('#delete-confirm')).toBeHidden();
  const preservedStore = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')));
  expect(preservedStore.portfolios).toHaveLength(1);
  expect(preservedStore.portfolios[0].name).toBe('Typography renamed');
  expect(errors).toEqual([]);
});

test('several portfolios keep independent LTV and debt, rename preserves reference, cancel discards the draft', async ({ page }) => {
  const { errors } = await start(page);
  await confirmPortfolio(page, { name: 'Bitcoin', ltv: '50', assets: [['BTC', '1']] });
  const first = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0]);
  await createSecondPortfolio(page, { name: 'Ether', coin: 'ETH', quantity: '10', ltv: '70' });
  const all = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')));
  expect(all.portfolios).toHaveLength(2);
  expect(all.portfolios[0].reference.debtValue).toBe(first.reference.debtValue);
  expect(all.portfolios[1].reference.debtValue).not.toBe(first.reference.debtValue);
  await activate(page, page.locator('#portfolio-tabs [data-portfolio-id]').first());
  await expect(page.locator('#metric-ltv')).toContainText('50');
  await activate(page, '#edit-open');
  await page.locator('#portfolio-name').fill('Renamed');
  await activate(page, '#save-name');
  const afterRename = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0]);
  expect(afterRename.name).toBe('Renamed');
  expect(afterRename.reference.debtValue).toBe(first.reference.debtValue);
  expect(afterRename.reference.prices).toEqual(first.reference.prices);
  await activate(page, '#edit-open');
  await page.locator('#current-ltv').fill('80');
  await page.locator('#asset-list [data-field="quantity"]').fill('2');
  const beforeCancel = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0]);
  expect(beforeCancel.reference.debtValue).toBe(first.reference.debtValue);
  expect(beforeCancel.portfolio.collateral[0].quantity).toBe(1);
  await activate(page, '#cancel-edit');
  await expect(page.locator('#monitor-screen')).toBeVisible();
  const afterCancel = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0]);
  expect(afterCancel.reference.debtValue).toBe(first.reference.debtValue);
  expect(afterCancel.portfolio.collateral[0].quantity).toBe(1);
  await activate(page, '#edit-open');
  await page.locator('#current-ltv').fill('60');
  await page.locator('#asset-list [data-field="quantity"]').fill('2');
  await activate(page, '#confirm-portfolio');
  const recommitted = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0]);
  expect(recommitted.reference.debtValue).toBeCloseTo(104880, 7);
  expect(recommitted.reference.prices).toEqual(first.reference.prices);
  expect(recommitted.portfolio.collateral[0].quantity).toBe(2);
  expect(errors).toEqual([]);
});

test('renaming an unconfirmed record preserves its original financial reference and stays in editing mode', async ({ page }) => {
  const { errors } = await start(page);
  await confirmPortfolio(page, { name: 'Legacy', ltv: '50', assets: [['BTC', '1']] });
  await page.evaluate(() => {
    const key = 'bybit-ltv-calculator.current.v4';
    const store = JSON.parse(localStorage.getItem(key));
    store.portfolios[0].reference.signature = '[]';
    localStorage.setItem(key, JSON.stringify(store));
  });
  await page.reload();
  await expect(page.locator('#editor-screen')).toBeVisible();
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0]);
  await page.locator('#portfolio-name').fill('Renamed only');
  await activate(page, '#save-name');
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0]);
  expect(after.name).toBe('Renamed only');
  expect(after.reference).toEqual(before.reference);
  await expect(page.locator('#editor-screen')).toBeVisible();
  expect(errors).toEqual([]);
});

test('explicitly reconfirming the same LTV captures changed market prices and recalculates debt', async ({ page }) => {
  const { errors, api } = await start(page);
  await confirmPortfolio(page, { name: 'BTC', ltv: '70', assets: [['BTC', '1']] });
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0].reference);
  api.setPrice('BTC', 100000);
  await activate(page, '#refresh-market');
  await expect(page.locator('#monitor-assets .current-price')).toContainText(/100[\s\u00a0\u202f]?000/);
  const stillConfirmed = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0].reference);
  expect(stillConfirmed).toEqual(before);
  await activate(page, '#edit-open');
  await expect(page.locator('#current-ltv')).toHaveValue('70');
  await page.waitForTimeout(2);
  await activate(page, '#confirm-portfolio');
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0]);
  expect(after.ltvInput).toBe('70');
  expect(after.reference.prices.BTC).toBe(100000);
  expect(after.reference.debtValue).toBeCloseTo(66500, 8);
  expect(after.reference.at).toBeGreaterThan(before.at);
  await expect(page.locator('#monitor-screen')).toBeVisible();
  expect(errors).toEqual([]);
});

test('migrated mismatched reference can be financially reconfirmed without changing LTV or quantity', async ({ page }) => {
  const { errors } = await start(page);
  await confirmPortfolio(page, { name: 'Legacy source', ltv: '70', assets: [['BTC', '1']] });
  const old = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0]);
  const legacy = {
    schemaVersion: 3,
    portfolio: old.portfolio,
    ltvInput: old.ltvInput,
    reference: { ...old.reference, signature: '[]' }
  };
  await page.evaluate((value) => {
    localStorage.setItem('bybit-ltv-calculator.current.v3', JSON.stringify(value));
    localStorage.removeItem('bybit-ltv-calculator.current.v4');
  }, legacy);
  await page.reload();
  await expect(page.locator('#editor-screen')).toBeVisible();
  await expect(page.locator('#current-ltv')).toHaveValue('70');
  await expect(page.locator('#asset-list [data-field="quantity"]')).toHaveValue('1');
  await activate(page, '#confirm-portfolio');
  await expect(page.locator('#monitor-screen')).toBeVisible();
  const migrated = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0]);
  expect(migrated.ltvInput).toBe('70');
  expect(migrated.portfolio.collateral[0].quantity).toBe(1);
  expect(migrated.reference.signature).not.toBe('[]');
  expect(JSON.parse(migrated.reference.signature)).toEqual([{ id: migrated.portfolio.collateral[0].id, coin: 'BTC', quantity: 1 }]);
  expect(errors).toEqual([]);
});

test('an unfinished invalid ticker cannot confirm the previous asset', async ({ page }) => {
  const { errors } = await start(page);
  await confirmPortfolio(page, { name: 'BTC stays saved', ltv: '70', assets: [['BTC', '1']] });
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0]);
  await activate(page, '#edit-open');
  await page.locator('#asset-list [data-field="coin"]').fill('NOTREAL');
  await activate(page, '#confirm-portfolio');
  await expect(page.locator('#editor-screen')).toBeVisible();
  await expect(page.locator('#editor-error')).toBeVisible();
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0]);
  expect(after).toEqual(before);
  expect(errors).toEqual([]);
});

test('adding a portfolio is blocked accessibly at the MAX_PORTFOLIOS limit', async ({ page }) => {
  const { errors } = await start(page);
  await page.evaluate(() => {
    const portfolios = Array.from({ length: 100 }, (_, index) => ({
      id: `limit-${index}`, name: `Portfolio ${index}`, portfolio: { collateral: [] }, ltvInput: '70',
      reference: { ltv: 70, collateralValue: 1, debtValue: 0, prices: {}, signature: '[]', at: 1 }
    }));
    localStorage.setItem('bybit-ltv-calculator.current.v4', JSON.stringify({ schemaVersion: 4, activePortfolioId: 'limit-0', portfolios }));
  });
  await page.reload();
  await page.locator('#language').selectOption('en');
  await expect(page.locator('#monitor-screen')).toBeVisible();
  await page.locator('#portfolio-tab-list').evaluate((list) => { list.scrollLeft = list.scrollWidth; });
  const plus = page.locator('#add-portfolio');
  await expect(plus).toBeVisible();
  await expect(plus).toBeEnabled();
  const pinned = await page.evaluate(() => {
    const nav = document.querySelector('#portfolio-tabs').getBoundingClientRect();
    const button = document.querySelector('#add-portfolio').getBoundingClientRect();
    const list = document.querySelector('#portfolio-tab-list');
    return { navRight: nav.right, buttonRight: button.right, buttonWidth: button.width, listOverflows: list.scrollWidth > list.clientWidth };
  });
  expect(pinned.listOverflows).toBe(true);
  expect(pinned.buttonWidth).toBe(44);
  expect(pinned.buttonRight).toBeCloseTo(pinned.navRight, 0);
  await activate(page, plus);
  await expect(page.locator('#monitor-screen')).toBeVisible();
  await expect(page.locator('#toast')).toBeVisible();
  await expect(page.locator('#toast')).toContainText('up to 100 portfolios');
  const count = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios.length);
  expect(count).toBe(100);
  expect(errors).toEqual([]);
});

test('MAX_ROWS prevents adding beyond 1,000 and numeric-range validation keeps saved data', async ({ page }) => {
  const { errors } = await start(page);
  await page.evaluate(() => {
    const collateral = Array.from({ length: 1000 }, (_, index) => ({ id: `row-${index}`, coin: '', quantity: '', tiers: [], tierSource: 'auto', tierFetchedAt: 0, allowlistStatus: 'unknown' }));
    const record = { id: 'rows-limit', name: 'Rows limit', portfolio: { collateral }, ltvInput: '', reference: null };
    localStorage.setItem('bybit-ltv-calculator.current.v4', JSON.stringify({ schemaVersion: 4, activePortfolioId: record.id, portfolios: [record] }));
  });
  await page.reload();
  await expect(page.locator('#editor-screen')).toBeVisible();
  await expect(page.locator('#asset-list .entry-card')).toHaveCount(1000);
  await activate(page, '#add-asset');
  await expect(page.locator('#editor-error')).toBeVisible();
  await expect(page.locator('#asset-list .entry-card')).toHaveCount(1000);
  expect(errors).toEqual([]);
});

test('storage quota and numeric-range errors through the editor preserve confirmed bytes', async ({ page }) => {
  const { errors } = await start(page);
  await confirmPortfolio(page, { name: 'Saved', ltv: '70', assets: [['BTC', '1']] });
  const original = await page.evaluate(() => localStorage.getItem('bybit-ltv-calculator.current.v4'));
  await activate(page, '#edit-open');
  await page.locator('#asset-list [data-field="quantity"]').fill('1e36');
  await activate(page, '#confirm-portfolio');
  await expect(page.locator('#editor-error')).toBeVisible();
  await expect(page.locator('#editor-screen')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('bybit-ltv-calculator.current.v4'))).toBe(original);
  await page.locator('#asset-list [data-field="quantity"]').fill('2');
  await page.evaluate(() => {
    const originalSet = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'bybit-ltv-calculator.current.v4') throw new DOMException('quota exceeded', 'QuotaExceededError');
      return originalSet.call(this, key, value);
    };
  });
  await activate(page, '#confirm-portfolio');
  await expect(page.locator('#editor-error')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('bybit-ltv-calculator.current.v4'))).toBe(original);
  await expect(page.locator('#editor-screen')).toBeVisible();
  expect(errors).toEqual([]);
});

test('reload during an edit restores only the previous confirmed portfolio', async ({ page }) => {
  const { errors } = await start(page);
  await confirmPortfolio(page, { name: 'Confirmed', ltv: '70', assets: [['BTC', '1']] });
  const original = await page.evaluate(() => localStorage.getItem('bybit-ltv-calculator.current.v4'));
  await activate(page, '#edit-open');
  await page.locator('#portfolio-name').fill('Unconfirmed name');
  await page.locator('#current-ltv').fill('88');
  await page.locator('#asset-list [data-field="quantity"]').fill('7');
  await page.reload();
  await expect(page.locator('#monitor-screen')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('bybit-ltv-calculator.current.v4'))).toBe(original);
  const record = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0]);
  expect(record.name).toBe('Confirmed');
  expect(record.ltvInput).toBe('70');
  expect(record.portfolio.collateral[0].quantity).toBe(1);
  expect(errors).toEqual([]);
});

test('tabs switch without polling; a single refresh recalculates all independent records from the same API snapshot', async ({ page }) => {
  const { errors, api } = await start(page);
  const pollingDelays = await page.evaluate(() => window.__intervalDelays.filter((delay) => delay === 15000));
  expect(pollingDelays).toHaveLength(1);
  await confirmPortfolio(page, { name: 'BTC', ltv: '50', assets: [['BTC', '1']] });
  await createSecondPortfolio(page, { name: 'ETH', coin: 'ETH', quantity: '10', ltv: '70' });
  const before = api.requestCount();
  await activate(page, page.locator('#portfolio-tabs [data-portfolio-id]').first());
  await activate(page, page.locator('#portfolio-tabs [data-portfolio-id]').nth(1));
  expect(api.requestCount()).toBe(before);
  const savedBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')));
  const debtBefore = savedBefore.portfolios.map((item) => item.reference.debtValue);
  api.setRatio('BTC', 0.8);
  await activate(page, '#refresh-market');
  await expect.poll(api.requestCount).toBe(before + 3);
  const savedAfter = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')));
  expect(savedAfter.portfolios.map((item) => item.reference.debtValue)).toEqual(debtBefore);
  expect(savedAfter.portfolios.map((item) => item.reference.prices)).toEqual(savedBefore.portfolios.map((item) => item.reference.prices));
  await activate(page, page.locator('#portfolio-tabs [data-portfolio-id]').first());
  await expect(page.locator('#metric-ltv')).toContainText('59');
  await activate(page, page.locator('#portfolio-tabs [data-portfolio-id]').nth(1));
  await expect(page.locator('#metric-ltv')).toContainText('70');
  const activeId = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).activePortfolioId);
  await page.reload();
  await expect(page.locator('#market-status.ok')).toBeVisible();
  await expect(page.locator('#portfolio-tabs [data-portfolio-id].active')).toHaveAttribute('data-portfolio-id', activeId);
  await expect(page.locator('#metric-ltv')).toContainText('70');
  expect(errors).toEqual([]);
});

test('updated tiers change current LTV while the confirmed USD debt and reference prices stay fixed', async ({ page }) => {
  const { errors, api } = await start(page, { changingBtcRatio: true });
  await confirmPortfolio(page, { name: 'BTC', ltv: '70', assets: [['BTC', '1']] });
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0].reference);
  await activate(page, '#refresh-market');
  await expect.poll(api.collateralCalls).toBeGreaterThan(1);
  await expect(page.locator('#metric-ltv')).toContainText('83');
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0].reference);
  expect(after.debtValue).toBe(before.debtValue);
  expect(after.prices).toEqual(before.prices);
  expect(errors).toEqual([]);
});

test('draft ticker editing is isolated, invalid choices cannot calculate, and the native datalist remains dynamic', async ({ page }) => {
  const { errors } = await start(page);
  await confirmPortfolio(page, { name: 'BTC', ltv: '70', assets: [['BTC', '1']] });
  await activate(page, '#edit-open');
  const input = page.locator('#asset-list [data-field="coin"]');
  await input.fill('NOTREAL');
  await input.press('Tab');
  await expect(input).toHaveValue('');
  await activate(page, '#confirm-portfolio');
  await expect(page.locator('#editor-error')).toBeVisible();
  await activate(page, '#cancel-edit');
  await expect(page.locator('#monitor-screen')).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')).portfolios[0]);
  expect(saved.portfolio.collateral[0].coin).toBe('BTC');
  expect(saved.reference.ltv).toBe(70);
  await activate(page, '#edit-open');
  await expect(page.locator('#collateral-options option[value="XAUT"]')).toHaveCount(1);
  expect(await page.locator('#collateral-options option').count()).toBe(allowed.length);
  expect(errors).toEqual([]);
});

test('refresh during an active editor field preserves its DOM node, focus, draft and expanded monitor details', async ({ page }) => {
  const { errors, api } = await start(page);
  const row = page.locator('#asset-list .entry-card').first();
  await chooseAsset(row, 'BTC');
  const quantity = row.locator('[data-field="quantity"]');
  await quantity.fill('1.25');
  await quantity.focus();
  await page.evaluate(() => { window.__quantityNode = document.querySelector('#asset-list [data-field="quantity"]'); });
  const before = api.requestCount();
  await page.evaluate(() => window.__marketTick());
  await expect.poll(api.requestCount).toBe(before + 3);
  const result = await page.evaluate(() => ({ node: window.__quantityNode === document.querySelector('#asset-list [data-field="quantity"]'), focused: document.activeElement === window.__quantityNode, value: window.__quantityNode.value }));
  expect(result).toEqual({ node: true, focused: true, value: '1.25' });
  await page.locator('#current-ltv').fill('70');
  await activate(page, '#confirm-portfolio');
  await activate(page, page.locator('#monitor-assets .asset-summary').first());
  await expect(page.locator('#monitor-assets .asset-details-row')).toHaveCount(1);
  await activate(page, '#refresh-market');
  await expect(page.locator('#monitor-assets .asset-details-row')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('a missing asset price blocks only its portfolio; global outage and stale data hide all dynamic results', async ({ page }) => {
  const { errors, api } = await start(page);
  await confirmPortfolio(page, { name: 'BTC', ltv: '60', assets: [['BTC', '1']] });
  await createSecondPortfolio(page, { name: 'ETH', coin: 'ETH', quantity: '10', ltv: '60' });
  api.omitPrice('ETH');
  await activate(page, '#refresh-market');
  await activate(page, page.locator('#portfolio-tabs [data-portfolio-id]').nth(1));
  await expect(page.locator('#monitor-critical')).toContainText(/price|цена|ціна|cena/i);
  await expect(page.locator('#metric-ltv')).toHaveText('—');
  await activate(page, page.locator('#portfolio-tabs [data-portfolio-id]').first());
  await expect(page.locator('#metric-ltv')).not.toHaveText('—');
  api.setOffline(true);
  await activate(page, '#refresh-market');
  await expect(page.locator('#metric-ltv')).toHaveText('—');
  await expect(page.locator('#market-status')).toContainText(/unavailable|недоступ|niedostęp/i);
  expect(errors).toEqual([]);
});

test('market data expires after 60 seconds and returning from a background tab invalidates old results', async ({ page }) => {
  const { errors, api } = await start(page);
  await confirmPortfolio(page, { name: 'BTC', ltv: '70', assets: [['BTC', '1']] });
  await page.evaluate(() => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + 61001;
    window.__freshnessExpiry();
  });
  await expect(page.locator('#market-status')).toContainText(/stale|устар|застар|nieaktual/i);
  await expect(page.locator('#metric-ltv')).toHaveText('—');
  api.setOffline(true);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.locator('#market-status')).toContainText(/unavailable|недоступ|niedostęp/i);
  await expect(page.locator('#metric-ltv')).toHaveText('—');
  expect(errors).toEqual([]);
});

test('USDT depeg, adaptive tiny prices, zero debt and positive debt with zero adjusted collateral are explicit', async ({ page }) => {
  const { errors, api } = await start(page, { stableUsd: 0.9, stablePair: 1.1 });
  await confirmPortfolio(page, { name: 'Stablecoin', ltv: '50', assets: [['USDT', '1000']] });
  await activate(page, page.locator('#monitor-assets .asset-summary').first());
  await expect(page.locator('#monitor-assets .asset-source')).toContainText(/conversion|конвертац|перерах|konwers/i);
  const price = await page.locator('#monitor-assets .asset-row .current-price').textContent();
  expect(price).toMatch(/0[,.]81|8[,.]18E-1/i);
  await activate(page, '#edit-open');
  await page.locator('#current-ltv').fill('0');
  await activate(page, '#confirm-portfolio');
  await expect(page.locator('#monitor-critical')).toContainText(/zero debt|нулевом долге|нульового боргу|zerowym długu/i);
  await activate(page, '#edit-open');
  await page.locator('#current-ltv').fill('50');
  await activate(page, '#confirm-portfolio');
  api.setRatio('USDT', 0);
  await activate(page, '#refresh-market');
  await expect(page.locator('#monitor-critical')).toContainText(/Critical|Критическое|Критичний|krytyczny/i);
  expect(errors).toEqual([]);
});

test('BTC, ETH, XAUT, USDT, and depegged USDC coexist as separately priced collateral rows', async ({ page }) => {
  const { errors } = await start(page, { stableUsd: 0.9, stablePair: 1.1 });
  await page.locator('#language').selectOption('en');
  const assets = [['BTC', '1'], ['ETH', '2'], ['XAUT', '3'], ['USDT', '1000'], ['USDC', '1000']];
  await confirmPortfolio(page, { name: 'Approved collateral set', ltv: '50', assets });
  const rows = page.locator('#monitor-assets .asset-row');
  await expect(rows).toHaveCount(5);
  for (const [index, coin] of assets.map(([ticker], index) => [index, ticker])) {
    await expect(rows.nth(index).locator('.asset-ticker')).toContainText(coin);
  }
  const usdcUsd = await rows.nth(4).locator('td').nth(1).textContent();
  expect(Number.parseFloat(usdcUsd.replaceAll(',', '.'))).toBeCloseTo(0.9, 4);
  await expect(page.locator('#metric-ltv')).toContainText('50');
  expect(errors).toEqual([]);
});

test('very small positive market and liquidation prices remain visibly nonzero', async ({ page }) => {
  const { errors } = await start(page, { tinyBtcPrice: 1e-8 });
  await confirmPortfolio(page, { name: 'Tiny price', ltv: '70', assets: [['BTC', '1']] });
  const values = await page.locator('#monitor-assets .asset-row td.asset-price, #monitor-assets .asset-row .liquidation-price').allTextContents();
  expect(values.some((value) => /E-8|e-8/i.test(value))).toBe(true);
  expect(values.some((value) => /E-9|e-9/i.test(value))).toBe(true);
  expect(values).not.toContain('0');
  expect(errors).toEqual([]);
});

test('migration restores confirmed v3 into monitoring, retains v3 bytes, and opens unconfirmed data in edit mode', async ({ page }) => {
  const errors = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', (error) => errors.push(error.message));
  const legacy = {
    schemaVersion: 3,
    portfolio: { collateral: [{ id: 'legacy-btc', coin: 'BTC', quantity: 1, tiers: [{ min: 0, max: 'Infinity', ratio: 0.95 }], tierSource: 'api', tierFetchedAt: Date.now(), allowlistStatus: 'allowed' }] },
    ltvInput: '70',
    reference: { ltv: 70, collateralValue: 87400, debtValue: 61180, prices: { BTC: 92000 }, signature: JSON.stringify([{ id: 'legacy-btc', coin: 'BTC', quantity: 1 }]), at: Date.now() }
  };
  const raw = JSON.stringify(legacy);
  await page.addInitScript(({ stored, preferences }) => {
    localStorage.setItem('bybit-ltv-calculator.current.v3', stored);
    localStorage.setItem('bybit-ltv-calculator.preferences.v3', JSON.stringify(preferences));
  }, { stored: raw, preferences: { locale: 'en', theme: 'light' } });
  const api = await mockBybit(page);
  await page.goto('/');
  await expect(page.locator('#monitor-screen')).toBeVisible();
  await expect(page.locator('#market-status.ok')).toBeVisible();
  const migrated = await page.evaluate(() => ({ old: localStorage.getItem('bybit-ltv-calculator.current.v3'), next: JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')) }));
  expect(migrated.old).toBe(raw);
  expect(migrated.next.portfolios[0].portfolio.collateral[0].id).toBe('legacy-btc');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(api.requestCount()).toBe(3);
  expect(errors).toEqual([]);
});

test('v3 financial inputs that differ from the stored reference migrate into editing mode', async ({ page }) => {
  const errors = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', (error) => errors.push(error.message));
  const legacy = {
    schemaVersion: 3,
    portfolio: { collateral: [{ id: 'legacy-btc', coin: 'BTC', quantity: 1, tiers: [{ min: 0, max: 'Infinity', ratio: 0.95 }], tierSource: 'api', tierFetchedAt: Date.now(), allowlistStatus: 'allowed' }] },
    ltvInput: '71',
    reference: { ltv: 70, collateralValue: 87400, debtValue: 61180, prices: { BTC: 92000 }, signature: JSON.stringify([{ id: 'legacy-btc', coin: 'BTC', quantity: 1 }]), at: Date.now() }
  };
  await page.addInitScript((stored) => localStorage.setItem('bybit-ltv-calculator.current.v3', stored), JSON.stringify(legacy));
  await mockBybit(page);
  await page.goto('/');
  await expect(page.locator('#editor-screen')).toBeVisible();
  await expect(page.locator('#current-ltv')).toHaveValue('71');
  await expect(page.locator('#monitor-screen')).toBeHidden();
  const store = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')));
  expect(store.portfolios[0].reference.debtValue).toBe(61180);
  expect(errors).toEqual([]);
});

test('shared stress caveat appears only in expanded methodology details in all locales', async ({ page }) => {
  const { errors } = await start(page);
  await confirmPortfolio(page, { name: 'Methodology note', ltv: '70', assets: [['BTC', '1']] });
  const translations = {
    en: 'Conditional stress scenario. All collateral USD prices move by the same proportion; this is not a forecast.',
    ru: 'Условный стресс-сценарий. USD-цены всех залоговых активов меняются пропорционально; это не прогноз.',
    uk: 'Умовний стрес-сценарій. USD-ціни всіх активів застави змінюються пропорційно; це не прогноз.',
    pl: 'Warunkowy scenariusz stresowy. Ceny USD wszystkich aktywów zabezpieczających zmieniają się proporcjonalnie; to nie prognoza.'
  };
  const details = page.locator('#portfolio-details');
  const detailsBody = page.locator('#details-body');

  await expect(page.locator('#joint-risk-section')).not.toContainText(translations.en);
  await expect(detailsBody).toBeHidden();
  for (const [locale, text] of Object.entries(translations)) {
    await page.locator('#language').selectOption(locale);
    const note = detailsBody.locator('p').filter({ hasText: text });
    await expect(note).toHaveCount(1);
    await expect(note).toBeHidden();
    await activate(page, details.locator('summary'));
    await expect(note).toBeVisible();
    const followsMethodology = await note.evaluate((element) => {
      let previous = element.previousElementSibling;
      while (previous && previous.tagName !== 'H3') previous = previous.previousElementSibling;
      return previous?.textContent;
    });
    expect(followsMethodology).toBe(locale === 'ru' ? 'Методика' : locale === 'uk' ? 'Методика' : locale === 'pl' ? 'Metoda' : 'Method');
    await activate(page, details.locator('summary'));
    await expect(note).toBeHidden();
  }
  expect(errors).toEqual([]);
});

test('all locales and themes are usable and risk colors follow the fixed product thresholds', async ({ page }) => {
  const { errors } = await start(page);
  await confirmPortfolio(page, { name: 'Locale test', ltv: '70', assets: [['BTC', '1']] });
  const statuses = { ru: 'Данные актуальны', en: 'Data current', uk: 'Дані актуальні', pl: 'Dane aktualne' };
  const themeActions = {
    ru: { dark: 'Включить светлую тему', light: 'Включить тёмную тему' },
    en: { dark: 'Switch to light theme', light: 'Switch to dark theme' },
    uk: { dark: 'Увімкнути світлу тему', light: 'Увімкнути темну тему' },
    pl: { dark: 'Włącz jasny motyw', light: 'Włącz ciemny motyw' }
  };
  for (const locale of ['ru', 'en', 'uk', 'pl']) {
    await page.locator('#language').selectOption(locale);
    await expect(page.locator('#monitor-screen')).toBeVisible();
    await expect(page.locator('#market-status-text')).toHaveText(statuses[locale]);
    await expect(page.locator('#joint-risk .risk-column')).toHaveCount(3);
    await expect(page.locator('#portfolio-details summary')).toBeVisible();
    await expect(page.locator('#theme-toggle')).toHaveAttribute('aria-label', themeActions[locale].dark);
    await expect(page.locator('#theme-toggle [data-theme-icon="sun"]')).toBeVisible();
    await expect(page.locator('#theme-toggle [data-theme-icon="moon"]')).toBeHidden();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    expect(overflow).toBe(true);
    await setTheme(page, 'light');
    await expect(page.locator('#market-status-text')).toHaveText(statuses[locale]);
    await expect(page.locator('#theme-toggle')).toHaveAttribute('aria-label', themeActions[locale].light);
    await expect(page.locator('#theme-toggle [data-theme-icon="sun"]')).toBeHidden();
    await expect(page.locator('#theme-toggle [data-theme-icon="moon"]')).toBeVisible();
    await setTheme(page, 'dark');
  }
  const dark = await page.locator('#risk-label').evaluate((element) => getComputedStyle(element.previousElementSibling).color);
  expect(dark).toBe('rgb(99, 205, 170)');
  await setTheme(page, 'light');
  const light = await page.locator('#risk-label').evaluate((element) => getComputedStyle(element.previousElementSibling).color);
  expect(light).toBe('rgb(22, 140, 104)');
  expect(errors).toEqual([]);
});

test('all four LTV states and their warning colors match the thresholds in both themes', async ({ page }) => {
  const { errors } = await start(page);
  await page.locator('#language').selectOption('en');
  const cases = [
    { ltv: '70', state: 'risk-normal', warning: '', reached: 0 },
    { ltv: '87', state: 'risk-margin', warning: 'risk-margin', reached: 1 },
    { ltv: '94', state: 'risk-delayed', warning: 'risk-delayed', reached: 2 },
    { ltv: '96', state: 'risk-liquidation', warning: 'risk-liquidation', reached: 3 }
  ];
  const colors = {
    dark: { normal: 'rgb(99, 205, 170)', margin: 'rgb(250, 204, 21)', delayed: 'rgb(251, 146, 60)', liquidation: 'rgb(239, 68, 68)' },
    light: { normal: 'rgb(22, 140, 104)', margin: 'rgb(161, 98, 7)', delayed: 'rgb(194, 65, 12)', liquidation: 'rgb(220, 38, 38)' }
  };
  await confirmPortfolio(page, { name: 'Risk states', ltv: cases[0].ltv, assets: [['BTC', '1']] });
  for (const theme of ['dark', 'light']) {
    await setTheme(page, theme);
    for (const item of cases) {
      await activate(page, '#edit-open');
      await page.locator('#current-ltv').fill(item.ltv);
      await activate(page, '#confirm-portfolio');
      await expect(page.locator('#metric-ltv')).toHaveClass(new RegExp(item.state));
      await expect(page.locator('#risk-label')).toHaveClass(new RegExp(item.state));
      const stateName = item.state.replace('risk-', '');
      expect(await page.locator('#metric-ltv').evaluate((element) => getComputedStyle(element).color)).toBe(colors[theme][stateName]);
      if (item.warning) {
        await expect(page.locator('#monitor-critical')).toBeVisible();
        await expect(page.locator('#monitor-critical')).toHaveClass(new RegExp(item.warning));
        expect(await page.locator('#monitor-critical').evaluate((element) => getComputedStyle(element).color)).toBe(colors[theme][stateName]);
      } else {
        await expect(page.locator('#monitor-critical')).toBeHidden();
      }
      const columns = page.locator('#joint-risk .risk-column');
      for (let index = 0; index < 3; index++) {
        const key = ['margin', 'delayed', 'liquidation'][index];
        expect(await columns.nth(index).locator('.risk-column-value').evaluate((element) => getComputedStyle(element).color)).toBe(colors[theme][key]);
        if (index < item.reached) await expect(columns.nth(index).locator('.risk-column-value')).toContainText('Threshold reached');
      }
      expect(await page.locator('.asset-price.liquidation-price').evaluate((element) => getComputedStyle(element).color)).toBe(colors[theme].liquidation);
    }
  }
  expect(errors).toEqual([]);
});

test('tiny positive debt and collateral remain positive and produce a finite LTV', async ({ page }) => {
  const { errors } = await start(page);
  await confirmPortfolio(page, { name: 'Tiny values', ltv: '70', assets: [['BTC', '0.00000000000001']] });
  await expect(page.locator('#metric-ltv')).toContainText('70');
  const amounts = await page.evaluate(() => ({ total: document.querySelector('#metric-total').textContent, debt: document.querySelector('#metric-debt').textContent }));
  expect(amounts.total).not.toMatch(/\$\s*0(?:\.00)?\b/);
  expect(amounts.debt).not.toMatch(/\$\s*0(?:\.00)?\b/);
  expect(amounts.total).not.toBe('—');
  expect(amounts.debt).not.toBe('—');
  expect(errors).toEqual([]);
});

test('long prices wrap inside their columns without overlap or page overflow', async ({ page }) => {
  const { errors, api } = await start(page);
  await confirmPortfolio(page, { name: 'Long values', ltv: '70', assets: [['BTC', '1']] });
  api.setPrice('BTC', 12345678901.234);
  await activate(page, '#refresh-market');
  await expect(page.locator('#monitor-assets .current-price')).toContainText('12');
  const layout = await page.evaluate(() => ({
    viewport: innerWidth,
    page: document.documentElement.scrollWidth,
    table: document.querySelector('.asset-table').getBoundingClientRect().right,
    cells: [...document.querySelectorAll('#monitor-assets .asset-price')].map((element) => ({
      right: element.getBoundingClientRect().right,
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      text: element.textContent
    }))
  }));
  expect(layout.page).toBeLessThanOrEqual(layout.viewport + 1);
  expect(layout.table).toBeLessThanOrEqual(layout.viewport + 1);
  for (const cell of layout.cells) {
    expect(cell.right).toBeLessThanOrEqual(layout.viewport + 1);
    expect(cell.scrollWidth).toBeLessThanOrEqual(cell.clientWidth + 1);
    expect(cell.text).not.toBe('');
  }
  expect(layout.cells.some((cell) => cell.text.includes('12'))).toBe(true);
  expect(errors).toEqual([]);
});

test('deleting the active portfolio selects the nearest remaining and deleting the last keeps an empty v4', async ({ page }) => {
  const { errors } = await start(page);
  await confirmPortfolio(page, { name: 'First', ltv: '50', assets: [['BTC', '1']] });
  await createSecondPortfolio(page, { name: 'Second', coin: 'ETH', quantity: '1', ltv: '60' });
  await activate(page, '#edit-open');
  await activate(page, '#delete-open');
  await activate(page, '#delete-confirm-button');
  await expect(page.locator('#monitor-screen')).toBeVisible();
  await expect(page.locator('#portfolio-tabs')).toBeVisible();
  await expect(page.locator('#portfolio-tabs [data-portfolio-id]')).toHaveText(['First']);
  await expect(page.locator('#add-portfolio')).toBeVisible();
  await activate(page, '#edit-open');
  await activate(page, '#delete-open');
  await activate(page, '#delete-confirm-button');
  await expect(page.locator('#editor-screen')).toBeVisible();
  await expect(page.locator('#portfolio-tabs')).toBeHidden();
  const empty = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v4')));
  expect(empty).toEqual({ schemaVersion: 4, activePortfolioId: null, portfolios: [] });
  expect(errors).toEqual([]);
});
