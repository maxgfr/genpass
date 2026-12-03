import { afterEach, beforeEach, vi } from 'vitest'
import { argon2Requests, TEST_COSTS } from './helpers'

// Argon2id at the format's real costs (64 MiB, 3 passes) takes ~300 ms per
// derivation; the UI suites derive dozens of keys. Every test still runs the
// real pqbox Argon2id, at test costs, and records the costs the app asked
// for: vaultCrypto.test.ts asserts those are the version-2 constants, and
// runs one derivation at full cost.
vi.mock('pqbox', async (importOriginal) => {
  const pqbox = await importOriginal<typeof import('pqbox')>()
  return {
    ...pqbox,
    passwordDeriveKey: (...[password, salt, options]: Parameters<typeof pqbox.passwordDeriveKey>) => {
      argon2Requests.push({ ...options })
      return pqbox.passwordDeriveKey(password, salt, { ...options, ...TEST_COSTS })
    },
  }
})

// Compile pqbox's WebAssembly once per file, before any test's clock starts:
// the app imports it lazily, and the first import must not eat a UI test's
// findBy timeout.
await import('pqbox')

// Runs for every test file. DOM-specific setup only applies in jsdom files
// (which declare `// @vitest-environment jsdom`); lib tests run in node.
if (typeof document !== 'undefined') {
  const { cleanup } = await import('@testing-library/react')
  afterEach(cleanup)

  // jsdom has no IndexedDB, where the vault is stored. A fresh one per test.
  const { IDBFactory } = await import('fake-indexeddb')
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory()
  })

  // jsdom implements <dialog> but not showModal/close.
  if (typeof HTMLDialogElement !== 'undefined' && !HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
      this.open = false
      this.dispatchEvent(new Event('close'))
    }
  }

  // jsdom has no canvas at all: getContext logs "Not implemented" and returns
  // null, toBlob throws, createImageBitmap is absent. A silent baseline keeps
  // any component that merely *renders* a canvas quiet — including effects
  // that land after a test's own recording mock has been torn down.
  // `installCanvasMock()` layers a recording context on top when a test wants
  // to assert what was drawn.
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as
    typeof HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.toBlob = function (callback: BlobCallback, type?: string) {
    callback(new Blob([], { type: type ?? 'image/png' }))
  }
  if (typeof globalThis.createImageBitmap !== 'function') {
    globalThis.createImageBitmap = (async () => ({
      width: 1,
      height: 1,
      close: () => {},
    })) as unknown as typeof createImageBitmap
  }

  if (typeof window.matchMedia !== 'function') {
    window.matchMedia = (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList
  }
}
