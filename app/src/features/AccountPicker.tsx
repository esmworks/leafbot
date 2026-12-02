import { useT } from '@/i18n';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useAccounts, useManagesServer } from '@/lib/queries';
import { Field } from './Field';
import { offersAccounts } from './ProviderConnect';

/** Select items cannot carry an empty value, so "the default account" travels under this one. */
const DEFAULT_ACCOUNT = 'default';

/**
 * Which saved account the bot runs on, when the provider has more than one (a work and a personal
 * plan). Only those who look after the server see it: the accounts are the server's. An account
 * that was removed since reads as the default, and the form says so.
 */
export function AccountPicker({
  provider,
  value,
  hadAccount,
  onChange,
}: {
  provider: string | null;
  value: string;
  /** The bot had an account chosen when it was loaded. */
  hadAccount: boolean;
  onChange(id: string): void;
}) {
  const t = useT();
  const manages = useManagesServer();
  const { data: all } = useAccounts();
  // A sign-in kept from before that no bot may run on any more is not offered.
  const choices = (all ?? []).filter((a) => a.provider === provider && offersAccounts(a.provider));
  if (!manages || !provider || choices.length < 2) return null;
  const chosen = choices.find((a) => a.id === value);
  const fallback = choices.find((a) => a.isDefault);
  // An id no account has any more; one of another provider (the bot's model changed) is not "gone".
  const gone = hadAccount && !!value && !chosen && !(all ?? []).some((a) => a.id === value);
  return (
    <Field label={t('bot.account')}>
      <Select
        value={chosen?.id ?? DEFAULT_ACCOUNT}
        onValueChange={(id) => onChange(id === DEFAULT_ACCOUNT ? '' : id)}
      >
        <SelectTrigger className="w-full rounded-xl" aria-label={t('bot.account')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={DEFAULT_ACCOUNT}>
            {fallback ? t('bot.accountDefault', { name: fallback.label }) : t('bot.accountDefaultLogin')}
          </SelectItem>
          {choices.map((a) => (
            <SelectItem key={a.id} value={a.id}>
              {a.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
        {gone ? t('bot.accountGone') : t('bot.accountHint')}
      </p>
    </Field>
  );
}

/**
 * The Claude accounts that carry a turn on, in the order of the account list, when the one before
 * hits its usage limit, is signed out or has no credit left. The bot's own account is left out: it
 * is always tried first. Shown where there is another account to fall back on.
 */
export function BackupAccounts({
  own,
  value,
  onChange,
}: {
  /** The account the bot runs on: '' for the default. */
  own: string;
  value: string[];
  onChange(ids: string[]): void;
}) {
  const t = useT();
  const manages = useManagesServer();
  const { data: all } = useAccounts();
  const claude = (all ?? []).filter((a) => a.provider === 'claude');
  const ownId = own || claude.find((a) => a.isDefault)?.id || '';
  const others = claude.filter((a) => a.id !== ownId);
  if (!manages || claude.length < 2 || !others.length) return null;
  const toggle = (id: string, on: boolean) => {
    const next = new Set(value);
    if (on) next.add(id);
    else next.delete(id);
    // Kept in the order of the account list, which is the order they are tried in.
    onChange(others.map((a) => a.id).filter((x) => next.has(x)));
  };
  return (
    <Field label={t('bot.backupAccounts')}>
      <div className="flex flex-col gap-2">
        {others.map((a) => (
          <label key={a.id} className="flex items-center justify-between gap-3 text-sm">
            <span className="min-w-0 truncate">{a.label}</span>
            <Switch
              checked={value.includes(a.id)}
              onCheckedChange={(on) => toggle(a.id, on)}
              aria-label={a.label}
            />
          </label>
        ))}
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{t('bot.backupAccountsHint')}</p>
    </Field>
  );
}
