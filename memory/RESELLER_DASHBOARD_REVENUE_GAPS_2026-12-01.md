# Reseller (white-label) Sales dashboard — revenue gaps audit 2026-12-01 (REPORT ONLY, nothing changed)
Dashboard API = WL-only `js/routes/sales.js` (same file on smadav/voodoo/proshop, md5 e5dde897; kept by sync as a BRAND file).
Revenue = `transactions` rows whose type is in SALE_TYPES + walletLedger debits in CALL/SMS/MARKETPLACE lists (+ hostingTransactions and CloudPhone `payments` merges). Payout = revenue × SALES_FLAT_MARGIN_PCT (30%). Refunds are shown but never subtracted.

## Missing today (live data, all-time)
| Brand | Not counted | Amount |
|---|---|---|
| Voodoo | `bulksms-payment` (type not in SALE_TYPES) | $947.27 paid, $310.85 refunded (`bulksms-refund` IS shown under refunds) |
| Voodoo | Phone Leads (only a `payments` row, no transaction) | $72.50 (3) |
| Voodoo | Plan subscription "Daily" (payments only) | $47.50 |
| Voodoo | Validate Leads (payments only) | $0.15 |
| Smadav | `bulksms-payment` | $121.00 |
| Smadav | `esim-purchase` (list has 'esim', bot writes 'esim-purchase') | $50.00 |
| Smadav | Digital product IONOS SMTP (payments only) | $150.00 |
| Smadav | Bit.ly short links (payments only) | $29.00 (3) |
| Smadav | Phone Leads (payments only) | $23.75 |
| ProShop | Validate Leads | $0.33 |
Dashboard now: Voodoo revenue $739.88 / profit $221.96; Smadav $3,748.55 / $1,071.37; ProShop $30 / $9.
Missing profit at 30%: Voodoo ≈ +$227 (bulk SMS net of refunds), Smadav ≈ +$112, ProShop ≈ +$0.10.

## Would be missed when used (shared bot code writes these, dashboard ignores them)
transactions: esim-renewal, esim-sms, esim-number-replace, mobile-number-purchase, number-replace, hosted-sms-setup / -renewal / -text / -inbound, fax-number, fax-number-renewal, lead-check, bulksms-*.
walletLedger debits: ai_agent_call (AI agent calls), text_relay_call (relay calls), twilio_per_minute_overage.
VPS auto-renewals (vps-expiry-scheduler) charge the wallet but write NO transaction → never counted (also true on main).
Bot purchases that only write `payments` (no transaction): Phone Leads, Validate Leads, DigitalProduct, Bit.ly Link, some Plan buys.
Refund types for the above (bulksms-refund, esim-refund, hosted-sms-refund, mobile-number-refund, esim-number-refund, lead-check-refund…) must be netted against those sales once counted.
