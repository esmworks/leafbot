import {
  catalogEntry,
  describeSchedule,
  FEATURED_STARTERS,
  INTL_LOCALE,
  STARTER_GROUPS,
  STARTER_IDS,
  STARTER_KITS,
  STARTER_SKILL_GROUPS,
  type Bot,
  type CatalogSkill,
  type Skill,
  type StarterId,
  type StarterSkill,
  type StarterSkillGroup,
} from '@leafbot/shared';
import Feather from '@expo/vector-icons/Feather';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Avatar } from '@/components/Avatar';
import { Markdown } from '@/components/Markdown';
import { newBotEngine, starterBot, starterKitParts } from '@/components/onboarding/profile';
import { toast, toastError } from '@/components/overlay';
import {
  Empty,
  IconButton,
  Loading,
  Note,
  Page,
  PillButton,
  Row,
  Section,
  SwitchRow,
} from '@/components/page';
import { locale, t, type MessageKey } from '@/i18n';
import { nav } from '@/lib/nav';
import { useBots, useConnections, useSettings, useSkills, useStarterCatalog } from '@/lib/queries';
import { useApi, useServer } from '@/lib/server';
import { useColors } from '@/lib/theme';

/*
 * Discover on the phone, as on the computer: the app connections, the ready-made bots and the skill
 * catalog. A ready-made bot is added in a tap, with the skills and routines it brings; a skill is
 * read whole before it is added, for the bots the person picks.
 */

/** Discover's three parts, each a tap away. */
export function DiscoverView() {
  return (
    <Page title={t('discover.title')}>
      <Section>
        <Row
          icon="link"
          label={t('discover.connections')}
          detail={t('apps.subtitle')}
          onPress={() => nav.apps()}
        />
        <Row
          icon="users"
          label={t('discover.bots')}
          detail={t('discover.botsHint')}
          onPress={nav.starterBots}
        />
        <Row
          icon="book-open"
          label={t('discover.skills')}
          detail={t('discover.skillsHint')}
          onPress={nav.skillLibrary}
        />
      </Section>
    </Page>
  );
}

const lower = (s: string) => s.trim().toLocaleLowerCase(INTL_LOCALE[locale]);
const matches = (q: string, ...texts: string[]) => !q || texts.some((x) => lower(x).includes(q));

function SearchField({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  const c = useColors();
  return (
    <View style={[styles.search, { backgroundColor: c.card, borderColor: c.border }]}>
      <Feather name="search" size={20} color={c.mutedForeground} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={c.mutedForeground}
        accessibilityLabel={placeholder}
        autoCorrect={false}
        returnKeyType="search"
        style={[styles.searchInput, { color: c.foreground }]}
      />
    </View>
  );
}

// ----------------------------------------------------------------------------- ready-made bots

/** Makes a bot from a ready-made one at once, on the AI picked in the settings, and opens its chat. */
function useAddStarter() {
  const api = useApi();
  const { origin } = useServer();
  const qc = useQueryClient();
  const { data: settings } = useSettings();
  return useMutation({
    mutationFn: (id: StarterId) => api.createBot({ ...starterBot(id, t), ...newBotEngine(settings) }),
    onSuccess: (bot) => {
      // In the cache first, so its chat opens on it rather than waiting for the list.
      qc.setQueryData<Bot[]>(['bots', origin], (old = []) => [...old.filter((b) => b.id !== bot.id), bot]);
      for (const key of ['bots', 'skills', 'routines']) void qc.invalidateQueries({ queryKey: [key] });
      toast(t('discover.botAdded', { name: bot.name }));
      nav.chat(bot.id);
    },
    onError: toastError,
  });
}

/** The person's bot made from a starter, found by its name. */
function useHave() {
  const { data: bots = [] } = useBots();
  return (id: StarterId) => {
    // A bot made before the ready-made one was renamed still has the name it had then.
    const former = `starter.${id}.formerName` as MessageKey;
    const names = [starterBot(id, t).name, t(former)].filter((n) => n !== former).map(lower);
    return bots.find((b) => names.includes(lower(b.name)));
  };
}

/** One ready-made bot in a list: its look, its job and what it brings, with adding it or its chat. */
function StarterRow({ id }: { id: StarterId }) {
  const c = useColors();
  const s = starterBot(id, t);
  const { parts } = starterKitParts(id, t);
  const have = useHave()(id);
  const add = useAddStarter();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={s.name}
      onPress={() => nav.starterBot(id)}
      style={({ pressed }) => [styles.starter, pressed && { backgroundColor: c.accent }]}
    >
      <Avatar name={s.name} color={s.color} avatar={s.avatar} seed={id} size={44} />
      <View style={styles.starterText}>
        <Text style={[styles.starterName, { color: c.foreground }]} numberOfLines={1}>
          {s.name}
        </Text>
        <Text style={[styles.starterHint, { color: c.mutedForeground }]} numberOfLines={2}>
          {s.description}
        </Text>
        {parts.length ? (
          <Text style={[styles.kit, { color: c.mutedForeground }]}>{parts.join(' · ')}</Text>
        ) : null}
      </View>
      {have ? (
        <IconButton icon="message-square" label={t('discover.openChat')} onPress={() => nav.chat(have.id)} />
      ) : (
        <IconButton
          icon="plus"
          label={t('discover.add')}
          filled
          disabled={add.isPending}
          onPress={() => add.mutate(id)}
        />
      )}
    </Pressable>
  );
}

