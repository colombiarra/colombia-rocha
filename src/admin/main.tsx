import { createRoot } from 'react-dom/client'
import '@fontsource/outfit/latin-400.css'
import '@fontsource/outfit/latin-500.css'
import '@fontsource/outfit/latin-800.css'
import '@fontsource/yellowtail/latin-400.css'
import './admin.css'
import { App } from './App'

createRoot(document.getElementById('root')!).render(<App />)
