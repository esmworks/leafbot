import { catalogAbout, catalogEntry, type CatalogEntry, type Connection } from '@leafbot/shared';
import Feather from '@expo/vector-icons/Feather';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { toast, toastError } from '@/components/overlay';
import { AppLogo } from '@/components/panel/AppLogo';
import { Empty, IconButton, Page, PillButton, Row, Section, Sheet } from '@/components/page';
import { t, type MessageKey } from '@/i18n';
import { useAskBot } from '@/lib/askBot';
import { ordered } from '@/lib/bots';
import { useBots } from '@/lib/queries';
import { useColors } from '@/lib/theme';
import { useConnectEntry } from './connect';

/*
 * A catalog service before it is connected: what it does, what a bot can be asked of it, what
 * connecting it takes and asks for, and who makes it, with the button that connects it.
 */

/**
 * What the catalog says about a service: what it does and things to ask a bot of it, in the
 * person's language, and who makes it. Each part is there only when the catalog has it.
 */
export function serviceAbout(entry: CatalogEntry) {
  // A key the catalogs lack comes back as itself.
  const said = (key: string) => {
    const text = t(key as MessageKey);
    return text === key ? null : text;
  };
  return {
    about: said(`apps.about.${entry.id}`),
    asks: [1, 2, 3].map((n) => said(`apps.ask.${entry.id}.${n}`)).filter((x): x is string => !!x),
    made: catalogAbout(entry.id),
  };
}