function StarterSection({ title, ids }: { title?: string; ids: readonly StarterId[] }) {
  return (
    <Section title={title}>
      {ids.map((id) => (
        <StarterRow key={id} id={id} />
      ))}
    </Section>
  );
}

/** The ready-made bots: the featured ones first, then by kind of work, or those a search finds. */
export function StarterBotsView() {
  const c = useColors();
  const [query, setQuery] = useState('');
  const q = lower(query);
  const found = q
    ? STARTER_IDS.filter((id) => {
        const s = starterBot(id, t);
        return matches(q, s.name, s.description);
      })
    : null;
  return (
    <Page title={t('discover.bots')}>
      <Text style={[styles.hint, { color: c.mutedForeground }]}>{t('discover.botsHint')}</Text>
      <SearchField value={query} onChange={setQuery} placeholder={t('discover.searchBots')} />
      {found ? (
        found.length ? (
          <StarterSection ids={found} />
        ) : (
          <Empty text={t('discover.noMatch', { q: query.trim() })} />
        )
      ) : (
        <>
          <StarterSection title={t('discover.featured')} ids={FEATURED_STARTERS} />
          {(Object.keys(STARTER_GROUPS) as (keyof typeof STARTER_GROUPS)[]).map((g) => (
            <StarterSection key={g} title={t(`discover.group.${g}`)} ids={STARTER_GROUPS[g]} />
          ))}
        </>
      )}
    </Page>
  );
}

