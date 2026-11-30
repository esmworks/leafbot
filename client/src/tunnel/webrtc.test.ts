import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectPeer, dataChannel, remoteCandidate } from './webrtc';

/** The relay's side of the signalling socket: what the browser sent, and a way to answer. */
class FakeSocket extends EventTarget {
  static OPEN = 1;
  static last: FakeSocket | null = null;
  readyState = 0;
  sent: { type: string; sdp?: string; candidate?: { candidate: string } | null }[] = [];

  constructor(readonly url: string) {
    super();
    FakeSocket.last = this;
    queueMicrotask(() => {
      this.readyState = FakeSocket.OPEN;
      this.dispatchEvent(new Event('open'));
    });
  }

  send(data: string) {
    this.sent.push(JSON.parse(data));
  }

  close() {
    this.readyState = 3;
  }

  relay(msg: object) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(msg) }));
  }
}

class FakeChannel extends EventTarget {
  readyState = 'connecting';
  binaryType = 'blob';
  bufferedAmountLowThreshold = 0;
  constructor(readonly label: string) {
    super();
  }
}

/** A peer connection that finds the candidates it is told to, and goes no further. */
class FakePeer extends EventTarget {
  static last: FakePeer | null = null;
  localDescription: { sdp: string } | null = null;
  remoteDescription: unknown = null;
  connectionState = 'new';
  constructor() {
    super();
    FakePeer.last = this;
  }
  createDataChannel(label: string) {
    return new FakeChannel(label);
  }
  async createOffer() {
    return { type: 'offer', sdp: 'v=0 offer' };
  }
  async setLocalDescription(d: { sdp: string }) {
    this.localDescription = d;
  }
  find(candidate: string | null) {
    const e = new Event('icecandidate') as Event & { candidate: unknown };
    e.candidate = candidate && { candidate, sdpMid: '0', sdpMLineIndex: 0, usernameFragment: 'u' };
    this.dispatchEvent(e);
  }
  close() {}
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const welcome = {
  type: 'welcome',
  role: 'client',
  hostOnline: false,
  resumeToken: 'r',
  resumeExpiresAt: 0,
  iceServers: [],
  iceServersExpireAt: 0,
};

describe('connectPeer', () => {
  it('sends the offer and its candidates again when the server comes back', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('RTCPeerConnection', FakePeer);
    const peer = connectPeer({ relayUrl: 'wss://relay/v1/signal', ticket: async () => 't', timeoutMs: 1000 });
    peer.catch(() => {});
    await vi.waitFor(() => expect(FakeSocket.last?.readyState).toBe(FakeSocket.OPEN));
    const ws = FakeSocket.last!;
    ws.relay(welcome);
    await vi.waitFor(() => expect(ws.sent.some((m) => m.type === 'offer')).toBe(true));

    // Found while the server was away, so the relay dropped them.
    FakePeer.last!.find('candidate:1 1 udp 1 192.0.2.1 5000 typ relay');
    FakePeer.last!.find(null);
    ws.sent.length = 0;

    ws.relay({ type: 'host-online' });
    expect(ws.sent.map((m) => m.type)).toEqual(['offer', 'ice-candidate', 'ice-candidate']);
    expect(ws.sent[0]!.sdp).toBe('v=0 offer');
    expect(ws.sent[1]!.candidate?.candidate).toContain('192.0.2.1');
    expect(ws.sent[2]!.candidate).toBeNull();
  });
});

