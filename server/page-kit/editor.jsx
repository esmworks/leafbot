// A rich text editor a bot's `.jsx` page imports from 'leafbot/editor', for notes, documents and wiki pages
// that read as written: headings, lists, to-do lists, quotes, code and links, chosen from a menu that opens on
// "/" or from the bar over selected text. The text goes in and comes out as Markdown, which a table's long text
// column keeps and the bot reads as it is.
//
// It uses nothing the page's sandbox takes away: no prompt for a link's address, no files, no network. Its
// words and the page's theme colours come from the page, as leafbot/ui's do.
import { Extension } from '@tiptap/core';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Placeholder } from '@tiptap/extensions';
import { Markdown } from '@tiptap/markdown';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import StarterKit from '@tiptap/starter-kit';
import Suggestion from '@tiptap/suggestion';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const say = (key, fallback) => globalThis.__leafbotUi?.text?.[key] ?? fallback;
const cx = (...parts) => parts.flat().filter(Boolean).join(' ');

// The written text's look, in the page's theme colours; once per page.
const STYLE = `
.lb-editor .ProseMirror{outline:none;color:var(--lb-text);line-height:1.65;font-size:15px;word-wrap:break-word;white-space:pre-wrap}
.lb-editor .ProseMirror>*+*{margin-top:.55em}
.lb-editor .ProseMirror h1{font-size:1.75em;font-weight:700;line-height:1.25;margin-top:1.1em}
.lb-editor .ProseMirror h2{font-size:1.35em;font-weight:650;line-height:1.3;margin-top:1em}
.lb-editor .ProseMirror h3{font-size:1.12em;font-weight:600;line-height:1.35;margin-top:.9em}
.lb-editor .ProseMirror>:first-child{margin-top:0}
.lb-editor .ProseMirror ul,.lb-editor .ProseMirror ol{padding-left:1.5em}
.lb-editor .ProseMirror ul{list-style:disc}
.lb-editor .ProseMirror ol{list-style:decimal}
.lb-editor .ProseMirror li>p{margin:0}
.lb-editor .ProseMirror li+li{margin-top:.2em}
.lb-editor .ProseMirror ul[data-type=taskList]{list-style:none;padding-left:.1em}
.lb-editor .ProseMirror ul[data-type=taskList] li{display:flex;gap:.55em;align-items:flex-start}
.lb-editor .ProseMirror ul[data-type=taskList] li>label{margin-top:.3em;user-select:none}
.lb-editor .ProseMirror ul[data-type=taskList] li>label input{width:1rem;height:1rem;accent-color:var(--lb-accent);cursor:pointer}
.lb-editor .ProseMirror ul[data-type=taskList] li>div{flex:1;min-width:0}
.lb-editor .ProseMirror ul[data-type=taskList] li[data-checked=true]>div{color:var(--lb-muted);text-decoration:line-through}
.lb-editor .ProseMirror blockquote{border-left:3px solid var(--lb-line);padding-left:1em;color:var(--lb-muted)}
.lb-editor .ProseMirror code{font-family:var(--lb-mono);font-size:.88em;background:var(--lb-surface-2);border-radius:6px;padding:.15em .35em}
.lb-editor .ProseMirror pre{font-family:var(--lb-mono);font-size:.88em;background:var(--lb-surface-2);border-radius:12px;padding:.85em 1em;overflow-x:auto;white-space:pre}
.lb-editor .ProseMirror pre code{background:none;padding:0;font-size:1em}
.lb-editor .ProseMirror a{color:var(--lb-accent);text-decoration:underline;text-underline-offset:2px;cursor:pointer}
.lb-editor .ProseMirror hr{border:none;border-top:1px solid var(--lb-line);margin:1.2em 0}
.lb-editor .ProseMirror p.is-empty::before,.lb-editor .ProseMirror h1.is-empty::before,.lb-editor .ProseMirror h2.is-empty::before,.lb-editor .ProseMirror h3.is-empty::before{content:attr(data-placeholder);color:var(--lb-muted);opacity:.7;float:left;height:0;pointer-events:none}
.lb-editor .ProseMirror ::selection{background:color-mix(in oklab,var(--lb-accent) 28%,transparent)}
`;
function useStyle() {
  useLayoutEffect(() => {
    if (document.getElementById('lb-editor-style')) return;
    const el = document.createElement('style');
    el.id = 'lb-editor-style';
    el.textContent = STYLE;
    document.head.appendChild(el);
  }, []);
}

