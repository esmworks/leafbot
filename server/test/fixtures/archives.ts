import { gzipSync } from 'node:zlib';

/** One entry for a hand-made tar archive; `type` is the tar type flag ('0' file, '5' folder, '2' link). */
export interface TarEntry {
  name: string;
  data?: string;
  type?: string;
  link?: string;
  mode?: number;
}

/**
 * A tar archive written by hand, so a test can put in the names a real tool would not write
 * (`../x`, `/x`) and links.
 */
export function tar(entries: TarEntry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const data = Buffer.from(e.data ?? '');
    const head = Buffer.alloc(512);
    head.write(e.name, 0, 100, 'utf8');
    head.write((e.mode ?? 0o644).toString(8).padStart(7, '0') + '\0', 100);
    head.write('0000000\0', 108);
    head.write('0000000\0', 116);
    head.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    head.write('00000000000\0', 136);
    head.write('        ', 148);
    head.write(e.type ?? '0', 156);
    if (e.link) head.write(e.link, 157, 100, 'utf8');
    head.write('ustar\0', 257);
    head.write('00', 263);
    let sum = 0;
    for (const b of head) sum += b;
    head.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(head, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

export const tarGz = (entries: TarEntry[]) => gzipSync(tar(entries));
