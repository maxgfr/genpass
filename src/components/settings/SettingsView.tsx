import { useState } from 'react'
import { sync } from '../../lib/sync-switch'
import { useSettings } from '../../state/SettingsProvider'
import { loadVaultRaw } from '../../lib/vaultStorage'
import { useToasts } from '../../state/useToasts'
import { VaultOutdatedError, useVault } from '../../state/VaultProvider'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { InlineWarning } from '../ui/InlineWarning'
import { Segmented } from '../ui/Segmented'
import { Select } from '../ui/Select'
import { TextInput } from '../ui/TextInput'
import { StoredVaultDownload } from '../vault/StoredVaultDownload'
import { CharacterOptions } from '../generator/CharacterOptions'
import { PassphraseOptions } from '../generator/PassphraseOptions'
import { PinOptions } from '../generator/PinOptions'
import { StoragePanel } from './StoragePanel'

/** What the user must type to erase the vault: a checkbox is one stray click. */
const ERASE_CONFIRMATION = 'erase'

export function SettingsView() {
  const { settings, update, unsaved } = useSettings()
  const vault = useVault()
  const { toast } = useToasts()
  const [erasing, setErasing] = useState(false)
  const [confirmation, setConfirmation] = useState('')
  const [connected, setConnected] = useState(sync.isSetUp)
  /** Whether the storage has it all, once the dialog is open: the rest goes with this device. */
  const [latest, setLatest] = useState<'sending' | 'unsent' | 'sent'>('unsent')
  /** The vault to erase, as stored when the dialog said so; undefined when the browser refused to read it. */
  const [shown, setShown] = useState<string | null>()
  const acknowledged = confirmation.trim().toLowerCase() === ERASE_CONFIRMATION && latest !== 'sending'

  const entryCount = vault.state.status === 'unlocked' ? vault.state.entries.length : null
  const nothingToErase =
    (vault.state.status === 'uninitialized' || vault.state.status === 'loading') &&
    !vault.corrupt &&
    !vault.conflict &&
    vault.unsupportedVersion === null

  const openErase = async () => {
    setErasing(true)
    setLatest('sending')
    const sent =
      connected && vault.state.status === 'unlocked'
        ? await sync
            .load()
            .then(({ sendLatest }) => sendLatest())
            .catch(() => undefined)
        : undefined
    setShown(sent ?? (await loadVaultRaw().catch(() => undefined)))
    setLatest(sent === undefined ? 'unsent' : 'sent')
  }

  const closeErase = () => {
    setErasing(false)
    setConfirmation('')
  }

  const confirmErase = async () => {
    if (!acknowledged) return
    closeErase()
    try {
      await vault.eraseVault(shown)
      setConnected(false)
      toast('Vault erased')
    } catch (err) {
      if (err instanceof VaultOutdatedError) {
        void openErase()
        return toast('Another tab saved to this vault: nothing was erased. Confirm again.', 'error')
      }
      toast('Could not erase the vault. Try again.', 'error')
    }
  }

  return (
    <>
      {unsaved && (
        <InlineWarning danger>
          Storage for this site is full or blocked: your settings apply now but will be lost on reload.
        </InlineWarning>
      )}
      <section className="panel" aria-label="Appearance">
        <h2 className="panel__title">Appearance</h2>
        <Segmented
          label="Theme"
          value={settings.theme}
          onChange={(theme) => update({ theme })}
          options={[
            { value: 'light', label: 'Light' },
            { value: 'auto', label: 'Auto' },
            { value: 'dark', label: 'Dark' },
          ]}
        />
      </section>

      <section className="panel" aria-label="Security">
        <h2 className="panel__title">Security</h2>
        <Select
          label="Auto-lock the vault after"
          value={settings.autoLockMinutes}
          onChange={(e) => update({ autoLockMinutes: Number(e.target.value) as 1 | 5 | 15 | 30 })}
        >
          <option value={1}>1 minute</option>
          <option value={5}>5 minutes</option>
          <option value={15}>15 minutes</option>
          <option value={30}>30 minutes</option>
        </Select>
        <Select
          label="Clear clipboard after copying"
          value={settings.clipboardClearSeconds}
          onChange={(e) => update({ clipboardClearSeconds: Number(e.target.value) as 0 | 15 | 30 | 60 })}
          hint="Best-effort: the browser may block clearing while the tab is unfocused."
        >
          <option value={0}>Never</option>
          <option value={15}>15 seconds</option>
          <option value={30}>30 seconds</option>
          <option value={60}>60 seconds</option>
        </Select>
      </section>

      <section className="panel" aria-label="Generator defaults">
        <h2 className="panel__title">Generator defaults</h2>
        <div className="gen__controls">
          <Segmented
            label="Default mode"
            value={settings.generator.mode}
            onChange={(mode) => update({ generator: { ...settings.generator, mode } })}
            options={[
              { value: 'characters', label: 'Characters' },
              { value: 'passphrase', label: 'Passphrase' },
              { value: 'pin', label: 'PIN' },
            ]}
          />
          <Segmented
            label="Default batch size"
            value={settings.generator.batchSize}
            onChange={(batchSize) => update({ generator: { ...settings.generator, batchSize } })}
            options={[
              { value: 1, label: '×1' },
              { value: 10, label: '×10' },
            ]}
          />
        </div>
        <CharacterOptions
          value={settings.generator}
          onChange={(patch) => update({ generator: { ...settings.generator, ...patch } })}
        />
      </section>

      <section className="panel" aria-label="Passphrase defaults">
        <h2 className="panel__title">Passphrase defaults</h2>
        <PassphraseOptions
          value={settings.passphrase}
          onChange={(patch) => update({ passphrase: { ...settings.passphrase, ...patch } })}
        />
      </section>

      <section className="panel" aria-label="PIN defaults">
        <h2 className="panel__title">PIN defaults</h2>
        <PinOptions
          value={settings.pin}
          onChange={(patch) => update({ pin: { ...settings.pin, ...patch } })}
        />
      </section>

      <StoragePanel onConnected={setConnected} />

      <section className="panel panel--plain" aria-label="How your data is stored">
        <h2 className="panel__title">How your data is stored</h2>
        <p className="vault__locked-hint">
          Everything happens in your browser, and works fully offline. Nothing leaves this device
          unless you share a secret or set up a storage of your own; it is then encrypted first. The
          vault is stored locally, encrypted
          with XChaCha20-Poly1305 under a key derived from your master password with Argon2id (64
          MiB, 3 passes), both via pqbox. Without that password the only way in is guessing it, so
          choose a strong one; it cannot be reset if you forget it. Settings on this page are
          stored unencrypted; passwords never are.
        </p>
      </section>

      <section className="panel" aria-label="Reset">
        <h2 className="panel__title">Reset</h2>
        <p className="vault__locked-hint">
          There is no password recovery: the vault is encrypted and nobody — including this app —
          can open it without the master password. If you have forgotten it, the only way forward
          is to erase the vault and start over. A backup exported earlier stays readable with the
          password it had when exported, and the setup code of a storage of your own brings what is
          there into a new vault.
        </p>
        <div>
          <Button variant="danger" small onClick={() => void openErase()} disabled={nothingToErase}>
            Erase vault…
          </Button>
        </div>
        <Dialog open={erasing} title="Erase the vault" onClose={closeErase}>
          <form
            className="vault-form"
            onSubmit={(e) => {
              e.preventDefault()
              void confirmErase()
            }}
          >
            <InlineWarning danger>
              This permanently deletes the encrypted vault
              {entryCount !== null && entryCount > 0
                ? ` and the ${entryCount} ${entryCount === 1 ? 'password' : 'passwords'} saved in it`
                : ' and every password saved in it'}
              {vault.hasOtherCopy && ', as well as the other copy of the vault kept on this device'}
              . There is no undo{!connected && ' and nothing can be recovered afterwards'}.
            </InlineWarning>
            {connected && (
              <InlineWarning danger={latest === 'unsent'}>
                The copy on your own storage is not deleted, but this device forgets how to open it: only its setup
                code does.{' '}
                {latest === 'sending' && 'Sending your latest changes to it…'}
                {latest === 'sent' && 'It has your latest changes.'}
                {latest === 'unsent' && 'Your latest changes may not be there: download a backup, or they may be lost.'}
              </InlineWarning>
            )}
            {vault.unsupportedVersion !== null && (
              <InlineWarning>
                This vault was made by another version of genpass and is not damaged: that version
                can still open it. Erasing it here deletes its passwords for good.
              </InlineWarning>
            )}
            <p className="vault__locked-hint">
              Keep a copy first: this downloads the vault exactly as stored, still encrypted, so it
              can be imported again with its master password.
            </p>
            <div>
              <StoredVaultDownload label="Download a backup first" />
            </div>
            <TextInput
              label={`Type "${ERASE_CONFIRMATION}" to confirm`}
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
            />
            <div className="dialog__actions">
              <Button onClick={closeErase}>Cancel</Button>
              <Button type="submit" variant="danger" disabled={!acknowledged}>
                Erase vault forever
              </Button>
            </div>
          </form>
        </Dialog>
      </section>
    </>
  )
}
