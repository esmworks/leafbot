import { describe, expect, it } from 'vitest';
import { arrowAt, emojiQuery, inCode, pickEmoji } from './composeText';

describe('yazma kutusunda ok', () => {
  it('-> , <- ve => yazılınca oka döner, imleç okun ardında kalır', () => {
    expect(arrowAt('a ->', 4)).toEqual({ text: 'a →', caret: 3 });
    expect(arrowAt('a <-', 4)).toEqual({ text: 'a ←', caret: 3 });
    expect(arrowAt('a =>', 4)).toEqual({ text: 'a ⇒', caret: 3 });
    expect(arrowAt('x -> y', 4)).toEqual({ text: 'x → y', caret: 3 });
  });

  it('elle çizilen uzun okları ve başka karakter çiftlerini bırakır', () => {
    expect(arrowAt('a -->', 5)).toBeNull();
    expect(arrowAt('a <->', 5)).toBeNull();
    expect(arrowAt('a ==>', 5)).toBeNull();
    expect(arrowAt('a >-', 4)).toBeNull();
    expect(arrowAt('-', 1)).toBeNull();
  });

  it('kod aralığında ve kod bloğunda olduğu gibi kalır', () => {
    expect(arrowAt('`a ->', 5)).toBeNull();
    expect(arrowAt('```\nx ->', 8)).toBeNull();
    expect(arrowAt('```\nx\n```\ny ->', 14)).toEqual({ text: '```\nx\n```\ny →', caret: 13 });
    expect(arrowAt('`a` ->', 6)).toEqual({ text: '`a` →', caret: 5 });
  });

  it('inCode açık çit ve tek sayıda ters tırnağı kod sayar', () => {
    expect(inCode('düz', 3)).toBe(false);
    expect(inCode('`kod', 4)).toBe(true);
    expect(inCode('`kod` düz', 9)).toBe(false);
    expect(inCode('~~~\nx', 5)).toBe(true);
  });
});

describe('yazma kutusunda :emoji', () => {
  it('iki harften sonra, boşluktan ya da satır başından sonra gelen adı bulur', () => {
    expect(emojiQuery('merhaba :smi', 12)).toEqual({ start: 8, query: 'smi' });
    expect(emojiQuery(':smile_cat', 10)).toEqual({ start: 0, query: 'smile cat' });
    expect(emojiQuery('a\n:fi', 5)).toEqual({ start: 2, query: 'fi' });
  });

  it('saat, adres, tek harf ve kod içinde öneri açmaz', () => {
    expect(emojiQuery('saat 10:30', 10)).toBeNull();
    expect(emojiQuery('https://x', 9)).toBeNull();
    expect(emojiQuery(':s', 2)).toBeNull();
    expect(emojiQuery('`:smi', 5)).toBeNull();
    expect(emojiQuery('```\n:smi', 8)).toBeNull();
    expect(emojiQuery(':smi ', 5)).toBeNull();
  });

  it('seçilen emoji adın yerine geçer, imleç ardında kalır', () => {
    expect(pickEmoji('a :smi', 6, '😄')).toEqual({ text: 'a 😄', caret: 4 });
    expect(pickEmoji('a :smi b', 6, '😄')).toEqual({ text: 'a 😄 b', caret: 4 });
    expect(pickEmoji('a b', 3, '😄')).toBeNull();
  });
});
