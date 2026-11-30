import { keyedFrameUrl } from '@leafbot/shared';
import { type ComponentProps, type ReactNode, useEffect, useState } from 'react';
import { LiveFrame } from '@/components/LiveFrame';
import { api } from '@/lib/api';
import { loopbackOf, useTransport } from '@/lib/transport';

type Src = { at: 'ready'; src: string } | { at: 'waiting' } | { at: 'elsewhere' };

/**
 * Where a frame document the server serves (`path`, relative to the server) loads from on this
 * page's way in. Served by the server itself, the path. On the desktop app's local way in, this
 * computer's server on loopback with a key for that one load, as a frame cannot go through the
 * tunnel. Through the account's tunnel there is no address the frame could load from in a page of
 * the website's origin, so it is shown elsewhere.
 */
function useFrameSrc(path: string): Src {
  const tunnel = useTransport((s) => s.tunnel);
  const loopback = loopbackOf(tunnel);
  const [keyed, setKeyed] = useState<{ path: string; src: string | null } | null>(null);
  useEffect(() => {
    if (!loopback) return;
    let live = true;
    // A key opens one load: each new frame (another page, another theme) asks for its own.
    api.frameKey(path).then(
      ({ key }) => live && setKeyed({ path, src: `${loopback}${keyedFrameUrl(path, key)}` }),
      () => live && setKeyed({ path, src: null }),
    );
    return () => {
      live = false;
    };
  }, [loopback, path]);
  if (!tunnel) return { at: 'ready', src: path };
  if (!loopback) return { at: 'elsewhere' };
  if (keyed?.path !== path) return { at: 'waiting' };
  return keyed.src ? { at: 'ready', src: keyed.src } : { at: 'elsewhere' };
}

/**
 * A live frame of a document from the page's server: a bot's page, a saved app or an MCP app's
 * view. `elsewhere` stands in where the frame cannot be shown (the web app on the website).
 */
export function ServerFrame({
  path,
  elsewhere,
  ...frame
}: Omit<ComponentProps<typeof LiveFrame>, 'src'> & { path: string; elsewhere: ReactNode }) {
  const src = useFrameSrc(path);
  if (src.at === 'elsewhere') return elsewhere;
  if (src.at === 'waiting') {
    return frame.fill ? (
      <div className="min-h-0 flex-1" />
    ) : (
      <div style={{ height: frame.initialHeight ?? 360 }} className="w-full" />
    );
  }
  return <LiveFrame src={src.src} {...frame} />;
}
