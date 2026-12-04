import { describe, expect, it } from 'vitest'
import {
  VaultFormatError,
  VaultVersionError,
  fromBase64,
  parseVaultFile,
  serializeVault,
  toBase64,
  type EncryptedVaultFile,
} from './vaultFormat'

const validFile: EncryptedVaultFile = {
  version: 1,
  kdf: 'PBKDF2-SHA256',
  iterations: 600_000,
  salt: toBase64(new Uint8Array(16).fill(7)),
  iv: toBase64(new Uint8Array(12).fill(9)),
  ciphertext: toBase64(new Uint8Array([1, 2, 3, 4])),
}

describe('base64', () => {
  it('round-trips arbitrary bytes including 0x00 and 0xff', () => {
    const bytes = new Uint8Array([0, 255, 128, 1, 254, 0, 42])
    expect(fromBase64(toBase64(bytes))).toEqual(bytes)
  })

  it('round-trips large buffers (chunked encoding)', () => {
    const big = new Uint8Array(100_000).map((_, i) => i % 256)
    expect(fromBase64(toBase64(big))).toEqual(big)
  })

  it('throws on invalid base64 input', () => {
    expect(() => fromBase64('not base64 !!!')).toThrow()
  })
})

describe('serializeVault / parseVaultFile', () => {
  it('round-trips a valid file', () => {
    expect(parseVaultFile(serializeVault(validFile))).toEqual(validFile)
  })

  it.each([
    ['bad JSON', 'not json {'],
    ['non-object', '"str"'],
    ['missing salt', JSON.stringify({ ...validFile, salt: undefined })],
    ['missing version', JSON.stringify({ ...validFile, version: undefined })],
    ['non-numeric version', JSON.stringify({ ...validFile, version: '1' })],
    ['unknown kdf', JSON.stringify({ ...validFile, kdf: 'argon2' })],
    ['non-numeric iterations', JSON.stringify({ ...validFile, iterations: 'many' })],
    ['non-positive iterations', JSON.stringify({ ...validFile, iterations: 0 })],
    ['non-string ciphertext', JSON.stringify({ ...validFile, ciphertext: 42 })],
  ])('rejects %s with VaultFormatError', (_name, json) => {
    expect(() => parseVaultFile(json)).toThrow(VaultFormatError)
  })
})

describe('vaults from a newer genpass', () => {
  // Version 2 as written by d959702 (pqbox): {version, salt, ciphertext}.
  const v2 = JSON.stringify({
    version: 2,
    salt: toBase64(new Uint8Array(16).fill(3)),
    ciphertext: toBase64(new Uint8Array([5, 6, 7, 8])),
  })

  it('reports a newer version as VaultVersionError, not as damaged data', () => {
    let error: unknown
    try {
      parseVaultFile(v2)
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(VaultVersionError)
    expect((error as VaultVersionError).version).toBe(2)
  })

  it.each([0, -1, 1.5])('treats version %s as damaged, not newer', (version) => {
    const json = JSON.stringify({ ...validFile, version })
    expect(() => parseVaultFile(json)).toThrow(VaultFormatError)
    expect(() => parseVaultFile(json)).not.toThrow(VaultVersionError)
  })
})
