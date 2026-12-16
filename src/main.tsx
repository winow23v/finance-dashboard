import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Membership } from './components/Membership'
import { guestStorage } from './storage/guestStorage'
import { applyDocumentPreferences } from './services/theme'
import 'sonner/dist/styles.css'
import './styles/base.css'
import './styles/motion.css'
import './styles/cockpit.css'
import { installRouter } from './services/routes'
import { installModalHistory } from './services/modalHistory'

// Apply the saved theme before the first paint (the CSP forbids an inline <script> in index.html).
applyDocumentPreferences(guestStorage.loadSettings())
installRouter()
installModalHistory()

createRoot(document.getElementById('root')!).render(<StrictMode><Membership /></StrictMode>)
