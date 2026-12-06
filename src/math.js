export const EPS = 1e-10;

function isFinitePositive(value) {
  return Number.isFinite(Number(value)) && Number(value) > 0;
}

function scaledTolerance(...values) {
  const scale = Math.max(0, ...values.filter(Number.isFinite).map((value) => Math.abs(value)));
  return Math.max(Number.MIN_VALUE, scale * 1e-12);
}

export function validateTiers(tiers) {
  if (!Array.isArray(tiers) || !tiers.length) throw inputError('missing-tiers', 'Для актива не заданы уровни оценки.');
  const normalized = tiers.map((tier) => {
    const minValue = tier.min ?? tier.minValue;
    const maxValue = tier.max ?? tier.maxValue;
    const ratioValue = tier.ratio ?? tier.collateralRatio;
    if (minValue === '' || minValue === null || minValue === undefined || ratioValue === '' || ratioValue === null || ratioValue === undefined || maxValue === null || maxValue === undefined) {
      throw inputError('missing-tiers', 'Уровни оценки залога заполнены не полностью.');
    }
    return { min: Number(minValue), max: maxValue === '' ? Infinity : Number(maxValue), ratio: Number(ratioValue) };
  }).sort((a, b) => a.min - b.min);
  let next = 0;
  for (const tier of normalized) {
    if (!Number.isFinite(tier.min) || tier.min < 0 || !(tier.max > tier.min) || !Number.isFinite(tier.ratio) || tier.ratio < 0 || tier.ratio > 1) {
      throw inputError('invalid-tiers', 'Некорректный диапазон или коэффициент уровня оценки.');
    }
    if (tier.min > next + 1e-7 || tier.min < next - 1e-7) throw inputError('invalid-tiers', 'В уровнях оценки есть разрыв или пересечение.');
    next = tier.max;
  }
  if (!Number.isFinite(normalized.at(-1).max) && normalized.at(-1).max !== Infinity) throw new Error('Некорректная верхняя граница уровня.');
  return normalized;
}

export function adjustedValue(grossUsd, tiers) {
  if (!Number.isFinite(grossUsd) || grossUsd < 0) throw inputError('invalid-quantity', 'Стоимость залога должна быть конечной и неотрицательной.');
  const rows = validateTiers(tiers);
  const maximum = rows.at(-1).max;
  if (Number.isFinite(maximum) && grossUsd > maximum + Math.max(1e-8, maximum * 1e-12)) throw inputError('tier-range', 'Стоимость залога выше последней официальной ступени; коэффициент для этой части неизвестен.');
  let adjusted = 0;
  for (const tier of rows) {
    const portion = Math.max(0, Math.min(grossUsd, tier.max) - tier.min);
    adjusted += portion * tier.ratio;
  }
  return adjusted;
}

function inputError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function aggregateCollateral(collateral) {
  const grouped = new Map();
  for (const row of collateral) {
    const coin = String(row.coin || '').trim().toUpperCase();
    if (!coin) continue;
    if (row.quantity === '' || row.quantity === null || row.quantity === undefined) throw inputError('missing-quantity', `Укажите количество залога ${coin}.`);
    const quantity = Number(row.quantity);
    if (!Number.isFinite(quantity) || quantity < 0) throw inputError('invalid-quantity', `Некорректное количество залога ${coin}.`);
    const existing = grouped.get(coin);
    if (existing && JSON.stringify(existing.tiers) !== JSON.stringify(row.tiers)) throw new Error(`Для ${coin} указано несколько разных шкал оценки.`);
    if (!Array.isArray(row.tiers) || !row.tiers.length) throw inputError('missing-tiers', `Для ${coin} не заданы коэффициенты оценки залога.`);
    grouped.set(coin, { coin, quantity: (existing?.quantity || 0) + quantity, tiers: validateTiers(row.tiers), price: existing?.price ?? row.price });
  }
  return [...grouped.values()];
}