describe('remote candidates', () => {
  it('takes the server’s SDP lines in the standard form, with the one media section', () => {
    expect(
      remoteCandidate({
        candidate: 'a=candidate:1 1 UDP 2114977791 198.51.100.7 64045 typ host',
        sdpMid: '0',
      }),
    ).toEqual({
      candidate: 'candidate:1 1 UDP 2114977791 198.51.100.7 64045 typ host',
      sdpMid: '0',
      sdpMLineIndex: 0,
    });
    expect(
      remoteCandidate({
        candidate: 'candidate:2 1 udp 1 192.0.2.1 5000 typ relay',
        sdpMid: null,
        sdpMLineIndex: 0,
        usernameFragment: 'u',
      }),
    ).toEqual({
      candidate: 'candidate:2 1 udp 1 192.0.2.1 5000 typ relay',
      sdpMid: '0',
      sdpMLineIndex: 0,
      usernameFragment: 'u',
    });
  });

  it('tries every candidate when one is refused, and says why an answer was refused', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const added: string[] = [];
    class Picky extends FakePeer {
      async setRemoteDescription(d: unknown) {
        this.remoteDescription = d;
      }
      async addIceCandidate(c: { candidate: string }) {
        if (c.candidate.includes('fddd')) throw new Error('bad candidate');
        added.push(c.candidate);
      }
    }
    vi.stubGlobal('RTCPeerConnection', Picky);
    const peer = connectPeer({ relayUrl: 'wss://relay/v1/signal', ticket: async () => 't', timeoutMs: 1000 });
    peer.catch(() => {});
    await vi.waitFor(() => expect(FakeSocket.last?.readyState).toBe(FakeSocket.OPEN));
    const ws = FakeSocket.last!;
    ws.relay(welcome);
    await vi.waitFor(() => expect(ws.sent.some((m) => m.type === 'offer')).toBe(true));
    ws.relay({
      type: 'ice-candidate',
      candidate: { candidate: 'a=candidate:3 1 UDP 1 fddd::2 1 typ host', sdpMid: '0' },
    });
    ws.relay({
      type: 'ice-candidate',
      candidate: { candidate: 'a=candidate:1 1 UDP 1 198.51.100.7 2 typ host', sdpMid: '0' },
    });
    ws.relay({ type: 'answer', sdp: 'v=0 answer' });
    await vi.waitFor(() => expect(added).toEqual(['candidate:1 1 UDP 1 198.51.100.7 2 typ host']));

    class Refusing extends FakePeer {
      async setRemoteDescription() {
        throw new Error('Failed to set remote answer sdp');
      }
    }
    vi.stubGlobal('RTCPeerConnection', Refusing);
    const second = connectPeer({
      relayUrl: 'wss://relay/v1/signal',
      ticket: async () => 't',
      timeoutMs: 1000,
    });
    await vi.waitFor(() => expect(FakeSocket.last).not.toBe(ws));
    const ws2 = FakeSocket.last!;
    await vi.waitFor(() => expect(ws2.readyState).toBe(FakeSocket.OPEN));
    ws2.relay(welcome);
    await vi.waitFor(() => expect(ws2.sent.some((m) => m.type === 'offer')).toBe(true));
    ws2.relay({ type: 'answer', sdp: 'v=0 answer' });
    await expect(second).rejects.toMatchObject({
      code: 'failed',
      detail: 'answer: Failed to set remote answer sdp',
    });
  });
});

describe('data channels', () => {
  it('keeps a message that came before the channel opened for the first listener', async () => {
    const dc = new FakeChannel('rt');
    const opening = dataChannel(dc as unknown as RTCDataChannel);
    // The server's first word, handed over by the browser ahead of the open event.
    dc.dispatchEvent(new MessageEvent('message', { data: new Uint8Array([1, 2]).buffer }));
    dc.readyState = 'open';
    dc.dispatchEvent(new Event('open'));
    const ch = await opening;
    const got: (string | Uint8Array)[] = [];
    ch.onMessage((m) => got.push(m));
    dc.dispatchEvent(new MessageEvent('message', { data: 'next' }));
    expect(got).toEqual([new Uint8Array([1, 2]), 'next']);
  });
});

