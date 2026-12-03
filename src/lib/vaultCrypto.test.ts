import { describe, expect, it, vi } from 'vitest'
import { argon2Requests } from '../test/helpers'
import {
  KDF_COSTS_V2,
  LABELS,
  VaultDecryptError,
  decryptJson,
  deriveKey,
  encryptJson,
  generateSalt,
  newVaultKey,
  openVault,
  sealVault,
  sealWithKey,
} from './vaultCrypto'
import { fromBase64, parseVaultFile, serializeVault, toBase64, type VaultPayload } from './vaultFormat'

const payload: VaultPayload = {
  entries: [
    {
      id: 'a1',
      label: 'Email',
      site: 'mail.example.com',
      username: 'max',
      password: 'S3cr3t!éπ密码',
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
    },
  ],
}

const aad = new TextEncoder().encode('genpass/v2/test')

function flipByte(b64: string, index: number): string {
  const bytes = fromBase64(b64)
  const at = index < 0 ? bytes.length + index : index
  bytes[at] = bytes[at]! ^ 0x01
  return toBase64(bytes)
}

describe('key derivation (Argon2id via pqbox)', () => {
  it('format version 2 fixes the costs at pqbox defaults: 64 MiB, 3 passes, 1 lane', () => {
    expect(KDF_COSTS_V2).toEqual({ mCost: 65_536, tCost: 3, pCost: 1 })
  })

  it('asks pqbox for a 32-byte key at the version-2 costs', async () => {
    argon2Requests.length = 0
    await deriveKey('hunter2', await generateSalt())
    expect(argon2Requests).toEqual([{ length: 32, ...KDF_COSTS_V2 }])
  })

  it('the real costs run unmocked: 64 MiB Argon2id gives a 32-byte key', { timeout: 30_000 }, async () => {
    const pqbox = await vi.importActual<typeof import('pqbox')>('pqbox')
    const key = pqbox.passwordDeriveKey('hunter2', pqbox.passwordGenerateSalt(), { length: 32, ...KDF_COSTS_V2 })
    expect(key).toHaveLength(32)
  })

  it('16-byte random salts', async () => {
    const a = await generateSalt()
    const b = await generateSalt()
    expect(a).toHaveLength(16)
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false)
  })

  it('is deterministic for the same password and salt; 32-byte keys', async () => {
    const salt = await generateSalt()
    const a = await deriveKey('hunter2', salt)
    const b = await deriveKey('hunter2', salt)
    expect(a).toHaveLength(32)
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
  })

  it('changes with the password and the salt', async () => {
    const salt = await generateSalt()
    const base = Buffer.from(await deriveKey('hunter2', salt))
    expect(base.equals(Buffer.from(await deriveKey('hunter3', salt)))).toBe(false)
    expect(base.equals(Buffer.from(await deriveKey('hunter2', await generateSalt())))).toBe(false)
  })

  it('refuses a salt shorter than 16 bytes', async () => {
    await expect(deriveKey('pw', new Uint8Array(8))).rejects.toThrow()
  })
})

