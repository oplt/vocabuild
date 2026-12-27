import {useEffect, useRef, useState, type ChangeEvent, type ReactNode} from 'react';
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
    Typography,
} from '@mui/material';
import {
    BookOpen,
    ChevronDown,
    ChevronRight,
    Download,
    History,
    LineChart,
    Settings,
    Upload,
} from 'lucide-react';

import {downloadLocalBackup} from '../lib/backup';
import {TARGET_LANG_OPTIONS, isTargetLang, loadSettings, saveSettings} from '../lib/settings';
import {createLocalBackup, mergeLocalBackups} from '../lib/vocab-storage';
import type {OpenHistoryDrawerResponse, TargetLang, TestConnectionResponse} from '../lib/types';
import {isRtlLanguage} from '../theme';

/** Extension pages opened from the popup. Adjust to match your build output. */
const PAGES = {
    review: 'dashboard.html?page=review',
    vocabulary: 'dashboard.html?page=vocabulary',
    dashboard: 'dashboard.html',
    history: 'dashboard.html?page=history',
    settings: 'dashboard.html?page=settings',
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
    const [busy, setBusy] = useState(true);
    const [result, setResult] = useState<TestConnectionResponse | null>(null);
    const [stats, setStats] = useState<PopupStats | null>(null);
    const [backupState, setBackupState] = useState<'idle' | 'working' | 'done' | 'error'>('idle');
    const [uploadState, setUploadState] = useState<'idle' | 'working' | 'done' | 'error'>('idle');
    const [uploadMessage, setUploadMessage] = useState('');
    const fileInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            const [settingsResult, statsResult] = await Promise.allSettled([
                loadSettings(),
                loadStats(),
            ]);
            if (cancelled) return;
            if (settingsResult.status === 'fulfilled') {
                setLang(settingsResult.value.targetLang);
                setEnabled(settingsResult.value.enabled);
            }
            if (statsResult.status === 'fulfilled') {
                setStats(statsResult.value);
            }
            if (settingsResult.status === 'rejected') {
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
            if (response?.fallback) {
                openPage(PAGES.history);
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
            showError('Could not open lookup history. Try again.');
        }
    };

    const handleBackup = async () => {
        setBackupState('working');
        try {
            const backup = await createLocalBackup();
            downloadLocalBackup(backup);
            setBackupState('done');
        } catch {
            setBackupState('error');
        }
    };

    const handleUpload = async (event: ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = '';
        if (files.length === 0) return;

        setUploadState('working');
        setUploadMessage('');
        try {
            const backups = await Promise.all(files.map(async (file) => {
                let text: string;
                try {
                    text = await file.text();
                } catch {
                    throw new Error(`Could not read ${file.name}.`);
                }
                try {
                    return JSON.parse(text) as unknown;
                } catch {
                    throw new Error(`Could not read ${file.name} as JSON.`);
                }
            }));
            await mergeLocalBackups(backups);
            const refreshedStats = await loadStats();
            if (refreshedStats) setStats(refreshedStats);
            setUploadState('done');
            setUploadMessage(`Merged ${files.length} backup file${files.length === 1 ? '' : 's'}.`);
        } catch (error) {
            setUploadState('error');
            setUploadMessage(
                error instanceof Error && error.message
                    ? error.message
                    : 'Could not upload backup. Try again.',
            );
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
                    <Typography component="h1" sx={{fontSize: 18, fontWeight: 700}}>
                        vocabuild
                    </Typography>
                </Box>
                <IconButton size="small" aria-label="Settings" onClick={() => openPage(PAGES.settings)}>
                    <Settings size={18}/>
                </IconButton>
            </Box>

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
                <NavRow icon={<LineChart size={15}/>} label="Learning dashboard"
                        onClick={() => openPage(PAGES.dashboard)}/>
                <NavRow icon={<History size={15}/>} label="Recent lookups" onClick={() => void openHistory()}/>
            </Box>

            <Button
                variant="outlined"
                size="small"
                startIcon={<Download size={16}/>}
                disabled={backupState === 'working'}
                onClick={() => void handleBackup()}
                sx={{py: 1}}
            >
                {backupState === 'working' ? 'Creating backup…' : 'Download backup'}
            </Button>
            {backupState === 'done' && (
                <Alert severity="success">Backup download started.</Alert>
            )}
            {backupState === 'error' && (
                <Alert severity="error">Could not create backup. Try again.</Alert>
            )}

            <Button
                variant="outlined"
                size="small"
                startIcon={<Upload size={16}/>}
                disabled={backupState === 'working' || uploadState === 'working'}
                onClick={() => fileInputRef.current?.click()}
                sx={{py: 1}}
            >
                {uploadState === 'working' ? 'Uploading…' : 'Upload backup'}
            </Button>
            <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                multiple
                aria-label="Backup files"
                disabled={backupState === 'working' || uploadState === 'working'}
                onChange={(event) => void handleUpload(event)}
                style={{display: 'none'}}
            />
            {uploadState === 'done' && (
                <Alert severity="success">{uploadMessage}</Alert>
            )}
            {uploadState === 'error' && (
                <Alert severity="error">
                    {uploadMessage || 'Could not upload backup. Try again.'}
                </Alert>
            )}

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