/** One ready-made bot whole: what it does, the skills, routines and apps it brings, its instructions. */
export function StarterBotView({ id }: { id: string }) {
  const c = useColors();
  const known = (STARTER_IDS as readonly string[]).includes(id);
  const starter = id as StarterId;
  const have = useHave()(starter);
  const add = useAddStarter();
  const { data: catalog } = useStarterCatalog();
  const { data: connections = [] } = useConnections();
  if (!known)
    return (
      <Page title={t('discover.bots')}>
        <Empty icon="alert-triangle" text={t('discover.noMatch', { q: id })} />
      </Page>
    );
  const s = starterBot(starter, t);
  const kit = STARTER_KITS[starter];
  const { parts } = starterKitParts(starter, t);
  const nothing = !kit.skills.length && !kit.routines.length && !kit.apps.length;
  return (
    <Page title={s.name}>
      <View style={styles.hero}>
        <Avatar name={s.name} color={s.color} avatar={s.avatar} seed={id} size={72} motion="always" />
        <Text style={[styles.heroName, { color: c.foreground }]} accessibilityRole="header">
          {s.name}
        </Text>
        <Text style={[styles.heroHint, { color: c.mutedForeground }]}>{s.description}</Text>
        {parts.length ? (
          <Text style={[styles.kit, { color: c.mutedForeground }]}>{parts.join(' · ')}</Text>
        ) : null}
        <View style={styles.heroAction}>
          {have ? (
            <PillButton
              icon="message-square"
              label={t('discover.openChat')}
              variant="primary"
              onPress={() => nav.chat(have.id)}
            />
          ) : (
            <PillButton
              icon="plus"
              label={t('discover.add')}
              variant="primary"
              busy={add.isPending}
              onPress={() => add.mutate(starter)}
            />
          )}
        </View>
      </View>

      {s.isManager ? <Note>{t('discover.managerNote')}</Note> : null}
      {nothing ? <Note>{t('discover.detail.nothing')}</Note> : null}

      {kit.skills.length ? (
        <Section title={t('discover.detail.skills')}>
          {kit.skills.map((name) => {
            const entry = catalog?.skills.find((k) => k.name === name);
            return (
              <Row
                key={name}
                label={skillTitle(name, catalog?.skills)}
                detail={entry?.description}
                detailLines={2}
                // Without the catalog (it is the server's managers' alone on an older server) there
                // is nothing more to read.
                onPress={entry ? () => nav.catalogSkill(name) : undefined}
              />
            );
          })}
        </Section>
      ) : null}

      {kit.routines.length ? (
        <Section title={t('discover.detail.routines')}>
          {kit.routines.map((r) => {
            const words = catalog?.routines.find((x) => x.key === r.key);
            return (
              <Row
                key={r.key}
                icon="calendar"
                label={words?.name ?? describeSchedule(r.schedule, locale)}
                detail={[words && describeSchedule(r.schedule, locale), t('discover.detail.routineOff')]
                  .filter(Boolean)
                  .join(' · ')
                  .concat(words?.prompt ? `\n${words.prompt}` : '')}
                detailLines={0}
              />
            );
          })}
        </Section>
      ) : null}

      {kit.apps.length ? (
        <Section title={t('discover.detail.apps')} footer={t('discover.detail.appsHint')}>
          {kit.apps.flatMap((app) => {
            const entry = catalogEntry(app);
            if (!entry) return [];
            const connected = connections.some((x) => x.catalogId === app && x.status === 'connected');
            return (
              <Row
                key={app}
                label={entry.name}
                value={connected ? t('message.appConnected') : null}
                onPress={() => nav.apps({ catalogId: app })}
              />
            );
          })}
        </Section>
      ) : null}

      <Section title={t('discover.detail.instructions')}>
        <Text style={[styles.body, { color: c.foreground }]} selectable>
          {s.instructions}
        </Text>
      </Section>
    </Page>
  );
}

// ----------------------------------------------------------------------------- skills

/** A skill's name as a person reads it: the catalog's title, else its name with spaces. */
function skillTitle(name: string, catalog: CatalogSkill[] | undefined): string {
  const known = catalog?.find((k) => k.name === name)?.title;
  if (known) return known;
  const spaced = name.replace(/[-_]+/g, ' ').trim();
  return spaced.charAt(0).toLocaleUpperCase(INTL_LOCALE[locale]) + spaced.slice(1);
}

const onLine = (skill: Skill, bots: Bot[]) =>
  skill.botIds.length
    ? t('skills.onIn', { on: skill.botIds.length, total: Math.max(bots.length, skill.botIds.length) })
    : t('skills.onNone');

