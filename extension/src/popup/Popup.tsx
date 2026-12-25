import {useEffect, useState, type ReactNode} from 'react';
import {
    Alert,
    Box,
    Button,
    ButtonBase,
    Divider,
    IconButton,
    LinearProgress,
    MenuItem,
    Select,
    Switch,
    TextField,
    Typography,
} from '@mui/material';
import {
    ArrowLeft,
    BookOpen,
    ChevronDown,
    ChevronRight,
    History,
    LineChart,
    Settings,
} from 'lucide-react';

import {getKeys} from '../lib/direct';
import {TARGET_LANG_OPTIONS, isTargetLang, loadSettings, saveSettings} from '../lib/settings';
import {saveUnifiedSettings} from '../lib/settings-repository';
import type {OpenHistoryDrawerResponse, TargetLang, TestConnectionResponse} from '../lib/types';
import {isRtlLanguage} from '../theme';

/** Extension pages opened from the popup. Adjust to match your build output. */
const PAGES = {
    review: 'dashboard.html?page=review',
    vocabulary: 'dashboard.html?page=vocabulary',
    dashboard: 'dashboard.html',
} as const;

type PopupStats = {
    goalDone: number;
    goalTarget: number;
    vocabularyCount: number;
    dueCount: number;
    reviewMinutes: number;
};

const numberFormat = new Intl.NumberFormat();

async function loadStats(): Promise<PopupStats | null> {
    try {
        const response = (await chrome.runtime.sendMessage({type: 'GET_STATS'})) as
            | { ok: true; stats: PopupStats }
            | { ok: false }
            | undefined;
        return response?.ok ? response.stats : null;
    } catch {
        return null;
    }
}

function openPage(path: string) {
    void chrome.tabs.create({url: chrome.runtime.getURL(path)});
    window.close();
}

