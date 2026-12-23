import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import './styles/tokens.css'
import './styles/base.css'
import App from './App.tsx'
import { onUpdateReady } from './lib/appUpdate'

registerSW({ onNeedReload: () => onUpdateReady() })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
