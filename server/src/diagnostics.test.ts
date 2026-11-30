import { describe, expect, it } from 'vitest';
import {
  buildDiagnostics,
  failureKind,
  looksPrivate,
  scrub,
  sizeClass,
  type DiagnosticsInput,
} from './diagnostics';

const empty = { queued: 0, running: 0, done: 0, error: 0, interrupted: 0 };
const input = (over: Partial<DiagnosticsInput> = {}): DiagnosticsInput => ({
  createdAt: '2026-11-30T12:34:56.000Z',
  app: { version: '0.11.4', build: 'abcdef012345' },
  system: { os: 'darwin', osRelease: '24.1.0', arch: 'arm64', node: 'v22.1.0', cpus: 8 },
  database: { kind: 'embedded', size: 'under-10mb' },
  capabilities: {
    claude: { status: 'ok', auth: 'login' },
    shellSandbox: { status: 'ok', reason: null },
    browser: { status: 'ok', window: true },
    computer: { status: 'off' },
    egress: null,
    accountLink: { linked: false, running: false, webrtc: false },
    publicAddressSet: false,
    onPersonComputer: true,
  },
  ai: {
    botsByEngine: { claude: 2 },
    providers: ['openai'],
    customProviders: 0,
    accountsByProvider: {},
    services: {},
  },
  codingAgents: [{ id: 'codex', version: '1.2.3' }],
  counts: {
    bots: 2,
    people: 1,
    peopleByRole: { owner: 1 },
    conversations: 3,
    messages: 9,
    routines: { enabled: 1, disabled: 0 },
  },
  turns: { last24h: empty, last7d: empty, failuresLast7d: {} },
  queue: { queuedTurns: 0, runningTurns: 0, pendingApprovals: 0 },
  doctor: [{ id: 'disk', status: 'ok' }],
  process: {
    uptimeSeconds: 5,
    rssMb: 100,
    heapUsedMb: 20,
    heapTotalMb: 30,
    cpuPercentSinceStart: 1.5,
    loadAverage1m: 0.4,
  },
  ...over,
});

describe('diagnostics builder', () => {
  it('keeps versions, timestamps and counts, which only look like addresses at a glance', () => {
    const out = buildDiagnostics(input());
    expect(out.scrubbed).toBe(0);
    expect(out.app.version).toBe('0.11.4');
    expect(out.system.node).toBe('v22.1.0');
    expect(out.createdAt).toBe('2026-11-30T12:34:56.000Z');
  });

  it.each([
    '/Users/someone/project',
    '~/notes',
    'C:\\Users\\someone',
    'https://example.com/a',
    'www.example.com',
    'someone@example.com',
    '192.168.1.20',
    'fe80::1ff:fe23:4567:890a',
    'sk-ant-abcdefghijklmnop',
    'AbCdEfGhIjKlMnOpQrStUvWxYz012345',
    'my-laptop.local',
  ])('treats %s as private', (s) => {
    expect(looksPrivate(s)).toBe(true);
  });

  it('replaces private strings and keys anywhere in the result and counts them', () => {
    const out = buildDiagnostics(
      input({
        system: { os: '/home/me', osRelease: 'me@host.example', arch: 'arm64', node: 'v22', cpus: 1 },
        ai: {
          botsByEngine: { 'https://x.example/a': 1 },
          providers: ['10.0.0.1'],
          customProviders: 0,
          accountsByProvider: {},
          services: {},
        },
      }),
    );
    const text = JSON.stringify(out);
    for (const bad of ['/home/me', 'me@host', 'x.example', '10.0.0.1']) expect(text).not.toContain(bad);
    expect(out.scrubbed).toBe(4);
  });

  it('scrubs a value nested in arrays and objects', () => {
    const { value, removed } = scrub({ a: [{ b: 'ok', c: 'mailto:me@x.io' }] });
    expect(value).toEqual({ a: [{ b: 'ok', c: '[removed]' }] });
    expect(removed).toBe(1);
  });
});

describe('failure kinds and size classes', () => {
  it('sorts failure text into a few kinds and keeps nothing else', () => {
    expect(failureKind('Claude usage limit reached')).toBe('usage-limit');
    expect(failureKind('Please sign in again')).toBe('signed-out');
    expect(failureKind('request timed out')).toBe('timeout');
    expect(failureKind('fetch failed')).toBe('network');
    expect(failureKind('something odd')).toBe('other');
    expect(failureKind(null)).toBe('other');
  });

  it('steps the database size so exact usage stays private', () => {
    expect(sizeClass(1024)).toBe('under-10mb');
    expect(sizeClass(50 * 1024 ** 2)).toBe('10-100mb');
    expect(sizeClass(500 * 1024 ** 2)).toBe('100mb-1gb');
    expect(sizeClass(5 * 1024 ** 3)).toBe('over-1gb');
    expect(sizeClass(null)).toBe('unknown');
  });
});
