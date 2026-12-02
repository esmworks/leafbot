import type { AiAccount } from '@leafbot/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountPicker, BackupAccounts } from './AccountPicker';

const account = (id: string, provider: string, label: string, isDefault = false): AiAccount => ({
  id,
  provider,
  label,
  kind: 'token',
  hint: null,
  isDefault,
  createdAt: '2026-11-18T00:00:00.000Z',
});

function show(
  accounts: AiAccount[],
  opts: { provider?: string | null; role?: string; value?: string; hadAccount?: boolean } = {},
) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(['accounts'], accounts);
  qc.setQueryData(['session'], { user: { id: 'u', role: opts.role ?? 'owner' } });
  return render(
    <QueryClientProvider client={qc}>
      <AccountPicker
        provider={opts.provider === undefined ? 'claude' : opts.provider}
        value={opts.value ?? ''}
        hadAccount={opts.hadAccount ?? false}
        onChange={() => {}}
      />
    </QueryClientProvider>,
  );
}

describe('the bot form’s account picker', () => {
  afterEach(cleanup);

  it('is not shown while the provider has one account, or none', () => {
    show([account('a', 'claude', 'Work', true)]);
    expect(screen.queryByText('Account')).toBeNull();
    cleanup();
    show([]);
    expect(screen.queryByText('Account')).toBeNull();
  });

  it('is shown once the bot’s provider has two accounts, with the default named', () => {
    show([account('a', 'claude', 'Work', true), account('b', 'claude', 'Personal')]);
    expect(screen.getByText('Account')).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Account' }).textContent).toBe('Default (Work)');
  });

  it('counts only the bot’s own provider: two Claude accounts do not show for a ChatGPT bot, nor for a coding agent', () => {
    const two = [account('a', 'claude', 'Work', true), account('b', 'claude', 'Personal')];
    show(two, { provider: 'openai' });
    expect(screen.queryByText('Account')).toBeNull();
    cleanup();
    show(two, { provider: null });
    expect(screen.queryByText('Account')).toBeNull();
  });

  it('offers ChatGPT sign-ins kept from before to no bot, and Codex’s plans to a Codex bot', () => {
    show([account('a', 'openai', 'Work', true), account('b', 'openai', 'Home')], { provider: 'openai' });
    expect(screen.queryByText('Account')).toBeNull();
    cleanup();
    show([account('a', 'codex', 'Work', true), account('b', 'codex', 'Home')], { provider: 'codex' });
    expect(screen.getByText('Account')).toBeTruthy();
  });

  it('is for those who look after the server: the accounts are the server’s', () => {
    show([account('a', 'claude', 'Work', true), account('b', 'claude', 'Personal')], { role: 'member' });
    expect(screen.queryByText('Account')).toBeNull();
  });

  it('shows the chosen account, and says so when the one chosen before was removed', () => {
    const two = [account('a', 'claude', 'Work', true), account('b', 'claude', 'Personal')];
    show(two, { value: 'b', hadAccount: true });
    expect(screen.getByRole('combobox', { name: 'Account' }).textContent).toBe('Personal');
    cleanup();
    show(two, { value: 'gone', hadAccount: true });
    expect(screen.getByRole('combobox', { name: 'Account' }).textContent).toBe('Default (Work)');
    expect(screen.getByText(/was removed; this bot runs on the default account/)).toBeTruthy();
  });
});

describe('the bot form’s backup accounts', () => {
  afterEach(cleanup);

  function backups(accounts: AiAccount[], own: string, value: string[], onChange: (ids: string[]) => void) {
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    qc.setQueryData(['accounts'], accounts);
    qc.setQueryData(['session'], { user: { id: 'u', role: 'owner' } });
    return render(
      <QueryClientProvider client={qc}>
        <BackupAccounts own={own} value={value} onChange={onChange} />
      </QueryClientProvider>,
    );
  }

  it('lists the other Claude accounts, never the bot’s own, and keeps the account list’s order', () => {
    let saved: string[] = [];
    backups(
      [
        account('a', 'claude', 'Work', true),
        account('b', 'claude', 'Home'),
        account('c', 'claude', 'Spare'),
        account('o', 'openai', 'ChatGPT'),
      ],
      '',
      ['c'],
      (ids) => (saved = ids),
    );
    expect(screen.queryByRole('switch', { name: 'Work' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'ChatGPT' })).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Home' }));
    expect(saved).toEqual(['b', 'c']);
  });

  it('is not shown with a single Claude account', () => {
    backups([account('a', 'claude', 'Work', true)], '', [], () => {});
    expect(screen.queryByRole('switch')).toBeNull();
  });
});
