#!/usr/bin/env node
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, openSync, realpathSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const SCRIPT_PATH = realpathSync(fileURLToPath(import.meta.url));
const REPO_ROOT = realpathSync(resolve(dirname(SCRIPT_PATH), '../../../..'));
const EVIDENCE_PARENT = join(REPO_ROOT, '.verify-evidence', 'site-comments');
const USER_AGENT = 'site-comments-verify/1.0';

const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const PLAIN_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function die(message, code = 1) {
  process.stderr.write(`ERROR: ${message}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { command: positionals[0] ?? 'help', positionals: positionals.slice(1), flags };
}

function requireRunId(flags) {
  const runId = flags['run-id'];
  if (typeof runId !== 'string' || !RUN_ID_RE.test(runId)) {
    die('Provide a valid --run-id (one plain folder name: letters, digits, -, _).');
  }
  return runId;
}

function requirePlainFilename(value, flagName = '--name') {
  if (typeof value !== 'string' || !PLAIN_FILENAME_RE.test(value) || value.includes('..')) {
    die(`${flagName} must be one plain filename (letters, digits, ., _, -; no slashes or "..").`);
  }
  return value;
}

function isInside(parent, target) {
  const rel = relative(parent, target);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function defaultScratchRoot() {
  return join(realpathSync(tmpdir()), 'site-comments-verify');
}

function resolveRunDir(flags, runId) {
  if (typeof flags['run-dir'] === 'string' && flags['run-dir'].length > 0) {
    return resolve(flags['run-dir']);
  }
  return join(defaultScratchRoot(), runId);
}

function stateFilePath(runDir) {
  return join(runDir, 'state.json');
}

async function readState(flags) {
  const runId = requireRunId(flags);
  const runDir = resolveRunDir(flags, runId);
  const file = stateFilePath(runDir);
  if (!existsSync(file)) {
    die(`No state file found at ${file}. Did you launch run "${runId}"?`);
  }
  const state = JSON.parse(await readFile(file, 'utf8'));
  if (state.runId !== runId) {
    die(`State file runId "${state.runId}" does not match --run-id "${runId}".`);
  }
  return state;
}

async function loadPlaywright() {
  const entry = join(REPO_ROOT, 'node_modules', '@playwright', 'test', 'index.mjs');
  if (!existsSync(entry)) {
    throw new Error(
      `Playwright is not installed at ${entry}. ` +
      'Run `npm ci` first.',
    );
  }
  return import(pathToFileURL(entry).href);
}

async function collectFiles(dirPath) {
  const out = [];
  if (!existsSync(dirPath)) return out;
  const entries = await readdir(dirPath, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await collectFiles(full)));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

async function computeSourceFingerprint() {
  const hash = createHash('sha256');
  let gitHead = 'unknown';
  try {
    gitHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  } catch {
    gitHead = 'no-git';
  }
  hash.update(`HEAD:${gitHead}\n`);

  const files = [
    join(REPO_ROOT, 'manifest.json'),
    join(REPO_ROOT, 'scripts', 'build.mjs'),
    join(REPO_ROOT, 'tests', 'e2e', 'toolbar-test.ts'),
    ...(await collectFiles(join(REPO_ROOT, 'src'))),
    ...(await collectFiles(join(REPO_ROOT, 'tests', 'pages'))),
  ].filter((p) => existsSync(p));
  files.sort();

  for (const file of files) {
    const rel = relative(REPO_ROOT, file);
    const data = await readFile(file);
    hash.update(`FILE:${rel}:${data.length}\n`);
    hash.update(data);
    hash.update('\n');
  }
  return { gitHead, fingerprint: hash.digest('hex').slice(0, 16), fileCount: files.length };
}

function getProcessCommand(pid) {
  try {
    const output = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).trim();
    return output || null;
  } catch {
    return null;
  }
}

function findPidsMatchingSubstring(needle) {
  if (!needle) return [];
  try {
    const output = execFileSync('ps', ['-eo', 'pid=,command='], { encoding: 'utf8' });
    const matches = [];
    for (const line of output.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const space = trimmed.indexOf(' ');
      if (space === -1) continue;
      const pid = Number(trimmed.slice(0, space));
      const cmd = trimmed.slice(space + 1);
      if (Number.isInteger(pid) && pid !== process.pid && cmd.includes(needle)) {
        matches.push({ pid, cmd });
      }
    }
    return matches;
  } catch {
    return [];
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function httpJson(url, { method = 'GET', token, body } = {}) {
  const headers = { 'User-Agent': USER_AGENT };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const response = await fetch(url, { method, headers, body: payload });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: response.status, ok: response.ok, json };
}

async function callDaemon(flags, endpoint, body, method = 'POST') {
  const state = await readState(flags);
  const res = await httpJson(`${state.controlUrl}${endpoint}`, {
    method,
    token: state.token,
    body: method === 'GET' ? undefined : (body ?? {}),
  });
  if (!res.ok) {
    die(res.json?.error ?? `Daemon returned HTTP ${res.status} for ${endpoint}`);
  }
  return { state, data: res.json };
}

function resolveJsonPath(obj, expr) {
  const tokens = [];
  const re = /([^.[\]]+)|\[(\d+)\]/g;
  let match;
  while ((match = re.exec(expr)) !== null) {
    tokens.push(match[1] !== undefined ? match[1] : Number(match[2]));
  }
  let current = obj;
  for (const token of tokens) {
    if (current === null || current === undefined || !(token in Object(current))) {
      return { found: false, value: undefined };
    }
    current = current[token];
  }
  return { found: true, value: current };
}

async function sleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

// ---------- PREFLIGHT ----------

async function cmdPreflight() {
  const result = {
    repoRoot: REPO_ROOT,
    nodeVersion: process.version,
    nodeModulesPresent: false,
    playwrightImportable: false,
    chromiumExecutable: null,
    chromiumInstalled: false,
    evidenceGitignored: false,
    ready: false,
  };

  result.nodeModulesPresent = existsSync(join(REPO_ROOT, 'node_modules'));
  try {
    const pw = await loadPlaywright();
    result.playwrightImportable = true;
    const exe = pw.chromium.executablePath();
    result.chromiumExecutable = exe;
    result.chromiumInstalled = Boolean(exe && existsSync(exe));
  } catch {
    result.playwrightImportable = false;
  }

  try {
    execFileSync('git', ['check-ignore', '-q', '.verify-evidence/'], { cwd: REPO_ROOT });
    result.evidenceGitignored = true;
  } catch {
    result.evidenceGitignored = false;
  }

  result.ready =
    result.nodeModulesPresent &&
    result.playwrightImportable &&
    result.chromiumInstalled &&
    result.evidenceGitignored;

  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (!result.ready) process.exit(1);
}

// ---------- LAUNCH ----------

async function cmdLaunch(flags) {
  const runId = requireRunId(flags);
  const scratchRoot = defaultScratchRoot();
  const runDir = resolveRunDir(flags, runId);
  const evidenceDir = join(EVIDENCE_PARENT, runId);
  const distDir = join(runDir, 'dist');
  const profileDir = join(runDir, 'profile');
  const videosDir = join(runDir, 'videos');
  const stateFile = stateFilePath(runDir);
  const logFile = join(runDir, 'daemon.log');

  // Ensure Playwright is available before creating anything.
  const pw = await loadPlaywright();
  const chromeExe = pw.chromium.executablePath();
  if (!chromeExe || !existsSync(chromeExe)) {
    die(
      `Playwright Chromium binary not found (${chromeExe}). ` +
      'Run `npx playwright install chromium --no-shell` first.',
    );
  }

  // Containment check: every scratch write path must land strictly inside runDir,
  // and evidenceDir strictly inside EVIDENCE_PARENT, never touching repo dist/ or user Chrome.
  const userChromeDir = join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome');
  const repoDistDir = join(REPO_ROOT, 'dist');
  const scratchWritePaths = { distDir, profileDir, videosDir, stateFile, logFile };

  for (const [label, target] of Object.entries(scratchWritePaths)) {
    if (!isInside(runDir, target)) {
      die(`Refusing to start: write path "${label}" (${target}) lands outside runDir (${runDir}).`);
    }
    if (target === repoDistDir || isInside(repoDistDir, target) || target === userChromeDir || isInside(userChromeDir, target)) {
      die(`Refusing to start: write path "${label}" (${target}) targets a forbidden location.`);
    }
  }
  if (!isInside(EVIDENCE_PARENT, evidenceDir)) {
    die(`Refusing to start: evidenceDir (${evidenceDir}) lands outside ${EVIDENCE_PARENT}.`);
  }
  if (!isInside(scratchRoot, runDir) && !flags['run-dir']) {
    die(`Refusing to start: runDir (${runDir}) lands outside scratchRoot (${scratchRoot}).`);
  }

  // Never reuse an existing run folder or evidence folder.
  if (existsSync(runDir)) {
    die(`Refusing to reuse existing run folder: ${runDir}. Choose a fresh --run-id.`);
  }
  if (existsSync(evidenceDir)) {
    die(`Refusing to reuse existing evidence folder: ${evidenceDir}. Choose a fresh --run-id.`);
  }

  // Verify no existing browser uses this profileDir.
  if (findPidsMatchingSubstring(profileDir).length > 0) {
    die(`Refusing to start: another process already references ${profileDir}.`);
  }

  await mkdir(runDir, { recursive: true });
  await mkdir(distDir, { recursive: true });
  await mkdir(profileDir, { recursive: true });
  await mkdir(videosDir, { recursive: true });
  await mkdir(evidenceDir, { recursive: true });

  const canonicalRunDir = realpathSync(runDir);
  const canonicalEvidenceDir = realpathSync(evidenceDir);

  try {
    // Build the test extension into <runDir>/dist (never touches repo dist/).
    // Write build output to daemon.log so launch stdout stays clean JSON.
    const { stdout: buildStdout, stderr: buildStderr } = await execFileAsync(
      process.execPath,
      [join(REPO_ROOT, 'scripts', 'build.mjs'), '--test', join(canonicalRunDir, 'dist')],
      { cwd: REPO_ROOT },
    );
    const buildLog = [buildStdout, buildStderr].filter(Boolean).join('\n');
    if (buildLog) await writeFile(join(canonicalRunDir, 'daemon.log'), buildLog + '\n', 'utf8');

    const fingerprint = await computeSourceFingerprint();
    const token = randomBytes(16).toString('hex');

    // Spawn detached daemon process that hosts the fixture HTTP server, Playwright Chromium, and control API.
    const daemonArgs = [
      SCRIPT_PATH,
      '_daemon',
      '--run-id', runId,
      '--run-dir', canonicalRunDir,
      '--evidence-dir', canonicalEvidenceDir,
      '--token', token,
      '--git-head', fingerprint.gitHead,
      '--fingerprint', fingerprint.fingerprint,
    ];
    if (flags['allow-external']) daemonArgs.push('--allow-external');
    if (flags['native-viewport']) daemonArgs.push('--native-viewport');

    const logFd = openSync(join(canonicalRunDir, 'daemon.log'), 'a');
    const child = spawn(process.execPath, daemonArgs, {
      cwd: REPO_ROOT,
      detached: true,
      stdio: ['ignore', logFd, logFd],
    });
    closeSync(logFd);
    child.unref();

    // Poll until state.json exists and /health responds 200.
    const deadline = Date.now() + 30_000;
    let readyState = null;
    let lastError = 'Daemon did not write state.json in time.';
    while (Date.now() < deadline) {
      if (!isPidAlive(child.pid)) {
        const logText = await readFile(join(canonicalRunDir, 'daemon.log'), 'utf8').catch(() => '');
        throw new Error(`Daemon exited early (pid ${child.pid}). Log:\n${logText}`);
      }
      if (existsSync(stateFilePath(canonicalRunDir))) {
        try {
          const st = JSON.parse(await readFile(stateFilePath(canonicalRunDir), 'utf8'));
          const health = await httpJson(`${st.controlUrl}/health`, { token });
          if (health.ok && health.json?.ok) {
            readyState = st;
            break;
          }
          lastError = `Health check returned ${health.status}: ${JSON.stringify(health.json)}`;
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
      await sleep(250);
    }

    if (!readyState) {
      throw new Error(`Timed out waiting for verification daemon: ${lastError}`);
    }

    const summary = {
      status: 'READY',
      runId: readyState.runId,
      runDir: readyState.runDir,
      evidenceDir: readyState.evidenceDir,
      writePaths: {
        distDir: readyState.distDir,
        profileDir: readyState.profileDir,
        videosDir: readyState.videosDir,
        stateFile: stateFilePath(readyState.runDir),
        logFile: readyState.logFile,
        evidenceDir: readyState.evidenceDir,
      },
      fixtureUrl: readyState.fixtureUrl,
      controlUrl: readyState.controlUrl,
      extensionId: readyState.extensionId,
      daemonPid: readyState.daemonPid,
      browserPids: readyState.browserPids,
      gitHead: readyState.gitHead,
      sourceFingerprint: readyState.sourceFingerprint,
      allowExternal: readyState.allowExternal,
    };
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  } catch (error) {
    // Clean up failed launch scratch folder so broken attempts never strand files or processes.
    await cleanupDirectoryBestEffort(canonicalRunDir);
    die(error instanceof Error ? error.message : String(error));
  }
}

async function cleanupDirectoryBestEffort(runDir) {
  try {
    const file = stateFilePath(runDir);
    if (existsSync(file)) {
      const st = JSON.parse(await readFile(file, 'utf8'));
      if (st.daemonPid && isPidAlive(st.daemonPid)) {
        const cmd = getProcessCommand(st.daemonPid);
        if (cmd && cmd.includes(runDir)) {
          try { process.kill(st.daemonPid, 'SIGTERM'); } catch {}
          await sleep(1000);
          if (isPidAlive(st.daemonPid)) {
            try { process.kill(st.daemonPid, 'SIGKILL'); } catch {}
          }
        }
      }
    }
    for (const proc of findPidsMatchingSubstring(join(runDir, 'profile'))) {
      try { process.kill(proc.pid, 'SIGTERM'); } catch {}
    }
    await sleep(500);
    for (const proc of findPidsMatchingSubstring(join(runDir, 'profile'))) {
      try { process.kill(proc.pid, 'SIGKILL'); } catch {}
    }
  } finally {
    await rm(runDir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------- DAEMON ----------

async function cmdDaemon(flags) {
  const runId = requireRunId(flags);
  const runDir = resolve(String(flags['run-dir']));
  const evidenceDir = resolve(String(flags['evidence-dir']));
  const token = String(flags['token'] ?? '');
  const gitHead = String(flags['git-head'] ?? 'unknown');
  const sourceFingerprint = String(flags['fingerprint'] ?? 'unknown');
  const allowExternal = Boolean(flags['allow-external']);
  const distDir = join(runDir, 'dist');
  const profileDir = join(runDir, 'profile');
  const videosDir = join(runDir, 'videos');
  const logFile = join(runDir, 'daemon.log');

  const pw = await loadPlaywright();

  // 1. Start local fixture HTTP server on loopback ephemeral port serving tests/pages/.
  const pagesDir = join(REPO_ROOT, 'tests', 'pages');
  const fixtureServer = createServer((req, res) => {
    const rawUrl = req.url ?? '/';
    const pathname = rawUrl.split('?')[0].split('#')[0];
    if (pathname === '/favicon.ico') {
      res.writeHead(204).end();
      return;
    }
    const requested = pathname === '/' ? 'review.html' : pathname.replace(/^\/+/, '');
    if (requested.includes('..') || requested.includes('/') || !requested.endsWith('.html')) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    const target = join(pagesDir, requested);
    if (!isInside(pagesDir, target) || !existsSync(target)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    void readFile(target, 'utf8').then(
      (html) => {
        if (requested === 'phone.html') {
          const mobile = req.headers['user-agent']?.includes('Mobile');
          const address = fixtureServer.address();
          const port = typeof address === 'object' ? address?.port : undefined;
          html = html.replace('SERVER_LAYOUT', mobile ? 'Mobile page from server' : 'Desktop page from server')
            .replace('OTHER_SITE', `http://localhost:${port}/phone.html`);
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(html);
      },
      () => res.writeHead(500).end('Error reading fixture'),
    );
  });

  await new Promise((resolvePromise, rejectPromise) => {
    fixtureServer.once('error', rejectPromise);
    fixtureServer.listen(0, '127.0.0.1', resolvePromise);
  });
  const fixtureAddr = fixtureServer.address();
  const fixturePort = typeof fixtureAddr === 'object' && fixtureAddr ? fixtureAddr.port : 0;
  const fixtureUrl = `http://127.0.0.1:${fixturePort}`;

  // 2. Launch isolated Chromium persistent context with the test extension loaded.
  const context = await pw.chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: true,
    viewport: flags['native-viewport'] ? null : { width: 1100, height: 750 },
    recordVideo: { dir: videosDir, size: { width: 1100, height: 750 } },
    args: [
      `--disable-extensions-except=${distDir}`,
      `--load-extension=${distDir}`,
      ...(flags['native-viewport'] ? ['--window-size=1150,1050'] : []),
    ],
  });

  let worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 15_000 });
  context.on('serviceworker', (nextWorker) => {
    worker = nextWorker;
  });

  const extensionId = new URL(worker.url()).hostname;

  // Track pages by stable ID + optional name, and record every console error / pageerror.
  let pageSeq = 0;
  const pagesById = new Map();
  const idByPage = new WeakMap();
  const consoleErrorsByPage = new Map();
  let activePageId = null;

  function registerPage(page, customName) {
    if (idByPage.has(page)) {
      const existingId = idByPage.get(page);
      if (customName && customName !== existingId && !pagesById.has(customName)) {
        pagesById.delete(existingId);
        pagesById.set(customName, page);
        idByPage.set(page, customName);
        const errs = consoleErrorsByPage.get(existingId) ?? [];
        consoleErrorsByPage.delete(existingId);
        consoleErrorsByPage.set(customName, errs);
        if (activePageId === existingId) activePageId = customName;
        return customName;
      }
      return existingId;
    }
    pageSeq += 1;
    const id = customName || `page-${pageSeq}`;
    pagesById.set(id, page);
    idByPage.set(page, id);
    consoleErrorsByPage.set(id, []);
    activePageId = id;

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const pid = idByPage.get(page) ?? id;
        const list = consoleErrorsByPage.get(pid) ?? [];
        list.push({
          pageId: pid,
          url: page.url(),
          kind: 'console.error',
          text: msg.text(),
          timestamp: new Date().toISOString(),
        });
        consoleErrorsByPage.set(pid, list);
      }
    });
    page.on('pageerror', (err) => {
      const pid = idByPage.get(page) ?? id;
      const list = consoleErrorsByPage.get(pid) ?? [];
      list.push({
        pageId: pid,
        url: page.url(),
        kind: 'pageerror',
        text: err instanceof Error ? err.message : String(err),
        timestamp: new Date().toISOString(),
      });
      consoleErrorsByPage.set(pid, list);
    });
    page.on('close', () => {
      const pid = idByPage.get(page);
      if (pid) {
        pagesById.delete(pid);
        if (activePageId === pid) {
          const remaining = [...pagesById.keys()];
          activePageId = remaining[remaining.length - 1] ?? null;
        }
      }
    });
    return id;
  }

  for (const existing of context.pages()) {
    registerPage(existing);
  }
  context.on('page', (p) => {
    registerPage(p);
  });

  function resolvePage(pageId) {
    const targetId = pageId ?? activePageId;
    if (!targetId) throw new Error('No page is open. Run `open` first.');
    const page = pagesById.get(targetId);
    if (!page) {
      throw new Error(`Unknown page "${targetId}". Open pages: ${[...pagesById.keys()].join(', ') || '(none)'}`);
    }
    return { pageId: targetId, page };
  }

  async function inspectPage(pageId, page) {
    const viewport = page.viewportSize();
    const { scroll, documentViewport } = await page.evaluate(() => ({
      scroll: { x: window.scrollX, y: window.scrollY },
      documentViewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
    }));
    const toolbar = page.getByRole('toolbar', { name: 'Site Comments' });
    const toolbarVisible = await toolbar.isVisible().catch(() => false);
    const toolbarStatus = toolbarVisible
      ? await page.locator('[data-site-comments] .bar .status').textContent().catch(() => '') ?? ''
      : '';
    const activeCollection = toolbarVisible
      ? await page.locator('[data-site-comments] .bar select.collection-select option:checked').textContent().catch(() => '') ?? ''
      : '';

    const editorPanel = page.locator('[data-site-comments] form.editor');
    const editorVisible = await editorPanel.isVisible().catch(() => false);
    const editorLabel = editorVisible
      ? await page.locator('[data-site-comments] form.editor label').textContent().catch(() => '') ?? ''
      : '';
    const editorValue = editorVisible
      ? await page.locator('[data-site-comments] textarea').inputValue().catch(() => '')
      : '';
    const editorError = editorVisible
      ? await page.locator('[data-site-comments] form.editor .error').textContent().catch(() => '') ?? ''
      : '';
    const deleteButtonVisible = editorVisible
      ? await page.locator('[data-site-comments] form.editor button.delete').isVisible().catch(() => false)
      : false;

    const draftPinVisible = await page.locator('[data-site-comments] .pin.draft').isVisible().catch(() => false);

    const pinLocator = page.locator('[data-site-comments] .pin:not(.draft)');
    const pinCount = await pinLocator.count();
    const pins = [];
    for (let i = 0; i < pinCount; i += 1) {
      const item = pinLocator.nth(i);
      const text = (await item.textContent().catch(() => '')) ?? '';
      const label = (await item.getAttribute('aria-label').catch(() => '')) ?? '';
      const visible = await item.isVisible().catch(() => false);
      const box = visible ? await item.boundingBox().catch(() => null) : null;
      pins.push({
        number: Number(text),
        label,
        text,
        visible,
        box: box
          ? {
              x: Math.round(box.x * 100) / 100,
              y: Math.round(box.y * 100) / 100,
              width: Math.round(box.width * 100) / 100,
              height: Math.round(box.height * 100) / 100,
              centerX: Math.round((box.x + box.width / 2) * 100) / 100,
              centerY: Math.round((box.y + box.height / 2) * 100) / 100,
            }
          : null,
      });
    }
    pins.sort((a, b) => a.number - b.number);

    return {
      pageId,
      url: page.url(),
      title: await page.title(),
      viewport,
      documentViewport,
      scroll,
      overlayPresent: (await page.locator('[data-site-comments]').count()) > 0,
      toolbarVisible,
      toolbarStatus,
      activeCollection,
      editorVisible,
      editorLabel,
      editorValue,
      editorError,
      deleteButtonVisible,
      draftPinVisible,
      pinCount: pins.length,
      pins,
      consoleErrorCount: (consoleErrorsByPage.get(pageId) ?? []).length,
      consoleErrors: consoleErrorsByPage.get(pageId) ?? [],
    };
  }

  async function togglePage(page) {
    await page.bringToFront();
    const activeWorker = context.serviceWorkers()[0] ?? worker;
    worker = activeWorker;
    await activeWorker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error('No active tab found for toggleCommentModeForTest.');
      const testGlobal = globalThis;
      if (typeof testGlobal.toggleCommentModeForTest !== 'function') {
        throw new Error('toggleCommentModeForTest is not registered on the service worker.');
      }
      await testGlobal.toggleCommentModeForTest(tab.id);
    });
    // Allow content script init/teardown & initial storage refresh to settle.
    await page.waitForTimeout(150);
  }

  async function tapPage(page, locator, position) {
    const box = await locator.boundingBox();
    if (!box) throw new Error('The touch target is outside the viewport.');
    const x = box.x + (position?.x ?? box.width / 2);
    const y = box.y + (position?.y ?? box.height / 2);
    const activeWorker = context.serviceWorkers()[0] ?? worker;
    await activeWorker.evaluate(async ({ x, y, url }) => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.id === undefined || tab.url !== url) throw new Error('The requested phone tab is not active.');
      const target = { tabId: tab.id };
      await chrome.debugger.sendCommand(target, 'Input.dispatchTouchEvent', {
        type: 'touchStart', touchPoints: [{ x, y }],
      });
      await chrome.debugger.sendCommand(target, 'Input.dispatchTouchEvent', {
        type: 'touchEnd', touchPoints: [],
      });
    }, { x, y, url: page.url() });
  }

  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    try { await context.close(); } catch {}
    try { controlServer.close(); } catch {}
    try { fixtureServer.close(); } catch {}
    setTimeout(() => process.exit(0), 100).unref();
  }

  // 3. Control HTTP server (loopback only, bearer token authenticated).
  const controlServer = createServer(async (req, res) => {
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${token}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    const method = req.method ?? 'GET';
    const path = (req.url ?? '/').split('?')[0];

    let body = {};
    if (method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Invalid JSON body' }));
          return;
        }
      }
    }

    try {
      let out;
      if (method === 'GET' && path === '/health') {
        const activeWorker = context.serviceWorkers()[0] ?? worker;
        const hasToggle = await activeWorker.evaluate(() => typeof globalThis.toggleCommentModeForTest === 'function').catch(() => false);
        const totalErrors = [...consoleErrorsByPage.values()].reduce((acc, list) => acc + list.length, 0);
        out = {
          ok: true,
          runId,
          daemonPid: process.pid,
          extensionId,
          workerUrl: activeWorker?.url() ?? null,
          hasToggle,
          fixtureUrl,
          openPageCount: pagesById.size,
          openPages: [...pagesById.keys()],
          totalConsoleErrors: totalErrors,
        };
      } else if (method === 'POST' && path === '/shutdown') {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, shuttingDown: true }));
        void shutdown();
        return;
      } else if (method === 'POST' && path === '/open') {
        const targetPath = body.path ?? '/review.html';
        let targetUrl;
        if (body.restrictedPage === true) {
          // This recipe needs one browser-owned page where toolbar injection is blocked.
          targetUrl = 'chrome://version/';
        } else if (typeof body.url === 'string' && body.url.length > 0) {
          const parsed = new URL(body.url);
          if (!allowExternal && parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
            throw new Error(
              `Refusing to navigate to non-loopback URL "${body.url}" without --allow-external (requires user approval).`,
            );
          }
          targetUrl = body.url;
        } else {
          targetUrl = `${fixtureUrl}${targetPath.startsWith('/') ? targetPath : '/' + targetPath}`;
        }

        let page;
        let pageId;
        if (body.page && pagesById.has(body.page)) {
          pageId = body.page;
          page = pagesById.get(pageId);
        } else {
          page = await context.newPage();
          pageId = registerPage(page, body.pageName);
        }
        if (body.width && body.height) {
          await page.setViewportSize({ width: Number(body.width), height: Number(body.height) });
        }
        await page.goto(targetUrl, { waitUntil: 'load' });
        activePageId = pageId;
        out = { pageId, url: page.url(), title: await page.title(), viewport: page.viewportSize() };
      } else if (method === 'POST' && path === '/tabs') {
        const tabs = [];
        for (const [pid, page] of pagesById.entries()) {
          tabs.push({
            pageId: pid,
            active: pid === activePageId,
            url: page.url(),
            title: await page.title().catch(() => ''),
            consoleErrorCount: (consoleErrorsByPage.get(pid) ?? []).length,
          });
        }
        out = { tabs };
      } else if (method === 'POST' && path === '/toggle') {
        const { pageId, page } = resolvePage(body.page);
        await togglePage(page);
        out = await inspectPage(pageId, page);
      } else if (method === 'POST' && path === '/click-target') {
        const { pageId, page } = resolvePage(body.page);
        await page.bringToFront();
        const selector = String(body.selector ?? '');
        if (!selector) throw new Error('--selector is required.');
        const clickOpts = {};
        if (body.x !== undefined && body.y !== undefined) {
          clickOpts.position = { x: Number(body.x), y: Number(body.y) };
        }
        if (body.alt) clickOpts.modifiers = ['Alt'];
        const locator = page.locator(selector);
        if (body.tap) await tapPage(page, locator, clickOpts.position);
        else await locator.click(clickOpts);
        await page.waitForTimeout(100);
        out = await inspectPage(pageId, page);
      } else if (method === 'POST' && path === '/click') {
        const { pageId, page } = resolvePage(body.page);
        await page.bringToFront();
        const role = String(body.role ?? '');
        const name = String(body.name ?? '');
        const exact = Boolean(body.exact);
        if (!role) throw new Error('--role is required.');
        const locator = name ? page.getByRole(role, { name, exact }) : page.getByRole(role);
        const click = () => body.tap ? tapPage(page, locator) : locator.click();
        let newPage = null;
        let confirmation;
        if (body.waitNewTab) {
          const [opened] = await Promise.all([
            context.waitForEvent('page', { timeout: 10_000 }),
            click(),
          ]);
          await opened.waitForLoadState('domcontentloaded');
          newPage = opened;
        } else if (body.confirm === 'accept' || body.confirm === 'dismiss') {
          const handled = page.waitForEvent('dialog', { timeout: 5_000 }).then(async (dialog) => {
            confirmation = dialog.message();
            if (body.confirm === 'accept') await dialog.accept();
            else await dialog.dismiss();
          });
          await Promise.all([handled, click()]);
          await page.waitForTimeout(150);
        } else {
          await click();
          await page.waitForTimeout(150);
        }
        const state = await inspectPage(pageId, page);
        out = newPage
          ? {
              ...state,
              newPageId: idByPage.get(newPage) ?? registerPage(newPage),
              newPageUrl: newPage.url(),
              newPageTitle: await newPage.title().catch(() => ''),
            }
          : { ...state, confirmation };
      } else if (method === 'POST' && path === '/click-concurrent') {
        const pageIds = Array.isArray(body.pages) ? body.pages : [];
        if (pageIds.length < 2) throw new Error('--pages requires at least two comma-separated page IDs.');
        const role = String(body.role ?? 'button');
        const name = String(body.name ?? 'Save');
        const exact = Boolean(body.exact);
        const resolved = pageIds.map((pid) => resolvePage(pid));
        await Promise.all(
          resolved.map(({ page }) => page.getByRole(role, { name, exact }).click()),
        );
        await sleep(250);
        const results = {};
        for (const { pageId, page } of resolved) {
          results[pageId] = await inspectPage(pageId, page);
        }
        out = { results };
      } else if (method === 'POST' && path === '/select') {
        const { pageId, page } = resolvePage(body.page);
        await page.bringToFront();
        const role = String(body.role ?? 'combobox');
        const name = body.name ? String(body.name) : undefined;
        const exact = Boolean(body.exact);
        const locator = name ? page.getByRole(role, { name, exact }) : page.getByRole(role);
        if (body.label !== undefined) {
          await locator.selectOption({ label: String(body.label) });
        } else if (body.value !== undefined) {
          await locator.selectOption(String(body.value));
        } else {
          throw new Error('--label or --value is required.');
        }
        await page.waitForTimeout(150);
        out = await inspectPage(pageId, page);
      } else if (method === 'POST' && path === '/fill') {
        const { pageId, page } = resolvePage(body.page);
        await page.bringToFront();
        const role = String(body.role ?? 'textbox');
        const name = body.name ? String(body.name) : undefined;
        const exact = Boolean(body.exact);
        const value = String(body.value ?? '');
        const mode = String(body.mode ?? 'fill');
        const locator = name ? page.getByRole(role, { name, exact }) : page.getByRole(role);
        if (mode === 'type') {
          await locator.click();
          await locator.pressSequentially(value);
        } else {
          await locator.fill(value);
        }
        await page.waitForTimeout(80);
        out = await inspectPage(pageId, page);
      } else if (method === 'POST' && path === '/press') {
        const { pageId, page } = resolvePage(body.page);
        await page.bringToFront();
        const key = String(body.key ?? '');
        if (!key) throw new Error('--key is required.');
        await page.keyboard.press(key);
        await page.waitForTimeout(100);
        out = await inspectPage(pageId, page);
      } else if (method === 'POST' && path === '/reload') {
        const { pageId, page } = resolvePage(body.page);
        await page.bringToFront();
        await page.reload({ waitUntil: 'load' });
        await page.waitForTimeout(100);
        out = await inspectPage(pageId, page);
      } else if (method === 'POST' && path === '/scroll') {
        const { pageId, page } = resolvePage(body.page);
        await page.bringToFront();
        const dx = Number(body.dx ?? 0);
        const dy = Number(body.dy ?? 0);
        await page.mouse.wheel(dx, dy);
        await page.waitForTimeout(200);
        out = await inspectPage(pageId, page);
      } else if (method === 'POST' && path === '/viewport') {
        const { pageId, page } = resolvePage(body.page);
        const width = Number(body.width);
        const height = Number(body.height);
        if (!Number.isFinite(width) || !Number.isFinite(height)) throw new Error('--width and --height are required.');
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(200);
        out = await inspectPage(pageId, page);
      } else if (method === 'POST' && path === '/inspect') {
        const { pageId, page } = resolvePage(body.page);
        out = await inspectPage(pageId, page);
      } else if (method === 'POST' && path === '/storage') {
        const activeWorker = context.serviceWorkers()[0] ?? worker;
        const raw = await activeWorker.evaluate(() => chrome.storage.local.get(null));
        const commentPrefix = 'site-comments:comment:';
        const shotPrefix = 'site-comments:shot:';
        const counterPrefix = 'site-comments:site-next:';
        const collectionPrefix = 'site-comments:collection:';
        const collectionCounterPrefix = 'site-comments:collection-next:';
        const activeCollectionKey = 'site-comments:active-collection';
        const keys = Object.keys(raw);
        const shotKeySet = new Set(keys.filter((k) => k.startsWith(shotPrefix)));
        const comments = keys
          .filter((k) => k.startsWith(commentPrefix))
          .map((k) => {
            const item = raw[k];
            return { ...item, hasScreenshot: shotKeySet.has(shotPrefix + item.id) };
          })
          .sort((a, b) => a.number - b.number || String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));
        const collections = keys
          .filter((k) => k.startsWith(collectionPrefix))
          .map((k) => raw[k])
          .sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')) || String(a.name ?? '').localeCompare(String(b.name ?? '')));
        out = {
          activeCollectionId: typeof raw[activeCollectionKey] === 'string' ? raw[activeCollectionKey] : null,
          collections,
          collectionCounters: keys.filter((key) => key.startsWith(collectionCounterPrefix)).sort().map((key) => ({
            collectionId: key.slice(collectionCounterPrefix.length),
            nextNumber: raw[key],
          })),
          siteCounters: keys.filter((key) => key.startsWith(counterPrefix)).sort().map((key) => ({
            site: key.slice(counterPrefix.length),
            nextNumber: raw[key],
          })),
          commentCount: comments.length,
          comments,
          screenshotKeys: [...shotKeySet].sort(),
          rawKeyCount: keys.length,
        };
      } else if (method === 'POST' && path === '/console') {
        let errors;
        if (body.page) {
          const { pageId } = resolvePage(body.page);
          errors = [...(consoleErrorsByPage.get(pageId) ?? [])];
          if (body.clear) consoleErrorsByPage.set(pageId, []);
        } else {
          errors = [...consoleErrorsByPage.values()].flat();
          if (body.clear) {
            for (const key of consoleErrorsByPage.keys()) consoleErrorsByPage.set(key, []);
          }
        }
        out = { runId, pageId: body.page ?? 'all', errorCount: errors.length, errors };
      } else if (method === 'POST' && path === '/screenshot') {
        const { pageId, page } = resolvePage(body.page);
        const filename = requirePlainFilename(body.name);
        const outPath = join(evidenceDir, filename);
        if (!isInside(evidenceDir, outPath)) throw new Error('Invalid evidence path.');
        await page.bringToFront();
        if (body.phoneViewport) {
          if (body.fullPage) throw new Error('--phone-viewport captures the current viewport only.');
          const clip = await page.evaluate(() => {
            const { pageLeft, pageTop, width, height, scale } = visualViewport;
            return { x: pageLeft, y: pageTop, width, height, scale };
          });
          const activeWorker = context.serviceWorkers()[0] ?? worker;
          const { data } = await activeWorker.evaluate(async ({ url, clip }) => {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tab?.id === undefined || tab.url !== url) throw new Error('The requested phone tab is not active.');
            return chrome.debugger.sendCommand({ tabId: tab.id }, 'Page.captureScreenshot', {
              format: 'png', fromSurface: true, captureBeyondViewport: true, clip,
            });
          }, { url: page.url(), clip });
          await writeFile(outPath, Buffer.from(data, 'base64'));
        } else {
          await page.screenshot({ path: outPath, fullPage: Boolean(body.fullPage) });
        }
        out = { pageId, path: outPath, viewport: page.viewportSize(), url: page.url() };
      } else if (method === 'POST' && path === '/aria') {
        const { pageId, page } = resolvePage(body.page);
        const filename = requirePlainFilename(body.name);
        const outPath = join(evidenceDir, filename);
        if (!isInside(evidenceDir, outPath)) throw new Error('Invalid evidence path.');
        const rootSnap = await page.locator(':root').ariaSnapshot();
        const header = `# Site Comments ARIA Snapshot\n# pageId: ${pageId}\n# url: ${page.url()}\n# title: ${await page.title()}\n\n`;
        await writeFile(outPath, header + rootSnap + '\n', 'utf8');
        out = { pageId, path: outPath, url: page.url(), lineCount: rootSnap.split('\n').length };
      } else if (method === 'POST' && path === '/save-video') {
        const { pageId, page } = resolvePage(body.page);
        const filename = requirePlainFilename(body.name);
        const outPath = join(evidenceDir, filename);
        if (!isInside(evidenceDir, outPath)) throw new Error('Invalid evidence path.');
        const video = page.video();
        if (!video) throw new Error('Video recording is not active for this page.');
        // Close the page so Playwright flushes the WebM file cleanly, then saveAs into evidenceDir.
        await page.close();
        await video.saveAs(outPath);
        out = { pageId, closedPage: true, path: outPath };
      } else if (method === 'POST' && path === '/reload-extension') {
        const oldWorker = context.serviceWorkers()[0] ?? worker;
        await oldWorker.evaluate(() => chrome.runtime.reload()).catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          if (!/Execution context was destroyed|Target page, context or browser has been closed/.test(msg)) {
            throw err;
          }
        });
        const inspectTarget = body.page ? resolvePage(body.page) : (activePageId ? resolvePage(activePageId) : null);
        // Wait up to 3s for the content script's 1s context check to remove the stale overlay.
        const deadline = Date.now() + 3_000;
        if (inspectTarget) {
          while (Date.now() < deadline) {
            const count = await inspectTarget.page.locator('[data-site-comments]').count().catch(() => 0);
            if (count === 0) break;
            await sleep(150);
          }
        } else {
          await sleep(1_500);
        }
        const activeWorker = context.serviceWorkers()[0] ?? null;
        if (activeWorker) worker = activeWorker;
        out = {
          reloaded: true,
          workerActive: Boolean(activeWorker),
          workerUrl: activeWorker?.url() ?? null,
          pageState: inspectTarget ? await inspectPage(inspectTarget.pageId, inspectTarget.page) : null,
        };
      } else if (method === 'POST' && path === '/host-mutation') {
        // Simulates external host-website DOM changes (never touches extension internals).
        const { pageId, page } = resolvePage(body.page);
        const action = String(body.action ?? '');
        let detail = '';
        if (action === 'hide-tab') {
          await page.evaluate(() => {
            const el = document.getElementById('part');
            if (!el) throw new Error('#part not found');
            el.hidden = true;
          });
          detail = 'Set #part.hidden = true';
        } else if (action === 'show-tab') {
          await page.evaluate(() => {
            const el = document.getElementById('part');
            if (!el) throw new Error('#part not found');
            el.hidden = false;
          });
          detail = 'Set #part.hidden = false';
        } else if (action === 'remove-inside') {
          await page.evaluate(() => {
            const el = document.getElementById('inside');
            if (!el) throw new Error('#inside not found');
            el.remove();
          });
          detail = 'Removed #inside from DOM';
        } else if (action === 'replace-heading') {
          await page.evaluate(() => {
            const el = document.getElementById('heading');
            if (!el) throw new Error('#heading not found');
            const replacement = el.cloneNode(true);
            replacement.style.marginLeft = '120px';
            el.replaceWith(replacement);
          });
          detail = 'Replaced #heading with shifted clone (marginLeft=120px)';
        } else if (action === 'rename-heading') {
          await page.evaluate(() => {
            const el = document.getElementById('heading');
            if (!el) throw new Error('#heading not found');
            el.textContent = 'Updated heading';
            el.style.marginLeft = '120px';
          });
          detail = 'Renamed #heading text and shifted marginLeft=120px';
        } else if (action === 'add-siblings') {
          await page.evaluate(() => {
            document.body.insertAdjacentHTML('beforeend', `
              <ol id="siblings">
                <li style="height: 44px">First</li>
                <li style="height: 44px">Target</li>
                <li style="height: 44px; margin-left: 100px">Third</li>
              </ol>`);
          });
          detail = 'Appended #siblings list';
        } else if (action === 'remove-second-sibling') {
          await page.evaluate(() => {
            const el = document.querySelector('#siblings > li:nth-of-type(2)');
            if (!el) throw new Error('#siblings > li:nth-of-type(2) not found');
            el.remove();
          });
          detail = 'Removed #siblings > li:nth-of-type(2)';
        } else if (action === 'add-slash-listener') {
          await page.evaluate(() => {
            for (const type of ['keydown', 'keypress', 'keyup']) {
              window.addEventListener(type, (event) => {
                if (event.key === '/') document.body.dataset.shortcutFired = 'true';
              }, { capture: true });
            }
          });
          detail = 'Registered host window capture listener for "/" key';
        } else if (action === 'read-shortcut-fired') {
          const val = await page.locator('body').getAttribute('data-shortcut-fired');
          detail = val === null ? 'null' : val;
        } else {
          throw new Error(`Unknown host-mutation action "${action}".`);
        }
        await page.waitForTimeout(150);
        const state = await inspectPage(pageId, page);
        out = { action, detail, ...state };
      } else {
        res.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: `Unknown endpoint ${method} ${path}` }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(out));
    } catch (error) {
      res.writeHead(400, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({ error: error instanceof Error ? error.message : String(error) }),
      );
    }
  });

  await new Promise((resolvePromise, rejectPromise) => {
    controlServer.once('error', rejectPromise);
    controlServer.listen(0, '127.0.0.1', resolvePromise);
  });
  const controlAddr = controlServer.address();
  const controlPort = typeof controlAddr === 'object' && controlAddr ? controlAddr.port : 0;
  const controlUrl = `http://127.0.0.1:${controlPort}`;

  const browserPids = findPidsMatchingSubstring(profileDir).map((p) => p.pid);

  const state = {
    runId,
    runDir,
    evidenceDir,
    distDir,
    profileDir,
    videosDir,
    logFile,
    token,
    daemonPid: process.pid,
    browserPids,
    fixturePort,
    fixtureUrl,
    controlPort,
    controlUrl,
    extensionId,
    gitHead,
    sourceFingerprint,
    allowExternal,
    startedAt: new Date().toISOString(),
  };

  await writeFile(stateFilePath(runDir), JSON.stringify(state, null, 2) + '\n', 'utf8');

  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