/** The skill catalog by kind of work, with the person's own skills first. */
export function SkillLibraryView() {
  const c = useColors();
  const { data: catalog, error } = useStarterCatalog();
  const { data: skills = [] } = useSkills();
  const { data: bots = [] } = useBots();
  const [query, setQuery] = useState('');
  const q = lower(query);
  const mine = skills.filter((s) => matches(q, s.name, skillTitle(s.name, catalog?.skills), s.description));
  const owned = new Set(skills.map((s) => s.name));
  const groups = (Object.entries(STARTER_SKILL_GROUPS) as [StarterSkillGroup, readonly StarterSkill[]][])
    .map(([group, names]) => ({
      group,
      items: names
        .map((n) => catalog?.skills.find((k) => k.name === n))
        .filter((k): k is CatalogSkill => !!k && matches(q, k.name, k.title, k.description)),
    }))
    .filter((g) => g.items.length > 0);
  return (
    <Page title={t('discover.skills')}>
      <Text style={[styles.hint, { color: c.mutedForeground }]}>{t('discover.skillsHint')}</Text>
      <SearchField value={query} onChange={setQuery} placeholder={t('discover.searchSkills')} />
      {mine.length ? (
        <Section title={t('skills.yours')}>
          {mine.map((s) => (
            <Row
              key={s.id}
              label={skillTitle(s.name, catalog?.skills)}
              detail={onLine(s, bots)}
              onPress={() => nav.catalogSkill(s.name, s.id)}
            />
          ))}
        </Section>
      ) : null}
      {!catalog ? (
        error ? (
          <Empty icon="alert-triangle" text={error.message} />
        ) : (
          <Loading />
        )
      ) : groups.length ? (
        groups.map(({ group, items }) => (
          <Section key={group} title={t(`skills.group.${group}`)}>
            {items.map((k) => (
              <Row
                key={k.name}
                label={k.title}
                detail={k.description}
                detailLines={2}
                value={owned.has(k.name) ? t('skills.added') : null}
                onPress={() => nav.catalogSkill(k.name)}
              />
            ))}
          </Section>
        ))
      ) : q && !mine.length ? (
        <Empty text={t('discover.noMatch', { q: query.trim() })} />
      ) : null}
    </Page>
  );
}

/**
 * One skill, from the catalog or the person's own: read whole, and switched on for the bots the
 * person picks, or added for them when they do not have it yet.
 */
