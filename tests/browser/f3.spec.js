import { test, expect } from '@playwright/test';

const basePrices = { BTC: 100000, ETH: 3000, XAUT: 4000 };

function collateralBody(ratio = 0.95) {
  return { retCode: 0, retMsg: 'OK', time: Date.now(), result: {
    currencyLiquidationList: ['BTC', 'ETH', 'XAUT', 'USDT', 'USDC'].map((currency, index) => ({ currency, liquidationOrder: index + 1 })),
    collateralRatioConfigList: [
      { currencies: 'BTC', collateralRatioList: [{ minValue: '0', maxValue: '110000', collateralRatio: String(ratio) }, { minValue: '110000', maxValue: '99999999999', collateralRatio: '0.9' }] },
      { currencies: 'ETH', collateralRatioList: [{ minValue: '0', maxValue: '99999999999', collateralRatio: '0.95' }] },
      { currencies: 'XAUT', collateralRatioList: [{ minValue: '0', maxValue: '200000', collateralRatio: '0.9' }, { minValue: '200000', maxValue: '750000', collateralRatio: '0.85' }, { minValue: '750000', maxValue: '99999999999', collateralRatio: '0' }] },
      { currencies: 'USDT,USDC', collateralRatioList: [{ minValue: '0', maxValue: '99999999999', collateralRatio: '0.98' }] }
    ]
  } };
}

function tickerBody(category, stableUsd = 1, stablePair = 1, priceMap = basePrices) {
  const prices = { ...priceMap };
  if (category === 'linear') {
    return { retCode: 0, retMsg: 'OK', time: Date.now(), result: { list: [
      ...Object.entries(prices).map(([coin, price]) => ({ symbol: `${coin}USDT`, indexPrice: String(price) })),
      { symbol: 'USDCUSDT', indexPrice: String(stablePair), lastPrice: String(stablePair) }
    ] } };
  }
  return { retCode: 0, retMsg: 'OK', time: Date.now(), result: { list: [
    ...Object.entries(prices).map(([coin, price]) => ({ symbol: `${coin}USDT`, lastPrice: String(price), usdIndexPrice: String(price) })),
    { symbol: 'USDCUSDT', lastPrice: String(stablePair), usdIndexPrice: String(stableUsd) }
  ] } };
}

async function mockBybit(page, { offline = false, stableUsd = 1, stablePair = 1, changingRatio = false, tinyBtcPrice = null, zeroBtcRatio = false } = {}) {
  let collateralCalls = 0;
  let unavailable = offline;
  const priceMap = tinyBtcPrice ? { ...basePrices, BTC: tinyBtcPrice } : basePrices;
  await page.route('https://api.bybit.com/v5/**', async (route) => {
    if (unavailable) return route.fulfill({ status: 200, json: { retCode: 10006, retMsg: 'market unavailable', result: {} } });
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/market/tickers') && url.searchParams.get('category') === 'linear') return route.fulfill({ json: tickerBody('linear', stableUsd, stablePair, priceMap) });
    if (url.pathname.endsWith('/market/tickers') && url.searchParams.get('category') === 'spot') return route.fulfill({ json: tickerBody('spot', stableUsd, stablePair, priceMap) });
    if (url.pathname.endsWith('/crypto-loan-common/collateral-data')) {
      collateralCalls++;
      const ratio = zeroBtcRatio ? 0 : changingRatio && collateralCalls > 1 ? 0.8 : 0.95;
      return route.fulfill({ json: collateralBody(ratio) });
    }
    return route.fulfill({ status: 404, json: { retCode: 10001, retMsg: 'unexpected endpoint' } });
  });
  return { collateralCalls: () => collateralCalls, setOffline: (value) => { unavailable = value; } };
}

