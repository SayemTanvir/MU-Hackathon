import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import LandingPage from './LandingPage.tsx'
import { consoleEntry } from './entry.js'

const consoleUrl = consoleEntry(window.location.href)
if (consoleUrl && consoleUrl.href !== window.location.href) {
  window.history.replaceState(window.history.state, '', consoleUrl)
}

const Screen = consoleUrl ? (await import('./App.tsx')).default : LandingPage
createRoot(document.getElementById('root')!).render(<StrictMode><Screen /></StrictMode>)
