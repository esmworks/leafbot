import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chooseServer, LOCAL_ONLY, readDesktopConfig, setLocal, writeDesktopConfig } from './desktop-config';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'leafbot-desktop-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const writeRaw = (value: unknown) => writeFileSync(join(dir, 'desktop.json'), JSON.stringify(value));

describe('kayıtlı yapılandırma', () => {
  it('yazılan olduğu gibi geri okunur', () => {
    const cfg = { local: true, server: 'srv_1' };
    writeDesktopConfig(dir, cfg);
    expect(readDesktopConfig(dir)).toEqual(cfg);
  });

  it('dosya yoksa ya da okunamıyorsa yalnız bu bilgisayarın sunucusudur', () => {
    expect(readDesktopConfig(dir)).toEqual(LOCAL_ONLY);
    writeFileSync(join(dir, 'desktop.json'), '{not json');
    expect(readDesktopConfig(dir)).toEqual(LOCAL_ONLY);
  });

  it('dosyada adres ve anahtar tutulmaz', () => {
    writeDesktopConfig(dir, LOCAL_ONLY);
    expect(Object.keys(JSON.parse(readFileSync(join(dir, 'desktop.json'), 'utf8')))).toEqual([
      'version',
      'local',
      'shown',
      'server',
    ]);
  });
});

describe('adresle ve anahtarla uzak sunucu tutan eski yapılandırmalar', () => {
  it('sürüm 2: uzak sunucular düşer, yerel sunucunun açık olup olmadığı kalır', () => {
    writeRaw({
      version: 2,
      local: false,
      remotes: [{ url: 'https://bots.example.com', keyEncrypted: 'AAAA' }],
      shown: 'https://bots.example.com',
    });
    expect(readDesktopConfig(dir)).toEqual({ local: false, server: null });
    writeRaw({ version: 2, local: true, remotes: [], shown: 'local' });
    expect(readDesktopConfig(dir)).toEqual(LOCAL_ONLY);
  });

  it('sürüm 1: uzak kipte yerel sunucu yoktur, yerel kipte vardır', () => {
    writeRaw({ mode: 'remote', url: 'https://bots.example.com', keyEncrypted: 'AAAA' });
    expect(readDesktopConfig(dir)).toEqual({ local: false, server: null });
    writeRaw({ mode: 'local' });
    expect(readDesktopConfig(dir)).toEqual(LOCAL_ONLY);
  });

  it('sürüm 3: pencerenin yerel sayfayı gösterdiği eski seçim tek sayfaya geçer, sunucu seçimi kalır', () => {
    writeRaw({ version: 3, local: true, shown: 'local', server: 'srv_1' });
    expect(readDesktopConfig(dir)).toEqual({ local: true, server: 'srv_1' });
  });

  it('eski sürüm için pencere hesabın sayfası olarak yazılır', () => {
    writeDesktopConfig(dir, LOCAL_ONLY);
    expect(JSON.parse(readFileSync(join(dir, 'desktop.json'), 'utf8')).shown).toBe('account');
  });
});

describe('seçimler', () => {
  it('yerel sunucuyu kapatmak sunucu seçimini değiştirmez', () => {
    expect(setLocal(chooseServer(LOCAL_ONLY, 'srv_1'), false)).toEqual({ local: false, server: 'srv_1' });
  });

  it('hesap sunucusu seçmek yerel sunucuyu kapatmaz, seçimi kaldırmak boşaltır', () => {
    const chosen = chooseServer(LOCAL_ONLY, 'srv_1');
    expect(chosen).toEqual({ local: true, server: 'srv_1' });
    expect(chooseServer(chosen, null)).toEqual(LOCAL_ONLY);
  });
});