describe('encryptJson / decryptJson (XChaCha20-Poly1305 via pqbox)', () => {
  it('round-trips JSON with unicode', async () => {
    const key = await deriveKey('hunter2', await generateSalt())
    const ciphertext = await encryptJson(key, payload, aad)
    await expect(decryptJson(key, ciphertext, aad)).resolves.toEqual(payload)
  })

  it('uses a fresh nonce on every call', async () => {
    const key = await deriveKey('hunter2', await generateSalt())
    const a = await encryptJson(key, payload, aad)
    const b = await encryptJson(key, payload, aad)
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false)
  })

  it('never contains the plaintext; pqbox AEAD header with XChaCha20-Poly1305', async () => {
    const key = await deriveKey('hunter2', await generateSalt())
    const ciphertext = await encryptJson(key, payload, aad)
    expect(Buffer.from(ciphertext).toString('latin1')).not.toContain('mail.example.com')
    // "PQB", format version, AEAD type 0x31, cipher 0x01 (XChaCha20-Poly1305).
    expect([...ciphertext.slice(0, 3), ...ciphertext.slice(4, 6)]).toEqual([0x50, 0x51, 0x42, 0x31, 0x01])
  })

  it('rejects the wrong key with VaultDecryptError', async () => {
    const salt = await generateSalt()
    const right = await deriveKey('hunter2', salt)
    const wrong = await deriveKey('hunter3', salt)
    const ciphertext = await encryptJson(right, payload, aad)
    await expect(decryptJson(wrong, ciphertext, aad)).rejects.toBeInstanceOf(VaultDecryptError)
  })

  it('rejects any flipped byte (header, nonce, ciphertext, tag) and truncation', async () => {
    const key = await deriveKey('hunter2', await generateSalt())
    const ciphertext = await encryptJson(key, payload, aad)
    for (const at of [0, 4, 8, 40, ciphertext.length - 1]) {
      const tampered = ciphertext.slice()
      tampered[at] = tampered[at]! ^ 0x01
      await expect(decryptJson(key, tampered, aad)).rejects.toBeInstanceOf(VaultDecryptError)
    }
    await expect(decryptJson(key, ciphertext.slice(0, -1), aad)).rejects.toBeInstanceOf(VaultDecryptError)
  })

  it('a vault ciphertext does not open as a share payload (labels)', async () => {
    const key = await deriveKey('hunter2', await generateSalt())
    const ciphertext = await encryptJson(key, payload, LABELS.vault)
    await expect(decryptJson(key, ciphertext, LABELS.shareKey)).rejects.toBeInstanceOf(VaultDecryptError)
    await expect(decryptJson(key, ciphertext, LABELS.sharePassphrase)).rejects.toBeInstanceOf(VaultDecryptError)
  })
})

describe('sealVault / openVault (file-level round trip)', () => {
  it('seals a version-2 file and opens it with the right password', async () => {
    const file = await sealVault(payload, 'correct horse')
    expect(Object.keys(file).sort()).toEqual(['ciphertext', 'salt', 'version'])
    expect(file.version).toBe(2)
    expect(fromBase64(file.salt)).toHaveLength(16)
    expect(parseVaultFile(serializeVault(file))).toEqual(file)
    const opened = await openVault(file, 'correct horse')
    expect(opened.payload).toEqual(payload)
    expect(opened.key.salt).toBe(file.salt)
  })

  it('rejects the wrong password', async () => {
    const file = await sealVault(payload, 'correct horse')
    await expect(openVault(file, 'wrong horse')).rejects.toBeInstanceOf(VaultDecryptError)
  })

  it('rejects a tampered ciphertext or salt', async () => {
    const file = await sealVault(payload, 'pw')
    for (const at of [10, 30, -1]) {
      await expect(openVault({ ...file, ciphertext: flipByte(file.ciphertext, at) }, 'pw')).rejects.toBeInstanceOf(
        VaultDecryptError,
      )
    }
    await expect(openVault({ ...file, salt: flipByte(file.salt, 0) }, 'pw')).rejects.toBeInstanceOf(
      VaultDecryptError,
    )
  })

  it('sealWithKey reuses key and salt for cheap mutations, with a fresh nonce', async () => {
    const file = await sealVault(payload, 'pw')
    const { key } = await openVault(file, 'pw')
    const next: VaultPayload = { entries: [] }
    const resealed = await sealWithKey(key, next)
    expect(resealed.salt).toBe(file.salt)
    expect(resealed.ciphertext).not.toBe(file.ciphertext)
    const reopened = await openVault(resealed, 'pw')
    expect(reopened.payload).toEqual(next)
  })

  it('newVaultKey draws a new salt every time', async () => {
    const a = await newVaultKey('pw')
    const b = await newVaultKey('pw')
    expect(a.salt).not.toBe(b.salt)
    expect(Buffer.from(a.key).equals(Buffer.from(b.key))).toBe(false)
  })
})
