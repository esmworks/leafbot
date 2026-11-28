import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { HttpError } from '../util';
import { readCapped } from './read-capped';

/**
 * The public registry of agents that speak the Agent Client Protocol: the protocol project's own
 * list, with how each agent is run (a program per platform, an npm package or a Python package).
 *
 * Everything in it ends up in a file path or a command line, so each field is parsed strictly. An
 * agent whose fields do not pass is left out, the rest of the list stays, and a field this code does
 * not know is ignored.
 */

/** The whole registry is under a hundred kilobytes; far more than this is not the registry. */
export const REGISTRY_MAX_BYTES = 2 * 1024 * 1024;
const MAX_AGENTS = 500;
const ICON_MAX_BYTES = 32 * 1024;
const TIMEOUT_MS = 30_000;
/** How long the kept copy is used without asking the registry again. */
export const REGISTRY_TTL_MS = 6 * 60 * 60 * 1000;

/** An id and a version become folder names, so each is one plain path segment. */
const Id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const Version = z
  .string()
  .regex(/^[0-9][0-9A-Za-z.+_-]{0,63}$/)
  .refine((v) => !v.includes('..'));
const Https = z
  .string()
  .max(2000)
  .refine((u) => {
    try {
      return new URL(u).protocol === 'https:';
    } catch {
      return false;
    }
  });
/** A text the page shows: kept short, and dropped (not the agent) when it is not text. */
const Shown = (max: number) => z.string().max(max).optional().catch(undefined);
const Link = Https.optional().catch(undefined);

const Args = z.array(z.string().max(300)).max(30).default([]);
/** Variables that steer how a program loads or where it looks are not the registry's to set. */
const FORBIDDEN_ENV = /^(PATH|HOME|SHELL|LD_.*|DYLD_.*|NODE_OPTIONS|PYTHON.*|LEAFBOT_.*)$/i;
const Env = z
  .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/), z.string().max(500))
  .refine((e) => Object.keys(e).length <= 30 && !Object.keys(e).some((k) => FORBIDDEN_ENV.test(k)))
  .default({});

/** A relative path inside the unpacked archive: no root, no drive, no `..`. */
const Cmd = z
  .string()
  .min(1)
  .max(300)
  .refine(
    (c) =>
      !c.includes('\0') &&
      !isAbsolute(c) &&
      !/^[A-Za-z]:/.test(c) &&
      !c.split(/[\\/]/).some((seg) => seg === '..'),
  );

const BinaryPlatform = z.object({
  archive: Https,
  cmd: Cmd,
  sha256: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/)
    .transform((h) => h.toLowerCase())
    .optional(),
  args: Args,
  env: Env,
});
export type BinaryPlatform = z.infer<typeof BinaryPlatform>;

/** `name@1.2.3` exactly: no range, tag, URL or path that npm would take for something else. */
const NpmSpec = z
  .string()
  .regex(
    /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/,
  );
/** `name==1.2.3` exactly. */
const PipSpec = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}==[0-9][0-9A-Za-z.+_-]{0,63}$/);

const PackageRun = (spec: z.ZodString) => z.object({ package: spec, args: Args, env: Env });
export type PackageRun = { package: string; args: string[]; env: Record<string, string> };

export interface RegistryAgent {
  id: string;
  name: string;
  version: string;
  description: string;
  license?: string;
  licenseUrl?: string;
  repository?: string;
  website?: string;
  icon?: string;
  binary: Record<string, BinaryPlatform>;
  npx?: PackageRun;
  uvx?: PackageRun;
}

const Head = z.object({
  id: Id,
  name: z.string().trim().min(1).max(100),
  version: Version,
  description: z.string().max(1000).default(''),
  license: Shown(100),
  license_url: Link,
  repository: Link,
  website: Link,
  icon: Link,
  distribution: z.unknown(),
});

