import { useRef, useState, type FormEvent } from 'react'
import { sync } from '../../lib/sync-switch'
import { downloadBlob } from '../../lib/download'
import { vaultBackupFilename } from '../../lib/vaultBackup'
import { VaultDecryptError } from '../../lib/vaultCrypto'
import { VaultFormatError, VaultVersionError } from '../../lib/vaultFormat'
import { useToasts } from '../../state/useToasts'
import { VaultChangedError, VaultOutdatedError, useVault } from '../../state/VaultProvider'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { InlineWarning } from '../ui/InlineWarning'
import { PasswordInput } from '../ui/TextInput'
import { DownloadIcon, KeyIcon, UploadIcon } from '../ui/icons'
import { StoredVaultDownload } from './StoredVaultDownload'

export function VaultToolbarExtras() {
  const vault = useVault()
  const { toast } = useToasts()
  const fileInput = useRef<HTMLInputElement>(null)

  const [importFile, setImportFile] = useState<string | null>(null)
  const [importPassword, setImportPassword] = useState('')
  const [importError, setImportError] = useState<string | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  /** The vault this would delete, as it was when the warning was shown; its
   *  entries cannot be counted when it is not the one open here. */
  const [shown, setShown] = useState<Awaited<ReturnType<typeof vault.review>> | null>(null)

  const [changing, setChanging] = useState(false)
  const [currentPw, setCurrentPw] = useState('')
  const [newPw, setNewPw] = useState('')
  const [confirmPw, setConfirmPw] = useState('')
  const [changeError, setChangeError] = useState<string | null>(null)
  const [changeBusy, setChangeBusy] = useState(false)

  const exportVault = async () => {
    const vaultFile = await vault.exportBlob()
    if (!vaultFile) return
    downloadBlob(new Blob([vaultFile.json], { type: 'application/json' }), vaultBackupFilename())
    if (vaultFile.current) toast('Encrypted vault downloaded')
    else toast('Downloaded the vault of this tab: the stored one could not be read', 'error')
  }

  const onFilePicked = async (file: File | undefined) => {
    if (!file) return
    setImportError(null)
    setImportPassword('')
    const text = await file.text()
    // Another tab may have saved since: what would be deleted is what is stored.
    setShown(await vault.review())
    setImportFile(text)
  }

  const confirmImport = async (e: FormEvent) => {
    e.preventDefault()
    if (importFile === null || !shown) return
    setImportBusy(true)
    setImportError(null)
    try {
      await vault.importReplace(importFile, importPassword, shown.revision)
      setImportFile(null)
      setImportPassword('')
      toast('Vault imported')
    } catch (err) {
      if (err instanceof VaultVersionError)
        setImportError('This file was exported by another version of genpass, which this version cannot read.')
      else if (err instanceof VaultFormatError) setImportError('This file is not a genpass vault export.')
      else if (err instanceof VaultDecryptError)
        setImportError('Wrong master password for this file, or the file is corrupted.')
      else if (err instanceof VaultOutdatedError) {
        setImportError('This vault changed meanwhile. Check what will be deleted, then confirm again.')
        setShown(await vault.review())
      } else setImportError('Could not import the file.')
    } finally {
      setImportBusy(false)
    }
  }

  const closeChange = () => {
    setChanging(false)
    setCurrentPw('')
    setNewPw('')
    setConfirmPw('')
    setChangeError(null)
  }

  const confirmChange = async (e: FormEvent) => {
    e.preventDefault()
    if (newPw !== confirmPw) {
      setChangeError('The new passwords do not match.')
      return
    }
    setChangeBusy(true)
    setChangeError(null)
    try {
      await vault.changeMasterPassword(currentPw, newPw)
      closeChange()
      toast('Master password changed')
    } catch (err) {
      setChangeError(
        err instanceof VaultDecryptError
          ? 'The current master password is wrong.'
          : err instanceof VaultChangedError
            ? err.message
            : 'Could not change the password.',
      )
    } finally {
      setChangeBusy(false)
    }
  }

  return (
    <>
      <Button small onClick={() => void exportVault()}>
        <DownloadIcon size={14} />
        Export
      </Button>
      <Button small onClick={() => fileInput.current?.click()}>
        <UploadIcon size={14} />
        Import
      </Button>
      <Button small onClick={() => setChanging(true)}>
        <KeyIcon size={14} />
        Change password
      </Button>
      <input
        ref={fileInput}
        type="file"
        accept="application/json,.json"
        hidden
        aria-label="Import vault file"
        onChange={(e) => {
          void onFilePicked(e.target.files?.[0])
          e.target.value = ''
        }}
      />

      <Dialog open={importFile !== null} title="Import vault" onClose={() => setImportFile(null)}>
        <form onSubmit={confirmImport} className="vault-form">
          <InlineWarning danger>
            Importing replaces your current vault
            {shown?.entries == null
              ? ' — every password stored in it will be deleted.'
              : shown.entries > 0
                ? ` — your ${shown.entries} existing ${shown.entries === 1 ? 'entry' : 'entries'} will be deleted.`
                : '.'}{' '}
            The imported file's master password becomes your master password.
            {sync.isSetUp() &&
              (shown?.entries == null
                ? ' This device is then disconnected from your own storage.'
                : ' The copy on your own storage is replaced too, and then on your other devices.')}
          </InlineWarning>
          <div>
            <StoredVaultDownload label="Download a backup first" />
          </div>
          <PasswordInput
            label="Master password of the imported file"
            value={importPassword}
            onChange={(e) => setImportPassword(e.target.value)}
            error={importError ?? undefined}
            autoFocus
          />
          <div className="dialog__actions">
            <Button onClick={() => setImportFile(null)}>Cancel</Button>
            <Button type="submit" variant="danger" busy={importBusy} disabled={!importPassword}>
              Replace vault
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog open={changing} title="Change master password" onClose={closeChange}>
        <form onSubmit={confirmChange} className="vault-form">
          <PasswordInput
            label="Current master password"
            value={currentPw}
            onChange={(e) => setCurrentPw(e.target.value)}
            autoComplete="current-password"
            autoFocus
          />
          <PasswordInput
            label="New master password"
            value={newPw}
            onChange={(e) => setNewPw(e.target.value)}
            hint="A long passphrase works well."
            autoComplete="new-password"
          />
          <PasswordInput
            label="Confirm new master password"
            value={confirmPw}
            onChange={(e) => setConfirmPw(e.target.value)}
            error={changeError ?? undefined}
            autoComplete="new-password"
          />
          <div className="dialog__actions">
            <Button onClick={closeChange}>Cancel</Button>
            <Button type="submit" variant="primary" busy={changeBusy} disabled={!currentPw || !newPw}>
              Confirm new password
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  )
}
