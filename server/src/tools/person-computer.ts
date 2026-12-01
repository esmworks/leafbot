import { z } from 'zod';
import { keyPresses, type PersonAction, type PersonComputer, PersonComputerError } from '../computer/person';
import { stuckResult, type ScreenWatch } from '../computer/screen-watch';
import { screenshotImage } from '../engine/fit-image';
import type { AppTool, CardPrep, ToolResult } from '../engine/types';
import type { T } from '../i18n';
import type { Define } from './index';

/** Lets the screen redraw after an action before the bot looks at it again. */
const SETTLE_MS = 500;

/** A window with fewer elements to press or fill than this is probably drawn, not made of elements. */
const FEW = 3;

/** How long a card waits to learn where the keyboard is before it is shown anyway. */
const KEYBOARD_MS = 3000;

export function personComputerErrorText(err: unknown, t: T): string {
  if (err instanceof PersonComputerError) {
    if (err.code === 'accessibility') return t('personComputer.accessibility');
    if (err.code === 'screen') return t('personComputer.screenOff');
    if (err.code === 'busy') return t('personComputer.busy');
    if (err.code === 'offline') return t('personComputer.offline');
    if (err.code === 'refused') return t('personComputer.refused');
    if (err.code === 'blocked') return t('personComputer.blocked');
    if (err.code === 'stale') return t('personComputer.stale');
    if (err.code === 'noWindow') return t('personComputer.noWindow');
    if (err.code === 'disabled') return t('personComputer.disabled');
    if (err.code === 'notEditable') return t('personComputer.notEditable');
    if (err.code === 'secure') return t('personComputer.secure');
    if (err.code === 'wayland') return t('personComputer.wayland');
    if (err.code === 'noAction') return t('personComputer.noAction', { click: '' });
    if (err.code === 'focusLost') return t('personComputer.focusLost');
    if (err.code === 'ownWindow') return t('personComputer.ownWindow');
  }
  return t('personComputer.failed', { message: (err as Error).message });
}

/**
 * The person's own Mac: look at the screen, use the mouse and type, and press or fill the elements of
 * its windows by id. Every one of these goes
 * through the turn's permission check, which asks once in a turn at every level (the name prefix
 * `person_computer_` marks them), so the person says yes before a bot first sees or touches their
 * screen in a piece of work.
 */
