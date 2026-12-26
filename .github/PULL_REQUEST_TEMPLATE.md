## Summary

<!-- Briefly describe what this PR changes and why. -->

## Verification

- [ ] **Desktop** (`nsh check`, `nsh test App.test.tsx`, and `cargo test --manifest-path ext/halo-native/Cargo.toml` if native code changed)
- [ ] **Web** (`cd web && pnpm typecheck && pnpm test && pnpm lint` if `web/` changed)
- [ ] Desktop and `web/` changes are kept cleanly separated when possible
