# Business flow on the 4 staging sites

Facts come from `S:\pacx-auth-bot\data\site-gateways.json` (learned from real purchase runs, 2026-11-13) and `data/site-features.json`. Re-check there; do not trust this file over the data.

| Site | Gateway seen | Corporate | Notes |
|---|---|---|---|
| SG | Stripe (checkout.stripe.com) | on | storefront `https://www.sg.net/pacx/` |
| MY | Stripe | off (no Corporate test account in vault) | |
| TH | Stripe | off | |
| PH | Xendit (checkout-staging.xendit.co) | off | Xendit fails charges by order AMOUNT (10051-10059), not by card |

The PACX source has only a Stripe backend strategy; Xendit on PH is confirmed only by real runs.

## Customer journeys the bots cover
1. Register Individual (email code from Mailinator) -> sign in with 2FA from the vault.
2. Register Corporate (SG only) -> admin portal approves KYC -> Corporate sign-in.
3. Admin portal sign-in (staff 2FA).
4. Add a domain to cart -> checkout -> gateway test card -> `/checkout/success` "Thank you for your order!".
5. Failure path: Stripe decline card must stay on the gateway with a refusal and create no order (`purchase-decline`).

## What a green matrix proves, and what it does not
- Proves: auth, cart, checkout and gateway handoff work on that site now.
- Does not prove: 3DS challenge on Xendit (test OTP not published), Xendit failure codes (need amount-based runs), MY/TH Corporate.
