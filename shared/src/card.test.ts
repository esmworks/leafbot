import { describe, expect, it } from 'vitest';
import {
  CARD_LIMITS,
  cardChecklist,
  cardDefaults,
  cardFields,
  cardLink,
  cardPress,
  cardPresses,
  cardText,
  cardTotal,
  cardValueText,
  checkCardValues,
  keptTicks,
  parseCard,
  storedCard,
  totalAmount,
  totalUnread,
  type Card,
} from './card';

const ok = (input: unknown): Card => {
  const r = parseCard(input);
  if (!r.ok) throw new Error(`refused: ${JSON.stringify(r.error)}`);
  return r.card;
};

const reminder = {
  type: 'Card',
  children: [
    { type: 'Title', value: 'Daily reminder', color: '#ff0000', background: 'red' },
    {
      type: 'Form',
      onSubmitAction: { type: 'save_reminder', payload: { id: 'r1' } },
      children: [
        { type: 'Label', value: 'Time', fieldName: 'time' },
        { type: 'Input', name: 'time', defaultValue: '09:00', required: true },
        {
          type: 'Select',
          name: 'repeat',
          placeholder: 'Repeat',
          options: [
            { value: 'weekdays', label: 'Weekdays' },
            { value: 'daily', label: 'Every day' },
          ],
          defaultValue: 'weekdays',
        },
        { type: 'Checkbox', name: 'sound', label: 'Play a sound' },
        { type: 'Button', label: 'Save', submit: true, style: 'primary' },
      ],
    },
  ],
  cancel: { label: 'Not now', action: { type: 'dismiss' } },
};

