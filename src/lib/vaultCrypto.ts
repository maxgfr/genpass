// The cryptographic boundary. Everything goes through pqbox (Rust compiled to
// WebAssembly): master password → Argon2id → 256-bit key → XChaCha20-Poly1305.
// pqbox is imported on first use, so the generator never loads it.

import type { EncryptedVaultFile, VaultPayload } from './vaultFormat'
import { fromBase64, toBase64 } from './vaultFormat'

/** Argon2id costs of format version 2 (vault files and share links alike):
 *  pqbox's defaults, 64 MiB, 3 passes, 1 lane. They belong to the format
 *  version: raising them means a new version, never a field in the data. */
export const KDF_COSTS_V2 = Object.freeze({ mCost: 65_536, tCost: 3, pCost: 1 })

const text = new TextEncoder()
/** Associated data, `<app>/v<N>/<purpose>`: a ciphertext opens only as what it was sealed as. */
export const LABELS = Object.freeze({
  vault: text.encode('genpass/v2/vault'),
  shareKey: text.encode('genpass/v2/share-key'),
  sharePassphrase: text.encode('genpass/v2/share-passphrase'),
  syncKey: text.encode('genpass/v2/sync-key'),
})

const loadPqbox = () => import('pqbox')

/** A wrong password and tampered data are cryptographically indistinguishable
 *  under an AEAD — the UI copy must present both possibilities. */
export class VaultDecryptError extends Error {
  constructor() {
    super('Wrong master password, or the vault data is corrupted.')
    this.name = 'VaultDecryptError'
  }
}

/** The derived key and its salt; held in memory while unlocked. */
export interface VaultKey {
  key: Uint8Array
  /** base64 */
  salt: string
}

/** Argon2id runs synchronously in WebAssembly: give the browser a frame to
 *  paint the busy state before the main thread is held for it. */
function yieldToPaint(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** Argon2id (pqbox `passwordDeriveKey`) at the version-2 costs → 32-byte key.
 *  A salt shorter than 16 bytes is refused (pqbox `InvalidParams`). */
export async function deriveKey(password: string, salt: Uint8Array): Promise<Uint8Array> {
  const pq = await loadPqbox()
  await yieldToPaint()
  return pq.passwordDeriveKey(password, salt, { length: 32, ...KDF_COSTS_V2 })
}

/** A fresh random 16-byte salt (pqbox). */
export async function generateSalt(): Promise<Uint8Array> {
  return (await loadPqbox()).passwordGenerateSalt()
}

/** Derive a key under a NEW salt (create vault, change master password). */
export async function newVaultKey(password: string): Promise<VaultKey> {
  const salt = await generateSalt()
  return { key: await deriveKey(password, salt), salt: toBase64(salt) }
}

/** JSON → pqbox AEAD (XChaCha20-Poly1305 with a fresh random 192-bit nonce
 *  on every call; the nonce travels inside the output). */
export async function encryptJson(key: Uint8Array, data: unknown, aad: Uint8Array): Promise<Uint8Array> {
  const pq = await loadPqbox()
  return pq.encrypt(key, text.encode(JSON.stringify(data)), { aad })
}

export async function decryptJson<T>(key: Uint8Array, ciphertext: Uint8Array, aad: Uint8Array): Promise<T> {
  const pq = await loadPqbox()
  let plaintext: Uint8Array
  try {
    plaintext = pq.decrypt(key, ciphertext, { aad })
  } catch {
    throw new VaultDecryptError()
  }
  return JSON.parse(new TextDecoder().decode(plaintext)) as T
}

/** Encrypt a payload under a NEW salt derived from the password. */
export async function sealVault(payload: VaultPayload, masterPassword: string): Promise<EncryptedVaultFile> {
  return sealWithKey(await newVaultKey(masterPassword), payload)
}

/** Re-encrypt a payload with an already-derived key (entry mutations) —
 *  keeps the salt, fresh nonce. */
export async function sealWithKey(vaultKey: VaultKey, payload: VaultPayload): Promise<EncryptedVaultFile> {
  const ciphertext = await encryptJson(vaultKey.key, payload, LABELS.vault)
  return { version: 2, salt: vaultKey.salt, ciphertext: toBase64(ciphertext) }
}

/** Decrypt with an already-derived key: the file as another tab saved it. */
export async function openWithKey(vaultKey: VaultKey, file: EncryptedVaultFile): Promise<VaultPayload> {
  return decryptJson<VaultPayload>(vaultKey.key, fromBase64(file.ciphertext), LABELS.vault)
}

/** Derive the key from the file's salt and decrypt (parseVaultFile has
 *  checked the salt's length). */
export async function openVault(
  file: EncryptedVaultFile,
  masterPassword: string,
): Promise<{ key: VaultKey; payload: VaultPayload }> {
  const key = await deriveKey(masterPassword, fromBase64(file.salt))
  const payload = await decryptJson<VaultPayload>(key, fromBase64(file.ciphertext), LABELS.vault)
  return { key: { key, salt: file.salt }, payload }
}

/** The key of what localkeep stores here (sync.ts): made once, whatever becomes of the master password. */
export async function newSyncKey(): Promise<string> {
  return toBase64((await loadPqbox()).generateKey())
}

export async function sealSyncKey(vaultKey: VaultKey, syncKey: string): Promise<string> {
  return toBase64(await encryptJson(vaultKey.key, syncKey, LABELS.syncKey))
}

/** Undefined when there is none, or when it was sealed under another key: it is then of no use. */
export async function openSyncKey(vaultKey: VaultKey, sealed: string | undefined): Promise<string | undefined> {
  if (sealed === undefined) return undefined
  try {
    return await decryptJson<string>(vaultKey.key, fromBase64(sealed), LABELS.syncKey)
  } catch {
    return undefined
  }
}

/** Sealed again under the key that takes the place of `from`; null when there is nothing to keep. */
export async function moveSyncKey(from: VaultKey, to: VaultKey, sealed: string | undefined): Promise<string | null> {
  const syncKey = await openSyncKey(from, sealed)
  return syncKey === undefined ? null : sealSyncKey(to, syncKey)
}
