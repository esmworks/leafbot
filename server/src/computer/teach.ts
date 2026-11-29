import type { MacWatched } from '@leafbot/shared/mac';
import type { Target, TeachStep } from '../browser/teach';
import type { PersonComputer } from './person';

/**
 * Teaching a task by showing it on the person's own computer: what the helper wrote down (see
 * `MacWatched`) becomes the same steps the bot's browser lessons make, so the skill is written by
 * the same code. The helpers name elements by their platform's roles (macOS accessibility, Windows UI
 * Automation); a person is told "the button", "the field", whichever system it came from.
 */

const WHAT: [RegExp, Target['what']][] = [
  [/^(Link|Hyperlink)$/, 'link'],
  [/^(CheckBox|Switch|ToggleButton|CheckBoxMenuItem|RadioButton)$/, 'checkbox'],
  [/^(PopUpButton|MenuButton|ComboBox|MenuBarItem|MenuBar|SplitButton)$/, 'menu'],
  [/^(MenuItem|MenuBarItem|Tab|TabItem|ListItem|TreeItem|DataItem|Row|Cell|Option|Menu)$/, 'option'],
  [/^(TextField|TextArea|SearchField|Edit|Document)$/, 'field'],
  [/^(Button|DisclosureTriangle|IncrementArrow|DecrementArrow|Stepper)$/, 'button'],
];

/** What an element is called to a person, from its accessibility role or UI Automation control type. */
export function whatOfRole(role: string): Target['what'] {
  return WHAT.find(([re]) => re.test(role))?.[1] ?? 'element';
}

/** The step the person's action stands for. */
export function computerStep(w: MacWatched): TeachStep {
  const place = { app: w.place.app, window: w.place.window };
  const target = (secret: boolean): Target => ({
    what: whatOfRole(w.place.role),
    label: w.place.label,
    secret,
  });
  switch (w.kind) {
    case 'click':
      return { kind: 'app-click', target: target(false), place, button: w.button, count: w.count };
    case 'drag':
      return { kind: 'app-drag', target: target(false), place };
    case 'scroll':
      return { kind: 'app-scroll', direction: w.direction, place };
    case 'type':
      return {
        kind: 'app-type',
        target: target(w.secret),
        text: w.secret ? '' : w.text,
        secret: w.secret,
        place,
      };
    case 'key':
      return { kind: 'app-key', keys: w.keys, place };
  }
}

/** The steps of a recording, in order. A text typed with nothing in it is left out. */
export function computerSteps(watched: readonly MacWatched[]): TeachStep[] {
  return watched.filter((w) => w.kind !== 'type' || w.secret || w.text !== '').map(computerStep);
}

/** What a lesson on the person's computer looks like to the page while it is recorded. */
export interface ComputerLesson {
  steps: TeachStep[];
  /** The recording stopped by itself: at its limit of steps or of time, or its computer went away. */
  ended: boolean;
  /** Its computer went away: the recording stopped with it and nothing is kept. */
  lost?: boolean;
}

interface Taught {
  computer: PersonComputer;
  userId: string;
  botName: string;
}

/**
 * The lessons being recorded on people's computers, one per bot. A lesson belongs to the person who
 * started it and the computer it started on, which is the one asked for every later step: a person
 * who signs in from elsewhere does not see or end another's. The recording itself lives in the
 * helper, which keeps it only in memory and ends it on its own after a while.
 */
export class ComputerTeaching {
  private on = new Map<string, Taught>();

  private of(botId: string, userId: string): Taught | null {
    const t = this.on.get(botId);
    if (!t || t.userId !== userId) return null;
    if (!t.computer.isWatching(botId)) {
      this.on.delete(botId);
      return null;
    }
    return t;
  }

  /** Whether `userId`'s lesson for `botId` is being recorded on a computer. */
  active(botId: string, userId: string): boolean {
    return this.of(botId, userId) !== null;
  }

  async start(botId: string, botName: string, userId: string, computer: PersonComputer): Promise<void> {
    await computer.startWatch(botId, botName);
    this.on.set(botId, { computer, userId, botName });
  }

  /** The steps so far. A computer that cannot be reached ends the lesson: its recording stops with its use. */
  async read(botId: string, userId: string): Promise<ComputerLesson | null> {
    const t = this.of(botId, userId);
    if (!t) return null;
    try {
      const r = await t.computer.readWatch(botId, t.botName);
      return { steps: computerSteps(r.steps), ended: !r.recording };
    } catch {
      this.on.delete(botId);
      return { steps: [], ended: true, lost: true };
    }
  }

  /** Ends the lesson and gives its steps; null when none is recorded here. A lost computer gives none. */
  async stop(botId: string, userId: string): Promise<TeachStep[] | null> {
    const t = this.of(botId, userId);
    if (!t) return null;
    this.on.delete(botId);
    try {
      return computerSteps((await t.computer.stopWatch(botId, t.botName)).steps);
    } catch {
      return [];
    }
  }
}