describe('parseCard', () => {
  it('keeps the props it draws, numbers the nodes and drops styling it does not', () => {
    const card = ok(reminder);
    expect(card.v).toBe(1);
    expect(card.root.id).toBe('n1');
    const title = card.root.children![0]!;
    expect(title).toEqual({ type: 'Title', id: 'n2', value: 'Daily reminder' });
    expect(card.root.cancel).toEqual({ label: 'Not now', action: { type: 'dismiss' } });
  });

  it('reads a tree sent as a JSON string, and puts a bare component in a card', () => {
    const card = ok(JSON.stringify({ type: 'Text', value: 'hi' }));
    expect(card.root.type).toBe('Card');
    expect(card.root.children![0]).toMatchObject({ type: 'Text', value: 'hi' });
  });

  it('turns a bare word into text and unwraps a transition', () => {
    const card = ok({
      type: 'Card',
      children: ['hello', { type: 'Transition', children: { type: 'Divider' } }],
    });
    expect(card.root.children!.map((c) => c.type)).toEqual(['Text', 'Divider']);
  });

  it('wraps a list row given without ListViewItem, and refuses a row outside a list', () => {
    const list = ok({ type: 'ListView', children: [{ type: 'Text', value: 'a' }] });
    expect(list.root.children![0]!.type).toBe('ListViewItem');
    const r = parseCard({ type: 'Card', children: [{ type: 'ListViewItem', children: [] }] });
    expect(r).toMatchObject({ ok: false, error: { issue: 'listItemOutside', path: 'root.children[0]' } });
  });

  it('refuses unknown and undrawn components with where they are', () => {
    expect(parseCard({ type: 'Card', children: [{ type: 'Video' }] })).toMatchObject({
      ok: false,
      error: { issue: 'unknownType', detail: 'Video', path: 'root.children[0]' },
    });
    expect(parseCard({ type: 'Card', children: [{ type: 'Image', src: 'x.png' }] })).toMatchObject({
      ok: false,
      error: { issue: 'unsupported', detail: 'Image:send_file' },
    });
  });

  it('reads "pass" on a box or a choice as a word, not a secret', () => {
    expect(
      parseCard({
        type: 'Card',
        children: [
          { type: 'Checkbox', name: 'qa', label: 'QA pass' },
          { type: 'Select', name: 'pass', options: ['Boarding pass'] },
        ],
      }).ok,
    ).toBe(true);
  });

  it('refuses a field that asks for a secret', () => {
    for (const f of [
      { type: 'Input', name: 'pw', inputType: 'password' },
      { type: 'Input', name: 'api_key' },
      { type: 'Input', name: 'x', placeholder: 'Your password' },
    ]) {
      expect(parseCard({ type: 'Card', children: [f] })).toMatchObject({
        ok: false,
        error: { issue: 'secret' },
      });
    }
  });

  it('refuses two fields of one name, a bad name and a choice without options', () => {
    const twice = {
      type: 'Card',
      children: [
        { type: 'Input', name: 'a' },
        { type: 'Checkbox', name: 'a' },
      ],
    };
    expect(parseCard(twice)).toMatchObject({ ok: false, error: { issue: 'duplicateName', detail: 'a' } });
    expect(parseCard({ type: 'Card', children: [{ type: 'Input', name: '1 x' }] })).toMatchObject({
      ok: false,
      error: { issue: 'badName' },
    });
    expect(parseCard({ type: 'Card', children: [{ type: 'Select', name: 's' }] })).toMatchObject({
      ok: false,
      error: { issue: 'noOptions' },
    });
  });

  it('refuses an action without a type and one with too large a payload', () => {
    const big = 'x'.repeat(CARD_LIMITS.payloadBytes);
    for (const a of [{}, { type: 'has space' }, { type: 'ok', payload: big }]) {
      expect(
        parseCard({ type: 'Card', children: [{ type: 'Button', label: 'B', onClickAction: a }] }),
      ).toMatchObject({
        ok: false,
        error: { issue: 'badAction' },
      });
    }
  });

  it("lets a link's address be longer than another action's payload, up to its own limit", () => {
    const card = (url: string) =>
      parseCard({
        type: 'Card',
        children: [{ type: 'Button', label: 'B', onClickAction: { type: 'open_url', payload: { url } } }],
      });
    const long = `https://example.com/?q=${'x'.repeat(CARD_LIMITS.payloadBytes)}`;
    expect(card(long)).toMatchObject({ ok: true });
    expect(card(`https://example.com/?q=${'x'.repeat(CARD_LIMITS.linkBytes)}`)).toMatchObject({
      ok: false,
      error: { issue: 'badAction' },
    });
  });

  it('refuses a card past its limits', () => {
    const many = {
      type: 'Card',
      children: Array.from({ length: CARD_LIMITS.nodes + 1 }, () => ({ type: 'Spacer' })),
    };
    expect(parseCard(many)).toMatchObject({ ok: false, error: { issue: 'tooManyNodes' } });
    let deep: Record<string, unknown> = { type: 'Text', value: 'x' };
    for (let i = 0; i <= CARD_LIMITS.depth; i++) deep = { type: 'Col', children: [deep] };
    expect(parseCard({ type: 'Card', children: [deep] })).toMatchObject({
      ok: false,
      error: { issue: 'tooDeep' },
    });
    expect(
      parseCard({ type: 'Card', children: [{ type: 'Text', value: 'x'.repeat(CARD_LIMITS.bytes) }] }),
    ).toMatchObject({ ok: false, error: { issue: 'tooLarge' } });
  });

  it('keeps a date picker to days and drops a default that is not an option', () => {
    const card = ok({
      type: 'Card',
      children: [
        { type: 'DatePicker', name: 'd', defaultValue: '2026-12-01T10:00:00Z', min: 'soon' },
        { type: 'RadioGroup', name: 'r', options: ['a', 'b'], defaultValue: 'c' },
      ],
    });
    const [d, r] = card.root.children!;
    expect(d).toMatchObject({ defaultValue: '2026-12-01' });
    expect(d!.min).toBeUndefined();
    expect(r!.defaultValue).toBeUndefined();
    expect(r!.options).toEqual([
      { value: 'a', label: 'a' },
      { value: 'b', label: 'b' },
    ]);
  });

  it('turns a nested card into a plain group', () => {
    const card = ok({ type: 'Card', children: [{ type: 'Card', children: [{ type: 'Text', value: 'x' }] }] });
    expect(card.root.children![0]!.type).toBe('Col');
  });
});