async function start(page, options = {}) {
  const errors = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const nativeSetInterval = window.setInterval.bind(window);
    const nativeSetTimeout = window.setTimeout.bind(window);
    window.setInterval = (callback, delay, ...args) => {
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
  await expect(page.locator('#market-status-text')).toContainText(options.offline ? /API|данных|network|offline/i : /XAUT|assets|активов|aktywa/i);
  return { errors, api };
}

async function activate(page, target) {
  const locator = typeof target === 'string' ? page.locator(target) : target;
  if (page.context().browser().browserType().name() === 'webkit') {
    await expect(locator).toBeVisible();
    await locator.evaluate((element) => {
      if (element.disabled) throw new Error('Cannot activate a disabled control.');
      element.focus({ preventScroll: true });
      element.click();
    });
  } else {
    await locator.click();
  }
}

async function chooseAsset(card, coin) {
  const input = card.locator('[data-field="coin"]');
  await input.fill(coin);
  await input.press('Tab');
}

async function setSingleBtcReference(page, ltv = '70') {
  const row = page.locator('#asset-list .entry-card').first();
  await chooseAsset(row, 'BTC');
  await row.locator('[data-field="quantity"]').fill('1');
  await page.locator('#current-ltv').fill(ltv);
  await activate(page, '#confirm-reference');
  await expect(page.locator('#liquidation-prices .threshold-card')).toHaveCount(3);
}

test('one F3 portfolio UI calculates Bybit threshold prices and fits mobile/tablet/desktop', async ({ page }) => {
  const { errors } = await start(page);
  await expect(page.locator('#quick-ltv, #advanced-panel, #loan-list, #risk-chart, #risk-map, #scenario-slider')).toHaveCount(0);
  await expect(page.locator('#asset-list .entry-card')).toHaveCount(1);
  await expect(page.locator('#asset-list [data-field="coin"]')).toHaveValue('');
  await setSingleBtcReference(page);
  await expect(page.locator('#portfolio-summary')).toContainText('70');
  const values = await page.locator('#liquidation-prices .threshold-price').allTextContents();
  expect(values[0]).toContain('82');
  expect(values[1]).toContain('75');
  expect(values[2]).toContain('73');
  await expect(page.locator('#liquidation-prices .threshold-card.primary')).toHaveCount(1);
  await expect(page.locator('#reference-label')).toContainText(/66500|66\s?500|66 500/);
  await expect(page.locator('[data-i18n="constantDebtAssumption"]')).toContainText(/Fixed Rate|Fixed Rate|Fixed/i);

  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: width === 768 ? 1024 : 850 });
    const dimensions = await page.evaluate(() => ({ viewport: innerWidth, page: document.documentElement.scrollWidth }));
    expect(dimensions.page).toBeLessThanOrEqual(dimensions.viewport + 1);
    await expect(page.locator('#liquidation-prices .threshold-card.primary')).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test('BTC, ETH, XAUT, USDT, and USDC are selectable as independent collateral rows', async ({ page }) => {
  const { errors } = await start(page);
  const coins = ['BTC', 'ETH', 'XAUT', 'USDT', 'USDC'];
  for (let index = 0; index < coins.length; index++) {
    if (index > 0) await activate(page, '#add-asset');
    const row = page.locator('#asset-list .entry-card').nth(index);
    await chooseAsset(row, coins[index]);
    await page.locator('#asset-list .entry-card').nth(index).locator('[data-field="quantity"]').fill(index === 0 ? '1' : '2');
  }
  await expect(page.locator('#asset-list .entry-card')).toHaveCount(5);
  await page.locator('#current-ltv').fill('50');
  await activate(page, '#confirm-reference');
  await expect(page.locator('#liquidation-prices .asset-risk-card')).toHaveCount(5);
  await expect(page.locator('#liquidation-prices .threshold-card')).toHaveCount(15);
  const assetHeadings = await page.locator('#liquidation-prices .asset-risk-head strong').allTextContents();
  for (const coin of coins) expect(assetHeadings.some((heading) => heading.endsWith(coin))).toBe(true);
  await expect(page.locator('#asset-list .price-source').first()).toContainText(/linear index|индексная цена|indeks/i);
  await expect(page.locator('#asset-list .tier-details')).toHaveCount(5);
  expect(errors).toEqual([]);
});

test('the reference debt stays fixed across market refresh and partial LTV edits require confirmation', async ({ page }) => {
  const { errors } = await start(page);
  await setSingleBtcReference(page);
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v3')).reference.debtValue);
  await activate(page, '#refresh-market');
  await expect(page.locator('#liquidation-prices .threshold-card')).toHaveCount(3);
  const afterRefresh = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v3')).reference.debtValue);
  expect(afterRefresh).toBe(before);
  await page.locator('#current-ltv').fill('7');
  await expect(page.locator('#reference-label')).toContainText(/changed|изменились|змінилися|zmieniły/);
  await expect(page.locator('#liquidation-prices')).toBeEmpty();
  const afterPartialInput = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v3')).reference.debtValue);
  expect(afterPartialInput).toBe(before);
  await activate(page, '#confirm-reference');
  await expect(page.locator('#liquidation-prices .threshold-card')).toHaveCount(3);
  expect(errors).toEqual([]);
});

test('editing a ticker clears results immediately and an invalid ticker cannot keep the previous asset active', async ({ page }) => {
  const { errors } = await start(page);
  await setSingleBtcReference(page);
  const row = page.locator('#asset-list .entry-card').first();
  const coin = row.locator('[data-field="coin"]');
  await coin.fill('NOTREAL');
  await expect(page.locator('#liquidation-prices')).toBeEmpty();
  await expect(page.locator('#calculation-message')).toContainText(/confirm an approved collateral ticker|подтвердите допустимый тикер|підтвердьте дозволений тикер|potwierdź dozwolony ticker/i);
  await coin.press('Tab');
  await expect(coin).toHaveValue('');
  await expect(page.locator('#liquidation-prices')).toBeEmpty();
  const savedCoin = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v3')).portfolio.collateral[0].coin);
  expect(savedCoin).toBe('');

  await chooseAsset(row, 'ETH');
  await expect(page.locator('#liquidation-prices')).toBeEmpty();
  await activate(page, '#confirm-reference');
  await expect(page.locator('#liquidation-prices .threshold-card')).toHaveCount(3);
  await expect(page.locator('#liquidation-prices .asset-risk-head strong').first()).toContainText('ETH');
  expect(errors).toEqual([]);
});

test('updated API collateral ratios recalculate risk while preserving the confirmed USD debt', async ({ page }) => {
  const { errors, api } = await start(page, { changingRatio: true });
  await setSingleBtcReference(page);
  const originalDebt = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v3')).reference.debtValue);
  const calls = api.collateralCalls();
  await activate(page, '#refresh-market');
  await expect.poll(api.collateralCalls).toBeGreaterThan(calls);
  await expect(page.locator('#portfolio-summary .metric-value').first()).toContainText(/83/);
  await expect(page.locator('#liquidation-prices .threshold-card')).toHaveCount(3);
  await expect(page.locator('#reference-label')).not.toContainText(/changed|изменились|змінилися|zmieniły/);
  const stillFixed = await page.evaluate(() => JSON.parse(localStorage.getItem('bybit-ltv-calculator.current.v3')).reference.debtValue);
  expect(stillFixed).toBe(originalDebt);
  expect(errors).toEqual([]);
});

test('a collateral asset that cannot reach the threshold at zero displays that explicit limit', async ({ page }) => {
  const { errors } = await start(page, { zeroBtcRatio: true });
  const btc = page.locator('#asset-list .entry-card').first();
  await chooseAsset(btc, 'BTC');
  await btc.locator('[data-field="quantity"]').fill('1');
  await activate(page, '#add-asset');
  const eth = page.locator('#asset-list .entry-card').nth(1);
  await chooseAsset(eth, 'ETH');
  await eth.locator('[data-field="quantity"]').fill('10');
  await page.locator('#current-ltv').fill('50');
  await activate(page, '#confirm-reference');
  const btcRisk = page.locator('#liquidation-prices .asset-risk-card').first();
  await expect(btcRisk.locator('.threshold-price').first()).toContainText(/Даже при падении этого актива до нуля/);
  expect(errors).toEqual([]);
});

test('automatic market refresh keeps an active collateral input node, focus, and edited value', async ({ page }) => {
  const { errors, api } = await start(page, { changingRatio: true });
  const row = page.locator('#asset-list .entry-card').first();
  await chooseAsset(row, 'BTC');
  const quantity = row.locator('[data-field="quantity"]');
  await quantity.fill('1.25');
  await quantity.focus();
  await page.evaluate(() => { window.__activeQuantity = document.querySelector('#asset-list [data-field="quantity"]'); });
  const calls = api.collateralCalls();
  await page.evaluate(() => window.__marketTick());
  await expect.poll(api.collateralCalls).toBeGreaterThan(calls);
  await expect(row.locator('.tier-list')).toContainText(/80/);
  const retained = await page.evaluate(() => ({
    sameNode: window.__activeQuantity === document.querySelector('#asset-list [data-field="quantity"]'),
    focused: document.activeElement === window.__activeQuantity,
    value: window.__activeQuantity.value
  }));
  expect(retained).toEqual({ sameNode: true, focused: true, value: '1.25' });
  expect(errors).toEqual([]);
});

test('a stablecoin depeg is reflected in the observed USD price and source, without assuming parity', async ({ page }) => {
  const { errors } = await start(page, { stableUsd: 0.9, stablePair: 1.1 });
  const row = page.locator('#asset-list .entry-card').first();
  await chooseAsset(row, 'USDT');
  await page.locator('#asset-list .entry-card').first().locator('[data-field="quantity"]').fill('1000');
  await page.locator('#current-ltv').fill('50');
  await activate(page, '#confirm-reference');
  await expect(page.locator('#asset-list .value-box').nth(0)).toContainText(/0,8181818/);
  await expect(page.locator('#asset-list .price-source').first()).toContainText(/derived|рассчитан|перерах|розрахован/i);
  await expect(page.locator('#liquidation-prices .asset-risk-head')).toContainText(/0,8181818/);
  expect(errors).toEqual([]);
});

test('positive sub-micro prices remain visibly nonzero in current and threshold prices', async ({ page }) => {
  const { errors } = await start(page, { tinyBtcPrice: 1e-8 });
  await setSingleBtcReference(page);
  const currentPrice = await page.locator('#asset-list [data-current-price]').first().textContent();
  const thresholdPrice = await page.locator('#liquidation-prices .threshold-card.primary .threshold-price').textContent();
  expect(currentPrice).toMatch(/0[,.]00000001\s*USD/);
  expect(thresholdPrice).toMatch(/0[,.]00000000[0-9]+\s*USD/);
  expect(errors).toEqual([]);
});

test('an API error clears previously calculated results and returning from background requires a fresh update', async ({ page }) => {
  const { errors, api } = await start(page);
  await setSingleBtcReference(page);
  api.setOffline(true);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.locator('#liquidation-prices')).toBeEmpty();
  await expect(page.locator('#portfolio-summary')).toBeEmpty();
  await expect(page.locator('#calculation-message')).toContainText(/API unavailable|API недоступен|API недоступний|API jest niedostępne/i);
  expect(errors).toEqual([]);
});

