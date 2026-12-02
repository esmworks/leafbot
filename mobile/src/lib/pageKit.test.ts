import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetKitFiles, inlineKit } from './pageKit';

const page = (...files: string[]) =>
  `<head>${files.map((f) => `<script src="/page-kit/abc123/${f}"></script>`).join('')}</head><body><script>run()</script></body>`;

describe('inlineKit', () => {
  beforeEach(forgetKitFiles);

  it('writes each kit script into the page, in place', async () => {
    const read = vi.fn(async (path: string) => `/*${path}*/`);
    const html = await inlineKit(page('react.js', 'tailwind.js'), read);
    expect(html).toBe(
      '<head><script>/*/page-kit/abc123/react.js*/</script><script>/*/page-kit/abc123/tailwind.js*/</script></head><body><script>run()</script></body>',
    );
  });

  it('leaves a page with no kit scripts as it is, reading nothing', async () => {
    const read = vi.fn(async () => '');
    const html = '<script src="https://example.com/x.js"></script><p>hi</p>';
    expect(await inlineKit(html, read)).toBe(html);
    expect(read).not.toHaveBeenCalled();
  });

  it('keeps replacement patterns and cannot be closed early by the library text', async () => {
    const html = await inlineKit(page('react.js'), async () => 'a="$&$1";b="</script><!--"');
    expect(html).toContain('<script>a="$&$1";b="<\\/script><\\!--"</script>');
  });

  it('reads a file once for any number of pages, and again after a failed read', async () => {
    const read = vi.fn(async () => 'x');
    await inlineKit(page('react.js', 'react.js'), read);
    await inlineKit(page('react.js'), read);
    expect(read).toHaveBeenCalledTimes(1);

    const failing = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue('y');
    await expect(inlineKit(page('d3.js'), failing)).rejects.toThrow('offline');
    expect(await inlineKit(page('d3.js'), failing)).toContain('<script>y</script>');
  });
});
