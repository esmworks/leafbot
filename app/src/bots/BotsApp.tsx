import {
  deviceKeysSupported,
  DownloadError,
  PinChangedError,
  TunnelError,
  TunnelIntegrityError,
  type Tunnel,
  type TunnelEndCode,
} from '@leafbot/client/tunnel';
import { ConnectError } from '@leafbot/client/webrtc';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronRight, ExternalLink, Loader2, Server } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { App } from '@/App';
import { AppMascot } from '@/components/AppMascot';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useT, type MessageKey } from '@/i18n';
import { appStarting, useAppLoading } from '@/lib/appLoading';
import { desktop } from '@/lib/desktop';
import { keepQueries, restoreKept } from '@/lib/keptQueries';
import { useUi } from '@/lib/store';
import { catchServerLinks, dropServerFiles } from '@/lib/server-files';
import { useServerHost } from '@/lib/serverSwitch';
import { setMissingFeatureHandler, setTunnel } from '@/lib/transport';
import { AddServerDialog } from './AddServerDialog';
import { ArrivingBots } from './ArrivingBots';
import { account, AccountError, desktopAccount, signInUrl, type ServerEntry } from './account';
import { isNewServer, openServer, THIS_COMPUTER, thisComputer } from './connect';
import { IdentityChanged } from './IdentityChanged';
import { DESKTOP_SCOPE, pins } from './pins';
import { passing, reconnect } from './reconnect';

const LAST = 'leafbot.web.server';

/** What a server's screens showed last, kept by the desktop app; the website keeps nothing. */
const kept = desktop?.kept ?? null;

/** Why a sign-in in the browser did not finish, as the desktop app says it. */
type SignInFailure = 'expired' | 'rejected' | 'unreachable' | 'failed';

type Problem =
  | 'offline'
  | 'outdated'
  | 'access'
  | 'revoked'
  | 'busy'
  | 'failed'
  | 'hostProof'
  | 'closed'
  | 'lanOnly'
  /** The new Leaf Bot server, which this page cannot open (`isNewServer`); nothing was tried. */
  | 'newServer';

type View =
  | { at: 'checking' }
  | { at: 'signIn'; waiting: boolean; failed: SignInFailure | null }
  | { at: 'accountDown' }
  | { at: 'unsupported' }
  | { at: 'servers'; servers: ServerEntry[] }
  | { at: 'connecting'; servers: ServerEntry[]; server: ServerEntry }
  | { at: 'open'; servers: ServerEntry[]; server: ServerEntry; tunnel: Tunnel }
  | { at: 'problem'; servers: ServerEntry[]; server: ServerEntry; problem: Problem }
  | { at: 'identity'; servers: ServerEntry[]; server: ServerEntry; change: PinChangedError };

const ROLE: Record<ServerEntry['role'], MessageKey> = {
  owner: 'bots.role.owner',
  admin: 'bots.role.admin',
  member: 'bots.role.member',
};

/** Why a server could not be opened, or why an open one ended, in the words the page shows. */
function problemOf(err: unknown, opened: boolean): Problem | 'signIn' | 'accountDown' {
  if (err instanceof AccountError) {
    if (err.status === 401) return 'signIn';
    if (err.status === 403 || err.status === 404) return 'access';
    return 'accountDown';
  }
  const code: TunnelEndCode | ConnectError['code'] | null =
    err instanceof TunnelError || err instanceof ConnectError ? err.code : null;
  switch (code) {
    case 'offline':
      return 'offline';
    case 'outdated':
      return 'outdated';
    case 'access':
      return 'access';
    case 'ticket':
    case 'proof':
    case 'expired':
    case 'revoked':
      return 'revoked';
    case 'busy':
      return 'busy';
    case 'host-proof':
      return 'hostProof';
    case 'lan-only':
      return 'lanOnly';
    default:
      return opened ? 'closed' : 'failed';
  }
}

/** Counts attempts to open a server; an answer for an earlier one is dropped. */
const attempt = { current: 0 };

type Start =
  | { at: 'unsupported' | 'accountDown' | 'signIn' }
  | { at: 'servers'; servers: ServerEntry[]; pick?: ServerEntry };

