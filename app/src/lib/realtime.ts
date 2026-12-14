import { type RefreshScope, streamEnded } from '@leafbot/shared';
import type { QueryClient } from '@tanstack/react-query';
import { io } from 'socket.io-client';
import { toast } from 'sonner';
import { getT } from '@/i18n';
import { coalescedInvalidate } from './coalescedInvalidate';
import { stepConnection } from './connection';
import { createBatcher } from './deltaBatch';
import { browserSocketClosed, onBrowserReconnect, useBrowsers } from './browser';
import { computerSocketClosed, onComputerReconnect, useComputers } from './computer';
import { catchUp, catchUpWatched } from './liveCatchUp';
import { notice, watchAnswered } from './notify';
import { watchOutbox } from './outbox';
import { type StreamPiece, useUi } from './store';
import { restartTyping } from './typewriter';
import { currentTunnel } from './transport';
import { type AppSocket, tunnelSocket } from './tunnelSocket';
import { serverBuild } from './update';
import { reportViewing } from './viewing';

/**
 * Realtime channel. Pushes only say what changed; lasting state is always refetched over HTTP.
 * The session cookie authenticates the connection (same origin).
 */
export function connectRealtime(qc: QueryClient, opts: { notices?: boolean } = {}): () => void {
  const tunnel = currentTunnel();
  const s: AppSocket = tunnel
    ? tunnelSocket(tunnel)
    : io({
        path: '/socket.io',
        transports: ['websocket'],
        withCredentials: true,
      });
  let bootId: string | null = null;
  const ui = useUi.getState;
  // The sidebar summary is touched by every turn of every bot; it is refetched once for a burst.
  const inv = coalescedInvalidate(qc, new Set(['summaries']));
  const stopWatching = watchAnswered(qc);
  const outbox = watchOutbox(qc);
  // A page inside the phone app shows no conversation, and the phone is its own notifier anyway.
  const stopViewing = opts.notices !== false ? reportViewing(s) : () => {};
  // Words arrive far faster than the screen can show them: they are applied once per frame.
  const deltas = createBatcher<StreamPiece>((pieces) => {
    // The earlier attempt's words go: the new ones are typed from their own start.
    for (const p of pieces) if (p.restart) restartTyping(p.turnId);
    // Words before these went missing: what the bot has written so far is fetched.
    for (const threadId of ui().appendStreams(pieces)) catchUp(threadId);
    for (const threadId of new Set(pieces.map((p) => p.threadId))) ui().markWriting(threadId);
  });

  s.on('connect', () => {
    ui().setConnection(stepConnection(ui().connection, { type: 'connect' }).state);
    onBrowserReconnect(s);
    onComputerReconnect(s);
    outbox.flush();
  });
  s.on('disconnect', (reason) => {
    deltas.flush();
    const next = stepConnection(ui().connection, {
      type: 'disconnect',
      at: Date.now(),
      serverClosed: reason === 'io server disconnect',
    });
    ui().setConnection(next.state);
    // A server shutting down (a restart, a redeploy) drops every socket itself, and Socket.IO does
    // not retry that on its own; reconnecting here falls into the usual backoff until it is back.
    if (next.effects.includes('reconnect')) s.connect();
  });
  s.on('hello', (e) => {
    deltas.flush();
    // Reconnects can miss events; a new boot means every cached view is stale.
    if (bootId !== null) ui().resetLive();
    bootId = e.bootId;
    serverBuild(e.buildId);
    void qc.invalidateQueries();
    // A reply being written while the socket was down is brought in from where it is now.
    catchUpWatched();
  });
  s.on('refresh', (e) => refresh(e, inv));
  s.on('delta', (e) => deltas.push(e));
  s.on('tool', (e) => {
    deltas.flush();
    ui().setTool(e.threadId, e.tool);
  });
  s.on('turn', (e) => {
    // The turn's own words are shown before its end is.
    deltas.flush();
    ui().setState(e.threadId, e.state, e.held === 'memory');
    if (e.state !== 'running') ui().setTool(e.threadId, null);
    inv('summaries');
    void qc.invalidateQueries({ queryKey: ['threads', e.botId] });
    // Who speaks in a room changes with every turn there.
    void qc.invalidateQueries({ queryKey: ['rooms'] });
    if (e.state === 'idle') {
      void qc.invalidateQueries({ queryKey: ['library', e.botId] });
      // A file open in the preview may have been rewritten by the turn that just ended.
      void qc.invalidateQueries({ queryKey: ['file-text', e.botId] });
    }
    // The streamed turn ended, though the next may already run: its text goes once the saved
    // message is in the cache. Left in place, it would stand for the next turn's reply and hide
    // that the bot is at work.
    const stream = ui().streams[e.threadId];
    if (stream && streamEnded(stream.turnId, e)) {
      void qc.refetchQueries({ queryKey: ['messages', e.threadId] }).then(() => {
        ui().dropStream(e.threadId, stream.turnId);
      });
    } else if (e.state === 'idle') {
      void qc.refetchQueries({ queryKey: ['messages', e.threadId] });
    }
  });
  // A page inside the phone app leaves sounds and notifications to the phone.
  if (opts.notices !== false) s.on('notice', (e) => notice(qc, e));
  s.on('browser:state', (e) => useBrowsers.getState().setState(e));
  s.on('browser:frame', (e) => useBrowsers.getState().setFrame(e));
  s.on('computer:state', (e) => useComputers.getState().setState(e));
  s.on('connect_error', (err) => {
    // The refusal is worded in either language; both name the access key.
    if (/anahtar|access key/i.test(err.message)) ui().setAuthed(false);
  });
  return () => {
    stopWatching();
    stopViewing();
    outbox.stop();
    deltas.cancel();
    inv.cancel();
    s.removeAllListeners();
    s.close();
    browserSocketClosed(s);
    computerSocketClosed(s);
  };
}

