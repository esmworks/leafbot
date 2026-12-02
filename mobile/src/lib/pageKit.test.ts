import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asHosted, forgetKitFiles, inlineKit } from './pageKit';

const page = (...files: string[]) =>
  `<head>${files.map((f) => `<script src="/page-kit/abc123/${f}"></script>`).join('')}</head><body><script>run()</script></body>`;

describe('asHosted', () => {
  const csp = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">';

  it('runs the script first, after the doctype and the policy, and gives the page the phone width', () => {
    expect(asHosted(`<!DOCTYPE html>${csp}<script>page()</script>`, 'host()')).toBe(
      `<!DOCTYPE html>${csp}<meta name="viewport" content="width=device-width,initial-scale=1"><script>host()</script><script>page()</script>`,
    );
  });

  it('keeps a viewport the page names, and works on a page with no doctype', () => {
    const page = '<meta name="viewport" content="width=500"><p>hi</p>';
    expect(asHosted(page, 'host()')).toBe(`<script>host()</script>${page}`);
  });
});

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