describe('presses and values', () => {
  const card = ok(reminder);

  it('names each field by its label, else its placeholder, else its name', () => {
    expect(cardFields(card).map((f) => [f.name, f.label])).toEqual([
      ['time', 'Time'],
      ['repeat', 'Repeat'],
      ['sound', 'Play a sound'],
    ]);
    expect(cardDefaults(card)).toEqual({ time: '09:00', repeat: 'weekdays', sound: false });
  });

  it("gives a form's submit button the form's action and fields", () => {
    const save = cardPresses(card).find((p) => p.label === 'Save')!;
    expect(save.action).toEqual({ type: 'save_reminder', payload: { id: 'r1' } });
    expect(save.fields.map((f) => f.name)).toEqual(['time', 'repeat', 'sound']);
    const cancel = cardPress(card, 'cancel')!;
    expect(cancel).toMatchObject({ cancel: true, fields: [], action: { type: 'dismiss' } });
  });

  it('sends only the fields outside forms from a button outside a form', () => {
    const c = ok({
      type: 'Card',
      children: [
        { type: 'Input', name: 'outside' },
        { type: 'Form', children: [{ type: 'Input', name: 'inside' }] },
        { type: 'Button', label: 'Go' },
      ],
    });
    const go = cardPresses(c).find((p) => p.label === 'Go')!;
    expect(go.fields.map((f) => f.name)).toEqual(['outside']);
    expect(go.action).toBeUndefined();
  });

  it('checks values against the fields and drops the rest', () => {
    const save = cardPresses(card).find((p) => p.label === 'Save')!;
    expect(checkCardValues(save, { time: ' 10:30 ', repeat: 'daily', sound: true, extra: 'x' })).toEqual({
      ok: true,
      values: { time: '10:30', repeat: 'daily', sound: true },
    });
    expect(checkCardValues(save, { time: '', repeat: 'daily' })).toMatchObject({
      ok: false,
      issue: 'required',
    });
    expect(checkCardValues(save, { time: '1', repeat: 'hourly' })).toMatchObject({
      ok: false,
      issue: 'notOption',
    });
    expect(checkCardValues(cardPress(card, 'cancel')!, {})).toEqual({ ok: true, values: {} });
  });

  it('checks dates, numbers and mail addresses', () => {
    const c = ok({
      type: 'Card',
      children: [
        { type: 'DatePicker', name: 'd', min: '2026-01-01', max: '2026-12-31' },
        { type: 'Input', name: 'n', inputType: 'number' },
        { type: 'Input', name: 'e', inputType: 'email' },
      ],
      confirm: { label: 'OK' },
    });
    const press = cardPress(c, 'confirm')!;
    expect(checkCardValues(press, { d: '2026-02-30' })).toMatchObject({ issue: 'badDate' });
    expect(checkCardValues(press, { d: '2027-01-01' })).toMatchObject({ issue: 'outOfRange' });
    expect(checkCardValues(press, { n: 'ten' })).toMatchObject({ issue: 'notNumber' });
    expect(checkCardValues(press, { e: 'nope' })).toMatchObject({ issue: 'badEmail' });
    expect(checkCardValues(press, { d: '2026-05-05', n: 3, e: 'a@b.co' })).toEqual({
      ok: true,
      values: { d: '2026-05-05', n: '3', e: 'a@b.co' },
    });
  });

  it('reads a value by its option label and a checkbox in the words given', () => {
    const [, repeat, sound] = cardFields(card);
    expect(cardValueText(repeat!, 'daily', { yes: 'Yes', no: 'No' })).toBe('Every day');
    expect(cardValueText(sound!, false, { yes: 'Yes', no: 'No' })).toBe('No');
  });

  it('lets a list row be pressed by the words it shows', () => {
    const list = ok({
      type: 'ListView',
      children: [
        {
          type: 'ListViewItem',
          onClickAction: { type: 'pick', payload: { id: 7 } },
          children: [
            { type: 'Text', value: 'Standing desk' },
            { type: 'Badge', label: '$299' },
          ],
        },
      ],
    });
    expect(cardPresses(list)).toEqual([
      {
        ref: 'n2',
        label: 'Standing desk · $299',
        cancel: false,
        action: { type: 'pick', payload: { id: 7 } },
        fields: [],
      },
    ]);
  });

  it('opens only http(s) links', () => {
    expect(cardLink({ type: 'open_url', payload: { url: 'https://example.com/a' } })).toBe(
      'https://example.com/a',
    );
    expect(cardLink({ type: 'open_url', payload: { url: 'javascript:alert(1)' } })).toBeNull();
    expect(cardLink({ type: 'other', payload: { url: 'https://example.com' } })).toBeNull();
  });
});

