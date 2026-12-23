// Persisted app settings — non-sensitive only. Never a password, never vault
// content. Unknown or invalid stored values fall back to defaults so a stale
// or hand-edited blob can never break the app.

import type { PassphraseSeparator } from './passphrase'

export const SETTINGS_STORAGE_KEY = 'genpass.settings'

export interface GeneratorSettings {
  mode: 'characters' | 'passphrase' | 'pin'
  length: number
  uppercase: boolean
  lowercase: boolean
  digits: boolean
  symbols: boolean
  excludeSimilar: boolean
  excludeCustom: string
  batchSize: 1 | 10
}

export interface PassphraseSettings {
  wordCount: number
  separator: PassphraseSeparator
  capitalize: boolean
  includeDigit: boolean
}

/** Digits-only secret. Its own range because a PIN legitimately goes below
 *  LENGTH_MIN, which stays the floor for real passwords. */
export interface PinSettings {
  length: number
}

export interface Settings {
  version: 1
  theme: 'light' | 'dark' | 'auto'
  autoLockMinutes: 1 | 5 | 15 | 30
  clipboardClearSeconds: 0 | 15 | 30 | 60
  generator: GeneratorSettings
  passphrase: PassphraseSettings
  pin: PinSettings
}

export const LENGTH_MIN = 8
export const LENGTH_MAX = 64
export const WORD_COUNT_MIN = 3
export const WORD_COUNT_MAX = 10
export const PIN_LENGTH_MIN = 4
export const PIN_LENGTH_MAX = 12

export const DEFAULT_SETTINGS: Settings = {
  version: 1,
  theme: 'auto',
  autoLockMinutes: 5,
  clipboardClearSeconds: 30,
  generator: {
    mode: 'characters',
    length: 20,
    uppercase: true,
    lowercase: true,
    digits: true,
    symbols: true,
    excludeSimilar: false,
    excludeCustom: '',
    batchSize: 1,
  },
  passphrase: {
    wordCount: 5,
    separator: '-',
    capitalize: true,
    includeDigit: false,
  },
  pin: {
    length: 8,
  },
}

function pick<T>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function str(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

function mergeSettings(raw: unknown): Settings {
  const d = DEFAULT_SETTINGS
  if (typeof raw !== 'object' || raw === null) return d
  const o = raw as Record<string, unknown>
  const g = (typeof o.generator === 'object' && o.generator !== null ? o.generator : {}) as Record<string, unknown>
  const p = (typeof o.passphrase === 'object' && o.passphrase !== null ? o.passphrase : {}) as Record<string, unknown>
  const n = (typeof o.pin === 'object' && o.pin !== null ? o.pin : {}) as Record<string, unknown>
  return {
    version: 1,
    theme: pick(o.theme, ['light', 'dark', 'auto'] as const, d.theme),
    autoLockMinutes: pick(o.autoLockMinutes, [1, 5, 15, 30] as const, d.autoLockMinutes),
    clipboardClearSeconds: pick(o.clipboardClearSeconds, [0, 15, 30, 60] as const, d.clipboardClearSeconds),
    generator: {
      mode: pick(g.mode, ['characters', 'passphrase', 'pin'] as const, d.generator.mode),
      length: clampInt(g.length, LENGTH_MIN, LENGTH_MAX, d.generator.length),
      uppercase: bool(g.uppercase, d.generator.uppercase),
      lowercase: bool(g.lowercase, d.generator.lowercase),
      digits: bool(g.digits, d.generator.digits),
      symbols: bool(g.symbols, d.generator.symbols),
      excludeSimilar: bool(g.excludeSimilar, d.generator.excludeSimilar),
      excludeCustom: str(g.excludeCustom, d.generator.excludeCustom),
      batchSize: pick(g.batchSize, [1, 10] as const, d.generator.batchSize),
    },
    passphrase: {
      wordCount: clampInt(p.wordCount, WORD_COUNT_MIN, WORD_COUNT_MAX, d.passphrase.wordCount),
      separator: pick(p.separator, ['-', ' ', '.', '_', ''] as const, d.passphrase.separator),
      capitalize: bool(p.capitalize, d.passphrase.capitalize),
      includeDigit: bool(p.includeDigit, d.passphrase.includeDigit),
    },
    pin: {
      length: clampInt(n.length, PIN_LENGTH_MIN, PIN_LENGTH_MAX, d.pin.length),
    },
  }
}

/** `storage` defaults to localStorage, read inside the try: a browser that
 *  blocks site data throws on the property itself. */
export function loadSettings(storage?: Storage): Settings {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(SETTINGS_STORAGE_KEY)
    if (raw === null) return DEFAULT_SETTINGS
    return mergeSettings(JSON.parse(raw))
  } catch {
    return DEFAULT_SETTINGS
  }
}

/** False when the settings could not be stored (the in-memory value still applies). */
export function saveSettings(settings: Settings, storage?: Storage): boolean {
  try {
    (storage ?? globalThis.localStorage).setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings))
    return true
  } catch {
    // Storage full (it is shared by every maxgfr.github.io app) or blocked.
    return false
  }
}
