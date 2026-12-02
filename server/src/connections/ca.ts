import { X509Certificate } from 'node:crypto';

const BLOCK = /-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+?-----END CERTIFICATE-----/g;
/** More than a chain's worth is not a certificate authority's file but something else. */
const MAX_CERTIFICATES = 10;

/**
 * Reads the PEM text of a certificate authority (one or a few certificates) pasted or taken from
 * a file, and returns it cleaned: only the certificate blocks, one after the other. Throws when
 * there is none, when one does not parse, or when the text holds a private key (pasted by mistake,
 * it must never be kept). A certificate is public: it is not a secret.
 */
export function parseCaPem(text: string): string {
  if (/PRIVATE KEY/.test(text)) throw new Error('the text holds a private key');
  const blocks = text.match(BLOCK) ?? [];
  if (!blocks.length || blocks.length > MAX_CERTIFICATES) throw new Error('no certificate');
  for (const b of blocks) new X509Certificate(b);
  return `${blocks.map((b) => b.trim()).join('\n')}\n`;
}