describe('cardText', () => {
  it('writes a card as lines a chat app can show', () => {
    expect(cardText(ok(reminder))).toBe(
      [
        'Daily reminder',
        'Time: 09:00',
        'Repeat: Weekdays / Every day',
        '☐ Play a sound',
        '[Save]',
        '[Not now]',
      ].join('\n'),
    );
  });

  it('writes a list row on one line', () => {
    const list = ok({
      type: 'ListView',
      children: [
        {
          type: 'ListViewItem',
          children: [
            { type: 'Title', value: 'A' },
            { type: 'Caption', value: 'b' },
          ],
        },
      ],
    });
    expect(cardText(list)).toBe('• A · b');
  });
});

describe('storedCard', () => {
  it('reads back only a card', () => {
    const card = ok(reminder);
    expect(storedCard(JSON.parse(JSON.stringify(card)))).toEqual(card);
    expect(storedCard({ v: 2, root: {} })).toBeNull();
    expect(storedCard('x')).toBeNull();
  });
});

const signups = {
  type: 'Chart',
  data: [
    { day: 'Nov 1', signups: 120, visits: '900' },
    { day: 'Nov 2', signups: 98, visits: 1000 },
    { day: 'Nov 3', signups: 'n/a', visits: 1100 },
    { day: 'Nov 4', signups: 208, visits: 1200, extra: 'dropped' },
  ],
  series: [
    { type: 'line', dataKey: 'signups', label: 'Signups' },
    { type: 'bar', dataKey: 'visits', color: 'purple-500' },
  ],
  xAxis: { dataKey: 'day' },
  ranges: [2, 2, 30, 'x'],
};

describe('charts and meters', () => {
  it("keeps a chart in ChatKit's shape, with only the keys it draws", () => {
    const chart = ok(signups).root.children![0]!;
    expect(chart.series).toEqual([
      { type: 'line', dataKey: 'signups', label: 'Signups', color: 'blue' },
      { type: 'bar', dataKey: 'visits', label: 'visits', color: 'violet' },
    ]);
    expect(chart.data).toEqual([
      { day: 'Nov 1', signups: 120, visits: 900 },
      { day: 'Nov 2', signups: 98, visits: 1000 },
      { day: 'Nov 3', signups: null, visits: 1100 },
      { day: 'Nov 4', signups: 208, visits: 1200 },
    ]);
    expect(chart.xAxis).toEqual({ dataKey: 'day' });
    expect(chart.ranges).toEqual([2, 30]);
  });

  it('gives unnamed series the colors left in the fixed order', () => {
    const chart = ok({
      type: 'Chart',
      data: [{ a: 1, b: 2, c: 3 }],
      series: [{ dataKey: 'a' }, { dataKey: 'b', color: 'blue' }, { dataKey: 'c' }],
    }).root.children![0]!;
    expect((chart.series as { color: string }[]).map((s) => s.color)).toEqual(['orange', 'blue', 'aqua']);
    // No axis key and none left over: the points are numbered.
    expect(chart.xAxis).toEqual({ dataKey: '#' });
    expect((chart.data as Record<string, unknown>[])[0]!['#']).toBe('1');
  });

  it('refuses a chart that would draw nothing, or too much', () => {
    expect(parseCard({ type: 'Chart', data: [], series: ['a'] })).toMatchObject({
      ok: false,
      error: { issue: 'noData' },
    });
    expect(parseCard({ type: 'Chart', data: [{ a: 'x' }], series: ['a'] })).toMatchObject({
      ok: false,
      error: { issue: 'badSeries', detail: 'a', path: 'root.children[0].series[0]' },
    });
    const rows = Array.from({ length: CARD_LIMITS.chartPoints + 1 }, (_, i) => ({ a: i }));
    expect(parseCard({ type: 'Chart', data: rows, series: ['a'] })).toMatchObject({
      ok: false,
      error: { issue: 'tooManyItems' },
    });
  });

  it('writes a chart as a line per series, and meters as their numbers', () => {
    const card = ok({
      type: 'Card',
      children: [
        {
          type: 'Row',
          children: [{ type: 'Stat', label: 'Signups', value: 1284, delta: '+12%', trend: 'up' }],
        },
        { type: 'Progress', label: 'Launch beta', value: 9, max: 10, variant: 'ring' },
        { type: 'Progress', label: 'Docs', value: 70 },
        signups,
      ],
    });
    expect(cardText(card)).toBe(
      [
        'Signups: 1284 (+12%)',
        'Launch beta: 9/10',
        'Docs: 70%',
        'Signups: 120 → 208 (98–208) · Nov 1 – Nov 4',
        'visits: 900 → 1200 (900–1200) · Nov 1 – Nov 4',
      ].join('\n'),
    );
  });

  it('refuses a meter without its number', () => {
    expect(parseCard({ type: 'Progress', value: 'most' })).toMatchObject({
      ok: false,
      error: { issue: 'missing', detail: 'value' },
    });
  });
});

