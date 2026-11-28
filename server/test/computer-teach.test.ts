import type { MacWatched } from '@leafbot/shared/mac';
import { describe, expect, it } from 'vitest';
import { stepLines, stepsText } from '../src/browser/teach';
import { computerSteps, whatOfRole } from '../src/computer/teach';
import { translator } from '../src/i18n';

const en = translator('en') as unknown as (key: string, params?: Record<string, string | number>) => string;
const tr = translator('tr') as unknown as (key: string, params?: Record<string, string | number>) => string;

const at = (role: string, label: string, app = 'TextEdit', window = 'Untitled') => ({
  app,
  window,
  role,
  label,
});

describe('what the person did on their computer, as steps of a lesson', () => {
  it('names elements as a person would, whichever system gave the role', () => {
    expect(whatOfRole('Button')).toBe('button');
    expect(whatOfRole('Hyperlink')).toBe('link');
    expect(whatOfRole('TextField')).toBe('field');
    expect(whatOfRole('Edit')).toBe('field');
    expect(whatOfRole('CheckBox')).toBe('checkbox');
    expect(whatOfRole('PopUpButton')).toBe('menu');
    expect(whatOfRole('MenuItem')).toBe('option');
    expect(whatOfRole('TabItem')).toBe('option');
    expect(whatOfRole('Slider')).toBe('element');
    expect(whatOfRole('')).toBe('element');
  });

  it('reads a click as the button, and the app and window it was in', () => {
    const steps = computerSteps([{ kind: 'click', button: 'left', count: 1, place: at('Button', 'Save') }]);
    expect(stepLines(steps, en)).toEqual(['Click the button “Save” in TextEdit – Untitled.']);
    expect(stepLines(steps, tr)).toEqual(['TextEdit – Untitled içinde tıkla: “Save” düğme.']);
  });

  it('tells double, right and middle clicks, drags and scrolls apart', () => {
    const w = (step: MacWatched) => step;
    const steps = computerSteps([
      w({ kind: 'click', button: 'left', count: 2, place: at('Cell', 'Invoice 42') }),
      w({ kind: 'click', button: 'right', count: 1, place: at('Row', '') }),
      w({ kind: 'click', button: 'left', count: 3, place: at('StaticText', 'Total') }),
      w({ kind: 'drag', place: at('Image', 'photo.png', 'Finder', '') }),
      w({ kind: 'scroll', direction: 'down', place: at('Element', '', 'Safari', 'Reports') }),
    ]);
    expect(stepLines(steps, en)).toEqual([
      'Double-click the option “Invoice 42” in TextEdit – Untitled.',
      'Right-click the option in TextEdit – Untitled.',
      'Triple-click the element “Total” in TextEdit – Untitled.',
      'Drag the element “photo.png” in Finder.',
      'Scroll down in Safari – Reports.',
    ]);
  });

  it('writes typed text and shortcuts, and keeps a password out of the lesson', () => {
    const steps = computerSteps([
      {
        kind: 'type',
        text: 'weekly report',
        secret: false,
        place: at('TextField', 'Search', 'Safari', 'Home'),
      },
      { kind: 'type', text: 'hunter2', secret: true, place: at('TextField', 'Password', 'Safari', 'Home') },
      { kind: 'key', keys: 'cmd+s', place: at('Element', '', 'Safari', 'Home') },
    ]);
    const text = stepsText(steps, en);
    expect(text).toContain('1. Type “weekly report” into the field “Search” in Safari – Home.');
    expect(text).toContain(
      '2. Enter the password for the field “Password” in Safari – Home: never type it yourself',
    );
    expect(text).toContain('3. Press cmd+s in Safari – Home.');
    expect(text).not.toContain('hunter2');
    // A password is not turned into a recorded text even if a helper sent it.
    expect(steps[1]).toMatchObject({ kind: 'app-type', text: '', secret: true });
  });

  it('leaves out a typed text that was deleted again, and names an app with no window by its name alone', () => {
    const steps = computerSteps([
      { kind: 'type', text: '', secret: false, place: at('TextField', 'Search') },
      { kind: 'scroll', direction: 'up', place: at('Element', '', 'Preview', '') },
    ]);
    expect(steps).toHaveLength(1);
    expect(stepLines(steps, en)).toEqual(['Scroll up in Preview.']);
  });

  it('does not change how a lesson in the bot’s browser is written', () => {
    const text = stepsText(
      [
        { kind: 'open', url: 'https://crm.example/raporlar' },
        {
          kind: 'click',
          target: { what: 'button', label: 'Dışa aktar', secret: false },
          url: 'https://crm.example/raporlar',
        },
      ],
      en,
    );
    expect(text).toBe('1. Open https://crm.example/raporlar.\n2. Click the button “Dışa aktar”.');
  });
});
