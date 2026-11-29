import { describe, expect, it, vi } from 'vitest';
import {
  BargeInDetector,
  CHECK_GIVE_UP_MS,
  CutIn,
  type CutInActions,
  type Frame,
  judgeHeard,
  learnOwnLevel,
  requiredLevel,
  wordsOf,
} from './bargeIn';

const talk = (level = 0.2): Frame => ({ level, speech: true });
const noise = (level = 0.3): Frame => ({ level, speech: false });

describe('araya girmenin adayı', () => {
  it('yalnızca ses yüksekliğiyle aday olmaz; konuşma gerekir', () => {
    const d = new BargeInDetector();
    for (let t = 0; t < 2000; t += 50) expect(d.feed(noise(0.9), 0.05, t)).toBeNull();
  });

  it('eko seviyesinin altındaki konuşma aday olmaz', () => {
    const d = new BargeInDetector();
    for (let t = 0; t < 2000; t += 50) expect(d.feed(talk(0.04), 0.05, t)).toBeNull();
  });

  it('konuşma başlayınca haber verir, 300 ms sürünce aday olur', () => {
    const d = new BargeInDetector();
    expect(d.feed(talk(), 0.05, 1000)).toBe('maybe');
    expect(d.onset).toBe(1000);
    expect(d.feed(talk(), 0.05, 1150)).toBeNull();
    expect(d.feed(talk(), 0.05, 1299)).toBeNull();
    expect(d.feed(talk(), 0.05, 1300)).toBe('candidate');
    // Once found it is not found again.
    expect(d.feed(talk(), 0.05, 1500)).toBeNull();
  });

  it('kelimeler arasındaki kısa boşluğu taşır, uzun boşlukta adayı bırakır', () => {
    const d = new BargeInDetector();
    expect(d.feed(talk(), 0.05, 0)).toBe('maybe');
    expect(d.feed(noise(), 0.05, 100)).toBeNull();
    expect(d.feed(talk(), 0.05, 200)).toBeNull();
    expect(d.feed(talk(), 0.05, 300)).toBe('candidate');

    const e = new BargeInDetector();
    expect(e.feed(talk(), 0.05, 0)).toBe('maybe');
    expect(e.feed(noise(), 0.05, 100)).toBeNull();
    expect(e.feed(noise(), 0.05, 200)).toBe('lost');
    expect(e.onset).toBeNull();
    // And it can start over.
    expect(e.feed(talk(), 0.05, 400)).toBe('maybe');
  });

  it('aday bulunduktan sonra susarsa kayıp saymaz', () => {
    const d = new BargeInDetector();
    d.feed(talk(), 0.05, 0);
    expect(d.feed(talk(), 0.05, 300)).toBe('candidate');
    expect(d.feed(noise(), 0.05, 600)).toBeNull();
  });
});

describe('gereken seviye', () => {
  it('okumanın kendi seviyesi ölçülebiliyorsa onun üstünde, ölçülemiyorsa sabit ve yüksek bir pay ister', () => {
    expect(requiredLevel(0.1, null)).toBeCloseTo(0.075);
    expect(requiredLevel(0.08, null)).toBeLessThan(requiredLevel(0.1, null));
    // Silence between two sentences does not let any quiet sound through.
    expect(requiredLevel(0, null)).toBeGreaterThanOrEqual(0.04);
    // Unknown output: a higher fixed margin than the loudness threshold.
    expect(requiredLevel(null, null)).toBeGreaterThan(0.04);
  });

  it('kişinin kendi sesine yakın olmayanı geçirmez', () => {
    expect(requiredLevel(0.05, 0.3)).toBeCloseTo(0.105);
    // A very quiet speaker is still let through: never more than their own level is asked.
    expect(requiredLevel(0.05, 0.02)).toBeCloseTo(0.016);
  });

  it('kendi normal seviyesinde konuşan biri, okuma ne kadar yüksek olursa olsun, her zaman araya girebilir', () => {
    for (const verified of [true, false]) {
      for (const own of [0.02, 0.05, 0.08, 0.15, 0.3, 0.6]) {
        for (const output of [null, 0, 0.05, 0.2, 0.5, 1]) {
          expect(requiredLevel(output, own, verified), `${own} ${output} ${verified}`).toBeLessThanOrEqual(
            own,
          );
        }
      }
    }
    // Not yet known how loud they speak: a fixed ceiling, not the reading's whole level.
    expect(requiredLevel(1, null)).toBeLessThanOrEqual(0.1);
    expect(requiredLevel(1, null, false)).toBeLessThanOrEqual(0.12);
  });

  it('sözcük denetimi yoksa seviyeden daha çok şey ister', () => {
    expect(requiredLevel(0.5, 0.2, false)).toBeGreaterThan(requiredLevel(0.5, 0.2, true));
  });

  it('gönderilen konuşmalardan kişinin seviyesini öğrenir; sessiz turları saymaz', () => {
    expect(learnOwnLevel(null, 0.1)).toBe(0.1);
    expect(learnOwnLevel(0.1, 0.2)).toBeCloseTo(0.14);
    expect(learnOwnLevel(0.1, 0.001)).toBe(0.1);
    expect(learnOwnLevel(null, 0)).toBeNull();
  });
});

