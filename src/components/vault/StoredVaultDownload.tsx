import { useState } from 'react'
import { downloadStoredVault } from '../../lib/vaultBackup'
import { useToasts } from '../../state/useToasts'
import { Button } from '../ui/Button'
import { DownloadIcon } from '../ui/icons'

/** Downloads the vault exactly as stored (still encrypted), readable or not. */
export function StoredVaultDownload({ label = 'Download the stored vault' }: { label?: string }) {
  const { toast } = useToasts()
  const [busy, setBusy] = useState(false)

  const download = async () => {
    setBusy(true)
    try {
      const count = await downloadStoredVault()
      if (count === 0) toast('No stored vault to download', 'error')
      else toast(count === 1 ? 'Stored vault downloaded' : `${count} stored copies of the vault downloaded`)
    } catch {
      toast('Could not read the stored vault. Try again.', 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Button small onClick={() => void download()} busy={busy}>
      <DownloadIcon size={14} />
      {label}
    </Button>
  )
}