/** One agent of the registry in the shape kept here, or null when it does not pass. */
export function parseAgent(raw: unknown): RegistryAgent | null {
  const head = Head.safeParse(raw);
  if (!head.success) return null;
  const h = head.data;
  const dist = (h.distribution && typeof h.distribution === 'object' ? h.distribution : {}) as Record<
    string,
    unknown
  >;
  // A way that does not pass is dropped on its own: the agent may have another that does.
  const binary: Record<string, BinaryPlatform> = {};
  if (dist.binary && typeof dist.binary === 'object') {
    for (const [platform, entry] of Object.entries(dist.binary)) {
      if (!/^[a-z0-9_-]{1,40}$/.test(platform)) continue;
      const ok = BinaryPlatform.safeParse(entry);
      if (ok.success) binary[platform] = ok.data;
    }
  }
  const npx = PackageRun(NpmSpec).safeParse(dist.npx);
  const uvx = PackageRun(PipSpec).safeParse(dist.uvx);
  if (!Object.keys(binary).length && !npx.success && !uvx.success) return null;
  return {
    id: h.id,
    name: h.name,
    version: h.version,
    description: h.description,
    ...(h.license && { license: h.license }),
    ...(h.license_url && { licenseUrl: h.license_url }),
    ...(h.repository && { repository: h.repository }),
    ...(h.website && { website: h.website }),
    ...(h.icon && { icon: h.icon }),
    binary,
    ...(npx.success && { npx: npx.data }),
    ...(uvx.success && { uvx: uvx.data }),
  };
}

/** The agents of a registry file; throws when the file is not a registry at all. */
export function parseRegistry(text: string): RegistryAgent[] {
  if (text.length > REGISTRY_MAX_BYTES) throw new Error('registry too large');
  const raw: unknown = JSON.parse(text);
  const list = raw && typeof raw === 'object' ? (raw as { agents?: unknown }).agents : undefined;
  if (!Array.isArray(list)) throw new Error('registry has no agents');
  const seen = new Set<string>();
  const out: RegistryAgent[] = [];
  for (const item of list.slice(0, MAX_AGENTS)) {
    const a = parseAgent(item);
    // The first of a repeated id stands.
    if (a && !seen.has(a.id)) {
      seen.add(a.id);
      out.push(a);
    }
  }
  return out;
}

/** The registry's name for this computer's platform, `darwin-aarch64` and the like; null for others. */
export function platformKey(platform: string = process.platform, arch: string = process.arch): string | null {
  const os =
    platform === 'darwin'
      ? 'darwin'
      : platform === 'linux'
        ? 'linux'
        : platform === 'win32'
          ? 'windows'
          : null;
  const cpu = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : null;
  return os && cpu ? `${os}-${cpu}` : null;
}

/** How one agent would be put on this computer. */
export type Plan =
  | { how: 'binary'; platform: string; run: BinaryPlatform; needs?: undefined }
  | { how: 'npx'; run: PackageRun; needs?: 'npm' }
  | { how: 'uvx'; run: PackageRun; needs?: 'uv' };

/**
 * The way to put an agent here: its program for this platform first, then its npm package, then its
 * Python package; the first whose tool is present. When none is, the first way with the tool it
 * needs, so the page can say what is missing. Null when the agent has no way for this computer.
 * Packages are offered only off Windows, where their launchers are scripts the engine does not start.
 */
export function planFor(
  agent: RegistryAgent,
  platform: string | null,
  have: { npm: boolean; uv: boolean },
  windows = false,
): Plan | null {
  const ways: Plan[] = [];
  const bin = platform ? agent.binary[platform] : undefined;
  if (platform && bin) ways.push({ how: 'binary', platform, run: bin });
  if (agent.npx && !windows)
    ways.push({ how: 'npx', run: agent.npx, ...(!have.npm && { needs: 'npm' as const }) });
  if (agent.uvx && !windows)
    ways.push({ how: 'uvx', run: agent.uvx, ...(!have.uv && { needs: 'uv' as const }) });
  return ways.find((w) => !w.needs) ?? ways[0] ?? null;
}

/** GETs a URL following redirects by hand, so every address on the way is checked to be HTTPS. */
export async function getHttps(
  url: string,
  fetcher: typeof fetch,
  signal: AbortSignal,
  accept = '*/*',
): Promise<Response> {
  let next = url;
  for (let hops = 0; hops <= 5; hops++) {
    if (new URL(next).protocol !== 'https:') throw new Error('not https');
    const res = await fetcher(next, { redirect: 'manual', signal, headers: { accept } });
    if (res.status >= 300 && res.status < 400) {
      const to = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!to) throw new Error('redirect without a place');
      next = new URL(to, next).toString();
      continue;
    }
    return res;
  }
  throw new Error('too many redirects');
}

interface Kept {
  fetchedAt: number;
  body: string;
}

export interface RegistryOptions {
  /** Where the agents' folder is; the kept copy lives in `.registry` there. */
  dir: string;
  /** The registry's address; null reads only the kept copy. */
  url: string | null;
  fetcher?: typeof fetch;
  now?: () => number;
}