/**
 * What the page starts with: the person's servers, or why there are none to show. In the desktop
 * app this computer's own server comes first, once (the account lists it too when it is linked), and
 * opens with no account in reach; signed out, nothing opens.
 */
async function discover(hereName: string): Promise<Start> {
  if (!(await deviceKeysSupported())) return { at: 'unsupported' };
  const hereAsked = thisComputer(hereName);
  let fromAccount: ServerEntry[];
  try {
    // Both ask the account service with the same cookie, so neither waits for the other; a session
    // that has ended decides first, whichever answer comes back sooner.
    const [session, servers] = await Promise.allSettled([account.session(), account.servers()]);
    if (session.status === 'rejected') throw session.reason;
    if (servers.status === 'rejected') throw servers.reason;
    fromAccount = servers.value;
  } catch (err) {
    if (err instanceof AccountError && err.status === 401) return { at: 'signIn' };
    const here = await hereAsked;
    if (!here) return { at: 'accountDown' };
    fromAccount = [];
  }
  const here = await hereAsked;
  const servers = withHere(here, fromAccount);
  // A link to one of this computer's chats waits for its server: that one opens first.
  if (here && (await desktop?.local?.wanted?.().catch(() => false)))
    return { at: 'servers', servers, pick: here.entry };
  // So does a conversation opened from the strip on an account server.
  const wantedId = await desktop?.local?.wantedServer?.().catch(() => null);
  const wanted = wantedId ? servers.find((s) => s.id === wantedId) : undefined;
  if (wanted) return { at: 'servers', servers, pick: wanted };
  const named = namedServer();
  forgetNamed();
  // This computer's server named by its id at the account opens on loopback all the same.
  const asked = here && named && named === here.hostId ? THIS_COMPUTER : named;
  // A link that names a server opens that one; one the account cannot reach shows the list.
  const found = asked
    ? servers.find((s) => s.id === asked)
    : (servers.find((s) => s.id === remembered()) ??
      (here?.entry || (servers.length === 1 ? servers[0] : undefined)));
  // The new Leaf Bot server does not open here; the list shows it without a way in.
  const pick = found && !isNewServer(found.id) ? found : undefined;
  return { at: 'servers', servers, ...(pick ? { pick } : {}) };
}

/** This computer's server first, once: the account lists it too when it is linked. */
function withHere(
  here: { entry: ServerEntry; hostId: string | null } | null,
  fromAccount: ServerEntry[],
): ServerEntry[] {
  return here ? [here.entry, ...fromAccount.filter((s) => s.id !== here.hostId)] : fromAccount;
}

/**
 * The account's servers read again, for a list the page read when it started: a server linked since,
 * by the setup bot or by `leafbot login` on the server, shows without starting the page again. Null
 * when the account does not answer, so the list stays as it was.
 */
async function relist(shown: ServerEntry[], hereName: string): Promise<ServerEntry[] | null> {
  const fromAccount = await account.servers().catch(() => null);
  if (!fromAccount) return null;
  const hereShown = shown.find((s) => s.id === THIS_COMPUTER);
  const here = hereShown ? await thisComputer(hereShown.name || hereName) : null;
  return withHere(here, fromAccount);
}

/** Whether two lists show the same servers, so an unchanged answer does not draw the page again. */
const sameList = (a: ServerEntry[], b: ServerEntry[]) =>
  a.length === b.length &&
  a.every((s, i) => {
    const o = b[i]!;
    return s.id === o.id && s.name === o.name && s.role === o.role && s.seenAt === o.seenAt;
  });

/** A window coming to the front reads the list again at most this often. */
const RELIST_GAP_MS = 15_000;

/** The server a link named, as the account page's Open does: `/bots/?server=<id>`. */
function namedServer(): string | null {
  return new URLSearchParams(location.search).get('server') || null;
}

/** Takes the server out of the address once read, so a reload opens the one chosen since. */
function forgetNamed() {
  const url = new URL(location.href);
  if (!url.searchParams.has('server')) return;
  url.searchParams.delete('server');
  history.replaceState(history.state, '', url);
}

function remembered(): string | null {
  try {
    return localStorage.getItem(LAST);
  } catch {
    return null;
  }
}

function remember(id: string) {
  try {
    localStorage.setItem(LAST, id);
  } catch {
    // Not kept: the list shows next time.
  }
}

