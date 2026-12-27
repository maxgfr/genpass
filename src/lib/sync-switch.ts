/**
 * Whether the vault is also kept on a storage of the user's own (sync.ts, localkeep). Nothing else of it is loaded
 * until that is set up, or its panel is opened: without it, genpass starts and works as if it did not exist.
 */
import { syncSwitch } from 'localkeep/switch'
import type { VaultKey } from './vaultCrypto'

let loading: Promise<typeof import('./sync')> | undefined

export const sync = syncSwitch('genpass', () => (loading = import('./sync')))

let held: VaultKey | null = null

/** The key of the vault open in this tab; null while it is locked. Wiped when it changes: copy it before any wait. */
export const heldKey = () => held

/** Stops syncing in this tab. */
export async function closeSync(): Promise<void> {
  await loading?.then(({ closeKeep }) => closeKeep())
}

/** The vault opened, got another key, or was locked: it syncs only while it is open. */
export function holdKey(key: VaultKey | null): void {
  held = key
  // What fails here is tried again after the next change, and said by the panel.
  if (!key) closeSync().catch(() => {})
  else if (sync.isSetUp()) {
    sync
      .load()
      .then(({ getKeep }) => getKeep())
      .catch(() => {})
  }
}

const listeners = new Set<() => void>()

/** Calls back when a sync changed the stored vault, in this tab or another. */
export function onSynced(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function tellSynced(): void {
  for (const listener of listeners) listener()
}
