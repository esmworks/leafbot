import type { Bot, PersonComputerState, TeachStatus } from '@leafbot/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { TeachTask } from './TeachTask';

vi.hoisted(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
});

vi.mock('@/lib/api', () => ({
  api: {
    teachStatus: vi.fn(),
    startTeaching: vi.fn(),
    stopTeaching: vi.fn(),
    personComputer: vi.fn(),
    createSkill: vi.fn(),
  },
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const bot = { id: 'b1', name: 'Muhasebe' } as Bot;

const show = (computer: Partial<PersonComputerState> | null, status: TeachStatus) => {
  vi.mocked(api.teachStatus).mockResolvedValue(status);
  vi.mocked(api.startTeaching).mockResolvedValue({ steps: 0 });
  vi.mocked(api.personComputer).mockResolvedValue({
    available: !!computer,
    accessibility: true,
    screen: true,
    ...computer,
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TeachTask bot={bot} />
    </QueryClientProvider>,
  );
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('teaching a task by showing it', () => {
  it('offers this computer next to the bot’s browser, and starts the recording where the person picked', async () => {
    show({ input: true }, { steps: null, where: null });
    fireEvent.click(await screen.findByText('Teach a task'));
    fireEvent.click(await screen.findByText('On this computer'));
    expect(screen.getByText(/password fields never is/)).toBeTruthy();
    fireEvent.click(screen.getByText('Start recording'));
    await waitFor(() => expect(api.startTeaching).toHaveBeenCalledWith('b1', 'computer'));
  });

  it('teaches in the browser by default, and offers no other place without a computer', async () => {
    show(null, { steps: null, where: null });
    fireEvent.click(await screen.findByText('Teach a task'));
    await screen.findByText('Start recording');
    expect(screen.queryByText('On this computer')).toBeNull();
    fireEvent.click(screen.getByText('Start recording'));
    await waitFor(() => expect(api.startTeaching).toHaveBeenCalledWith('b1', 'browser'));
  });

  it('says Input Monitoring is missing when the Mac has not allowed it', async () => {
    show({ input: false }, { steps: null, where: null });
    fireEvent.click(await screen.findByText('Teach a task'));
    fireEvent.click(await screen.findByText('On this computer'));
    expect(screen.getByText(/needs Input Monitoring/)).toBeTruthy();
  });

  it('shows what is being recorded on the computer, with the note that passwords are not', async () => {
    show(
      { input: true },
      {
        steps: 2,
        where: 'computer',
        lines: ['Click the button “Save” in TextEdit – Untitled.', 'Press cmd+s in TextEdit – Untitled.'],
      },
    );
    expect(await screen.findByText('Recording this computer · 2 steps')).toBeTruthy();
    expect(screen.getByText('Click the button “Save” in TextEdit – Untitled.')).toBeTruthy();
    expect(screen.getByText(/Passwords are never recorded/)).toBeTruthy();
  });
});
