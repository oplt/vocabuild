import { createTheme } from '@mui/material/styles';

/**
 * A single neutral theme shared by the popup and the in-page card. The card
 * lives in a Shadow DOM, so Emotion's cache is pointed at that root separately.
 */
const dark =
  typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;

export const theme = createTheme({
  palette: {
    mode: dark ? 'dark' : 'light',
    primary: { main: dark ? '#a5b4fc' : '#4f46e5', dark: dark ? '#c7d2fe' : '#3730a3' },
    background: { default: dark ? '#0f1020' : '#f5f5fb', paper: dark ? '#181a2e' : '#ffffff' },
    text: { primary: dark ? '#eef0ff' : '#14152b', secondary: dark ? '#a9acc8' : '#50536b' },
    divider: dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(20, 21, 43, 0.10)',
    warning: { main: '#b45309' },
  },
  shape: {
    borderRadius: 12,
  },
  typography: {
    fontFamily: [
      '"Inter"',
      '"Segoe UI"',
      'system-ui',
      '-apple-system',
      'BlinkMacSystemFont',
      '"Helvetica Neue"',
      'Arial',
      '"Noto Sans SC"',
      '"PingFang SC"',
      '"Microsoft YaHei"',
      'sans-serif',
    ].join(', '),
    h5: {
      fontWeight: 700,
      letterSpacing: '-0.02em',
      lineHeight: 1.2,
    },
    h6: {
      fontWeight: 700,
      letterSpacing: '-0.01em',
    },
    subtitle2: {
      fontWeight: 600,
    },
    button: {
      fontWeight: 600,
      textTransform: 'none',
    },
  },
  components: {
    MuiButton: {
      defaultProps: {
        disableElevation: true,
      },
      styleOverrides: {
        root: {
          borderRadius: 10,
        },
      },
    },
    MuiChip: {
      styleOverrides: {
        root: {
          fontWeight: 600,
        },
      },
    },
    MuiIconButton: {
      styleOverrides: {
        root: {
          borderRadius: 10,
        },
      },
    },
  },
});