const Svg = ({ d }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    className="size-4 shrink-0"
  >
    {d.map((p) => (
      <path key={p} d={p} />
    ))}
  </svg>
);
const ICON = {
  text: ['M4 7V4h16v3', 'M9 20h6', 'M12 4v16'],
  h1: ['M4 12h8', 'M4 18V6', 'M12 18V6', 'm17 12 3-2v8'],
  h2: ['M4 12h8', 'M4 18V6', 'M12 18V6', 'M21 18h-4c0-4 4-3 4-6 0-1.5-2-2.5-4-1'],
  h3: [
    'M4 12h8',
    'M4 18V6',
    'M12 18V6',
    'M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2',
    'M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2',
  ],
  bullet: ['M3 12h.01', 'M3 18h.01', 'M3 6h.01', 'M8 12h13', 'M8 18h13', 'M8 6h13'],
  ordered: ['M10 12h11', 'M10 18h11', 'M10 6h11', 'M4 10h2', 'M4 6h1v4', 'M6 18H4c0-1 2-2 2-3s-1-1.5-2-1'],
  task: ['m3 17 2 2 4-4', 'm3 7 2 2 4-4', 'M13 6h8', 'M13 12h8', 'M13 18h8'],
  quote: [
    'M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z',
    'M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z',
  ],
  code: ['m16 18 6-6-6-6', 'm8 6-6 6 6 6'],
  divider: ['M5 12h14'],
  bold: ['M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8'],
  italic: ['M19 4h-9', 'M14 20H5', 'M15 4 9 20'],
  strike: ['M16 4H9a3 3 0 0 0-2.83 4', 'M14 12a4 4 0 0 1 0 8H6', 'M4 12h16'],
  link: [
    'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71',
    'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  ],
  undo: ['M3 7v6h6', 'M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13'],
  redo: ['M21 7v6h-6', 'M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7'],
};

/** The blocks "/" offers and the bar over the text turns a line into, with the words they are found by. */
const BLOCKS = [
  { id: 'text', find: 'text paragraph metin paragraf düz', run: (c) => c.setParagraph() },
  { id: 'h1', find: 'h1 heading title başlık', run: (c) => c.setHeading({ level: 1 }) },
  { id: 'h2', find: 'h2 heading subtitle başlık', run: (c) => c.setHeading({ level: 2 }) },
  { id: 'h3', find: 'h3 heading başlık', run: (c) => c.setHeading({ level: 3 }) },
  { id: 'bullet', find: 'bullet list unordered madde liste', run: (c) => c.toggleBulletList() },
  { id: 'ordered', find: 'numbered ordered list numaralı liste', run: (c) => c.toggleOrderedList() },
  { id: 'task', find: 'todo task check yapılacak görev onay', run: (c) => c.toggleTaskList() },
  { id: 'quote', find: 'quote blockquote alıntı', run: (c) => c.toggleBlockquote() },
  { id: 'code', find: 'code block kod', run: (c) => c.toggleCodeBlock() },
  { id: 'divider', find: 'divider line rule hr ayırıcı çizgi', run: (c) => c.setHorizontalRule() },
];
const BLOCK_WORDS = {
  text: 'Text',
  h1: 'Heading 1',
  h2: 'Heading 2',
  h3: 'Heading 3',
  bullet: 'Bulleted list',
  ordered: 'Numbered list',
  task: 'To-do list',
  quote: 'Quote',
  code: 'Code',
  divider: 'Divider',
};
const blockName = (id) => say(`editor.${id}`, BLOCK_WORDS[id]);
const fold = (s) => s.toLocaleLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

/** The "/" menu: what it shows lives in the editor's component; the suggestion only says when and where. */
const SlashCommand = Extension.create({
  name: 'slashCommand',
  addOptions() {
    return { show: () => {}, key: () => false };
  },
  addProseMirrorPlugins() {
    const { show, key } = this.options;
    return [
      Suggestion({
        editor: this.editor,
        char: '/',
        allowSpaces: false,
        // Not inside code, where "/" is part of what is written.
        allow: ({ editor }) => !editor.isActive('codeBlock') && !editor.isActive('code'),
        items: ({ query }) => {
          const q = fold(query);
          return BLOCKS.filter((b) => !q || fold(`${blockName(b.id)} ${b.find}`).includes(q));
        },
        command: ({ editor, range, props }) => {
          props.run(editor.chain().focus().deleteRange(range)).run();
        },
        render: () => ({
          onStart: (p) => show(p),
          onUpdate: (p) => show(p),
          onKeyDown: ({ event }) => {
            if (event.key === 'Escape') {
              show(null);
              return true;
            }
            return key(event);
          },
          onExit: () => show(null),
        }),
      }),
    ];
  },
});

/** An address as written, made one a link can open: "ornek.com" as https. Empty for none. */
function href(raw) {
  const text = raw.trim();
  if (!text) return '';
  if (/^(https?:|mailto:|tel:)/i.test(text)) return text;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return `mailto:${text}`;
  return `https://${text}`;
}

const Tool = ({ icon, label, active, onClick, disabled }) => (
  <button
    type="button"
    title={label}
    aria-label={label}
    aria-pressed={active ?? undefined}
    disabled={disabled}
    onMouseDown={(e) => e.preventDefault()}
    onClick={onClick}
    className={cx(
      'inline-flex size-8 items-center justify-center rounded-lg text-fg transition-colors hover:bg-surface-2 disabled:opacity-40',
      active && 'bg-surface-2 text-accent',
    )}
  >
    <Svg d={ICON[icon]} />
  </button>
);

/** The address box a link is given in, in the bar over the text: Enter sets it, an empty one takes it off. */
function LinkField({ editor, onDone }) {
  const [value, setValue] = useState(() => editor.getAttributes('link').href ?? '');
  const ref = useRef(null);
  useEffect(() => ref.current?.focus(), []);
  const done = () => {
    const url = href(value);
    const chain = editor.chain().focus().extendMarkRange('link');
    (url ? chain.setLink({ href: url }) : chain.unsetLink()).run();
    onDone();
  };
  return (
    <input
      ref={ref}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          done();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          editor.commands.focus();
          onDone();
        }
      }}
      onBlur={onDone}
      placeholder={say('editor.linkPlaceholder', 'Paste or type an address')}
      aria-label={say('editor.link', 'Link')}
      className="h-8 w-60 rounded-lg border border-line bg-bg px-2.5 text-sm text-fg outline-none focus:border-accent"
    />
  );
}

