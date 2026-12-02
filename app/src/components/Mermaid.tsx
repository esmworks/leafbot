import { Code2, Download, ImageIcon, Maximize2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useT } from '@/i18n';
import { pictureSvg, pictureToPng, saveBlob } from '@/lib/diagramExport';
import { DiagramDialog } from './DiagramDialog';

/** Drawn diagrams by theme and source, so a conversation drawn again does not wait for them. */
const cache = new Map<string, Picture>();
const CACHE_MAX = 50;
/** Each render needs an element id no earlier render used. */
let renderId = 0;

/** The text inside a code element's children (strings, possibly nested). */
export function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    return textOf((node as { props: { children?: unknown } }).props.children);
  }
  return '';
}

/** Keys a diagram's own config may never change; Mermaid's defaults, which a site's list replaces. */
const MERMAID_SECURE = [
  'secure',
  'securityLevel',
  'startOnLoad',
  'maxTextSize',
  'suppressErrorRendering',
  'maxEdges',
];

/** A drawn diagram as a picture: its address and its natural size in CSS pixels, when it says. */
export interface Picture {
  src: string;
  width: number | null;
  height: number | null;
}

/**
 * The SVG Mermaid drew, as a picture. Strict mode removes scripts and handlers from labels but keeps
 * HTML with its styles and classes, so a message could otherwise lay its own panel over the page,
 * styled with the page's classes, on the origin that holds the session. A picture's markup never
 * joins the page: it cannot reach the page's styles, cover anything outside its box, or run.
 * The SVG goes through the HTML parser and back out as XML, since an image must be well-formed.
 */
export function asPicture(svg: string): Picture {
  const doc = new DOMParser().parseFromString(svg, 'text/html');
  const root = doc.querySelector('svg');
  if (!root) throw new Error('no svg');
  const box = root
    .getAttribute('viewBox')
    ?.trim()
    .split(/[\s,]+/);
  const viewWidth = Number(box?.[2]);
  const viewHeight = Number(box?.[3]);
  const xml = new XMLSerializer().serializeToString(root);
  return {
    src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`,
    width: Number.isFinite(viewWidth) && viewWidth > 0 ? Math.ceil(viewWidth) : null,
    height: Number.isFinite(viewHeight) && viewHeight > 0 ? Math.ceil(viewHeight) : null,
  };
}

/**
 * A ```mermaid block drawn as a diagram. Mermaid is large, so it loads with the first diagram. It
 * runs in strict mode (no scripts, no clicks) and the result is shown as a picture (see asPicture);
 * a diagram it cannot draw (still being written, or wrong) shows its source instead. The source is
 * a click away either way.
 */
export function MermaidDiagram({ code }: { code: string }) {
  const t = useT();
  const dark = document.documentElement.classList.contains('dark');
  const key = `${dark ? 'd' : 'l'}:${code}`;
  // A drawing or a failure belongs to the source and theme it was made for.
  const [drawn, setDrawn] = useState<{ key: string; picture: Picture | null }>({ key: '', picture: null });
  const [source, setSource] = useState(false);
  const [enlarged, setEnlarged] = useState(false);
  const picture = cache.get(key) ?? (drawn.key === key ? drawn.picture : null);
  const failed = drawn.key === key && drawn.picture === null;

  useEffect(() => {
    if (cache.has(key)) return;
    let live = true;
    // While a reply is still coming in, the source changes letter by letter; wait for a pause.
    const timer = setTimeout(() => {
      import('mermaid')
        .then(async ({ default: mermaid }) => {
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: 'strict',
            // Labels as SVG text rather than HTML, so most diagrams carry no HTML at all (the picture
            // holds what the rest do). A diagram's own config (`%%{init}%%`) may not turn HTML back on
            // or add CSS of its own.
            htmlLabels: false,
            secure: [...MERMAID_SECURE, 'htmlLabels', 'themeCSS'],
            theme: dark ? 'dark' : 'default',
            // A picture inherits nothing from the page, so it gets the page's fonts by name.
            fontFamily: getComputedStyle(document.body).fontFamily,
          });
          const out = await mermaid.render(`leafbot-mermaid-${++renderId}`, code);
          const drawnPicture = asPicture(out.svg);
          if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
          cache.set(key, drawnPicture);
          if (live) setDrawn({ key, picture: drawnPicture });
        })
        .catch(() => {
          // Mermaid leaves the element of a failed render behind.
          document.getElementById(`dleafbot-mermaid-${renderId}`)?.remove();
          if (live) setDrawn({ key, picture: null });
        });
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key, code, dark]);

  const showSource = source || failed || !picture;
  // Saved from the picture as drawn, on the page's own background in a PNG.
  const save = async (kind: 'png' | 'svg') => {
    if (!picture) return;
    const name = t('diagram.fileName');
    try {
      if (kind === 'svg') saveBlob(new Blob([pictureSvg(picture)], { type: 'image/svg+xml' }), `${name}.svg`);
      else saveBlob(await pictureToPng(picture, dark ? '#171717' : '#ffffff'), `${name}.png`);
    } catch {
      toast.error(t('diagram.saveFailed'));
    }
  };
  return (
    <div className="group/diagram relative my-2">
      {showSource ? (
        <pre>
          <code>{code}</code>
        </pre>
      ) : (
        <div className="overflow-x-auto rounded-xl bg-background/60 p-3">
          <img
            src={picture.src}
            alt={t('diagram.label')}
            style={{ maxWidth: picture.width ? `min(100%, ${picture.width}px)` : '100%' }}
            className="mx-auto block h-auto w-full"
            draggable={false}
            // A picture the browser cannot read falls back to the source.
            onError={() => setDrawn({ key, picture: null })}
          />
        </div>
      )}
      {picture && !failed && (
        <div className="absolute top-1.5 end-1.5 flex gap-1 opacity-0 transition-opacity group-hover/diagram:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
          {!source && (
            <>
              <ToolButton label={t('diagram.enlarge')} onClick={() => setEnlarged(true)}>
                <Maximize2 className="size-3.5" />
              </ToolButton>
              <ToolButton label={t('diagram.savePng')} onClick={() => void save('png')}>
                <Download className="size-3.5" />
              </ToolButton>
              <ToolButton label={t('diagram.saveSvg')} onClick={() => void save('svg')}>
                <span className="text-[10px] leading-none font-semibold">{t('diagram.formatSvg')}</span>
              </ToolButton>
            </>
          )}
          <ToolButton
            label={source ? t('diagram.showDiagram') : t('diagram.showSource')}
            onClick={() => setSource((v) => !v)}
          >
            {source ? <ImageIcon className="size-3.5" /> : <Code2 className="size-3.5" />}
          </ToolButton>
        </div>
      )}
      {picture && !failed && (
        <DiagramDialog
          picture={picture}
          open={enlarged}
          onClose={() => setEnlarged(false)}
          onSave={(kind) => void save(kind)}
        />
      )}
    </div>
  );
}

function ToolButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick(): void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="flex size-7 items-center justify-center rounded-lg bg-background/70 text-muted-foreground hover:text-foreground"
    >
      {children}
    </button>
  );
}