// ---------- DOCTOR ----------

async function cmdDoctor(flags) {
  const state = await readState(flags);
  const checks = {
    runId: state.runId,
    runDir: state.runDir,
    evidenceDir: state.evidenceDir,
    daemonPid: state.daemonPid,
    daemonAlive: false,
    daemonCommandMatches: false,
    controlHealthy: false,
    extensionWorkerReady: false,
    fixtureServerHealthy: false,
    buildFresh: false,
    launchFingerprint: state.sourceFingerprint,
    currentFingerprint: null,
    openPages: [],
    totalConsoleErrors: null,
    errors: [],
  };

  checks.daemonAlive = isPidAlive(state.daemonPid);
  if (!checks.daemonAlive) {
    checks.errors.push(`Daemon PID ${state.daemonPid} is not running.`);
  } else {
    const cmd = getProcessCommand(state.daemonPid);
    checks.daemonCommandMatches = Boolean(cmd && cmd.includes(state.runDir));
    if (!checks.daemonCommandMatches) {
      checks.errors.push(`Daemon PID ${state.daemonPid} command line does not match ${state.runDir}.`);
    }
  }

  try {
    const res = await httpJson(`${state.controlUrl}/health`, { token: state.token });
    checks.controlHealthy = res.ok && res.json?.ok === true && res.json?.runId === state.runId;
    checks.extensionWorkerReady = Boolean(res.json?.hasToggle && res.json?.extensionId === state.extensionId);
    checks.openPages = res.json?.openPages ?? [];
    checks.totalConsoleErrors = res.json?.totalConsoleErrors ?? 0;
    if (!checks.controlHealthy) checks.errors.push('Control server health check failed.');
    if (!checks.extensionWorkerReady) checks.errors.push('Extension service worker or toggle shim is not ready.');
  } catch (err) {
    checks.errors.push(`Control server unreachable: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const resp = await fetch(`${state.fixtureUrl}/review.html`, { headers: { 'User-Agent': USER_AGENT } });
    checks.fixtureServerHealthy = resp.status === 200;
    if (!checks.fixtureServerHealthy) checks.errors.push(`Fixture server returned HTTP ${resp.status}.`);
  } catch (err) {
    checks.errors.push(`Fixture server unreachable: ${err instanceof Error ? err.message : String(err)}`);
  }

  const current = await computeSourceFingerprint();
  checks.currentFingerprint = current.fingerprint;
  checks.buildFresh = current.fingerprint === state.sourceFingerprint;
  if (!checks.buildFresh) {
    checks.errors.push(
      `STALE_BUILD: checkout source fingerprint (${current.fingerprint}) differs from launched build (${state.sourceFingerprint}). Clean up and launch a fresh run.`,
    );
  }

  const healthy = checks.errors.length === 0;
  process.stdout.write(JSON.stringify({ status: healthy ? 'HEALTHY' : 'UNHEALTHY', ...checks }, null, 2) + '\n');
  if (!healthy) process.exit(1);
}

// ---------- CLEANUP ----------

async function cmdCleanup(flags) {
  const runId = requireRunId(flags);
  const runDir = resolveRunDir(flags, runId);
  const evidenceDir = join(EVIDENCE_PARENT, runId);
  const file = stateFilePath(runDir);
  const report = {
    runId,
    runDir,
    evidenceDir,
    stoppedDaemonPid: null,
    stoppedBrowserPids: [],
    removedScratchDir: false,
    evidencePreserved: false,
    evidenceFiles: [],
  };

  let state = null;
  if (existsSync(file)) {
    state = JSON.parse(await readFile(file, 'utf8'));
  }

  if (state) {
    // 1. Polite shutdown via authenticated HTTP endpoint first.
    if (state.controlUrl && state.token) {
      await httpJson(`${state.controlUrl}/shutdown`, { method: 'POST', token: state.token }).catch(() => {});
    }

    // 2. Wait up to 5 seconds for daemon to exit cleanly.
    const deadline = Date.now() + 5_000;
    while (state.daemonPid && isPidAlive(state.daemonPid) && Date.now() < deadline) {
      await sleep(200);
    }

    // 3. If daemon still alive, verify its command line names runDir before SIGTERM/SIGKILL.
    if (state.daemonPid && isPidAlive(state.daemonPid)) {
      const cmd = getProcessCommand(state.daemonPid);
      if (cmd && cmd.includes(state.runDir)) {
        try { process.kill(state.daemonPid, 'SIGTERM'); } catch {}
        await sleep(2_000);
        if (isPidAlive(state.daemonPid)) {
          const cmd2 = getProcessCommand(state.daemonPid);
          if (cmd2 && cmd2.includes(state.runDir)) {
            try { process.kill(state.daemonPid, 'SIGKILL'); } catch {}
          }
        }
        report.stoppedDaemonPid = state.daemonPid;
      }
    } else if (state.daemonPid) {
      report.stoppedDaemonPid = state.daemonPid;
    }

    // 4. Only force-stop browser processes whose command line explicitly names this run's profileDir.
    const lingering = findPidsMatchingSubstring(state.profileDir);
    if (lingering.length > 0) {
      for (const proc of lingering) {
        try { process.kill(proc.pid, 'SIGTERM'); } catch {}
      }
      await sleep(2_000);
      for (const proc of findPidsMatchingSubstring(state.profileDir)) {
        try { process.kill(proc.pid, 'SIGKILL'); } catch {}
        report.stoppedBrowserPids.push(proc.pid);
      }
    }
  }

  // 5. Remove scratch dir only; never remove evidenceDir.
  if (existsSync(runDir)) {
    await rm(runDir, { recursive: true, force: true });
    report.removedScratchDir = !existsSync(runDir);
  }

  // 6. Verify evidence directory still exists and list its files.
  if (existsSync(evidenceDir)) {
    report.evidencePreserved = true;
    const entries = await readdir(evidenceDir);
    entries.sort();
    report.evidenceFiles = entries.map((name) => join(evidenceDir, name));
  }

  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}

// ---------- COMPARE & GIT DIFF ----------

async function cmdCompare(flags) {
  if (flags['file-a'] && flags['file-b']) {
    const a = await readFile(resolve(String(flags['file-a'])), 'utf8');
    const b = await readFile(resolve(String(flags['file-b'])), 'utf8');
    if (a === b) {
      process.stdout.write(`MATCH\n`);
      return;
    }
    process.stdout.write(`DIFFERENT\n`);
    process.exit(1);
  }

  if (flags.file && flags.field && flags.expected !== undefined) {
    const raw = await readFile(resolve(String(flags.file)), 'utf8');
    const parsed = JSON.parse(raw);
    const { found, value } = resolveJsonPath(parsed, String(flags.field));
    if (!found) {
      process.stdout.write(`DIFFERENT: field "${flags.field}" not found\n`);
      process.exit(1);
    }
    const actualStr = typeof value === 'string' ? value : JSON.stringify(value);
    const expectedStr = String(flags.expected);
    if (actualStr === expectedStr) {
      process.stdout.write(`MATCH: ${flags.field} === ${expectedStr}\n`);
      return;
    }
    process.stdout.write(`DIFFERENT: ${flags.field} is ${actualStr}, expected ${expectedStr}\n`);
    process.exit(1);
  }

  die('Usage: compare --file-a <p1> --file-b <p2> OR compare --file <json> --field <path> --expected <val>');
}

async function cmdGitDiff(flags) {
  const runId = requireRunId(flags);
  const name = requirePlainFilename(flags.name);
  const evidenceDir = join(EVIDENCE_PARENT, runId);
  if (!existsSync(evidenceDir)) {
    die(`Evidence folder does not exist: ${evidenceDir}`);
  }
  const outPath = join(evidenceDir, name);
  if (!isInside(evidenceDir, outPath)) die('Invalid evidence path.');

  const { stdout } = await execFileAsync('git', ['diff', '--no-ext-diff', '--no-textconv'], {
    cwd: REPO_ROOT,
    maxBuffer: 20 * 1024 * 1024,
  });
  await writeFile(outPath, stdout, 'utf8');
  const status = stdout.length === 0 ? 'CLEAN' : 'DIRTY';
  process.stdout.write(JSON.stringify({ status, bytes: Buffer.byteLength(stdout, 'utf8'), path: outPath }, null, 2) + '\n');
}

// ---------- SAVE EVIDENCE HELPERS ----------

async function saveJsonEvidence(state, name, payload) {
  const filename = requirePlainFilename(name);
  const outPath = join(state.evidenceDir, filename);
  if (!isInside(state.evidenceDir, outPath)) die('Invalid evidence path.');
  await writeFile(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return outPath;
}

// ---------- DISPATCH ----------

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));

  switch (command) {
    case 'preflight':
      await cmdPreflight();
      return;
    case 'launch':
      await cmdLaunch(flags);
      return;
    case '_daemon':
      await cmdDaemon(flags);
      return;
    case 'doctor':
      await cmdDoctor(flags);
      return;
    case 'cleanup':
      await cmdCleanup(flags);
      return;
    case 'compare':
      await cmdCompare(flags);
      return;
    case 'git-diff':
      await cmdGitDiff(flags);
      return;
    case 'open': {
      const { data } = await callDaemon(flags, '/open', {
        path: flags.path,
        url: flags.url,
        restrictedPage: Boolean(flags['restricted-page']),
        page: flags.page,
        pageName: flags['page-name'],
        width: flags.width ? Number(flags.width) : undefined,
        height: flags.height ? Number(flags.height) : undefined,
      });
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      return;
    }
    case 'tabs': {
      const { data } = await callDaemon(flags, '/tabs', {});
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      return;
    }
    case 'toggle': {
      const { data } = await callDaemon(flags, '/toggle', { page: flags.page });
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      return;
    }
    case 'click-target': {
      const { data } = await callDaemon(flags, '/click-target', {
        page: flags.page,
        selector: flags.selector,
        x: flags.x !== undefined ? Number(flags.x) : undefined,
        y: flags.y !== undefined ? Number(flags.y) : undefined,
        alt: Boolean(flags.alt),
        tap: Boolean(flags.tap),
      });
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      return;
    }
    case 'click': {
      const { data } = await callDaemon(flags, '/click', {
        page: flags.page,
        role: flags.role,
        name: flags.name,
        exact: Boolean(flags.exact),
        waitNewTab: Boolean(flags['wait-new-tab']),
        tap: Boolean(flags.tap),
        confirm: flags.confirm,
      });
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      return;
    }
    case 'click-concurrent': {
      const pages = typeof flags.pages === 'string' ? flags.pages.split(',').map((s) => s.trim()).filter(Boolean) : [];
      const { data } = await callDaemon(flags, '/click-concurrent', {
        pages,
        role: flags.role ?? 'button',
        name: flags.name ?? 'Save',
        exact: Boolean(flags.exact),
      });
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      return;
    }
    case 'select': {
      const { data } = await callDaemon(flags, '/select', {
        page: flags.page,
        role: flags.role ?? 'combobox',
        name: flags.name,
        exact: Boolean(flags.exact),
        label: flags.label,
        value: flags.value,
      });
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      return;
    }
    case 'fill': {
      const { data } = await callDaemon(flags, '/fill', {
        page: flags.page,
        role: flags.role ?? 'textbox',
        name: flags.name,
        exact: Boolean(flags.exact),
        value: flags.value ?? '',
        mode: flags.mode ?? 'fill',
      });
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      return;
    }
    case 'press': {
      const { data } = await callDaemon(flags, '/press', { page: flags.page, key: flags.key });
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      return;
    }
    case 'reload': {
      const { data } = await callDaemon(flags, '/reload', { page: flags.page });
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      return;
    }
    case 'scroll': {
      const { data } = await callDaemon(flags, '/scroll', {
        page: flags.page,
        dx: Number(flags.dx ?? 0),
        dy: Number(flags.dy ?? 0),
      });
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      return;
    }
    case 'viewport': {
      const { data } = await callDaemon(flags, '/viewport', {
        page: flags.page,
        width: Number(flags.width),
        height: Number(flags.height),
      });
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      return;
    }
    case 'inspect': {
      const { state, data } = await callDaemon(flags, '/inspect', { page: flags.page });
      if (flags.name) {
        const savedPath = await saveJsonEvidence(state, flags.name, data);
        process.stdout.write(JSON.stringify({ savedPath, ...data }, null, 2) + '\n');
      } else {
        process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      }
      return;
    }
    case 'storage': {
      const { state, data } = await callDaemon(flags, '/storage', {});
      if (flags.name) {
        const savedPath = await saveJsonEvidence(state, flags.name, data);
        process.stdout.write(JSON.stringify({ savedPath, ...data }, null, 2) + '\n');
      } else {
        process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      }
      return;
    }
    case 'save-console': {
      const { state, data } = await callDaemon(flags, '/console', {
        page: flags.page,
        clear: Boolean(flags.clear),
      });
      const savedPath = await saveJsonEvidence(state, flags.name, data);
      process.stdout.write(JSON.stringify({ savedPath, ...data }, null, 2) + '\n');
      if (flags['assert-zero'] && data.errorCount > 0) {
        die(`Expected zero browser console errors, found ${data.errorCount}. See ${savedPath}`);
      }
      return;
    }
    case 'screenshot': {
      const { data } = await callDaemon(flags, '/screenshot', {
        page: flags.page,
        name: flags.name,
        fullPage: Boolean(flags['full-page']),
        phoneViewport: Boolean(flags['phone-viewport']),
      });
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      return;
    }
    case 'aria': {
      const { data } = await callDaemon(flags, '/aria', {
        page: flags.page,
        name: flags.name,
      });
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      return;
    }
    case 'save-video': {
      const { data } = await callDaemon(flags, '/save-video', {
        page: flags.page,
        name: flags.name,
      });
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      return;
    }
    case 'reload-extension': {
      const { data } = await callDaemon(flags, '/reload-extension', { page: flags.page });
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      return;
    }
    case 'host-mutation': {
      const { data } = await callDaemon(flags, '/host-mutation', {
        page: flags.page,
        action: flags.action,
      });
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
      return;
    }
    default: {
      process.stdout.write(
        [
          'verify-site-comments.mjs — isolated verification harness for Site Comments',
          '',
          'Commands:',
          '  preflight',
          '  launch --run-id <id> [--allow-external] [--native-viewport]',
          '  doctor --run-id <id>',
          '  open --run-id <id> --path </review.html|/another.html> [--page-name <name>] [--width <w> --height <h>]',
          '  tabs --run-id <id>',
          '  toggle --run-id <id> [--page <id>]',
          '  click-target --run-id <id> --selector <css> [--x <n> --y <n>] [--alt] [--tap] [--page <id>]',
          '  click --run-id <id> --role <role> --name <name> [--exact] [--wait-new-tab] [--page <id>]',
          '  click-concurrent --run-id <id> --pages <id1,id2> --role button --name Save --exact',
          '  select --run-id <id> --role combobox --name <name> [--exact] (--label <text> | --value <val>) [--page <id>]',
          '  fill --run-id <id> --role textbox --name <name> --value <text> [--exact] [--mode fill|type] [--page <id>]',
          '  press --run-id <id> --key <key> [--page <id>]',
          '  reload --run-id <id> [--page <id>]',
          '  scroll --run-id <id> --dx <n> --dy <n> [--page <id>]',
          '  viewport --run-id <id> --width <w> --height <h> [--page <id>]',
          '  inspect --run-id <id> [--page <id>] [--name <file.json>]',
          '  storage --run-id <id> [--name <file.json>]',
          '  screenshot --run-id <id> --name <file.png> [--page <id>] [--full-page] [--phone-viewport]',
          '  aria --run-id <id> --name <file.txt> [--page <id>]',
          '  save-console --run-id <id> --name <file.json> [--page <id>] [--assert-zero] [--clear]',
          '  save-video --run-id <id> --name <file.webm> [--page <id>]',
          '  reload-extension --run-id <id> [--page <id>]',
          '  host-mutation --run-id <id> --action <name> [--page <id>]',
          '  git-diff --run-id <id> --name <file.diff>',
          '  compare --file-a <p1> --file-b <p2> | --file <json> --field <path> --expected <val>',
          '  cleanup --run-id <id>',
          '',
        ].join('\n'),
      );
    }
  }
}

main().catch((error) => {
  die(error instanceof Error ? error.stack || error.message : String(error));
});