/**
 * The web app on the website: the person's servers from their Leaf Bot account, and once one is
 * picked, the same app a server serves itself, reaching that server only through the tunnel.
 */
export function BotsApp() {
  const t = useT();
  const [view, setView] = useState<View>({ at: 'checking' });
  const qc = useQueryClient();
  const appPhase = useAppLoading((s) => s.phase);
  /** Stops keeping the open server's screens, dropping a write still waiting. */
  const stopKeeping = useRef<(() => void) | null>(null);

  /** Leaves the server: nothing it answered stays for the next one. */
  const leave = useCallback(() => {
    stopKeeping.current?.();
    stopKeeping.current = null;
    setTunnel(null);
    void desktop?.local?.shown?.(false);
    dropServerFiles();
    qc.clear();
    useUi.setState({ authed: null });
  }, [qc]);

  const open = useCallback(
    (servers: ServerEntry[], server: ServerEntry) => {
      const n = ++attempt.current;
      const current = () => attempt.current === n;
      remember(server.id);
      if (isNewServer(server.id)) return setView({ at: 'problem', servers, server, problem: 'newServer' });
      setView({ at: 'connecting', servers, server });
      // Read while the tunnel opens, which takes far longer.
      const keptCopy = kept ? kept.read(server.id).catch(() => null) : Promise.resolve(null);
      const fail = (err: unknown, opened: boolean) => {
        if (!current()) return;
        if (opened) leave();
        // Not opened: the person decides whether the server's new key is theirs.
        if (err instanceof PinChangedError) return setView({ at: 'identity', servers, server, change: err });
        const p = problemOf(err, opened);
        // A server this person may no longer open keeps nothing of what it showed them.
        if (p === 'access' || p === 'revoked') void kept?.forget(server.id).catch(() => undefined);
        if (p === 'signIn') toSignIn(setView);
        else if (p === 'accountDown') setView({ at: 'accountDown' });
        else setView({ at: 'problem', servers, server, problem: p });
      };
      // An open server's tunnel that drops for a passing reason (a restart, the network) is opened again
      // underneath the app, which stays as it was: its requests and Socket.IO wait out the gap as they do
      // for a server reached directly, and the next connection names the new tunnel.
      // A tunnel that ends while it is still opening is answered by its own rejection; one loop at a time
      // opens the next.
      let opened = false;
      let reconnecting = false;
      const ended = (code: TunnelEndCode) => {
        if (!current() || !opened || reconnecting) return;
        const err = new TunnelError(code);
        if (!passing(err)) return fail(err, true);
        reconnecting = true;
        void reconnect({
          open: () =>
            openServer(server, ended).then((tunnel) => {
              if (!current()) return tunnel.close();
              setTunnel(tunnel);
              void desktop?.local?.shown?.(tunnel.local, server.id);
              setView({ at: 'open', servers, server, tunnel });
            }),
          current,
          fail: (e) => fail(e, true),
        }).finally(() => {
          reconnecting = false;
        });
      };
      openServer(server, ended).then(
        async (tunnel) => {
          const copy = await keptCopy;
          if (!current()) return tunnel.close();
          leave();
          opened = true;
          setTunnel(tunnel);
          void desktop?.local?.shown?.(tunnel.local, server.id);
          appStarting();
          // What the server's screens showed last is drawn at once and read again behind it.
          restoreKept(qc, copy);
          if (kept) stopKeeping.current = keepQueries(qc, (text) => kept.write(server.id, text));
          setView({ at: 'open', servers, server, tunnel });
        },
        (err: unknown) => fail(err, false),
      );
    },
    [leave, qc],
  );

  const start = useCallback(
    (s: Start) => {
      if (s.at === 'signIn') toSignIn(setView);
      else if (s.at !== 'servers') setView({ at: s.at });
      else if (s.pick) open(s.servers, s.pick);
      else setView({ at: 'servers', servers: s.servers });
    },
    [open],
  );

  const hereName = t('connection.thisComputer');
  const load = useCallback(() => discover(hereName).then(start), [start, hereName]);

  useEffect(() => {
    void discover(hereName).then(start);
    return () => {
      attempt.current++;
    };
    // The name follows the language without starting the page again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start]);

  // The account's address, for the profile settings to show who is signed in. Read again each time a
  // server opens, so signing in as someone else from the menu bar shows the new address.
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const opened = view.at === 'open';
  useEffect(() => {
    if (!opened) return;
    let live = true;
    void account.email().then((e) => live && setAccountEmail(e));
    return () => {
      live = false;
    };
  }, [opened]);

  // In the desktop app the person may sign in or out from the menu bar: the page starts again.
  useEffect(
    () =>
      desktopAccount?.onChange(() => {
        // Signed in or out: what was pinned for the account before is not carried to the next one.
        void pins.forgetAccount(DESKTOP_SCOPE);
        setAccountEmail(null);
        attempt.current++;
        leave();
        setView({ at: 'checking' });
        void discover(hereName).then(start);
      }),
    [leave, start, hereName],
  );

  /** Signs in in the person's browser; the desktop app brings them back here. */
  const signIn = async () => {
    if (!desktopAccount) return;
    setView({ at: 'signIn', waiting: true, failed: null });
    const r = await desktopAccount.signIn().catch(() => ({ ok: false as const, reason: 'failed' }));
    // Signed in: the app says so (onChange) and the page starts again from there.
    if (r.ok) return;
    // Another sign-in took this one's place (the menu bar's, or a second press): it goes on waiting.
    if (r.reason === 'replaced') return;
    const failed = (['expired', 'rejected', 'unreachable'] as const).find((f) => f === r.reason) ?? 'failed';
    setView((v) => (v.at === 'signIn' ? { at: 'signIn', waiting: false, failed } : v));
  };

  const isOpen = view.at === 'open';
  useEffect(() => {
    if (!isOpen) return;
    setMissingFeatureHandler(() => toast(t('bots.notOffered')));
    const stop = catchServerLinks((err) =>
      toast.error(
        t(
          err instanceof TunnelIntegrityError
            ? 'bots.saveCorrupt'
            : err instanceof DownloadError && err.status === undefined
              ? 'bots.saveInterrupted'
              : 'bots.saveFailed',
        ),
      ),
    );
    return () => {
      stop();
      setMissingFeatureHandler(null);
    };
  }, [isOpen, t]);

  const viewNow = useRef(view);
  useEffect(() => {
    viewNow.current = view;
  }, [view]);

  /** The window moves to another server; the open one's tunnel closes once the next has started. */
  const moveTo = useCallback(
    (servers: ServerEntry[], server: ServerEntry) => {
      const v = viewNow.current;
      if (v.at !== 'open') return open(servers, server);
      if (v.server.id === server.id) return;
      leave();
      open(servers, server);
      v.tunnel.close();
    },
    [leave, open],
  );

  // Adding a server, from the sidebar, the connection settings or the empty list.
  const [adding, setAdding] = useState(false);
  /** This computer's server set to run, listed first and opened, as the menu bar's item would. */
  const startHere = useCallback(async () => {
    if (!(await desktop?.local?.start?.())) throw new Error('not started');
    const here = await thisComputer(hereName);
    if (!here) throw new Error('not started');
    const v = viewNow.current;
    moveTo(withHere(here, 'servers' in v ? v.servers : []), here.entry);
  }, [hereName, moveTo]);

  // The list the page read when it started, read again: when the person looks at it (the sidebar's
  // menu, the connection settings) and when the window comes back to the front. The server or the
  // tunnel open meanwhile stay as they are; only the list changes.
  const relisting = useRef(false);
  const relistedAt = useRef(0);
  const refreshServers = useCallback(
    async (now: boolean) => {
      const v = viewNow.current;
      if (!('servers' in v) || relisting.current) return;
      if (!now && Date.now() - relistedAt.current < RELIST_GAP_MS) return;
      relisting.current = true;
      relistedAt.current = Date.now();
      try {
        const next = await relist(v.servers, hereName);
        if (!next) return;
        setView((cur) =>
          'servers' in cur && cur.servers === v.servers && !sameList(cur.servers, next)
            ? { ...cur, servers: next }
            : cur,
        );
      } finally {
        relisting.current = false;
      }
    },
    [hereName],
  );
  // One function for as long as the page lasts, so what reads the list when it shows does not read
  // it again each time the list changes.
  const refreshNow = useCallback(() => void refreshServers(true), [refreshServers]);
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === 'visible') void refreshServers(false);
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [refreshServers]);

  // The sidebar lists the account's servers while one is open and moves to another in place: the open
  // one's tunnel closes once the next attempt has started, so its end is not taken for a drop.
  const openNow = view.at === 'open' ? view : null;
  useEffect(() => {
    if (!openNow) return;
    const { servers, server, tunnel } = openNow;
    useServerHost.setState({
      host: {
        servers: servers.map((s) => ({
          id: s.id,
          name: s.name,
          role: s.role,
          current: s.id === server.id,
          seenAt: s.seenAt,
        })),
        choose: (id) => {
          const next = servers.find((s) => s.id === id);
          if (!next || next.id === server.id) return;
          leave();
          open(servers, next);
          tunnel.close();
        },
        add: () => setAdding(true),
        refresh: refreshNow,
        email: accountEmail,
      },
    });
    return () => useServerHost.setState({ host: null });
  }, [openNow, open, leave, refreshNow, accountEmail]);

  // A link to this computer's server while the page shows another one: the page moves to it, and the
  // app there takes the link when it starts.
  useEffect(
    () =>
      desktop?.local?.onWanted?.(() => {
        const v = viewNow.current;
        if (!('servers' in v)) return;
        const here = v.servers.find((s) => s.id === THIS_COMPUTER);
        if (!here || ('server' in v && v.server.id === THIS_COMPUTER)) return;
        const tunnel = v.at === 'open' ? v.tunnel : null;
        leave();
        open(v.servers, here);
        tunnel?.close();
      }),
    [leave, open],
  );
  // A conversation opened from the strip on an account server the page does not show: it moves
  // there, and the app takes the conversation once it starts on it.
  useEffect(
    () =>
      desktop?.local?.onServerWanted?.((id) => {
        const v = viewNow.current;
        if (!('servers' in v)) return;
        const wanted = v.servers.find((s) => s.id === id);
        if (!wanted || ('server' in v && v.server.id === id)) return;
        const tunnel = v.at === 'open' ? v.tunnel : null;
        leave();
        open(v.servers, wanted);
        tunnel?.close();
      }),
    [leave, open],
  );

  const choose = (servers: ServerEntry[]) => {
    attempt.current++;
    leave();
    try {
      localStorage.removeItem(LAST);
    } catch {
      // Nothing kept.
    }
    setView({ at: 'servers', servers });
  };

  const arriving = view.at === 'checking' || view.at === 'connecting';
  // The bots stay over the app until it has something to show, so its own loading screen never
  // comes between them and it. Always first among what is drawn, so they run in only once.
  const bots = (arriving || (view.at === 'open' && appPhase !== 'ready')) && (
    <div className="fixed inset-0 z-50 flex flex-col overflow-x-clip bg-background">
      <div className="window-drag hidden h-10 shrink-0 frameless:block" />
      <div className="flex flex-1 items-center justify-center p-6">
        <ArrivingBots
          text={
            view.at === 'connecting' || view.at === 'open'
              ? t('bots.connecting', { name: view.server.name })
              : t('bots.checking')
          }
        />
      </div>
    </div>
  );
  const listed = 'servers' in view ? view.servers : null;
  const hasHere = !!listed?.some((s) => s.id === THIS_COMPUTER);
  const setupServer = desktopAccount?.setupServer;
  const addDialog = listed && (
    <AddServerDialog
      open={adding}
      onOpenChange={setAdding}
      servers={listed}
      startHere={desktop?.local?.start && !hasHere ? startHere : null}
      setupByBot={setupServer && hasHere ? () => void setupServer() : null}
      makesCode={!desktopAccount || !!desktopAccount.installCode}
      refresh={refreshNow}
      onOpen={(s) => moveTo(listed, s)}
    />
  );
  if (view.at === 'open')
    return (
      <>
        {bots}
        {addDialog}
        <App key={view.server.id} signedOut={<NoAccess onChoose={() => choose(view.servers)} />} />
      </>
    );

  return (
    <>
      {bots}
      {addDialog}
      <div className="flex min-h-full flex-col">
        {/* In the desktop app's window without a title bar, the top edge moves the window. */}
        <div className="window-drag hidden h-10 shrink-0 frameless:block" />
        <div className="flex flex-1 flex-col items-center justify-center p-6">
          <div className="w-full max-w-sm space-y-6">
            {!arriving && (
              <div className="flex flex-col items-center gap-3 text-center">
                <AppMascot className="size-14" />
                {view.at === 'servers' && <h1 className="text-xl font-semibold">{t('bots.title')}</h1>}
                {view.at === 'signIn' && <h1 className="text-xl font-semibold">{t('bots.signIn.title')}</h1>}
              </div>
            )}
            {view.at === 'signIn' && (
              <SignIn waiting={view.waiting} failed={view.failed} onSignIn={() => void signIn()} />
            )}
            {view.at === 'accountDown' && (
              <Notice text={t('bots.accountDown')}>
                <Button
                  onClick={() => {
                    setView({ at: 'checking' });
                    void load();
                  }}
                >
                  {t('bots.retry')}
                </Button>
              </Notice>
            )}
            {view.at === 'unsupported' && <Notice text={t('bots.unsupported')} />}
            {view.at === 'problem' && (
              <Notice text={t(`bots.error.${view.problem}`, { name: view.server.name })}>
                {view.problem !== 'newServer' && (
                  <Button onClick={() => open(view.servers, view.server)}>{t('bots.retry')}</Button>
                )}
                {view.servers.length > 1 && (
                  <Button variant="secondary" onClick={() => choose(view.servers)}>
                    {t('bots.otherServer')}
                  </Button>
                )}
              </Notice>
            )}
            {view.at === 'identity' && (
              <IdentityChanged
                name={view.server.name}
                change={view.change}
                onTrust={async () => {
                  const scope = account.pinScope();
                  if (scope) await pins.pin(scope, view.server.id, view.change.newKey);
                  open(view.servers, view.server);
                }}
                onCancel={() => choose(view.servers)}
              />
            )}
            {view.at === 'servers' && (
              <ServerList
                servers={view.servers}
                onOpen={(s) => open(view.servers, s)}
                onAdd={() => setAdding(true)}
              />
            )}
          </div>
        </div>
      </div>
    </>
  );
}

