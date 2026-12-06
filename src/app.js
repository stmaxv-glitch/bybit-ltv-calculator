import { FLEXIBLE_PROFILE, SOURCE_URLS } from './products.js';
import { fetchMarketData } from './market.js';
import { computePortfolio, solveJointDropThreshold, solvePriceThreshold, validateTiers } from './math.js';
import { applyLanguage, translate } from './i18n.js';
import {
  createEmptyStore, loadPortfolioStore, portfolioSignature, referenceMatchesInputs,
  safeRead, safeWrite, savePortfolioStore, STORAGE_KEYS, validatePortfolioStore, MAX_ROWS, MAX_PORTFOLIOS
} from './storage.js';

const $ = (id) => document.getElementById(id);
const MAX_DATA_AGE_MS = 60_000;
const PRICE_SIGNIFICANT_DIGITS = 8;
const PRICE_THRESHOLDS = [
  ['marginCall', 'thresholdMargin', 'margin'],
  ['delayed', 'thresholdDelayed', 'delayed'],
  ['liquidation', 'thresholdLiquidation', 'liquidation']
];
const BASE_ASSET_COLORS = ['#E6A343', '#7788CF', '#36AB93', '#82949E', '#C5A65A'];
const KNOWN_NAMES = {
  BTC:'Bitcoin', ETH:'Ethereum', XAUT:'Tether Gold', USDT:'Tether', USDC:'USD Coin', SOL:'Solana', XRP:'XRP',
  BNB:'BNB', DOGE:'Dogecoin', ADA:'Cardano', TRX:'TRON', LINK:'Chainlink', LTC:'Litecoin', HYPE:'Hyperliquid',
  DOT:'Polkadot', AVAX:'Avalanche', SHIB:'Shiba Inu', BCH:'Bitcoin Cash', TON:'Toncoin', XLM:'Stellar', METH:'Mantle Staked Ether',
  WBTC:'Wrapped Bitcoin', PAXG:'Pax Gold'
};
const localeDefaults = { ru: 'Основной', en: 'Main', uk: 'Основний', pl: 'Główny' };

