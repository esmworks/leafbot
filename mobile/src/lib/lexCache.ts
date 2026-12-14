import { Lexer, type Token } from 'marked';

/** About two screens of a long conversation, scrolled away and back. */
export const KEPT_LEXES = 300;

const kept = new Map<string, Token[]>();

/**
 * A message's Markdown blocks. A list drops the rows scrolled far away and draws them again on the
 * way back, so the blocks of a finished message are kept rather than read from the text again.
 * Text that is still coming (`keep` false) changes every frame and is not kept.
 */
export function lexMarkdown(text: string, breaks: boolean, keep = true): Token[] {
  if (!keep) return Lexer.lex(text, { gfm: true, breaks });
  const key = `${breaks ? 1 : 0}${text}`;
  const hit = kept.get(key);
  if (hit) {
    kept.delete(key);
    kept.set(key, hit);
    return hit;
  }
  const tokens = Lexer.lex(text, { gfm: true, breaks });
  kept.set(key, tokens);
  if (kept.size > KEPT_LEXES) kept.delete(kept.keys().next().value!);
  return tokens;
}
