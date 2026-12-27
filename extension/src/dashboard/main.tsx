import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { CssBaseline } from '@mui/material';

import { AppThemeProvider } from '../components/AppThemeProvider';
import { AppShell } from './app-shell';
import { aiMetrics } from '../lib/ai-metrics';
import './dashboard.css';

if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
  aiMetrics.setForwarder((event) => {
    void chrome.runtime.sendMessage({ type: 'RECORD_AI_METRIC', event }).catch(() => undefined);
  });
}

const container = document.getElementById('root');
if (!container) {
  throw new Error('Vocabuild dashboard root element was not found.');
}

createRoot(container).render(
  <StrictMode>
    <AppThemeProvider applyToDocument>
      <CssBaseline />
      <AppShell />
    </AppThemeProvider>
  </StrictMode>,
);
