# Official sources checked

Checked on 2026-12-05 against official Bybit Help Center/API documentation and live public API responses.

## Flexible Crypto Loans rules

- [Introduction to Crypto Loans](https://www.bybit.com/en/help-center/article/Introduction-to-Crypto-Loans) — Flexible Rate Loan mechanics, shared collateral, index-price valuation, and Crypto Loans tiered USD collateral-value calculation.
- [Loan-to-Value Ratio and Liquidation (Crypto Loans)](https://www.bybit.com/en/help-center/article/Loan-to-Value-Ratio-and-Liquidation-Crypto-Loans) — Initial LTV 80%, Margin Call LTV 85%, Delayed Liquidation LTV 93%, Liquidation LTV 95%, and delayed-liquidation grace-period rules.
- [XAUT collateral-ratio update](https://announcements.bybit-global.com/en/article/xaut--blt78575565aa95be85/) — Crypto Loans XAUT tier bounds are explicitly denominated in USD.

Only Flexible Rate Loan is modelled. No UTA, Futures, Premier, Lite Loan, or other collateral parameters are used.

## Public Bybit API contracts

- [Get Collateral Coins](https://bybit-exchange.github.io/docs/v5/new-crypto-loan/collateral-coin) — `GET /v5/crypto-loan-common/collateral-data`; no authentication. `currencyLiquidationList` supplies the current eligible collateral list, and `collateralRatioConfigList` supplies tiered ratios.
- [Get Tickers](https://bybit-exchange.github.io/docs/v5/market/tickers) — `GET /v5/market/tickers`; the app requests the `linear` and `spot` categories. It prefers a Bybit linear `indexPrice`; Spot `usdIndexPrice` or converted `lastPrice` is labelled as a different source.

## Live response evidence

`node scripts/api_check.mjs` retrieves the current collateral list, tier tables, linear tickers, and Spot tickers. It checks that XAUT is in the allowlist with a ratio table and that BTC, ETH, XAUT, USDT, and USDC have usable observed USD prices. The exact count and response timestamp vary as Bybit updates its market and collateral listings.

The API reference's generic comments describe `minValue`/`maxValue` as quantity. Crypto Loans help text instead defines tier amounts as portions of USD value. On 2026-12-05, the live Crypto Loans API returned XAUT bounds 0–200,000 with a 90% ratio, matching Bybit's Crypto Loans USD-tier presentation. The implementation uses USD value tiers and records this wording ambiguity here; it does not import UTA tier data.