/** The bar over selected text: bold, italic, strikethrough, code and a link. */
function SelectionBar({ editor }) {
  const [linking, setLinking] = useState(false);
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      strike: e.isActive('strike'),
      code: e.isActive('code'),
      link: e.isActive('link'),
    }),
  });
  return (
    <BubbleMenu
      editor={editor}
      shouldShow={({ editor: e, from, to }) =>
        e.isEditable && (linking || (from !== to && !e.isActive('codeBlock')))
      }
      options={{ placement: 'top', offset: 8 }}
    >
      <div className="flex items-center gap-0.5 rounded-xl border border-line bg-surface p-1 shadow-lg">
        {linking ? (
          <LinkField editor={editor} onDone={() => setLinking(false)} />
        ) : (
          <>
            <Tool
              icon="bold"
              label={say('editor.bold', 'Bold')}
              active={state.bold}
              onClick={() => editor.chain().focus().toggleBold().run()}
            />
            <Tool
              icon="italic"
              label={say('editor.italic', 'Italic')}
              active={state.italic}
              onClick={() => editor.chain().focus().toggleItalic().run()}
            />
            <Tool
              icon="strike"
              label={say('editor.strike', 'Strikethrough')}
              active={state.strike}
              onClick={() => editor.chain().focus().toggleStrike().run()}
            />
            <Tool
              icon="code"
              label={say('editor.inlineCode', 'Code')}
              active={state.code}
              onClick={() => editor.chain().focus().toggleCode().run()}
            />
            <Tool
              icon="link"
              label={say('editor.link', 'Link')}
              active={state.link}
              onClick={() => setLinking(true)}
            />
          </>
        )}
      </div>
    </BubbleMenu>
  );
}

