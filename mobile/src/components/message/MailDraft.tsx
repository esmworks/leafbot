import type { MailDraftRef, Message } from '@leafbot/shared';
import Feather from '@expo/vector-icons/Feather';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Linking, StyleSheet, Switch, Text, View } from 'react-native';
import { toast, toastError } from '@/components/overlay';
import { PillButton } from '@/components/page';
import { t } from '@/i18n';
import { useMailDraft, useMailSender } from '@/lib/queries';
import { useApi } from '@/lib/server';
import { useColors } from '@/lib/theme';

/**
 * A mail draft a bot saved in a connected account, shown as the mail itself whatever the bot's
 * level: the person reads it and sends it with their own press, with the account's signature if
 * they want. Changing it is left to the desktop app or the mail app. Once sent, or shown again by
 * a later card, it folds to one line.
 */
export function MailDraftCard({ m }: { m: Message }) {
  const c = useColors();
  const api = useApi();
  const qc = useQueryClient();
  const ref = m.props.mailDraft as MailDraftRef;
  const live = !ref.sentAt && !ref.replaced;
  const { data, error, isPending, refetch } = useMailDraft(m.id, live);
  const { data: sender } = useMailSender(live ? ref.connectionId : undefined);
  const [signature, setSignature] = useState(true);
  const hasSignature = !!sender?.signature || !!sender?.aliases?.some((x) => x.signature);
  const send = useMutation({
    mutationFn: () => api.sendMailDraft(m.id, signature && hasSignature ? { includeSignature: true } : {}),
    onSuccess: () => {
      toast(t('mailDraft.sentToast'));
      // The message's own change reaches the conversation by itself; the draft is gone now.
      void qc.invalidateQueries({ queryKey: ['mail-draft'] });
    },
    onError: toastError,
  });
  const draft = data?.draft;

  const head = (
    <View style={styles.head}>
      <Feather name="mail" size={16} color={c.mutedForeground} />
      <Text style={[styles.small, styles.medium, { color: c.mutedForeground }]}>{t('mailDraft.title')}</Text>
      {data?.connection ? (
        <Text style={[styles.small, styles.flex, { color: c.mutedForeground }]} numberOfLines={1}>
          · {data.connection}
        </Text>
      ) : null}
    </View>
  );

  if (!live || (data && !draft)) {
    const status = ref.sentAt ? 'sent' : ref.replaced ? 'replaced' : 'gone';
    return (
      <View style={[styles.folded, { borderColor: c.border, backgroundColor: c.card }]}>
        <Feather name="mail" size={16} color={c.mutedForeground} />
        <Text style={[styles.small, styles.medium, { color: c.foreground }]}>{t('mailDraft.title')}</Text>
        <Text style={[styles.small, styles.flex, { color: c.mutedForeground }]} numberOfLines={2}>
          {t(`mailDraft.status.${status}`)}
        </Text>
      </View>
    );
  }
  if (!draft) {
    return (
      <View style={[styles.card, { borderColor: c.border, backgroundColor: c.card }]}>
        {head}
        {isPending ? (
          <Text style={[styles.small, { color: c.mutedForeground }]}>{t('mailDraft.loading')}</Text>
        ) : (
          <>
            <Text style={[styles.small, { color: c.destructive }]}>
              {(error as Error | null)?.message ?? t('mailDraft.loadFailed')}
            </Text>
            <View style={styles.buttons}>
              <PillButton label={t('mailDraft.retry')} onPress={() => void refetch()} />
            </View>
          </>
        )}
      </View>
    );
  }

  const addressed = draft.to.length + draft.cc.length + draft.bcc.length > 0;
  const line = (label: string, list: string[]) =>
    list.length ? (
      <Text style={[styles.small, { color: c.foreground }]}>
        <Text style={{ color: c.mutedForeground }}>{label} </Text>
        {list.join(', ')}
      </Text>
    ) : null;
  const link = draft.link;
  return (
    <View style={[styles.card, { borderColor: c.border, backgroundColor: c.card }]}>
      {head}
      <View style={styles.gap4}>
        {line(t('email.to'), draft.to)}
        {line(t('email.cc'), draft.cc)}
        {line(t('email.bcc'), draft.bcc)}
        <Text style={[styles.body, styles.medium, { color: c.foreground }]}>
          {draft.subject || t('email.noSubject')}
        </Text>
      </View>
      <Text style={[styles.body, { color: c.foreground }]} selectable>
        {(draft.text ?? '').trim()}
      </Text>
      {draft.attachments.length ? (
        <View style={styles.head}>
          <Feather name="paperclip" size={14} color={c.mutedForeground} />
          <Text style={[styles.small, styles.flex, { color: c.mutedForeground }]}>
            {draft.attachments.join(', ')}
          </Text>
        </View>
      ) : null}
      {hasSignature ? (
        <View style={styles.switchLine}>
          <Switch
            value={signature}
            onValueChange={setSignature}
            accessibilityLabel={t('email.addSignature')}
          />
          <Text style={[styles.small, styles.flex, { color: c.foreground }]}>{t('email.addSignature')}</Text>
        </View>
      ) : null}
      {data.flagged.length ? (
        <Text style={[styles.small, { color: c.destructive }]}>
          {data.flagged.map((f) => f.address).join(', ')}
        </Text>
      ) : null}
      {!addressed ? (
        <Text style={[styles.small, { color: c.mutedForeground }]}>{t('mailDraft.needsRecipient')}</Text>
      ) : null}
      <View style={styles.buttons}>
        {link ? (
          <PillButton
            label={t('mailDraft.openInMail')}
            icon="external-link"
            variant="ghost"
            onPress={() => void Linking.openURL(link).catch(() => undefined)}
          />
        ) : null}
        <PillButton
          label={t('mailDraft.send')}
          icon="send"
          variant="primary"
          busy={send.isPending}
          disabled={!addressed || send.isPending}
          onPress={() => send.mutate()}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  gap4: { gap: 4 },
  body: { fontSize: 17, lineHeight: 24 },
  small: { fontSize: 15, lineHeight: 21 },
  medium: { fontWeight: '500' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  card: {
    alignSelf: 'stretch',
    gap: 12,
    borderRadius: 24,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingVertical: 16,
  },
  folded: {
    alignSelf: 'flex-start',
    maxWidth: '92%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  switchLine: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' },
});
