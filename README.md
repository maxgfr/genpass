# genpass

**Offline password generator and encrypted vault — everything happens on your device, and nothing leaves it unless you set up a storage of your own.**

Live app: **https://genpass.maxgfr.fr/**

genpass generates cryptographically strong passwords and passphrases, optionally stores them in a
vault encrypted with a master password, and can share a secret through an encrypted link or a QR
code. There is no backend, no account and no telemetry: the app is a static page that works fully
offline once loaded (installable as a PWA). It calls the network for one thing only, the sync of
the vault with a storage of your own, once you set it up.

[![Demo: a password then a six-word passphrase are generated, saved in the encrypted vault and shared with an encrypted link that another person opens](docs/demo.webp)](https://genpass.maxgfr.fr/)

## Features

- **Generator** — uppercase / lowercase / digits / symbols toggles, length slider (8–64),
  "exclude similar characters" (`0O o 1l I| 2Z 5S 8B`), custom excluded characters, batch
  generation (×1 / ×10), one-click copy with optional clipboard auto-clear.
- **Passphrases** — 3–10 words from the EFF large wordlist (7,776 words, bundled), separator
  choice, capitalization, optional digit.
- **PIN codes** — digits only, 4–12 digits (8 by default), for the services that accept nothing
  else. Drawn uniformly with no pattern filtering, so the meter tells the truth rather than
  flattering it: 8 digits is 26.6 bits and falls instantly to an offline attack. Only safe where
  the service itself caps failed attempts.
- **Exact strength meter** — the displayed entropy is that of the real draw: `length × log2(pool
  size)`, less what the guarantee of one character per class costs (about a bit at 8 characters,
  more when exclusions leave a class with few). The crack-time estimate assumes a stated 10¹⁰
  guesses/s offline-attack rate.
- **Encrypted vault** — XChaCha20-Poly1305, key derived from your master password with Argon2id
  (64 MiB, 3 passes, random per-vault salt), both via [pqbox](https://github.com/maxgfr/pqbox).
  Auto-locks after inactivity. Encrypted
  export/import for backups and moving browsers. Master password can be changed (full re-encrypt
  under a fresh salt).
- **Your own storage (optional)** — Settings can also keep the vault on a storage of yours (GitHub,
  GitLab, Codeberg, S3, WebDAV, or a folder of yours, synced by Google Drive or iCloud for example),
  encrypted first by [localkeep](https://github.com/maxgfr/localkeep), and bring it to your other
  devices with a setup code. Off until you set it up: nothing of it runs before that.
- **Share a secret** — the secret, sealed with XChaCha20-Poly1305 via pqbox, travels inside the
  link's `#fragment` (never sent to any server). The key is either a random 256-bit key in the
  link itself or derived with Argon2id from a passphrase communicated over a separate channel, with
  a configurable expiry carried inside the encrypted payload.
- **QR codes** — for any text, for generated passwords, and for share links; SVG and PNG export.
- **Watermark** — stamp text across a PDF or an image (PNG, JPEG, WebP, HEIC) without uploading
  it anywhere. Text, size, opacity, angle, colour, tiled or centred, with a live preview of the
  real document — page 1 of the PDF, or the photo itself — drawn by the same code that writes the
  output. In a PDF the watermark is real vector text on every page,
  so the file stays small and the document's own text stays selectable. Several files at once,
  downloaded individually or as a ZIP. A watermark is a visible marking, not protection — it can
  be cropped or edited out, and the app says so rather than implying otherwise.
- **Theming** — light / dark / auto (follows the OS live), WCAG-conscious OKLCH palette.

## Security model

- **Cryptography:** all of it goes through [pqbox](https://github.com/maxgfr/pqbox), a Rust
  library compiled to WebAssembly (its primitives come from the RustCrypto crates; neither pqbox
  nor those crates have been independently audited). genpass implements no primitive itself.
- **What is protected:** the vault at rest. It is stored in IndexedDB (`genpass-vault`) only as
  `{version, salt, ciphertext}`: a 256-bit key derived from the master password with Argon2id
  (64 MiB, 3 passes, 1 lane, 16-byte random salt) and XChaCha20-Poly1305. The Argon2id costs are
  fixed by the format version, not stored in the file, so a file cannot lower or inflate them.
  Without the master password the only way in is guessing it, and Argon2id makes every guess cost
  64 MiB of memory and three passes over it — a strong master password is still what keeps the
  vault safe. Every save re-encrypts with a fresh random 192-bit nonce. Each ciphertext carries a
  purpose label as associated data (`genpass/v2/vault`, `genpass/v2/share-key`,
  `genpass/v2/share-passphrase`), and any tampering makes decryption fail.
- **Randomness:** password, passphrase and PIN generation uses `crypto.getRandomValues` (the
  browser's OS-backed CSPRNG; pqbox exposes no general random-number source) with rejection
  sampling (no modulo bias); one character of each selected class is guaranteed via a secure
  shuffle (no positional bias). Keys, salts and nonces come from pqbox.
- **No recovery, by design.** There is no server, no reset email, no backdoor. A forgotten master
  password means that the vault of this device is gone. If you set up a storage of your own, its setup
  code brings the passwords it holds into a new vault. Otherwise, export a backup.
- **Your own storage:** what is sent is the entries of the vault, encrypted end to end by localkeep
  under a random key. The setup code holds that key and the access to the storage: whoever has it
  reads the passwords. Neither the master password, nor any key made from it, nor the settings are
  sent, and each device has a master password of its own; changing it sends nothing. What two
  devices add and delete is joined, entry by entry; when both changed the same one, the last change
  shows and the other can be put back from the panel. Importing a vault file replaces the copy too,
  then the vault of your other devices, which keep what they added since the last sync. All that
  localkeep stores on the device (the token of the storage, its safety copies) is sealed under a key
  kept beside the vault (`sync-key`), itself encrypted under the vault's, so it syncs only while the
  vault is unlocked. Only the browser can store a folder that you chose: its name is not sealed.
  Opening the panel makes that key and an empty database, before anything is set up. Erasing the vault forgets the storage first; the copy there stays.
- **Share links** carry the encrypted secret in the URL fragment. Fragments are not sent to the
  web server, but links persist in browser history and messengers: prefer the passphrase mode and
  a private channel. An optional expiry travels *inside* the encrypted payload — it cannot be
  stripped without breaking decryption, and the app refuses to reveal an expired secret. This is
  soft expiry, enforced by the opening device's clock: without a server there is still **no
  revocation and no one-time view** — the app says so rather than pretending otherwise.
- **Honest limits:** JavaScript strings cannot be zeroed from memory; while the vault is unlocked
  its derived key is held as bytes in the page's memory (wiped on lock); an unlocked vault is
  readable by anyone with access to your unlocked device/session (that is the threat model of any
  password manager while open); clipboard auto-clear is best-effort (browsers block clipboard
  writes from unfocused tabs); browser storage is per-origin. genpass has an origin of its own, but every
  app of its old address, `maxgfr.github.io`, shares one: so the preferences sit under `genpass.*`
  in `localStorage`, the vault in its own IndexedDB database (a full `localStorage` cannot stop it
  saving; when the browser refused that database for a while and two different copies ended up
  stored, both are kept and you pick which one to use), the offline caches under `genpass-*` — and
  the vault blob is encrypted, since the other sites there can read it. What was stored at the old
  address stays there until you copy it with [this page](https://genpass.maxgfr.fr/move.html).
- **Supply chain:** six runtime dependencies beyond React. `pqbox` (MIT) for every cryptographic
  operation, loaded by dynamic `import()` the first time the vault or a share link needs it
  (~780 KB with its embedded WebAssembly, precached for offline use), so the generator never runs
  it. `localkeep` (MIT), for your own storage, loaded once that is set up or its panel opened (but
  for a kilobyte that tells which); it encrypts with the same `pqbox`. `qrcode` (MIT) for QR module-matrix encoding; `pdf-lib` (MIT), `pdfjs-dist` (Apache-2.0) and
  `heic-to` (LGPL-3.0) for the Watermark tab only, all three loaded by dynamic `import()` so none
  is in the initial bundle and none is reachable from the generator, the vault, or the share
  flow. ZIP writing and file-type sniffing are ~250 lines in `src/lib/`, not a dependency.
- **What the three Watermark libraries cost, and when.** `pdf-lib` (~435 KB) writes the watermark into a PDF
  and is precached, so PDF watermarking works offline from the first load. `pdfjs-dist` (~1.7 MB
  with its worker and the 14 standard fonts) only *draws* a PDF page for the preview;
  `heic-to` (~3 MB) only decodes HEIC. Those two are fetched on first use and cached, never
  precached — a user who generates passwords and never opens the tab downloads none of it.
- **The CSP** (`default-src 'none'`, injected at build time, still **no external hosts**) has
  exactly two relaxations. `script-src 'self' 'wasm-unsafe-eval'` lets the page compile
  WebAssembly — pqbox's embedded module — and nothing else: no `eval`, no `new Function`. And
  `worker-src 'self' blob:` (plus `child-src` for Safari < 15.5) for the Watermark tab: `heic-to`
  starts its libheif decoder in a worker built from an inline Blob, and `worker-src 'self'` blocks
  that outright. The page itself reaches no other origin, sync included: that one goes through
  `localkeep.html`, a hidden frame of this origin with a policy of its own, loaded once a storage is
  set up (`frame-src 'self'`). Deliberately *not* added: `'unsafe-eval'` — the app imports `heic-to/csp`, the
  build with no `new Function`, and `heic-to` ships an asm.js build of libheif, not WebAssembly.
  `connect-src 'self'` still means nothing inside that worker can call out. `pdfjs-dist` needed no
  further relaxation: its worker is a same-origin asset covered by `worker-src 'self'`, and pdf.js
  v6 no longer evaluates code.
- **Licensing:** the project is MIT. `heic-to` is LGPL-3.0 (it embeds libheif and libde265). It
  ships as a separate, unmodified, dynamically-imported chunk — the standard arrangement that
  keeps the LGPL's relinking right meaningful for a JavaScript bundle.
- **Watermark privacy:** the file never leaves the device — there is no upload, and no network
  call is made to produce it. Re-encoding an image strips its EXIF metadata, including GPS
  location; PDFs keep their own metadata, and the app does not add any (it does not stamp itself
  as the Producer). Two assets are not precached — the HEIC decoder and the pdf.js renderer — so
  decoding a HEIC and *drawing* a PDF page in the preview each need one online use before they
  work offline. Watermarking itself, PDFs included, works offline from the first load.

## Development

```bash
npm ci
npm run dev        # dev server
npm test           # vitest: crypto round-trips, bias properties, UI flows
npm run typecheck  # tsc
npm run lint       # oxlint (no-console enforced)
npm run build      # production build + PWA
npm run preview    # serve the build
npm run test:e2e   # Playwright on the build (once: npx playwright install chromium)
```

Pure logic lives in `src/lib/` (no React imports, unit-tested in Node against the real pqbox);
React state glue in `src/state/`; components in `src/components/`. Deployed to GitHub Pages by
`.github/workflows/deploy.yml` on every push to `main` (tests + typecheck + lint + build + browser
tests must pass first).

## License

MIT
