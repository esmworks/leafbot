import { settledBlocks } from '@leafbot/app/src/lib/markdownBlocks';
import { Lexer, type Token } from 'marked';
import { describe, expect, it } from 'vitest';

const REPLY = [
  '# Plan',
  '',
  'A paragraph with **bold** and `code`.',
  '',
  '- one',
  '- two',
  '',
  '- three',
  '',
  '1. first',
  '',
  '   still first',
  '2. second',
  '',
  '```ts',
  'const a = 1;',
  '',
  'const b = 2;',
  '```',
  '',
  '| a | b |',
  '| - | - |',
  '| 1 | 2 |',
  '',
  '> quote',
  '',
  '    indented',
  '',
  '    code',
  '',
  '---',
  '',
  'The end.',
].join('\n');

/** What is drawn from the tokens: their kinds and words, not where the source text was cut. */
function drawn(tokens: Token[]): unknown {
  return JSON.parse(
    JSON.stringify(
      tokens.filter((t) => t.type !== 'space'),
      (k, v: unknown) => (k === 'raw' ? undefined : typeof v === 'string' ? v.replace(/\n+$/, '') : v),
    ),
  );
}

describe('a streaming reply on the phone', () => {
  it('reads every stage into the blocks the whole text gives', () => {
    for (let n = 1; n <= REPLY.length; n++) {
      const text = REPLY.slice(0, n);
      const apart = settledBlocks(text).flatMap((part) => Lexer.lex(part, { gfm: true, breaks: false }));
      expect(drawn(apart), `after ${n} characters`).toEqual(
        drawn(Lexer.lex(text, { gfm: true, breaks: false })),
      );
    }
  });
});
