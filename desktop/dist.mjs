// Packages the desktop app with electron-builder (build.mjs and stage-server.mjs run first). A macOS
// build that will not be signed with the Developer ID is packaged under an ID and name of its own:
// see src/local-build.ts. Arguments are passed on to electron-builder (the release passes
// `--publish never`).
import { execFileSync, spawnSync } from 'node:child_process';
import { fetchAll } from './cua-driver.mjs';
import { localBuildArgs, LOCAL_APP_ID, LOCAL_PRODUCT_NAME } from './src/local-build.ts';

const local = localBuildArgs({
  platform: process.platform,
  env: process.env,
  identities: () => {
    try {
      return execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
    } catch {
      return '';
    }
  },
});
if (local.length > 0) {
  console.log(
    `No Developer ID to sign with: packaged as "${LOCAL_PRODUCT_NAME}" (${LOCAL_APP_ID}), so macOS keeps its permissions apart from the installed app's.`,
  );
}

// A Linux build ships the cua-driver with the helper that drives it (checked by SHA-256).
if (process.platform === 'linux' || process.argv.includes('--linux')) await fetchAll();

const r = spawnSync(
  'electron-builder',
  ['--config', 'electron-builder.yml', ...local, ...process.argv.slice(2)],
  {
    stdio: 'inherit',
    // The command is a .cmd file on Windows, which only a shell runs.
    shell: process.platform === 'win32',
  },
);
process.exit(r.status ?? 1);
