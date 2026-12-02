import { describe, expect, it } from 'vitest';
import type { Bot, Routine } from '@leafbot/shared';
import { translator } from '../i18n';
import { buildSystemPrompt, routineEvents } from './prompt';
import type { WorkspacePaths } from '../workspace';

const bot = {
  id: 'b1',
  name: 'Ada',
  description: '',
  instructions: '',
  isManager: false,
  groupId: null,
} as Bot;
const paths = { botFiles: '/b', groupFiles: null } as unknown as WorkspacePaths;

const build = (locale: 'en' | 'tr', extra: Partial<Parameters<typeof buildSystemPrompt>[0]> = {}) =>
  buildSystemPrompt({
    bot,
    paths,
    cwd: '/b',
    memory: { user: [], bot: [] },
    peers: [],
    timezone: 'UTC',
    locale,
    ...extra,
  });

describe('prompt rules about status and routines', () => {
  for (const locale of ['en', 'tr'] as const) {
    const t = translator(locale);
    it(`tells the bot to report in plain words (${locale})`, () => {
      expect(build(locale)).toContain(t('prompt.ruleStatus'));
      expect(build(locale, { team: true })).toContain(t('prompt.ruleStatus'));
    });

    it(`offers to update a routine only where routine tools exist (${locale})`, () => {
      expect(build(locale)).toContain(t('prompt.ruleRoutineFacts'));
      expect(build(locale, { team: true })).not.toContain(t('prompt.ruleRoutineFacts'));
      expect(build(locale, { contact: 'route' })).not.toContain(t('prompt.ruleRoutineFacts'));
    });

    it(`says a shown page can be saved among the person's apps, where the app has that button (${locale})`, () => {
      expect(build(locale)).toContain(t('prompt.rulePages'));
      expect(build(locale, { team: true })).not.toContain(t('prompt.rulePages'));
      expect(build(locale, { contact: 'route' })).not.toContain(t('prompt.rulePages'));
    });
  }
});

describe('routines in the prompt', () => {
  const routine = {
    id: 'r1',
    botId: 'b1',
    name: 'Triage',
    schedule: { type: 'unscheduled' },
    timezone: 'UTC',
    nextRunAt: null,
    model: '',
    webhookToken: 'secret-token-part',
    emailTrigger: true,
    tableTrigger: null,
    whatsappGroup: null,
    whatsappPeople: false,
    slackReaction: '',
    slackTrigger: null,
    teamsTrigger: null,
    onStartup: false,
  } as unknown as Routine;

  for (const locale of ['en', 'tr'] as const) {
    const t = translator(locale);
    it(`names what starts a routine, never its webhook secret (${locale})`, () => {
      const text = build(locale, { routines: [routine] });
      expect(text).toContain(
        t('prompt.routineStarts', {
          events: [t('prompt.routineEvent.webhook'), t('prompt.routineEvent.email')].join(', '),
        }),
      );
      expect(text).not.toContain('secret-token-part');
    });
  }

  it('lists no events for a routine that only runs on its clock', () => {
    expect(routineEvents({ ...routine, webhookToken: null, emailTrigger: false })).toEqual([]);
  });

  it('names a followed Slack channel as an event', () => {
    expect(
      routineEvents({ ...routine, webhookToken: null, emailTrigger: false, slackTrigger: 'C0123ABCD' }),
    ).toEqual(['slackMessage']);
  });

  it('names a followed Teams place as an event', () => {
    expect(
      routineEvents({
        ...routine,
        webhookToken: null,
        emailTrigger: false,
        teamsTrigger: '19:abc@thread.tacv2',
      }),
    ).toEqual(['teamsMessage']);
  });
});
