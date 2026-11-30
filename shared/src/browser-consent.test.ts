import { describe, expect, it } from 'vitest';
import { CONSENT_SCRIPT, isRejectLabel, labelText, mayRefuse, REJECT_SELECTORS } from './browser-consent';

describe('isRejectLabel', () => {
  it('takes a control that refuses optional cookies, in the languages the list holds', () => {
    for (const label of [
      'Reject all',
      'Reject cookies',
      'Decline',
      'Deny all',
      'Do not accept',
      'Only necessary cookies',
      'Use necessary cookies only',
      'Continue without accepting',
      'Alle Cookies ablehnen',
      'Nur notwendige Cookies',
      'Tout refuser',
      'Continuer sans accepter',
      'Rechazar todo',
      'Rifiuta tutto',
      'Odrzuć wszystkie',
      'Alles weigeren',
      'Rejeitar tudo',
      'Tümünü Reddet',
      'Tumunu reddet',
      'Yalnızca gerekli çerezler',
      'Sadece zorunlu çerezler',
    ])
      expect(isRejectLabel(label), label).toBe(true);
  });

  it('leaves a control that accepts, or says something else, to the bot', () => {
    for (const label of [
      'Accept all',
      'Accept cookies',
      'Allow all',
      'Kabul et',
      'Onayla',
      'Ayarlar',
      'Settings',
      'Manage preferences',
      'Learn more',
      'Close',
      '',
    ])
      expect(isRejectLabel(label), label).toBe(false);
  });

  it('reads a label as the page script does, so both sides agree', () => {
    expect(labelText('  Tümünü  Reddet!  ')).toBe('tümünü reddet');
    expect(isRejectLabel('Reject · all')).toBe(true);
    // A whole label has to match: a sentence around the words is a link, not the control.
    expect(isRejectLabel('We and our partners reject some cookies and store others in your browser')).toBe(
      false,
    );
  });
});

describe('mayRefuse', () => {
  it('runs on a page of the web only', () => {
    expect(mayRefuse('https://example.com/')).toBe(true);
    expect(mayRefuse('http://127.0.0.1:3000/')).toBe(true);
    expect(mayRefuse('about:blank')).toBe(false);
    expect(mayRefuse('chrome://settings')).toBe(false);
  });
});

describe('CONSENT_SCRIPT', () => {
  it('carries the platform selectors and the shared label rule', () => {
    for (const selector of REJECT_SELECTORS) expect(CONSENT_SCRIPT).toContain(JSON.stringify(selector));
    expect(CONSENT_SCRIPT).toContain('__leafbotConsent');
  });
});
