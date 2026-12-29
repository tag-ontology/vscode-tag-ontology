import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { downloadAndUnzipVSCode, runTests } from '@vscode/test-electron';

const root = fileURLToPath(new URL('..', import.meta.url));
// A temporary HOME keeps the developer's ~/.tow/config.json (a connected vault) out of the result.
const tempHome = mkdtempSync(join(tmpdir(), 'tow-home-'));

/** Only the download is tried again: a failing test must fail the run. */
async function downloadVSCode(tries = 4) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await downloadAndUnzipVSCode(process.env.VSCODE_VERSION ?? 'stable');
    } catch (error) {
      if (attempt === tries) throw error;
      console.warn(`Downloading VS Code failed (${error.code ?? error.message}), trying again`);
      await sleep(5000 * attempt);
    }
  }
}

try {
  await runTests({
    vscodeExecutablePath: await downloadVSCode(),
    extensionDevelopmentPath: root,
    extensionTestsPath: join(root, 'dist/test/smoke.cjs'),
    launchArgs: [
      join(root, 'tests/fixtures/smoke-project'),
      '--disable-extensions',
      // A short path: VS Code keeps a socket there, whose name has a limit of 103 characters.
      `--user-data-dir=${join(tempHome, 'data')}`,
      // On macOS, the temporary HOME has no keychain; pass Chromium's mock-keychain switch without leaking platform flags to Linux CI.
      ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
    ],
    extensionTestsEnv: { HOME: tempHome, USERPROFILE: tempHome, TOW_VAULT: join(root, 'tests/fixtures/smoke-vault') },
  });
} finally {
  rmSync(tempHome, { recursive: true, force: true, maxRetries: 5 });
}
