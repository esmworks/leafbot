import { Redirect, router } from 'expo-router';
import { Page, Row, Section } from '@/components/page';
import { Hint, Rows } from '@/components/settings/common/controls';
import { t } from '@/i18n';
import { useServer } from '@/lib/server';
import { serverLine, useSwitchServer } from '@/lib/serverChoice';

/**
 * The servers of the person's account, one to open. The choice is remembered; an account with a
 * single server never shows this screen. Later the sidebar's menu and the connection settings move
 * the phone to another; a server that does not answer leads here.
 */
export default function Servers() {
  const { ready, phase, servers, server, refresh } = useServer();
  const pick = useSwitchServer();
  if (ready && (phase === 'signedOut' || phase === 'loading')) return <Redirect href="/" />;
  return (
    <Page
      title={t('servers.title')}
      onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))}
    >
      <Hint>{t('servers.intro')}</Hint>
      <Section>
        <Rows>
          {servers.map((s) => (
            <Row
              key={s.id}
              icon={server?.id === s.id ? 'check' : 'server'}
              label={s.name}
              // Reached when the open server may not answer, so no version is asked of it here.
              detail={serverLine(s, server?.id === s.id)}
              onPress={() => void pick(s.id)}
            />
          ))}
          <Row icon="refresh-cw" label={t('common.retry')} chevron={false} onPress={refresh} />
        </Rows>
      </Section>
    </Page>
  );
}