export function computePortfolio(portfolio, priceOverrides = {}) {
  const collateral = aggregateCollateral(portfolio.collateral || []);
  if (portfolio.debtValue === '' || portfolio.debtValue === null || portfolio.debtValue === undefined) throw inputError('missing-debt', 'Введите зафиксированную USD задолженность.');
  const debtValue = Number(portfolio.debtValue);
  if (!Number.isFinite(debtValue) || debtValue < 0) throw inputError('invalid-debt', 'USD задолженность должна быть неотрицательным числом.');
  const coins = [...new Set(collateral.map((row) => row.coin))];
  const prices = {};
  for (const coin of coins) {
    if (priceOverrides[coin] !== undefined && priceOverrides[coin] !== null) {
      prices[coin] = Number(priceOverrides[coin]);
      continue;
    }
    const candidates = (portfolio.collateral || []).filter((row) => String(row.coin || '').trim().toUpperCase() === coin)
      .map((row) => Number(row.price)).filter(Number.isFinite);
    if (candidates.length && candidates.some((value) => Math.abs(value - candidates[0]) > Math.max(1e-8, Math.abs(candidates[0]) * 1e-10))) {
      throw new Error(`Для ${coin} задано несколько сценарных цен; у актива должна быть одна цена.`);
    }
    if (candidates.length) prices[coin] = candidates[0];
  }
  const collateralRows = collateral.map((row) => {
    const price = Number(prices[row.coin]);
    if (!isFinitePositive(price)) throw inputError('missing-price', `Нет допустимой цены залога ${row.coin}.`);
    const gross = row.quantity * price;
    return { ...row, price, gross, adjusted: adjustedValue(gross, row.tiers) };
  });
  const collateralGross = collateralRows.reduce((sum, row) => sum + row.gross, 0);
  const collateralAdjusted = collateralRows.reduce((sum, row) => sum + row.adjusted, 0);
  const ltv = collateralAdjusted > 0 ? debtValue / collateralAdjusted * 100 : debtValue === 0 ? 0 : Infinity;
  for (const row of collateralRows) row.share = collateralGross > 0 ? row.gross / collateralGross * 100 : 0;
  const valid = collateralRows.every((row) => isFinitePositive(row.price));
  return { collateralRows, collateralGross, collateralAdjusted, debtValue, ltv, valid };
}

function collateralForAssetAt(portfolio, asset, price, priceOverrides) {
  const overrides = { ...priceOverrides, [asset]: price };
  let sum = 0;
  for (const row of aggregateCollateral(portfolio.collateral || [])) {
    const p = Number(overrides[row.coin] ?? row.price);
    sum += adjustedValue(row.quantity * p, row.tiers);
  }
  return sum;
}

function debtForAssetAt(portfolio) {
  return Number(portfolio.debtValue);
}

function getPriceBreakpoints(portfolio, asset) {
  const qty = (portfolio.collateral || []).filter((row) => String(row.coin).toUpperCase() === asset)
    .reduce((sum, row) => sum + Number(row.quantity), 0);
  if (qty <= 0) return [];
  const points = [];
  const tiers = aggregateCollateral(portfolio.collateral || []).find((row) => row.coin === asset)?.tiers || [];
  for (const tier of tiers) {
    if (Number.isFinite(tier.min) && tier.min > 0) points.push(tier.min / qty);
    if (Number.isFinite(tier.max)) points.push(tier.max / qty);
  }
  return [...new Set(points.filter((point) => point > 0 && Number.isFinite(point)))].sort((a, b) => a - b);
}

