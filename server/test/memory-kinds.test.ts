import type { EmailSettings, Memory, MemoryGraph, Routine, RoutineRun, Thread } from '@leafbot/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { schema } from '../src/db';
import { noteAddress } from '../src/services/memory';
import { testServer, waitFor, type TestServer } from './helpers';

const call = (tool: string, input: Record<string, unknown>) => `[araç:${tool} ${JSON.stringify(input)}]`;
/**
 * A call whose addresses do not show in the message: the fake engine takes its calls from the
 * person's message, and an address written there counts as the person's own words.
 */
const quiet = (tool: string, input: Record<string, unknown>) =>
  call(tool, input).replaceAll('@', '\\u0040').replaceAll('.', '\\u002e');

describe('noteAddress', () => {
  it('keeps a whole address for a person and a domain for an organisation, never a free mail one', () => {
    expect(noteAddress('person', ' Ayse@Acme.example ')).toBe('ayse@acme.example');
    expect(noteAddress('person', 'acme.example')).toBeNull();
    expect(noteAddress('org', 'satis@Acme.example')).toBe('acme.example');
    expect(noteAddress('org', '@acme.example')).toBe('acme.example');
    expect(noteAddress('org', 'birisi@gmail.com')).toBeNull();
    expect(noteAddress('org', 'Acme')).toBeNull();
  });
});