test('prices older than 60 seconds are labelled stale and calculations are cleared', async ({ page }) => {
  const { errors, api } = await start(page);
  await setSingleBtcReference(page);
  api.setOffline(true);
  await page.evaluate(() => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + 61001;
  });
  await activate(page, '#refresh-market');
  await expect(page.locator('#calculation-message')).toContainText(/older than 60 seconds|60 секунд|60 секунд|60 sekund/);
  await expect(page.locator('#liquidation-prices')).toBeEmpty();
  await expect(page.locator('#asset-list .price-source').first()).toContainText(/stale|устарели|застарілі|nieaktualne/);
  await expect(page.locator('#asset-list .tier-details summary').first()).toContainText(/stale|устарели|застарілі|nieaktualne/);
  expect(errors).toEqual([]);
});

test('results expire at the freshness deadline even when no API request runs', async ({ page }) => {
  const { errors } = await start(page);
  await setSingleBtcReference(page);
  await page.evaluate(() => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + 61001;
    window.__freshnessExpiry();
  });
  await expect(page.locator('#calculation-message')).toContainText(/older than 60 seconds|60 секунд|60 секунд|60 sekund/);
  await expect(page.locator('#liquidation-prices')).toBeEmpty();
  expect(errors).toEqual([]);
});

