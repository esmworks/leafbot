import type { Bot, BrowserInput, BrowserState, BrowserTab } from '@leafbot/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, ChevronDown, Globe, Hand, Loader2, MoreHorizontal, Plus, X } from 'lucide-react';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { useT, type T } from '@/i18n';
import { api } from '@/lib/api';
import { setBrowserControl } from '@/lib/browser';
import { newClientId } from '@/lib/format';
import { useMainThread } from '@/lib/queries';
import { useUi } from '@/lib/store';
import { cn } from '@/lib/utils';

/** Most tabs a bot's browser keeps open; the server refuses more. */
const MAX_TABS = 10;

/** What a tab is called: its page's title, else its site, else that it is empty. */
function tabName(tab: BrowserTab, t: T): string {
  if (tab.title) return tab.title;
  if (tab.url) {
    try {
      return new URL(tab.url).hostname || tab.url;
    } catch {
      return tab.url;
    }
  }
  return t('computer.tab.new');
}

/**
 * The bot's tabs along the top. The person picks, opens and closes them while they hold the
 * browser; while the bot holds it they only see which one it is on. A phone has room for one
 * name, with the others in a list under it.
 */
export function TabStrip({
  state,
  control,
  narrow,
  send,
}: {
  state: BrowserState;
  control: boolean;
  narrow: boolean;
  send(input: BrowserInput): void;
}) {
  const t = useT();
  // A server that does not list its tabs: the page in front stands for them.
  const tabs: BrowserTab[] = state.tabList ?? [{ id: '', url: state.url, title: state.title, active: true }];
  const listed = !!state.tabList;
  const canOpen = control && listed && tabs.length < MAX_TABS;
  const newTab = canOpen && (
    <Button
      variant="ghost"
      size="icon-sm"
      className="shrink-0 rounded-full"
      onClick={() => send({ type: 'tab', action: 'new' })}
      aria-label={t('computer.tab.open')}
      title={t('computer.tab.open')}
    >
      <Plus />
    </Button>
  );

  if (narrow) {
    const active = tabs.find((tab) => tab.active) ?? tabs[0]!;
    return (
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={!listed || tabs.length < 2}>
            <button className="flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-2 text-sm font-medium hover:bg-secondary disabled:hover:bg-transparent">
              <Globe className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{tabName(active, t)}</span>
              {tabs.length > 1 && (
                <span className="flex shrink-0 items-center text-xs font-normal text-muted-foreground">
                  {t('computer.tab.count', { count: tabs.length })}
                  <ChevronDown className="size-3.5" />
                </span>
              )}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-w-[80vw]">
            {tabs.map((tab) => (
              <DropdownMenuItem
                key={tab.id}
                disabled={!control || tab.active}
                onSelect={() => send({ type: 'tab', action: 'select', id: tab.id })}
              >
                <Globe />
                <span className="truncate">{tabName(tab, t)}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {newTab}
      </div>
    );
  }

  return (
    <div
      role="tablist"
      aria-label={t('computer.tab.list')}
      className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
    >
      {tabs.map((tab) => (
        <div
          key={tab.id}
          className={cn(
            'group flex h-8 max-w-56 min-w-28 shrink items-center gap-1.5 rounded-lg ps-2.5 pe-1 text-sm',
            tab.active ? 'bg-secondary font-medium text-foreground' : 'text-muted-foreground',
            control && !tab.active && 'hover:bg-secondary/60 hover:text-foreground',
          )}
        >
          <button
            role="tab"
            aria-selected={tab.active}
            disabled={!control || !listed || tab.active}
            onClick={() => send({ type: 'tab', action: 'select', id: tab.id })}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-start disabled:cursor-default"
            title={tab.url ?? undefined}
          >
            <Globe className="size-3.5 shrink-0" />
            <span className="truncate">{tabName(tab, t)}</span>
          </button>
          {control && listed && (
            <button
              onClick={() => send({ type: 'tab', action: 'close', id: tab.id })}
              aria-label={t('computer.tab.close')}
              title={t('computer.tab.close')}
              className={cn(
                'flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground',
                !tab.active && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
              )}
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      ))}
      {newTab}
    </div>
  );
}

/** One choice of the browser's menu. */
export interface MenuChoice {
  label: string;
  icon: ReactNode;
  onSelect(): void;
  disabled?: boolean;
  /** Opens something with a field of its own, which keeps the focus rather than the menu button. */
  takesFocus?: boolean;
}

/** The choices used now and then, kept out of the address row so the page has the room. */
export function BrowserMenu({ choices }: { choices: MenuChoice[] }) {
  const t = useT();
  const focusAway = useRef(false);
  if (!choices.length) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-8 shrink-0 rounded-full"
          aria-label={t('computer.menu')}
          title={t('computer.menu')}
        >
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(e) => {
          if (focusAway.current) e.preventDefault();
          focusAway.current = false;
        }}
      >
        {choices.map((c) => (
          <DropdownMenuItem
            key={c.label}
            disabled={c.disabled}
            onSelect={() => {
              focusAway.current = !!c.takesFocus;
              c.onSelect();
            }}
          >
            {c.icon}
            {c.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What the bot is doing in its browser, in words, from the tool it runs; null when it runs none of them. */
export function browserActivity(tool: string | undefined, t: T): string | null {
  const name = tool && /(?:^|__)browser_([a-z_]+)$/.exec(tool)?.[1];
  if (!name) return null;
  switch (name) {
    case 'open':
    case 'history':
      return t('computer.doing.open');
    case 'click':
    case 'hover':
    case 'drag':
    case 'select':
      return t('computer.doing.click');
    case 'type':
    case 'fill':
    case 'press':
      return t('computer.doing.type');
    case 'snapshot':
    case 'screenshot':
    case 'console':
    case 'network':
      return t('computer.doing.read');
    case 'scroll':
      return t('computer.doing.scroll');
    case 'wait':
      return t('computer.doing.wait');
    case 'tabs':
      return t('computer.doing.tabs');
    case 'login':
    case 'email_code':
    case 'code':
      return t('computer.doing.signIn');
    case 'upload':
      return t('computer.doing.upload');
    default:
      return t('computer.doing.other');
  }
}

/**
 * The strip under the page: who has the browser and what the bot does in it, the one button that
 * hands it over, and a box to write to the bot without leaving the browser.
 */
export function BrowserDock({
  bot,
  state,
  control,
  busy,
  onToggle,
}: {
  bot: Bot;
  state: BrowserState;
  control: boolean;
  busy: boolean;
  onToggle(): void;
}) {
  const t = useT();
  const selected = useUi((s) => (s.botId === bot.id ? s.threadId : null));
  const main = useMainThread(bot.id);
  const threadId = selected ?? main.data?.id ?? null;
  const tool = useUi((s) => (threadId ? s.tools[threadId] : undefined));
  const working = state.status === 'bot';
  const doing = working ? (browserActivity(tool, t) ?? t('computer.doing.other')) : null;

  return (
    <div className="flex flex-wrap items-center justify-center gap-2 border-t px-3 py-2">
      <div
        className={cn(
          'flex h-9 min-w-0 items-center gap-2 rounded-full border ps-3 pe-1 text-sm',
          control && 'border-amber-500/40 bg-amber-500/10',
        )}
        role="status"
      >
        {working ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
        ) : (
          <span className={cn('size-2 shrink-0 rounded-full', control ? 'bg-amber-500' : 'bg-emerald-500')} />
        )}
        <span className="truncate">
          {doing ?? (control ? t('computer.dock.yours') : t('computer.dock.idle', { name: bot.name }))}
        </span>
        <Button
          size="sm"
          variant={control ? 'secondary' : 'default'}
          className="h-7 shrink-0 rounded-full"
          disabled={busy}
          onClick={onToggle}
        >
          {busy ? <Loader2 className="animate-spin" /> : <Hand />}
          {control ? t('computer.dock.giveBack') : working ? t('computer.dock.takeOver') : t('computer.take')}
        </Button>
      </div>
      {threadId && <BotMessageBox bot={bot} threadId={threadId} control={control} />}
    </div>
  );
}

/**
 * Writes to the bot in the conversation open with it. The bot's browser steps wait while the
 * person holds the browser, so sending hands it back: the bot can act on what it was asked.
 */
function BotMessageBox({ bot, threadId, control }: { bot: Bot; threadId: string; control: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const send = useMutation({
    mutationFn: async (body: string) => {
      if (control) await setBrowserControl(bot.id, false);
      return api.send(threadId, newClientId(), body);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['messages', threadId] });
      toast.success(t('computer.message.sent', { name: bot.name }));
    },
    onError: (e, body) => {
      setText((now) => now || body);
      toast.error((e as Error).message);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body = text.trim();
    if (!body || send.isPending) return;
    setText('');
    send.mutate(body);
  };
  return (
    <form
      onSubmit={submit}
      className="flex h-9 min-w-56 max-w-2xl flex-1 items-center gap-1 rounded-full border ps-3 pe-1"
    >
      <Input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={t('computer.message.placeholder', { name: bot.name })}
        aria-label={t('computer.message.placeholder', { name: bot.name })}
        className="h-8 flex-1 border-0 bg-transparent px-0 text-sm shadow-none focus-visible:ring-0"
      />
      <Button
        type="submit"
        size="icon"
        className="size-7 shrink-0 rounded-full"
        disabled={!text.trim() || send.isPending}
        aria-label={t('computer.message.send')}
        title={t('computer.message.send')}
      >
        <ArrowUp />
      </Button>
    </form>
  );
}
