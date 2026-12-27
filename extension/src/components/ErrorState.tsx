import { Alert, AlertTitle, Button, CircularProgress, Typography } from '@mui/material';
import { RefreshCw } from 'lucide-react';

import type { LookupErrorPayload } from '../lib/types';

interface ErrorStateProps {
  error: LookupErrorPayload;
  onRetry: () => void;
  retrying?: boolean;
}

function getErrorTitle(code: LookupErrorPayload['code']): string {
  switch (code) {
    case 'backend_offline':
    case 'timeout':
      return 'Request timed out';
    case 'groq_unreachable':
      return 'Groq unreachable';
    case 'provider_unreachable':
      return 'Provider unreachable';
    case 'rate_limited':
      return 'Provider rate limit reached';
    case 'groq_not_configured':
    case 'groq_auth_failed':
      return 'Groq is not configured';
    case 'provider_not_configured':
      return 'Provider is not configured';
    case 'provider_auth_failed':
      return 'Provider access denied';
    case 'provider_unsupported':
      return 'Provider is not supported';
    case 'extension_reloaded':
      return 'Extension reloaded';
    case 'generation_failed':
      return 'Could not generate examples';
    case 'invalid_request':
      return 'Invalid lookup request';
    case 'bad_response':
      return 'Unexpected backend response';
    case 'not_found':
      return 'Backend endpoint not found';
    default:
      return 'Lookup failed';
  }
}

export function ErrorState({ error, onRetry, retrying = false }: ErrorStateProps) {
  const warning = error.code === 'rate_limited';

  return (
    <Alert
      severity={warning ? 'warning' : 'error'}
      variant="outlined"
      sx={{
        alignItems: 'flex-start',
        borderRadius: '12px',
        '& .MuiAlert-icon': {
          mt: 0.25,
          color: warning ? '#b45309' : '#d32f2f',
        },
        '& .MuiAlert-message': {
          minWidth: 0,
          width: '100%',
          pt: 0.25,
        },
      }}
    >
      <AlertTitle sx={{ fontWeight: 700, mb: 0.25, lineHeight: 1.4 }}>
        {getErrorTitle(error.code)}
      </AlertTitle>
      <Typography variant="body2" sx={{ lineHeight: 1.5, overflowWrap: 'anywhere' }}>
        {error.message}
      </Typography>
      <Button
        type="button"
        size="small"
        variant="contained"
        color={warning ? 'warning' : 'primary'}
        disabled={retrying}
        onClick={onRetry}
        startIcon={
          retrying ? (
            <CircularProgress size={15} color="inherit" />
          ) : (
            <RefreshCw size={15} aria-hidden="true" />
          )
        }
        sx={{ mt: 1.25 }}
      >
        {retrying ? 'Retrying…' : error.code === 'extension_reloaded' ? 'Refresh page' : 'Try again'}
      </Button>
    </Alert>
  );
}