/** The bar above the editor, for those who look for buttons: undo, redo, blocks and lists. */
function Toolbar({ editor }) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      h1: e.isActive('heading', { level: 1 }),
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      bullet: e.isActive('bulletList'),
      ordered: e.isActive('orderedList'),
      task: e.isActive('taskList'),
      quote: e.isActive('blockquote'),
      code: e.isActive('codeBlock'),
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      undo: e.can().undo(),
      redo: e.can().redo(),
    }),
  });
  const block = (id) => () => {
    const b = BLOCKS.find((x) => x.id === id);
    // A heading chosen again turns the line back into text.
    if (id.startsWith('h') && state[id]) editor.chain().focus().setParagraph().run();
    else b.run(editor.chain().focus()).run();
  };
  const sep = <span className="mx-1 h-5 w-px bg-line" aria-hidden="true" />;
  return (
    <div className="flex flex-wrap items-center gap-0.5 border-b border-line px-2 py-1.5">
      <Tool
        icon="undo"
        label={say('editor.undo', 'Undo')}
        disabled={!state.undo}
        onClick={() => editor.chain().focus().undo().run()}
      />
      <Tool
        icon="redo"
        label={say('editor.redo', 'Redo')}
        disabled={!state.redo}
        onClick={() => editor.chain().focus().redo().run()}
      />
      {sep}
      {['h1', 'h2', 'h3'].map((id) => (
        <Tool key={id} icon={id} label={blockName(id)} active={state[id]} onClick={block(id)} />
      ))}
      {sep}
      <Tool
        icon="bold"
        label={say('editor.bold', 'Bold')}
        active={state.bold}
        onClick={() => editor.chain().focus().toggleBold().run()}
      />
      <Tool
        icon="italic"
        label={say('editor.italic', 'Italic')}
        active={state.italic}
        onClick={() => editor.chain().focus().toggleItalic().run()}
      />
      {sep}
      {['bullet', 'ordered', 'task', 'quote', 'code'].map((id) => (
        <Tool key={id} icon={id} label={blockName(id)} active={state[id]} onClick={block(id)} />
      ))}
      <Tool icon="divider" label={blockName('divider')} onClick={block('divider')} />
    </div>
  );
}

/** The "/" menu's list, under the caret, chosen with the arrows and Enter or with the mouse. */
function SlashMenu({ menu, index, onPick, onHover }) {
  const list = useRef(null);
  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [index]);
  const rect = menu.clientRect?.();
  if (!rect) return null;
  const below = rect.bottom + 6;
  const room = window.innerHeight - below;
  const style =
    room < 220
      ? { left: rect.left, bottom: window.innerHeight - rect.top + 6 }
      : { left: rect.left, top: below };
  return createPortal(
    <div
      ref={list}
      role="listbox"
      style={{ position: 'fixed', zIndex: 60, ...style }}
      className="max-h-72 w-60 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-xl"
    >
      {menu.items.length ? (
        menu.items.map((b, i) => (
          <button
            key={b.id}
            type="button"
            role="option"
            aria-selected={i === index}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => onHover(i)}
            onClick={() => onPick(i)}
            className={cx(
              'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm text-fg',
              i === index && 'bg-surface-2',
            )}
          >
            <span className="inline-flex size-7 items-center justify-center rounded-md border border-line bg-bg text-muted">
              <Svg d={ICON[b.id]} />
            </span>
            {blockName(b.id)}
          </button>
        ))
      ) : (
        <div className="px-2.5 py-2 text-sm text-muted">{say('editor.noBlock', 'No block matches')}</div>
      )}
    </div>,
    document.body,
  );
}

/**
 * A rich text editor whose text is Markdown. `value` is what it shows; when it changes from outside (another row
 * chosen) the editor shows the new text, and the text it sent coming back is not loaded again. Give it `key` as the
 * document's id where one editor shows one document after another, so each starts with its own undo history. `onChange(markdown)` gets the text once writing pauses (`delay`
 * milliseconds, 500 by default) and when the editor loses focus, so a page can save it as it goes without a write
 * on every key. `readOnly` shows the text with no editing; `toolbar` adds a bar of buttons above it; `autoFocus`
 * puts the caret in it; `placeholder` shows in an empty editor.
 */
