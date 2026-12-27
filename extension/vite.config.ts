import {crx} from '@crxjs/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import {defineConfig, searchForWorkspaceRoot} from 'vite';
import {visualizer} from 'rollup-plugin-visualizer';

import manifest from './manifest.config';

export default defineConfig({
    base: './',
    plugins: [tailwindcss(), react(), crx({manifest}), visualizer({
        filename: 'reports/bundle-analysis.html',
        template: 'treemap',
        gzipSize: true,
        brotliSize: true,
        open: false,
    }),],
    resolve: {
        alias: {
            '@/hooks': new URL('./hooks', import.meta.url).pathname,
            '@': new URL('./src', import.meta.url).pathname,
        },
    },
    build: {
        target: 'chrome116',
        sourcemap: false,
        reportCompressedSize: false,
        rollupOptions: {
            input: {
                dashboard: new URL('./dashboard.html', import.meta.url).pathname,
            },
        },
    },
    server: {
        fs: { allow: [searchForWorkspaceRoot(import.meta.dirname), new URL('../shared', import.meta.url).pathname] },
        port: 5173,
        strictPort: true,
        hmr: {
            port: 5173,
        },
    },
});