function refresh(e: RefreshScope, inv: (...queryKey: unknown[]) => void) {
  switch (e.scope) {
    case 'bots':
      inv('bots');
      inv('summaries');
      break;
    case 'groups':
      inv('groups');
      inv('space-requests');
      break;
    case 'rooms':
      inv('rooms');
      break;
    case 'threads':
      inv('threads', e.botId);
      inv('summaries');
      break;
    case 'thread':
      // A room's list entry shows its latest line and who speaks.
      inv('rooms');
      inv('meetings', e.threadId);
      inv('messages', e.threadId);
      inv('turn-changes', e.threadId);
      inv('thread', e.threadId);
      inv('threads', e.botId);
      inv('summaries');
      inv('job');
      break;
    case 'approvals':
      inv('approvals');
      inv('second-yes');
      inv('summaries');
      // An answered card counts toward ways to ask less.
      inv('suggestions');
      break;
    case 'memory':
      inv('memory');
      break;
    case 'reads':
      // Read, or set back to unread, on another device of the person.
      inv('summaries');
      break;
    case 'mutes':
      // Muted, or turned on again, on one of the person's devices.
      inv('summaries');
      break;
    case 'pageApps':
      // Saved by a bot, or saved, renamed or removed on another device of the person.
      inv('page-apps');
      inv('page-app');
      inv('page-app-of');
      break;
    case 'speech':
      // Voice, speed or language changed on another device, or by a bot in the chat: read aloud from now on as set.
      inv('speech-prefs');
      break;
    case 'routineMade': {
      // Set up while the person may be reading something else; the routine is a click away.
      const open = useUi.getState().routine;
      if (open?.routineId === e.routineId) break;
      toast.success(getT()('routines.made', { name: e.name }), {
        id: `routine-${e.routineId}`,
        action: {
          label: getT()('routines.madeOpen'),
          onClick: () => useUi.getState().openRoutine({ botId: e.botId, routineId: e.routineId }),
        },
      });
      break;
    }
    case 'routines':
      inv('routines');
      // A routine's instruction may have changed, by a bot or on another device.
      inv('routine-revisions');
      inv('routine-versions');
      inv('routine-rehearsals');
      inv('routine-replayable');
      // A run that ended, or a routine changed, changes how it stands.
      inv('routine-health');
      inv('summaries');
      // A run's line in a conversation shows how the run stands.
      inv('messages');
      break;
    case 'promises':
      inv('promises');
      break;
    case 'routineSuggestions':
      inv('routine-suggestions');
      break;
    case 'skillSuggestions':
      inv('skill-suggestions');
      break;
    case 'rules':
      inv('rules');
      inv('suggestions');
      break;
    case 'vault':
      inv('vault');
      break;
    case 'skills':
      inv('skills');
      break;
    case 'connections':
      inv('connections');
      break;
    case 'channels':
      inv('telegram');
      inv('whatsapp');
      inv('slack');
      inv('slack-link');
      inv('discord');
      inv('teams');
      inv('teams-link');
      break;
    case 'tickets':
      inv('tickets');
      break;
    case 'evaluations':
      inv('evaluations', e.botId);
      break;
    case 'tables':
      inv('tables', e.botId);
      inv('table-rows');
      // A dashboard's table tiles are worked out from the rows as they are now.
      inv('dashboard');
      break;
    case 'dashboards':
      inv('dashboards');
      inv('dashboard');
      break;
    case 'actions':
      inv('actions', e.botId);
      break;
    case 'info':
      inv('info');
      inv('providers');
      inv('accounts');
      // The model catalog came in: lists fill in with names and new models.
      inv('provider-models');
      break;
    case 'plan':
      inv('plan-usage');
      inv('usage');
      break;
    case 'people':
      inv('people');
      inv('newcomers');
      // A changed role changes what this device may do.
      inv('session');
      inv('bots');
      break;
  }
}
