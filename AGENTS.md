# genpass

Offline password generator and encrypted vault (React + Vite, deployed to GitHub Pages at
`genpass.maxgfr.fr`). See `README.md` for features and the development commands; CI runs
`node scripts/check-wordlist.mjs`, `npm run lint`, `npm run typecheck`, `npm test`,
`npm run build` and `npm run test:e2e`.

## Cryptography

All of it goes through [pqbox](https://github.com/maxgfr/pqbox) (`src/lib/vaultCrypto.ts`,
`src/lib/share.ts`): Argon2id for keys from passwords, XChaCha20-Poly1305 for the vault and share
links, pqbox keys and salts. No `crypto.subtle` (but for the import, in `sync.ts`, of the key that
localkeep takes as a `CryptoKey`), no hand-written primitive; `crypto.getRandomValues`
only in `src/lib/random.ts` (unbiased password generation). pqbox is WebAssembly: it stays behind a
dynamic `import()`, and the CSP keeps `'wasm-unsafe-eval'`.

## The user's own storage (`src/lib/sync.ts`)

- [localkeep](https://github.com/maxgfr/localkeep) syncs the opened entries, one record each.
  `sync-switch.ts` is all that loads at start: `sync.ts` and localkeep come once sync is set up or its
  panel opened. `sync.changed()` follows each save; a sync writes under the same Web Lock as the app.
- It runs only while the vault is open (`holdKey`, called by `VaultProvider`). What localkeep stores
  here is sealed under a key kept in the `sync-key` record of `genpass-vault`, sealed under the
  vault's key and again when that one changes. A key that does not open means: forget, start again.
- What `read` does not find is deleted on every device: it rejects on a locked, erased, replaced or
  doubled vault. `settleVaultCopies` and `switchVaultCopy` drop `sync-key` for that reason. A tab of a
  version that does not know it would not: `sync-copies` says which copies were set aside when the key
  was stored, and the key counts as absent when they are others.
- `connect-src` stays `'self'`: the requests leave from `localkeep.html`, in a frame.

## Verifying a change

- **Don't verify with `npm run dev`**: under React StrictMode's double-effect invocation the app
  crashes on load (`Invalid vault transition: INITIALIZED while uninitialized` from
  `VaultProvider`'s init effect) and renders a blank page. Pre-existing, dev-only.
- Use the production build: `npm run build && npm run preview` → http://localhost:4173/.
- Browser tests are in `e2e/*.e2e.ts` and run on that build: `npm run test:e2e`. Not `.spec.ts` or
  `.test.ts`, which vitest would pick up.
- Selectors: tabs are `role=tab` (e.g. "Share & QR"); the share mode toggle is `role=radio`
  ("Encrypted link" / "QR code"); fields by label (`Secret`, `Passphrase`, `Link expires`); the
  share dialog's secret renders in `.share__secret`; errors and the expired state are `role=alert`.
- Opening any URL with `#s=…` triggers the share-open dialog.
- To simulate share-link expiry, call `page.clock.install({ time: Date.now() + N })` **before
  `goto`, once per BrowserContext** — a second install in the same context hangs, so use a fresh
  context per clock scenario.

## Skills

This repo ships no skills of its own. Generic process skills (`verify`, `build`, `blueprint`) come
from maxgfr/skills and are installed once for your agent with `npx skills add maxgfr/skills -g`;
use them only when the user asks for them, with the facts above for the verification step.
