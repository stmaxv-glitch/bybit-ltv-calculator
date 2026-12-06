import { validateTiers } from './math.js';

export const STORAGE_KEYS = {
  current: 'bybit-ltv-calculator.current.v4',
  legacyCurrent: 'bybit-ltv-calculator.current.v3',
  preferences: 'bybit-ltv-calculator.preferences.v3'
};

export const MAX_ROWS = 1000;
export const MAX_PORTFOLIOS = 100;
const MAX_TICKER = /^[A-Z0-9._-]{1,24}$/;
const EMPTY_PORTFOLIO = () => ({ collateral: [] });

export function safeRead(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch { return fallback; }
}

export function safeWrite(key, value) {
  try {
    const raw = JSON.stringify(value, (_name, item) => item === Infinity ? 'Infinity' : item === -Infinity ? '-Infinity' : item);
    localStorage.setItem(key, raw);
    return true;
  } catch { return false; }
}

function record(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function safeCoin(value) {
  const ticker = String(value || '').trim().toUpperCase();
  if (!MAX_TICKER.test(ticker)) throw new Error('Invalid asset ticker.');
  return ticker;
}
function finite(value, name) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 1e35) throw new Error(`Invalid ${name}.`);
  return number;
}

export function validatePortfolio(value) {
  if (!record(value) || !Array.isArray(value.collateral) || value.collateral.length > MAX_ROWS) throw new Error('Invalid collateral portfolio.');
  const collateral = value.collateral.map((row) => {
    if (!record(row)) throw new Error('Invalid collateral row.');
    const quantity = row.quantity === '' || row.quantity === null || row.quantity === undefined ? '' : finite(row.quantity, 'collateral quantity');
    if (!Array.isArray(row.tiers) || row.tiers.length > 50) throw new Error('Invalid collateral tiers.');
    const tiers = row.tiers.length ? validateTiers(row.tiers) : [];
    return {
      id: String(row.id || globalThis.crypto?.randomUUID?.() || `row-${Math.random().toString(36).slice(2)}`),
      coin: row.coin === '' || row.coin === null || row.coin === undefined ? '' : safeCoin(row.coin),
      quantity,
      tiers,
      tierSource: row.tierSource === 'api' ? 'api' : 'auto',
      tierFetchedAt: Number.isFinite(Number(row.tierFetchedAt)) ? Math.max(0, Number(row.tierFetchedAt)) : 0,
      allowlistStatus: ['allowed', 'removed', 'unknown'].includes(row.allowlistStatus) ? row.allowlistStatus : 'unknown'
    };
  });
  return { collateral };
}

export function validateReference(value) {
  if (!record(value)) return null;
  try {
    const ltv = finite(value.ltv, 'reference LTV');
    if (ltv < 0 || ltv > 1000) return null;
    const collateralValue = finite(value.collateralValue, 'reference collateral value');
    const debtValue = finite(value.debtValue, 'reference debt value');
    if (collateralValue <= 0 || debtValue < 0 || !record(value.prices)) return null;
    const prices = {};
    for (const [ticker, raw] of Object.entries(value.prices)) {
      const price = finite(raw, 'reference price');
      if (price <= 0) return null;
      prices[safeCoin(ticker)] = price;
    }
    return { ltv, collateralValue, debtValue, prices, signature: String(value.signature || ''), at: finite(value.at, 'reference time') };
  } catch { return null; }
}

function validId(value) {
  const id = String(value ?? '').trim();
  if (!id || id.length > 100 || /[\u0000-\u001f]/.test(id)) throw new Error('Invalid portfolio id.');
  return id;
}

export function validatePortfolioRecord(value) {
  if (!record(value)) throw new Error('Invalid portfolio record.');
  const id = validId(value.id);
  const name = String(value.name ?? '').trim().slice(0, 100);
  if (!name) throw new Error('Portfolio name is required.');
  const portfolio = validatePortfolio(value.portfolio);
  const ltvInput = String(value.ltvInput ?? '').slice(0, 40);
  const reference = value.reference === null || value.reference === undefined ? null : validateReference(value.reference);
  if (value.reference && !reference) throw new Error('Invalid portfolio reference.');
  return { id, name, portfolio, ltvInput, reference };
}

export function validatePortfolioStore(value) {
  if (!record(value) || value.schemaVersion !== 4 || !Array.isArray(value.portfolios) || value.portfolios.length > MAX_PORTFOLIOS) throw new Error('Invalid portfolio store.');
  const portfolios = value.portfolios.map(validatePortfolioRecord);
  const ids = new Set();
  for (const item of portfolios) {
    if (ids.has(item.id)) throw new Error('Duplicate portfolio id.');
    ids.add(item.id);
  }
  const activePortfolioId = value.activePortfolioId === null || value.activePortfolioId === '' || value.activePortfolioId === undefined
    ? null : validId(value.activePortfolioId);
  return { schemaVersion: 4, activePortfolioId: activePortfolioId && ids.has(activePortfolioId) ? activePortfolioId : portfolios[0]?.id ?? null, portfolios };
}

