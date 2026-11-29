import { LOCALE_NAMES, LOCALES } from '@leafbot/shared';
import { ExternalLink } from 'lucide-react';
import { AppMascot } from '@/components/AppMascot';
import { Button } from '@/components/ui/button';
import { useLocale, useT } from '@/i18n';
import { cn } from '@/lib/utils';

/** Where people sign in with their Leaf Bot account and reach their servers. */
export const ACCOUNT_SERVERS_URL = 'https://www.leafbot.app/bots/';

/**
 * The sign-in page. People reach a server through their Leaf Bot account, on the website (or the
 * desktop and phone apps); the server itself signs no one in by name, and no key is typed here. The
 * desktop app opens this computer's server only after its own sign-in, on its local way in.
 */
export function Login() {
  const t = useT();
  return (
    <div className="flex h-full flex-col items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <div className="size-16">
            <AppMascot />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">Leaf Bot</h1>
          <p className="text-sm text-muted-foreground">{t('login.accountOnly')}</p>
        </div>
        <Button asChild className="h-12 w-full rounded-full">
          <a href={ACCOUNT_SERVERS_URL} target="_blank" rel="noreferrer">
            <ExternalLink />
            {t('login.openAccount')}
          </a>
        </Button>
      </div>
      <LanguageSwitch />
    </div>
  );
}

/** Before signing in the settings screen is out of reach, so the language is picked here. */
export function LanguageSwitch() {
  const t = useT();
  const locale = useLocale((s) => s.locale);
  const setLocale = useLocale((s) => s.setLocale);
  return (
    <div
      role="group"
      aria-label={t('common.language')}
      className="mt-8 flex flex-wrap justify-center gap-1 text-sm"
    >
      {LOCALES.map((l) => (
        <button
          key={l}
          type="button"
          lang={l}
          aria-pressed={l === locale}
          onClick={() => setLocale(l, { unsaved: true })}
          className={cn(
            'rounded-full px-3 py-1 text-muted-foreground transition-colors hover:text-foreground',
            l === locale && 'bg-secondary text-foreground',
          )}
        >
          {LOCALE_NAMES[l]}
        </button>
      ))}
    </div>
  );
}
