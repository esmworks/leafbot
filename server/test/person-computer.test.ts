import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Approval, Bot, Message, PersonComputerState, Routine, Thread } from '@leafbot/shared';
import { localShot, MAC_WATCH_QUIET_MS } from '@leafbot/shared/mac';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  helperDriver,
  keyPresses,
  keysSubmit,
  PersonComputer,
  PersonComputerError,
  type PersonComputerDriver,
  shotSize,
  submitsOnMac,
  toScreen,
} from '../src/computer/person';
import { STUCK_AFTER } from '../src/computer/screen-watch';
import { personComputerErrorText } from '../src/tools/person-computer';
import { translator } from '../src/i18n';
import { testServer, waitFor, type TestServer } from './helpers';

/** A 1x1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/** Stands in for the helper: answers as macOS would and keeps what it was asked to do. */
class FakeHelper implements PersonComputerDriver {
  sent: Record<string, unknown>[] = [];
  accessibility = true;
  screen = true;
  /** Input Monitoring; not said at all while undefined, as a helper that predates it. */
  input: boolean | undefined = undefined;
  /** What the helper answers to an op, instead of a plain yes. */
  answers: Record<string, Record<string, unknown>> = {};
  async send(req: Record<string, unknown>) {
    this.sent.push(req);
    const custom = this.answers[String(req.op)];
    if (custom && this.accessibility) return custom;
    const status = {
      accessibility: this.accessibility,
      screen: this.screen,
      ...(this.input !== undefined && { input: this.input }),
      width: 1512,
      height: 982,
    };
    if (req.op === 'status' || req.op === 'request') return { ok: true, ...status };
    if (!this.accessibility) return { ok: false, error: 'accessibility' };
    return { ok: true };
  }
  close() {}
  ops() {
    return this.sent.filter((r) => r.op !== 'status');
  }
}

const fakeMac = (helper: FakeHelper) => {
  const scaled: { width: number; height: number }[] = [];
  const mac = new PersonComputer(
    helper,
    localShot({
      capture: (file) => writeFile(file, PNG),
      scale: async (_file, size) => {
        scaled.push(size);
      },
    }),
  );
  return { mac, scaled };
};

describe('kişinin Mac’i: tuşlar ve koordinatlar', () => {
  it('tuş adlarını macOS tuş kodlarına çevirir', () => {
    expect(keyPresses('cmd+s')).toEqual([{ code: 1, modifiers: ['command'] }]);
    expect(keyPresses('Return')).toEqual([{ code: 36, modifiers: [] }]);
    expect(keyPresses('ctrl+alt+Delete Tab')).toEqual([
      { code: 117, modifiers: ['control', 'option'] },
      { code: 48, modifiers: [] },
    ]);
    expect(keyPresses('super+space')).toEqual([{ code: 49, modifiers: ['command'] }]);
    expect(keyPresses('Escape')).toEqual([{ code: 53, modifiers: [] }]);
    expect(keyPresses('cmd+')).toBeNull();
    expect(keyPresses('cmd+nope')).toBeNull();
    expect(keyPresses('s+cmd')).toBeNull();
    expect(keyPresses('   ')).toBeNull();
  });

  it('Return ve kısayolları gönderebilen tuşlar sayar; düz harf ve Shift sayılmaz', () => {
    expect(keysSubmit(keyPresses('Return')!)).toBe(true);
    expect(keysSubmit(keyPresses('cmd+v')!)).toBe(true);
    expect(keysSubmit(keyPresses('shift+a')!)).toBe(false);
    expect(keysSubmit(keyPresses('Tab')!)).toBe(false);
  });

  it('Mac’te gönderebilecek adımları ayırır', () => {
    expect(submitsOnMac('mcp__leafbot__person_computer_key', { keys: 'Return' })).toBe(true);
    expect(submitsOnMac('mcp__leafbot__person_computer_key', { keys: 'cmd+v' })).toBe(true);
    expect(submitsOnMac('mcp__leafbot__person_computer_key', { keys: 'bilinmeyen' })).toBe(true);
    expect(submitsOnMac('mcp__leafbot__person_computer_key', { keys: 'Tab' })).toBe(false);
    expect(submitsOnMac('mcp__leafbot__person_computer_type', { text: 'ls\n' })).toBe(true);
    expect(submitsOnMac('mcp__leafbot__person_computer_type', { text: 'merhaba' })).toBe(false);
    expect(submitsOnMac('mcp__leafbot__person_computer_click', { x: 1, y: 1 })).toBe(false);
  });

  it('ekranı şeklini koruyarak küçültür ve görüntüdeki noktayı ekrana geri çevirir', () => {
    const screen = { width: 1512, height: 982 };
    const shot = shotSize(screen);
    expect(shot.width).toBeLessThanOrEqual(1280);
    expect(shot.height).toBeLessThanOrEqual(800);
    expect(shot.width / shot.height).toBeCloseTo(1512 / 982, 2);
    expect(toScreen({ x: 0, y: 0 }, screen)).toEqual({ x: 0, y: 0 });
    expect(toScreen({ x: shot.width, y: shot.height }, screen)).toEqual({ x: 1511, y: 981 });
    expect(toScreen({ x: shot.width / 2, y: shot.height / 2 }, screen)).toEqual({ x: 756, y: 491 });
    // A small screen is not made bigger.
    expect(shotSize({ width: 1024, height: 768 })).toEqual({ width: 1024, height: 768 });
  });
});

