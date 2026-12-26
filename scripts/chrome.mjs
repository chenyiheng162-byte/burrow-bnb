// Finding Chrome for scripts/web-check.mjs. It used to default to the macOS path, so on Linux
// it failed with a bare "headless Chrome did not start" unless CHROME was set, which the README
// never mentioned. CHROME still wins; otherwise common Linux and macOS locations are tried,
// including a Playwright-downloaded Chromium.
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const LINUX_NAMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
const LINUX_PATHS = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'];

export function findChrome({ env = process.env, platform = process.platform, home = homedir(), exists = existsSync, listDir = readdirSync } = {}) {
  if (env.CHROME) return env.CHROME;
  if (platform === 'darwin') return MAC_CHROME;
  for (const dir of (env.PATH ?? '').split(':').filter(Boolean)) {
    for (const name of LINUX_NAMES) if (exists(join(dir, name))) return join(dir, name);
  }
  for (const path of LINUX_PATHS) if (exists(path)) return path;
  // Playwright keeps Chromium under ~/.cache/ms-playwright/chromium-<build>/chrome-linux64/chrome
  try {
    const builds = listDir(join(home, '.cache', 'ms-playwright')).filter((d) => d.startsWith('chromium-')).sort().reverse();
    for (const build of builds) {
      const path = join(home, '.cache', 'ms-playwright', build, 'chrome-linux64', 'chrome');
      if (exists(path)) return path;
    }
  } catch { /* no Playwright cache */ }
  return null;
}

// Chrome refuses to run as root without --no-sandbox (containers, CI sandboxes).
export function chromeArgs(uid = process.getuid?.()) {
  return uid === 0 ? ['--no-sandbox', '--disable-dev-shm-usage'] : [];
}

export function chromeStartError(chrome, stderr = '') {
  const tail = String(stderr).trim().split('\n').slice(-5).join('\n');
  return new Error(
    `headless Chrome did not start (${chrome ?? 'no Chrome found'}). `
    + 'Set CHROME=/path/to/chrome to choose one, for example CHROME=google-chrome.'
    + (tail ? `\nChrome said:\n${tail}` : ''),
  );
}
