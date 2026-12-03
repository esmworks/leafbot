import { INTL_LOCALE, type PageApp } from '@leafbot/shared';
import Feather from '@expo/vector-icons/Feather';
import { Image } from 'expo-image';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LiveFrame } from '@/components/message/Frames';
import { askText, confirm, toast, toastError } from '@/components/overlay';
import { back, Empty, IconButton, Loading, Page, Sheet, type SheetItem } from '@/components/page';
import { locale, t } from '@/i18n';
import { appIconUri } from '@/lib/appIcon';
import { nav } from '@/lib/nav';
import { usePageBridge } from '@/lib/pageBridge';
import { useArchivedPageApps, useBots, usePageApp, usePageApps } from '@/lib/queries';
import { useApi } from '@/lib/server';
import { useColors, useIsDark } from '@/lib/theme';

/*
 * Pages a bot made, saved as apps: a grid of icons to open, and each app filling the screen on its
 * own, without the chat. Each app is the person's own copy of the page, with its own data, so it
 * stays when its bot is deleted; one put in the archive waits below the others to come back.
 */

/** More apps than this, and the list gets a search field. */
const SEARCH_FROM = 8;

/**
 * The icon the bot drew for the app, shown only as an image so nothing in its markup runs; an app
 * saved without one, from an older server, or with an icon the phone could not draw, gets a square
 * with its first letter in its bot's colour.
 */
function AppMark({
  name,
  icon,
  color,
  size,
}: {
  name: string;
  icon?: string | null;
  color?: string;
  size: number;
}) {
  const c = useColors();
  const radius = size * 0.26;
  // The icon that would not draw, so a new one the bot draws later is tried again.
  const [failed, setFailed] = useState<string | null>(null);
  if (icon && icon !== failed)
    return (
      <Image
        source={{ uri: appIconUri(icon) }}
        style={{ width: size, height: size, borderRadius: radius }}
        contentFit="contain"
        accessible={false}
        onError={() => setFailed(icon)}
      />
    );
  const letter = [...name.trim()][0]?.toLocaleUpperCase(INTL_LOCALE[locale]) ?? '?';
  return (
    <View
      style={[
        styles.mark,
        { width: size, height: size, borderRadius: radius, backgroundColor: color ?? c.brand },
      ]}
    >
      <Text style={[styles.markLetter, { fontSize: size * 0.42 }]}>{letter}</Text>
    </View>
  );
}

/** Renaming, finding the chat and removing a saved app, each saying how it went. */
function useAppMenu() {
  const api = useApi();
  const qc = useQueryClient();
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['page-apps'] }),
      qc.invalidateQueries({ queryKey: ['page-app'] }),
      qc.invalidateQueries({ queryKey: ['page-app-of'] }),
    ]);
  const rename = useMutation({
    mutationFn: ({ app, name }: { app: PageApp; name: string }) => api.renamePageApp(app.id, name),
    onSuccess: () => void refresh(),
    onError: toastError,
  });
  const archive = useMutation({
    mutationFn: (app: PageApp) => api.archivePageApp(app.id),
    onSuccess: (_r, app) => {
      void refresh();
      toast(t('pageApp.archivedToast', { name: app.name }), {
        action: {
          label: t('pageApp.undo'),
          onPress: () => void api.restorePageApp(app.id).then(refresh, toastError),
        },
      });
    },
    onError: toastError,
  });
  const restore = useMutation({
    mutationFn: (app: PageApp) => api.restorePageApp(app.id),
    onSuccess: (_r, app) => {
      void refresh();
      toast(t('pageApp.restoredToast', { name: app.name }));
    },
    onError: toastError,
  });
  const destroy = useMutation({
    mutationFn: (app: PageApp) => api.deletePageApp(app.id),
    onSuccess: (_r, app) => {
      void refresh();
      toast(t('pageApp.deletedToast', { name: app.name }));
    },
    onError: toastError,
  });
  /** Deleting takes the app's data with it and cannot be undone, so it asks first. */
  const deleteItem = (app: PageApp, onRemoved?: () => void): SheetItem => ({
    icon: 'trash-2',
    label: t('pageApp.delete'),
    destructive: true,
    onPress: () =>
      void confirm({
        title: t('pageApp.deleteTitle', { name: app.name }),
        message: t('pageApp.deleteBody'),
        confirmLabel: t('pageApp.delete'),
        destructive: true,
      }).then((yes) => {
        if (yes) destroy.mutate(app, { onSuccess: () => onRemoved?.() });
      }),
  });
  /** The menu's items for one app; `onRemoved` runs once it leaves the apps, archived or deleted. */
  return (app: PageApp, onRemoved?: () => void): SheetItem[] =>
    app.archivedAt
      ? [
          {
            icon: 'rotate-ccw',
            label: t('pageApp.restore'),
            onPress: () => restore.mutate(app),
          },
          deleteItem(app, onRemoved),
        ]
      : [
          {
            icon: 'edit-2',
            label: t('pageApp.rename'),
            onPress: () =>
              void askText({
                title: t('pageApp.renameTitle'),
                initial: app.name,
                placeholder: t('pageApp.name'),
                maxLength: 120,
                confirmLabel: t('common.save'),
              }).then((name) => {
                const next = name?.trim();
                if (next && next !== app.name) rename.mutate({ app, name: next });
              }),
          },
          {
            icon: 'message-square',
            label: t('pageApp.goToChat'),
            onPress: () => {
              if (!app.threadId) return app.botId ? nav.chat(app.botId) : undefined;
              api
                .thread(app.threadId)
                .then((th) => nav.chat(th.botId, { threadId: th.id }))
                .catch(() => toast(t('pageApp.chatGone'), { tone: 'error' }));
            },
          },
          {
            icon: 'archive',
            label: t('pageApp.archive'),
            onPress: () => archive.mutate(app, { onSuccess: () => onRemoved?.() }),
          },
          deleteItem(app, onRemoved),
        ];
}