function ticker(value) { return String(value || '').trim().toUpperCase(); }
function clone(value) { return structuredClone(value); }
function id() { return crypto.randomUUID(); }
function make(tag, className = '', content = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content !== '') element.textContent = String(content);
  return element;
}
function t(key) { return translate(state.locale, key); }
function formatter(options = {}) { return new Intl.NumberFormat(state.locale, options); }
function missingValue(value) { return value === null || value === undefined || (typeof value === 'string' && value.trim() === ''); }
function number(value, digits = 2) {
  if (missingValue(value)) return '—';
  const numeric = Number(value);
  return Number.isFinite(numeric) ? formatter({ maximumFractionDigits: digits }).format(numeric) : '—';
}
function priceNumber(value) {
  if (missingValue(value)) return '—';
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return '—';
  if (numeric === 0) return formatter({ maximumSignificantDigits: PRICE_SIGNIFICANT_DIGITS }).format(0);
  if (numeric < 0.0001) return formatter({ maximumSignificantDigits: PRICE_SIGNIFICANT_DIGITS, notation: 'scientific' }).format(numeric);
  return formatter({ maximumSignificantDigits: PRICE_SIGNIFICANT_DIGITS }).format(numeric);
}
function usd(value, digits = 0) {
  if (missingValue(value)) return '—';
  const numeric = Number(value);
  if (numeric === Infinity) return '∞';
  if (!Number.isFinite(numeric)) return '—';
  if (numeric > 0 && numeric < 0.01) {
    return formatter({ style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', maximumSignificantDigits: PRICE_SIGNIFICANT_DIGITS, notation: 'scientific' }).format(numeric);
  }
  const minimumFractionDigits = numeric > 0 && numeric < 1 ? Math.max(digits, 2) : digits;
  return formatter({ style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', maximumFractionDigits: Math.max(digits, minimumFractionDigits), minimumFractionDigits }).format(numeric);
}
function percent(value, digits = 2) {
  if (missingValue(value)) return '—';
  const numeric = Number(value);
  if (numeric === Infinity) return '∞%';
  return Number.isFinite(numeric) ? `${number(numeric, digits)}%` : '—';
}
function signedDrop(value) {
  if (missingValue(value)) return '—';
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '—';
  return `${numeric === 0 ? '' : '−'}${number(Math.abs(numeric), 2)}%`;
}
function localTime(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0
    ? new Date(numeric).toLocaleTimeString(state.locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '';
}
function fresh(timestamp) {
  return Number.isFinite(Number(timestamp)) && Number(timestamp) > 0 && Date.now() - Number(timestamp) <= MAX_DATA_AGE_MS;
}
function marketFeedReady() {
  const feeds = state.market.feeds || {};
  return feeds.prices?.ok === true && feeds.collateral?.ok === true
    && fresh(feeds.prices.fetchedAt) && fresh(feeds.collateral.fetchedAt);
}
function marketStatusKey() {
  if (!state.market.fetchedAt) return 'marketLoading';
  const feeds = state.market.feeds || {};
  if (!feeds.prices?.ok && !feeds.collateral?.ok) return 'marketUnavailable';
  if (!feeds.prices?.ok || !feeds.collateral?.ok) return 'marketPartial';
  if (!fresh(feeds.prices.fetchedAt) || !fresh(feeds.collateral.fetchedAt)) return 'marketStale';
  return 'dataFresh';
}
function getPrice(coin) { return state.market.prices[ticker(coin)] || null; }
function getTiers(coin) {
  try { return validateTiers(state.market.collateral[ticker(coin)] || []); }
  catch { return null; }
}

const preferenceValue = safeRead(STORAGE_KEYS.preferences, {});
const savedPreferences = preferenceValue && typeof preferenceValue === 'object' && !Array.isArray(preferenceValue) ? preferenceValue : {};
const locale = ['ru', 'en', 'uk', 'pl'].includes(savedPreferences.locale) ? savedPreferences.locale : 'ru';
const loaded = loadPortfolioStore(localeDefaults[locale]);
const state = {
  locale,
  theme: savedPreferences.theme === 'light' ? 'light' : 'dark',
  store: loaded.store,
  storageError: loaded.error,
  activePortfolioId: loaded.store.activePortfolioId,
  mode: 'monitor',
  draft: null,
  editorBase: null,
  returnPortfolioId: null,
  market: { prices: {}, collateral: {}, collateralCoins: [], problems: [], fetchedAt: 0, feeds: { prices: { ok: false, fetchedAt: 0 }, collateral: { ok: false, fetchedAt: 0 } } },
  calculations: new Map(),
  expandedRows: new Set(),
  refreshing: false,
  refreshGeneration: 0,
  refreshAgain: false,
  freshnessTimer: null,
  toastTimer: null,
  tabsFingerprint: ''
};

function activeRecord() { return state.store.portfolios.find((item) => item.id === state.activePortfolioId) || null; }
function activeCalculation() { return state.calculations.get(state.activePortfolioId) || { status: 'market-blocked', key: marketStatusKey() }; }
function persistPreferences() { safeWrite(STORAGE_KEYS.preferences, { locale: state.locale, theme: state.theme }); }
function storeWith(portfolios, activePortfolioId = state.activePortfolioId) {
  return { schemaVersion: 4, activePortfolioId, portfolios };
}
function commitStore(next) {
  if (state.storageError) {
    toast(storageErrorKey());
    return false;
  }
  let validated;
  try { validated = validatePortfolioStore(next); }
  catch {
    showEditorError('invalidData');
    toast('invalidData');
    return false;
  }
  if (!savePortfolioStore(validated)) {
    toast('saveFailed');
    showEditorError('saveFailed');
    return false;
  }
  state.store = validated;
  state.activePortfolioId = validated.activePortfolioId;
  state.storageError = null;
  return true;
}
function storageErrorKey() {
  return state.storageError === 'migration' ? 'migrationFailed'
    : state.storageError === 'corrupt-v4' ? 'corruptStore' : 'saveFailed';
}
function toast(key) {
  const target = $('toast');
  target.textContent = t(key);
  target.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => target.classList.remove('show'), 2600);
}
function showEditorError(key) {
  const target = $('editor-error');
  if (!target) return;
  target.textContent = t(key);
  target.hidden = false;
}
function clearEditorError() {
  $('editor-error').textContent = '';
  $('editor-error').hidden = true;
}

function applyLanguageAndTheme() {
  applyLanguage(state.locale);
  document.title = t('documentTitle');
  document.documentElement.dataset.theme = state.theme;
  $('language').value = state.locale;
  const themeToggle = $('theme-toggle');
  const themeAction = state.theme === 'dark' ? 'switchToLightTheme' : 'switchToDarkTheme';
  themeToggle.setAttribute('aria-label', t(themeAction));
  themeToggle.title = t(themeAction);
  themeToggle.querySelector('[data-theme-icon="sun"]').toggleAttribute('hidden', state.theme !== 'dark');
  themeToggle.querySelector('[data-theme-icon="moon"]').toggleAttribute('hidden', state.theme !== 'light');
  renderMarketStatus();
}

function sourceText(info) {
  if (!info) return t('missingPrice');
  const source = t(info.sourceKey || 'marketSourceIndex');
  const pair = info.symbol ? ` · ${info.symbol}` : '';
  const age = Number.isFinite(info.fetchedAt) && info.fetchedAt > 0
    ? ` · ${number(Math.max(0, Date.now() - info.fetchedAt) / 1000, 0)}s · ${t(fresh(info.fetchedAt) ? 'priceFresh' : 'priceStale')}`
    : '';
  return `${source}${pair}${age}`;
}

function renderMarketStatus() {
  const key = marketStatusKey();
  const feeds = state.market.feeds || {};
  const times = [feeds.prices, feeds.collateral].filter((feed) => feed?.ok && Number(feed.fetchedAt) > 0).map((feed) => Number(feed.fetchedAt));
  const latest = times.length ? Math.min(...times) : 0;
  for (const prefix of ['', 'editor-']) {
    const status = $(`${prefix}market-status`);
    if (!status) continue;
    status.className = `notice market-status${prefix ? ' editor-market-status' : ''}${key === 'dataFresh' ? ' ok' : key === 'marketLoading' ? '' : ' warn'}`;
    $(`${prefix}market-status-text`).textContent = t(key);
    $(`${prefix}market-updated`).textContent = latest ? `${t('marketUpdated')} ${localTime(latest)}` : '';
    $(`${prefix}market-updated`).dateTime = latest ? new Date(latest).toISOString() : '';
  }
}

function renderCoinOptions() {
  if (document.activeElement?.dataset?.field === 'coin') return;
  const coins = new Set(state.market.collateralCoins);
  const sorted = [...coins].sort();
  const list = $('collateral-options');
  if ([...list.options].map((option) => option.value).join('|') === sorted.join('|')) return;
  list.replaceChildren();
  for (const coin of sorted) {
    const option = make('option');
    option.value = coin;
    if (KNOWN_NAMES[coin]) option.label = `${coin} — ${KNOWN_NAMES[coin]}`;
    list.append(option);
  }
}

function assetColor(coin) {
  const value = ticker(coin);
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619) >>> 0;
  const slot = hash % 11;
  if (slot < BASE_ASSET_COLORS.length) return BASE_ASSET_COLORS[slot];
  const hue = hash % 360;
  return `hsl(${hue} 52% 56%)`;
}

function currentPortfolioFor(item) {
  const rows = item.portfolio.collateral.map((row) => {
    const coin = ticker(row.coin);
    return { id: row.id, coin, quantity: row.quantity, tiers: getTiers(coin), price: Number(getPrice(coin)?.price) };
  });
  return { collateral: rows, debtValue: Number(item.reference.debtValue) };
}

function calculatePortfolio(item) {
  if (!item?.reference || !referenceMatchesInputs(item)) return { status: 'unconfirmed', key: 'modeEdit' };
  if (!marketFeedReady()) return { status: 'market-blocked', key: marketStatusKey() };
  if (!item.portfolio.collateral.length) return { status: 'invalid', key: 'missingAsset' };
  const prices = {};
  for (const row of item.portfolio.collateral) {
    const coin = ticker(row.coin);
    if (!coin || !state.market.collateralCoins.includes(coin)) return { status: 'invalid', key: 'unavailableAsset', coin };
    const info = getPrice(coin);
    if (!info || !Number.isFinite(Number(info.price)) || Number(info.price) <= 0 || !fresh(info.fetchedAt)) return { status: 'invalid', key: 'missingPrice', coin };
    if (!getTiers(coin)) return { status: 'invalid', key: 'missingTiers', coin };
    prices[coin] = Number(info.price);
  }
  const portfolio = currentPortfolioFor(item);
  try {
    const result = computePortfolio(portfolio, prices);
    const joint = Object.fromEntries(PRICE_THRESHOLDS.map(([key]) => [key, solveJointDropThreshold(portfolio, FLEXIBLE_PROFILE[key], prices)]));
    return { status: 'ok', portfolio, prices, result, joint };
  } catch (error) {
    const key = error.code === 'tier-range' ? 'tierRange'
      : error.code === 'missing-tiers' ? 'missingTiers'
        : error.code === 'missing-price' ? 'missingPrice'
          : error.code === 'missing-quantity' ? 'missingQuantity' : 'insufficientData';
    return { status: 'invalid', key, code: error.code };
  }
}

function calculateAllPortfolios() {
  const next = new Map();
  for (const item of state.store.portfolios) next.set(item.id, calculatePortfolio(item));
  state.calculations = next;
}

function scheduleFreshnessExpiry() {
  clearTimeout(state.freshnessTimer);
  const feeds = state.market.feeds || {};
  const timestamps = [feeds.prices?.fetchedAt, feeds.collateral?.fetchedAt].filter((value) => Number(value) > 0).map(Number);
  if (!timestamps.length) return;
  const deadline = Math.min(...timestamps) + MAX_DATA_AGE_MS + 1;
  const delay = deadline - Date.now();
  if (delay <= 0) return expireMarketData();
  state.freshnessTimer = window.setTimeout(expireMarketData, delay);
}
function expireMarketData() {
  calculateAllPortfolios();
  renderMarketStatus();
  if (state.mode === 'monitor') renderMonitor();
  else renderEditorDynamic();
}

function renderTabs() {
  const nav = $('portfolio-tabs');
  const list = $('portfolio-tab-list');
  const portfolios = state.store.portfolios;
  const shouldShow = state.mode === 'monitor';
  nav.hidden = !shouldShow;
  if (!shouldShow) {
    list.replaceChildren();
    state.tabsFingerprint = '';
    return;
  }
  const fingerprint = portfolios.map((item) => `${item.id}\u0000${item.name}`).join('\u0001');
  const tabsChanged = state.tabsFingerprint !== fingerprint;
  if (tabsChanged) {
    list.replaceChildren();
    for (const item of portfolios) {
      const tab = make('button', 'portfolio-tab');
      tab.type = 'button';
      tab.dataset.portfolioId = item.id;
      tab.title = item.name;
      tab.textContent = item.name;
      list.append(tab);
    }
    state.tabsFingerprint = fingerprint;
  }
  for (const tab of list.querySelectorAll('[data-portfolio-id]')) {
    const active = tab.dataset.portfolioId === state.activePortfolioId;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-current', active ? 'page' : 'false');
  }
  if (tabsChanged || state.lastRenderedTab !== state.activePortfolioId) {
    list.querySelector(`[data-portfolio-id="${CSS.escape(state.activePortfolioId || '')}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    state.lastRenderedTab = state.activePortfolioId;
  }
}

function renderScreens() {
  const monitor = state.mode === 'monitor';
  $('monitor-screen').hidden = !monitor;
  $('editor-screen').hidden = monitor;
  renderTabs();
  if (monitor) renderMonitor();
  else renderEditor();
}

function solverMessage(result) {
  switch (result?.status) {
    case 'already-reached': return t('alreadyReached');
    case 'no-solution':
    case 'no-finite-price': return t('noSolution');
    case 'threshold-not-reached-at-zero': return t('thresholdNotReachedAtZero');
    case 'tier-range': return t('tierRange');
    case 'insufficient-data':
    case 'missing-price': return t('insufficientData');
    case 'numerical-error': return t('numericalError');
    case 'non-unique': return t('nonUnique');
    case 'zero-collateral': return t('criticalZeroCollateral');
    case 'no-risk': return t('noRisk');
    default: return t('noSolution');
  }
}

function portfolioRiskClass(ltv) {
  if (!Number.isFinite(Number(ltv))) return 'risk-liquidation';
  if (ltv >= FLEXIBLE_PROFILE.liquidation) return 'risk-liquidation';
  if (ltv >= FLEXIBLE_PROFILE.delayed) return 'risk-delayed';
  if (ltv >= FLEXIBLE_PROFILE.marginCall) return 'risk-margin';
  return 'risk-normal';
}
function portfolioRiskText(ltv) {
  if (!Number.isFinite(Number(ltv)) || ltv >= FLEXIBLE_PROFILE.liquidation) return t('riskLiquidation');
  if (ltv >= FLEXIBLE_PROFILE.delayed) return t('riskDelayed');
  if (ltv >= FLEXIBLE_PROFILE.marginCall) return t('riskMargin');
  return t('riskNormal');
}
function setCritical(text, type = 'risk-liquidation') {
  const target = $('monitor-critical');
  target.textContent = text;
  target.className = `critical-state ${type}`;
  target.hidden = !text;
}

function renderOverview(calc) {
  const total = $('metric-total');
  const debt = $('metric-debt');
  const ltv = $('metric-ltv');
  const riskLabel = $('risk-label');
  const bar = $('allocation-bar');
  bar.replaceChildren();
  bar.setAttribute('aria-label', t('allocation'));
  if (calc.status !== 'ok') {
    total.textContent = '—';
    debt.textContent = activeRecord()?.reference ? usd(activeRecord().reference.debtValue, 0) : '—';
    ltv.textContent = '—';
    ltv.className = 'ltv-value';
    riskLabel.className = 'risk-label';
    riskLabel.textContent = '';
    return;
  }
  const { result } = calc;
  total.textContent = usd(result.collateralGross, 0);
  debt.textContent = usd(result.debtValue, 0);
  ltv.textContent = percent(result.ltv, 2);
  ltv.className = `ltv-value ${portfolioRiskClass(result.ltv)}`;
  riskLabel.className = `risk-label ${portfolioRiskClass(result.ltv)}`;
  riskLabel.textContent = portfolioRiskText(result.ltv);
  for (const row of result.collateralRows) {
    if (row.share <= 0) continue;
    const segment = make('span', 'allocation-segment');
    segment.style.width = `${row.share}%`;
    segment.style.backgroundColor = assetColor(row.coin);
    segment.title = `${row.coin}: ${number(row.share, 2)}%`;
    segment.setAttribute('aria-label', `${row.coin}, ${number(row.share, 2)}%`);
    bar.append(segment);
  }
  bar.setAttribute('aria-label', result.collateralRows.map((row) => `${row.coin} ${number(row.share, 2)}%`).join(', '));
}

function detailForRow(item, calc, row, rowResult) {
  const wrapper = make('div', 'asset-details-content');
  const gross = rowResult?.gross;
  const adjusted = rowResult?.adjusted;
  const currentTiers = marketFeedReady() ? getTiers(row.coin) : null;
  const info = getPrice(row.coin);
  const valueLine = (label, value) => {
    const box = make('div');
    box.append(make('span', '', label), make('strong', '', value));
    return box;
  };
  wrapper.append(valueLine(t('rowQuantity'), number(row.quantity, 8)));
  wrapper.append(valueLine(t('rowMarketValue'), usd(gross, 2)));
  wrapper.append(valueLine(t('rowAdjustedValue'), usd(adjusted, 2)));
  if (currentTiers) {
    const title = make('strong', 'individual-title', t('rowTiers'));
    const list = make('ul', 'asset-tier-list');
    for (const tier of currentTiers) {
      const max = Number.isFinite(tier.max) ? usd(tier.max, 0) : '∞';
      list.append(make('li', '', `${usd(tier.min, 0)} – ${max} · ${percent(tier.ratio * 100, 2)}`));
    }
    wrapper.append(title, list);
  }
  if (calc.status === 'ok' && currentTiers) {
    const title = make('strong', 'individual-title', t('individualThresholds'));
    const list = make('ul', 'individual-results');
    const model = calc.portfolio;
    for (const [thresholdKey, labelKey] of PRICE_THRESHOLDS) {
      const level = FLEXIBLE_PROFILE[thresholdKey];
      const result = calc.result.debtValue <= 0 ? { status: 'no-risk' }
        : calc.result.collateralAdjusted <= 0 ? { status: 'zero-collateral' }
          : solvePriceThreshold(model, row.coin, level, 'down', calc.prices);
      const value = result.status === 'ok' ? priceNumber(result.nearest) : solverMessage(result);
      list.append(make('li', '', `${t(labelKey)} ${percent(level, 0)}: ${value}`));
    }
    wrapper.append(title, list);
  }
  const source = make('div', 'asset-source', `${t('quoteSource')}: ${sourceText(info)}`);
  wrapper.append(source);
  return wrapper;
}

function renderAssetRows(calc) {
  const root = $('monitor-assets');
  root.replaceChildren();
  const item = activeRecord();
  if (!item) return;
  let tableData = item.portfolio.collateral.map((row) => ({ ...row, coin: ticker(row.coin), gross: null, adjusted: null, share: null }));
  if (calc.status === 'ok') {
    const aggregateByCoin = new Map(calc.result.collateralRows.map((row) => [row.coin, row]));
    const quantityByCoin = new Map();
    for (const row of item.portfolio.collateral) quantityByCoin.set(ticker(row.coin), (quantityByCoin.get(ticker(row.coin)) || 0) + Number(row.quantity));
    tableData = item.portfolio.collateral.map((row) => {
      const coin = ticker(row.coin);
      const aggregate = aggregateByCoin.get(coin);
      const quantity = Number(row.quantity);
      const totalQuantity = quantityByCoin.get(coin) || 0;
      const gross = quantity * Number(calc.prices[coin]);
      return {
        ...row, coin, gross,
        adjusted: totalQuantity > 0 ? aggregate.adjusted * quantity / totalQuantity : 0,
        share: calc.result.collateralGross > 0 ? gross / calc.result.collateralGross * 100 : null
      };
    });
  }
  const jointLiq = calc.status === 'ok' ? calc.joint.liquidation : null;
  for (let index = 0; index < item.portfolio.collateral.length; index++) {
    const stored = item.portfolio.collateral[index];
    const rowData = tableData[index] || { ...stored, coin: ticker(stored.coin), gross: null, adjusted: null, share: null };
    const rowId = String(stored.id);
    const expanded = state.expandedRows.has(rowId);
    const row = make('tr', `asset-row${expanded ? ' expanded' : ''}`);
    row.dataset.rowId = rowId;
    const assetCell = make('td');
    const summary = make('button', 'asset-summary');
    summary.type = 'button';
    summary.dataset.action = 'toggle-asset-details';
    summary.dataset.rowId = rowId;
    summary.setAttribute('aria-expanded', String(expanded));
    const marker = make('span', 'asset-marker');
    marker.style.backgroundColor = assetColor(rowData.coin);
    const name = make('span', 'asset-ticker', rowData.coin || '—');
    name.prepend(marker);
    const shareText = rowData.share === null || rowData.share === undefined
      ? `— · ${rowData.gross === null ? '—' : usd(rowData.gross, 0)}`
      : `${number(rowData.share, 0)}% · ${usd(rowData.gross, 0)}`;
    summary.append(name, make('span', 'asset-share', shareText));
    assetCell.append(summary);
    row.append(assetCell);
    const info = getPrice(rowData.coin);
    const price = info && fresh(info.fetchedAt) && calc.status === 'ok' ? Number(info.price) : NaN;
    row.append(make('td', 'asset-price current-price', Number.isFinite(price) ? priceNumber(price) : '—'));
    let liquidationText = '—';
    if (calc.status === 'ok' && calc.result.debtValue === 0) liquidationText = t('noRiskShort');
    else if (calc.status === 'ok' && calc.result.collateralAdjusted === 0) liquidationText = t('zeroCollateralShort');
    else if (calc.status === 'ok' && jointLiq?.status === 'ok' && Number.isFinite(price)) liquidationText = priceNumber(price * jointLiq.k);
    else if (calc.status === 'ok' && jointLiq?.status === 'already-reached') liquidationText = t('thresholdReached');
    else if (calc.status === 'ok' && jointLiq && jointLiq.status !== 'no-risk') liquidationText = solverMessage(jointLiq);
    const liquidationCell = make('td', 'asset-price liquidation-price', liquidationText);
    if (liquidationText !== '—' && !/^[\d\s.,−-]+$/.test(liquidationText)) liquidationCell.classList.add('liquidation-state');
    row.append(liquidationCell);
    root.append(row);
    if (expanded) {
      const detailRow = make('tr', 'asset-details-row');
      const detailCell = make('td');
      detailCell.colSpan = 3;
      detailCell.append(detailForRow(item, calc, stored, rowData));
      detailRow.append(detailCell);
      root.append(detailRow);
    }
  }
}

function renderJointRisk(calc) {
  const root = $('joint-risk');
  root.replaceChildren();
  for (const [key, labelKey, className] of PRICE_THRESHOLDS) {
    const column = make('div', `risk-column ${className}`);
    const label = make('span', 'risk-column-label', `${t(labelKey)} · ${percent(FLEXIBLE_PROFILE[key], 0)}`);
    let value = '—';
    let grossValue = '—';
    let statusValue = false;
    if (calc.status === 'ok') {
      const result = calc.joint[key];
      if (result.status === 'ok') {
        value = signedDrop(result.drop);
        const grossAtThreshold = calc.result.collateralGross * result.k;
        if (Number.isFinite(grossAtThreshold) && grossAtThreshold >= 0) grossValue = usd(grossAtThreshold);
      }
      else if (result.status === 'already-reached') { value = t('thresholdReached'); statusValue = true; }
      else if (result.status === 'no-risk') { value = t('noRiskShort'); statusValue = true; }
      else if (result.status === 'zero-collateral') { value = t('zeroCollateralShort'); statusValue = true; }
      else { value = t('statusUnavailable'); statusValue = true; }
    }
    const displayedValue = make('strong', `risk-column-value${statusValue ? ' risk-status-text' : ''}`, value);
    column.append(label, displayedValue, make('span', 'risk-column-gross-value', grossValue));
    root.append(column);
  }
}

function appendDetailStat(root, label, value) {
  const line = make('div', 'detail-stat');
  line.append(make('span', '', label), make('strong', '', value));
  root.append(line);
}
function sourceLink(root, label, url) {
  const link = make('a', '', label);
  link.href = url;
  link.target = '_blank';
  link.rel = 'noreferrer';
  root.append(link);
}
function renderDetails(calc) {
  const root = $('details-body');
  root.replaceChildren();
  const item = activeRecord();
  if (!item) return;
  appendDetailStat(root, t('adjustedTotal'), calc.status === 'ok' ? usd(calc.result.collateralAdjusted, 2) : '—');
  appendDetailStat(root, t('referenceLtv'), item.reference ? percent(item.reference.ltv, 2) : '—');
  appendDetailStat(root, t('confirmedAt'), item.reference ? localTime(item.reference.at) : '—');
  if (item.reference) appendDetailStat(root, t('totalDebt'), usd(item.reference.debtValue, 2));
  root.append(make('h3', '', t('methodology')));
  for (const key of ['jointMethod', 'sharedDropNote', 'constantDebt', 'accountLtvScope', 'gracePeriod', 'independentPositions', 'limitations']) root.append(make('p', '', t(key)));
  root.append(make('p', '', t('disclaimer')));
  root.append(make('h3', '', t('sources')));
  sourceLink(root, t('cryptoSource'), SOURCE_URLS.crypto);
  sourceLink(root, t('ltvSource'), SOURCE_URLS.ltv);
  sourceLink(root, t('collateralSource'), SOURCE_URLS.collateralApi);
  sourceLink(root, t('marketSource'), SOURCE_URLS.tickerApi);
}

function renderMonitor() {
  const item = activeRecord();
  if (!item) {
    state.mode = 'edit';
    state.draft ||= makeDraft(null);
    renderTabs();
    $('monitor-screen').hidden = true;
    $('editor-screen').hidden = false;
    renderEditor();
    return;
  }
  $('monitor-screen').hidden = false;
  const calc = activeCalculation();
  renderOverview(calc);
  renderAssetRows(calc);
  renderJointRisk(calc);
  renderDetails(calc);
  if (calc.status === 'market-blocked') setCritical(t(calc.key));
  else if (calc.status !== 'ok') setCritical(t(calc.key));
  else if (calc.result.debtValue === 0) setCritical(t('noRisk'), 'info');
  else if (calc.result.collateralAdjusted === 0) setCritical(t('criticalZeroCollateral'));
  else if (calc.result.ltv >= FLEXIBLE_PROFILE.liquidation) setCritical(t('riskLiquidation'), 'risk-liquidation');
  else if (calc.result.ltv >= FLEXIBLE_PROFILE.delayed) setCritical(t('riskDelayed'), 'risk-delayed');
  else if (calc.result.ltv >= FLEXIBLE_PROFILE.marginCall) setCritical(t('riskMargin'), 'risk-margin');
  else if (Object.values(calc.joint).some((result) => !['ok', 'no-risk'].includes(result.status))) setCritical(solverMessage(Object.values(calc.joint).find((result) => !['ok', 'no-risk'].includes(result.status))));
  else setCritical('');
}

function makeDraft(item, name = '') {
  if (item) return clone(item);
  return {
    id: id(), name: name || t('addPortfolioNeedsName'),
    portfolio: { collateral: [{ id: id(), coin: '', quantity: '', tiers: [], tierSource: 'auto', tierFetchedAt: 0, allowlistStatus: 'unknown' }] },
    ltvInput: '', reference: null
  };
}

function createEditorRow(row, index) {
  const card = make('article', 'entry-card');
  card.dataset.rowId = row.id;
  card.dataset.index = String(index);
  const coinLabel = make('label', 'field entry-asset');
  coinLabel.append(make('span', '', t('asset')));
  const coin = make('input');
  coin.type = 'text'; coin.autocomplete = 'off'; coin.spellcheck = false;
  coin.setAttribute('list', 'collateral-options'); coin.placeholder = t('chooseAsset');
  coin.dataset.field = 'coin';
  coinLabel.append(coin);
  const qtyLabel = make('label', 'field entry-quantity');
  qtyLabel.append(make('span', '', t('quantity')));
  const qty = make('input');
  qty.type = 'number'; qty.min = '0'; qty.step = 'any'; qty.inputMode = 'decimal'; qty.placeholder = '0'; qty.dataset.field = 'quantity';
  qtyLabel.append(qty);
  const remove = make('button', 'remove-button', '×');
  remove.type = 'button'; remove.dataset.action = 'remove-asset'; remove.setAttribute('aria-label', t('remove'));
  const meta = make('div', 'entry-meta'); meta.dataset.role = 'entry-meta';
  card.append(coinLabel, qtyLabel, remove, meta);
  return card;
}

function syncEditorRow(card, row, index) {
  card.dataset.index = String(index);
  const coin = card.querySelector('[data-field="coin"]');
  const quantity = card.querySelector('[data-field="quantity"]');
  const coinLabel = card.querySelector('.entry-asset > span');
  const qtyLabel = card.querySelector('.entry-quantity > span');
  coinLabel.textContent = t('asset');
  qtyLabel.textContent = t('quantity');
  coin.placeholder = t('chooseAsset');
  card.querySelector('[data-action="remove-asset"]').setAttribute('aria-label', t('remove'));
  const visibleCoin = row.coinDraft ?? row.coin ?? '';
  if (document.activeElement !== coin && coin.value !== visibleCoin) coin.value = visibleCoin;
  const savedQuantity = row.quantity === '' || row.quantity === null || row.quantity === undefined ? '' : String(row.quantity);
  if (document.activeElement !== quantity && quantity.value !== savedQuantity) quantity.value = savedQuantity;
  updateEditorRowMeta(card, row);
}
function updateEditorRowMeta(card, row) {
  const info = row.coin ? getPrice(row.coin) : null;
  const tiers = row.coin && marketFeedReady() ? getTiers(row.coin) : null;
  const parts = [];
  if (info && fresh(info.fetchedAt)) parts.push(`${t('now')}: ${priceNumber(info.price)} USD`);
  if (info) parts.push(sourceText(info));
  if (row.coin) parts.push(tiers?.length ? `${t('rowTiers')}: ${tiers.length}` : t('missingTiers'));
  card.querySelector('[data-role="entry-meta"]').textContent = parts.join(' · ');
}
function renderEditorDynamic() {
  if (state.mode !== 'edit' || !state.draft) return;
  for (const card of $('asset-list').children) {
    const row = state.draft.portfolio.collateral.find((item) => item.id === card.dataset.rowId);
    if (row) updateEditorRowMeta(card, row);
  }
  renderCoinOptions();
  renderMarketStatus();
}
function draftFinancialChanged() {
  const base = state.editorBase;
  if (!base) return true;
  const inputValue = String(state.draft.ltvInput ?? '').trim();
  const currentLtv = inputValue === '' ? null : Number(inputValue);
  const oldLtv = String(base.ltvInput ?? '').trim() === '' ? null : Number(base.ltvInput);
  return currentLtv !== oldLtv || state.draft.portfolio.collateral.some((row) => Object.hasOwn(row, 'coinDraft'))
    || portfolioSignature(state.draft.portfolio) !== portfolioSignature(base.portfolio);
}
function renderEditorPreview() {
  const preview = $('reference-preview');
  if (!state.draft) { preview.textContent = ''; return; }
  const ltv = String(state.draft.ltvInput ?? '').trim();
  preview.textContent = ltv ? `${t('previewLtv')}: ${percent(Number(ltv), 2)}` : '';
}
function renderEditor() {
  const draft = state.draft;
  if (!draft) return;
  $('editor-screen').hidden = false;
  $('editor-title').textContent = draft.name || t('modeEdit');
  const nameInput = $('portfolio-name');
  if (document.activeElement !== nameInput && nameInput.value !== draft.name) nameInput.value = draft.name;
  const ltv = $('current-ltv');
  if (document.activeElement !== ltv && ltv.value !== String(draft.ltvInput ?? '')) ltv.value = String(draft.ltvInput ?? '');
  const root = $('asset-list');
  const desired = new Set(draft.portfolio.collateral.map((row) => row.id));
  for (const card of [...root.children]) if (!desired.has(card.dataset.rowId)) card.remove();
  draft.portfolio.collateral.forEach((row, index) => {
    let card = [...root.children].find((item) => item.dataset.rowId === row.id);
    if (!card) card = createEditorRow(row, index);
    syncEditorRow(card, row, index);
    const current = root.children[index];
    if (current !== card) root.insertBefore(card, current || null);
  });
  $('empty-assets').hidden = draft.portfolio.collateral.length > 0;
  $('empty-assets').textContent = t('emptyAssets');
  $('delete-area').hidden = !state.editorBase;
  $('save-name').hidden = !state.editorBase;
  renderEditorPreview();
  renderCoinOptions();
  renderMarketStatus();
}

function openEditor(item = activeRecord(), options = {}) {
  state.mode = 'edit';
  state.editorBase = item ? clone(item) : null;
  state.draft = makeDraft(item, options.name || '');
  state.returnPortfolioId = options.returnPortfolioId ?? (item ? item.id : state.activePortfolioId);
  clearEditorError();
  $('delete-confirm').hidden = true;
  renderScreens();
}
function openNewPortfolio() {
  if (state.store.portfolios.length >= MAX_PORTFOLIOS) {
    toast('tooManyPortfolios');
    return;
  }
  const current = activeRecord();
  const numberSuffix = state.store.portfolios.length ? ` ${state.store.portfolios.length + 1}` : '';
  const name = `${t('addPortfolioNeedsName')}${numberSuffix}`;
  openEditor(null, { name, returnPortfolioId: current?.id || null });
}
function cancelEditor() {
  if (state.editorBase) {
    state.draft = clone(state.editorBase);
    clearEditorError();
    if (referenceMatchesInputs(state.editorBase)) {
      state.activePortfolioId = state.editorBase.id;
      state.mode = 'monitor';
      state.editorBase = null;
      renderScreens();
    } else {
      renderEditor();
    }
    return;
  }
  if (state.returnPortfolioId && state.store.portfolios.some((item) => item.id === state.returnPortfolioId && referenceMatchesInputs(item))) {
    if (!commitStore(storeWith(state.store.portfolios, state.returnPortfolioId))) return;
    state.mode = 'monitor';
    state.draft = null;
    renderScreens();
  } else {
    state.draft = makeDraft(null);
    clearEditorError();
    renderEditor();
  }
}

function globalDataValid() { return marketFeedReady(); }
function currentPriceAndTiers(coin) {
  const price = getPrice(coin);
  const tiers = getTiers(coin);
  if (!globalDataValid()) return { key: marketStatusKey() };
  if (!state.market.collateralCoins.includes(coin)) return { key: 'unavailableAsset' };
  if (!price || !Number.isFinite(Number(price.price)) || Number(price.price) <= 0 || !fresh(price.fetchedAt)) return { key: 'missingPrice' };
  if (!tiers) return { key: 'missingTiers' };
  return { price: Number(price.price), tiers, info: price };
}
function validateDraft(draft) {
  const name = String(draft.name || '').trim();
  if (!name) return { key: 'missingName' };
  if (name.length > 100) return { key: 'nameTooLong' };
  const rawLtv = String(draft.ltvInput ?? '').trim();
  const ltv = rawLtv === '' ? null : Number(rawLtv);
  if (!Number.isFinite(ltv) || ltv < 0 || ltv > 1000) return { key: 'invalidLtv' };
  if (!Array.isArray(draft.portfolio?.collateral) || draft.portfolio.collateral.length > MAX_ROWS) return { key: 'tooManyAssets' };
  if (!draft.portfolio.collateral.length) return { key: 'missingAsset' };
  if (!globalDataValid()) return { key: marketStatusKey() };
  const seen = new Set();
  const prices = {};
  const rows = [];
  for (const row of draft.portfolio.collateral) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return { key: 'invalidData' };
    if (Object.hasOwn(row, 'coinDraft')) return { key: 'confirmAssetSelection' };
    const coin = ticker(row.coin);
    if (!/^[A-Z0-9._-]{1,24}$/.test(coin) || !state.market.collateralCoins.includes(coin)) return { key: 'missingAsset' };
    if (seen.has(coin)) return { key: 'duplicateAsset' };
    seen.add(coin);
    if (row.quantity === '' || !Number.isFinite(Number(row.quantity)) || Number(row.quantity) < 0) return { key: 'missingQuantity' };
    if (Number(row.quantity) > 1e35) return { key: 'numberOutOfRange' };
    const current = currentPriceAndTiers(coin);
    if (current.key) return { key: current.key };
    prices[coin] = current.price;
    rows.push({ id: row.id, coin, quantity: Number(row.quantity), tiers: current.tiers, price: current.price, tierSource: 'api', tierFetchedAt: state.market.feeds.collateral.fetchedAt, allowlistStatus: 'allowed' });
  }
  let result;
  try { result = computePortfolio({ collateral: rows, debtValue: 0 }, prices); }
  catch (error) {
    return { key: error.code === 'tier-range' ? 'tierRange' : error.code === 'missing-tiers' ? 'missingTiers' : 'insufficientData' };
  }
  if (!Number.isFinite(result.collateralGross) || !Number.isFinite(result.collateralAdjusted)
    || result.collateralGross > 1e35 || result.collateralAdjusted > 1e35) return { key: 'numberOutOfRange' };
  if (result.collateralAdjusted <= 0) return { key: 'zeroCollateral' };
  return { name, ltv, rows, prices, collateralValue: result.collateralAdjusted };
}

function confirmPortfolio() {
  clearEditorError();
  if (state.storageError) { showEditorError(storageErrorKey()); return; }
  const draft = state.draft;
  if (!draft) return;
  const validated = validateDraft(draft);
  if (validated.key) { showEditorError(validated.key); return; }
  const itemId = state.editorBase?.id || draft.id || id();
  const portfolio = { collateral: validated.rows };
  const reference = {
    ltv: validated.ltv,
    collateralValue: validated.collateralValue,
    debtValue: validated.collateralValue * validated.ltv / 100,
    prices: { ...validated.prices },
    signature: portfolioSignature(portfolio),
    at: Date.now()
  };
  if (!Number.isFinite(reference.debtValue) || reference.debtValue < 0 || reference.debtValue > 1e35) { showEditorError('numberOutOfRange'); return; }
  const confirmed = { id: itemId, name: validated.name, portfolio: { collateral: portfolio.collateral }, ltvInput: String(draft.ltvInput), reference };
  const exists = state.store.portfolios.some((item) => item.id === itemId);
  const portfolios = exists
    ? state.store.portfolios.map((item) => item.id === itemId ? confirmed : item)
    : [...state.store.portfolios, confirmed];
  const next = storeWith(portfolios, itemId);
  if (!commitStore(next)) return;
  state.activePortfolioId = itemId;
  state.mode = 'monitor'; state.draft = null; state.editorBase = null;
  state.expandedRows.clear();
  calculateAllPortfolios();
  renderScreens();
}

function savePortfolioName() {
  clearEditorError();
  const base = state.editorBase;
  const name = String(state.draft?.name || '').trim();
  if (!base) return;
  if (!name) { showEditorError('missingName'); return; }
  if (name.length > 100) { showEditorError('nameTooLong'); return; }
  const financialDraftChanged = draftFinancialChanged();
  const updated = { ...clone(base), name };
  const portfolios = state.store.portfolios.map((item) => item.id === updated.id ? updated : item);
  if (!commitStore(storeWith(portfolios, updated.id))) return;
  state.draft.name = name;
  state.editorBase = clone(updated);
  if (!financialDraftChanged && referenceMatchesInputs(updated)) {
    state.mode = 'monitor';
    state.activePortfolioId = updated.id;
    state.draft = null;
    state.editorBase = null;
    calculateAllPortfolios();
  }
  renderScreens();
}

function deleteActivePortfolio() {
  const item = state.editorBase;
  if (!item) return;
  const currentIndex = state.store.portfolios.findIndex((entry) => entry.id === item.id);
  const remaining = state.store.portfolios.filter((entry) => entry.id !== item.id);
  const nextActive = remaining.length ? remaining[Math.min(Math.max(currentIndex, 0), remaining.length - 1)].id : null;
  const next = storeWith(remaining, nextActive);
  if (!commitStore(next)) return;
  state.expandedRows.clear();
  state.editorBase = null;
  if (remaining.length) {
    state.activePortfolioId = nextActive;
    const selected = remaining.find((entry) => entry.id === nextActive);
    if (referenceMatchesInputs(selected)) {
      state.mode = 'monitor'; state.draft = null;
    } else {
      state.mode = 'edit'; state.editorBase = clone(selected); state.draft = clone(selected);
    }
  } else {
    state.activePortfolioId = null;
    state.mode = 'edit';
    state.draft = makeDraft(null);
  }
  calculateAllPortfolios();
  renderScreens();
}

function addAsset() {
  if (state.draft.portfolio.collateral.length >= MAX_ROWS) { showEditorError('tooManyAssets'); return; }
  if (!globalDataValid() || !state.market.collateralCoins.length) { showEditorError('addNeedsData'); return; }
  const row = { id: id(), coin: '', quantity: '', tiers: [], tierSource: 'auto', tierFetchedAt: 0, allowlistStatus: 'unknown' };
  state.draft.portfolio.collateral.push(row);
  renderEditor();
  const input = [...$('asset-list').querySelectorAll('[data-field="coin"]')].at(-1);
  input?.focus();
}
function removeAsset(rowId) {
  state.draft.portfolio.collateral = state.draft.portfolio.collateral.filter((row) => row.id !== rowId);
  clearEditorError();
  renderEditor();
}

function handleEditorInput(event) {
  const target = event.target;
  if (target.id === 'portfolio-name') {
    state.draft.name = target.value;
    $('editor-title').textContent = target.value || t('modeEdit');
    return;
  }
  if (target.id === 'current-ltv') {
    state.draft.ltvInput = target.value;
    renderEditorPreview();
    clearEditorError();
    return;
  }
  const card = target.closest('.entry-card');
  if (!card) return;
  const row = state.draft.portfolio.collateral.find((item) => item.id === card.dataset.rowId);
  if (!row) return;
  if (target.dataset.field === 'coin') {
    row.coinDraft = target.value;
    clearEditorError();
  } else if (target.dataset.field === 'quantity') {
    row.quantity = target.value === '' ? '' : Number(target.value);
    clearEditorError();
  }
  updateEditorRowMeta(card, row);
}
function handleEditorChange(event) {
  const input = event.target;
  if (input.dataset.field !== 'coin') return;
  const card = input.closest('.entry-card');
  const row = state.draft.portfolio.collateral.find((item) => item.id === card?.dataset.rowId);
  if (!row) return;
  const coin = ticker(input.value);
  const duplicate = coin && state.draft.portfolio.collateral.some((other) => other.id !== row.id && ticker(other.coin) === coin);
  if (coin && (!/^[A-Z0-9._-]{1,24}$/.test(coin) || !state.market.collateralCoins.includes(coin) || duplicate)) {
    row.coin = ''; row.coinDraft = '';
    input.value = '';
    showEditorError(duplicate ? 'duplicateAsset' : state.market.collateralCoins.includes(coin) ? 'missingAsset' : 'unavailableAsset');
    updateEditorRowMeta(card, row);
    return;
  }
  row.coin = coin;
  delete row.coinDraft;
  row.allowlistStatus = coin ? 'allowed' : 'unknown';
  clearEditorError();
  renderCoinOptions();
  updateEditorRowMeta(card, row);
}

function updateActivePortfolio(idValue) {
  const target = state.store.portfolios.find((item) => item.id === idValue);
  if (!target) return;
  const previous = state.activePortfolioId;
  const next = storeWith(state.store.portfolios, target.id);
  if (!commitStore(next)) { state.activePortfolioId = previous; return; }
  state.expandedRows.clear();
  renderTabs(); renderMonitor();
}

async function refreshMarket() {
  if (state.refreshing) { state.refreshAgain = true; return; }
  state.refreshing = true;
  const generation = state.refreshGeneration;
  $('refresh-market').disabled = true;
  let applySnapshot = true;
  try {
    const snapshot = await fetchMarketData();
    if (generation !== state.refreshGeneration) { state.refreshAgain = true; applySnapshot = false; }
    else state.market = snapshot;
  } catch {
    if (generation !== state.refreshGeneration) { state.refreshAgain = true; applySnapshot = false; }
    else state.market = { prices: {}, collateral: {}, collateralCoins: [], problems: [t('refreshFailed')], fetchedAt: Date.now(), feeds: { prices: { ok: false, fetchedAt: 0 }, collateral: { ok: false, fetchedAt: 0 } } };
  } finally {
    state.refreshing = false;
    $('refresh-market').disabled = false;
  }
  if (!applySnapshot) {
    if (state.refreshAgain) { state.refreshAgain = false; void refreshMarket(); }
    return;
  }
  calculateAllPortfolios();
  renderMarketStatus();
  renderCoinOptions();
  if (state.mode === 'monitor') renderMonitor();
  else renderEditorDynamic();
  scheduleFreshnessExpiry();
  if (state.refreshAgain) { state.refreshAgain = false; void refreshMarket(); }
}

function bindEvents() {
  $('language').addEventListener('change', () => {
    state.locale = ['ru', 'en', 'uk', 'pl'].includes($('language').value) ? $('language').value : 'en';
    persistPreferences(); applyLanguageAndTheme();
    if (state.mode === 'monitor') { state.tabsFingerprint = ''; renderTabs(); renderMonitor(); }
    else { renderEditor(); }
  });
  $('theme-toggle').addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    persistPreferences(); applyLanguageAndTheme();
  });
  $('refresh-market').addEventListener('click', () => void refreshMarket());
  $('add-portfolio').addEventListener('click', openNewPortfolio);
  $('portfolio-tabs').addEventListener('click', (event) => {
    const tab = event.target.closest('[data-portfolio-id]');
    if (tab && tab.dataset.portfolioId !== state.activePortfolioId) updateActivePortfolio(tab.dataset.portfolioId);
  });
  $('monitor-assets').addEventListener('click', (event) => {
    const button = event.target.closest('[data-action="toggle-asset-details"]');
    if (!button) return;
    const rowId = button.dataset.rowId;
    if (state.expandedRows.has(rowId)) state.expandedRows.delete(rowId); else state.expandedRows.add(rowId);
    renderMonitor();
  });
  $('edit-open').addEventListener('click', () => openEditor(activeRecord()));
  $('add-asset').addEventListener('click', addAsset);
  $('asset-list').addEventListener('input', handleEditorInput);
  $('asset-list').addEventListener('change', handleEditorChange);
  $('asset-list').addEventListener('click', (event) => {
    const button = event.target.closest('[data-action="remove-asset"]');
    if (button) removeAsset(button.closest('.entry-card')?.dataset.rowId);
  });
  $('portfolio-name').addEventListener('input', handleEditorInput);
  $('current-ltv').addEventListener('input', handleEditorInput);
  $('confirm-portfolio').addEventListener('click', confirmPortfolio);
  $('save-name').addEventListener('click', savePortfolioName);
  $('cancel-edit').addEventListener('click', cancelEditor);
  $('delete-open').addEventListener('click', () => { $('delete-confirm').hidden = false; });
  $('delete-cancel-button').addEventListener('click', () => { $('delete-confirm').hidden = true; });
  $('delete-confirm-button').addEventListener('click', deleteActivePortfolio);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    state.refreshGeneration++;
    const feeds = state.market.feeds || {};
    state.market.feeds = {
      prices: { ...feeds.prices, ok: false },
      collateral: { ...feeds.collateral, ok: false }
    };
    calculateAllPortfolios();
    renderMarketStatus();
    if (state.mode === 'monitor') renderMonitor(); else renderEditorDynamic();
    void refreshMarket();
  });
}

function initialize() {
  applyLanguageAndTheme();
  if (state.storageError === 'migration' || state.storageError === 'corrupt-v4' || state.storageError === 'read') {
    const key = storageErrorKey();
    if (state.store.portfolios.length) {
      state.mode = 'monitor';
    } else {
      state.mode = 'edit'; state.draft = makeDraft(null);
    }
    window.setTimeout(() => { toast(key); if (state.mode === 'edit') showEditorError(key); }, 0);
  } else {
    const active = activeRecord();
    if (active && referenceMatchesInputs(active)) state.mode = 'monitor';
    else if (active) { state.mode = 'edit'; state.editorBase = clone(active); state.draft = clone(active); }
    else { state.mode = 'edit'; state.draft = makeDraft(null); }
  }
  bindEvents();
  renderMarketStatus(); renderCoinOptions(); renderScreens();
  calculateAllPortfolios();
  void refreshMarket();
  window.setInterval(() => { if (!document.hidden) void refreshMarket(); }, 15000);
}

try {
  initialize();
  const startupError = $('startup-error');
  if (startupError) startupError.hidden = true;
} catch (error) {
  console.error('Calculator initialization failed.', error);
  const startupError = document.getElementById('startup-error');
  if (startupError) {
    try { startupError.querySelector('[data-i18n="startupError"]').textContent = translate(state.locale, 'startupError'); }
    catch { /* The static fallback message remains visible if localization also failed. */ }
    startupError.hidden = false;
  }
}