export function Editor({
  value = '',
  onChange,
  placeholder,
  readOnly = false,
  toolbar = false,
  autoFocus = false,
  delay = 500,
  className,
  contentClassName,
}) {
  useStyle();
  const changed = useRef(onChange);
  changed.current = onChange;
  // The text last given or sent, so a value coming back from the page is not loaded over the caret.
  const last = useRef(value ?? '');
  // The texts sent lately: a page that saves each and reads its table back may get an older one
  // after a newer one went out, which is not a change from outside.
  const sent = useRef([]);
  const timer = useRef(0);
  const [menu, setMenu] = useState(null);
  const [index, setIndex] = useState(0);
  const menuRef = useRef({ menu: null, index: 0 });
  menuRef.current = { menu, index };

  const send = (editor) => {
    clearTimeout(timer.current);
    timer.current = 0;
    if (!editor || editor.isDestroyed) return;
    // An empty line kept between blocks comes out as "&nbsp;"; Markdown needs no more than one blank line.
    const md = editor
      .getMarkdown()
      .replace(/^(?:&nbsp;| )\s*$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (md === last.current) return;
    last.current = md;
    sent.current = [md, ...sent.current].slice(0, 20);
    changed.current?.(md);
  };

  const pick = (i) => {
    const { menu: m } = menuRef.current;
    const item = m?.items[i];
    if (item) m.command(item);
  };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        underline: false,
        link: { openOnClick: false, autolink: true, linkOnPaste: true, defaultProtocol: 'https' },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Markdown,
      Placeholder.configure({
        placeholder: ({ node }) =>
          node.type.name === 'heading'
            ? blockName(`h${node.attrs.level}`)
            : (placeholder ?? say('editor.placeholder', 'Write, or type / for a heading, a list or a to-do')),
      }),
      SlashCommand.configure({
        show: (p) => {
          if (!p) {
            setMenu(null);
            setIndex(0);
            return;
          }
          // A new word typed after "/" starts the choice over at the top of what is left.
          if (p.query !== menuRef.current.menu?.query) setIndex(0);
          setMenu({ items: p.items, command: p.command, clientRect: p.clientRect, query: p.query });
        },
        key: (event) => {
          const { menu: m, index: i } = menuRef.current;
          if (!m) return false;
          const n = m.items.length;
          if (event.key === 'ArrowDown') {
            if (n) setIndex((i + 1) % n);
            return true;
          }
          if (event.key === 'ArrowUp') {
            if (n) setIndex((i - 1 + n) % n);
            return true;
          }
          if (event.key === 'Enter' || event.key === 'Tab') {
            if (!n) return false;
            pick(i);
            return true;
          }
          return false;
        },
      }),
    ],
    content: value ?? '',
    contentType: 'markdown',
    editable: !readOnly,
    autofocus: autoFocus ? 'end' : false,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    onUpdate: ({ editor: e }) => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => send(e), delay);
    },
    onBlur: ({ editor: e }) => send(e),
  });

  useEffect(() => {
    if (!editor) return;
    const next = value ?? '';
    if (next === last.current || sent.current.includes(next)) return;
    // A text from outside replaces what is shown; what was waiting to be sent belonged to the old one.
    clearTimeout(timer.current);
    timer.current = 0;
    last.current = next;
    sent.current = [];
    editor.commands.setContent(next, { contentType: 'markdown', emitUpdate: false });
  }, [editor, value]);

  useEffect(() => {
    editor?.setEditable(!readOnly);
  }, [editor, readOnly]);

  // Text still waiting when the editor goes away is sent, so leaving a page loses nothing; before
  // the editor itself is taken down.
  useLayoutEffect(
    () => () => {
      if (timer.current) send(editor);
    },
    [editor],
  );

  return (
    <div className={cx('lb-editor flex min-h-0 flex-col', className)}>
      {toolbar && !readOnly && editor && <Toolbar editor={editor} />}
      <EditorContent
        editor={editor}
        className={cx('min-h-0 flex-1 cursor-text px-1 py-2', contentClassName)}
        onClick={(e) => {
          // A click in the empty space under the text puts the caret at its end.
          if (!readOnly && editor && e.target === e.currentTarget) editor.commands.focus('end');
        }}
      />
      {editor && !readOnly && <SelectionBar editor={editor} />}
      {menu && <SlashMenu menu={menu} index={index} onPick={pick} onHover={setIndex} />}
    </div>
  );
}

/**
 * Markdown as plain text, for a line that shows a document in brief: a list of notes, a card. Marks and markers
 * go; the words stay.
 */
export function plainText(markdown, max = 0) {
  const text = String(markdown ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/(\*\*|__|\*|_|~~|`)/g, '')
    .replace(/^[-*_]{3,}\s*$/gm, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return max && text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}