/** Signed out: the website's sign-in on the website; in the desktop app, its own screen. */
function toSignIn(setView: (v: View) => void) {
  if (desktopAccount) setView({ at: 'signIn', waiting: false, failed: null });
  else location.assign(signInUrl());
}

type CodeProblem = 'invalidEmail' | 'invalidCode' | 'tooMany' | 'mail' | 'unreachable' | 'failed';

/** What went wrong with a code, in a word the page turns into text. */
function codeProblemOf(err: unknown): CodeProblem {
  if (!(err instanceof AccountError)) return 'failed';
  if (err.code === 'invalid_email') return 'invalidEmail';
  if (err.code === 'invalid_code') return 'invalidCode';
  if (err.status === 429) return 'tooMany';
  if (err.code === 'mail_unavailable' || err.code === 'mail_failed') return 'mail';
  if (err.status === 0 || err.status >= 500) return 'unreachable';
  return 'failed';
}

/**
 * The desktop app's sign-in, which comes before any server opens: a code mailed to the person's
 * address, typed here; an address with no account gets one. Google and Apple stay in the person's
 * browser, which sends them back to the app.
 */
function SignIn({
  waiting,
  failed,
  onSignIn,
}: {
  waiting: boolean;
  failed: SignInFailure | null;
  onSignIn: () => void;
}) {
  const t = useT();
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<CodeProblem | null>(null);
  const start = desktopAccount?.emailStart;
  const verify = desktopAccount?.emailVerify;

  const send = async (to: string) => {
    if (!start) return;
    setBusy(true);
    setProblem(null);
    try {
      const a = await start(to);
      if (!a.ok) throw new AccountError(a.status, a.code);
      setSentTo(to);
      setCode('');
    } catch (err) {
      setProblem(codeProblemOf(err));
    } finally {
      setBusy(false);
    }
  };
  const check = async () => {
    if (!verify || !sentTo) return;
    setBusy(true);
    setProblem(null);
    try {
      const a = await verify(sentTo, code.trim());
      if (!a.ok) throw new AccountError(a.status, a.code);
      // Signed in: the app says so (onChange) and the page starts again from there.
    } catch (err) {
      setProblem(codeProblemOf(err));
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {start && verify && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (sentTo) void check();
            else void send(email.trim());
          }}
        >
          <p className="text-center text-sm text-muted-foreground">
            {sentTo ? t('bots.signIn.codeSent', { email: sentTo }) : t('bots.signIn.lead')}
          </p>
          {sentTo ? (
            <Input
              key="code"
              aria-label={t('bots.signIn.code')}
              placeholder={t('bots.signIn.code')}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              className="h-11 text-center text-lg tracking-[0.4em]"
            />
          ) : (
            <Input
              key="email"
              type="email"
              aria-label={t('bots.signIn.email')}
              placeholder={t('bots.signIn.email')}
              autoComplete="email"
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="h-11"
            />
          )}
          {problem && (
            <p className="text-center text-sm text-destructive" role="alert">
              {t(`bots.signIn.error.${problem}`)}
            </p>
          )}
          <Button
            type="submit"
            className="h-11 w-full"
            disabled={busy || (sentTo ? code.length !== 6 : !email.trim())}
          >
            {busy && <Loader2 className="animate-spin" />}
            {sentTo ? t('bots.signIn.verify') : t('bots.signIn.sendCode')}
          </Button>
          {sentTo && (
            <div className="flex justify-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => void send(sentTo)}
              >
                {t('bots.signIn.resend')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setSentTo(null);
                  setProblem(null);
                }}
              >
                {t('bots.signIn.otherEmail')}
              </Button>
            </div>
          )}
        </form>
      )}
      <div className="space-y-2 border-t pt-4 text-center">
        <p className="text-sm text-muted-foreground">
          {waiting ? t('bots.signIn.waiting') : start ? t('bots.signIn.orBrowser') : t('bots.signIn.lead')}
        </p>
        {failed && (
          <p className="text-sm text-destructive" role="alert">
            {t(`bots.signIn.failed.${failed}`)}
          </p>
        )}
        <Button variant={start ? 'secondary' : 'default'} className="w-full" onClick={onSignIn}>
          <ExternalLink />
          {waiting ? t('bots.signIn.again') : t('bots.signIn.button')}
        </Button>
      </div>
    </div>
  );
}