/** The apps screen: the pages the person saved as apps, as a grid of icons to open. */
export function PageAppsView() {
  const c = useColors();
  const { width } = useWindowDimensions();
  const { data: apps, refetch, isRefetching, error } = usePageApps();
  const { data: archived = [] } = useArchivedPageApps();
  const { data: bots = [] } = useBots();
  const menuOf = useAppMenu();
  const [menu, setMenu] = useState<PageApp | null>(null);
  const [query, setQuery] = useState('');
  const q = query.trim().toLocaleLowerCase(INTL_LOCALE[locale]);
  const shown = (apps ?? [])
    .filter((a) => !q || a.name.toLocaleLowerCase(INTL_LOCALE[locale]).includes(q))
    .sort((a, b) => a.name.localeCompare(b.name, INTL_LOCALE[locale]));
  // As many columns as fit a finger-sized icon with its name, at least three.
  const inner = width - 2 * PAD;
  const columns = Math.max(3, Math.floor(inner / 92));
  const cell = inner / columns;
  const botOf = (app: PageApp) => bots.find((b) => b.id === app.botId);
  const menuBot = menu ? botOf(menu) : undefined;
  /** One app's icon and name; an archived one is dimmed and opens its menu, to bring it back. */
  const cellOf = (app: PageApp) => {
    const bot = botOf(app);
    return (
      <Pressable
        key={app.id}
        accessibilityRole="button"
        accessibilityLabel={app.name}
        accessibilityHint={bot ? t('pageApp.by', { bot: bot.name }) : undefined}
        onPress={() => (app.archivedAt ? setMenu(app) : nav.pageApp(app.id))}
        onLongPress={() => setMenu(app)}
        style={({ pressed }) => [
          styles.cell,
          { width: cell },
          app.archivedAt && styles.archived,
          pressed && { backgroundColor: c.accent },
        ]}
      >
        <AppMark name={app.name} icon={app.icon} color={bot?.color} size={60} />
        <Text style={[styles.cellName, { color: c.foreground }]} numberOfLines={2}>
          {app.name}
        </Text>
      </Pressable>
    );
  };
  return (
    <Page title={t('apps.open')} scroll={false}>
      <Sheet
        open={!!menu}
        onClose={() => setMenu(null)}
        title={
          menu
            ? [menu.name, menuBot && t('pageApp.by', { bot: menuBot.name })].filter(Boolean).join(' · ')
            : undefined
        }
        items={menu ? menuOf(menu) : []}
      />
      {!apps ? (
        error ? (
          <Empty icon="alert-triangle" text={error.message} />
        ) : (
          <Loading />
        )
      ) : (
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => void refetch()} />}
        >
          <Text style={[styles.hint, { color: c.mutedForeground }]}>{t('pageApp.sectionHint')}</Text>
          {apps.length > SEARCH_FROM ? (
            <View style={[styles.search, { backgroundColor: c.card, borderColor: c.border }]}>
              <Feather name="search" size={20} color={c.mutedForeground} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder={t('apps.search')}
                placeholderTextColor={c.mutedForeground}
                accessibilityLabel={t('apps.search')}
                autoCorrect={false}
                returnKeyType="search"
                style={[styles.searchInput, { color: c.foreground }]}
              />
            </View>
          ) : null}
          {!apps.length ? (
            <Empty icon="grid" text={`${t('pageApp.emptyTitle')}\n\n${t('pageApp.empty')}`} />
          ) : !shown.length ? (
            <Empty text={t('pageApp.noMatch')} />
          ) : (
            <View style={styles.grid}>{shown.map(cellOf)}</View>
          )}
          {archived.length ? (
            <>
              <Text style={[styles.section, { color: c.mutedForeground }]}>
                {`${t('apps.filter.archive')} (${archived.length})`}
              </Text>
              <View style={styles.grid}>
                {[...archived].sort((a, b) => a.name.localeCompare(b.name, INTL_LOCALE[locale])).map(cellOf)}
              </View>
            </>
          ) : null}
        </ScrollView>
      )}
    </Page>
  );
}

