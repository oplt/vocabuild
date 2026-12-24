import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { CssBaseline, ThemeProvider } from '@mui/material';

import { theme } from '../theme';
import { Popup } from './Popup';

const container = document.getElementById('root');
if (!container) {
  throw new Error('Vocabuild popup root element was not found.');
}

createRoot(container).render(
  <StrictMode>
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <Popup />
    </ThemeProvider>
  </StrictMode>,
);
