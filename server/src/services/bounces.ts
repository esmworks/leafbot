/**
 * Reading a bounce notice (a delivery status notification, RFC 3464) for the addresses that cannot
 * be written to any more. Pure: the mail comes in as text, nothing is fetched or stored here.
 */

export interface HardBounce {
  /** Lowercase. */
  address: string;
  /** The status, such as `5.1.1`. */
  status: string;
  /** The receiving server's own words, cut short. */
  detail: string;
}

/**
 * Permanent failures that say nothing about the address: a full mailbox (5.2.2), a message too
 * large (5.3.4), a routing trouble (5.4.x) and a refusal for the mail's sender or content (5.7.x). A
 * person may write to the address again once those are mended, so none of them ends it.
 */
const NOT_ABOUT_THE_ADDRESS = /^5\.(2\.2|3\.4|4\.\d+|7\.\d+)$/;

/** The text of a header block unfolded, as `name -> value` (the last of a repeated name wins). */
function fields(block: string): Map<string, string> {
  const out = new Map<string, string>();
  let last: string | null = null;
  for (const line of block.split(/\r?\n/)) {
    const cont = /^[ \t]+(.*)$/.exec(line);
    if (cont && last) {
      out.set(last, `${out.get(last)} ${cont[1]!.trim()}`);
      continue;
    }
    const m = /^([A-Za-z][A-Za-z0-9-]*):\s*(.*)$/.exec(line);
    if (!m) {
      last = null;
      continue;
    }
    last = m[1]!.toLowerCase();
    out.set(last, m[2]!.trim());
  }
  return out;
}

/** The part of a message after its header block. */
const bodyOf = (text: string) => text.replace(/^[\s\S]*?\r?\n\r?\n/, '');

/** The `message/delivery-status` parts of a message, each decoded. */
function statusParts(raw: string): string[] {
  const parts: string[] = [];
  const re = /^content-type:\s*message\/delivery-status[^\r\n]*(?:\r?\n[ \t][^\r\n]*)*\r?\n/gim;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    const rest = raw.slice(m.index);
    // The part ends at the next boundary line.
    const end = rest.search(/\r?\n--[^\r\n]+/);
    const part = end === -1 ? rest : rest.slice(0, end);
    const head = part.split(/\r?\n\r?\n/, 1)[0] ?? '';
    const body = bodyOf(part);
    parts.push(
      /content-transfer-encoding:\s*base64/i.test(head)
        ? Buffer.from(body.replace(/\s/g, ''), 'base64').toString('utf8')
        : body,
    );
  }
  return parts;
}

const ADDRESS = /([^\s<>;,"']+@[^\s<>;,"']+\.[^\s<>;,"']+)/;

/**
 * The addresses a bounce notice says could not be reached for good. Only a notice that is a delivery
 * report (its type says so) counts, and only a recipient whose action is `failed` with a 5.x.x
 * status that is about the address itself (see `NOT_ABOUT_THE_ADDRESS`); a delay warning, a
 * delivered or relayed report and an ordinary mail that mentions an error give none.
 */
export function hardBounces(raw: string): HardBounce[] {
  const head = raw.split(/\r?\n\r?\n/, 1)[0] ?? '';
  if (!/report-type\s*=\s*"?delivery-status/i.test(head.replace(/\r?\n[ \t]+/g, ' '))) return [];
  const found = new Map<string, HardBounce>();
  for (const part of statusParts(raw)) {
    // The first block is about the message, the rest each about one recipient.
    for (const block of part.split(/\r?\n\r?\n/).slice(1)) {
      const f = fields(block);
      if (f.get('action')?.toLowerCase() !== 'failed') continue;
      const status = /^\s*(5\.\d{1,3}\.\d{1,3})\b/.exec(f.get('status') ?? '')?.[1];
      if (!status || NOT_ABOUT_THE_ADDRESS.test(status)) continue;
      const who = ADDRESS.exec(f.get('final-recipient') ?? f.get('original-recipient') ?? '')?.[1];
      if (!who) continue;
      const address = who.toLowerCase();
      found.set(address, {
        address,
        status,
        detail: (f.get('diagnostic-code') ?? '').replace(/^smtp;\s*/i, '').slice(0, 300),
      });
    }
  }
  return [...found.values()];
}