describe('duyulanın okunanla karşılaştırılması', () => {
  const read = 'Yarın İstanbul’da hava güneşli olacak, sıcaklık 24 derece. Akşam hafif rüzgar var.';

  it('büyük küçük harf, noktalama, aksan ve noktalı/noktasız i fark etmez', () => {
    expect(wordsOf('Işık, ŞÖYLE; çağrı!')).toEqual(['isik', 'soyle', 'cagri']);
    expect(wordsOf("It's 24°C.")).toEqual(['its', '24', 'c']);
  });

  it('hiçbir şey ya da dolgu sesi duyulduysa eko sayar', () => {
    expect(judgeHeard('', read).novel).toBe(false);
    expect(judgeHeard('  ... ', read).novel).toBe(false);
    expect(judgeHeard('Hımm, ee, ııı', read).novel).toBe(false);
    expect(judgeHeard('Uh, um', 'anything').novel).toBe(false);
  });

  it('çoğu botun kendi sözleriyse eko sayar, yazım ve aksan farkına bakmadan', () => {
    expect(judgeHeard('yarin istanbulda hava gunesli olacak', read)).toMatchObject({
      novel: false,
      fresh: [],
    });
    expect(judgeHeard('Hava güneşli olacak sıcaklık 24 derece ve', read).novel).toBe(false);
    // One letter off: the transcript mishears a word.
    expect(judgeHeard('sicaklik 24 derese', read).novel).toBe(false);
  });

  it('botun söylemediği sözcükler (yarısı ya da fazlası) varsa kullanıcı konuşuyordur', () => {
    expect(judgeHeard('dur bir dakika', read)).toMatchObject({
      novel: true,
      fresh: ['dur', 'bir', 'dakika'],
    });
    expect(judgeHeard('wait, stop', read).novel).toBe(true);
    expect(judgeHeard('hava güneşli mi peki', read).novel).toBe(true);
    expect(judgeHeard('Dur', read).novel).toBe(true);
  });

  it('İngilizce okunurken İngilizce söze de aynı bakar', () => {
    const en = 'The weather tomorrow is sunny, with a high of 24 degrees.';
    expect(judgeHeard('the weather tomorrow is sunny', en).novel).toBe(false);
    expect(judgeHeard('actually can you repeat that', en).novel).toBe(true);
  });
});

