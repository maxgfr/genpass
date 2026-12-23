import { describe, expect, it } from 'vitest'
import {
  classPasswordEntropyBits,
  crackTimeSeconds,
  formatCrackTime,
  passphraseEntropyBits,
  passwordEntropyBits,
  strengthFromBits,
} from './entropy'

describe('passwordEntropyBits', () => {
  it('is exact: length × log2(poolSize)', () => {
    expect(passwordEntropyBits(20, 94)).toBeCloseTo(20 * Math.log2(94), 10)
    expect(passwordEntropyBits(8, 26)).toBeCloseTo(8 * Math.log2(26), 10)
  })

  it('rates a digits-only PIN honestly', () => {
    // The whole point of surfacing PIN mode is that this number stays true.
    expect(passwordEntropyBits(8, 10)).toBeCloseTo(26.575, 3)
    expect(strengthFromBits(passwordEntropyBits(8, 10))).toBe('weak')
    expect(formatCrackTime(crackTimeSeconds(passwordEntropyBits(8, 10)))).toBe('instant')
    expect(strengthFromBits(passwordEntropyBits(12, 10))).toBe('weak')
  })

  it('returns 0 for degenerate pools', () => {
    expect(passwordEntropyBits(20, 0)).toBe(0)
    expect(passwordEntropyBits(20, 1)).toBe(0)
    expect(passwordEntropyBits(0, 94)).toBe(0)
  })
})

describe('classPasswordEntropyBits', () => {
  /** Shannon entropy of every draw the generator can make, counted one by one. */
  function counted(length: number, classSizes: number[]): number {
    const pool = classSizes.flatMap((size, c) => Array.from({ length: size }, (_, i) => `${c}${i} `))
    const picks = classSizes.map((size, c) => Array.from({ length: size }, (_, i) => `${c}${i} `))
    while (picks.length < length) picks.push(pool)
    const draws = picks.reduce<string[][]>(
      (all, choices) => all.flatMap((draw) => choices.map((ch) => [...draw, ch])),
      [[]],
    )
    const permute = (chars: string[]): string[][] =>
      chars.length < 2
        ? [chars]
        : chars.flatMap((ch, i) => permute(chars.filter((_, j) => j !== i)).map((rest) => [ch, ...rest]))
    const seen = new Map<string, number>()
    let total = 0
    for (const draw of draws) {
      for (const password of permute(draw)) {
        seen.set(password.join(''), (seen.get(password.join('')) ?? 0) + 1)
        total++
      }
    }
    let bits = 0
    for (const n of seen.values()) bits -= (n / total) * Math.log2(n / total)
    return bits
  }

  it('matches the entropy counted over every possible draw', () => {
    for (const [length, sizes] of [[4, [2, 1, 3]], [5, [2, 1]], [2, [3, 2]]] as [number, number[]][]) {
      expect(classPasswordEntropyBits(length, sizes)).toBeCloseTo(counted(length, sizes), 9)
    }
  })

  it('is length × log2(pool) for a single class, and less with a guarantee', () => {
    expect(classPasswordEntropyBits(8, [10])).toBeCloseTo(8 * Math.log2(10), 10)
    expect(classPasswordEntropyBits(8, [26, 26, 10, 23])).toBeCloseTo(50.21, 2)
    expect(classPasswordEntropyBits(8, [26, 1, 1, 1])).toBeCloseTo(32.26, 2)
    expect(classPasswordEntropyBits(20, [])).toBe(0)
  })
})

describe('passphraseEntropyBits', () => {
  it('is wordCount × log2(7776) for the EFF list', () => {
    expect(passphraseEntropyBits({ wordCount: 5, includeDigit: false })).toBeCloseTo(
      5 * Math.log2(7776),
      10,
    )
    expect(passphraseEntropyBits({ wordCount: 6, includeDigit: false })).toBeCloseTo(77.55, 2)
  })

  it('adds log2(10 × wordCount) when a digit is appended at a random word', () => {
    expect(passphraseEntropyBits({ wordCount: 5, includeDigit: true })).toBeCloseTo(
      5 * Math.log2(7776) + Math.log2(50),
      10,
    )
  })

  it('supports custom list sizes', () => {
    expect(passphraseEntropyBits({ wordCount: 4, includeDigit: false, listSize: 2048 })).toBeCloseTo(
      44,
      10,
    )
  })
})

describe('strengthFromBits', () => {
  it('maps thresholds at exact boundaries', () => {
    expect(strengthFromBits(0)).toBe('weak')
    expect(strengthFromBits(44.9)).toBe('weak')
    expect(strengthFromBits(45)).toBe('fair')
    expect(strengthFromBits(69.9)).toBe('fair')
    expect(strengthFromBits(70)).toBe('strong')
    expect(strengthFromBits(99.9)).toBe('strong')
    expect(strengthFromBits(100)).toBe('excellent')
    expect(strengthFromBits(200)).toBe('excellent')
  })
})

describe('crackTimeSeconds', () => {
  it('uses average-case 2^(bits-1) at 1e10 guesses/s by default', () => {
    expect(crackTimeSeconds(40)).toBeCloseTo(2 ** 39 / 1e10, 6)
    expect(crackTimeSeconds(40, 1e3)).toBeCloseTo(2 ** 39 / 1e3, 4)
  })
})

describe('formatCrackTime', () => {
  it('formats each magnitude', () => {
    expect(formatCrackTime(0.4)).toBe('instant')
    expect(formatCrackTime(30)).toBe('30 seconds')
    expect(formatCrackTime(60 * 5)).toBe('5 minutes')
    expect(formatCrackTime(3600 * 5)).toBe('5 hours')
    expect(formatCrackTime(86_400 * 3)).toBe('3 days')
    expect(formatCrackTime(86_400 * 365 * 12)).toBe('12 years')
    expect(formatCrackTime(86_400 * 365 * 250)).toBe('centuries')
    expect(formatCrackTime(1e30)).toBe('centuries')
  })
})