function Notice({ text, children }: { text: string; children?: React.ReactNode }) {
  return (
    <div className="space-y-4 text-center">
      <p className="text-sm text-muted-foreground">{text}</p>
      {children && <div className="flex flex-col gap-2">{children}</div>}
    </div>
  );
}

function ServerList({
  servers,
  onOpen,
  onAdd,
}: {
  servers: ServerEntry[];
  onOpen: (s: ServerEntry) => void;
  onAdd: () => void;
}) {
  const t = useT();
  if (servers.length === 0) {
    return (
      <Notice text={t('bots.none')}>
        <Button onClick={onAdd}>{t('bots.addServer')}</Button>
      </Notice>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-center text-sm text-muted-foreground">{t('bots.pick')}</p>
      <ul className="divide-y overflow-hidden rounded-lg border">
        {servers.map((s) => (
          <li key={s.id}>
            {isNewServer(s.id) ? (
              // The new Leaf Bot server: listed, as it is the person's, but this page cannot open it.
              <div className="flex w-full items-center gap-3 px-4 py-3 text-start">
                <Server className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{s.name}</span>
                  <span className="block text-xs text-muted-foreground">{t('bots.newServer')}</span>
                </span>
              </div>
            ) : (
              <button
                type="button"
                className="flex w-full items-center gap-3 px-4 py-3 text-start hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                onClick={() => onOpen(s)}
              >
                <Server className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{s.name}</span>
                  <span className="block text-xs text-muted-foreground">{t(ROLE[s.role])}</span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" />
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The server answered, but has no person for this account: they were removed there. */
function NoAccess({ onChoose }: { onChoose: () => void }) {
  const t = useT();
  return (
    <div className="flex h-full flex-col items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex justify-center">
          <AppMascot className="size-14" />
        </div>
        <Notice text={t('bots.noAccess')}>
          <Button variant="secondary" onClick={onChoose}>
            {t('bots.otherServer')}
          </Button>
        </Notice>
      </div>
    </div>
  );
}
