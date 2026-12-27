// Versioned on-disk/vault-file format. Everything that leaves memory —
// localStorage blob and export file alike — is exactly this shape.

export interface VaultEntry {
  id: string
  label: string
  site?: string
  username?: string
  password: string
  notes?: string
  createdAt: number
  updatedAt: number
}

export interface VaultPayload {
  entries: VaultEntry[]
}

/** Format version 2: a 16-byte Argon2id salt and the pqbox AEAD output. The
 *  Argon2id costs are fixed by the format version (see vaultCrypto.ts), not
 *  stored per file, so a file cannot ask for weaker or larger costs. */
export interface EncryptedVaultFile {
  version: 2
  /** 16-byte salt, base64. */
  salt: string
  /** pqbox AEAD output (header, XChaCha20-Poly1305 nonce, ciphertext and tag), base64. */
  ciphertext: string
}

/** The only format version this build reads and writes. */
export const VAULT_FORMAT_VERSION = 2

export class VaultFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VaultFormatError'
  }
}

/** The data declares a format version this build does not read, older or
 *  newer. It is not corrupt — only unreadable here — so it must be kept
 *  untouched and never presented as something to erase. */
export class VaultVersionError extends VaultFormatError {
  readonly version: number
  constructor(version: number) {
    super(`Vault format version ${version} is not one this version of genpass reads.`)
    this.name = 'VaultVersionError'
    this.version = version
  }
}

const OPTIONAL_FIELDS = ['site', 'username', 'notes'] as const

/** Every field of an entry is there, as genpass writes them. */
export function isVaultEntry(item: unknown): item is VaultEntry {
  const entry = (item ?? {}) as Record<string, unknown>
  return (
    typeof entry.id === 'string' &&
    typeof entry.label === 'string' &&
    typeof entry.password === 'string' &&
    typeof entry.createdAt === 'number' &&
    typeof entry.updatedAt === 'number' &&
    OPTIONAL_FIELDS.every((field) => entry[field] === undefined || typeof entry[field] === 'string')
  )
}

/** What came out of a vault file is a whole vault, every entry as genpass
 *  writes them: checked before it replaces the one in use. */
export function assertVaultPayload(data: unknown): asserts data is VaultPayload {
  const entries = (data as Partial<VaultPayload> | null)?.entries as unknown
  if (!Array.isArray(entries)) throw new VaultFormatError('The vault holds no list of entries.')
  if (!entries.every(isVaultEntry)) throw new VaultFormatError('An entry of the vault is incomplete.')
}

const CHUNK = 0x8000

export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(binary)
}

export function fromBase64(s: string): Uint8Array {
  const binary = atob(s)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function serializeVault(file: EncryptedVaultFile): string {
  return JSON.stringify(file, null, 2)
}

export function parseVaultFile(json: string): EncryptedVaultFile {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    throw new VaultFormatError('Not valid JSON.')
  }
  if (typeof raw !== 'object' || raw === null) {
    throw new VaultFormatError('Vault file must be a JSON object.')
  }
  const obj = raw as Record<string, unknown>
  // A whole-number version other than ours is a vault from another genpass;
  // anything else in that field is damage.
  if (typeof obj.version === 'number' && Number.isInteger(obj.version) && obj.version > 0) {
    if (obj.version !== VAULT_FORMAT_VERSION) throw new VaultVersionError(obj.version)
  } else {
    throw new VaultFormatError(`Invalid vault version: ${String(obj.version)}`)
  }
  for (const field of ['salt', 'ciphertext'] as const) {
    if (typeof obj[field] !== 'string' || obj[field].length === 0) {
      throw new VaultFormatError(`Missing or invalid field: ${field}`)
    }
  }
  let salt: Uint8Array
  try {
    salt = fromBase64(obj.salt as string)
  } catch {
    salt = new Uint8Array()
  }
  if (salt.length !== 16) throw new VaultFormatError('Invalid salt.')
  return { version: 2, salt: obj.salt as string, ciphertext: obj.ciphertext as string }
}