export interface RegistryRead {
  agents: RegistryAgent[];
  fetchedAt: number | null;
  /** The kept copy was used because the registry could not be reached. */
  stale: boolean;
}

/** Reads the registry, keeps a copy on disk, and uses the copy when the registry cannot be reached. */
export class AcpRegistry {
  private memo: { read: RegistryRead; at: number } | null = null;
  private fetcher: typeof fetch;
  private now: () => number;

  constructor(private opts: RegistryOptions) {
    this.fetcher = opts.fetcher ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  private get file() {
    return join(this.opts.dir, '.registry', 'registry.json');
  }

  private async kept(): Promise<Kept | null> {
    try {
      const v = JSON.parse(await readFile(this.file, 'utf8')) as Partial<Kept>;
      return typeof v.fetchedAt === 'number' && typeof v.body === 'string'
        ? { fetchedAt: v.fetchedAt, body: v.body }
        : null;
    } catch {
      return null;
    }
  }

  private async download(url: string): Promise<string> {
    const res = await getHttps(url, this.fetcher, AbortSignal.timeout(TIMEOUT_MS), 'application/json');
    if (!res.ok) throw new Error(`registry: HTTP ${res.status}`);
    return (await readCapped(res.body as AsyncIterable<Uint8Array> | null, REGISTRY_MAX_BYTES)).toString(
      'utf8',
    );
  }

  /**
   * The agents, from the kept copy while it is fresh, else from the registry; `refresh` asks the
   * registry now. With neither the registry nor a copy, it says so.
   */
  async read(refresh = false): Promise<RegistryRead> {
    const now = this.now();
    if (!refresh && this.memo && now - this.memo.at < REGISTRY_TTL_MS) return this.memo.read;
    const kept = await this.kept();
    if (!refresh && kept && now - kept.fetchedAt < REGISTRY_TTL_MS) {
      try {
        return this.remember({ agents: parseRegistry(kept.body), fetchedAt: kept.fetchedAt, stale: false });
      } catch {
        // A copy that no longer parses is read again from the registry.
      }
    }
    const url = this.opts.url;
    if (url) {
      try {
        const body = await this.download(url);
        const agents = parseRegistry(body);
        await this.keep({ fetchedAt: now, body }).catch(() => {});
        return this.remember({ agents, fetchedAt: now, stale: false });
      } catch (err) {
        console.warn(`ACP registry: ${(err as Error).message}`);
      }
    }
    if (kept) {
      try {
        return this.remember({ agents: parseRegistry(kept.body), fetchedAt: kept.fetchedAt, stale: true });
      } catch {
        // Nothing usable.
      }
    }
    throw new HttpError(502, 'acpAgent.registryDown');
  }

  private remember(read: RegistryRead): RegistryRead {
    this.memo = { read, at: this.now() };
    return read;
  }

  private async keep(k: Kept) {
    await mkdir(join(this.opts.dir, '.registry'), { recursive: true });
    const tmp = `${this.file}.${randomBytes(4).toString('hex')}`;
    await writeFile(tmp, JSON.stringify(k));
    await rename(tmp, this.file);
  }

  /** An agent's icon as the registry serves it, kept on disk; null when it has none or it is not an SVG. */
  async icon(id: string): Promise<string | null> {
    if (!Id.safeParse(id).success) return null;
    const file = join(this.opts.dir, '.registry', 'icons', `${id}.svg`);
    try {
      return await readFile(file, 'utf8');
    } catch {
      // Not kept yet.
    }
    const agent = (await this.read().catch(() => null))?.agents.find((a) => a.id === id);
    if (!agent?.icon || !this.opts.url) return null;
    // Only from the registry's own host: an address inside the registry file is not a place to fetch.
    if (new URL(agent.icon).host !== new URL(this.opts.url).host || !agent.icon.endsWith('.svg')) return null;
    try {
      const res = await getHttps(agent.icon, this.fetcher, AbortSignal.timeout(TIMEOUT_MS), 'image/svg+xml');
      if (!res.ok) return null;
      const svg = (await readCapped(res.body as AsyncIterable<Uint8Array> | null, ICON_MAX_BYTES)).toString(
        'utf8',
      );
      if (!/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(svg)) return null;
      await mkdir(join(this.opts.dir, '.registry', 'icons'), { recursive: true });
      await writeFile(file, svg);
      return svg;
    } catch {
      return null;
    }
  }
}
