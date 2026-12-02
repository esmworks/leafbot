import { describe, expect, it } from 'vitest';
import { matchItems } from './paletteFind';

const items = [
  { name: 'Haftalık rapor', path: 'a/rapor.md' },
  { name: 'Rapor özeti', path: 'b/ozet.md' },
  { name: 'Fatura', path: 'c/fatura.pdf' },
  { name: 'Aylık Rapor', path: 'd/x.md' },
];
const by = (q: string, limit?: number) =>
  matchItems(items, q, 'tr', (i) => [i.name, i.path], limit).map((i) => i.name);

describe('⌘K: ada ve yola göre eşleşme', () => {
  it('yazılan her sözcüğü içerenleri bulur; adı o sözcükle başlayan öne geçer', () => {
    expect(by('rapor')).toEqual(['Rapor özeti', 'Haftalık rapor', 'Aylık Rapor']);
    expect(by('aylık rapor')).toEqual(['Aylık Rapor']);
  });

  it('yola da bakar; büyük küçük harf ve Türkçe i ayrımı gözetilmez', () => {
    expect(by('FATURA.PDF')).toEqual(['Fatura']);
    expect(by('ı', 10)).toEqual(['Haftalık rapor', 'Aylık Rapor']);
    expect(by('İ', 10)).toEqual(['Rapor özeti']);
  });

  it('boş sorguda ve eşleşme yokken bir şey vermez; sınırı aşmaz', () => {
    expect(by('')).toEqual([]);
    expect(by('   ')).toEqual([]);
    expect(by('yok')).toEqual([]);
    expect(by('rapor', 2)).toHaveLength(2);
  });
});