export function createEmptyStore() {
  return { schemaVersion: 4, activePortfolioId: null, portfolios: [] };
}

function storageString(value) {
  return JSON.stringify(value, (_name, item) => item === Infinity ? 'Infinity' : item === -Infinity ? '-Infinity' : item);
}

export function savePortfolioStore(value) {
  let previousRaw = null;
  let hadPrevious = false;
  let previousRead = false;
  try {
    const validated = validatePortfolioStore(value);
    const raw = storageString(validated);
    previousRaw = localStorage.getItem(STORAGE_KEYS.current);
    previousRead = true;
    hadPrevious = previousRaw !== null;
    localStorage.setItem(STORAGE_KEYS.current, raw);
    const readBack = localStorage.getItem(STORAGE_KEYS.current);
    if (readBack !== raw) throw new Error('Portfolio write readback mismatch.');
    validatePortfolioStore(JSON.parse(readBack));
    return true;
  } catch {
    if (previousRead) {
      try {
        if (hadPrevious) localStorage.setItem(STORAGE_KEYS.current, previousRaw);
        else localStorage.removeItem(STORAGE_KEYS.current);
      } catch { /* A rejected storage write normally leaves the original bytes intact. */ }
    }
    return false;
  }
}

function parseV3(value, defaultName) {
  if (!record(value) || value.schemaVersion !== 3) throw new Error('Invalid v3 portfolio.');
  const portfolio = validatePortfolio(value.portfolio);
  const reference = value.reference === null || value.reference === undefined ? null : validateReference(value.reference);
  if (value.reference && !reference) throw new Error('Invalid v3 reference.');
  const id = globalThis.crypto?.randomUUID?.() || `portfolio-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return {
    id,
    name: String(defaultName || 'Main').trim().slice(0, 100) || 'Main',
    portfolio,
    ltvInput: String(value.ltvInput ?? '').slice(0, 40),
    reference
  };
}

export function loadPortfolioStore(defaultName = 'Main') {
  let v4raw;
  try { v4raw = localStorage.getItem(STORAGE_KEYS.current); }
  catch { return { store: createEmptyStore(), error: 'read', source: 'v4' }; }

  // A present but invalid v4 must never trigger a stale v3 re-import.
  if (v4raw !== null) {
    try { return { store: validatePortfolioStore(JSON.parse(v4raw)), error: null, source: 'v4', migrated: false }; }
    catch { return { store: createEmptyStore(), error: 'corrupt-v4', source: 'v4', migrated: false }; }
  }

  let legacyRaw;
  try { legacyRaw = localStorage.getItem(STORAGE_KEYS.legacyCurrent); }
  catch { return { store: createEmptyStore(), error: 'read', source: 'v3', migrated: false }; }
  if (legacyRaw === null) return { store: createEmptyStore(), error: null, source: 'empty', migrated: false };

  try {
    const legacy = parseV3(JSON.parse(legacyRaw), defaultName);
    const store = validatePortfolioStore({ schemaVersion: 4, activePortfolioId: legacy.id, portfolios: [legacy] });
    const nextRaw = storageString(store);
    localStorage.setItem(STORAGE_KEYS.current, nextRaw);
    const readBack = localStorage.getItem(STORAGE_KEYS.current);
    if (readBack !== nextRaw) throw new Error('Migration readback mismatch.');
    const verified = validatePortfolioStore(JSON.parse(readBack));
    if (storageString(verified) !== nextRaw) throw new Error('Migration validation mismatch.');
    return { store: verified, error: null, source: 'v3', migrated: true };
  } catch {
    return { store: createEmptyStore(), error: 'migration', source: 'v3', migrated: false };
  }
}

export function portfolioSignature(portfolio) {
  return JSON.stringify((portfolio?.collateral || []).map((row) => ({
    id: row.id,
    coin: String(row.coin || '').trim().toUpperCase(),
    quantity: row.quantity
  })));
}

export function referenceMatchesInputs(item) {
  if (!item?.reference) return false;
  const ltv = String(item.ltvInput ?? '').trim();
  const numericLtv = ltv === '' ? null : Number(ltv);
  if (!Number.isFinite(numericLtv) || numericLtv !== Number(item.reference.ltv)) return false;
  try {
    const stored = JSON.parse(item.reference.signature);
    if (!Array.isArray(stored)) return false;
    const normalized = JSON.stringify(stored.map((row) => ({ id: row.id, coin: String(row.coin || '').trim().toUpperCase(), quantity: row.quantity })));
    return normalized === portfolioSignature(item.portfolio);
  } catch { return false; }
}