export function personComputerTools(opts: {
  def: Define;
  botId: string;
  /** Shown on a Mac offered from afar when it asks whether this bot may use it. */
  botName: string;
  t: T;
  computer: PersonComputer;
  /** The turn's screens, to stop a bot going round in circles (see `ScreenWatch`). */
  watch?: ScreenWatch;
}): AppTool[] {
  const { def, botId, botName, t, computer, watch } = opts;
  const stuck = () => stuckResult(t);

  const guard = async (fn: () => Promise<ToolResult>): Promise<ToolResult> => {
    // Stopped going round in circles: no more steps on the screen this turn.
    if (watch?.stuck) return stuck();
    try {
      return await computer.use(botId, fn, Date.now(), botName);
    } catch (err) {
      return personComputerErrorText(err, t);
    }
  };

  const look = async (): Promise<ToolResult> => {
    const shot = await computer.screenshot();
    if (await watch?.seen(shot.data)) return stuck();
    const system = shot.os === 'windows' ? 'Windows' : shot.os === 'linux' ? 'Linux' : 'macOS';
    const keys =
      shot.os === 'windows'
        ? 'personComputer.windowsKeys'
        : shot.os === 'linux'
          ? 'personComputer.linuxKeys'
          : null;
    const screen = t('personComputer.screen', { system, width: shot.width, height: shot.height });
    return {
      // A bot that knows Mac shortcuts best is told which keys this system wants.
      text: keys ? `${screen} ${t(keys)}` : screen,
      images: [await screenshotImage(shot.data, shot.mimeType)],
    };
  };

  const act = (action: PersonAction, keyboard?: number | null) =>
    guard(async () => {
      await computer.act(action, keyboard);
      await new Promise((r) => setTimeout(r, SETTLE_MS));
      return look();
    });

  /** One line per element, for the bot to read: what it is, where its centre is, what can be done. */
  const listing = async (app?: string): Promise<ToolResult> => {
    const r = await computer.elements(app);
    const head = { app: r.app, window: r.window };
    const quote = (v: string) => (v ? `"${v.replace(/\s+/g, ' ')}"` : '');
    const lines = r.elements.map((e) =>
      [
        e.id,
        e.role,
        quote(e.label),
        quote(e.value),
        `${e.centre.x},${e.centre.y}`,
        e.enabled ? (e.action ?? '') : t('personComputer.elementsOff'),
      ].join(' | '),
    );
    const parts = [
      lines.length
        ? t('personComputer.elements', { ...head, count: lines.length })
        : t('personComputer.elementsNone', head),
      ...lines,
    ];
    if (r.texts.length)
      parts.push(t('personComputer.elementsTexts', { texts: r.texts.map((x) => quote(x)).join(' ; ') }));
    // Web content in a browser or an Electron app often shows next to nothing: the picture is then the way.
    if (r.elements.filter((e) => e.action).length < FEW) parts.push(t('personComputer.elementsFew'));
    if (r.truncated) parts.push(t('personComputer.elementsCut'));
    return parts.join('\n');
  };

  /**
   * Where the keyboard was when the person was asked on a card about the key or text that comes
   * next. Taken by that step as it starts, whatever becomes of it, so it never carries over to a
   * later step the person was not asked about.
   */
  let aimed: number | null = null;
  const takeAim = () => {
    const pid = aimed;
    aimed = null;
    return pid;
  };
  const keepKeyboard = async (): Promise<CardPrep> => {
    aimed = null;
    const owner = await Promise.race([
      computer.keyboardOwner(),
      new Promise<null>((r) => setTimeout(() => r(null), KEYBOARD_MS).unref?.()),
    ]);
    // Leaf Bot itself has the keyboard: the key would go into Leaf Bot, so the person is not asked.
    if (owner?.own) return { refuse: t('personComputer.leafBotFront') };
    return { onYes: () => (aimed = owner?.pid ?? null) };
  };

  // Coordinates are in the last picture; its size depends on the screen, so the limit is checked
  // by the computer, which keeps a point inside the screen.
  const coord = z.number().int().min(0).max(4000);

  return [
    def('person_computer_screenshot', {}, async () => guard(look)),
    def(
      'person_computer_click',
      {
        x: coord,
        y: coord,
        button: z.enum(['left', 'right', 'middle']).default('left'),
        count: z.number().int().min(1).max(3).default(1),
      },
      async (a) => act({ type: 'click', x: a.x, y: a.y, button: a.button, count: a.count }),
    ),
    def('person_computer_elements', { app: z.string().min(1).max(200).optional() }, async (a) =>
      guard(() => listing(a.app)),
    ),
    def('person_computer_press', { element: z.string().min(1).max(20) }, async (a) =>
      guard(async () => {
        try {
          await computer.press(a.element);
        } catch (err) {
          // Nothing to press: the element's centre is where a click would do the same.
          const centre =
            err instanceof PersonComputerError && err.code === 'noAction'
              ? computer.centreOf(a.element)
              : null;
          if (!centre) throw err;
          return t('personComputer.noAction', { click: t('personComputer.noActionClick', centre) });
        }
        return t('personComputer.pressed');
      }),
    ),
    def(
      'person_computer_set_text',
      { element: z.string().min(1).max(20), text: z.string().max(5000) },
      async (a) =>
        guard(async () => {
          await computer.setText(a.element, a.text);
          return t('personComputer.filled');
        }),
    ),
    {
      ...def('person_computer_type', { text: z.string().min(1).max(5000) }, async (a) =>
        act({ type: 'type', text: a.text }, takeAim()),
      ),
      beforeCard: keepKeyboard,
    },
    {
      ...def(
        'person_computer_key',
        {
          keys: z
            .string()
            .min(1)
            .max(100)
            .describe('Key names joined by +, several separated by spaces: Return, cmd+s, cmd+shift+4, Tab'),
        },
        async (a) => {
          const keyboard = takeAim();
          const presses = keyPresses(a.keys);
          if (!presses) return t('personComputer.badKeys', { keys: a.keys });
          return act({ type: 'key', presses }, keyboard);
        },
      ),
      beforeCard: keepKeyboard,
    },
    def(
      'person_computer_scroll',
      {
        x: coord,
        y: coord,
        direction: z.enum(['up', 'down', 'left', 'right']),
        amount: z.number().int().min(1).max(30).default(3),
      },
      async (a) => act({ type: 'scroll', x: a.x, y: a.y, direction: a.direction, amount: a.amount }),
    ),
    def('person_computer_drag', { from_x: coord, from_y: coord, to_x: coord, to_y: coord }, async (a) =>
      act({ type: 'drag', from: { x: a.from_x, y: a.from_y }, to: { x: a.to_x, y: a.to_y } }),
    ),
  ];
}
