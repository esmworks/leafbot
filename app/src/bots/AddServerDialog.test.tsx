import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServerEntry } from './account';
import {
  AddServerDialog,
  installCommand,
  installLines,
  JOIN_POLL_MS,
  type AddServerDialogProps,
} from './AddServerDialog';

const installCode = vi.fn<(name: string) => Promise<string>>();
const openWebsite = vi.fn();
vi.mock('./account', () => ({
  account: { installCode: (name: string) => installCode(name) },
  openWebsite: (path: string) => openWebsite(path),
}));

const CODE = 'ABCDE-FGHJK-LMNPQ-RSTUV';
const office: ServerEntry = { id: 's1', name: 'Office', role: 'owner', publicKey: 'k1', seenAt: 1 };
const vps: ServerEntry = { id: 's2', name: 'Hetzner VPS', role: 'owner', publicKey: 'k2', seenAt: 2 };
const here: ServerEntry = {
  id: 'this-computer',
  name: 'This computer',
  role: 'owner',
  publicKey: '',
  seenAt: 0,
};

function props(over: Partial<AddServerDialogProps> = {}): AddServerDialogProps {
  return {
    open: true,
    onOpenChange: vi.fn(),
    servers: [office],
    startHere: null,
    setupByBot: null,
    makesCode: true,
    refresh: vi.fn(),
    onOpen: vi.fn(),
    ...over,
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  installCode.mockReset();
  openWebsite.mockReset();
});

describe('the install command', () => {
  it('carries the code in a line before the script, not as an argument, in the language shown', () => {
    expect(installCommand(CODE, 'tr')).toBe(
      `{ echo LEAFBOT_INSTALL_CODE=${CODE}; curl -fsSL https://raw.githubusercontent.com/esmworks/leafbot/main/docker/install.sh; } | sudo bash -s -- --lang tr`,
    );
    // The script speaks Turkish and English only.
    expect(installCommand(CODE, 'de')).toMatch(/--lang en$/);
  });

  it('is shown over short lines that still run as the one line does', () => {
    const lines = installLines(CODE, 'tr');
    // Short enough to read whole in the dialog, without scrolling sideways.
    for (const line of lines.split('\n')) expect(line.length).toBeLessThanOrEqual(80);
    // A backslash at a line's end joins it to the next, as the shell reads it.
    expect(lines.replace(/ \\\n */g, ' ')).toBe(installCommand(CODE, 'tr'));
  });
});

describe('adding a server', () => {
  it('goes straight to the command where this computer cannot start a server from here', async () => {
    installCode.mockResolvedValue(CODE);
    render(<AddServerDialog {...props()} />);
    expect(await screen.findByText(new RegExp(`LEAFBOT_INSTALL_CODE=${CODE}`))).toBeTruthy();
    expect(screen.queryByText('On this computer')).toBeNull();
    expect(screen.getByText('Waiting for your server…')).toBeTruthy();
    // The setup bot is offered only where this computer runs a server to hold it.
    expect(screen.queryByText('Let the setup bot install it')).toBeNull();
  });

  it('reads the list again while it waits, and offers the server that joined', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    installCode.mockResolvedValue(CODE);
    const p = props();
    const { rerender } = render(<AddServerDialog {...p} />);
    await screen.findByText(new RegExp(CODE));
    await act(() => vi.advanceTimersByTimeAsync(JOIN_POLL_MS));
    expect(p.refresh).toHaveBeenCalled();

    // This computer's server showing up is not the one the command installed.
    rerender(<AddServerDialog {...p} servers={[here, office]} />);
    expect(screen.queryByText(/is connected/)).toBeNull();

    rerender(<AddServerDialog {...p} servers={[here, office, vps]} />);
    expect(screen.getByText('Hetzner VPS is connected')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(p.onOpen).toHaveBeenCalledWith(vps);
    expect(p.onOpenChange).toHaveBeenCalledWith(false);
  });

  it('says when no code could be made and asks again', async () => {
    installCode.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(CODE);
    render(<AddServerDialog {...props()} />);
    expect(
      await screen.findByText('The command couldn’t be made. Check the internet connection.'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(new RegExp(CODE))).toBeTruthy();
  });

  it('asks where first when this computer can run a server, and starts it there without a code', async () => {
    let started!: () => void;
    const startHere = vi.fn(() => new Promise<void>((done) => (started = done)));
    const p = props({ startHere });
    render(<AddServerDialog {...p} />);
    expect(screen.getByText('Where should your bots run?')).toBeTruthy();
    fireEvent.click(screen.getByText('On this computer'));
    expect(screen.getByText('Starting this computer’s server…')).toBeTruthy();
    expect(installCode).not.toHaveBeenCalled();
    await act(async () => started());
    expect(p.onOpenChange).toHaveBeenCalledWith(false);
  });

  it('says when this computer’s server did not start, and goes back to the choice', async () => {
    const p = props({ startHere: vi.fn().mockRejectedValue(new Error('not started')) });
    render(<AddServerDialog {...p} />);
    fireEvent.click(screen.getByText('On this computer'));
    expect(await screen.findByText(/couldn’t start/)).toBeTruthy();
    expect(p.onOpenChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByText('On another machine')).toBeTruthy();
  });

  it('offers the setup bot beside the command where this computer runs a server', async () => {
    installCode.mockResolvedValue(CODE);
    const setupByBot = vi.fn();
    const p = props({ setupByBot, servers: [here, office] });
    render(<AddServerDialog {...p} />);
    fireEvent.click(await screen.findByText('Let the setup bot install it'));
    expect(p.onOpenChange).toHaveBeenCalledWith(false);
    expect(setupByBot).toHaveBeenCalled();
  });

  it('sends to the website’s install page where no code can be had here, with no error', () => {
    render(<AddServerDialog {...props({ makesCode: false })} />);
    expect(installCode).not.toHaveBeenCalled();
    expect(screen.queryByText(/Check the internet connection/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open the install page' }));
    expect(openWebsite).toHaveBeenCalledWith('/setup');
  });

  it('keeps the website’s install page in reach', async () => {
    installCode.mockResolvedValue(CODE);
    render(<AddServerDialog {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Install page' }));
    await waitFor(() => expect(openWebsite).toHaveBeenCalledWith('/setup'));
  });
});