export function solvePriceThreshold(portfolio, assetName, targetLtv, direction = 'both', priceOverrides = {}) {
  const asset = String(assetName || '').toUpperCase();
  const target = Number(targetLtv) / 100;
  if (!asset || !Number.isFinite(target) || target <= 0) return { status: 'invalid', roots: [] };
  const currentPrice = Number(priceOverrides[asset] ?? (portfolio.collateral || []).find((row) => String(row.coin).toUpperCase() === asset)?.price);
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) return { status: 'missing-price', roots: [] };
  let current;
  try { current = computePortfolio(portfolio, { ...priceOverrides, [asset]: currentPrice }); }
  catch (error) {
    const status = error.code === 'tier-range' ? 'tier-range' : ['missing-price', 'missing-debt', 'missing-quantity', 'missing-tiers'].includes(error.code) ? 'insufficient-data' : 'invalid';
    return { status, reason: error.code || 'invalid', roots: [] };
  }
  if (current.ltv >= target * 100 - scaledTolerance(current.ltv, target * 100)) return { status: 'already-reached', current, roots: [] };

  const breakpoints = getPriceBreakpoints(portfolio, asset);
  const collateralAsset = aggregateCollateral(portfolio.collateral || []).find((row) => row.coin === asset);
  const quantity = collateralAsset?.quantity || 0;
  const tierLimit = collateralAsset && Number.isFinite(collateralAsset.tiers.at(-1)?.max)
    ? collateralAsset.tiers.at(-1).max / quantity : Infinity;
  const rangeLimited = Number.isFinite(tierLimit) && quantity > 0;
  if (rangeLimited && currentPrice > tierLimit + scaledTolerance(currentPrice, tierLimit)) return { status: 'tier-range', current, roots: [] };
  const maxBound = rangeLimited ? tierLimit : Math.max(currentPrice * 10000, ...(breakpoints.length ? breakpoints : [currentPrice * 10000]), currentPrice * 2);
  const bounds = [0, ...breakpoints.filter((p) => p < maxBound), maxBound];
  const roots = [];
  const f = (p) => debtForAssetAt(portfolio) - target * collateralForAssetAt(portfolio, asset, p, priceOverrides);
  const equationTolerance = (p) => Math.max(
    Number.MIN_VALUE,
    Math.abs(debtForAssetAt(portfolio)) * 1e-10,
    Math.abs(target * collateralForAssetAt(portfolio, asset, p, priceOverrides)) * 1e-10
  );
  const addRoot = (p) => {
    if (p < 0 || !Number.isFinite(p)) return;
    const rootTolerance = Math.max(Number.MIN_VALUE, Math.max(Math.abs(p), ...roots.map(Math.abs)) * 1e-8);
    if (!roots.some((r) => Math.abs(r - p) <= rootTolerance)) roots.push(p);
  };
  for (const p of bounds) if (Math.abs(f(p)) <= equationTolerance(p)) addRoot(p);
  for (let i = 0; i < bounds.length - 1; i++) {
    const left = bounds[i], right = bounds[i + 1];
    const y0 = f(left), y1 = f(right);
    const slope = (y1 - y0) / (right - left);
    const tolerance = Math.max(equationTolerance(left), equationTolerance(right));
    const intervalIsInDirection = direction === 'both'
      || (direction === 'up' && right >= currentPrice - scaledTolerance(right, currentPrice))
      || (direction === 'down' && left <= currentPrice + scaledTolerance(left, currentPrice));
    const slopeTolerance = tolerance / (right - left);
    if (intervalIsInDirection && Math.abs(y0) <= tolerance && Math.abs(y1) <= tolerance && Math.abs(slope) <= slopeTolerance) {
      return { status: 'non-unique', current, roots: [], interval: [left, right] };
    }
    if (Math.abs(slope) <= slopeTolerance) continue;
    const root = left - y0 / slope;
    if (root >= left - scaledTolerance(left, root) && root <= right + scaledTolerance(right, root)) addRoot(Math.min(right, Math.max(left, root)));
  }
  if (!rangeLimited) {
    const after = maxBound * 2;
    const tailStart = maxBound;
    const tailF = f(tailStart), tailSlope = (f(after) - tailF) / (after - tailStart);
    const tailSlopeTolerance = equationTolerance(tailStart) / (after - tailStart);
    if (Math.abs(tailSlope) > tailSlopeTolerance) {
      const root = tailStart - tailF / tailSlope;
      if (root > tailStart && Number.isFinite(root)) addRoot(root);
    } else if (Math.abs(tailF) <= equationTolerance(tailStart)) return { status: 'non-unique', current, roots: [] };
  }
  const checkedRoots = roots.map((root) => {
    const residual = f(root);
    const debtAtRoot = debtForAssetAt(portfolio);
    const collateralAtRoot = collateralForAssetAt(portfolio, asset, root, priceOverrides);
    const tolerance = Math.max(Number.MIN_VALUE, Math.abs(debtAtRoot) * 1e-10, Math.abs(target * collateralAtRoot) * 1e-10);
    return { root, residual, tolerance, validResidual: Number.isFinite(residual) && Math.abs(residual) <= tolerance };
  });
  if (roots.length && checkedRoots.some((entry) => !entry.validResidual)) return { status: 'numerical-error', current, roots: [], residuals: checkedRoots };
  const admissible = checkedRoots.filter(({ root }) => {
    if (root <= 0) return false;
    const around = Math.max(Number.MIN_VALUE, root * 1e-8, Number.EPSILON * Math.max(root, currentPrice) * 4);
    let leftLtv = Infinity, rightLtv = Infinity;
    try { leftLtv = computePortfolio(portfolio, { ...priceOverrides, [asset]: Math.max(0, root - around) }).ltv; } catch { /* beyond a published tier boundary */ }
    try { rightLtv = computePortfolio(portfolio, { ...priceOverrides, [asset]: root + around }).ltv; } catch { /* beyond a published tier boundary */ }
    const threshold = target * 100;
    const tolerance = scaledTolerance(leftLtv, rightLtv, threshold);
    return leftLtv <= threshold + tolerance || rightLtv <= threshold + tolerance;
  }).sort((a, b) => a.root - b.root);
  const directional = admissible.filter(({ root }) => direction === 'up'
    ? root >= currentPrice - scaledTolerance(root, currentPrice)
    : direction === 'down' ? root <= currentPrice + scaledTolerance(root, currentPrice) : true).map((entry) => entry.root);
  if (!directional.length) {
    const hasFutureCollateral = Boolean(collateralAsset && quantity > 0);
    if (direction === 'down' && hasFutureCollateral) {
      const debtAtZero = debtForAssetAt(portfolio);
      const collateralAtZero = collateralForAssetAt(portfolio, asset, 0, priceOverrides);
      const gapAtZero = debtAtZero - target * collateralAtZero;
      const toleranceAtZero = Math.max(Number.MIN_VALUE, Math.abs(debtAtZero) * 1e-10, Math.abs(target * collateralAtZero) * 1e-10);
      if (gapAtZero < -toleranceAtZero) return { status: 'threshold-not-reached-at-zero', current, roots: [], atZero: { debt: debtAtZero, collateral: collateralAtZero, ltv: collateralAtZero > 0 ? debtAtZero / collateralAtZero * 100 : debtAtZero > 0 ? Infinity : 0 } };
    }
    return { status: rangeLimited && hasFutureCollateral && direction !== 'down' ? 'tier-range' : hasFutureCollateral ? 'no-solution' : 'no-finite-price', current, roots: [] };
  }
  return { status: 'ok', current, roots: directional, residuals: checkedRoots.filter((entry) => directional.includes(entry.root)), rangeLimited, nearest: direction === 'up' ? directional[0] : direction === 'down' ? directional.at(-1) : directional.reduce((best, p) => Math.abs(p - currentPrice) < Math.abs(best - currentPrice) ? p : best, directional[0]) };
}

