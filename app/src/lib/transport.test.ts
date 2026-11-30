import type { Tunnel } from '@leafbot/client/tunnel';
import { afterEach, describe, expect, it } from 'vitest';
import { hookOrigin, rememberLoopback, setTunnel } from './transport';

describe('başka bir servisin sunucuyu çağıracağı adres', () => {
  afterEach(() => setTunnel(null));

  it('sunucunun genel adresi varsa her yerde odur', () => {
    setTunnel({ local: false } as Tunnel);
    expect(hookOrigin('https://bots.example.com')).toBe('https://bots.example.com');
  });

  it('sunucunun kendi sayfasında sayfanın kökü sunucunundur', () => {
    expect(hookOrigin(null)).toBe(window.location.origin);
  });

  it('web uygulamasının tünelinde genel adres yoksa adres de yoktur', () => {
    setTunnel({ local: false } as Tunnel);
    expect(hookOrigin(null)).toBeNull();
  });

  it('masaüstündeki bu bilgisayarın sunucusunda loopback adresidir, sayfanın kendi şeması değil', () => {
    const tunnel = { local: true } as Tunnel;
    rememberLoopback(tunnel, 'http://127.0.0.1:4319');
    setTunnel(tunnel);
    expect(hookOrigin(undefined)).toBe('http://127.0.0.1:4319');
  });

  it('adresi yoksa hesabın röle girişidir; kendi adresinin yerini almaz', () => {
    const relay = 'https://signal.example.com/v1/in/host_aaaaaaaa';
    setTunnel({ local: false } as Tunnel);
    expect(hookOrigin(null, relay)).toBe(relay);
    expect(hookOrigin('https://bots.example.com', relay)).toBe('https://bots.example.com');
    const local = { local: true } as Tunnel;
    rememberLoopback(local, 'http://127.0.0.1:4319');
    setTunnel(local);
    expect(hookOrigin(undefined, relay)).toBe(relay);
  });
});
