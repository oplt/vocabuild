import {defineConfig} from 'vitest/config';
import {searchForWorkspaceRoot} from 'vite';
import {fileURLToPath} from 'node:url';

export default defineConfig({
    server: { fs: { allow: [searchForWorkspaceRoot(import.meta.dirname), fileURLToPath(new URL('../shared', import.meta.url))] } },
    resolve: {
        alias: [
            // Specific alias MUST come before the general '@' alias.
            {
                find: '@/hooks',
                replacement: fileURLToPath(
                    new URL('./hooks', import.meta.url),
                ),
            },
            {
                find: '@',
                replacement: fileURLToPath(
                    new URL('./src', import.meta.url),
                ),
            },
        ],
    },
    test: {
        // Use jsdom if any *.test.tsx renders components.
        // Switch back to 'node' only if all tests are pure logic.
        environment: 'jsdom',

        // Confirm this file exists; otherwise Vitest fails to start.
        setupFiles: ['./tests/setup.ts'],

        // If setup.ts relies on globals (describe/it/expect), enable this.
        globals: true,

        include: [
            'tests/**/*.test.ts',
            'tests/**/*.test.tsx',
        ],

        exclude: [
            '**/node_modules/**',
            '**/dist/**',
            'tests/**/*.benchmark.test.ts',
        ],

        passWithNoTests: false,

        coverage: {
            provider: 'v8',
            reporter: ['text', 'html', 'lcov'],
            // Adjust these globs to match where your code actually lives.
            // If hooks are under src/hooks, use 'src/hooks/**/*.ts'.
            include: [
                'src/lib/**/*.ts',
                'hooks/**/*.ts',
            ],
            exclude: [
                '**/*.d.ts',
                '**/node_modules/**',
                'tests/**',
            ],
            thresholds: {
                // These were extremely low (7–12%). Raise to meaningful gates.
                statements: 70,
                branches: 60,
                functions: 70,
                lines: 70,
            },
        },
    },
});