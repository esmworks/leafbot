import type { Token, Tokens } from 'marked';
import { memo, type ReactNode } from 'react';
import { Linking, Platform, StyleSheet, Text, View, type TextStyle } from 'react-native';
import { settledBlocks } from '@leafbot/app/src/lib/markdownBlocks';
import { leftoverBold } from '@leafbot/shared';
import { lexMarkdown } from '@/lib/lexCache';

const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

export interface Palette {
  text: string;
  /** Behind code. */
  code: string;
  /** Quote bars and rules. */
  line: string;
}

/** Markdown as native text: paragraphs, headings, lists, quotes, code and inline styles. */
export const Markdown = memo(function Markdown({
  text,
  palette,
  breaks = false,
  streaming = false,
}: {
  text: string;
  palette: Palette;
  /** Keeps each line break as typed, as a person's own message is written. */
  breaks?: boolean;
  /**
   * Text still coming in: its finished blocks are read once and kept on screen, and only the block
   * being written is read again as it grows. None of it goes into the kept readings.
   */
  streaming?: boolean;
}) {
  return (
    <View style={styles.blocks}>
      {streaming ? (
        settledBlocks(text).map((part, i) => (
          <MarkdownPart key={i} text={part} palette={palette} breaks={breaks} keep={false} />
        ))
      ) : (
        <MarkdownPart text={text} palette={palette} breaks={breaks} keep />
      )}
    </View>
  );
});

const samePalette = (a: Palette, b: Palette) => a.text === b.text && a.code === b.code && a.line === b.line;

/** One run of Markdown as blocks of the box around it; a palette made anew with the same colours draws nothing again. */
const MarkdownPart = memo(
  function MarkdownPart({
    text,
    palette,
    breaks,
    keep,
  }: {
    text: string;
    palette: Palette;
    breaks: boolean;
    keep: boolean;
  }) {
    return <>{blocks(lexMarkdown(text, breaks, keep), palette)}</>;
  },
  (a, b) =>
    a.text === b.text && a.breaks === b.breaks && a.keep === b.keep && samePalette(a.palette, b.palette),
);

function blocks(tokens: Token[], p: Palette): ReactNode[] {
  return tokens.map((tok, i) => block(tok, p, i)).filter((n) => n !== null);
}

function block(tok: Token, p: Palette, key: number): ReactNode {
  const base: TextStyle = { color: p.text };
  switch (tok.type) {
    case 'space':
      return null;
    case 'paragraph':
    case 'text': {
      const t = tok as Tokens.Paragraph | Tokens.Text;
      return (
        <Text key={key} style={[styles.body, base]} selectable>
          {t.tokens ? inline(t.tokens, p) : t.text}
        </Text>
      );
    }
    case 'heading': {
      const t = tok as Tokens.Heading;
      return (
        <Text key={key} style={[styles.body, base, t.depth <= 2 ? styles.h1 : styles.h3]} selectable>
          {inline(t.tokens, p)}
        </Text>
      );
    }
    case 'list': {
      const t = tok as Tokens.List;
      const start = typeof t.start === 'number' ? t.start : 1;
      // Wide enough for the list's longest number and its dot.
      const marker = t.ordered ? 10 + 9 * String(start + t.items.length - 1).length : 18;
      return (
        <View key={key} style={styles.list}>
          {t.items.map((item, i) => (
            <View key={i} style={{ paddingLeft: marker + 8 }}>
              <Text style={[styles.body, base, styles.marker, { width: marker }]} numberOfLines={1}>
                {item.task ? (item.checked ? '☑' : '☐') : t.ordered ? `${start + i}.` : '•'}
              </Text>
              <View style={styles.itemBody}>{blocks(item.tokens, p)}</View>
            </View>
          ))}
        </View>
      );
    }
    case 'code': {
      const t = tok as Tokens.Code;
      return (
        <View key={key} style={[styles.codeBlock, { backgroundColor: p.code }]}>
          <Text style={[styles.mono, base]} selectable>
            {t.text}
          </Text>
        </View>
      );
    }
    case 'blockquote': {
      const t = tok as Tokens.Blockquote;
      return (
        <View key={key} style={[styles.quote, { borderLeftColor: p.line }]}>
          {blocks(t.tokens, p)}
        </View>
      );
    }
    case 'hr':
      return <View key={key} style={[styles.rule, { backgroundColor: p.line }]} />;
    case 'table': {
      // A narrow screen has no room for columns: each row becomes a short block, its first cell
      // as the title and every other cell under its column's name, so a long cell still reads
      // as the column it belongs to. A cell left empty or holding only a dash says nothing and
      // is left out. A cell keeps its own bold, code and links, as any other text does.
      const t = tok as Tokens.Table;
      if (!t.rows.length) {
        return (
          <Text key={key} style={[styles.body, base, styles.bold]} selectable>
            {t.header
              .filter(said)
              .flatMap((c, i) => [i ? ' · ' : '', <Text key={i}>{inline(c.tokens, p)}</Text>])}
          </Text>
        );
      }
      return (
        <View key={key} style={styles.table}>
          {t.rows.map((r, i) => (
            <View key={i} style={styles.row}>
              {r[0] && said(r[0]) ? (
                <Text style={[styles.body, base, styles.bold]} selectable>
                  {inline(r[0].tokens, p)}
                </Text>
              ) : null}
              {r.slice(1).map((c, j) => {
                if (!said(c)) return null;
                const name = t.header[j + 1];
                return (
                  <Text key={j} style={[styles.body, base]} selectable>
                    {name && said(name) ? <Text style={styles.bold}>{inline(name.tokens, p)}: </Text> : null}
                    {inline(c.tokens, p)}
                  </Text>
                );
              })}
            </View>
          ))}
        </View>
      );
    }
    default:
      return 'text' in tok && typeof tok.text === 'string' && tok.text.trim() ? (
        <Text key={key} style={[styles.body, base]} selectable>
          {tok.text}
        </Text>
      ) : null;
  }
}

