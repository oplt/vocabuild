import { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  FormControlLabel,
  MenuItem,
  Switch,
  TextField,
  Typography,
} from '@mui/material';

import { getKeys } from '../lib/direct';
import { TARGET_LANG_OPTIONS, isTargetLang, loadSettings, saveSettings } from '../lib/settings';
import type { OpenHistoryDrawerResponse, TargetLang, TestConnectionResponse } from '../lib/types';

export function Popup() {
  const [lang, setLang] = useState<TargetLang>('en');
  const [enabled, setEnabled] = useState(true);
  const [groq, setGroq] = useState('');
  const [google, setGoogle] = useState('');
  const [busy, setBusy] = useState(true);
  const [result, setResult] = useState<TestConnectionResponse | null>(null);

  useEffect(() => {
    void Promise.all([loadSettings(), getKeys()]).then(([settings, keys]) => {
      setLang(settings.targetLang);
      setEnabled(settings.enabled);
      setGroq(keys.groq);
      setGoogle(keys.google);
      setBusy(false);
    });
  }, []);

  const toggleEnabled = async (nextEnabled: boolean) => {
    const previous = enabled;
    setEnabled(nextEnabled);
    try {
      await saveSettings({ ...(await loadSettings()), enabled: nextEnabled });
    } catch {
      setEnabled(previous);
      setResult({
        ok: false,
        error: { code: 'unknown', message: 'Could not update extension state. Try again.' },
      });
    }
  };

  const save = async () => {
    setBusy(true);
    setResult(null);
    try {
      await saveSettings({ ...(await loadSettings()), targetLang: lang, enabled });
      // Keys stay on this computer (local, not sync).
      await chrome.storage.local.set({ groqApiKey: groq.trim(), googleApiKey: google.trim() });
      setResult(await chrome.runtime.sendMessage({ type: 'TEST_CONNECTION' }));
    } catch {
      setResult({ ok: false, error: { code: 'unknown', message: 'Could not save. Reopen and try again.' } });
    } finally {
      setBusy(false);
    }
  };

  const openHistory = async () => {
    setResult(null);
    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'OPEN_HISTORY_DRAWER',
      })) as OpenHistoryDrawerResponse | undefined;
      if (response?.ok) {
        window.close();
        return;
      }
      setResult({
        ok: false,
        error: response?.error ?? {
          code: 'unknown',
          message: 'Could not open the history drawer on this page.',
        },
      });
    } catch {
      setResult({
        ok: false,
        error: {
          code: 'unknown',
          message:
            'History drawer cannot open on this page. Try a regular web page or refresh the tab.',
        },
      });
    }
  };

  return (
    <Box sx={{ width: 360, p: 2, display: 'grid', gap: 1.75 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Typography variant="h6" component="h1">Vocabuild</Typography>
        <FormControlLabel
          control={
            <Switch
              checked={enabled}
              disabled={busy}
              onChange={(_, checked) => void toggleEnabled(checked)}
              inputProps={{ 'aria-label': 'Enable word lookup popup' }}
            />
          }
          label={enabled ? 'On' : 'Off'}
          labelPlacement="start"
          sx={{ m: 0, gap: 0.5 }}
        />
      </Box>
      <TextField select size="small" label="Translation language" value={lang}
        onChange={(e) => isTargetLang(e.target.value) && setLang(e.target.value)}>
        {TARGET_LANG_OPTIONS.map((o) => (
          <MenuItem key={o.value} value={o.value}>{o.label}</MenuItem>
        ))}
      </TextField>
      <TextField size="small" type="password" label="Groq API key" value={groq}
        onChange={(e) => setGroq(e.target.value)} />
      <TextField size="small" type="password" label="Google Translate API key (optional)" value={google}
        onChange={(e) => setGoogle(e.target.value)} />
      <Box sx={{ display: 'flex', gap: 1 }}>
        <Button variant="contained" disabled={busy} onClick={() => void save()}>
          {busy ? 'Please wait…' : 'Save and test'}
        </Button>
        <Button variant="contained" onClick={() => void openHistory()}>
          History
        </Button>
      </Box>
      {result && (
        <Alert severity={result.ok ? 'success' : 'error'}>
          {result.ok ? 'Saved. Groq accepted your key.' : result.error.message}
        </Alert>
      )}
    </Box>
  );
}

export default Popup;