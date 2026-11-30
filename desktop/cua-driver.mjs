// The cua-driver that a Linux build ships next to the helper for "Your own computer" (see
// src/linux-helper.ts, NOTICE). The release is pinned here and checked by SHA-256 before anything of
// it is used; a download that does not match stops the build.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export const CUA_DRIVER_VERSION = '0.69.2';

/**
 * The release assets (tag `cua-driver-rs-v<version>` of github.com/trycua/cua) by the architecture of
 * the Linux build, with the SHA-256 the release page lists for each. A new version is pinned by
 * changing the version and these values together, after checking the release page by hand; a value
 * that is empty stops the build, so no download is ever used unchecked.
 */
export const CUA_DRIVER_ASSETS = {
  x64: {
    name: `cua-driver-rs-${CUA_DRIVER_VERSION}-linux-x86_64-binary.tar.gz`,
    sha256: 'a5230c0e2796fe76cc32e039dcf46ddf83f5fc9f3928312a6781a3692db0e7e2',
  },
  arm64: {
    name: `cua-driver-rs-${CUA_DRIVER_VERSION}-linux-arm64-binary.tar.gz`,
    sha256: 'aa3c4595db5b4ec218a3e2215e84cabcdd86e75b326579546ae1f5a796a01919',
  },
};

const BASE = 'https://github.com/trycua/cua/releases/download';

/** The names the program may have inside the archive, in order of preference. */
const BINARY_NAMES = ['cua-driver', 'cua-driver-rs'];

/** Throws unless `bytes` hash to `expected`; an empty `expected` is a missing pin, not a pass. */
export function verifySha256(bytes, expected, label) {
  if (!/^[0-9a-f]{64}$/.test(expected)) {
    throw new Error(
      `The SHA-256 of ${label} is not filled in (desktop/cua-driver.mjs). Check the release page of ` +
        `cua-driver-rs ${CUA_DRIVER_VERSION} by hand, put the value in, and build again.`,
    );
  }
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== expected) {
    throw new Error(
      `${label} does not match its pinned SHA-256 (got ${actual}, expected ${expected}). Not used.`,
    );
  }
}

/** The first file in `dir` (searching down) named like the driver. */
function findBinary(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findBinary(path);
      if (found) return found;
    } else if (BINARY_NAMES.includes(entry.name) && statSync(path).size > 0) {
      return path;
    }
  }
  return null;
}

/**
 * Puts the driver of `arch` ('x64' or 'arm64') in `out`/cua-driver, with the NOTICE that carries its
 * license. The archive is downloaded to a folder of its own, checked, and only then extracted.
 */
export async function fetchCuaDriver(arch, out) {
  const asset = CUA_DRIVER_ASSETS[arch];
  if (!asset) throw new Error(`No cua-driver for Linux ${arch}.`);
  const url = `${BASE}/cua-driver-rs-v${CUA_DRIVER_VERSION}/${asset.name}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Downloading ${url} failed: ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  verifySha256(bytes, asset.sha256, asset.name);

  const work = mkdtempSync(join(tmpdir(), 'leafbot-cua-'));
  try {
    const archive = join(work, asset.name);
    writeFileSync(archive, bytes);
    const extracted = join(work, 'out');
    mkdirSync(extracted);
    execFileSync('tar', ['-xzf', archive, '-C', extracted]);
    const binary = findBinary(extracted);
    if (!binary) {
      throw new Error(
        `${asset.name} holds no program named ${BINARY_NAMES.join(' or ')}: check the release's layout and update desktop/cua-driver.mjs.`,
      );
    }
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    copyFileSync(binary, join(out, 'cua-driver'));
    chmodSync(join(out, 'cua-driver'), 0o755);
    const notice = join(here, '..', 'NOTICE');
    if (existsSync(notice)) copyFileSync(notice, join(out, 'NOTICE'));
    writeFileSync(join(out, 'VERSION'), `${CUA_DRIVER_VERSION}\n${asset.name}\n${asset.sha256}\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Both architectures, into dist/cua-driver/<arch>: electron-builder picks the one it builds by `${arch}`. */
export async function fetchAll() {
  for (const arch of Object.keys(CUA_DRIVER_ASSETS)) {
    await fetchCuaDriver(arch, join(here, 'dist', 'cua-driver', arch));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await fetchAll();
  console.log(`cua-driver ${CUA_DRIVER_VERSION} is in dist/cua-driver.`);
}