test('API outage provides no synthetic manual price or liquidation result', async ({ page }) => {
  const { errors } = await start(page, { offline: true });
  await expect(page.locator('#market-status-text')).toContainText(/unavailable|недоступен|недоступний|niedostępne/i);
  await expect(page.locator('#asset-list .entry-card')).toHaveCount(0);
  await expect(page.locator('#liquidation-prices')).toBeEmpty();
  await expect(page.locator('#empty-assets')).toBeVisible();
  expect(errors).toEqual([]);
});

test('zero LTV produces no liquidation prices and zero adjusted collateral cannot infer debt', async ({ page }) => {
  const { errors } = await start(page);
  await chooseAsset(page.locator('#asset-list .entry-card').first(), 'BTC');
  const quantity = page.locator('#asset-list [data-field="quantity"]');
  await quantity.fill('1');
  await page.locator('#current-ltv').fill('0');
  await activate(page, '#confirm-reference');
  await expect(page.locator('#calculation-message')).toContainText(/debt is zero|задолженность равна нулю|борг дорівнює нулю|zadłużenie wynosi zero/i);
  await expect(page.locator('#liquidation-prices')).toBeEmpty();
  await page.locator('#current-ltv').fill('50');
  await quantity.fill('0');
  await activate(page, '#confirm-reference');
  await expect(page.locator('#calculation-message')).toContainText(/cannot be inferred|Нельзя вывести сумму долга|Неможливо визначити борг|Nie można wyliczyć zadłużenia/i);
  await expect(page.locator('#liquidation-prices')).toBeEmpty();
  expect(errors).toEqual([]);
});