export function Popup() {
    const [lang, setLang] = useState<TargetLang>('en');
    const [enabled, setEnabled] = useState(true);
    const [groq, setGroq] = useState('');
    const [google, setGoogle] = useState('');
    const [busy, setBusy] = useState(true);
    const [result, setResult] = useState<TestConnectionResponse | null>(null);
    const [stats, setStats] = useState<PopupStats | null>(null);
    const [view, setView] = useState<'home' | 'settings'>('home');

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            const [settingsResult, keysResult, statsResult] = await Promise.allSettled([
                loadSettings(),
                getKeys(),
                loadStats(),
            ]);
            if (cancelled) return;
            if (settingsResult.status === 'fulfilled') {
                setLang(settingsResult.value.targetLang);
                setEnabled(settingsResult.value.enabled);
            }
            if (keysResult.status === 'fulfilled') {
                setGroq(keysResult.value.groq);
                setGoogle(keysResult.value.google);
            }
            if (statsResult.status === 'fulfilled') {
                setStats(statsResult.value);
            }
            if (settingsResult.status === 'rejected' || keysResult.status === 'rejected') {
                setResult({
                    ok: false,
                    error: {
                        code: 'unknown',
                        message: 'Could not load saved settings. Reopen and try again.',
                    },
                });
            }
            setBusy(false);
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    const showError = (message: string) =>
        setResult({ok: false, error: {code: 'unknown', message}});

    const toggleEnabled = async (nextEnabled: boolean) => {
        const previous = enabled;
        setEnabled(nextEnabled);
        try {
            await saveSettings({...(await loadSettings()), enabled: nextEnabled});
        } catch {
            setEnabled(previous);
            showError('Could not update extension state. Try again.');
        }
    };

    const changeLang = async (nextLang: TargetLang) => {
        const previous = lang;
        setLang(nextLang);
        try {
            await saveSettings({...(await loadSettings()), targetLang: nextLang});
        } catch {
            setLang(previous);
            showError('Could not change language. Try again.');
        }
    };

    const save = async () => {
        setBusy(true);
        setResult(null);
        try {
            await saveUnifiedSettings({
                translationLanguage: lang,
                enabled,
                groqApiKey: groq.trim(),
                googleApiKey: google.trim(),
            });
            setResult(await chrome.runtime.sendMessage({type: 'TEST_CONNECTION'}));
        } catch {
            showError('Could not save. Reopen and try again.');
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
            showError('History drawer cannot open on this page. Try a regular web page or refresh the tab.');
        }
    };

    const langLabel = TARGET_LANG_OPTIONS.find((o) => o.value === lang)?.label ?? lang;
    const goalPercent = stats && stats.goalTarget > 0
        ? Math.min(100, (stats.goalDone / stats.goalTarget) * 100)
        : 0;

    return (
        <Box
            component="main"
            dir={isRtlLanguage(lang) ? 'rtl' : 'ltr'}
            sx={{
                width: 270,
                p: 2,
                display: 'flex',
                flexDirection: 'column',
                gap: 1.5,
                bgcolor: 'background.default',
                color: 'text.primary',
            }}
        >
            <Box component="header" sx={{display: 'flex', alignItems: 'center', justifyContent: 'space-between'}}>
                <Box sx={{display: 'flex', alignItems: 'center', gap: 1.5}}>
                    {view === 'settings' ? (
                        <IconButton size="small" aria-label="Back" onClick={() => setView('home')}>
                            <ArrowLeft size={18}/>
                        </IconButton>
                    ) : (
                        <Box
                            aria-hidden
                            sx={{
                                width: 36,
                                height: 36,
                                borderRadius: 2,
                                bgcolor: 'primary.main',
                                display: 'grid',
                                placeItems: 'center',
                                color: 'primary.contrastText',
                            }}
                        >
                            <BookOpen size={18}/>
                        </Box>
                    )}
                    <Typography component="h1" sx={{fontSize: 18, fontWeight: 700}}>
                        {view === 'settings' ? 'Settings' : 'vocabuild'}
                    </Typography>
                </Box>
                {view === 'home' && (
                    <IconButton size="small" aria-label="Settings" onClick={() => setView('settings')}>
                        <Settings size={18}/>
                    </IconButton>
                )}
            </Box>

            {view === 'home' ? (
                <>
                    <Select
                        variant="standard"
                        disableUnderline
                        value={lang}
                        disabled={busy}
                        onChange={(e) => isTargetLang(e.target.value) && void changeLang(e.target.value)}
                        IconComponent={(props) => <ChevronDown size={15} {...props} />}
                        renderValue={() => `Learning ${langLabel}`}
                        inputProps={{'aria-label': 'Learning language'}}
                        sx={{fontSize: 15, fontWeight: 500, '& .MuiSelect-select': {py: 1}}}
                        MenuProps={{
                            anchorOrigin: {vertical: 'bottom', horizontal: 'right'},
                            transformOrigin: {vertical: 'top', horizontal: 'left'},
                            PaperProps: {
                                sx: {
                                    minWidth: '0 !important',
                                    width: 'fit-content !important',
                                    maxWidth: '150px !important',
                                    '& .MuiList-root': {
                                        paddingTop: 0.5,
                                        paddingBottom: 0.5,
                                    },
                                    '& .MuiMenuItem-root': {
                                        minHeight: 'auto',
                                        py: 1,
                                        px: 1,
                                        fontSize: 15,
                                        whiteSpace: 'nowrap',
                                    },
                                },
                            },
                        }}
                    >
                        {TARGET_LANG_OPTIONS.map((o) => (
                            <MenuItem key={o.value} value={o.value}>{o.label}</MenuItem>
                        ))}
                    </Select>

                    <Box
                        sx={{
                            bgcolor: 'background.paper',
                            border: 1,
                            borderColor: 'divider',
                            borderRadius: 2,
                            p: 2,
                            boxShadow: 1,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 1,
                        }}
                    >
                        <Typography variant="body2" color="text.secondary">{"Today's goal"}</Typography>
                        <Box sx={{display: 'flex', alignItems: 'baseline', justifyContent: 'space-between'}}>
                            <Typography sx={{fontSize: 20, fontWeight: 500}}>
                                {stats ? `${stats.goalDone} / ${stats.goalTarget}` : '—'}
                            </Typography>
                            <Typography variant="body2" color="text.secondary">words</Typography>
                        </Box>
                        <LinearProgress
                            variant="determinate"
                            value={goalPercent}
                            aria-label="Daily goal progress"
                            sx={{height: 6, borderRadius: 1, bgcolor: 'action.hover'}}
                        />
                    </Box>

                    <Box sx={{display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1}}>
                        <StatCard label="Vocabulary" value={stats ? numberFormat.format(stats.vocabularyCount) : '—'}/>
                        <StatCard label="Due for review" value={stats ? numberFormat.format(stats.dueCount) : '—'}/>
                    </Box>

                    <Button
                        variant="contained"
                        size="large"
                        disableElevation
                        disabled={stats?.dueCount === 0}
                        onClick={() => openPage(PAGES.review)}
                        sx={{py: 1, fontSize: 15}}
                    >
                        {stats?.dueCount === 0
                            ? 'All caught up'
                            : `Start review${stats ? ` · ${stats.reviewMinutes} min` : ''}`}
                    </Button>

                    <Box component="nav" aria-label="Vocabuild pages" sx={{display: 'flex', flexDirection: 'column'}}>
                        <NavRow icon={<BookOpen size={15}/>} label="My vocabulary"
                                onClick={() => openPage(PAGES.vocabulary)}/>
                        <NavRow icon={<LineChart size={15}/>} label="Learning dashboard"
                                onClick={() => openPage(PAGES.dashboard)}/>
                        <NavRow icon={<History size={15}/>} label="Recent lookups" onClick={() => void openHistory()}/>
                    </Box>

                    <Divider/>

                    <Box sx={{display: 'flex', alignItems: 'center', justifyContent: 'space-between'}}>
                        <Box sx={{display: 'flex', alignItems: 'center', gap: 2}}>
                            <Box
                                aria-hidden
                                sx={{
                                    width: 8,
                                    height: 8,
                                    borderRadius: '50%',
                                    bgcolor: enabled ? 'success.main' : 'text.disabled'
                                }}
                            />
                            <Typography variant="body2" color="text.secondary" id="enabled-label">
                                {enabled ? 'Active on websites' : 'Paused on websites'}
                            </Typography>
                        </Box>
                        <Switch
                            color="success"
                            checked={enabled}
                            disabled={busy}
                            onChange={(_, checked) => void toggleEnabled(checked)}
                            inputProps={{'aria-labelledby': 'enabled-label'}}
                        />
                    </Box>
                </>
            ) : (
                <>
                    <TextField
                        select size="small" label="Translation language" value={lang}
                        onChange={(e) => isTargetLang(e.target.value) && setLang(e.target.value)}
                    >
                        {TARGET_LANG_OPTIONS.map((o) => (
                            <MenuItem key={o.value} value={o.value}>{o.label}</MenuItem>
                        ))}
                    </TextField>
                    <TextField
                        size="small" type="password" label="Groq API key" value={groq}
                        onChange={(e) => setGroq(e.target.value)}
                    />
                    <TextField
                        size="small" type="password" label="Google Translate API key (optional)" value={google}
                        onChange={(e) => setGoogle(e.target.value)}
                    />
                    <Typography variant="caption" color="text.secondary">
                        Keys are stored only on this computer.
                    </Typography>
                    <Button variant="contained" disableElevation size="large" disabled={busy}
                            onClick={() => void save()}>
                        {busy ? 'Please wait…' : 'Save and test'}
                    </Button>
                </>
            )}

            {result && (
                <Alert severity={result.ok ? 'success' : 'error'} onClose={() => setResult(null)}>
                    {result.ok ? 'Saved. Connection succeeded.' : result.error.message}
                </Alert>
            )}
        </Box>
    );
}

function StatCard({label, value}: { label: string; value: string }) {
    return (
        <Box
            sx={{
                bgcolor: 'background.paper',
                border: 1,
                borderColor: 'divider',
                borderRadius: 2.5,
                p: 3,
                boxShadow: 1,
                display: 'flex',
                flexDirection: 'column',
                gap: 1,
            }}
        >
            <Typography variant="body2" color="text.secondary">{label}</Typography>
            <Typography sx={{fontSize: 20, fontWeight: 700}}>{value}</Typography>
        </Box>
    );
}

function NavRow({icon, label, onClick}: { icon: ReactNode; label: string; onClick: () => void }) {
    return (
        <ButtonBase
            onClick={onClick}
            sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 2.5,
                py: 2,
                px: 1.5,
                borderRadius: 2,
                justifyContent: 'flex-start',
                textAlign: 'left',
                transition: 'background-color 160ms ease',
                '&:hover, &.Mui-focusVisible': {bgcolor: 'action.hover'},
            }}
        >
            <Box sx={{display: 'flex', color: 'text.secondary'}}>{icon}</Box>
            <Typography sx={{flex: 1, fontSize: 15, fontWeight: 500}}>{label}</Typography>
            <ChevronRight size={16}/>
        </ButtonBase>
    );
}
