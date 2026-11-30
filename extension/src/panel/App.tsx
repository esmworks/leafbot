import type { Tunnel, TunnelEndCode } from '@leafbot/client/tunnel';
import { PinChangedError, TunnelError } from '@leafbot/client/tunnel';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { account, AccountError, appUrl, loadToken, type ServerEntry } from '../account';
import { t } from '../i18n';
import { pins, PIN_SCOPE } from '../pins';
import { openServer } from '../tunnel';
import { Home } from './Home';
import { reopenDelay, SETTLED_MS } from './reopen';
import { loadStored, saveServer, type Stored } from './stored';

type State =
  | { at: 'loading' }
  | { at: 'signIn' }
  | { at: 'servers'; servers: ServerEntry[] | null; error: string | null }
  | { at: 'opening'; server: ServerEntry }
  | { at: 'open'; server: ServerEntry; tunnel: Tunnel }
  | { at: 'failed'; server: ServerEntry; message: string }
  | { at: 'identity'; server: ServerEntry; change: PinChangedError };

/** What a tunnel that did not open, or ended, means to the person. */
function tunnelText(err: unknown): string {
  const code: TunnelEndCode | null = err instanceof TunnelError ? err.code : null;
  if (code === 'closed') return t('connect.lost');
  if (code === 'outdated') return t('connect.outdated');
  if (err instanceof AccountError && err.status === 0) return t('connect.accountUnreachable');
  return t('connect.failed', { code: code ?? (err instanceof Error ? err.message : String(err)) });
}

