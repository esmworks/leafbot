import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useServerHost } from '@/lib/serverSwitch';
import { AccountCard } from './ProfileTab';

// The desktop bridge is read when the module loads; each test sets what the shell offers.
const bridge = vi.hoisted(() => ({
  desktop: null as null | { account?: { signOut?: () => Promise<void> } },
}));
vi.mock('@/lib/desktop', () => bridge);
vi.mock('@/lib/queries', () => ({ useSettings: () => ({ data: undefined }) }));
vi.mock('./SettingsPage', () => ({
  Card: ({ title, children }: { title: string; children: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
  Row: ({ label, hint, children }: { label: string; hint?: string; children?: ReactNode }) => (
    <div>
      {label} {hint} {children}
    </div>
  ),
  useSaveSettings: () => ({ mutate: vi.fn() }),
}));
vi.mock('./ConnectionServers', () => ({
  AccountSignOutButton: () => <button>sign out button</button>,
  AccountSignOutRow: () => <p>sign out row</p>,
}));
vi.mock('./SlackCards', () => ({ SlackLinkCard: () => null }));
vi.mock('./TeamsCards', () => ({ TeamsLinkCard: () => null }));

function host(email?: string | null) {
  useServerHost.setState({
    host: { servers: [], choose: vi.fn(), add: vi.fn(), refresh: vi.fn(), email },
  });
}

afterEach(() => {
  cleanup();
  useServerHost.setState({ host: null });
  bridge.desktop = null;
});

describe('the account on the profile page', () => {
  it('shows the signed-in address with the desktop sign-out beside it', () => {
    bridge.desktop = { account: { signOut: vi.fn() } };
    host('kisi@example.com');
    render(<AccountCard />);
    expect(screen.getByLabelText('Leaf Bot account')).toBeTruthy();
    expect(screen.getByText('kisi@example.com')).toBeTruthy();
    expect(screen.getByText('sign out button')).toBeTruthy();
  });

  it('shows the address alone on the website, which has no sign-out to call', () => {
    host('kisi@example.com');
    render(<AccountCard />);
    expect(screen.getByText('kisi@example.com')).toBeTruthy();
    expect(screen.queryByText('sign out button')).toBeNull();
  });

  it('keeps the desktop sign-out when the address could not be read', () => {
    bridge.desktop = { account: { signOut: vi.fn() } };
    host(null);
    render(<AccountCard />);
    expect(screen.getByText('sign out row')).toBeTruthy();
  });

  it('is left out on a server opened at its own address, which has no account', () => {
    bridge.desktop = { account: { signOut: vi.fn() } };
    render(<AccountCard />);
    expect(screen.queryByLabelText('Leaf Bot account')).toBeNull();
  });
});
