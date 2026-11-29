import type { Bot } from '@leafbot/shared';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComputerCard } from './Computer';

const info = vi.hoisted(() => ({ computer: { status: 'ok' }, browser: { status: 'ok' } }));

vi.mock('@/lib/queries', () => ({ useInfo: () => ({ data: info }), useBots: () => ({ data: [] }) }));
vi.mock('./RemoteDesktop', () => ({
  DesktopCard: () => <div>desktop card</div>,
  DesktopDialog: () => null,
  useDesktopActive: () => false,
}));
vi.mock('./TeachTask', () => ({ TeachTask: ({ bot }: { bot: Bot }) => <div>teach {bot.name}</div> }));

afterEach(cleanup);

describe('the bot’s computer in the side panel', () => {
  it('offers teaching beside a bot desktop, whose large view has no place for it, asleep or not', () => {
    render(<ComputerCard bot={{ id: 'b1', name: 'Kahya' } as Bot} />);
    expect(screen.getByText('desktop card')).toBeTruthy();
    expect(screen.getByText('teach Kahya')).toBeTruthy();
  });
});