export function App() {
  const [state, setState] = useState<State>({ at: 'loading' });
  const [stored, setStored] = useState<Stored | null>(null);

  // Each opening is numbered, so one that finishes after the person moved on is dropped.
  const attempt = useRef(0);
  // `open` itself, for the reopening its own tunnel's end asks for.
  const reopen = useRef<(server: ServerEntry, reopened: number) => void>(() => {});
  // Declared before the tunnel's own cleanup, so the end that closing it brings opens nothing more.
  useEffect(
    () => () => {
      attempt.current++;
    },
    [],
  );

  const open = useCallback((server: ServerEntry, reopened = 0) => {
    const mine = ++attempt.current;
    let ended: TunnelEndCode | null = null;
    // When the tunnel was handed over, so a drop after it worked a while is opened again by itself.
    let openedAt: number | null = null;
    const failed = (message: string): State => ({ at: 'failed', server, message });
    setState({ at: 'opening', server });
    void saveServer(server.id);
    openServer(server, (code) => {
      // An end before the tunnel was handed over is read when it is.
      ended = code;
      if (attempt.current !== mine) return;
      const delay = openedAt === null ? null : reopenDelay(code, Date.now() - openedAt, reopened);
      if (delay !== null) {
        const next = Date.now() - (openedAt ?? 0) >= SETTLED_MS ? 1 : reopened + 1;
        setState({ at: 'opening', server });
        setTimeout(() => {
          if (attempt.current === mine) reopen.current(server, next);
        }, delay);
        return;
      }
      setState((s) =>
        s.at === 'open' && s.server.id === server.id ? failed(tunnelText(new TunnelError(code))) : s,
      );
    }).then(
      (tunnel) => {
        if (attempt.current !== mine) return tunnel.close();
        if (ended) {
          tunnel.close();
          return setState(failed(tunnelText(new TunnelError(ended))));
        }
        openedAt = Date.now();
        setState({ at: 'open', server, tunnel });
      },
      (err: unknown) => {
        if (attempt.current !== mine) return;
        if (err instanceof AccountError && err.status === 401) return setState({ at: 'signIn' });
        if (err instanceof PinChangedError) return setState({ at: 'identity', server, change: err });
        setState(failed(tunnelText(err)));
      },
    );
  }, []);

  useEffect(() => {
    reopen.current = open;
  }, [open]);

  // The servers of the account; the one opened last, or the only one, opens at once.
  const list = useCallback(
    (auto: boolean) => {
      attempt.current++;
      setState({ at: 'servers', servers: null, error: null });
      void Promise.all([account.servers(), loadStored()]).then(
        ([servers, kept]) => {
          setStored(kept);
          // A server the account no longer lists is no longer pinned.
          void pins.keepOnly(
            PIN_SCOPE,
            servers.map((s) => s.id),
          );
          const pick =
            servers.find((s) => s.id === kept.server) ?? (servers.length === 1 ? servers[0] : null);
          if (auto && pick) return open(pick);
          setState({ at: 'servers', servers, error: null });
        },
        (err: unknown) => {
          if (err instanceof AccountError && err.status === 401) return setState({ at: 'signIn' });
          setState({ at: 'servers', servers: [], error: t('connect.accountUnreachable') });
        },
      );
    },
    [open],
  );

  useEffect(() => {
    void loadToken().then((token) => (token ? list(true) : setState({ at: 'signIn' })));
  }, [list]);

  // The tunnel ends with the panel.
  const tunnel = state.at === 'open' ? state.tunnel : null;
  useEffect(() => () => tunnel?.close(), [tunnel]);

  const signOut = () => {
    attempt.current++;
    void saveServer(null)
      .then(() => account.signOut())
      .then(() => setState({ at: 'signIn' }));
  };

  switch (state.at) {
    case 'loading':
      return null;
    case 'signIn':
      return <SignIn onSignedIn={() => list(true)} />;
    case 'servers':
      return (
        <div className="connect">
          <h1>{t('servers.title')}</h1>
          {state.servers === null && <p>{t('connect.going')}</p>}
          {state.servers?.length === 0 && !state.error && <p>{t('servers.empty')}</p>}
          {state.servers?.map((s) => (
            <button key={s.id} type="button" className="primary" onClick={() => open(s)}>
              {s.name}
            </button>
          ))}
          {state.error && <p className="error">{state.error}</p>}
          <button type="button" className="link quiet" onClick={signOut}>
            {t('connect.signOut')}
          </button>
        </div>
      );
    case 'opening':
      return (
        <div className="connect">
          <h1>{state.server.name}</h1>
          <p>{t('connect.going')}</p>
        </div>
      );
    case 'failed':
      return (
        <div className="connect">
          <h1>{state.server.name}</h1>
          <p className="error">{state.message}</p>
          <button type="button" className="primary" onClick={() => open(state.server)}>
            {t('connect.retry')}
          </button>
          <button type="button" className="link quiet" onClick={() => list(false)}>
            {t('connect.otherServer')}
          </button>
        </div>
      );
    case 'identity':
      return (
        <div className="connect">
          <h1>{t('identity.title')}</h1>
          <p>{t('identity.lead', { name: state.server.name })}</p>
          <p>
            <small>{t('identity.before')}</small>
            <br />
            <code>{state.change.oldFingerprint}</code>
          </p>
          <p>
            <small>{t('identity.now')}</small>
            <br />
            <code>{state.change.newFingerprint}</code>
          </p>
          <p>
            <small>{t('identity.why', { name: state.server.name })}</small>
          </p>
          <button
            type="button"
            className="primary"
            onClick={() =>
              void pins.pin(PIN_SCOPE, state.server.id, state.change.newKey).then(() => open(state.server))
            }
          >
            {t('identity.trust')}
          </button>
          <button type="button" className="link quiet" onClick={() => list(false)}>
            {t('identity.cancel')}
          </button>
        </div>
      );
    case 'open':
      return (
        <Home
          key={state.server.id}
          tunnel={state.tunnel}
          appUrl={appUrl(state.server.id)}
          sharing={stored?.sharing ?? false}
          onDisconnect={() => {
            state.tunnel.close();
            list(false);
          }}
        />
      );
  }
}

/** Signs this Chrome in to the person's Leaf Bot account with a code from a device signed in. */
function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;
    setBusy(true);
    setError(null);
    account
      .redeem(code)
      .then(onSignedIn, (err: unknown) => {
        const status = err instanceof AccountError ? err.status : 0;
        setError(
          status === 0
            ? t('connect.accountUnreachable')
            : status === 429
              ? t('connect.tooMany')
              : t('connect.badCode'),
        );
      })
      .finally(() => setBusy(false));
  };

  return (
    <form className="connect" onSubmit={submit}>
      <h1>{t('connect.title')}</h1>
      <label>
        <span>{t('connect.code')}</span>
        <input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" />
        <small>{t('connect.codeHint')}</small>
      </label>
      {error && <p className="error">{error}</p>}
      <button type="submit" className="primary" disabled={busy}>
        {busy ? t('connect.going') : t('connect.go')}
      </button>
    </form>
  );
}
