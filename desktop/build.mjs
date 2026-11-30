// Bundles the Electron main process and preload script into dist/.
import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  // ws (under socket.io-client) loads these optional speedups only if present. node-datachannel
  // loads a native build, so it stays in node_modules (unpacked from the asar archive when packaged).
  external: ['electron', 'bufferutil', 'utf-8-validate', 'node-datachannel'],
  sourcemap: true,
};
await build({ ...common, entryPoints: ['src/main.ts'], outfile: 'dist/main.cjs' });
// The entry turns on the compile cache, then loads main.cjs as a file of its own (not bundled in).
await build({
  ...common,
  entryPoints: ['src/boot.ts'],
  outfile: 'dist/boot.cjs',
  external: [...common.external, './main.cjs'],
});
await build({ ...common, entryPoints: ['src/preload.ts'], outfile: 'dist/preload.cjs' });
// The bridge of the page of the account's servers (see src/bots-page.ts).
await build({ ...common, entryPoints: ['src/preload-bots.ts'], outfile: 'dist/preload-bots.cjs' });
// The strip at the top of the screen's own bridge.
await build({ ...common, entryPoints: ['src/preload-island.ts'], outfile: 'dist/preload-island.cjs' });
// Runs before each page of a bot's browser in this app (see src/bot-browser/).
await build({ ...common, entryPoints: ['src/bot-browser/page-preload.ts'], outfile: 'dist/bot-page.cjs' });

// On macOS, the small helper that moves the mouse and types for a bot allowed to use this Mac.
// Swift ships with Xcode's command-line tools; without them the app builds anyway and the feature
// is not offered.
if (process.platform === 'darwin') {
  const { execFileSync } = await import('node:child_process');
  try {
    execFileSync('swiftc', ['-O', 'native/person-computer.swift', '-o', 'dist/person-computer'], {
      stdio: 'inherit',
    });
  } catch (err) {
    console.warn(`The person-computer helper was not built: ${err.message}`);
  }
}

// The Linux helper: a Node program that drives the cua-driver, which a Linux build puts next to it
// (see cua-driver.mjs). It is plain JavaScript, so it is built everywhere; only Linux builds ship it.
await build({
  ...common,
  entryPoints: ['src/linux-helper.ts'],
  outfile: 'dist/person-computer-linux.cjs',
  sourcemap: false,
});
