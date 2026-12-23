// Strength math: the entropy of what the generator really draws, never an
// estimate from the password's shape.

export function passwordEntropyBits(length: number, poolSize: number): number {
  if (length <= 0 || poolSize <= 1) return 0
  return length * Math.log2(poolSize)
}

/**
 * Exact entropy of `generatePasswords`, which puts one character of every class
 * in the password, draws the rest from the whole pool and shuffles. That
 * guarantee costs a few bits on a short password, and more when exclusions
 * leave a class with a handful of characters.
 *
 * A password with c_i characters of class i can be drawn in ∏c_i ways, each
 * with probability (L−k)!/L! · ∏1/n_i · N^−(L−k). Its entropy is therefore
 * log2(L!/(L−k)!) + Σlog2(n_i) + (L−k)·log2(N) − Σ E[log2(c_i)],
 * where c_i − 1 is binomial: L−k draws, each of class i with probability n_i/N.
 */
export function classPasswordEntropyBits(length: number, classSizes: readonly number[]): number {
  const poolSize = classSizes.reduce((sum, size) => sum + size, 0)
  if (classSizes.length < 2) return passwordEntropyBits(length, poolSize)
  const free = length - classSizes.length
  if (free < 0) return 0
  let bits = free * Math.log2(poolSize)
  for (const [i, size] of classSizes.entries()) {
    bits += Math.log2(length - i) + Math.log2(size)
    const p = size / poolSize
    let probability = (1 - p) ** free
    for (let extra = 0; extra <= free; extra++) {
      bits -= probability * Math.log2(extra + 1)
      probability *= ((free - extra) / (extra + 1)) * (p / (1 - p))
    }
  }
  return bits
}

export function passphraseEntropyBits(opts: {
  wordCount: number
  includeDigit: boolean
  listSize?: number
}): number {
  const listSize = opts.listSize ?? 7776
  let bits = opts.wordCount * Math.log2(listSize)
  // One of 10 digits appended to one of wordCount positions.
  if (opts.includeDigit) bits += Math.log2(10 * opts.wordCount)
  return bits
}

export type StrengthLabel = 'weak' | 'fair' | 'strong' | 'excellent'

export function strengthFromBits(bits: number): StrengthLabel {
  if (bits < 45) return 'weak'
  if (bits < 70) return 'fair'
  if (bits < 100) return 'strong'
  return 'excellent'
}

/** Average-case guesses = 2^(bits-1). Default rate: offline GPU rig, 1e10/s. */
export function crackTimeSeconds(bits: number, guessesPerSecond = 1e10): number {
  return 2 ** (bits - 1) / guessesPerSecond
}

const YEAR = 86_400 * 365

export function formatCrackTime(seconds: number): string {
  if (seconds < 1) return 'instant'
  if (seconds < 60) return `${Math.round(seconds)} seconds`
  if (seconds < 3_600) return `${Math.round(seconds / 60)} minutes`
  if (seconds < 86_400) return `${Math.round(seconds / 3_600)} hours`
  if (seconds < YEAR) return `${Math.round(seconds / 86_400)} days`
  if (seconds < 100 * YEAR) return `${Math.round(seconds / YEAR)} years`
  return 'centuries'
}
