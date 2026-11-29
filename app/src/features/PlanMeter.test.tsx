import type { UsageReport } from '@leafbot/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { PlanMeter } from './PlanMeter';

function show(
  plan: UsageReport['plan'] | null,
  provider?: 'claude' | 'chatgpt',
  accounts: { id: string; provider: string; label: string }[] = [],
) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(['plan-usage', 'bot1'], plan);
  qc.setQueryData(['accounts'], accounts);
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <PlanMeter provider={provider} botId="bot1" />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('sohbetteki plan göstergesi', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-11-18T00:00:00.000Z'), toFake: ['Date'] });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('dolu pencerenin kalanını gösterir, tıklayınca her pencereyi yenilenmesiyle açar', () => {
    const view = show({
      at: '2026-11-17T23:50:00.000Z',
      windows: [
        { kind: 'five_hour', used: 0.42, resetsAt: '2026-11-18T02:00:00.000Z' },
        { kind: 'seven_day', used: 0.12, resetsAt: '2026-11-21T00:00:00.000Z' },
        { kind: 'seven_day_opus', used: 0.95, resetsAt: '2026-11-21T00:00:00.000Z' },
      ],
    });
    const button = screen.getByRole('button', { name: 'Claude plan: 42% used (5-hour window)' });
    expect(button.textContent).toBe('42% used');
    expect(button.dataset.planMeter).toBe('fine');
    expect(view.container.querySelector('[data-plan-row]')).toBeNull();

    fireEvent.click(button);
    const rows = [...document.querySelectorAll<HTMLElement>('[data-plan-row]')];
    expect(rows.map((r) => r.dataset.planRow)).toEqual(['five_hour', 'seven_day', 'seven_day_opus']);
    expect(rows[0]!.textContent).toContain('42% used');
    expect(rows[0]!.textContent).toContain('Resets');
    expect(rows[2]!.textContent).toContain('95% used');
    // The bars fill up as the plan is used, like the ring and the words.
    const bars = rows.map((r) => r.querySelector<HTMLElement>('[data-plan-bar]')!.style.width);
    expect(bars).toEqual(['42%', '12%', '95%']);
  });

  it('iki planı ayrı başlıklarla gösterir, ChatGPT göstergesi kendi planını ölçer', () => {
    const plan = {
      at: '2026-11-17T23:50:00.000Z',
      windows: [
        { kind: 'five_hour', used: 0.42, resetsAt: '2026-11-18T02:00:00.000Z' },
        { provider: 'chatgpt' as const, kind: 'five_hour', used: 0.7, resetsAt: '2026-11-18T03:00:00.000Z' },
        { provider: 'chatgpt' as const, kind: 'minutes:90', used: 0.1, resetsAt: null },
      ],
    };
    show(plan, 'chatgpt');
    const button = screen.getByRole('button', { name: 'ChatGPT plan: 70% used (5-hour window)' });
    fireEvent.click(button);
    const groups = [...document.querySelectorAll<HTMLElement>('[data-plan-provider]')];
    // The plan beside this chat comes first.
    expect(groups.map((g) => g.dataset.planProvider)).toEqual(['chatgpt', 'claude']);
    expect(groups[0]!.textContent).toContain('ChatGPT plan');
    expect(groups[0]!.textContent).toContain('90-minute window');
    expect(groups[1]!.textContent).toContain('42% used');
    cleanup();
    // Claude's meter ignores ChatGPT's windows: with only those, it shows nothing.
    expect(show({ at: plan.at, windows: [plan.windows[1]!] }, 'claude').container.innerHTML).toBe('');
  });

  it('sınırdaki pencereyi kırmızı ve “sınıra ulaşıldı” diye gösterir', () => {
    show({
      at: '2026-11-17T23:50:00.000Z',
      windows: [{ kind: 'seven_day', used: 1, resetsAt: '2026-11-19T00:00:00.000Z' }],
    });
    const button = screen.getByRole('button', { name: 'Claude plan: 100% used (Weekly)' });
    expect(button.dataset.planMeter).toBe('near');
    fireEvent.click(button);
    expect(document.querySelector('[data-plan-row="seven_day"]')?.textContent).toContain('Limit reached');
  });

  it('planın kullanımı bilinmezken ya da pencereler yenilenmişken hiçbir şey göstermez', () => {
    expect(show(null).container.innerHTML).toBe('');
    cleanup();
    const stale = show({
      at: '2026-11-17T10:00:00.000Z',
      windows: [{ kind: 'five_hour', used: 0.8, resetsAt: '2026-11-17T15:00:00.000Z' }],
    });
    expect(stale.container.innerHTML).toBe('');
  });
  it('names the Claude account when the server has more than one, so two plans are never read as one', () => {
    const plan = {
      at: '2026-11-17T23:50:00.000Z',
      windows: [{ account: 'b', kind: 'five_hour', used: 0.3, resetsAt: '2026-11-18T02:00:00.000Z' }],
    };
    const two = [
      { id: 'a', provider: 'claude', label: 'Work' },
      { id: 'b', provider: 'claude', label: 'Personal' },
    ];
    show(plan, 'claude', two);
    fireEvent.click(screen.getByRole('button', { name: /30% used/ }));
    expect(document.querySelector('[data-plan-provider="claude"]')!.textContent).toContain(
      'Claude plan · Personal',
    );
    cleanup();
    // One account: the plan is not renamed.
    show(plan, 'claude', two.slice(0, 1));
    fireEvent.click(screen.getByRole('button', { name: /30% used/ }));
    expect(document.querySelector('[data-plan-provider="claude"]')!.textContent).not.toContain('Personal');
  });
});
