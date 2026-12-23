import { useCallback, useEffect, useRef, useState } from 'react'
import './styles/ui.css'
import './styles/app.css'
import { AppShell, type AppTab } from './components/AppShell'
import { GeneratorView } from './components/generator/GeneratorView'
import { SettingsView } from './components/settings/SettingsView'
import { ShareOpenDialog } from './components/share/ShareOpenDialog'
import { ShareView } from './components/share/ShareView'
import { SaveEntryDialog } from './components/vault/SaveEntryDialog'
import { VaultView } from './components/vault/VaultView'
import { WatermarkView } from './components/watermark/WatermarkView'
import { Button, IconButton } from './components/ui/Button'
import { LockIcon } from './components/ui/icons'
import { UPDATE_READY_EVENT } from './lib/appUpdate'
import { parseShareFragment, type ParsedShare } from './lib/share'
import { SettingsProvider, useSettings } from './state/SettingsProvider'
import { ToastProvider, useToasts } from './state/useToasts'
import { useAutoLock } from './state/useAutoLock'
import { useThemeEffect } from './state/useTheme'
import { VaultProvider, useVault } from './state/VaultProvider'

function Shell() {
  const { settings } = useSettings()
  const vault = useVault()
  const { toast } = useToasts()
  const [tab, setTab] = useState<AppTab>('generator')
  const [saveTarget, setSaveTarget] = useState<string | null>(null)
  const [sharePrefill, setSharePrefill] = useState<{ secret: string; fromVault: boolean } | null>(null)
  const [openedShare, setOpenedShare] = useState<ParsedShare | null>(null)
  const [shareNumber, setShareNumber] = useState(0)
  const handledHash = useRef<string | null>(null)

  const [updateReady, setUpdateReady] = useState(false)

  useThemeEffect(settings.theme)

  useEffect(() => {
    const ready = () => setUpdateReady(true)
    window.addEventListener(UPDATE_READY_EVENT, ready)
    return () => window.removeEventListener(UPDATE_READY_EVENT, ready)
  }, [])

  // Opening the app through a share link (#s=…) surfaces the decrypt dialog.
  useEffect(() => {
    const readHash = () => {
      const { hash } = window.location
      // The event for the hash the page was opened with can come after it was read:
      // it is no second link, and must not close a secret being shown.
      if (hash === handledHash.current) return
      handledHash.current = hash
      let parsed: ParsedShare | null = null
      try {
        parsed = parseShareFragment(hash)
      } catch {
        toast('This share link is damaged and cannot be opened.', 'error')
      }
      // A new dialog each time: what the last link revealed is not this one's.
      setOpenedShare(parsed)
      setShareNumber((n) => n + 1)
    }
    readHash()
    window.addEventListener('hashchange', readHash)
    return () => window.removeEventListener('hashchange', readHash)
  }, [toast])

  const closeShare = useCallback(() => {
    setOpenedShare(null)
    // Address-bar hygiene: drop the fragment once handled.
    history.replaceState(null, '', window.location.pathname + window.location.search)
    handledHash.current = window.location.hash
  }, [])

  const share = useCallback((secret: string, fromVault: boolean) => {
    setSharePrefill({ secret, fromVault })
    setTab('share')
  }, [])
  const shareGenerated = useCallback((secret: string) => share(secret, false), [share])
  const shareEntry = useCallback((secret: string) => share(secret, true), [share])

  // A locked vault leaves nothing of its entries on screen, the Share tab included.
  const unlocked = vault.state.status === 'unlocked'
  useEffect(() => {
    if (!unlocked) setSharePrefill((current) => (current?.fromVault ? null : current))
  }, [unlocked])

  const autoLock = useCallback(() => {
    vault.lock()
    toast('Vault locked after inactivity')
  }, [vault, toast])

  useAutoLock(unlocked, settings.autoLockMinutes * 60_000, autoLock)

  return (
    <>
      <AppShell
        tab={tab}
        onTabChange={(next) => {
          if (tab === 'share' && next !== 'share') setSharePrefill(null)
          setTab(next)
        }}
        headerAction={
          unlocked ? (
            <IconButton label="Lock vault" onClick={vault.lock}>
              <LockIcon />
            </IconButton>
          ) : undefined
        }
      >
        {updateReady && (
          <div className="update" role="status">
            <p>A new version of genpass is ready. Save what you need first: reloading locks the vault.</p>
            <Button small onClick={() => window.location.reload()}>
              Reload
            </Button>
          </div>
        )}
        {tab === 'generator' && <GeneratorView onSave={setSaveTarget} onShare={shareGenerated} />}
        {tab === 'vault' && <VaultView onShare={shareEntry} />}
        {tab === 'share' && (
          <ShareView key={sharePrefill?.fromVault ? 'entry' : 'own'} prefill={sharePrefill?.secret} />
        )}
        {tab === 'watermark' && <WatermarkView />}
        {tab === 'settings' && <SettingsView />}
      </AppShell>
      <SaveEntryDialog password={saveTarget} onClose={() => setSaveTarget(null)} />
      <ShareOpenDialog key={shareNumber} parsed={openedShare} onClose={closeShare} />
    </>
  )
}

export default function App() {
  return (
    <SettingsProvider>
      <VaultProvider>
        <ToastProvider>
          <Shell />
        </ToastProvider>
      </VaultProvider>
    </SettingsProvider>
  )
}