describe('field variants', () => {
  const rsvp = ok({
    type: 'Card',
    children: [
      {
        type: 'RadioGroup',
        name: 'ticket',
        variant: 'segmented',
        defaultValue: 'std',
        options: [
          { value: 'student', label: 'Student $19' },
          { value: 'std', label: 'Standard $49' },
        ],
      },
      { type: 'Input', name: 'guests', inputType: 'number', variant: 'stepper', min: 0, max: 4 },
      { type: 'Input', name: 'note', variant: 'stepper', min: 3 },
      { type: 'Checkbox', name: 'design', label: 'Design', variant: 'chip' },
      { type: 'Button', label: 'Register', onClickAction: { type: 'rsvp' } },
    ],
  });

  it('keeps variants and leaves number bounds off text inputs', () => {
    const [ticket, guests, note, design] = rsvp.root.children!;
    expect(ticket).toMatchObject({ variant: 'segmented' });
    expect(guests).toMatchObject({ variant: 'stepper', min: 0, max: 4 });
    expect(note).not.toHaveProperty('variant');
    expect(note).not.toHaveProperty('min');
    expect(design).toMatchObject({ variant: 'chip' });
  });

  it('starts a stepper at the number it shows', () => {
    expect(cardDefaults(rsvp)).toEqual({ ticket: 'std', guests: '0', design: false });
  });

  it('holds a number within its bounds', () => {
    const press = cardPress(rsvp, rsvp.root.children![4]!.id)!;
    expect(checkCardValues(press, { ticket: 'std', guests: '5' })).toMatchObject({
      ok: false,
      issue: 'numberRange',
    });
    expect(checkCardValues(press, { ticket: 'std', guests: '2', design: true })).toEqual({
      ok: true,
      values: { ticket: 'std', guests: '2', note: '', design: true },
    });
  });
});

describe('checklists', () => {
  const list = ok({
    type: 'Card',
    children: [
      { type: 'Checkbox', name: 'a', label: 'A', defaultChecked: true, onChangeAction: { type: 'tick' } },
      { type: 'Checkbox', name: 'b', label: 'B', onChangeAction: { type: 'tick' }, description: 'waiting' },
      { type: 'Checkbox', name: 'c', label: 'C' },
    ],
  });

  it('finds the items ticked on their own', () => {
    expect(cardChecklist(list).map((f) => f.name)).toEqual(['a', 'b']);
  });

  it('leaves a box in a form to the form, whatever it does on change', () => {
    const form = ok({
      type: 'Form',
      onSubmitAction: { type: 'save' },
      children: [{ type: 'Checkbox', name: 'x', label: 'X', onChangeAction: { type: 'tick' } }],
    });
    expect(cardChecklist(form)).toEqual([]);
  });

  it('writes each box as it stands', () => {
    expect(cardText(list)).toBe('☑ A\n☐ B (waiting)\n☐ C');
    expect(cardText(list, { a: false, b: true })).toBe('☐ A\n☑ B (waiting)\n☐ C');
  });

  it('keeps the person’s ticks on items the bot left alone', () => {
    const next = ok({
      type: 'Card',
      children: [
        { type: 'Checkbox', name: 'a', label: 'A', onChangeAction: { type: 'tick' } },
        { type: 'Checkbox', name: 'b', label: 'B', onChangeAction: { type: 'tick' } },
      ],
    });
    expect(keptTicks(list, next, { a: true, b: true, gone: true })).toEqual({ b: true });
  });
});

