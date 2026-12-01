import { createCipheriv, randomBytes } from 'node:crypto';

/**
 * A notice's words sealed for one phone, so the account service, Apple and Google pass them on
 * without reading them. AES-256-GCM with the 32-byte key the phone gave this server: one version
 * byte (1), a 12-byte nonce, the ciphertext and the 16-byte tag, as base64url; the version byte is
 * also the additional data. The sealed text is the JSON `{"t": title, "b": body}`. The phone's
 * notification extension opens it (mobile/plugins/notice-opener/NotificationService.swift).
 */
export const SEAL_VERSION = 1;

export function sealNotice(
  key: Buffer,
  words: { title: string; body: string },
  nonce: Buffer = randomBytes(12),
): string {
  if (key.length !== 32) throw new Error('a notice key is 32 bytes');
  const version = Buffer.from([SEAL_VERSION]);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(version);
  const plain = Buffer.from(JSON.stringify({ t: words.title, b: words.body }), 'utf8');
  const sealed = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([version, nonce, sealed, cipher.getAuthTag()]).toString('base64url');
}
