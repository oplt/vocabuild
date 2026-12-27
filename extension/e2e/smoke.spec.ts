import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

test('built manifest declares cache, alarm, and offscreen permissions', async () => {
  const manifest = JSON.parse(await readFile(resolve('dist/manifest.json'), 'utf8')) as {
    permissions: string[];
    host_permissions: string[];
  };
  expect(manifest.permissions).toEqual(expect.arrayContaining(['storage', 'alarms', 'offscreen']));
  expect(manifest.host_permissions).toEqual(expect.arrayContaining(['http://*/*', 'https://*/*']));
});

test('built manifest references existing entrypoints', async () => {
  const root = resolve('dist');
  const manifest = JSON.parse(await readFile(resolve(root, 'manifest.json'), 'utf8'));
  const paths = [manifest.action.default_popup, manifest.background.service_worker,
    manifest.side_panel.default_path.split('?')[0],
    ...manifest.content_scripts.flatMap((s: {js: string[]}) => s.js)];
  for (const path of paths) {
    expect((await readFile(resolve(root, path))).length).toBeGreaterThan(0);
  }
});