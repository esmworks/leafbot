/**
 * When a WebRTC connection that was up loses its path (Wi-Fi to mobile data, a laptop waking up),
 * tearing the tunnel down and opening it again drops everything in flight on it. Restarting ICE
 * finds a new path for the same connection, so its channels and their state stay. This decides when
 * to try and when to stop trying; what a restart does on the wire is the caller's (`attempt`).
 */

/** The ICE states of `RTCPeerConnection.iceConnectionState` this cares about. */
export type IceState = 'new' | 'checking' | 'connected' | 'completed' | 'disconnected' | 'failed' | 'closed';

export interface RestartOptions {
  /**
   * One restart. Resolves once the connection is back, rejects when it cannot be restarted (the
   * other side refused, no relay). It must stop when `signal` aborts: the window ended or the
   * connection closed.
   */
  attempt(signal: AbortSignal): Promise<void>;
  /** Restarts are not enough: the caller closes the connection and the tunnel opens anew. */
  giveUp(): void;
  /** Restarts one connection may use in all, so a path that keeps failing ends in a rebuild. */
  maxRestarts?: number;
  /** How long a `disconnected` connection gets to come back by itself before a restart, in ms. */
  graceMs?: number;
  /** How long one restart has to bring the connection back, in ms. */
  windowMs?: number;
  /** How long network change reports are gathered before one restart, in ms. */
  settleMs?: number;
}

export const MAX_RESTARTS = 10;
export const RESTART_GRACE_MS = 4_000;
export const RESTART_WINDOW_MS = 15_000;
const SETTLE_MS = 1_000;

type Phase = 'up' | 'waiting' | 'restarting' | 'over';

/**
 * Follows one connection: `up`, `waiting` (a restart is due after a grace or a settling pause),
 * `restarting` (one at a time, within a window) and `over` (given up or stopped). Each restart
 * counts against the connection's budget whether it works or not.
 */
export class IceRecovery {
  private phase: Phase = 'up';
  private used = 0;
  private ice: IceState = 'new';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private run: AbortController | null = null;

  constructor(private o: RestartOptions) {}

  /** Whether a restart is under way or due, so what waits on the connection should wait as well. */
  get recovering(): boolean {
    return this.phase === 'waiting' || this.phase === 'restarting';
  }

  /** Restarts made so far. */
  get restarts(): number {
    return this.used;
  }

  /** The connection's ICE state changed. */
  state(s: IceState) {
    this.ice = s;
    if (this.phase === 'over') return;
    if (s === 'connected' || s === 'completed') {
      // Back without help: a pending restart is not needed. One under way ends when its attempt does.
      if (this.phase === 'waiting') this.reset('up');
      return;
    }
    if (s === 'closed') return this.stop();
    if (this.phase !== 'up') return;
    if (s === 'failed') this.start();
    else if (s === 'disconnected') this.wait(this.o.graceMs ?? RESTART_GRACE_MS);
  }

  /**
   * The platform reports that the network changed. A burst of reports makes one restart; a connection
   * that is up and healthy is left alone, as it tells by itself when it is not.
   */
  networkChanged() {
    if (this.phase !== 'up' && this.phase !== 'waiting') return;
    if (this.phase === 'up' && (this.ice === 'connected' || this.ice === 'completed')) {
      // A change that leaves the path working is not a reason to restart, but one that broke it often
      // shows only after a moment: look again once the burst of reports has passed.
      return this.wait(this.o.settleMs ?? SETTLE_MS, true);
    }
    this.wait(this.o.settleMs ?? SETTLE_MS);
  }

  /** The connection closed: nothing to recover. */
  stop() {
    this.reset('over');
  }

  private wait(ms: number, onlyIfBroken = false) {
    if (this.timer) clearTimeout(this.timer);
    this.phase = 'waiting';
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.phase !== 'waiting') return;
      if (onlyIfBroken && (this.ice === 'connected' || this.ice === 'completed')) return this.reset('up');
      this.start();
    }, ms);
  }

  private reset(phase: Phase) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.phase = phase;
    if (phase === 'over') this.run?.abort();
    if (phase === 'over' || phase === 'up') this.run = null;
  }

  private start() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.phase === 'restarting' || this.phase === 'over') return;
    if (this.used >= (this.o.maxRestarts ?? MAX_RESTARTS)) return this.fail();
    this.used++;
    this.phase = 'restarting';
    const run = (this.run = new AbortController());
    const window = setTimeout(() => {
      if (this.run === run) this.fail();
    }, this.o.windowMs ?? RESTART_WINDOW_MS);
    this.o.attempt(run.signal).then(
      () => {
        clearTimeout(window);
        if (this.run !== run || this.phase !== 'restarting') return;
        this.run = null;
        // The path may have broken again while the restart finished.
        this.phase = 'up';
        if (this.ice === 'disconnected') this.wait(this.o.graceMs ?? RESTART_GRACE_MS);
        else if (this.ice === 'failed') this.start();
      },
      () => {
        clearTimeout(window);
        if (this.run === run) this.fail();
      },
    );
  }

  private fail() {
    this.reset('over');
    this.o.giveUp();
  }
}
