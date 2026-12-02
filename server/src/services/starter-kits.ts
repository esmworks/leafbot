import { catalogEntry, RoutineCreate, STARTER_KITS, type StarterId } from '@leafbot/shared';
import { translator } from '../i18n';
import type { Services } from './index';

export interface StarterKitResult {
  /** Skill names switched on for the bot. */
  skills: string[];
  /** Routines made, all switched off. */
  routines: number;
  /** Catalog ids of the apps offered in its conversation. */
  apps: string[];
}

/**
 * Sets up what a ready-made bot brings, after the bot itself is made (see `STARTER_KITS`).
 *
 * - A skill is switched on for this bot alone. One the person already has by that name is used
 *   as it is, so text they changed stays theirs; one they do not have is written in the server's
 *   language.
 * - A routine is made switched off: nothing runs before the person has looked at it and its time.
 * - An app it works best with is offered in the bot's conversation with a Connect button, unless
 *   it is already connected for the bot. Nothing is connected: each app asks for the person's own
 *   account.
 *
 * Each part is done on its own, so one that fails (a routine limit, a skill name taken in a way
 * that cannot be read) leaves the others and the bot in place.
 */
export class StarterKitService {
  constructor(private services: Services) {}

  async install(botId: string, starter: StarterId, userId: string): Promise<StarterKitResult> {
    const kit = STARTER_KITS[starter];
    const s = this.services;
    const t = translator(await s.settings.locale());
    const result: StarterKitResult = { skills: [], routines: 0, apps: [] };

    if (kit.skills.length) {
      const have = new Map((await s.skills.list()).map((k) => [k.name, k.id]));
      for (const name of kit.skills) {
        try {
          const id = have.get(name);
          if (id) await s.skills.setBot(id, botId, true);
          else
            await s.skills.create(
              {
                name,
                description: t(`kit.skill.${name}.description`),
                body: t(`kit.skill.${name}.body`),
                botIds: [botId],
              },
              userId,
            );
          result.skills.push(name);
        } catch (err) {
          console.warn(`Starter skill ${name} for bot ${botId} was not set up: ${String(err)}`);
        }
      }
    }

    if (kit.routines.length) {
      const { timezone } = await s.settings.all();
      for (const r of kit.routines) {
        try {
          await s.routines.create(
            RoutineCreate.parse({
              botId,
              name: t(`kit.routine.${r.key}.name`),
              prompt: t(`kit.routine.${r.key}.prompt`),
              schedule: r.schedule,
              timezone,
              enabled: false,
              // A run missed while the server was off is not worth catching up: the next one comes.
              missed: 'skip',
              // Each run says what changed since the last one.
              carryReport: true,
            }),
            userId,
          );
          result.routines++;
        } catch (err) {
          console.warn(`Starter routine ${r.key} for bot ${botId} was not made: ${String(err)}`);
        }
      }
    }

    const offered = kit.apps.filter((id) => catalogEntry(id));
    if (offered.length) {
      const connections = await s.connections.list(userId);
      const thread = await s.threads.main(botId, userId);
      for (const id of offered) {
        const open = connections.some(
          (c) => c.catalogId === id && c.status === 'connected' && (c.allBots || c.botIds.includes(botId)),
        );
        if (open) continue;
        await s.threads.addMessage({
          threadId: thread.id,
          role: 'system',
          author: `bot:${botId}`,
          text: t('kit.appReason', { app: catalogEntry(id)!.name }),
          props: { suggestApp: id },
          quiet: true,
        });
        result.apps.push(id);
      }
    }
    return result;
  }
}