/** A listing as the helper answers it: a calculator's display, a field, two buttons. */
const LISTING = {
  ok: true,
  app: 'Hesap Makinesi',
  window: 'Hesap Makinesi',
  elements: [
    {
      id: '4.1',
      role: 'Button',
      label: '7',
      value: '',
      x: 100,
      y: 200,
      width: 40,
      height: 40,
      enabled: true,
      action: 'press',
    },
    {
      id: '4.2',
      role: 'TextField',
      label: 'Ara',
      value: 'x'.repeat(500),
      x: 0,
      y: 0,
      width: 200,
      height: 20,
      enabled: true,
      action: 'edit',
    },
    {
      id: '4.3',
      role: 'StaticImage',
      label: 'Logo',
      value: '',
      x: 10,
      y: 10,
      width: 8,
      height: 8,
      enabled: false,
      action: null,
    },
    { id: 'kötü', role: 'Button', label: 'atılır', x: 1, y: 1, width: 1, height: 1 },
  ],
  texts: ['1.234', '  ', 42, 'Sonuç'],
  truncated: false,
};

describe('kişinin Linux bilgisayarı', () => {
  it('sistemini helper söylediği gibi okur ve Wayland’ı çevrilmiş bir nedenle reddeder', async () => {
    const helper = new FakeHelper();
    helper.answers.status = {
      ok: true,
      accessibility: true,
      screen: true,
      width: 1920,
      height: 1080,
      os: 'linux',
    };
    const computer = new PersonComputer(helper, async () => ({ data: 'x', mimeType: 'image/png' }));
    expect((await computer.status()).os).toBe('linux');

    const wayland: PersonComputerDriver = { send: async () => ({ ok: false, error: 'wayland' }), close() {} };
    const err = await new PersonComputer(wayland).status().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PersonComputerError);
    expect((err as PersonComputerError).code).toBe('wayland');
    expect(personComputerErrorText(err, translator('en'))).toMatch(/Wayland/);
    expect(personComputerErrorText(err, translator('tr'))).toMatch(/Wayland/);
  });
});

describe('kişinin Mac’i: pencere öğeleri', () => {
  it('öğeleri kimlikleri ve görüntüdeki merkezleriyle verir, bozuk olanı atar', async () => {
    const helper = new FakeHelper();
    helper.answers.elements = LISTING;
    const { mac } = fakeMac(helper);
    const r = await mac.elements('Hesap Makinesi');
    expect(helper.ops()).toEqual([{ op: 'elements', app: 'Hesap Makinesi' }]);
    expect(r.app).toBe('Hesap Makinesi');
    expect(r.elements.map((e) => e.id)).toEqual(['4.1', '4.2', '4.3']);
    // Screen 1512x982 is shown in a 1232x800 picture: the centre (120, 220) lands at (98, 179).
    expect(r.elements[0]!.centre).toEqual({ x: 98, y: 179 });
    expect(r.elements[1]!.value).toHaveLength(200);
    expect(r.texts).toEqual(['1.234', 'Sonuç']);
    expect(mac.centreOf('4.1')).toEqual({ x: 98, y: 179 });
    expect(mac.centreOf('9.9')).toBeNull();
    await mac.elements();
    expect(helper.ops().at(-1)).toEqual({ op: 'elements' });
  });

  it('listeyi sınırda keser; yeni liste eski kimlikleri unutturur', async () => {
    const helper = new FakeHelper();
    helper.answers.elements = {
      ok: true,
      elements: Array.from({ length: 400 }, (_, i) => ({
        id: `1.${i + 1}`,
        role: 'Button',
        label: String(i),
        x: 0,
        y: 0,
        width: 2,
        height: 2,
      })),
      texts: Array.from({ length: 100 }, (_, i) => `t${i}`),
    };
    const { mac } = fakeMac(helper);
    const r = await mac.elements();
    expect(r.elements).toHaveLength(300);
    expect(r.texts).toHaveLength(60);
    helper.answers.elements = { ok: true, elements: [], texts: [] };
    await mac.elements();
    expect(mac.centreOf('1.1')).toBeNull();
  });

  it('basar ve yazar; eski kimliği, parola alanını ve eylemsiz öğeyi hata koduyla bildirir', async () => {
    const helper = new FakeHelper();
    const { mac } = fakeMac(helper);
    await mac.press('4.1');
    await mac.setText('4.2', 'merhaba');
    expect(helper.ops()).toEqual([
      { op: 'press', element: '4.1' },
      { op: 'set_text', element: '4.2', text: 'merhaba' },
    ]);
    for (const code of ['stale', 'noAction', 'secure', 'notEditable', 'noWindow', 'disabled']) {
      helper.answers.press = { ok: false, error: code };
      await expect(mac.press('4.1')).rejects.toMatchObject({ code });
    }
    helper.answers.press = { ok: false, error: 'bilinmeyen' };
    await expect(mac.press('4.1')).rejects.toMatchObject({ code: 'failed' });
  });

  it('erişilebilirlik izni yoksa listelemez', async () => {
    const helper = new FakeHelper();
    helper.accessibility = false;
    const { mac } = fakeMac(helper);
    await expect(mac.elements()).rejects.toMatchObject({ code: 'accessibility' });
    expect(helper.ops()).toEqual([]);
  });
});

