import { readFile, stat } from 'node:fs/promises';
import { expect, it } from 'vitest';

it('ships a loadable source warning with no permissions', async () => {
  const root = new URL('../../', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'));

  expect(manifest.manifest_version).toBe(3);
  expect(manifest.permissions).toBeUndefined();
  expect(manifest.optional_permissions).toBeUndefined();
  expect(manifest.host_permissions).toBeUndefined();
  expect(manifest.optional_host_permissions).toBeUndefined();
  expect(manifest.action.default_title).toBeTruthy();

  const worker = new URL(manifest.background.service_worker, root);
  expect((await stat(worker)).isFile()).toBe(true);
  expect((await stat(new URL('source-warning.html', root))).isFile()).toBe(true);
});
