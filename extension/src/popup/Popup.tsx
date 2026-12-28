import {useEffect, useRef, useState, type ReactNode} from 'react';
import {
    Alert,
    Box,
    Button,
    Divider,
    IconButton,
    LinearProgress,
    MenuItem,
    Skeleton,
    Tooltip,
    Select,
    Switch,
    Typography,
} from '@mui/material';
import {
    BookOpen,
    ChevronDown,
    History,
    ArrowRight,
    BookmarkPlus,
    LineChart,
    Settings,
} from 'lucide-react';

import {TARGET_LANG_OPTIONS, isTargetLang, loadSettings, saveSettings} from '../lib/settings';
import type {TargetLang, TestConnectionResponse} from '../lib/types';
import {isRtlLanguage} from '../theme';
import {extensionStorage} from '../lib/extension-storage';
import {normalizeReadDraft, READ_DRAFT_KEY} from '../lib/saved-reads';

/** Extension pages opened from the popup. Adjust to match your build output. */
const PAGES = {
    review: 'dashboard.html?page=review',
    vocabulary: 'dashboard.html?page=vocabulary',
    dashboard: 'dashboard.html',
    history: 'dashboard.html?page=history',
    settings: 'dashboard.html?page=settings',
    reader: 'dashboard.html?page=reader',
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
    const [saving, setSaving] = useState(false);
    const [pageBusy, setPageBusy] = useState(false);
    const settingsLock = useRef(false);
    const pageLock = useRef(false);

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
        if (settingsLock.current) return;
        settingsLock.current = true;
        setSaving(true);
        setResult(null);
        const previous = enabled;
        setEnabled(nextEnabled);
        try {
            await saveSettings({...(await loadSettings()), enabled: nextEnabled});
        } catch {
            setEnabled(previous);
            showError('Could not update extension state. Try again.');
        } finally {
            settingsLock.current = false;
            setSaving(false);
        }
    };

    const changeLang = async (nextLang: TargetLang) => {
        if (settingsLock.current) return;
        settingsLock.current = true;
        setSaving(true);
        setResult(null);
        const previous = lang;
        setLang(nextLang);
        try {
            await saveSettings({...(await loadSettings()), targetLang: nextLang});
        } catch {
            setLang(previous);
            showError('Could not change language. Try again.');
        } finally {
            settingsLock.current = false;
            setSaving(false);
        }
    };

    const capturePage = async () => {
        if (pageLock.current) return;
        pageLock.current = true;
        setPageBusy(true);
        setResult(null);
        try {
            const [tab] = await chrome.tabs.query({active: true, lastFocusedWindow: true});
            if (!tab?.id) {
                throw new Error('Open a web article before saving it.');
            }
            const response = await chrome.tabs.sendMessage(tab.id, {type: 'CAPTURE_READABLE_PAGE'}) as
                {ok: true; draft: unknown} | {ok: false; error: string};
            if (!response?.ok) throw new Error(response?.error ?? 'Could not read this page.');
            await extensionStorage.set(READ_DRAFT_KEY, normalizeReadDraft(response.draft));
            openPage(PAGES.reader);
        } catch (error) {
            showError(error instanceof Error ? error.message : 'Could not save this page.');
        } finally {
            pageLock.current = false;
            setPageBusy(false);
        }
    };

    const openRecentLookups = async () => {
        if (pageLock.current) return;
        pageLock.current = true;
        setPageBusy(true);
        setResult(null);
        try {
            const [tab] = await chrome.tabs.query({active: true, lastFocusedWindow: true});
            if (!tab?.id) {
                throw new Error('Open a webpage to view recent lookups.');
            }
            const response = await chrome.tabs.sendMessage(tab.id, {type: 'OPEN_WORD_DRAWER'}) as
                {ok: true} | {ok: false; error?: string} | undefined;
            if (!response?.ok) {
                throw new Error(response?.error ?? 'Could not open recent lookups on this page.');
            }
            window.close();
        } catch (error) {
            const detail = error instanceof Error ? error.message : '';
            showError(
                /Receiving end does not exist|Could not establish connection/i.test(detail)
                    ? 'Recent lookups are only available on web pages.'
                    : detail || 'Could not open recent lookups on this page.',
            );
        } finally {
            pageLock.current = false;
            setPageBusy(false);
        }
    };

    const langLabel = TARGET_LANG_OPTIONS.find((o) => o.value === lang)?.label ?? lang;
    const goalPercent = stats && stats.goalTarget > 0
        ? Math.max(0, Math.min(100, (stats.goalDone / stats.goalTarget) * 100))
        : 0;
    const caughtUp = stats !== null && stats.dueCount === 0;
    const settingsDisabled = busy || saving;

    return (
        <Box
            component="main"
            dir={isRtlLanguage(lang) ? 'rtl' : 'ltr'}
            aria-label="Vocabuild"
            aria-busy={busy}
            sx={{
                width: 340,
                maxWidth: '100vw',
                boxSizing: 'border-box',
                p: 2,
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
                bgcolor: 'background.default',
                color: 'text.primary',
                // Use explicit radii: theme spacing multipliers can create oversized corners.
                '& .MuiButton-root': {borderRadius: '2px', textTransform: 'none'},
                '& .MuiButtonBase-root.Mui-focusVisible': {
                    outline: '2px solid',
                    outlineColor: 'primary.main',
                    outlineOffset: 2,
                },
            }}
        >
            <Box component="header" sx={{display: 'flex', alignItems: 'center', gap: 1}}>
                <Box aria-hidden="true" sx={{
                    width: 34, height: 34, borderRadius: '2px',
                    bgcolor: 'primary.main', color: 'primary.contrastText',
                    display: 'grid', placeItems: 'center', flexShrink: 0,
                }}>
                    <BookOpen size={19}/>
                </Box>
                <Typography component="h1" sx={{fontSize: 19, fontWeight: 750, letterSpacing: '-0.4px', flex: 1}}>
                    vocabuild
                </Typography>
                <Box component="nav" aria-label="Vocabuild pages" sx={{display: 'flex', gap: 0.25}}>

                    <NavIcon icon={<BookmarkPlus size={15}/>} label="Save page to read later"
                             disabled={pageBusy}
                             onClick={() => void capturePage()}/>
                    <NavIcon icon={<LineChart size={15}/>} label="Learning dashboard"
                             onClick={() => openPage(PAGES.dashboard)}/>
                    <NavIcon icon={<History size={15}/>} label="Recent lookups"
                             disabled={pageBusy}
                             onClick={() => void openRecentLookups()}/>
                    <NavIcon icon={<Settings size={15}/>} label="Settings"
                             onClick={() => openPage(PAGES.settings)}/>
                </Box>
            </Box>

            <Box>
                <Typography component="label" htmlFor="popup-language" sx={{display: 'block', fontSize: 12, fontWeight: 600, mb: 0.75}}>
                    Learning language
                </Typography>
                <Select
                    fullWidth
                    size="small"
                    value={lang}
                    disabled={settingsDisabled}
                    onChange={(event) => isTargetLang(event.target.value) && void changeLang(event.target.value)}
                    IconComponent={(props) => <ChevronDown size={18} {...props}/>}
                    renderValue={() => langLabel}
                    inputProps={{id: 'popup-language', 'aria-label': 'Learning language'}}
                    sx={{
                        borderRadius: '2px', bgcolor: 'background.paper', fontSize: 14,
                        '& .MuiSelect-select': {py: 1.25},
                    }}
                    MenuProps={{PaperProps: {sx: {maxHeight: 300, borderRadius: '2px'}}}}
                >
                    {TARGET_LANG_OPTIONS.map((option) => (
                        <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
                    ))}
                </Select>
            </Box>

            <Box component="section" aria-labelledby="popup-today" sx={{display: 'flex', flexDirection: 'column', gap: 1.25}}>
                <Box sx={{display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1}}>
                    <Typography id="popup-today" component="h2" sx={{fontSize: 14, fontWeight: 650}}>
                        Today's goal
                    </Typography>
                    {busy ? <Skeleton width={110} animation={false}/> : (
                        <Typography sx={{fontSize: 13, fontVariantNumeric: 'tabular-nums'}}>
                            {stats ? `${numberFormat.format(stats.goalDone)} of ${numberFormat.format(stats.goalTarget)} words` : 'Unavailable'}
                        </Typography>
                    )}
                </Box>
                {busy ? <Skeleton variant="rounded" height={6} animation={false}/> : stats && stats.goalTarget > 0 ? (
                    <LinearProgress
                        variant="determinate"
                        value={goalPercent}
                        aria-label="Daily goal progress"
                        aria-valuetext={`${stats.goalDone} of ${stats.goalTarget} words`}
                        sx={{height: 6, borderRadius: '2px', bgcolor: 'action.hover', '& .MuiLinearProgress-bar': {borderRadius: '2px'}}}
                    />
                ) : null}

                <Box sx={{
                    display: 'grid', gridTemplateColumns: '1fr 1fr',
                    bgcolor: 'background.paper', border: 1, borderColor: 'divider',
                    borderRadius: '2px', overflow: 'hidden', mt: 0.5,
                }}>
                    <StatButton label="Saved words" loading={busy}
                                value={stats ? numberFormat.format(stats.vocabularyCount) : '—'}
                                onClick={() => openPage(PAGES.vocabulary)}/>
                    <StatButton label="Due for review" loading={busy}
                                value={stats ? numberFormat.format(stats.dueCount) : '—'}
                                onClick={() => openPage(PAGES.review)} separated/>
                </Box>

                <Button
                    variant="contained"
                    fullWidth
                    disableElevation
                    disabled={busy}
                    endIcon={busy ? undefined : <ArrowRight size={18} style={{transform: isRtlLanguage(lang) ? 'rotate(180deg)' : undefined}}/>}
                    onClick={() => openPage(caughtUp ? PAGES.vocabulary : PAGES.review)}
                    sx={{minHeight: 44, fontSize: 14, fontWeight: 700, mt: 0.25}}
                >
                    {busy ? 'Loading your words…' : caughtUp ? 'Explore your vocabulary' : stats
                        ? `Review ${numberFormat.format(stats.dueCount)} ${stats.dueCount === 1 ? 'word' : 'words'}`
                        : 'Open review'}
                </Button>
                <Typography role="status" sx={{fontSize: 12, textAlign: 'center', minHeight: 18}}>
                    {busy ? 'Getting your learning progress' : caughtUp ? 'All caught up. No words due for review.'
                        : stats && stats.reviewMinutes > 0 ? `About ${numberFormat.format(stats.reviewMinutes)} ${stats.reviewMinutes === 1 ? 'minute' : 'minutes'}`
                        : stats ? 'A quick practice session' : 'Progress is unavailable. You can still open review.'}
                </Typography>
            </Box>

            <Divider/>

            <Box sx={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1}}>
                <Box>
                    <Typography id="enabled-label" sx={{fontSize: 13, fontWeight: 600}}>
                        {enabled ? 'Enabled on websites' : 'Paused on websites'}
                    </Typography>
                    <Typography id="enabled-description" sx={{fontSize: 12, mt: 0.25}}>
                        {saving ? 'Saving preferences…' : 'Applies across websites'}
                    </Typography>
                </Box>
                <Switch
                    color="success"
                    checked={enabled}
                    disabled={settingsDisabled}
                    onChange={(_, checked) => void toggleEnabled(checked)}
                    inputProps={{'aria-labelledby': 'enabled-label', 'aria-describedby': 'enabled-description'}}
                />
            </Box>

            {pageBusy && <Typography role="status" sx={{fontSize: 12}}>Opening your reading tools…</Typography>}
            {result && (
                <Alert severity={result.ok ? 'success' : 'error'} onClose={() => setResult(null)} sx={{fontSize: 13, borderRadius: '2px'}}>
                    {result.ok ? 'Saved. Connection succeeded.' : result.error.message}
                </Alert>
            )}
        </Box>
    );
}