export function CatalogSkillView({ name, id }: { name: string; id?: string }) {
  const c = useColors();
  const api = useApi();
  const { origin } = useServer();
  const qc = useQueryClient();
  const { data: skills = [], isPending } = useSkills();
  const { data: bots = [] } = useBots();
  const { data: catalog, isPending: catalogPending, error: catalogError } = useStarterCatalog();
  const [picked, setPicked] = useState<string[]>([]);
  const have = (id ? skills.find((s) => s.id === id) : undefined) ?? skills.find((s) => s.name === name);
  const skillName = have?.name ?? name;
  const entry = catalog?.skills.find((k) => k.name === skillName);
  const title = skillTitle(skillName, catalog?.skills);
  const description = have?.description ?? entry?.description ?? '';
  const body = have?.body ?? entry?.body ?? '';
  const bringers = STARTER_IDS.filter((s) =>
    (STARTER_KITS[s].skills as readonly string[]).includes(skillName),
  ).map((s) => starterBot(s, t).name);
  const onIds = have ? have.botIds : picked;
  // A skill is switched on for a bot only by someone who may change the bot; a server too old to
  // say lets the person try.
  const changeable = bots.filter((b) => b.yourLevel !== 'chat');
  const allOn = changeable.length > 0 && changeable.every((b) => onIds.includes(b.id));

  const toggle = useMutation({
    mutationFn: async ({ botIds, on }: { botIds: string[]; on: boolean }) => {
      for (const botId of botIds) await api.setSkillBot(have!.id, botId, on);
    },
    // Switched on the screen at once; the server's answer replaces it.
    onMutate: ({ botIds, on }) =>
      qc.setQueryData<Skill[]>(['skills', origin], (old) =>
        old?.map((s) =>
          s.id === have?.id
            ? {
                ...s,
                botIds: on
                  ? [...new Set([...s.botIds, ...botIds])]
                  : s.botIds.filter((b) => !botIds.includes(b)),
              }
            : s,
        ),
      ),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['skills'] }),
    onError: toastError,
  });
  const add = useMutation({
    mutationFn: () => api.addCatalogSkill(skillName, picked),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['skills'] });
      toast(t('skills.addedTo', { name: title }));
    },
    onError: toastError,
  });
  const setOn = (botIds: string[], on: boolean) =>
    have
      ? toggle.mutate({ botIds, on })
      : setPicked((cur) => (on ? [...new Set([...cur, ...botIds])] : cur.filter((b) => !botIds.includes(b))));

  if (!have && !entry)
    return (
      <Page title={title}>
        {isPending || catalogPending ? (
          <Loading />
        ) : (
          <Empty icon="alert-triangle" text={catalogError?.message ?? t('skills.empty')} />
        )}
      </Page>
    );
  return (
    <Page title={title}>
      <View style={styles.skillHead}>
        {description ? <Text style={[styles.lead, { color: c.foreground }]}>{description}</Text> : null}
        <Text style={[styles.kit, { color: c.mutedForeground }]}>
          {[
            have ? onLine(have, bots) : t('skills.notAdded'),
            bringers.length ? t('skills.comesWith', { bots: bringers.join(', ') }) : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      </View>
      {bots.length ? (
        <Section title={have ? t('skills.bots') : t('skills.chooseBots')}>
          {bots.map((b) => (
            <BotSwitch
              key={b.id}
              bot={b}
              on={onIds.includes(b.id)}
              disabled={b.yourLevel === 'chat'}
              onChange={(on) => setOn([b.id], on)}
            />
          ))}
          {changeable.length ? (
            <Row
              label={allOn ? t('skills.allOff') : t('skills.allOn')}
              onPress={() =>
                setOn(
                  changeable.filter((b) => onIds.includes(b.id) === allOn).map((b) => b.id),
                  !allOn,
                )
              }
            />
          ) : null}
        </Section>
      ) : null}
      {!have ? (
        <PillButton
          icon="plus"
          label={t('discover.add')}
          variant="primary"
          busy={add.isPending}
          onPress={() => add.mutate()}
        />
      ) : null}
      {body ? (
        <Section title={t('discover.detail.instructions')}>
          <View style={styles.markdown}>
            <Markdown text={body} palette={{ text: c.foreground, code: c.muted, line: c.border }} />
          </View>
        </Section>
      ) : null}
    </Page>
  );
}

/** A bot's switch for one skill, with its avatar beside its name. */
function BotSwitch({
  bot,
  on,
  disabled,
  onChange,
}: {
  bot: Bot;
  on: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <View style={styles.botSwitch}>
      <View style={styles.botMark}>
        <Avatar name={bot.name} color={bot.color} avatar={bot.avatar} seed={bot.id} size={28} />
      </View>
      <View style={styles.fill}>
        <SwitchRow label={bot.name} value={on} disabled={disabled} onChange={onChange} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hint: { fontSize: 15, lineHeight: 21, paddingHorizontal: 4 },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    paddingHorizontal: 16,
  },
  searchInput: { flex: 1, fontSize: 17, height: 44 },
  starter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingLeft: 16,
    paddingRight: 8,
    paddingVertical: 12,
  },
  starterText: { flex: 1, minWidth: 0, gap: 2 },
  starterName: { fontSize: 17, fontWeight: '500' },
  starterHint: { fontSize: 15, lineHeight: 20 },
  kit: { fontSize: 13, lineHeight: 18 },
  hero: { alignItems: 'center', gap: 6, paddingTop: 8 },
  heroName: { fontSize: 22, fontWeight: '600', textAlign: 'center', marginTop: 6 },
  heroHint: { fontSize: 16, lineHeight: 22, textAlign: 'center' },
  heroAction: { marginTop: 10 },
  body: { fontSize: 15, lineHeight: 22, padding: 16 },
  skillHead: { gap: 8, paddingHorizontal: 4 },
  lead: { fontSize: 16, lineHeight: 22 },
  markdown: { padding: 16 },
  botSwitch: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16 },
  botMark: { width: 28 },
});
