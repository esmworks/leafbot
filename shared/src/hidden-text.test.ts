import { describe, expect, it } from 'vitest';
import { hiddenInInput, hiddenText, revealHidden } from './hidden-text';

describe('gizli karakter denetimi', () => {
  it('sıfır genişlikli, yön değiştiren ve etiket karakterlerini yakalar', () => {
    expect(hiddenText('rm​ -rf build')?.codes).toEqual(['U+200B']);
    expect(hiddenText('echo ‮txt.sh')?.codes).toEqual(['U+202E']);
    expect(hiddenText('ls\u{E0041}\u{E0042}')?.codes).toEqual(['U+E0041', 'U+E0042']);
    expect(hiddenText('ls‎')?.codes).toEqual(['U+200E']);
    expect(hiddenText('ls\u0007')?.codes).toEqual(['U+0007']);
  });

  it('Latin kelime içindeki Kiril harfini yakalar', () => {
    expect(hiddenText('gіt push')?.mixed).toEqual(['gіt']);
    expect(hiddenText('git push')).toBeNull();
  });

  it('sıradan komutları, Türkçe metni, emojiyi ve satır sonunu işaretlemez', () => {
    expect(hiddenText('git commit -m "Çalışma başladı"\n\tls')).toBeNull();
    expect(hiddenText('Привет мир')).toBeNull();
    expect(hiddenText('echo 👨‍👩‍👧')).toBeNull();
    expect(hiddenText('﻿ls')).toBeNull();
  });

  it('görünmeyeni görünür yazar ve adımın iç içe metinlerine bakar', () => {
    expect(revealHidden('a​b')).toBe('a<U+200B>b');
    expect(hiddenInInput({ command: 'ls', env: { A: ['x‮y'] } })?.codes).toEqual(['U+202E']);
    expect(hiddenInInput({ command: 'ls', timeout: 5 })).toBeNull();
  });
});
