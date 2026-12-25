import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { CssBaseline } from '@mui/material';

import { AppThemeProvider } from '../components/AppThemeProvider';
import { Popup } from './Popup';

const container = document.getElementById('root');
if (!container) {
  throw new Error('Vocabuild popup root element was not found.');
}

createRoot(container).render(
  <StrictMode>
    <AppThemeProvider applyToDocument>
      <CssBaseline />
      <Popup />
    </AppThemeProvider>
  </StrictMode>,
);