/** A scope as the service names it; Google's are long addresses whose last part says what they are. */
const scopeName = (scope: string) => scope.replace(/^https:\/\/www\.googleapis\.com\/auth\//, '');

/** The site's address as a person reads it: no scheme, no trailing slash. */
const siteLabel = (site: string) => site.replace(/^https?:\/\//, '').replace(/\/$/, '');

export function ServicePage({ id }: { id: string }) {
  const c = useColors();
  const entry = catalogEntry(id);
  const { lenderOf, start, busy } = useConnectEntry();
  if (!entry)
    return (
      <Page title={t('apps.title')}>
        <Empty icon="alert-triangle" text={t('apps.gone')} />
      </Page>
    );
  const { about, made } = serviceAbout(entry);
  const lender = lenderOf(entry);
  const scopes = entry.scope?.split(/\s+/).filter(Boolean).map(scopeName) ?? [];
  const steps: { text: string; link?: { href: string; label: string } }[] =
    entry.auth === 'none'
      ? [{ text: t('apps.how.none') }]
      : entry.auth === 'token'
        ? [
            {
              text: t('apps.how.token', { name: entry.name }),
              ...(entry.tokenHelp && {
                link: { href: entry.tokenHelp, label: t('apps.tokenHelp', { name: entry.name }) },
              }),
            },
            { text: t('apps.trustNote') },
          ]
        : [
            lender
              ? { text: t('apps.how.lender', { name: lender.name }) }
              : entry.client
                ? {
                    text: t('apps.how.client', { name: entry.name }),
                    link: { href: entry.client.help, label: t('apps.clientWhere') },
                  }
                : null,
            { text: t('apps.how.oauth', { name: entry.name }) },
            { text: t('apps.trustNote') },
          ].filter((x): x is { text: string; link?: { href: string; label: string } } => !!x);
  const copyAddress = async () => {
    try {
      await Clipboard.setStringAsync(entry.url);
      toast(t('apps.copied'));
    } catch (err) {
      toastError(err);
    }
  };

  return (
    <Page title={entry.name}>
      <View style={styles.head}>
        <AppLogo id={entry.id} name={entry.name} size={56} />
        <View style={styles.headText}>
          <Text style={[styles.name, { color: c.foreground }]} accessibilityRole="header">
            {entry.name}
          </Text>
          <Text style={[styles.sub, { color: c.mutedForeground }]}>
            {t(`apps.category.${entry.category}` as MessageKey)}
          </Text>
          <View style={styles.status}>
            <View style={[styles.dot, { backgroundColor: c.mutedForeground }]} />
            <Text style={[styles.sub, { color: c.mutedForeground }]}>{t('apps.notConnected')}</Text>
          </View>
        </View>
      </View>
      <PillButton
        icon={entry.auth === 'oauth' && !entry.client ? 'log-in' : 'link'}
        label={entry.auth === 'oauth' && !entry.client ? t('apps.connectSignIn') : t('apps.connect')}
        variant="primary"
        busy={busy(entry)}
        onPress={() => start(entry)}
      />

      {about ? <Text style={[styles.about, { color: c.foreground }]}>{about}</Text> : null}

      <AskExamples entry={entry} />

      <Section title={t('apps.how')}>
        {steps.map((step, i) => (
          <View key={step.text} style={styles.step}>
            <View style={[styles.stepNumber, { backgroundColor: c.muted }]}>
              <Text style={[styles.stepDigit, { color: c.foreground }]}>{i + 1}</Text>
            </View>
            <View style={styles.stepText}>
              <Text style={[styles.text, { color: c.foreground }]}>{step.text}</Text>
              {step.link ? (
                <Text
                  style={[styles.text, styles.link, { color: c.foreground }]}
                  onPress={() => void Linking.openURL(step.link!.href)}
                >
                  {step.link.label}
                </Text>
              ) : null}
            </View>
          </View>
        ))}
      </Section>

      {scopes.length ? (
        <Section title={t('apps.scopes')} footer={t('apps.scopesHint', { name: entry.name })}>
          <View style={styles.scopes}>
            {scopes.map((s) => (
              <View key={s} style={[styles.scope, { backgroundColor: c.muted }]}>
                <Text style={[styles.scopeText, { color: c.foreground }]}>{s}</Text>
              </View>
            ))}
          </View>
        </Section>
      ) : null}

      <Section title={t('apps.info')}>
        {made?.vendor ? <Row label={t('apps.info.vendor')} value={made.vendor} /> : null}
        {made?.site ? (
          <Row
            label={t('apps.info.site')}
            value={siteLabel(made.site)}
            onPress={() => void Linking.openURL(made.site!)}
            chevron={false}
            right={<Feather name="external-link" size={16} color={c.mutedForeground} />}
          />
        ) : null}
        <Row label={t('apps.auth')} value={t(`apps.auth.${entry.auth}` as MessageKey)} />
        <Row
          label={t('apps.url')}
          value={new URL(entry.url).host}
          right={
            <IconButton icon="copy" size={18} label={t('apps.copy')} onPress={() => void copyAddress()} />
          }
        />
      </Section>
    </Page>
  );
}

/**
 * Things to ask a bot of a service. Before it is connected they only show what it is good for;
 * once connected, one goes into the chat box of a bot that has the connection, for the person to
 * send.
 */
export function AskExamples({ entry, connection }: { entry: CatalogEntry; connection?: Connection }) {
  const { asks } = serviceAbout(entry);
  const { data: bots = [] } = useBots();
  const askBot = useAskBot();
  const [asking, setAsking] = useState<string | null>(null);
  if (!asks.length) return null;
  const able = connection
    ? ordered(bots).filter((b) => connection.allBots || connection.botIds.includes(b.id))
    : [];
  const live = !!connection && connection.status === 'connected' && able.length > 0;
  const ask = (text: string, botId: string) => void askBot(botId, text).catch(toastError);
  return (
    <>
      <Section
        title={t('apps.asks')}
        footer={!connection ? t('apps.asksBefore') : live ? t('apps.asksTry') : t('apps.asksNoBot')}
      >
        {asks.map((text) => (
          <Row
            key={text}
            icon="message-square"
            label={text}
            onPress={live ? () => (able.length > 1 ? setAsking(text) : ask(text, able[0]!.id)) : undefined}
          />
        ))}
      </Section>
      <Sheet
        open={asking !== null}
        onClose={() => setAsking(null)}
        title={t('apps.asksWhich')}
        items={able.map((b) => ({
          label: b.name,
          onPress: () => {
            const text = asking;
            setAsking(null);
            if (text) ask(text, b.id);
          },
        }))}
      />
    </>
  );
}

/** A connected service's description and maker, under its settings. */
export function ServiceAbout({ entry }: { entry: CatalogEntry }) {
  const c = useColors();
  const { about, made } = serviceAbout(entry);
  if (!about && !made) return null;
  return (
    <Section title={t('apps.aboutTitle')}>
      {about ? <Text style={[styles.text, styles.pad, { color: c.foreground }]}>{about}</Text> : null}
      {made?.vendor ? <Row label={t('apps.info.vendor')} value={made.vendor} /> : null}
      {made?.site ? (
        <Row
          label={t('apps.info.site')}
          value={siteLabel(made.site)}
          onPress={() => void Linking.openURL(made.site!)}
          chevron={false}
          right={<Feather name="external-link" size={16} color={c.mutedForeground} />}
        />
      ) : null}
    </Section>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 4 },
  headText: { flex: 1, gap: 2 },
  name: { fontSize: 22, fontWeight: '600' },
  sub: { fontSize: 15 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 6, height: 6, borderRadius: 3, opacity: 0.5 },
  about: { fontSize: 16, lineHeight: 23, paddingHorizontal: 4 },
  step: { flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  stepNumber: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  stepDigit: { fontSize: 13, fontWeight: '600' },
  stepText: { flex: 1, gap: 4, paddingTop: 2 },
  text: { fontSize: 15, lineHeight: 21 },
  link: { textDecorationLine: 'underline' },
  pad: { paddingHorizontal: 16, paddingVertical: 12 },
  scopes: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, padding: 12 },
  scope: { borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4 },
  scopeText: { fontSize: 13 },
});
