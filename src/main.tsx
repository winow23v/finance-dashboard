import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Membership } from './components/Membership'
import { guestStorage } from './storage/guestStorage'
import { applyDocumentPreferences } from './services/theme'
import 'sonner/dist/styles.css'
import './styles/base.css'
import './styles/motion.css'
import './styles/cockpit.css'
import './styles/displayCurrency.css'
import './styles/verified-ui.css'
import { installRouter } from './services/routes'
import { installModalHistory } from './services/modalHistory'

// Apply the saved theme before the first paint (the CSP forbids an inline <script> in index.html).
applyDocumentPreferences(guestStorage.loadSettings())
installRouter()
installModalHistory()
// Lets styles show a focus ring to keyboard users only, where :focus-visible cannot tell (text inputs).
const inputMode = (mode: string) => () => { document.documentElement.dataset.input = mode }
document.addEventListener('keydown', event => {
  // Typing into a field after a click is still mouse use; navigation keys and shortcuts are not.
  if (!event.isComposing && event.key !== 'Process' && event.key !== 'Unidentified' && (event.key.length > 1 || event.metaKey || event.ctrlKey)) inputMode('keyboard')()
}, true)
document.addEventListener('pointerdown', inputMode('pointer'), true)

createRoot(document.getElementById('root')!).render(<StrictMode><Membership /></StrictMode>)