describe('totals', () => {
  const budget = {
    type: 'Card',
    children: [
      { type: 'Input', name: 'lodging', inputType: 'number', defaultValue: '1200' },
      { type: 'Input', name: 'food', inputType: 'number', defaultValue: '450.5' },
      { type: 'Input', name: 'note', placeholder: 'Note' },
      { type: 'Total', label: 'Trip', of: ['lodging', 'food', 'food'], currency: 'usd' },
    ],
  };

  it('keeps the number fields it adds, once each, and its currency in capitals', () => {
    const total = ok(budget).root.children![3]!;
    expect(total).toMatchObject({ type: 'Total', label: 'Trip', of: ['lodging', 'food'], currency: 'USD' });
  });

  it('adds what is filled in, counting an empty or unreadable field as nothing', () => {
    const total = ok(budget).root.children![3]!;
    expect(cardTotal(total, { lodging: '1200', food: '450.5' })).toBe(1650.5);
    expect(cardTotal(total, { lodging: '0.1', food: '0.2' })).toBe(0.3);
    expect(cardTotal(total, { lodging: '', food: 'abc' })).toBe(0);
  });

  it('reads its amount in the currency or with the unit', () => {
    const total = ok(budget).root.children![3]!;
    expect(totalAmount(total, 1650.5, 'en-US')).toBe('$1,650.50');
    expect(totalAmount({ type: 'Total', id: 'x', unit: 'h' }, 7.25, 'en-US')).toBe('7.25 h');
    // Plain text reads the same in every language: no grouping marks, the code after the number.
    expect(cardText(ok(budget))).toContain('Trip: 1650.50 USD');
  });

  it('reads a decimal comma as phone keyboards in comma locales type it', () => {
    const total = ok(budget).root.children![3]!;
    expect(cardTotal(total, { lodging: '10', food: '12,5' })).toBe(22.5);
    expect(totalUnread(total, { lodging: '10', food: '12,5' })).toEqual([]);
    expect(totalUnread(total, { lodging: '1.2.3', food: '' })).toEqual(['lodging']);
  });

  it('sends a number typed with a decimal comma with a point', () => {
    const press = cardPress(
      ok({ ...budget, children: [...budget.children, { type: 'Button', label: 'Save' }] }),
      'n6',
    )!;
    expect(checkCardValues(press, { lodging: '12,5', food: '3' })).toEqual({
      ok: true,
      values: { lodging: '12.5', food: '3', note: '' },
    });
  });

  it('reads in text inside a row too', () => {
    const card = ok({
      type: 'Card',
      children: [
        {
          type: 'Row',
          children: [
            { type: 'Input', name: 'a', inputType: 'number', defaultValue: '5' },
            { type: 'Total', label: 'Sum', of: ['a'] },
          ],
        },
      ],
    });
    expect(cardText(card)).toContain('Sum: 5');
  });

  it('refuses a name that is not a number field on the card, or none at all', () => {
    expect(
      parseCard({
        ...budget,
        children: [...budget.children.slice(0, 3), { type: 'Total', label: 'T', of: ['note'] }],
      }),
    ).toMatchObject({
      ok: false,
      error: { path: 'root.children[3].of', issue: 'notNumberField', detail: 'note' },
    });
    expect(parseCard({ type: 'Total', label: 'T' })).toMatchObject({
      ok: false,
      error: { issue: 'missing', detail: 'of' },
    });
  });
});
