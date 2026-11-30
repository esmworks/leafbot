import type { BrowserState } from '@leafbot/shared';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { T } from '@/i18n';
import { browserActivity, TabStrip } from './BrowserChrome';

afterEach(cleanup);

const state: BrowserState = {
  botId: 'b1',
  status: 'user',
  url: 'https://a.example/x',
  title: 'Sayfa A',
  tabs: 2,
  tabList: [
    { id: 't1', url: 'https://a.example/x', title: 'Sayfa A', active: true },
    { id: 't2', url: 'https://b.example/', title: null, active: false },
  ],
};

describe('the tabs of the bot’s browser', () => {
  it('lets the person holding the browser pick, close and open tabs', () => {
    const send = vi.fn();
    render(<TabStrip state={state} control narrow={false} send={send} />);
    // A tab without a title yet goes by its site.
    fireEvent.click(screen.getByText('b.example'));
    expect(send).toHaveBeenLastCalledWith({ type: 'tab', action: 'select', id: 't2' });
    fireEvent.click(screen.getAllByLabelText('Close the tab')[0]!);
    expect(send).toHaveBeenLastCalledWith({ type: 'tab', action: 'close', id: 't1' });
    fireEvent.click(screen.getByLabelText('Open a new tab'));
    expect(send).toHaveBeenLastCalledWith({ type: 'tab', action: 'new' });
  });

  it('only shows the tabs while the bot holds the browser', () => {
    const send = vi.fn();
    render(<TabStrip state={{ ...state, status: 'bot' }} control={false} narrow={false} send={send} />);
    fireEvent.click(screen.getByText('b.example'));
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Close the tab')).toBeNull();
    expect(screen.queryByLabelText('Open a new tab')).toBeNull();
  });

  it('shows the page in front as the one tab when the server lists none', () => {
    const { tabList: _, ...old } = state;
    render(<TabStrip state={old} control narrow={false} send={vi.fn()} />);
    expect(screen.getByText('Sayfa A')).toBeTruthy();
    expect(screen.queryByLabelText('Close the tab')).toBeNull();
  });
});

describe('what the bot is doing in its browser', () => {
  const t = ((key: string) => key) as unknown as T;

  it('says it from the browser tool it runs, under any server name', () => {
    expect(browserActivity('mcp__leafbot__browser_click', t)).toBe('computer.doing.click');
    expect(browserActivity('browser_open', t)).toBe('computer.doing.open');
    expect(browserActivity('mcp__leafbot__browser_something_new', t)).toBe('computer.doing.other');
  });

  it('says nothing for a tool outside the browser', () => {
    expect(browserActivity('Bash', t)).toBeNull();
    expect(browserActivity(undefined, t)).toBeNull();
  });
});
