# Halo Website (`halo.evanlong.me`)

Open-source landing page for [Halo](https://github.com/evanlong-me/halo), built with Next.js App Router, OpenNext, and Cloudflare Workers.

## Stack

- Next.js 16, React 19, Tailwind CSS v4, `@base-ui/react`
- `@opennextjs/cloudflare` with static assets incremental cache
- Bilingual routes (`/en` and `/zh`) with an interactive virtual cursor preview

## Development

```sh
pnpm install
pnpm dev
```

## Verification

```sh
pnpm typecheck && pnpm test && pnpm lint
```

## Deployment

```sh
pnpm run deploy
```

> Bindings in `wrangler.jsonc` point to the live `halo.evanlong.me` deployment. Replace them with your own Cloudflare resources if self-hosting.