export function solveJointDropThreshold(portfolio, targetLtv, currentPrices = {}) {
  const target = Number(targetLtv);
  if (!Number.isFinite(target) || target <= 0) return { status: 'invalid', k: null, drop: null };

  let groups, current;
  try {
    groups = aggregateCollateral(portfolio.collateral || []);
    current = computePortfolio(portfolio, currentPrices);
  } catch (error) {
    const status = error.code === 'tier-range' ? 'tier-range'
      : ['missing-price', 'missing-debt', 'missing-quantity', 'missing-tiers'].includes(error.code) ? 'insufficient-data'
        : 'invalid';
    return { status, reason: error.code || 'invalid', k: null, drop: null };
  }

  if (current.debtValue <= 0) return { status: 'no-risk', current, k: null, drop: null };
  if (current.collateralAdjusted <= 0) return { status: 'zero-collateral', current, k: null, drop: null };
  if (current.ltv >= target - scaledTolerance(current.ltv, target)) return { status: 'already-reached', current, k: null, drop: null };

  const priceByCoin = {};
  for (const row of groups) {
    const price = Number(currentPrices[row.coin] ?? row.price);
    if (!isFinitePositive(price)) return { status: 'insufficient-data', reason: 'missing-price', current, k: null, drop: null };
    priceByCoin[row.coin] = price;
  }

  const breakpoints = new Set([0, 1]);
  for (const row of groups) {
    const gross = row.quantity * priceByCoin[row.coin];
    if (gross <= 0) continue;
    for (const tier of row.tiers) {
      for (const value of [tier.min, tier.max]) {
        if (!Number.isFinite(value) || value <= 0) continue;
        const k = value / gross;
        if (k > 0 && k < 1) breakpoints.add(k);
      }
    }
  }
  const points = [...breakpoints].sort((a, b) => a - b);
  const collateralAt = (k) => groups.reduce((sum, row) => (
    sum + adjustedValue(row.quantity * priceByCoin[row.coin] * k, row.tiers)
  ), 0);
  const targetCollateral = current.debtValue / (target / 100);
  const toleranceAt = (value) => Math.max(Number.MIN_VALUE, Math.abs(targetCollateral) * 1e-10, Math.abs(value) * 1e-10);
  let root = null;

  // Search from k=1 toward zero so a flat interval returns its largest k,
  // the first point at which the target is reached during a price decline.
  for (let index = points.length - 2; index >= 0; index--) {
    const low = points[index];
    const high = points[index + 1];
    const lowValue = collateralAt(low);
    const highValue = collateralAt(high);
    const tolerance = Math.max(toleranceAt(lowValue), toleranceAt(highValue));
    if (highValue + tolerance < lowValue) return { status: 'numerical-error', current, k: null, drop: null };

    const lowMatches = Math.abs(lowValue - targetCollateral) <= tolerance;
    const highMatches = Math.abs(highValue - targetCollateral) <= tolerance;
    if (lowMatches && highMatches) {
      root = high;
      break;
    }
    if (targetCollateral < lowValue - tolerance || targetCollateral > highValue + tolerance) continue;

    const span = highValue - lowValue;
    if (Math.abs(span) <= tolerance) {
      if (lowMatches || highMatches) root = high;
    } else {
      root = low + (targetCollateral - lowValue) / span * (high - low);
    }
    if (root !== null) break;
  }

  if (root === null || !Number.isFinite(root) || root < 0 || root > 1) {
    return { status: 'no-solution', current, targetCollateral, k: null, drop: null };
  }
  const residual = current.debtValue - target / 100 * collateralAt(root);
  const tolerance = Math.max(Number.MIN_VALUE, Math.abs(current.debtValue) * 1e-10, Math.abs(target / 100 * collateralAt(root)) * 1e-10);
  if (!Number.isFinite(residual) || Math.abs(residual) > tolerance) {
    return { status: 'numerical-error', current, k: root, drop: (1 - root) * 100, residual, tolerance };
  }
  return { status: 'ok', current, k: root, drop: (1 - root) * 100, residual, tolerance, validResidual: true, breakpoints: points };
}

