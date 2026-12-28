import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const testIndex = args.indexOf('--test');
const testing = testIndex !== -1;
const outdirIndex = args.indexOf('--outdir');
const outdir = testing
  ? args[testIndex + 1]
  : outdirIndex !== -1
    ? args[outdirIndex + 1]
    : join(root, 'dist');

if (!outdir) throw new Error(`${testing ? '--test' : '--outdir'} requires an output directory.`);

const manifestPath = join(root, 'src', 'manifest.json');
const listHtmlPath = join(root, 'src/list/list.html');

const options = {
  absWorkingDir: root,
  outdir,
  bundle: true,
  target: 'chrome120',
  logLevel: 'info',
  plugins: [{
    name: 'extension-files',
    setup(build) {
      build.onEnd(async ({ errors }) => {
        if (errors.length) return;
        await mkdir(outdir, { recursive: true });
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
        const icons = Object.values(manifest.icons);
        // captureVisibleTab needs either a toolbar-granted activeTab or <all_urls>.
        // Playwright cannot click browser chrome, so only the temporary test build grants it.
        if (testing) manifest.host_permissions = ['<all_urls>'];
        await writeFile(join(outdir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
        await copyFile(listHtmlPath, join(outdir, 'list.html'));
        for (const icon of icons) {
          const destination = join(outdir, icon);
          await mkdir(dirname(destination), { recursive: true });
          await copyFile(join(root, icon), destination);
        }
      });
      // esbuild watches entry point dependencies. Include static files in that graph.
      build.onLoad({ filter: /[/\\](background|toolbar-test)\.ts$/ }, async ({ path }) => {
        const watchFiles = [manifestPath, listHtmlPath];
        try {
          const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
          watchFiles.push(...Object.values(manifest.icons).map((icon) => join(root, icon)));
        } catch {
          // onEnd reports manifest errors, and watching continues until the file is corrected.
        }
        return {
          contents: await readFile(path, 'utf8'),
          resolveDir: dirname(path),
          loader: 'ts',
          watchFiles,
        };
      });
    },
  }],
};

const entries = [
  {
    ...options,
    format: 'esm',
    entryPoints: {
      background: testing ? 'tests/e2e/toolbar-test.ts' : 'src/background.ts',
      list: 'src/list/index.ts',
    },
  },
  {
    ...options,
    plugins: [],
    format: 'iife',
    entryPoints: { content: 'src/content/index.ts' },
    loader: { '.css': 'text' },
    define: { __SITE_COMMENTS_TEST__: String(testing) },
  },
];

if (args.includes('--watch')) {
  for (const entry of entries) {
    const context = await esbuild.context(entry);
    await context.watch();
  }
} else {
  for (const entry of entries) await esbuild.build(entry);
}
