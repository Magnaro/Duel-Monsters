import React from 'react';
import ReactDOM from 'react-dom/client';
import './i18n';
import './index.css';
import { App } from './App';

function reportClientError(source: string, message: string, stack?: string) {
  fetch('/api/logs/error', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source, message, stack, url: window.location.href }),
  }).catch(() => {});
}

window.addEventListener('error', (ev) => {
  reportClientError('window.error', ev.message || 'Uncaught error', ev.error?.stack);
});

window.addEventListener('unhandledrejection', (ev) => {
  const reason = ev.reason;
  reportClientError(
    'unhandledrejection',
    reason instanceof Error ? reason.message : String(reason),
    reason instanceof Error ? reason.stack : undefined
  );
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
