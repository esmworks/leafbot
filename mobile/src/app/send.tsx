import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { toast, toastError } from '@/components/overlay';
import { t } from '@/i18n';
import { useBots } from '@/lib/queries';
import { sendLinkBot, sendLinkText } from '@/lib/sendLink';
import { useApi, useServer } from '@/lib/server';
import { loadStored, writeStored } from '@/lib/stored';
import { useColors } from '@/lib/theme';

/**
 * `leafbot://send?bot=<id or name>&text=…&url=…`, for a Shortcut, a share or a script on the phone:
 * opens the bot's conversation with the text waiting in its message box. It never sends anything:
 * a link from a page or a message could otherwise speak to the bots in the person's name, so the
 * person reads the text and taps send. With no bot named it is the manager bot.
 */
export default function SendLink() {
  const c = useColors();
  const api = useApi();
  const { phase, origin } = useServer();
  const params = useLocalSearchParams<{ bot?: string; text?: string; url?: string }>();
  const bots = useBots();
  const done = useRef(false);

  useEffect(() => {
    if (done.current || phase !== 'online' || !bots.data || !origin) return;
    done.current = true;
    const bot = sendLinkBot(bots.data, params.bot);
    if (!bot) {
      toast(t('sendLink.noBot', { name: params.bot ?? '' }), { tone: 'error' });
      router.replace('/');
      return;
    }
    const text = sendLinkText(params.text, params.url);
    void (async () => {
      const main = await api.mainThread(bot.id);
      if (text) {
        // Under what the person already started there, not over it.
        const key = `leafbot.draft.${origin}.${main.id}`;
        const kept = await loadStored<string>(key);
        writeStored(key, kept?.trim() ? `${kept}\n\n${text}` : text);
        toast(t('sendLink.waiting', { bot: bot.name }));
      }
      router.replace({ pathname: '/chat/[botId]', params: { botId: bot.id, threadId: main.id } });
    })().catch((err: unknown) => {
      toastError(err);
      router.replace('/');
    });
  }, [phase, bots.data, origin, api, params.bot, params.text, params.url]);

  // Signed out, no server, or the server not reached: the start screen says what to do.
  const stuck = phase !== 'online' && phase !== 'loading' && phase !== 'connecting' && phase !== 'retrying';
  if (stuck) return <Redirect href="/" />;
  return (
    <View style={[styles.center, { backgroundColor: c.background }]}>
      <ActivityIndicator color={c.mutedForeground} />
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
