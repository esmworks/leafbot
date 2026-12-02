import type { AiAccount } from '@leafbot/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Loader2, Pencil, Plus, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import { useAccounts } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { CODEX_PLAN, offersAccounts, PlanSignIn, PLANS, type Plan } from './ProviderConnect';
import { Tag } from './SettingsList';

type Method = 'token' | 'apiKey';

/**
 * The accounts saved for one AI (Claude, ChatGPT plans for Codex, or a plan such as Copilot), each
 * with its name: more than one lets a bot choose which it runs on, work or personal. Shown as a
 * list with rename, make default and remove, and a way to add another. A bot that chooses none runs
 * on the default, and Claude and Codex without a default on the server's own login.
 */
export function AiAccounts({ provider }: { provider: string }) {
  const t = useT();
  const qc = useQueryClient();
  const { data: all } = useAccounts();
  const [adding, setAdding] = useState(false);
  const accounts = (all ?? []).filter((a) => a.provider === provider);
  const plan = provider === CODEX_PLAN.provider ? CODEX_PLAN : PLANS.find((p) => p.provider === provider);
  const refresh = () =>
    Promise.all(
      ['accounts', 'info', 'claude-auth', 'claude-models', 'providers'].map((k) =>
        qc.invalidateQueries({ queryKey: [k] }),
      ),
    );
  if (all === undefined) return null;
  // Nothing is saved and nothing can be added another way: the ordinary sign-in comes first. Codex
  // has its own sign-in above the list, so the list is where a second plan is added.
  if (!accounts.length && plan && plan !== CODEX_PLAN) return null;
  const claudeLogin = provider === 'claude' && !accounts.some((a) => a.isDefault);
  const codexLogin = provider === CODEX_PLAN.provider && !accounts.some((a) => a.isDefault);

  return (
    <section className="mb-8" data-accounts={provider}>
      <div className="mb-2 space-y-1 px-1">
        <h3 className="text-sm font-medium">{t('accounts.title')}</h3>
        <p className="text-xs leading-relaxed text-muted-foreground">{t('accounts.hint')}</p>
      </div>
      <div className="divide-y rounded-2xl border bg-card/50">
        {accounts.map((a) => (
          <AccountRow key={a.id} account={a} onChanged={refresh} />
        ))}
        {claudeLogin && (
          <p className="px-4 py-3 text-xs text-muted-foreground">{t('accounts.loginFallback')}</p>
        )}
        {codexLogin && (
          <p className="px-4 py-3 text-xs text-muted-foreground">{t('accounts.codexFallback')}</p>
        )}
        <div className="px-4 py-3">
          {adding ? (
            provider === 'claude' ? (
              <AddClaude
                onDone={() => {
                  setAdding(false);
                  void refresh();
                }}
                onCancel={() => setAdding(false)}
              />
            ) : (
              plan && (
                <AddPlan
                  plan={plan}
                  onDone={() => {
                    setAdding(false);
                    void refresh();
                  }}
                  onCancel={() => setAdding(false)}
                />
              )
            )
          ) : (
            <Button variant="secondary" size="sm" className="rounded-full" onClick={() => setAdding(true)}>
              <Plus /> {t('accounts.add')}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * Plan sign-ins kept from before that no bot runs on any more (ChatGPT's on OpenAI, now used
 * through Codex): shown so they can be removed, with their tokens. A bot that chose one stops and
 * says why until another account or model is chosen for it.
 */
export function RetiredPlans() {
  const t = useT();
  const qc = useQueryClient();
  const { data: all } = useAccounts();
  const retired = (all ?? []).filter((a) => !offersAccounts(a.provider));
  if (!retired.length) return null;
  const refresh = () => qc.invalidateQueries({ queryKey: ['accounts'] });
  return (
    <section className="mb-8" data-accounts="retired">
      <div className="mb-2 space-y-1 px-1">
        <h3 className="text-sm font-medium">{t('accounts.retiredTitle')}</h3>
        <p className="text-xs leading-relaxed text-muted-foreground">{t('accounts.retiredHint')}</p>
      </div>
      <div className="divide-y rounded-2xl border bg-card/50">
        {retired.map((a) => (
          <AccountRow key={a.id} account={a} onChanged={refresh} retired />
        ))}
      </div>
    </section>
  );
}

function AccountRow({
  account: a,
  onChanged,
  retired = false,
}: {
  account: AiAccount;
  onChanged(): void;
  /** A sign-in no bot runs on any more: it can only be removed. */
  retired?: boolean;
}) {
  const t = useT();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(a.label);
  const fail = (e: unknown) => toast.error((e as Error).message);
  const rename = useMutation({
    mutationFn: () => api.updateAccount(a.id, { label: name.trim() }),
    onSuccess: () => {
      setRenaming(false);
      onChanged();
    },
    onError: fail,
  });
  const makeDefault = useMutation({
    mutationFn: () => api.updateAccount(a.id, { isDefault: true }),
    onSuccess: onChanged,
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: () => api.removeAccount(a.id),
    onSuccess: onChanged,
    onError: fail,
  });
  const detail =
    a.kind === 'plan'
      ? [t('accounts.kind.plan'), a.hint].filter(Boolean).join(' · ')
      : `${t(`accounts.kind.${a.kind}`)} ${a.hint ?? ''}${a.baseUrl ? ` · ${a.baseUrl}` : ''}`.trim();
  return (
    <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3" data-account={a.id}>
      <div className="min-w-40 flex-1">
        {renaming ? (
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) rename.mutate();
            }}
          >
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={60}
              aria-label={t('accounts.name')}
              className="h-9 max-w-56 rounded-full px-4"
              autoFocus
            />
            <Button
              type="submit"
              size="icon"
              variant="ghost"
              className="rounded-full"
              disabled={!name.trim()}
            >
              <Check />
              <span className="sr-only">{t('common.save')}</span>
            </Button>
          </form>
        ) : (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm">{a.label}</span>
            {a.isDefault && !retired && <Tag>{t('accounts.default')}</Tag>}
          </div>
        )}
        <div className="truncate text-xs text-muted-foreground">{detail}</div>
      </div>
      {!renaming && !retired && (
        <Button
          variant="ghost"
          size="sm"
          className="rounded-full text-muted-foreground"
          onClick={() => {
            setName(a.label);
            setRenaming(true);
          }}
        >
          <Pencil /> {t('accounts.rename')}
        </Button>
      )}
      {!a.isDefault && !retired && (
        <Button
          variant="secondary"
          size="sm"
          className="rounded-full"
          onClick={() => makeDefault.mutate()}
          disabled={makeDefault.isPending}
        >
          {t('accounts.makeDefault')}
        </Button>
      )}
      <Button
        variant="ghost"
        size="sm"
        className="rounded-full text-muted-foreground"
        onClick={() => {
          if (window.confirm(t('accounts.removeConfirm', { name: a.label }))) remove.mutate();
        }}
        disabled={remove.isPending}
      >
        <X /> {t('common.remove')}
      </Button>
    </div>
  );
}

/** A name, and a Claude subscription token or an API key, tried with one real request on saving. */
function AddClaude({ onDone, onCancel }: { onDone(): void; onCancel(): void }) {
  const t = useT();
  const [label, setLabel] = useState('');
  const [method, setMethod] = useState<Method>('token');
  const [value, setValue] = useState('');
  const [gateway, setGateway] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      api.addAccount({
        label: label.trim(),
        kind: method,
        value,
        ...(method === 'apiKey' && gateway.trim() ? { baseUrl: gateway.trim() } : {}),
      }),
    onSuccess: (r) => {
      if (r.status.status === 'ok') {
        toast.success(t('claude.connected'));
        onDone();
      } else {
        // Saved, so it is listed; the person sees why it did not answer and may remove it.
        setProblem(
          r.status.status === 'logged-out'
            ? t('claude.invalid')
            : t('claude.failed', { detail: r.status.detail ?? r.status.reason ?? '' }),
        );
      }
    },
    onError: (e) => setProblem((e as Error).message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (label.trim() && value.trim()) save.mutate();
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <Input
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        maxLength={60}
        aria-label={t('accounts.name')}
        placeholder={t('accounts.name')}
        className="h-10 rounded-full px-4"
        autoFocus
      />
      <div className="grid gap-2 sm:grid-cols-2" role="radiogroup">
        {(['token', 'apiKey'] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={method === m}
            onClick={() => {
              setMethod(m);
              setProblem(null);
            }}
            className={cn(
              'rounded-2xl border px-4 py-3 text-start transition-colors hover:bg-accent',
              method === m && 'border-[var(--brand)]/60 bg-[var(--brand)]/10 hover:bg-[var(--brand)]/15',
            )}
          >
            <span className="block text-sm font-medium">{t(`claude.method.${m}`)}</span>
            <span className="block text-xs text-muted-foreground">{t(`claude.method.${m}Hint`)}</span>
          </button>
        ))}
      </div>
      {method === 'token' ? (
        <div className="space-y-2 text-sm text-muted-foreground">
          <p>{t('claude.tokenStep1')}</p>
          <code className="block w-fit rounded-lg bg-secondary px-3 py-1.5 font-mono text-[13px] text-foreground select-all">
            claude setup-token
          </code>
          <p>{t('claude.tokenStep2')}</p>
        </div>
      ) : (
        <Input
          type="url"
          spellCheck={false}
          value={gateway}
          onChange={(e) => setGateway(e.target.value)}
          aria-label={t('claude.gateway')}
          placeholder={t('claude.gatewayPlaceholder')}
          className="h-10 rounded-full px-4 text-sm"
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setProblem(null);
          }}
          aria-label={t(`claude.method.${method}`)}
          placeholder={t(method === 'token' ? 'claude.tokenPlaceholder' : 'claude.apiKeyPlaceholder')}
          className="h-10 min-w-56 flex-1 rounded-full px-4"
        />
        <Button
          type="submit"
          className="h-10 rounded-full"
          disabled={!label.trim() || !value.trim() || save.isPending}
        >
          {save.isPending && <Loader2 className="animate-spin" />}
          {save.isPending ? t('claude.testing') : t('claude.saveAndTest')}
        </Button>
        <Button type="button" variant="ghost" className="h-10 rounded-full" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
      {problem && <p className="text-sm text-destructive">{problem}</p>}
    </form>
  );
}

/** A name, then the plan's own sign-in, which the server adds as another account. */
function AddPlan({ plan, onDone, onCancel }: { plan: Plan; onDone(): void; onCancel(): void }) {
  const t = useT();
  const [label, setLabel] = useState('');
  const [begun, setBegun] = useState(false);
  return (
    <div className="space-y-3">
      <Input
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        maxLength={60}
        disabled={begun}
        aria-label={t('accounts.name')}
        placeholder={t('accounts.name')}
        className="h-10 rounded-full px-4"
        autoFocus
      />
      {label.trim() ? (
        <PlanSignIn
          plan={plan}
          add={{ label: label.trim() }}
          onDone={onDone}
          onStart={() => setBegun(true)}
        />
      ) : null}
      <Button type="button" variant="ghost" size="sm" className="rounded-full" onClick={onCancel}>
        {t('common.cancel')}
      </Button>
    </div>
  );
}
