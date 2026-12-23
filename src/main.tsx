import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { initPwa } from './pwa';
import { installGlobalErrorHandlers } from './diag';
import './styles.css';

initPwa();
installGlobalErrorHandlers();
// Service worker (production builds only — dev/HMR stays untouched).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><App /></React.StrictMode>,
);
