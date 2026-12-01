import { describe, expect, it } from 'vitest';
import { sealNotice } from '../src/services/push-seal';

/**
 * One notice sealed with a fixed key and nonce. The iPhone's notification extension is checked
 * against the same one (mobile/plugins/notice-opener/check-seal.swift), so the two agree on the form.
 */
const VECTOR = {
  key: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8',
  nonce: 'oKGio6Slpqeoqaqr',
  words: { title: 'Paşa', body: 'Termin maili hazır' },
  sealed: 'AaChoqOkpaanqKmqq506CA9_6VLep_rm8StYovxKjg114NorArxjR-8TwlVpswyDTt0ALtJnlN4ok8DUUZXsnq07mJY',
};

describe('bildirim mühürü', () => {
  it('sabit anahtar ve nonce ile telefonun beklediği biçimi verir', () => {
    const sealed = sealNotice(
      Buffer.from(VECTOR.key, 'base64url'),
      VECTOR.words,
      Buffer.from(VECTOR.nonce, 'base64url'),
    );
    expect(sealed).toBe(VECTOR.sealed);
  });

  it('her mühürde yeni bir nonce kullanır', () => {
    const key = Buffer.from(VECTOR.key, 'base64url');
    expect(sealNotice(key, VECTOR.words)).not.toBe(sealNotice(key, VECTOR.words));
  });
});
