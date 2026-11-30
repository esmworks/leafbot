import { download, downloadBlob } from '@leafbot/client/tunnel';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { getT, useLocale } from '@/i18n';
import { currentTunnel, useTransport } from './transport';

/**
 * Files from the server on the web app at /bots. There the page's origin is the website's, and its
 * policy lets pictures, sound and video load only from /bots, `blob:` and `data:`. A file from the
 * server is fetched through the tunnel and shown from a `blob:` address, which takes the page's
 * origin: so only types that run nothing are let through. An SVG can carry script and an HTML page
 * certainly does, so neither is ever made a `blob:` here.
 */
const MEDIA =
  /^(image\/(png|jpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)|audio\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+)$/;

/** A path on the server, as opposed to a `blob:`, `data:` or web address. */
function serverPath(src: string): boolean {
  return src.startsWith('/') && !src.startsWith('//');
}

interface Entry {
  url: Promise<string | null>;
  users: number;
  drop: ReturnType<typeof setTimeout> | null;
}

/** Shared by every element showing the same file; let go a while after the last one goes. */
const cache = new Map<string, Entry>();
const KEEP_MS = 60_000;

async function fetchMedia(path: string): Promise<string | null> {
  const tunnel = currentTunnel();
  if (!tunnel) return null;
  const res = await tunnel.fetch(path).catch(() => null);
  if (!res?.ok) return null;
  const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (!MEDIA.test(type)) {
    void res.body?.cancel();
    return null;
  }
  return URL.createObjectURL(new Blob([await res.arrayBuffer()], { type }));
}

function hold(path: string): Promise<string | null> {
  let e = cache.get(path);
  if (!e) {
    e = { url: fetchMedia(path).catch(() => null), users: 0, drop: null };
    cache.set(path, e);
  }
  if (e.drop) clearTimeout(e.drop);
  e.drop = null;
  e.users++;
  return e.url;
}

function release(path: string) {
  const e = cache.get(path);
  if (!e || --e.users > 0) return;
  e.drop = setTimeout(() => {
    cache.delete(path);
    void e.url.then((u) => u && URL.revokeObjectURL(u));
  }, KEEP_MS);
}

/** Forgets every file from the server the page was on. */
export function dropServerFiles() {
  for (const [path, e] of cache) {
    if (e.drop) clearTimeout(e.drop);
    void e.url.then((u) => u && URL.revokeObjectURL(u));
    cache.delete(path);
  }
}

/**
 * The address to show a picture, sound or video from the server at. Reached directly, that is the
 * path itself; through the tunnel, a `blob:` address once the file has come, and nothing before
 * (or when the server sent something other than a picture, sound or video).
 */
export function useServerMedia(src: string | null | undefined): string | undefined {
  const tunnel = useTransport((s) => s.tunnel);
  const path = tunnel && src && serverPath(src) ? src : null;
  const [loaded, setLoaded] = useState<{ path: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!path) return;
    let live = true;
    void hold(path).then((url) => {
      if (live) setLoaded({ path, url });
    });
    return () => {
      live = false;
      release(path);
    };
  }, [path, tunnel]);
  if (!src) return undefined;
  if (!path) return src;
  return loaded?.path === path ? (loaded.url ?? undefined) : undefined;
}

function fileName(headers: Headers, fallback: string): string {
  const cd = headers.get('content-disposition') ?? '';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  if (star) {
    try {
      return decodeURIComponent(star[1]!.trim());
    } catch {
      // Fall through to the plain name.
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(cd);
  return plain?.[1]?.trim() || fallback;
}

/** Progress is shown at most this often, so a fast download does not redraw the toast on every frame. */
const PROGRESS_MS = 250;

/**
 * Saves a file from the server through the tunnel. It is always saved, never opened in a tab: a
 * `blob:` page would run in the website's origin, so the type is set to one the browser only saves.
 * The file arrives as a stream with its progress shown, picks up where it stopped when the
 * connection drops, and is refused if it does not match the checksum the server sent with it.
 */
export async function saveServerFile(path: string, name?: string | null): Promise<void> {
  const tunnel = currentTunnel();
  if (!tunnel) return;
  const t = getT();
  const fallback = decodeURIComponent(path.split('?')[0]!.split('/').pop() || 'download');
  const id = `save:${path}`;
  let label = name || fallback;
  let shown = 0;
  const show = (received: number, total: number | null) => {
    const now = Date.now();
    if (received > 0 && now - shown < PROGRESS_MS) return;
    shown = now;
    toast.loading(
      total
        ? t('bots.saveProgress', { name: label, percent: Math.floor((received / total) * 100) })
        : t('bots.saveProgressSize', { name: label, mb: (received / 1048576).toFixed(1) }),
      { id },
    );
  };
  const language = { 'accept-language': useLocale.getState().locale };
  try {
    const d = await download((p, init) => (currentTunnel() ?? tunnel).fetch(p, init), path, {
      onProgress: show,
      headers: language,
    });
    label = name || fileName(d.headers, fallback);
    const blob = await downloadBlob(d);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = label;
    a.rel = 'noopener';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), KEEP_MS);
  } finally {
    toast.dismiss(id);
  }
}

/**
 * Saves text the page already holds (fetched through the same transport as any call, so it works
 * served by the server and through the tunnel alike). Like `saveServerFile`, it is only ever saved.
 */
export function saveText(text: string, name: string): void {
  const blob = new Blob([text], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), KEEP_MS);
}

/**
 * Through the tunnel, a link to a path on the server would lead to the website instead. Every such
 * link on the page is caught here and its file saved through the tunnel; links elsewhere are left
 * alone. Returns the function that stops it.
 */
export function catchServerLinks(onError: (err: unknown) => void): () => void {
  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented || (e.type === 'auxclick' && e.button !== 1)) return;
    const a = (e.target as Element | null)?.closest?.('a[href]');
    if (!(a instanceof HTMLAnchorElement)) return;
    let url: URL;
    try {
      url = new URL(a.href);
    } catch {
      return;
    }
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return;
    e.preventDefault();
    saveServerFile(url.pathname + url.search, a.getAttribute('download')).catch(onError);
  };
  document.addEventListener('click', onClick, true);
  document.addEventListener('auxclick', onClick, true);
  return () => {
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('auxclick', onClick, true);
  };
}
