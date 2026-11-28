import { router } from 'expo-router';
import { useCallback } from 'react';
import { Linking } from 'react-native';
import { locale, t } from '@/i18n';
import { WEBSITE_URL, type ServerEntry } from '@/lib/account';
import { formatters } from '@/lib/format';
import { useServer } from '@/lib/server';
import { websitePageUrl } from '@/lib/webSignIn';

const fmt = formatters(locale, t);

/**
 * Opens another of the account's servers. The phone has one tunnel, so everything starts over from
 * the first screen, which waits for the tunnel to the chosen server and then opens its bots.
 */
export function useSwitchServer(): (id: string) => Promise<void> {
  const { choose } = useServer();
  return useCallback(
    async (id: string) => {
      await choose(id);
      if (router.canDismiss()) router.dismissAll();
      router.replace('/');
    },
    [choose],
  );
}

/** Adding a server is done on the website, where it is installed and linked to the account. */
export function addServer(): void {
  void Linking.openURL(websitePageUrl(WEBSITE_URL, locale, '/setup')).catch(() => undefined);
}

/**
 * What a server's line says under its name: the person's role there, then the version of the open
 * one, which is the only one known to answer, or when the account last heard from another.
 */
export function serverLine(s: ServerEntry, open: boolean, version?: string | null): string {
  const role = t(`people.role.${s.role}`);
  const more = open
    ? version
      ? t('connection.versionLine', { version })
      : null
    : s.seenAt
      ? t('connection.lastSeen', { when: fmt.dayLabel(new Date(s.seenAt).toISOString()) })
      : null;
  return more ? `${role} · ${more}` : role;
}
