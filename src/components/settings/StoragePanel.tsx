import { useEffect, useRef, useState } from 'react'
import { sync } from '../../lib/sync-switch'
import { useSettings } from '../../state/SettingsProvider'
import { useVault } from '../../state/VaultProvider'
import { Button } from '../ui/Button'
import '../../styles/storage.css'

/** localkeep's panel, loaded when this shows. The vault must be open. */
function Panel({ onConnected }: { onConnected: (connected: boolean) => void }) {
  const { settings } = useSettings()
  const theme = settings.theme === 'auto' ? undefined : settings.theme
  const parent = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)
  const [leftOut, setLeftOut] = useState(0)

  useEffect(() => {
    let active = true
    let stop = () => {}
    const show = async () => {
      const { countLeftOut, getKeep, mountPanel } = await sync.load()
      const keep = await getKeep()
      if (!active || !parent.current) return
      const unmount = mountPanel(parent.current, keep, { heading: 3, lang: 'en', theme, files: false })
      const leave = keep.subscribe(({ ready, syncing, target }) => {
        if (!ready || syncing) return
        onConnected(target !== undefined)
        setLeftOut(target ? countLeftOut() : 0)
      })
      stop = () => {
        unmount()
        leave()
      }
    }
    show().catch(() => {
      if (active) setFailed(true)
    })
    return () => {
      active = false
      stop()
    }
  }, [theme, onConnected])

  return (
    <>
      {failed && (
        <p className="field__error" role="alert">
          This part of genpass could not be loaded. Check the connection, or reload the page.
        </p>
      )}
      {leftOut > 0 && (
        <p className="field__error" role="status">
          {leftOut === 1 ? '1 entry of this vault is' : `${leftOut} entries of this vault are`} incomplete, and left
          out of the sync.
        </p>
      )}
      <div ref={parent} />
    </>
  )
}

/** The vault on a storage of the user's own: off, and nothing of it loaded, until it is asked for. */
export function StoragePanel({ onConnected }: { onConnected: (connected: boolean) => void }) {
  const { state } = useVault()
  const [open, setOpen] = useState(sync.isSetUp)

  return (
    <section className="panel" aria-label="Your own storage">
      <h2 className="panel__title">Your own storage</h2>
      <p className="vault__locked-hint">
        Keep the vault on a storage of yours too, and find it on your other devices: GitHub, GitLab, Codeberg, S3,
        WebDAV, or a folder of yours, synced by Google Drive or iCloud for example. It is encrypted first. Each device
        keeps its own master password; the setup code brings the vault to a new one, so keep it as you would a
        password.
      </p>
      {state.status !== 'unlocked' ? (
        <p>
          {state.status === 'locked'
            ? 'Unlock the vault first, in the Vault tab.'
            : 'Create a vault first, in the Vault tab.'}
        </p>
      ) : open ? (
        <Panel onConnected={onConnected} />
      ) : (
        <div>
          <Button small onClick={() => setOpen(true)}>
            Set up your storage
          </Button>
        </div>
      )}
    </section>
  )
}