describe('kişinin Mac’i: imleç için haber', () => {
  const withTell = (helper: FakeHelper) => {
    const told: unknown[] = [];
    const mac = new PersonComputer(helper, undefined, (m) => void told.push(m), 0);
    return { mac, told };
  };

  it('adım inmeden önce yerini söyler: tıklama noktası, sürükleme uçları, öğenin merkezi', async () => {
    const helper = new FakeHelper();
    helper.answers.elements = LISTING;
    const { mac, told } = withTell(helper);
    await mac.use(
      'b1',
      async () => {
        await mac.act({ type: 'click', x: 616, y: 400, button: 'left', count: 1 });
        await mac.act({ type: 'drag', from: { x: 0, y: 0 }, to: { x: 616, y: 400 } });
        await mac.elements();
        await mac.press('4.1');
        await mac.act({ type: 'key', presses: keyPresses('Tab')! });
      },
      Date.now(),
      'Muhasebe',
    );
    expect(told).toEqual([
      { type: 'aim', bot: 'Muhasebe', points: [{ x: 756, y: 491 }] },
      {
        type: 'aim',
        bot: 'Muhasebe',
        points: [
          { x: 0, y: 0 },
          { x: 756, y: 491 },
        ],
      },
      { type: 'aim', bot: 'Muhasebe', points: [{ x: 120, y: 220 }] },
    ]);
  });

  it('kullanım sessiz kalınca ve kapanınca bittiğini söyler', async () => {
    vi.useFakeTimers();
    try {
      const helper = new FakeHelper();
      const { mac, told } = withTell(helper);
      await mac.use('b1', async () => 1);
      await vi.advanceTimersByTimeAsync(6000);
      expect(told).toEqual([{ type: 'end' }]);
      mac.close();
      expect(told.at(-1)).toEqual({ type: 'end' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('haber verilemezse adım durmaz', async () => {
    const helper = new FakeHelper();
    {
      const broken = new PersonComputer(
        helper,
        undefined,
        () => {
          throw new Error('kanal kapalı');
        },
        0,
      );
      await expect(
        broken.act({ type: 'click', x: 1, y: 1, button: 'left', count: 1 }),
      ).resolves.toBeUndefined();
    }
  });

  it('haber kanalı yoksa hiçbir şey beklemez', async () => {
    const helper = new FakeHelper();
    const { mac } = fakeMac(helper);
    await mac.act({ type: 'click', x: 1, y: 1, button: 'left', count: 1 });
    expect(helper.ops()).toHaveLength(1);
  });
});

describe('kişinin Mac’i: kullanım', () => {
  it('görüntüyü küçültüp verir; ekran izni yoksa almaz', async () => {
    const helper = new FakeHelper();
    const { mac, scaled } = fakeMac(helper);
    const shot = await mac.screenshot();
    expect(shot).toMatchObject({ data: PNG.toString('base64'), mimeType: 'image/png' });
    expect(scaled).toEqual([shotSize({ width: 1512, height: 982 })]);
    helper.screen = false;
    await expect(mac.screenshot()).rejects.toMatchObject({ code: 'screen' });
  });

  it('tıklamayı ekran noktasına çevirir; erişilebilirlik izni yoksa hiçbir şey göndermez', async () => {
    const helper = new FakeHelper();
    const { mac } = fakeMac(helper);
    const shot = shotSize({ width: 1512, height: 982 });
    await mac.act({ type: 'click', x: shot.width / 2, y: shot.height / 2, button: 'left', count: 2 });
    expect(helper.ops()).toEqual([{ op: 'click', x: 756, y: 491, button: 'left', count: 2 }]);
    await mac.act({ type: 'key', presses: keyPresses('cmd+s')! });
    expect(helper.ops().at(-1)).toEqual({ op: 'key', code: 1, modifiers: ['command'] });
    await mac.act({ type: 'scroll', x: 0, y: 0, direction: 'down', amount: 3 });
    expect(helper.ops().at(-1)).toMatchObject({ op: 'scroll', dx: 0, dy: -3 });

    helper.accessibility = false;
    const before = helper.ops().length;
    await expect(mac.act({ type: 'type', text: 'merhaba' })).rejects.toBeInstanceOf(PersonComputerError);
    expect(helper.ops()).toHaveLength(before);
  });

  it('kartla sorulan tuşu, sorulduğu an klavyenin olduğu yere gönderir', async () => {
    const helper = new FakeHelper();
    helper.answers.focus = { ok: true, pid: 812 };
    const { mac } = fakeMac(helper);
    expect(await mac.keyboardOwner()).toEqual({ pid: 812, own: false });
    helper.answers.focus = { ok: true, pid: 77, own: true };
    expect(await mac.keyboardOwner()).toEqual({ pid: 77, own: true });
    // Only the first press: a shortcut among them may move the keyboard on purpose.
    await mac.act({ type: 'key', presses: keyPresses('Return Tab')! }, 812);
    expect(helper.ops().slice(-2)).toEqual([
      { op: 'key', code: 36, modifiers: [], focus: 812 },
      { op: 'key', code: 48, modifiers: [] },
    ]);
    await mac.act({ type: 'type', text: 'ls' });
    expect(helper.ops().at(-1)).toEqual({ op: 'type', text: 'ls' });

    await mac.act({ type: 'type', text: 'pwd' }, 812);
    expect(helper.ops().at(-1)).toEqual({ op: 'type', text: 'pwd', focus: 812 });
  });

  it('klavyenin yerini söyleyemeyen bilgisayarda tuşu bugünkü gibi gönderir', async () => {
    const helper = new FakeHelper();
    helper.answers.focus = { ok: false, error: 'badRequest' };
    const { mac } = fakeMac(helper);
    expect(await mac.keyboardOwner()).toBeNull();
    helper.answers.focus = { ok: true, pid: 'x' };
    expect(await mac.keyboardOwner()).toBeNull();
    helper.answers.key = { ok: false, error: 'focusLost' };
    const err = await mac.act({ type: 'key', presses: keyPresses('Return')! }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'focusLost' });
    expect(personComputerErrorText(err, translator('tr'))).toContain('Leaf Bot');
  });

  it("Leaf Bot'un kendi penceresine giden tıklamanın reddini bota anlatır", async () => {
    const helper = new FakeHelper();
    helper.answers.click = { ok: false, error: 'ownWindow' };
    const { mac } = fakeMac(helper);
    const err = await mac
      .act({ type: 'click', x: 10, y: 10, button: 'left', count: 1 })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'ownWindow' });
    expect(personComputerErrorText(err, translator('tr'))).toMatch(/Leaf Bot'un kendi penceresine/);
    expect(personComputerErrorText(err, translator('en'))).toMatch(/Leaf Bot's own windows/);
  });

  it('aynı anda tek bot kullanır; öbürü bir süre bekletilir', async () => {
    const { mac } = fakeMac(new FakeHelper());
    const now = Date.now();
    await mac.use('a', async () => 1, now);
    await expect(mac.use('b', async () => 1, now + 1000)).rejects.toMatchObject({ code: 'busy' });
    await expect(mac.use('a', async () => 2, now + 1000)).resolves.toBe(2);
    await expect(mac.use('b', async () => 3, Date.now() + 3 * 60_000)).resolves.toBe(3);
  });

  it('says how long ago a bot last used the computer, for the desktop app to keep the screen on', async () => {
    const { mac } = fakeMac(new FakeHelper());
    expect(mac.idleMs()).toBeNull();
    let inside: number | null = null;
    await mac.use('a', async () => {
      inside = mac.idleMs();
    });
    expect(inside).toBe(0);
    expect(mac.idleMs(Date.now() + 5000)).toBeGreaterThanOrEqual(4990);
  });
});

/** The helper the desktop build makes on a Mac with Swift; these look only, never post input. */
const HELPER = join(__dirname, '..', '..', 'desktop', 'dist', 'person-computer');

describe.runIf(process.platform === 'darwin')('kişinin Mac’i: gerçek yardımcı', () => {
  it.runIf(existsSync(HELPER))('yardımcıdan durumu okur', async () => {
    const driver = helperDriver(HELPER);
    try {
      const r = await driver.send({ op: 'status' });
      expect(r.ok).toBe(true);
      expect(Number(r.width)).toBeGreaterThan(0);
      expect(typeof r.accessibility).toBe('boolean');
      expect(await driver.send({ op: 'bilinmeyen' })).toMatchObject({ ok: false, error: 'badRequest' });
    } finally {
      driver.close();
    }
  });

  it('çalışmayan ya da takılan yardımcıda hata döner, sunucu düşmez', async () => {
    const dead = helperDriver('/nonexistent/person-computer');
    await expect(dead.send({ op: 'status' })).resolves.toMatchObject({ ok: false });
    dead.close();
    // `tail` reads the request and answers nothing until its input ends: the request times out.
    const hung = helperDriver('/usr/bin/tail', 200);
    await expect(hung.send({ op: 'status' })).resolves.toMatchObject({ ok: false });
    hung.close();
  });

  it('ekran görüntüsünü istenen boyuta küçültür', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pc-'));
    const file = join(dir, 'a.png');
    await writeFile(file, PNG);
    execFileSync('/usr/bin/sips', ['-z', '5', '8', file], { stdio: 'ignore' });
    const out = execFileSync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file]).toString();
    expect(out).toMatch(/pixelWidth: 8/);
    expect(out).toMatch(/pixelHeight: 5/);
  });
});

describe('kişinin Mac’i: botlar ve onay', () => {
  let t: TestServer;
  let helper: FakeHelper;
  beforeEach(async () => {
    // The path is never started: the test puts its own stand-in in its place.
    t = await testServer({ personComputer: '/nonexistent/person-computer' });
    helper = new FakeHelper();
    t.services.ctx.personComputer = fakeMac(helper).mac;
  });
  afterEach(() => t.dispose());

  const main = async (botId: string) => (await t.api<Thread>('GET', `/api/bots/${botId}/main-thread`)).body;
  const toolNames = () => t.engine.requests.at(-1)!.tools.map((x) => x.name);
  const pending = async () => (await t.api<Approval[]>('GET', '/api/approvals?status=pending')).body;

  it('yalnız izin verilen bota ve yalnız sahibin işinde açılır', async () => {
    expect((await t.api<PersonComputerState>('GET', '/api/person-computer')).body).toMatchObject({
      available: true,
      accessibility: true,
      screen: true,
    });
    const bot = await t.bot({ permissionMode: 'auto' });
    const thread = await main(bot.id);
    await t.send(thread.id, 'merhaba');
    await t.services.turns.idle();
    expect(toolNames()).not.toContain('person_computer_screenshot');

    await t.api<Bot>('PATCH', `/api/bots/${bot.id}`, { personComputer: true });
    await t.send(thread.id, 'merhaba');
    await t.services.turns.idle();
    expect(toolNames()).toContain('person_computer_screenshot');

    // A bot that may only read gets none of them.
    await t.api<Bot>('PATCH', `/api/bots/${bot.id}`, { permissionMode: 'readonly' });
    await t.send(thread.id, 'merhaba');
    await t.services.turns.idle();
    expect(toolNames()).not.toContain('person_computer_click');
  });

  it('izin isteği yalnız istenen izni sorar ve Sistem Ayarları’nda onun yerini açtırır', async () => {
    const r = await t.api<PersonComputerState>('POST', '/api/person-computer/request', { pane: 'screen' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ available: true, os: 'macos' });
    expect(helper.sent.at(-1)).toMatchObject({ op: 'request', pane: 'screen' });

    await t.api('POST', '/api/person-computer/request', {});
    expect(helper.sent.at(-1)).toEqual({ op: 'request' });

    const bad = await t.api('POST', '/api/person-computer/request', {
      pane: 'x-apple.systempreferences:other',
    });
    expect(bad.status).toBe(400);
    expect(helper.sent.at(-1)).toEqual({ op: 'request' });
  });

  it('tam izinli botta bile işin ilk adımında bir kez sorar, “hep izin ver” sunmaz', async () => {
    const bot = await t.bot({ permissionMode: 'auto', personComputer: true });
    const thread = await main(bot.id);
    await t.send(
      thread.id,
      '[araç:person_computer_screenshot] [araç:person_computer_click {"x":10,"y":20}] [araç:person_computer_type {"text":"şğü"}]',
    );
    const card = await waitFor(async () => (await pending())[0]);
    expect(card.toolName).toBe('mcp__leafbot__person_computer_screenshot');
    const asked = (await t.messages(thread.id)).find((m: Message) => m.role === 'approval')!;
    expect(asked.text).toContain('bilgisayarını kullanmak istiyor');
    expect(asked.props.noAlways).toBe(true);
    // Nothing was seen or touched before the yes.
    expect(helper.ops()).toEqual([]);

    await t.api('POST', `/api/approvals/${card.id}`, { decision: 'allow' });
    await t.services.turns.idle();
    expect(await pending()).toEqual([]);
    expect(helper.ops().map((o) => o.op)).toEqual(['click', 'type']);
    expect(helper.ops().at(-1)).toMatchObject({ text: 'şğü' });
    const reply = (await t.messages(thread.id)).at(-1)!.text;
    expect(reply).toContain('person_computer_screenshot');
    expect(reply).toContain('[1 görüntü]');

    // The next piece of work asks again.
    await t.send(thread.id, '[araç:person_computer_screenshot]');
    const again = await waitFor(async () => (await pending())[0]);
    await t.api('POST', `/api/approvals/${again.id}`, { decision: 'deny' });
    await t.services.turns.idle();
    expect((await t.messages(thread.id)).at(-1)!.text).toContain('reddedildi');
  });

  it('yeni bir şey göstermeyen ekranda dönen botu durdurur; nedeni söyleme isteği dış veri sayılmaz', async () => {
    const bot = await t.bot({ permissionMode: 'auto', personComputer: true });
    const thread = await main(bot.id);
    const looks = Array.from({ length: STUCK_AFTER + 1 }, () => '[araç:person_computer_screenshot]');
    await t.send(thread.id, `${looks.join(' ')} [araç:person_computer_click {"x":1,"y":1}]`);
    const card = await waitFor(async () => (await pending())[0]);
    await t.api('POST', `/api/approvals/${card.id}`, { decision: 'allow' });
    await t.services.turns.idle();

    const parts = (await t.messages(thread.id)).at(-1)!.text.split('\nperson_computer_');
    const stop = translator('tr')('screen.stuck', { count: STUCK_AFTER });
    // The screens before it come as outside data; the stop is the server's own instruction.
    expect(parts.at(-3)).toContain('<outside-data');
    expect(parts.at(-2)).toBe(`screenshot: ${stop}`);
    // The reply goes on after the last result.
    expect(parts.at(-1)!.startsWith(`click: ${stop}`)).toBe(true);
    expect(helper.ops()).toEqual([]);
  });

  it('işten sonra gönderebilecek tuşu her seferinde ayrıca sorar', async () => {
    const bot = await t.bot({ permissionMode: 'auto', personComputer: true });
    const thread = await main(bot.id);
    await t.send(
      thread.id,
      '[araç:person_computer_click {"x":1,"y":1}] [araç:person_computer_type {"text":"ls"}] [araç:person_computer_key {"keys":"Return"}]',
    );
    const first = await waitFor(async () => (await pending())[0]);
    expect(first.toolName).toBe('mcp__leafbot__person_computer_click');
    await t.api('POST', `/api/approvals/${first.id}`, { decision: 'allow' });
    const second = await waitFor(async () => (await pending())[0]);
    expect(second.toolName).toBe('mcp__leafbot__person_computer_key');
    // Only where the keyboard is was read before the card; nothing was pressed.
    expect(helper.ops().map((o) => o.op)).toEqual(['click', 'type', 'focus']);
    await t.api('POST', `/api/approvals/${second.id}`, { decision: 'deny' });
    await t.services.turns.idle();
    expect(helper.ops().map((o) => o.op)).toEqual(['click', 'type', 'focus']);
  });

  it('onaylanan tuşu, kart açıldığında klavyenin olduğu yere gönderir', async () => {
    helper.answers.focus = { ok: true, pid: 812 };
    const bot = await t.bot({ permissionMode: 'auto', personComputer: true });
    const thread = await main(bot.id);
    await t.send(
      thread.id,
      '[araç:person_computer_click {"x":1,"y":1}] [araç:person_computer_type {"text":"ls"}] [araç:person_computer_key {"keys":"Return"}]',
    );
    const first = await waitFor(async () => (await pending())[0]);
    await t.api('POST', `/api/approvals/${first.id}`, { decision: 'allow' });
    const second = await waitFor(async () => (await pending())[0]);
    expect(second.toolName).toBe('mcp__leafbot__person_computer_key');
    // Read before the card, while the keyboard was still where the bot aimed.
    expect(helper.ops().map((o) => o.op)).toEqual(['click', 'type', 'focus']);
    await t.api('POST', `/api/approvals/${second.id}`, { decision: 'allow' });
    await t.services.turns.idle();
    expect(helper.ops().at(-1)).toEqual({ op: 'key', code: 36, modifiers: [], focus: 812 });
    // The free step before it went as before.
    expect(helper.ops().find((o) => o.op === 'type')).toEqual({ op: 'type', text: 'ls' });
  });

  it('klavye Leaf Bot’tayken tuşu kart açmadan geri çevirir', async () => {
    helper.answers.focus = { ok: true, pid: 77, own: true };
    const bot = await t.bot({ permissionMode: 'auto', personComputer: true });
    const thread = await main(bot.id);
    await t.send(
      thread.id,
      '[araç:person_computer_click {"x":1,"y":1}] [araç:person_computer_key {"keys":"cmd+space"}]',
    );
    const first = await waitFor(async () => (await pending())[0]);
    await t.api('POST', `/api/approvals/${first.id}`, { decision: 'allow' });
    await t.services.turns.idle();
    expect(await pending()).toEqual([]);
    expect(helper.ops().map((o) => o.op)).toEqual(['click', 'focus']);
    expect((await t.messages(thread.id)).at(-1)!.text).toContain('Klavye şu an Leaf Bot penceresinde');
  });

  it('kartla sorulup gönderilmeyen tuşun hedefi sonraki adıma kalmaz', async () => {
    helper.answers.focus = { ok: true, pid: 812 };
    const bot = await t.bot({ permissionMode: 'auto', personComputer: true });
    const thread = await main(bot.id);
    // A key name it does not know asks on a card, then is not sent; the text after it is free.
    await t.send(
      thread.id,
      '[araç:person_computer_click {"x":1,"y":1}] [araç:person_computer_key {"keys":"cmd+nokey"}] [araç:person_computer_type {"text":"ls"}]',
    );
    const first = await waitFor(async () => (await pending())[0]);
    await t.api('POST', `/api/approvals/${first.id}`, { decision: 'allow' });
    const second = await waitFor(async () => (await pending())[0]);
    expect(second.toolName).toBe('mcp__leafbot__person_computer_key');
    await t.api('POST', `/api/approvals/${second.id}`, { decision: 'allow' });
    await t.services.turns.idle();
    expect(helper.ops().map((o) => o.op)).toEqual(['click', 'focus', 'type']);
    expect(helper.ops().at(-1)).toEqual({ op: 'type', text: 'ls' });
  });

  it('öğeleri listeler, kimlikle basar ve yazar; eylemi olmayan öğe için merkezine tıklamayı söyler', async () => {
    helper.answers.elements = LISTING;
    const bot = await t.bot({ permissionMode: 'auto', personComputer: true });
    const thread = await main(bot.id);
    await t.send(
      thread.id,
      '[araç:person_computer_elements] [araç:person_computer_press {"element":"4.1"}] [araç:person_computer_set_text {"element":"4.2","text":"şğü"}]',
    );
    const card = await waitFor(async () => (await pending())[0]);
    expect(card.toolName).toBe('mcp__leafbot__person_computer_elements');
    await t.api('POST', `/api/approvals/${card.id}`, { decision: 'allow' });
    await t.services.turns.idle();
    expect(helper.ops()).toEqual([
      { op: 'elements' },
      { op: 'press', element: '4.1' },
      { op: 'set_text', element: '4.2', text: 'şğü' },
    ]);
    const reply = (await t.messages(thread.id)).at(-1)!.text;
    expect(reply).toContain('4.1 | Button | "7" |  | 98,179 | press');
    expect(reply).toContain('4.3 | StaticImage | "Logo" |  | 11,11 | kapalı');
    expect(reply).toContain('"1.234" ; "Sonuç"');

    // Two elements to act on are few: the bot is told to look at the screen and click points.
    expect(reply).toContain('person_computer_screenshot ile ekrana bak');

    helper.answers.press = { ok: false, error: 'noAction' };
    await t.send(thread.id, '[araç:person_computer_press {"element":"4.1"}]');
    const again = await waitFor(async () => (await pending())[0]);
    await t.api('POST', `/api/approvals/${again.id}`, { decision: 'allow' });
    await t.services.turns.idle();
    expect((await t.messages(thread.id)).at(-1)!.text).toContain('person_computer_click x=98, y=179');

    // A password field is not filled, and the bot is told why.
    helper.answers.set_text = { ok: false, error: 'secure' };
    await t.send(thread.id, '[araç:person_computer_set_text {"element":"4.2","text":"x"}]');
    const last = await waitFor(async () => (await pending())[0]);
    await t.api('POST', `/api/approvals/${last.id}`, { decision: 'allow' });
    await t.services.turns.idle();
    expect((await t.messages(thread.id)).at(-1)!.text).toContain('parola');
  });

  it('rutinde, yani kişinin kendi mesajı başlatmadığı işte açılmaz', async () => {
    const bot = await t.bot({ permissionMode: 'auto', personComputer: true });
    const routine = (
      await t.api<Routine>('POST', '/api/routines', {
        botId: bot.id,
        name: 'Ekran',
        prompt: '[araç:person_computer_screenshot]',
        schedule: { type: 'weekly', days: [0], time: '18:00' },
      })
    ).body;
    await t.api('POST', `/api/routines/${routine.id}/run`);
    await t.services.turns.idle();
    expect(toolNames()).not.toContain('person_computer_screenshot');
    expect(helper.ops()).toEqual([]);
  });

  it('izni yalnızca sahip açar', async () => {
    const bot = await t.bot({ permissionMode: 'auto' });
    const member = await t.person('ayse');
    const shared = await t.api('PUT', `/api/bots/${bot.id}/access`, {
      everyone: 'edit',
      people: {},
    });
    expect(shared.status).toBe(200);
    const r = await member.api('PATCH', `/api/bots/${bot.id}`, { personComputer: true });
    expect(r.status).toBe(403);
    // Nor by making a new bot with it on; without it they may.
    const made = await member.api('POST', '/api/bots', { name: 'Yeni', personComputer: true });
    expect(made.status).toBe(403);
    expect((await member.api('POST', '/api/bots', { name: 'Yeni' })).status).toBe(200);
  });
});

describe('kişinin bilgisayarı: yaptıklarını yazmak', () => {
  const place = { app: 'TextEdit', window: 'Untitled', role: 'Button', label: 'Save' };

  it('kayıt sürerken botların adımlarını geri çevirir; bitince bilgisayarı bırakır', async () => {
    const helper = new FakeHelper();
    helper.answers.watch_read = { ok: true, recording: true, steps: [{ kind: 'drag', ...place }] };
    helper.answers.watch_stop = {
      ok: true,
      recording: false,
      steps: [{ kind: 'click', count: 1, ...place }],
    };
    const { mac } = fakeMac(helper);
    await mac.startWatch('b1', 'Muhasebe');
    expect(mac.isWatching('b1')).toBe(true);
    expect(helper.ops()).toEqual([{ op: 'watch_start' }]);

    // A bot's own steps would be written into the lesson.
    await expect(mac.use('b2', async () => 1)).rejects.toMatchObject({ code: 'busy' });
    await expect(mac.use('b1', async () => 1)).rejects.toMatchObject({ code: 'busy' });
    await expect(mac.startWatch('b2')).rejects.toMatchObject({ code: 'busy' });

    expect((await mac.readWatch('b1')).steps).toHaveLength(1);
    const stopped = await mac.stopWatch('b1');
    expect(stopped.steps[0]).toMatchObject({ kind: 'click', place });
    expect(mac.isWatching('b1')).toBe(false);
    await expect(mac.use('b1', async () => 1)).resolves.toBe(1);
    await expect(mac.stopWatch('b1')).rejects.toBeInstanceOf(PersonComputerError);
  });

  it('sayfası kapanan ders bilgisayarı uzun süre tutmaz: okunmayınca botlara geri verir', async () => {
    const helper = new FakeHelper();
    helper.answers.watch_read = { ok: true, recording: true, steps: [] };
    const { mac } = fakeMac(helper);
    const start = Date.now();
    await mac.startWatch('b1', 'Muhasebe');
    // Still read now and then: the lesson goes on and the bots wait.
    await mac.readWatch('b1');
    await expect(mac.use('b2', async () => 1, start + 60_000)).rejects.toMatchObject({ code: 'busy' });
    // Nobody read it for longer than the helper keeps recording without a reader, and the lesson's
    // own hold on the computer (two minutes, as after any bot's step) has passed too.
    const later = Date.now() + Math.max(MAC_WATCH_QUIET_MS + 20_000, 2 * 60_000 + 5_000);
    expect(mac.isWatching('b1', later)).toBe(false);
    await expect(mac.use('b2', async () => 1, later)).resolves.toBe(1);
  });

  it('Giriş İzleme izni yoksa başlamaz ve yardımcıya kayıt isteği göndermez', async () => {
    const helper = new FakeHelper();
    helper.input = false;
    const { mac } = fakeMac(helper);
    await expect(mac.startWatch('b1')).rejects.toMatchObject({ code: 'inputMonitoring' });
    expect(helper.ops()).toEqual([]);
    expect(mac.isWatching('b1')).toBe(false);

    helper.accessibility = false;
    helper.input = true;
    await expect(mac.startWatch('b1')).rejects.toMatchObject({ code: 'accessibility' });
    expect(helper.ops().map((r) => r.op)).not.toContain('watch_start');
  });

  it('yardımcının izin hatasını kodlarına çevirir ve durumda izni bildirir', async () => {
    const helper = new FakeHelper();
    helper.input = true;
    helper.answers.watch_start = { ok: false, error: 'inputMonitoring' };
    const { mac } = fakeMac(helper);
    expect(await mac.status()).toMatchObject({ input: true });
    await expect(mac.startWatch('b1')).rejects.toMatchObject({ code: 'inputMonitoring' });
    expect(mac.isWatching('b1')).toBe(false);
    helper.input = undefined;
    expect(await mac.status()).not.toHaveProperty('input');
  });

  it('sayfası dönmeyen kayıt, yardımcının süresinden sonra bilgisayarı botlara bırakır', async () => {
    const helper = new FakeHelper();
    const { mac } = fakeMac(helper);
    await mac.startWatch('b1');
    const later = Date.now() + 16 * 60_000;
    expect(mac.isWatching('b1', later)).toBe(false);
    await expect(mac.use('b2', async () => 1, later)).resolves.toBe(1);
  });
});

describe('göstererek öğretme: kişinin bilgisayarında', () => {
  let t: TestServer;
  let helper: FakeHelper;
  beforeEach(async () => {
    t = await testServer({ personComputer: '/nonexistent/person-computer' });
    helper = new FakeHelper();
    helper.input = true;
    t.services.ctx.personComputer = fakeMac(helper).mac;
  });
  afterEach(() => t.dispose());

  const place = { app: 'TextEdit', window: 'Untitled', role: 'Button', label: 'Save' };
  const start = (botId: string, body?: unknown) =>
    t.api<{ steps: number }>('POST', `/api/bots/${botId}/teach`, body);

  it('yeri gövde seçer: gövdesiz istek tarayıcıdır, bilgisayar seçilince kayıt orada başlar', async () => {
    const bot = await t.bot();
    // The browser is not on in the tests; asking with no body is the old request.
    expect((await start(bot.id)).status).toBe(409);
    expect((await start(bot.id, { where: 'moon' })).status).toBe(400);
    expect(helper.ops()).toEqual([]);

    expect((await start(bot.id, { where: 'computer' })).status).toBe(200);
    expect(helper.ops()).toEqual([{ op: 'watch_start' }]);
    expect((await start(bot.id, { where: 'computer' })).status).toBe(409);
  });

  it('bilgisayar yoksa bilgisayar seçimini reddeder', async () => {
    const bot = await t.bot();
    t.services.ctx.personComputer = null;
    const r = await start(bot.id, { where: 'computer' });
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body)).toContain('bilgisayar');
    expect((await t.api<{ steps: null; where: null }>('GET', `/api/bots/${bot.id}/teach`)).body).toEqual({
      steps: null,
      where: null,
    });
  });

  it('Giriş İzleme izni yokken başlatmaz ve nedenini söyler', async () => {
    const bot = await t.bot();
    helper.input = false;
    const r = await start(bot.id, { where: 'computer' });
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body)).toContain('Giriş İzleme');
    expect(helper.ops()).toEqual([]);
  });

  it('kaydı satır satır gösterir, bitirince beceri taslağını verir; şifre taslağa girmez', async () => {
    const bot = await t.bot();
    await start(bot.id, { where: 'computer' });
    helper.answers.watch_read = {
      ok: true,
      recording: true,
      steps: [{ kind: 'click', button: 'left', count: 1, ...place }],
    };
    const live = await t.api<{ steps: number; where: string; lines: string[] }>(
      'GET',
      `/api/bots/${bot.id}/teach`,
    );
    expect(live.body).toMatchObject({ steps: 1, where: 'computer' });
    expect(live.body.lines).toEqual(['TextEdit – Untitled içinde tıkla: “Save” düğme.']);

    helper.answers.watch_stop = {
      ok: true,
      recording: false,
      steps: [
        { kind: 'click', button: 'left', count: 2, ...place },
        {
          kind: 'type',
          secret: false,
          text: 'rapor',
          app: 'Safari',
          window: 'Giriş',
          role: 'TextField',
          label: 'Ad',
        },
        {
          kind: 'type',
          secret: true,
          text: 'hunter2',
          app: 'Safari',
          window: 'Giriş',
          role: 'TextField',
          label: 'Şifre',
        },
        { kind: 'key', code: 36, modifiers: [], app: 'Safari', window: 'Giriş', role: 'Element', label: '' },
      ],
    };
    const done = await t.api<{ body: string; steps: number; taught: unknown[]; name: string }>(
      'POST',
      `/api/bots/${bot.id}/teach/stop`,
      { goal: 'Raporu kaydet' },
    );
    expect(done.status).toBe(200);
    expect(done.body.steps).toBe(4);
    expect(done.body.taught).toEqual([]);
    expect(done.body.body).toContain('TextEdit – Untitled içinde çift tıkla: “Save” düğme.');
    expect(done.body.body).toContain('Safari – Giriş içinde “rapor” yaz: “Ad” alan.');
    expect(done.body.body).toContain('Safari – Giriş içinde şifreyi gir: “Şifre” alan');
    expect(done.body.body).toContain('Safari – Giriş içinde return tuşuna bas.');
    expect(done.body.body).not.toContain('hunter2');
    // The recording is over: the computer is the bots' again, and another lesson can start.
    expect(helper.ops().map((r) => r.op)).toEqual(['watch_start', 'watch_read', 'watch_stop']);
    expect((await start(bot.id, { where: 'computer' })).status).toBe(200);
  });

  it('kayıtsız bitirmek ve boş kayıt hata verir', async () => {
    const bot = await t.bot();
    expect((await t.api('POST', `/api/bots/${bot.id}/teach/stop`, {})).status).toBe(409);
    await start(bot.id, { where: 'computer' });
    helper.answers.watch_stop = { ok: true, recording: false, steps: [] };
    expect((await t.api('POST', `/api/bots/${bot.id}/teach/stop`, {})).status).toBe(409);
  });

  it('bilgisayara ulaşılamayınca kaydı kaybolmuş sayar ve bilgisayarı bırakır', async () => {
    const bot = await t.bot();
    await start(bot.id, { where: 'computer' });
    helper.answers.watch_read = { ok: false, error: 'offline' };
    const r = await t.api<{ steps: null; lost?: boolean }>('GET', `/api/bots/${bot.id}/teach`);
    expect(r.body).toMatchObject({ steps: null, lost: true });
    expect((await t.api('GET', `/api/bots/${bot.id}/teach`)).body).toEqual({ steps: null, where: null });
  });

  it('başka kişi başkasının kaydını görmez ve bitiremez', async () => {
    const bot = await t.bot();
    await t.api('PUT', `/api/bots/${bot.id}/access`, { everyone: 'edit', people: {} });
    await start(bot.id, { where: 'computer' });
    const member = await t.person('ayse');
    expect((await member.api('GET', `/api/bots/${bot.id}/teach`)).body).toEqual({ steps: null, where: null });
    expect((await member.api('POST', `/api/bots/${bot.id}/teach/stop`, {})).status).toBe(409);
    expect((await member.api('POST', `/api/bots/${bot.id}/teach`, { where: 'computer' })).status).toBe(409);
    // Still the owner's recording.
    expect((await t.api<{ where: string }>('GET', `/api/bots/${bot.id}/teach`)).body.where).toBe('computer');
  });
});
