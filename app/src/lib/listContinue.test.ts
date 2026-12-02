import { describe, expect, it } from 'vitest';
import { continueList } from './listContinue';

describe('liste sürdürme', () => {
  it('sonraki maddeyi açar; numarayı artırır, girintiyi korur', () => {
    expect(continueList('- süt', 5)).toEqual({ text: '- süt\n- ', caret: 8 });
    expect(continueList('Liste:\n1. bir', 13)).toEqual({ text: 'Liste:\n1. bir\n2. ', caret: 17 });
    expect(continueList('  * iç', 6)).toEqual({ text: '  * iç\n  * ', caret: 11 });
  });

  it('boş madde listeyi bitirir; liste dışında ve satır ortasında bir şey yapmaz', () => {
    expect(continueList('- süt\n- ', 8)).toEqual({ text: '- süt\n', caret: 6 });
    expect(continueList('merhaba', 7)).toBeNull();
    expect(continueList('- süt', 3)).toBeNull();
    expect(continueList('-süt', 4)).toBeNull();
  });

  it('alıntı satırı alıntı olarak sürer; boş alıntı satırı alıntıyı bitirir', () => {
    expect(continueList('> bir', 5)).toEqual({ text: '> bir\n> ', caret: 8 });
    expect(continueList('x\n>> iç', 7)).toEqual({ text: 'x\n>> iç\n>> ', caret: 11 });
    expect(continueList('> bir\n> ', 8)).toEqual({ text: '> bir\n', caret: 6 });
    expect(continueList('> bir', 3)).toBeNull();
  });

  it('kod bloğunun içinde alıntı ya da madde sürdürmez', () => {
    const quote = '```\n> npm test';
    expect(continueList(quote, quote.length)).toBeNull();
    const item = '```diff\n- eski satır';
    expect(continueList(item, item.length)).toBeNull();
    const after = '```\nkod\n```\n> alıntı';
    expect(continueList(after, after.length)).not.toBeNull();
  });

  it('araya giren numaralı maddeden sonra alttakileri yeniden numaralar', () => {
    const text = '1. bir\n2. iki\n   - alt\n3. üç\n\nson 4. değil';
    const next = continueList(text, 6)!;
    expect(next.text).toBe('1. bir\n2. \n3. iki\n   - alt\n4. üç\n\nson 4. değil');
    expect(next.caret).toBe(10);
  });
});