describe('restarting ICE on a connection that is up', () => {
  const sdp = (ufrag: string, fingerprint = 'AA:BB') =>
    `v=0\r\na=ice-ufrag:${ufrag}\r\na=fingerprint:sha-256 ${fingerprint}\r\n`;

  /** Plays the stack: a first offer, a restart offer with new credentials, and ICE states set by hand. */
  class Stack extends FakePeer {
    static channel: FakeChannel | null = null;
    iceConnectionState = 'new';
    restartable = true;
    configurations: unknown[] = [];
    override createDataChannel(label: string) {
      return (Stack.channel = new FakeChannel(label));
    }
    override async createOffer(opts?: { iceRestart?: boolean }) {
      return { type: 'offer', sdp: opts?.iceRestart && this.restartable ? sdp('new') : sdp('old') };
    }
    async setRemoteDescription(d: unknown) {
      this.remoteDescription = d;
    }
    getConfiguration() {
      return {};
    }
    setConfiguration(c: unknown) {
      this.configurations.push(c);
    }
    async addIceCandidate() {}
    ice(state: string) {
      this.iceConnectionState = state;
      this.dispatchEvent(new Event('iceconnectionstatechange'));
    }
  }

  const live = {
    ...welcome,
    resumeToken: 'resume-1',
    resumeExpiresAt: Math.floor(Date.now() / 1000) + 600,
    iceServers: [{ urls: ['stun:fresh.example'] }],
  };

  async function connected(extra: Partial<Parameters<typeof connectPeer>[0]> = {}, allow = true) {
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('RTCPeerConnection', Stack);
    Stack.channel = null;
    const changes: (() => void)[] = [];
    const peerP = connectPeer({
      relayUrl: 'wss://relay/v1/signal',
      ticket: async () => 'ticket-1',
      restartTicket: async () => 'ticket-2',
      networkChanges: (cb) => {
        changes.push(cb);
        return () => {};
      },
      restart: { graceMs: 10, windowMs: 2000, settleMs: 10 },
      timeoutMs: 1000,
      ...extra,
    });
    await vi.waitFor(() => expect(FakeSocket.last?.readyState).toBe(FakeSocket.OPEN));
    const ws = FakeSocket.last!;
    ws.relay(live);
    await vi.waitFor(() => expect(ws.sent.some((m) => m.type === 'offer')).toBe(true));
    ws.relay({ type: 'answer', sdp: sdp('server') });
    await vi.waitFor(() => expect(Stack.channel).not.toBeNull());
    Stack.channel!.readyState = 'open';
    Stack.channel!.dispatchEvent(new Event('open'));
    const peer = await peerP;
    let closed = false;
    peer.onClose(() => (closed = true));
    // The server said it can restart ICE (`ice-restart` among its features).
    if (allow) peer.allowRestart?.();
    return { peer, ws, pc: FakePeer.last as Stack, changes, closed: () => closed };
  }

  const reopened = (first: FakeSocket) => FakeSocket.last !== first;

  it('reopens the relay with the resume token, restarts with new credentials and keeps the connection', async () => {
    const { ws, pc, closed } = await connected();
    pc.ice('failed');
    // The connection reports failed too; with its path failed, that is the restart's to deal with.
    pc.connectionState = 'failed';
    pc.dispatchEvent(new Event('connectionstatechange'));
    await vi.waitFor(() => expect(reopened(ws)).toBe(true));
    const ws2 = FakeSocket.last!;
    await vi.waitFor(() => expect(ws2.readyState).toBe(FakeSocket.OPEN));
    expect(ws2.sent[0]).toEqual({ type: 'hello', role: 'client', resume: 'resume-1' });
    ws2.relay({ ...live, resumeToken: 'resume-2' });
    await vi.waitFor(() => expect(ws2.sent.map((m) => m.type)).toEqual(['hello', 'ice-restart', 'offer']));
    expect(ws2.sent[2]!.sdp).toContain('a=ice-ufrag:new');
    // The TURN credentials of the setup are replaced by the relay's new ones.
    expect(pc.configurations).toEqual([{ iceServers: live.iceServers }]);
    ws2.relay({ type: 'answer', sdp: sdp('server2') });
    ws2.relay({
      type: 'ice-candidate',
      candidate: { candidate: 'candidate:1 1 udp 1 192.0.2.1 5 typ host' },
    });
    pc.ice('connected');
    await vi.waitFor(() => expect(ws2.readyState).toBe(3));
    expect(closed()).toBe(false);
  });

  it('asks for a fresh ticket when the resume token ran out, and when the relay refuses it', async () => {
    const stale = await connected();
    // The token's window is over by now.
    stale.ws.relay({ ...live, resumeExpiresAt: Math.floor(Date.now() / 1000) - 1 });
    stale.pc.ice('failed');
    await vi.waitFor(() => expect(reopened(stale.ws)).toBe(true));
    const a = FakeSocket.last!;
    await vi.waitFor(() => expect(a.sent[0]).toEqual({ type: 'hello', role: 'client', ticket: 'ticket-2' }));
    stale.peer.close();

    const refused = await connected();
    refused.pc.ice('failed');
    await vi.waitFor(() => expect(reopened(refused.ws)).toBe(true));
    const b = FakeSocket.last!;
    await vi.waitFor(() => expect(b.sent[0]).toMatchObject({ resume: 'resume-1' }));
    // The relay no longer takes the token: the next socket says hello with a ticket.
    b.dispatchEvent(new CloseEvent('close', { code: 4402 }));
    await vi.waitFor(() => expect(reopened(b)).toBe(true));
    const c = FakeSocket.last!;
    await vi.waitFor(() => expect(c.sent[0]).toEqual({ type: 'hello', role: 'client', ticket: 'ticket-2' }));
    refused.peer.close();
  });

  it('starts on a network change, not only on the stack’s own report', async () => {
    const { ws, pc, changes } = await connected();
    // Not yet noticed by ICE, as with a laptop that just woke up.
    pc.iceConnectionState = 'disconnected';
    changes[0]!();
    await vi.waitFor(() => expect(reopened(ws)).toBe(true));
  });

  it('closes the connection, for the tunnel to open anew, when the other end answers with another certificate', async () => {
    const { ws, pc, closed } = await connected();
    pc.ice('failed');
    await vi.waitFor(() => expect(reopened(ws)).toBe(true));
    const ws2 = FakeSocket.last!;
    await vi.waitFor(() => expect(ws2.readyState).toBe(FakeSocket.OPEN));
    ws2.relay(live);
    await vi.waitFor(() => expect(ws2.sent.some((m) => m.type === 'offer')).toBe(true));
    ws2.relay({ type: 'answer', sdp: sdp('server2', 'FF:FF') });
    await vi.waitFor(() => expect(closed()).toBe(true));
  });

  it('closes the connection when the server cannot restart', async () => {
    const { ws, pc, closed } = await connected();
    pc.ice('failed');
    await vi.waitFor(() => expect(reopened(ws)).toBe(true));
    const ws2 = FakeSocket.last!;
    await vi.waitFor(() => expect(ws2.readyState).toBe(FakeSocket.OPEN));
    ws2.relay(live);
    await vi.waitFor(() => expect(ws2.sent.some((m) => m.type === 'offer')).toBe(true));
    ws2.relay({ type: 'bye', reason: 'no-restart' });
    await vi.waitFor(() => expect(closed()).toBe(true));
  });

  it('does not restart for a server that did not say it can: a failed path closes the connection as before', async () => {
    const { ws, pc, closed, changes } = await connected({}, false);
    expect(changes.length).toBe(0);
    pc.ice('disconnected');
    await new Promise((r) => setTimeout(r, 60));
    expect(closed()).toBe(false);
    expect(FakeSocket.last).toBe(ws);
    pc.ice('failed');
    pc.connectionState = 'failed';
    pc.dispatchEvent(new Event('connectionstatechange'));
    expect(closed()).toBe(true);
    expect(FakeSocket.last).toBe(ws);
  });

  it('closes at once, without the relay, where the stack cannot restart ICE', async () => {
    const { ws, pc, closed } = await connected();
    pc.restartable = false;
    pc.ice('failed');
    await vi.waitFor(() => expect(closed()).toBe(true));
    expect(FakeSocket.last).toBe(ws);
  });

  it('closes a connection that fails for another reason than its path (DTLS) without restarting it', async () => {
    const { ws, pc, closed } = await connected();
    pc.iceConnectionState = 'connected';
    pc.connectionState = 'failed';
    pc.dispatchEvent(new Event('connectionstatechange'));
    expect(closed()).toBe(true);
    expect(FakeSocket.last).toBe(ws);
  });

  it('tells a connection refused because the server takes its own network only', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('RTCPeerConnection', FakePeer);
    const peer = connectPeer({ relayUrl: 'wss://relay/v1/signal', ticket: async () => 't', timeoutMs: 1000 });
    await vi.waitFor(() => expect(FakeSocket.last?.readyState).toBe(FakeSocket.OPEN));
    const ws = FakeSocket.last!;
    ws.relay(welcome);
    await vi.waitFor(() => expect(ws.sent.some((m) => m.type === 'offer')).toBe(true));
    ws.relay({ type: 'bye', reason: 'lan-only' });
    await expect(peer).rejects.toMatchObject({ code: 'lan-only' });

    const other = connectPeer({
      relayUrl: 'wss://relay/v1/signal',
      ticket: async () => 't',
      timeoutMs: 1000,
    });
    await vi.waitFor(() => expect(FakeSocket.last).not.toBe(ws));
    const ws2 = FakeSocket.last!;
    await vi.waitFor(() => expect(ws2.readyState).toBe(FakeSocket.OPEN));
    ws2.relay(welcome);
    await vi.waitFor(() => expect(ws2.sent.some((m) => m.type === 'offer')).toBe(true));
    ws2.relay({ type: 'bye' });
    await expect(other).rejects.toMatchObject({ code: 'busy' });
  });
});
