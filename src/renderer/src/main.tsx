import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './index.css'
import { loadLayout } from './layout'
import { restoreWorkbench } from './stores/workbench'

const root = document.getElementById('root')
if (!root) throw new Error('Missing renderer root')

void loadLayout().then(() => {
  restoreWorkbench()
  createRoot(root).render(<StrictMode><App /></StrictMode>)
})