function StatButton({label, value, loading, onClick, separated = false}: {
    label: string;
    value: string;
    loading: boolean;
    onClick: () => void;
    separated?: boolean;
}) {
    return (
        <Button
            onClick={onClick}
            aria-label={`${label}: ${loading ? 'loading' : value}`}
            sx={{
                display: 'flex', flexDirection: 'column', alignItems: 'flex-start',
                gap: 0.25, px: 1.5, py: 1.25, minWidth: 0,
                color: 'text.primary', borderRadius: '0px !important',
                ...(separated ? {borderInlineStart: '1px solid', borderColor: 'divider'} : {}),
            }}
        >
            {loading ? <Skeleton width={38} height={28} animation={false}/> : (
                <Typography component="span" sx={{fontSize: 22, fontWeight: 750, lineHeight: 1.3, fontVariantNumeric: 'tabular-nums'}}>{value}</Typography>
            )}
            <Typography component="span" sx={{fontSize: 12, fontWeight: 400}}>{label}</Typography>
        </Button>
    );
}

function NavIcon({icon, label, onClick, disabled = false}: {
    icon: ReactNode;
    label: string;
    onClick: () => void;
    disabled?: boolean;
}) {
    return (
        <Tooltip title={label} arrow>
            <span>
                <IconButton
                    aria-label={label}
                    disabled={disabled}
                    onClick={onClick}
                    sx={{
                        p: 0.25, width: 26, height: 26, color: 'text.primary', borderRadius: '2px',
                        '&:hover': {bgcolor: 'action.hover'},
                    }}
                >
                    {icon}
                </IconButton>
            </span>
        </Tooltip>
    );
}