test('autosave restores the input and reference; all locales and themes update dynamic results', async ({ page }) => {
  const { errors } = await start(page);
  await setSingleBtcReference(page);
  await page.reload();
  await expect(page.locator('#liquidation-prices .threshold-card')).toHaveCount(3);
  await expect(page.locator('#current-ltv')).toHaveValue('70');
  await expect(page.locator('#asset-list [data-field="quantity"]')).toHaveValue('1');

  const expected = [
    ['ru', 'Калькулятор риска Flexible Rate Loan', 'Калькулятор риска Flexible Rate Loan Bybit', 'Ликвидация'],
    ['en', 'Flexible Rate Loan risk calculator', 'Bybit Flexible Rate Loan risk calculator', 'Liquidation'],
    ['uk', 'Калькулятор ризику Flexible Rate Loan', 'Калькулятор ризику Flexible Rate Loan Bybit', 'Ліквідація'],
    ['pl', 'Kalkulator ryzyka Flexible Rate Loan', 'Kalkulator ryzyka Bybit Flexible Rate Loan', 'Likwidacja']
  ];
  for (const [locale, title, documentTitle, liquidation] of expected) {
    await page.locator('#language').selectOption(locale);
    await expect(page.locator('h1')).toHaveText(title);
    await expect(page).toHaveTitle(documentTitle);
    await expect(page.locator('#liquidation-prices')).toContainText(liquidation);
    await expect(page.locator('#calculation-message')).not.toContainText(/priceStale|nonUnique|zeroCollateral/);
  }
  await page.locator('#theme').selectOption('light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.locator('#theme').selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(errors).toEqual([]);
});
