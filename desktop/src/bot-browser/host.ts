import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { CdpEndpoint } from './endpoint';
import {
  ElectronBotBrowser,
  forgetBot,
  forgetProfile,
  partitionOf,
  useChromeFallback,
  userAgentFor,
} from './electron-host';
import { session } from 'electron';

/**
 * Where this computer's server reaches its bots' browsers in this app: a WebSocket on this computer
 * only, at an address with a key of its own that the app gives the server it starts
 * (`LEAFBOT_DESKTOP_BROWSER`). Each connection is one bot's browser
 * (`<address>/bot/<botId>?proxy=socks5://127.0.0.1:<port>`); a new connection for the same bot
 * replaces the old one, whose tabs close. A request a web page could make (it carries an `Origin`)
 * is refused.
 */
export interface BotBrowserHost {
  /** The address with its key, for the server. */
  url: string;
  forget(botId: string): Promise<void>;
  /** Forgets a browser profile's storage, which the bots on it share. */
  forgetProfile(profileId: string): Promise<void>;
  close(): Promise<void>;
}

export type HostLog = (level: 'info' | 'warn', line: string) => void;

/** A browser profile's id as the server makes them; it becomes part of a partition name. */
export const PROFILE_ID = /^[A-Za-z0-9_-]{1,40}$/;

/** Only the server's own SOCKS on this computer may stand between the bot and the web. */
const PROXY = /^socks5:\/\/127\.0\.0\.1:\d{1,5}$/;

export async function startBotBrowserHost(log: HostLog): Promise<BotBrowserHost> {
  useChromeFallback();
  const key = randomBytes(24).toString('hex');
  const live = new Map<string, { ws: WebSocket; browser: ElectronBotBrowser }>();
  const parse = (req: IncomingMessage) => {
    const u = new URL(req.url ?? '/', 'ws://127.0.0.1');
    const m = /^\/([0-9a-f]+)\/bot\/([A-Za-z0-9_-]{1,100})$/.exec(u.pathname);
    if (!m || m[1] !== key) return null;
    const proxy = u.searchParams.get('proxy');
    if (proxy && !PROXY.test(proxy)) return null;
    // The browser profile the bot is on, when it is on one: a bot's browser is its storage.
    const profile = u.searchParams.get('profile');
    if (profile !== null && !PROFILE_ID.test(profile)) return null;
    return { botId: m[2]!, proxy, profile };
  };
  const wss = new WebSocketServer({
    host: '127.0.0.1',
    port: 0,
    // Frames of the bot's page come through here; no page of the web sends anything near this.
    maxPayload: 256 * 1024 * 1024,
    verifyClient: ({ req }: { req: IncomingMessage }) => !req.headers.origin && !!parse(req),
  });
  await new Promise<void>((resolve, reject) => {
    wss.once('listening', resolve);
    wss.once('error', reject);
  });
  wss.on('error', (err) => log('warn', `bot browser host: ${err.message}`));
  wss.on('connection', (ws, req) => {
    const target = parse(req)!;
    const { botId, profile } = target;
    live.get(botId)?.ws.close();
    const browser = new ElectronBotBrowser(botId, target.proxy, profile);
    live.set(botId, { ws, browser });
    const ses = session.fromPartition(partitionOf(botId, profile));
    const endpoint = new CdpEndpoint(
      browser,
      (m) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
      },
      { product: `Chrome/${process.versions.chrome}`, userAgent: userAgentFor(ses), v8: process.versions.v8 },
      (method) => log('warn', `bot browser: no answer for ${method}`),
    );
    browser.listen(endpoint);
    ws.on('message', (data) => void endpoint.receive(data.toString()));
    ws.on('close', () => {
      endpoint.dispose();
      browser.closeAll();
      if (live.get(botId)?.ws === ws) live.delete(botId);
    });
  });
  const address = wss.address();
  if (!address || typeof address === 'string') throw new Error('bot browser host has no port');
  return {
    url: `ws://127.0.0.1:${address.port}/${key}`,
    async forget(botId) {
      live.get(botId)?.ws.close();
      await forgetBot(botId);
    },
    async forgetProfile(profileId) {
      // Its bots' connections close with their tabs; the next one starts in the emptied storage.
      for (const { ws, browser } of live.values()) if (browser.profileId === profileId) ws.close();
      await forgetProfile(profileId);
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const { ws } of live.values()) ws.close();
        wss.close(() => resolve());
      }),
  };
}
