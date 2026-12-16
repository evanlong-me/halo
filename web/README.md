# Halo Waitlist (`halo.evanlong.me`)

Next.js App Router on OpenNext and Cloudflare Workers (`halo-evanlong-me`). The parent repository holds the native macOS Halo app built with Native Shell (`nsh.dev`).

## Stack

- Next.js 16 (`next@16.4.6`), React 19 (`react@19.3.0`), Tailwind CSS v4 (`@tailwindcss/turbopack`), `@base-ui/react`
- `@opennextjs/cloudflare@1.20.17` with `staticAssetsIncrementalCache`
- Cloudflare D1 (`halo-evanlong-me`), KV (`HALO_CACHE_KV`), Workers Email Service (`halo@evanlong.me`)

## Development

```sh
pnpm install
pnpm run db:migrate:local
pnpm dev
```

Before pushing, run:

```sh
pnpm test && pnpm run typecheck && pnpm run lint && pnpm run build
```

## Stripe Waitlist Promo Codes

The first 100 verified waitlist members automatically receive a single-use, non-expiring Stripe Promotion Code (`HALO50-XXXXXX`) for 50% off their first purchase, attached to live coupon `STRIPE_HALO_COUPON_ID` (`U93wRTrD` in `wrangler.jsonc`).

- **Zero-config live pool (Stripe CLI → D1)**: Run `node scripts/mint-stripe-promo-pool.mjs` to pre-mint 100 live single-use codes via Stripe CLI into the D1 `promo_code_pool` table (`0003_add_promo_code_pool.sql`).
- **Optional runtime Stripe SDK issuance**: If a least-privilege Stripe Restricted API Key (`rk_live_...` with **Promotion codes: Write**) is set via `pnpm exec wrangler secret put STRIPE_SECRET_KEY`, the Worker issues codes directly via the official `stripe` SDK (`2026-11-18.endive`).

## Deployment

Connected to Cloudflare Workers Builds on `evanlong-me/halo` (`main` branch, root directory `web/`):

- Build command: `pnpm exec opennextjs-cloudflare build`
- Deploy command: `pnpm exec opennextjs-cloudflare deploy`
- Custom domain: `halo.evanlong.me`
