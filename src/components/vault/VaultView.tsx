import { useState } from 'react'
import '../../styles/vault.css'
import { sync } from '../../lib/sync-switch'
import { useToasts } from '../../state/useToasts'
import { useVault } from '../../state/VaultProvider'
import { Button } from '../ui/Button'
import { EmptyState } from '../ui/EmptyState'
import { InlineWarning } from '../ui/InlineWarning'
import { LockIcon, PlusIcon } from '../ui/icons'
import { AddEntryDialog } from './AddEntryDialog'
import { CreateVaultForm } from './CreateVaultForm'
import { EntryRow } from './EntryRow'
import { StoredVaultDownload } from './StoredVaultDownload'
import { UnlockForm } from './UnlockForm'
import { VaultToolbarExtras } from './ExportImport'

interface VaultViewProps {
  onShare?: (password: string) => void
}

function CopyButton({ label, pick }: { label: string; pick: () => Promise<void> }) {
  const { toast } = useToasts()
  return (
    <Button
      small
      onClick={() => {
        pick().catch(() => toast('Could not change the stored vault. Nothing was removed.', 'error'))
      }}
    >
      {label}
    </Button>
  )
}

/** The sync cannot tell what another copy lacks from what was deleted: it starts again, and joins both. */
function StorageNote() {
  return sync.isSetUp() && ' Your own storage is then disconnected here: connect it again with its setup code.'
}

/** The copy that was not picked is one press away, never deleted. */
function OtherCopy() {
  const { hasOtherCopy, switchCopy } = useVault()
  if (!hasOtherCopy) return null
  return (
    <section className="panel" aria-label="Other copy of the vault">
      <p className="vault__locked-hint">
        Another copy of the vault is kept on this device. Switching keeps this one too; the download
        holds them all.
        <StorageNote />
      </p>
      <div className="vault__actions">
        <CopyButton label="Switch to the other copy" pick={switchCopy} />
        <StoredVaultDownload label="Download every copy" />
      </div>
    </section>
  )
}

export function VaultView({ onShare }: VaultViewProps = {}) {
  const vault = useVault()
  const [adding, setAdding] = useState(false)

  if (vault.conflict) {
    return (
      <section className="panel" aria-label="Two copies of the vault">
        <InlineWarning>
          Two different copies of your vault are stored on this device: the browser refused one of
          its two storage places for a while. Both are kept, and genpass cannot tell which one is
          the latest. Open one with its master password; if a password is missing, lock the vault
          and switch to the other copy.
          <StorageNote />
        </InlineWarning>
        <div className="vault__actions">
          <CopyButton label="Use the first copy" pick={() => vault.settleCopies('indexedDb')} />
          <CopyButton label="Use the second copy" pick={() => vault.settleCopies('localStorage')} />
          <StoredVaultDownload />
        </div>
      </section>
    )
  }

  if (vault.unreadable) {
    return (
      <section className="panel" aria-label="Storage refused">
        <InlineWarning danger>
          The browser refuses access to the storage where the vault is kept. If you have a vault
          here, it has not been touched. Allow site data for this page, free some disk space or
          leave private browsing, then reload.
        </InlineWarning>
      </section>
    )
  }

  if (vault.unsupportedVersion !== null) {
    return (
      <>
        <section className="panel" aria-label="Vault from another version">
          <InlineWarning>
            This vault was made by another version of genpass; it is kept untouched. It is not
            damaged: this version only reads a different vault format. Download it as stored and open
            it with a genpass version that reads it. Do not erase it — that deletes its passwords for
            good.
          </InlineWarning>
          <div>
            <StoredVaultDownload />
          </div>
        </section>
        <OtherCopy />
      </>
    )
  }

  if (vault.corrupt) {
    return (
      <>
        <section className="panel" aria-label="Damaged vault">
          <InlineWarning danger>
            The stored vault data is damaged and could not be read. It has not been touched. Download
            it as stored first; then, if you have an exported backup, erase the vault from Settings,
            create a fresh one, and import the backup.
          </InlineWarning>
          <div>
            <StoredVaultDownload />
          </div>
        </section>
        <OtherCopy />
      </>
    )
  }

  switch (vault.state.status) {
    case 'loading':
      return null
    case 'uninitialized':
      return (
        <section className="panel">
          <CreateVaultForm />
        </section>
      )
    case 'locked':
      return (
        <>
          <section className="panel">
            <UnlockForm />
          </section>
          <OtherCopy />
        </>
      )
    case 'unlocked': {
      const { entries } = vault.state
      return (
        <>
          <div className="vault__toolbar">
            <span className="vault__count">
              {entries.length === 0
                ? 'No saved passwords'
                : `${entries.length} saved ${entries.length === 1 ? 'password' : 'passwords'}`}
            </span>
            <div className="vault__actions">
              <Button small onClick={() => setAdding(true)}>
                <PlusIcon size={14} />
                Add
              </Button>
              <VaultToolbarExtras />
              <Button small onClick={vault.lock}>
                <LockIcon size={14} />
                Lock
              </Button>
            </div>
          </div>
          {entries.length === 0 ? (
            <EmptyState title="Your vault is empty">
              Generate a password and save it from the generator, or use Add above to store one you
              already have — everything stays encrypted on this device.
            </EmptyState>
          ) : (
            <ul className="vault__list">
              {entries.map((entry) => (
                <EntryRow key={entry.id} entry={entry} onShare={onShare} />
              ))}
            </ul>
          )}
          <AddEntryDialog open={adding} onClose={() => setAdding(false)} />
        </>
      )
    }
  }
}
