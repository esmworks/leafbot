import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n';
import type { Finder, FindResult } from '@/lib/domFind';
import { cn } from '@/lib/utils';

/**
 * The find bar of one page or file: ⌘F / Ctrl+F opens it over the view, Enter and Shift+Enter go to
 * the next and the previous match, Escape closes it. The search itself is the `finder`'s, which
 * knows where the text is (in this page, or in a sandboxed frame that answers by message).
 */
export function FindInView({
  finder,
  onClose,
  className,
}: {
  finder: Finder;
  onClose(): void;
  className?: string;
}) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<FindResult | null>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  // The marks go with the bar.
  useEffect(() => () => finder.clear(), [finder]);
  useEffect(() => {
    const timer = setTimeout(() => void finder.search(query, 0).then(setFound), 150);
    return () => clearTimeout(timer);
  }, [finder, query]);
  const step = (by: number) => void finder.search(query, by).then(setFound);
  const shown = query.trim() ? found : null;
  return (
    <div
      className={cn(
        'pointer-events-auto z-20 flex w-[min(22rem,calc(100%-1.5rem))] items-center gap-1 rounded-full border bg-background/95 py-1 pe-1 ps-3 shadow-md backdrop-blur',
        className,
      )}
      // Not the dialog's or the conversation's own key handling.
      onKeyDown={(e) => e.stopPropagation()}
    >
      <Search className="size-4 shrink-0 text-muted-foreground" />
      <input
        ref={input}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          }
        }}
        placeholder={t('find.placeholder')}
        aria-label={t('find.placeholder')}
        className="min-w-0 flex-1 bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground"
      />
      <span className="shrink-0 px-1 text-xs text-muted-foreground tabular-nums" aria-live="polite">
        {shown
          ? shown.count
            ? t('find.position', { at: shown.index + 1, count: shown.count })
            : t('find.none')
          : null}
      </span>
      <button
        type="button"
        onClick={() => step(-1)}
        disabled={!shown?.count}
        aria-label={t('find.previous')}
        title={t('find.previous')}
        className="rounded-full p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
      >
        <ChevronUp className="size-4" />
      </button>
      <button
        type="button"
        onClick={() => step(1)}
        disabled={!shown?.count}
        aria-label={t('find.next')}
        title={t('find.next')}
        className="rounded-full p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
      >
        <ChevronDown className="size-4" />
      </button>
      <button
        type="button"
        onClick={onClose}
        aria-label={t('find.close')}
        title={t('find.close')}
        className="rounded-full p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}
