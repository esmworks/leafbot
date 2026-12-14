import { Lexer } from 'marked';
import { describe, expect, it, vi } from 'vitest';
import { KEPT_LEX_CHARS, KEPT_LEXES, lexMarkdown } from './lexCache';

describe('lexMarkdown', () => {
  it('reads a finished text once and gives the same blocks again', () => {
    const lex = vi.spyOn(Lexer, 'lex');
    const first = lexMarkdown('**hello** there', false);
    expect(lexMarkdown('**hello** there', false)).toBe(first);
    expect(lexMarkdown('**hello** there', true)).not.toBe(first);
    expect(lex).toHaveBeenCalledTimes(2);
    lex.mockRestore();
  });

  it('does not keep text that is still coming', () => {
    const lex = vi.spyOn(Lexer, 'lex');
    lexMarkdown('still writ', false, false);
    lexMarkdown('still writ', false, false);
    expect(lex).toHaveBeenCalledTimes(2);
    lex.mockRestore();
  });

  it('does not keep a text longer than a message is shown', () => {
    const long = 'a'.repeat(KEPT_LEX_CHARS + 1);
    expect(lexMarkdown(long, false)).not.toBe(lexMarkdown(long, false));
  });

  it('forgets the text read longest ago once it holds enough', () => {
    const oldest = lexMarkdown('oldest', false);
    for (let i = 0; i < KEPT_LEXES; i++) lexMarkdown(`text ${i}`, false);
    expect(lexMarkdown('oldest', false)).not.toBe(oldest);
  });
});