function inline(tokens: Token[], p: Palette): ReactNode[] {
  return tokens.map((tok, i) => {
    switch (tok.type) {
      case 'strong':
        return (
          <Text key={i} style={styles.bold}>
            {inline((tok as Tokens.Strong).tokens, p)}
          </Text>
        );
      case 'em':
        return (
          <Text key={i} style={styles.italic}>
            {inline((tok as Tokens.Em).tokens, p)}
          </Text>
        );
      case 'del':
        return (
          <Text key={i} style={styles.strike}>
            {inline((tok as Tokens.Del).tokens, p)}
          </Text>
        );
      case 'codespan':
        return (
          <Text key={i} style={[styles.mono, { backgroundColor: p.code }]}>
            {(tok as Tokens.Codespan).text}
          </Text>
        );
      case 'link': {
        const t = tok as Tokens.Link;
        return (
          <Text key={i} style={styles.link} onPress={() => void openLink(t.href)}>
            {inline(t.tokens, p)}
          </Text>
        );
      }
      case 'br':
        return '\n';
      case 'image':
        return (tok as Tokens.Image).text;
      case 'text': {
        const t = tok as Tokens.Text;
        // A single line break inside a paragraph is a space, as Markdown reads it; `breaks`
        // turns those into `br` tokens before they get here.
        if (t.tokens) return <Text key={i}>{inline(t.tokens, p)}</Text>;
        const plain = t.text.replace(/\n/g, ' ');
        // Bold the lexer left as asterisks, such as a suffix after a quoted word (`**"Yenile"**ye`).
        const pieces = leftoverBold(plain);
        if (!pieces) return plain;
        return (
          <Text key={i}>
            {pieces.map((piece, j) =>
              piece.bold ? (
                <Text key={j} style={styles.bold}>
                  {piece.text}
                </Text>
              ) : (
                piece.text
              ),
            )}
          </Text>
        );
      }
      default:
        return 'text' in tok && typeof tok.text === 'string' ? tok.text : '';
    }
  });
}

/** A table cell with something in it: not empty and not only a dash standing for "nothing". */
function said(cell: Tokens.TableCell): boolean {
  return !/^[\s\-–—]*$/.test(cell.text);
}

/** Only web, mail, phone and text-message links open; anything else a bot wrote stays text. */
async function openLink(href: string) {
  if (!/^(https?|mailto|tel|sms):/i.test(href)) return;
  try {
    await Linking.openURL(href);
  } catch {
    // Nothing on the phone opens it.
  }
}

const styles = StyleSheet.create({
  blocks: { gap: 10 },
  body: { fontSize: 17, lineHeight: 26 },
  h1: { fontSize: 20, lineHeight: 28, fontWeight: '600' },
  h3: { fontWeight: '600' },
  bold: { fontWeight: '600' },
  italic: { fontStyle: 'italic' },
  strike: { textDecorationLine: 'line-through' },
  link: { textDecorationLine: 'underline' },
  mono: { fontFamily: MONO, fontSize: 15, lineHeight: 22 },
  list: { gap: 4 },
  table: { gap: 14 },
  row: { gap: 2 },
  // The marker hangs in the item's left padding, so the text is laid out at the item's own width
  // and a list inside a bubble that fits its text stays inside it.
  marker: { position: 'absolute', left: 0, textAlign: 'right' },
  itemBody: { gap: 6 },
  codeBlock: { borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  quote: { borderLeftWidth: 3, paddingLeft: 12, gap: 8 },
  rule: { height: StyleSheet.hairlineWidth },
});
