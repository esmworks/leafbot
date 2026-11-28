import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { forgetKept, KEPT_MAX_CHARS, readKept, writeKept } from './kept';
import type { SessionFile } from './sign-in';

const crypt: SessionFile = {
  encrypt: (text) => Buffer.from(`enc:${text}`),
  decrypt: (data) => {
    const s = data.toString();
    if (!s.startsWith('enc:')) throw new Error('bad');
    return s.slice(4);
  },
};
const noKeychain: SessionFile = {
  encrypt: () => {
    throw new Error('no keychain');
  },
  decrypt: () => {
    throw new Error('no keychain');
  },
};

const dir = () => mkdtempSync(join(tmpdir(), 'kept-'));

describe('kept screens', () => {
  it('keeps one copy per server, encrypted and readable by this user only', () => {
    const d = dir();
    expect(writeKept(d, 'srv-1', crypt, '1.0.0', '{"a":1}')).toBe(true);
    expect(writeKept(d, 'srv-2', crypt, '1.0.0', '{"b":2}')).toBe(true);
    expect(readKept(d, 'srv-1', crypt, '1.0.0')).toBe('{"a":1}');
    expect(readKept(d, 'srv-2', crypt, '1.0.0')).toBe('{"b":2}');
    const [file] = readdirSync(join(d, 'kept'));
    expect(
      readFileSync(join(d, 'kept', file!))
        .toString()
        .startsWith('enc:'),
    ).toBe(true);
    expect(statSync(join(d, 'kept', file!)).mode & 0o777).toBe(0o600);
  });

  it('reads nothing that another version wrote', () => {
    const d = dir();
    writeKept(d, 'srv-1', crypt, '1.0.0', '{}');
    expect(readKept(d, 'srv-1', crypt, '1.0.1')).toBeNull();
  });

  it('keeps nothing without the keychain, nothing too large, and nothing for a name that is no server id', () => {
    const d = dir();
    expect(writeKept(d, 'srv-1', noKeychain, '1', '{}')).toBe(false);
    expect(writeKept(d, 'srv-1', crypt, '1', 'x'.repeat(KEPT_MAX_CHARS + 1))).toBe(false);
    expect(writeKept(d, '../escape', crypt, '1', '{}')).toBe(false);
    expect(writeKept(d, 42, crypt, '1', '{}')).toBe(false);
    expect(readKept(d, '../escape', crypt, '1')).toBeNull();
  });

  it('forgets one server or all of them', () => {
    const d = dir();
    writeKept(d, 'srv-1', crypt, '1', '{}');
    writeKept(d, 'srv-2', crypt, '1', '{}');
    forgetKept(d, 'srv-1');
    expect(readKept(d, 'srv-1', crypt, '1')).toBeNull();
    expect(readKept(d, 'srv-2', crypt, '1')).toBe('{}');
    forgetKept(d);
    expect(readKept(d, 'srv-2', crypt, '1')).toBeNull();
  });
});
