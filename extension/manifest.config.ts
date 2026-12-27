import {defineManifest} from '@crxjs/vite-plugin';

export default defineManifest({
    manifest_version: 3,
    name: 'Vocabuild — Word Tutor',
    short_name: 'Vocabuild',
    version: '1.0.0',
    description:
        'Select any word to see its meaning and five fresh, context-matched example sentences with translations.',
    minimum_chrome_version: '116',
    icons: {
        16: 'icons/icon16.png',
        32: 'icons/icon32.png',
        48: 'icons/icon48.png',
        128: 'icons/icon128.png',
    },
    action: {
        default_title: 'Vocabuild settings',
        default_popup: 'src/popup/index.html',
        default_icon: {
            16: 'icons/icon16.png',
            32: 'icons/icon32.png',
            48: 'icons/icon48.png',
            128: 'icons/icon128.png',
        },
    },
    background: {
        service_worker: 'src/background/serviceWorker.ts',
        type: 'module',
    },
    content_scripts: [
        {
            matches: ['<all_urls>'],
            js: ['src/content/index.tsx'],
            run_at: 'document_idle',
            all_frames: false,
        },
    ],
    permissions: [
        'storage',
        'offscreen',
        'sidePanel',
        'alarms',
    ],

    side_panel: {
        default_path: 'dashboard.html?page=vocabulary',
    },
    // Content scripts already run on all URLs. These host permissions let the
    // service worker call a user-configured backend base URL (not just localhost).
    host_permissions: ['http://*/*', 'https://*/*'],
});