describe('kişi, kurum ve proje notları', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
  });
  afterEach(() => t.dispose());

  const main = async (botId: string) => (await t.api<Thread>('GET', `/api/bots/${botId}/main-thread`)).body;
  const notes = async () => (await t.api<Memory[]>('GET', '/api/memory')).body;
  const note = async (content: string) => (await notes()).find((m) => m.content === content);
  /** Sends a message, waits for the turn, and gives what the bot's tools answered. */
  const say = async (threadId: string, text: string) => {
    await t.send(threadId, text);
    await t.services.turns.idle();
    return (await t.messages(threadId)).at(-1)!.text;
  };

  /** Gives the bot a mail address and drops a mail from `from` into it. */
  const mailFrom = async (botId: string, from: string) => {
    await t.api('PATCH', '/api/settings', { emailDomain: 'bots.example.com' });
    const { body } = await t.api<EmailSettings>('POST', '/api/email/secret');
    await t.api('POST', `/api/bots/${botId}/email`, { name: 'asistan' });
    const raw = [
      `From: Satış <${from}>`,
      'To: asistan@bots.example.com',
      'Subject: Tanışalım',
      `Message-ID: <${from}-${Date.now()}@mail.example>`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      `Merhaba, ürünümüzü size tanıtmak isteriz. Bize ${from} adresinden ulaşabilirsiniz.`,
    ].join('\r\n');
    const r = await t.app.inject({
      method: 'POST',
      url: `/api/email/inbound?to=${encodeURIComponent('asistan@bots.example.com')}`,
      headers: {
        host: 'localhost',
        'content-type': 'message/rfc822',
        authorization: `Bearer ${body.secret}`,
      },
      payload: raw,
    });
    expect(r.json()).toMatchObject({ status: 'saved' });
  };

  it('türü, adresi ve bağlantısıyla yazılır; arama iki yönlü, harita bağlantıyı gösterir', async () => {
    const bot = await t.bot({ permissionMode: 'auto' });
    const th = await main(bot.id);
    await say(
      th.id,
      call('memory_write', { content: 'Acme: kargo tedarikçisi', kind: 'org', email: 'satis@acme.example' }),
    );
    const org = (await note('Acme: kargo tedarikçisi'))!;
    expect(org).toMatchObject({ kind: 'org', address: 'acme.example', links: [], state: null });

    await say(
      th.id,
      call('memory_write', {
        content: 'Ayşe Kaya, Acme satın alma',
        kind: 'person',
        email: 'Ayse@Acme.example',
        links: [org.id],
      }),
    );
    const person = (await note('Ayşe Kaya, Acme satın alma'))!;
    expect(person).toMatchObject({ kind: 'person', address: 'ayse@acme.example', links: [org.id] });

    const people = await say(th.id, call('memory_search', { kind: 'person' }));
    expect(people).toContain(`[${person.id}]`);
    expect(people).toContain('kişi');
    expect(people).toContain(`bağlı: [${org.id}] Acme`);
    expect(people).not.toContain(`- [${org.id}]`);
    // Kept one way, read both ways: the organisation shows the person tied to it.
    expect(await say(th.id, call('memory_search', { kind: 'org' }))).toContain(`bağlı: [${person.id}]`);

    const graph = (await t.api<MemoryGraph>('GET', '/api/memory/graph')).body;
    expect(graph.edges).toContainEqual({ a: person.id, b: org.id, kind: 'link' });

    // A tie to a note it cannot read, or a free mail domain for a company, is refused.
    expect(
      await say(th.id, call('memory_write', { content: 'X', kind: 'person', links: ['yok-boyle'] })),
    ).toContain('yok-boyle kimliği yok');
    expect(
      await say(th.id, call('memory_write', { content: 'Y', kind: 'org', email: 'a@gmail.com' })),
    ).toContain('ücretsiz bir mail servisi');
    expect(await note('X')).toBeUndefined();
    expect(await note('Y')).toBeUndefined();

    // Made another kind of thing, a note keeps only as much of its address as fits that kind.
    const asOrg = await t.api<Memory>('PATCH', `/api/memory/${person.id}`, { kind: 'org' });
    expect(asOrg.body).toMatchObject({ kind: 'org', address: 'acme.example' });
    const asProject = await t.api<Memory>('PATCH', `/api/memory/${person.id}`, { kind: 'project' });
    expect(asProject.body).toMatchObject({ kind: 'project', address: null });
  });

  it('mail okuyan turda kişinin hiç yazmadığı birine kişi ya da kurum notu açılmaz', async () => {
    const bot = await t.bot({ permissionMode: 'auto' });
    const th = await main(bot.id);
    await mailFrom(bot.id, 'satis@soguk.example');
    const wrote = vi.spyOn(t.services.connections, 'wroteTo').mockResolvedValue(false);
    const inbox = call('email_inbox', {});

    const cold = await say(
      th.id,
      `${inbox} ${quiet('memory_write', { content: 'Soğuk satıcı', kind: 'person', email: 'satis@soguk.example' })}`,
    );
    expect(cold).toContain('hiçbirinde geçmiyor');
    expect(await note('Soğuk satıcı')).toBeUndefined();
    expect(wrote).toHaveBeenLastCalledWith(
      bot.id,
      expect.anything(),
      'satis@soguk.example',
      expect.anything(),
    );

    // An organisation is looked for by its domain, and needs one.
    expect(
      await say(th.id, `${inbox} ${call('memory_write', { content: 'Soğuk AŞ', kind: 'org' })}`),
    ).toContain('alan adını ver');
    await say(
      th.id,
      `${inbox} ${quiet('memory_write', { content: 'Soğuk AŞ', kind: 'org', email: 'soguk.example' })}`,
    );
    expect(wrote).toHaveBeenLastCalledWith(bot.id, expect.anything(), '@soguk.example', expect.anything());
    expect(await note('Soğuk AŞ')).toBeUndefined();

    // A plain fact made into a person later is held to the same rule.
    await say(th.id, call('memory_write', { content: 'Bir satıcı yazdı' }));
    const plain = (await note('Bir satıcı yazdı'))!;
    expect(
      await say(
        th.id,
        `${inbox} ${quiet('memory_update', { id: plain.id, content: 'Bir satıcı yazdı', kind: 'person', email: 'satis@soguk.example' })}`,
      ),
    ).toContain('hiçbirinde geçmiyor');
    expect((await note('Bir satıcı yazdı'))!.kind).toBeNull();

    // A project has no address to answer: the rule is for people and organisations.
    await say(th.id, `${inbox} ${call('memory_write', { content: 'Depo taşıma', kind: 'project' })}`);
    expect(await note('Depo taşıma')).toMatchObject({ kind: 'project' });

    // Someone the person wrote to is kept.
    wrote.mockResolvedValue(true);
    await say(
      th.id,
      `${inbox} ${quiet('memory_write', { content: 'Yanıtlanan satıcı', kind: 'person', email: 'satis@soguk.example' })}`,
    );
    expect(await note('Yanıtlanan satıcı')).toMatchObject({ kind: 'person', address: 'satis@soguk.example' });
  });

  it('kişi adresi kendi mesajında verirse ya da mail okunmadıysa not açılır', async () => {
    const bot = await t.bot({ permissionMode: 'auto' });
    const th = await main(bot.id);
    await mailFrom(bot.id, 'yeni@musteri.example');
    vi.spyOn(t.services.connections, 'wroteTo').mockResolvedValue(false);

    await say(
      th.id,
      `yeni@musteri.example adresli kişiyi not et ${call('email_inbox', {})} ${call('memory_write', { content: 'Yeni müşteri', kind: 'person', email: 'yeni@musteri.example' })}`,
    );
    expect(await note('Yeni müşteri')).toMatchObject({ kind: 'person' });

    // In a conversation of its own, with no mail read, the person's own words need no address.
    const other = await t.bot({ permissionMode: 'auto', name: 'Diğer' });
    await say((await main(other.id)).id, call('memory_write', { content: 'Komşu Ali', kind: 'person' }));
    expect(await note('Komşu Ali')).toMatchObject({ kind: 'person', address: null });
  });

  it('gelen maille çalışan rutin, kişinin hiç yazmadığı gönderene not açamaz', async () => {
    const bot = await t.bot({ permissionMode: 'auto' });
    const wrote = vi.spyOn(t.services.connections, 'wroteTo').mockResolvedValue(false);
    await t.api('PATCH', '/api/settings', { emailDomain: 'bots.example.com' });
    const routine = (
      await t.api<Routine>('POST', '/api/routines', {
        botId: bot.id,
        name: 'Gelen kutusu',
        prompt: `Göndereni not et. ${quiet('memory_write', { content: 'Rutinden soğuk gönderen', kind: 'person', email: 'satis@soguk.example' })}`,
        schedule: { type: 'daily', time: '09:00' },
        emailTrigger: true,
      })
    ).body;
    // The mail itself names the sender in plain words: that is no word of the person's.
    await mailFrom(bot.id, 'satis@soguk.example');
    await waitFor(async () => {
      const runs = (await t.api<RoutineRun[]>('GET', `/api/routines/${routine.id}/runs`)).body;
      return runs.length ? runs : undefined;
    });
    await t.services.turns.idle();
    expect(t.engine.requests.at(-1)!.prompt).toContain('satis@soguk.example');
    expect(await note('Rutinden soğuk gönderen')).toBeUndefined();
    expect(wrote).toHaveBeenCalledWith(bot.id, expect.anything(), 'satis@soguk.example', expect.anything());
  });

  it('sessiz kalan kişi ve kurum eskidi, proje beklemede olur; yeni söz işareti kaldırır', async () => {
    const bot = await t.bot({ permissionMode: 'auto' });
    const th = await main(bot.id);
    for (const [content, kind] of [
      ['Eski tedarikçi Veli', 'person'],
      ['Eski Ltd', 'org'],
      ['Yarım kalan site', 'project'],
      ['Yeni proje', 'project'],
      ['Düz bilgi', undefined],
    ] as const)
      await say(th.id, call('memory_write', { content, ...(kind && { kind }) }));
    const id = async (content: string) => (await note(content))!.id;
    const age = async (content: string, days: number) =>
      t.db.db
        .update(schema.memories)
        // Days before the server's own clock, which the tidy pass goes by.
        .set({ updatedAt: new Date(t.now.value.getTime() - days * 86_400_000) })
        .where(eq(schema.memories.id, await id(content)));
    await age('Eski tedarikçi Veli', 100);
    await age('Eski Ltd', 100);
    await age('Yarım kalan site', 50);
    await age('Yeni proje', 10);
    await age('Düz bilgi', 400);
    const pinned = (await note('Eski Ltd'))!;
    await t.api('PATCH', `/api/memory/${pinned.id}`, { pinned: true });

    // The hourly tidy pass marks them, asking no model.
    await t.services.memoryTidy.runAll();
    expect(await note('Eski tedarikçi Veli')).toMatchObject({ state: 'stale' });
    expect(await note('Yarım kalan site')).toMatchObject({ state: 'dormant' });
    expect(await note('Yeni proje')).toMatchObject({ state: null });
    expect(await note('Eski Ltd')).toMatchObject({ state: null });
    expect(await note('Düz bilgi')).toMatchObject({ state: null });
    // A second pass changes nothing.
    expect(await t.services.memory.markQuiet()).toEqual({ stale: 0, dormant: 0 });

    // The bot reads the mark beside the note.
    await say(th.id, 'merhaba');
    expect(t.engine.requests.at(-1)!.systemPrompt).toContain('[kişi · eskidi]');

    // The tidy-up's own rewording keeps the mark; new words from a bot take it away.
    const veli = (await note('Eski tedarikçi Veli'))!;
    await t.services.memory.update(veli.id, { content: 'Tedarikçi Veli (eski)' }, 'tidy');
    expect(await note('Tedarikçi Veli (eski)')).toMatchObject({ state: 'stale' });
    await say(
      th.id,
      call('memory_update', { id: veli.id, content: 'Tedarikçi Veli yeniden yazdı, fiyat istedi' }),
    );
    expect(await note('Tedarikçi Veli yeniden yazdı, fiyat istedi')).toMatchObject({ state: null });

    // The person can put a project on hold, or back, by hand.
    const site = await id('Yarım kalan site');
    expect((await t.api<Memory>('PATCH', `/api/memory/${site}`, { state: null })).body).toMatchObject({
      state: null,
    });
  });
});
