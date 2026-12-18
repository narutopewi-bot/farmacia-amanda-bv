import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { installAuthFetchInterceptor } from './utils/authSession'
import App from './App.tsx'

installAuthFetchInterceptor();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
