import { describe, expect, it } from 'vitest';
import {
  brandList,
  chromeUserAgent,
  highEntropyHints,
  acceptCh,
  HintMemory,
  hintsGoTo,
  lowEntropyHints,
  pageLanguages,
  withHints,
} from './identity';

const ELECTRON_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Leaf Bot/0.11.0 Chrome/156.0.8078.96 Electron/45.3.1 Safari/537.36';

describe('the bots’ browser named as Chrome', () => {
  it('builds Chrome’s user agent with no app or Electron name, even one with a space', () => {
    expect(chromeUserAgent(ELECTRON_UA, '156.0.8078.96')).toBe(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36',
    );
    expect(chromeUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) X', '150.1.2.3')).toContain(
      '(Windows NT 10.0; Win64; x64)',
    );
  });

  it('gives the brands in the order and with the made-up brand the page reports', () => {
    // As navigator.userAgentData.brands gave it in Electron 45 (Chromium 156).
    expect(brandList('156.0.8078.96', false)).toEqual([
      { brand: 'Not:A-Brand', version: '8' },
      { brand: 'Chromium', version: '156' },
    ]);
    expect(brandList('156.0.8078.96', true)).toEqual([
      { brand: 'Not:A-Brand', version: '8.0.0.0' },
      { brand: 'Chromium', version: '156.0.8078.96' },
    ]);
    // An odd major version puts Chromium first.
    expect(brandList('157.0.1.2', false)[0]?.brand).toBe('Chromium');
  });

  it('sends the low-entropy hints, and the others only to a site that asked from its own page', () => {
    const low = lowEntropyHints('156.0.8078.96', 'darwin');
    expect(low).toEqual({
      'sec-ch-ua': '"Not:A-Brand";v="8", "Chromium";v="156"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"macOS"',
    });
    const high = highEntropyHints({
      chromeVersion: '156.0.8078.96',
      platform: 'darwin',
      arch: 'arm64',
      systemVersion: '27.2.1',
    });
    expect(high['sec-ch-ua-platform-version']).toBe('"27.2.1"');
    expect(high['sec-ch-ua-arch']).toBe('"arm"');

    const memory = new HintMemory();
    const names = acceptCh({ 'Accept-CH': ['Sec-CH-UA-Platform-Version, Sec-CH-UA-Arch'] });
    expect(acceptCh({ 'content-type': 'text/html' })).toBeNull();
    memory.remember('https://site.example/', names!);
    const fromOwn = memory.forRequest('https://site.example/x.js', 'https://site.example/');
    expect(fromOwn).toEqual(new Set(['sec-ch-ua-platform-version', 'sec-ch-ua-arch']));
    expect(memory.forRequest('https://site.example/x.js', 'https://other.example/')).toBeUndefined();

    const headers = withHints({ Accept: '*/*', 'sec-ch-ua-mobile': '?1' }, low, high, fromOwn);
    expect(headers['sec-ch-ua-mobile']).toBe('?1');
    expect(headers['sec-ch-ua-arch']).toBe('"arm"');
    expect(headers['sec-ch-ua-model']).toBeUndefined();

    // An answer with an empty Accept-CH takes back what the site asked before.
    memory.remember('https://site.example/', acceptCh({ 'accept-ch': '' })!);
    expect(memory.forRequest('https://site.example/', 'https://site.example/')).toBeUndefined();
  });

  it('sends hints only to secure pages and to this computer', () => {
    expect(hintsGoTo('https://a.example/')).toBe(true);
    expect(hintsGoTo('http://127.0.0.1:3000/')).toBe(true);
    expect(hintsGoTo('http://a.example/')).toBe(false);
    expect(hintsGoTo('data:text/html,x')).toBe(false);
  });

  it('lists the languages as the page reads them, leaving out what is no language', () => {
    expect(pageLanguages('tr', ['tr-TR'])).toBe('tr,tr-TR');
    expect(pageLanguages('en-US', ['en-US', 'de_DE'])).toBe('en-US,de-DE');
    expect(pageLanguages('C', ['POSIX!'])).toBe('en-US,en');
  });
});
