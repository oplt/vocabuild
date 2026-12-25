import { createTheme, type Shadows, type Theme } from '@mui/material/styles';

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedThemeMode = 'light' | 'dark';
export type TextDirection = 'ltr' | 'rtl';

/**
 * Single source of truth for Vocabuild's visual tokens across Popup, Dashboard,
 * and in-page Content Script overlays.
 */
export const DESIGN_TOKENS = {
  primary: {
    main: '#4F46E5',
    hover: '#4338CA',
    darkModeMain: '#818CF8',
    darkModeHover: '#6366F1',
  },
  semantic: {
    success: '#16A34A',
    successDark: '#22C55E',
    learning: '#D97706',
    learningDark: '#F59E0B',
    info: '#2563EB',
    infoDark: '#60A5FA',
    error: '#DC2626',
    errorDark: '#EF4444',
  },
  light: {
    canvas: '#F8FAFC',
    surface: '#FFFFFF',
    surfaceSubtle: '#F1F5F9',
    text: '#0F172A',
    textSecondary: '#475569',
    border: 'rgba(15, 23, 42, 0.12)',
    inputBg: 'rgba(15, 23, 42, 0.04)',
  },
  dark: {
    canvas: '#0F172A',
    surface: '#1E293B',
    surfaceSubtle: '#334155',
    text: '#F8FAFC',
    textSecondary: '#94A3B8',
    border: 'rgba(248, 250, 252, 0.14)',
    inputBg: 'rgba(248, 250, 252, 0.06)',
  },
  fontFamily: [
    '"Inter"',
    '"Segoe UI"',
    'system-ui',
    '-apple-system',
    'BlinkMacSystemFont',
    '"Helvetica Neue"',
    'Arial',
    '"Noto Sans Arabic"',
    '"Noto Sans SC"',
    '"PingFang SC"',
    '"Microsoft YaHei"',
    'sans-serif',
  ].join(', '),
  radius: 10,
  transitionMs: 160,
} as const;

const RTL_LANGS = new Set(['ar', 'he', 'fa', 'ur']);

export function isRtlLanguage(lang?: string | null): boolean {
  if (!lang) return false;
  const base = lang.toLowerCase().split('-')[0] ?? '';
  return RTL_LANGS.has(base);
}

export function resolveThemeMode(mode: ThemeMode): ResolvedThemeMode {
  if (mode === 'light' || mode === 'dark') return mode;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

function buildSubtleShadows(mode: ResolvedThemeMode): Shadows {
  const base = createTheme({ palette: { mode } }).shadows;
  const next = [...base] as Shadows;
  const shadowColor = mode === 'dark' ? 'rgba(2, 6, 23, 0.45)' : 'rgba(15, 23, 42, 0.08)';
  const shadowColorSoft = mode === 'dark' ? 'rgba(2, 6, 23, 0.30)' : 'rgba(15, 23, 42, 0.04)';
  next[1] = `0 1px 2px 0 ${shadowColorSoft}`;
  next[2] = `0 1px 3px 0 ${shadowColor}, 0 1px 2px -1px ${shadowColorSoft}`;
  next[3] = `0 4px 6px -1px ${shadowColor}, 0 2px 4px -2px ${shadowColorSoft}`;
  next[4] = `0 10px 15px -3px ${shadowColor}, 0 4px 6px -4px ${shadowColorSoft}`;
  next[8] = `0 12px 24px -4px ${shadowColor}, 0 4px 8px -2px ${shadowColorSoft}`;
  return next;
}

export function createAppTheme(
  mode: ResolvedThemeMode,
  direction: TextDirection = 'ltr',
): Theme {
  const isDark = mode === 'dark';
  const surface = isDark ? DESIGN_TOKENS.dark : DESIGN_TOKENS.light;

  return createTheme({
    direction,
    spacing: 4,
    shape: {
      borderRadius: DESIGN_TOKENS.radius,
    },
    shadows: buildSubtleShadows(mode),
    transitions: {
      duration: {
        shortest: 120,
        shorter: 140,
        short: DESIGN_TOKENS.transitionMs,
        standard: 180,
        complex: 200,
      },
    },
    palette: {
      mode,
      primary: {
        main: isDark ? DESIGN_TOKENS.primary.darkModeMain : DESIGN_TOKENS.primary.main,
        dark: isDark ? DESIGN_TOKENS.primary.darkModeHover : DESIGN_TOKENS.primary.hover,
        contrastText: isDark ? '#0F172A' : '#FFFFFF',
      },
      success: {
        main: isDark ? DESIGN_TOKENS.semantic.successDark : DESIGN_TOKENS.semantic.success,
      },
      warning: {
        main: isDark ? DESIGN_TOKENS.semantic.learningDark : DESIGN_TOKENS.semantic.learning,
      },
      info: {
        main: isDark ? DESIGN_TOKENS.semantic.infoDark : DESIGN_TOKENS.semantic.info,
      },
      error: {
        main: isDark ? DESIGN_TOKENS.semantic.errorDark : DESIGN_TOKENS.semantic.error,
      },
      background: {
        default: surface.canvas,
        paper: surface.surface,
      },
      text: {
        primary: surface.text,
        secondary: surface.textSecondary,
      },
      divider: surface.border,
    },
    typography: {
      fontFamily: DESIGN_TOKENS.fontFamily,
      fontSize: 14,
      body1: {
        fontSize: '1rem',
        lineHeight: 1.5,
      },
      body2: {
        fontSize: '0.875rem',
        lineHeight: 1.45,
      },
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
      MuiCssBaseline: {
        styleOverrides: {
          '*, *::before, *::after': {
            boxSizing: 'border-box',
          },
          body: {
            backgroundColor: surface.canvas,
            color: surface.text,
            fontFamily: DESIGN_TOKENS.fontFamily,
            WebkitFontSmoothing: 'antialiased',
          },
          '@media (prefers-reduced-motion: reduce)': {
            '*, *::before, *::after': {
              animationDuration: '0.01ms !important',
              animationIterationCount: '1 !important',
              transitionDuration: '0.01ms !important',
              scrollBehavior: 'auto !important',
            },
          },
        },
      },
      MuiButton: {
        defaultProps: {
          disableElevation: true,
        },
        styleOverrides: {
          root: {
            borderRadius: DESIGN_TOKENS.radius,
            transition: `background-color ${DESIGN_TOKENS.transitionMs}ms ease, border-color ${DESIGN_TOKENS.transitionMs}ms ease, color ${DESIGN_TOKENS.transitionMs}ms ease`,
            '&:focus-visible': {
              outline: `2px solid ${isDark ? DESIGN_TOKENS.primary.darkModeMain : DESIGN_TOKENS.primary.main}`,
              outlineOffset: 2,
            },
          },
        },
      },
      MuiIconButton: {
        styleOverrides: {
          root: {
            borderRadius: DESIGN_TOKENS.radius,
            transition: `background-color ${DESIGN_TOKENS.transitionMs}ms ease, color ${DESIGN_TOKENS.transitionMs}ms ease`,
            '&:focus-visible': {
              outline: `2px solid ${isDark ? DESIGN_TOKENS.primary.darkModeMain : DESIGN_TOKENS.primary.main}`,
              outlineOffset: 2,
            },
          },
        },
      },
      MuiChip: {
        styleOverrides: {
          root: {
            fontWeight: 600,
            borderRadius: 8,
          },
        },
      },
      MuiPaper: {
        styleOverrides: {
          root: {
            backgroundImage: 'none',
          },
        },
      },
    },
  });
}

export const theme = createAppTheme(resolveThemeMode('system'));