/**
 * A saved app filling the screen. Its page runs as in the conversation, on its own in a web view,
 * and what it asks through `window.leafbot` goes to the server as the person.
 */
export function PageAppScreen({ id }: { id: string }) {
  const c = useColors();
  const api = useApi();
  const insets = useSafeAreaInsets();
  const theme = useIsDark() ? 'dark' : 'light';
  const { data: app, isPending, isError } = usePageApp(id);
  const { data: bots = [] } = useBots();
  const menuOf = useAppMenu();
  const [menu, setMenu] = useState(false);
  const onRequest = usePageBridge({ kind: 'app', id }, app?.name ?? '');
  const bot = app && bots.find((b) => b.id === app.botId);
  return (
    <Page
      title={app?.name ?? ''}
      scroll={false}
      right={
        app ? (
          <IconButton icon="more-horizontal" label={t('pageApp.more')} onPress={() => setMenu(true)} />
        ) : null
      }
    >
      {app ? (
        <Sheet
          open={menu}
          onClose={() => setMenu(false)}
          title={bot ? t('pageApp.by', { bot: bot.name }) : undefined}
          items={menuOf(app, back)}
        />
      ) : null}
      {isPending ? (
        <Loading />
      ) : isError || !app ? (
        <Empty icon="alert-triangle" text={t('pageApp.missing')} />
      ) : !app.available ? (
        <Empty icon="alert-triangle" text={t('pageApp.gone')} />
      ) : (
        <View style={[styles.app, { paddingBottom: insets.bottom, borderTopColor: c.border }]}>
          <LiveFrame key={theme} src={api.pageAppUrl(app.id, theme)} hosted fill onRequest={onRequest} />
        </View>
      )}
    </Page>
  );
}

const PAD = 16;

const styles = StyleSheet.create({
  content: { paddingHorizontal: PAD, paddingBottom: 32 },
  hint: { fontSize: 15, lineHeight: 21, paddingHorizontal: 4, paddingBottom: 16 },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    paddingHorizontal: 16,
    marginBottom: 16,
  },
  searchInput: { flex: 1, fontSize: 17, height: 44 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 8 },
  cell: { alignItems: 'center', gap: 8, paddingVertical: 10, paddingHorizontal: 4, borderRadius: 16 },
  cellName: { fontSize: 13, lineHeight: 16, textAlign: 'center' },
  archived: { opacity: 0.55 },
  section: { fontSize: 13, fontWeight: '600', paddingHorizontal: 4, paddingTop: 24, paddingBottom: 8 },
  mark: { alignItems: 'center', justifyContent: 'center' },
  markLetter: { color: '#FFFFFF', fontWeight: '600' },
  app: { flex: 1, borderTopWidth: StyleSheet.hairlineWidth },
});
