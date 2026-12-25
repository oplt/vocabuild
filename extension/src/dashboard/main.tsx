import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { CssBaseline } from '@mui/material';

import { AppThemeProvider } from '../components/AppThemeProvider';
import { AppShell } from './app-shell';
import './dashboard.css';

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