describe('okurken araya girme kararı', () => {
  const setup = (check?: (() => Promise<boolean>) | null, own: number | null = null) => {
    const calls: string[] = [];
    const actions: CutInActions = {
      begin: () => calls.push('begin'),
      discard: () => calls.push('discard'),
      duck: () => calls.push('duck'),
      restore: () => calls.push('restore'),
      stop: () => calls.push('stop'),
      ...(check === null ? {} : { check: check ?? (() => Promise.resolve(true)) }),
    };
    return { calls, cutIn: new CutIn(actions, () => own) };
  };
  /** Feeds speech every 50 ms from `from` to `to`. */
  const speak = (c: CutIn, from: number, to: number, f: Frame = talk(), output: number | null = 0.05) => {
    for (let t = from; t <= to; t += 50) c.feed(f, output, t);
  };

  it('yüksek ama konuşma olmayan ses okumayı durdurmaz, kısılmasına da yol açmaz', () => {
    const { calls, cutIn } = setup();
    speak(cutIn, 0, 5000, noise(0.9));
    expect(calls).toEqual([]);
  });

  it('kısa bir ses (öksürük) kaydı başlatır ama atar, okumaya dokunmaz', () => {
    const { calls, cutIn } = setup();
    speak(cutIn, 0, 100);
    cutIn.feed(noise(), 0.05, 150);
    cutIn.feed(noise(), 0.05, 400);
    expect(calls).toEqual(['begin', 'discard']);
  });

  it('300 ms konuşmada sesi kısar; yeni sözcükler duyulursa durdurur', async () => {
    const { calls, cutIn } = setup(() => Promise.resolve(true));
    speak(cutIn, 1000, 1250);
    expect(calls).toEqual(['begin']);
    speak(cutIn, 1300, 1300);
    expect(calls).toEqual(['begin', 'duck']);
    // Checked once 1.2 s of it are in, not earlier.
    speak(cutIn, 1350, 2150);
    expect(calls).toEqual(['begin', 'duck']);
    speak(cutIn, 2200, 2200);
    await vi.waitFor(() => expect(calls).toEqual(['begin', 'duck', 'stop']));
  });

  it('duyulan botun kendi sözüyse sesi geri açar, kaydı atar ve bir süre beklemeden yeniden bakmaz', async () => {
    const check = vi.fn(() => Promise.resolve(false));
    const { calls, cutIn } = setup(check);
    speak(cutIn, 0, 1200);
    await vi.waitFor(() => expect(calls).toEqual(['begin', 'duck', 'restore', 'discard']));
    expect(check).toHaveBeenCalledTimes(1);
    // Echo again right away: left alone for the cool-down.
    speak(cutIn, 1250, 3100);
    expect(calls).toHaveLength(4);
    speak(cutIn, 3250, 3600);
    expect(calls.slice(4)).toEqual(['begin', 'duck']);
  });

  it('denetim hata verirse (sözler yazıya dökülemezse) kişiyi araya alır, okumayı durdurur', async () => {
    const { calls, cutIn } = setup(() => Promise.reject(new Error('offline')));
    speak(cutIn, 0, 1200);
    await vi.waitFor(() => expect(calls).toEqual(['begin', 'duck', 'stop']));
  });

  it('denetim hiç cevap vermezse okuma kısık kalmaz: bir süre sonra kişi araya alınır', async () => {
    let answer!: (novel: boolean) => void;
    const { calls, cutIn } = setup(() => new Promise<boolean>((r) => (answer = r)));
    speak(cutIn, 0, 1200);
    expect(calls).toEqual(['begin', 'duck']);
    cutIn.feed(talk(), 0.05, 1300 + CHECK_GIVE_UP_MS);
    expect(calls).toEqual(['begin', 'duck', 'stop']);
    // A late answer changes nothing.
    answer(false);
    await Promise.resolve();
    expect(calls).toEqual(['begin', 'duck', 'stop']);
  });

  it('okuma bitince ya da durunca bekleyen denetimin sonucu yok sayılır', async () => {
    let answer!: (novel: boolean) => void;
    const { calls, cutIn } = setup(() => new Promise<boolean>((r) => (answer = r)));
    speak(cutIn, 0, 1200);
    cutIn.reset();
    answer(true);
    await Promise.resolve();
    expect(calls).toEqual(['begin', 'duck']);
  });

  it('okunanı yazıya dökme yoksa (tarayıcı tanıması) aday doğrudan durdurur', () => {
    const { calls, cutIn } = setup(null);
    speak(cutIn, 0, 300);
    expect(calls).toEqual(['begin', 'stop']);
  });

  it('kişinin kendi sesine yakın olmayan konuşma aday olmaz', () => {
    const { calls, cutIn } = setup(undefined, 0.5);
    speak(cutIn, 0, 1000, talk(0.1), 0.05);
    expect(calls).toEqual([]);
    speak(cutIn, 1050, 1400, talk(0.3), 0.05);
    expect(calls).toEqual(['begin', 'duck']);
  });
});
