export const SOURCE_URLS = {
  crypto: 'https://www.bybit.com/en/help-center/article/Introduction-to-Crypto-Loans',
  ltv: 'https://www.bybit.com/en/help-center/article/Loan-to-Value-Ratio-and-Liquidation-Crypto-Loans',
  collateralApi: 'https://bybit-exchange.github.io/docs/v5/new-crypto-loan/collateral-coin',
  tickerApi: 'https://bybit-exchange.github.io/docs/v5/market/tickers'
};

export const FLEXIBLE_PROFILE = {
  id: 'flexible', name: 'Flexible Rate Loan', model: 'cross', initial: 80, marginCall: 85,
  delayed: 93, liquidation: 95, graceHours: 24, source: SOURCE_URLS.ltv, lastVerified: '2026-12-05', official: true
};

export const API_ENDPOINTS = {
  collateral: 'https://api.bybit.com/v5/crypto-loan-common/collateral-data',
  linearTickers: 'https://api.bybit.com/v5/market/tickers?category=linear',
  spotTickers: 'https://api.bybit.com/v5/market/tickers?category=spot'
};

