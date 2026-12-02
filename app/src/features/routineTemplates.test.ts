import { RoutineCreate, type Connection } from '@leafbot/shared';
import { describe, expect, it, vi } from 'vitest';
import { en } from '@/i18n/en';
import { fromRoutine, templateFields } from './RoutinePage';
import { routineTemplates, TEMPLATE_GROUPS, templateForBot } from './RoutineSteps';

vi.mock('@/lib/api', () => ({ api: {} }));

/** The English catalog stands in for the translator: a template's text is only read, never formatted. */
const t = ((key: string) => (en as Record<string, string>)[key] ?? key) as Parameters<
  typeof routineTemplates
>[0];

describe('routine templates', () => {
  for (const tpl of routineTemplates(t)) {
    it(`${tpl.key} makes a routine the server accepts`, () => {
      const fields = templateFields(tpl);
      const parsed = RoutineCreate.safeParse({
        botId: 'b',
        name: tpl.name,
        prompt: tpl.prompt,
        steps: tpl.steps,
        schedule: tpl.schedule ?? { type: 'daily', time: '09:00' },
        calendarTrigger: tpl.calendarTrigger ?? null,
        condition: tpl.condition ?? null,
      });
      expect(parsed.error?.issues).toBeUndefined();
      // Every text the person sees is written, not a missing key shown as itself.
      expect(tpl.name).not.toMatch(/^routine\./);
      expect(tpl.prompt).not.toMatch(/^routine\./);
      expect(fields.name).toBe(tpl.name);
      expect(TEMPLATE_GROUPS).toContain(tpl.group);
    });
  }

  it('lets a meeting template run on its meetings alone, and clears them for the next template', () => {
    const [before, reply] = [
      routineTemplates(t).find((x) => x.key === 'before')!,
      routineTemplates(t).find((x) => x.key === 'reply')!,
    ];
    expect(templateFields(before)).toMatchObject({
      type: 'unscheduled',
      calendarWhen: 'before',
      calendarMinutes: '30',
    });
    expect(templateFields(reply)).toMatchObject({ calendarWhen: '', condition: null });
    expect(templateFields(reply).type).toBeUndefined();
  });

  it('keeps the urgent mail alert to work hours with a question for the small model', () => {
    const urgent = routineTemplates(t).find((x) => x.key === 'urgent')!;
    expect(templateFields(urgent)).toMatchObject({
      type: 'interval',
      limited: true,
      from: '09:00',
      to: '18:00',
    });
    expect(urgent.condition?.checks[0]).toMatchObject({ kind: 'email', withinHours: 1 });
    expect(fromRoutine().type).toBe('weekdays');
  });

  const gmail = (over: Partial<Connection> = {}) =>
    ({
      id: 'g1',
      url: 'https://gmailmcp.googleapis.com/mcp/v1',
      status: 'connected',
      allBots: false,
      botIds: ['b'],
      tools: [{ name: 'search_threads', enabled: true }],
      ...over,
    }) as Connection;

  it('watches the Gmail inbox when the bot may use a connected Gmail connection', () => {
    const urgent = routineTemplates(t).find((x) => x.key === 'urgent')!;
    const { template, hint } = templateForBot(urgent, [gmail()], 'b');
    expect(hint).toBeUndefined();
    expect(template.condition?.checks[0]).toMatchObject({
      kind: 'tool',
      connectionId: 'g1',
      tool: 'search_threads',
      ask:
        urgent.condition!.checks[0]!.kind === 'email'
          ? (urgent.condition!.checks[0] as { ask: string }).ask
          : '',
    });
    const parsed = RoutineCreate.safeParse({
      botId: 'b',
      name: 'x',
      prompt: 'x',
      schedule: template.schedule,
      condition: template.condition,
    });
    expect(parsed.error?.issues).toBeUndefined();
  });

  it('falls back to the bot’s own address, with a hint, when no Gmail connection is open to the bot', () => {
    const urgent = routineTemplates(t).find((x) => x.key === 'urgent')!;
    for (const list of [[], [gmail({ botIds: ['other'] })], [gmail({ status: 'signed-out' })]]) {
      const { template, hint } = templateForBot(urgent, list, 'b');
      expect(hint).toBe('routine.template.urgent.ownAddress');
      expect(template.condition?.checks[0]?.kind).toBe('email');
    }
    expect(templateForBot(routineTemplates(t)[0]!, [gmail()], 'b').hint).toBeUndefined();
  });
});
