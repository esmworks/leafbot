import { keyedFrameUrl } from '@leafbot/shared';
import { PUBLIC_FRAMES_FEATURE } from '@leafbot/shared/tunnel';
import { type ComponentProps, type ReactNode, useEffect, useState } from 'react';
import { LiveFrame } from '@/components/LiveFrame';
import { api } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { loopbackOf, useTransport } from '@/lib/transport';

type Src = { at: 'ready'; src: string } | { at: 'waiting' } | { at: 'elsewhere' };

/**
 * Where a frame document the server serves (`path`, relative to the server) loads from on this
 * page's way in. A frame cannot go through the tunnel, so through one it loads by an address of
 * its own, with a key for that one load:
 * - served by the server itself: the path;
 * - the desktop app's local way in: this computer's server on loopback;
 * - the desktop app through the account's tunnel, to a server that offers it: the server's public
 *   address, which comes with the key;
 * - anywhere else (the website, a server with no public address): no address, so it is shown
 *   elsewhere.
 */
function useFrameSrc(path: string): Src {
  const tunnel = useTransport((s) => s.tunnel);
  const loopback = loopbackOf(tunnel);
  const remote = !loopback && !!tunnel?.has(PUBLIC_FRAMES_FEATURE) && desktop !== null;
  const [keyed, setKeyed] = useState<{ path: string; src: string | null } | null>(null);
  useEffect(() => {
    if (!loopback && !remote) return;
    let live = true;
    // A key opens one load: each new frame (another page, another theme) asks for its own.
    api.frameKey(path).then(
      ({ key, base }) => {
        // A key in an address over plain HTTP could be read on the way, so only HTTPS is taken.
        const at = loopback ?? (base?.startsWith('https://') ? base : null);
        if (live) setKeyed({ path, src: at ? `${at}${keyedFrameUrl(path, key)}` : null });
      },
      () => live && setKeyed({ path, src: null }),
    );
    return () => {
      live = false;
    };
  }, [loopback, remote, path]);
  if (!tunnel) return { at: 'ready', src: path };
  if (!loopback && !remote) return { at: 'elsewhere' };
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
