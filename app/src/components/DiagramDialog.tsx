import { Download, Minus, Plus, Scan } from 'lucide-react';
import { useEffect, useMemo, useState, type PointerEvent, type WheelEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useT } from '@/i18n';
import { fitView, wheelFactor, zoomAt, type View } from '@/lib/panZoom';
import type { Picture } from './Mermaid';

/**
 * A diagram opened large: the wheel or a pinch zooms around the pointer, a drag moves it, and the
 * buttons (or + − 0 and the arrow keys) do the same without a pointer. It can be saved from here.
 */
export function DiagramDialog({
  picture,
  open,
  onClose,
  onSave,
}: {
  picture: Picture;
  open: boolean;
  onClose(): void;
  onSave(kind: 'png' | 'svg'): void;
}) {
  const t = useT();
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // The picture at its own size; a diagram that does not say gets a roomy guess and is laid out by width.
  const content = useMemo(() => ({ width: picture.width ?? 800, height: picture.height ?? 600 }), [picture]);
  const [view, setView] = useState<View | null>(null);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const shown = view ?? fitView(size, content);

  useEffect(() => {
    if (!frame) return;
    const measure = () => setSize({ width: frame.clientWidth, height: frame.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(frame);
    return () => watch.disconnect();
  }, [frame]);

  const zoomBy = (factor: number) => setView(zoomAt(shown, factor, size.width / 2, size.height / 2));
  const fit = () => setView(null);

  const onWheel = (e: WheelEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    setView(zoomAt(shown, wheelFactor(e.deltaY, e.ctrlKey), e.clientX - r.left, e.clientY - r.top));
  };
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDrag({ x: e.clientX - shown.x, y: e.clientY - shown.y });
  };
  const onPointerMove = (e: PointerEvent) => {
    if (drag) setView({ ...shown, x: e.clientX - drag.x, y: e.clientY - drag.y });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="screen-edges flex h-[min(900px,92vh)] max-w-[min(1200px,96vw)] flex-col gap-3 rounded-3xl p-4 sm:max-w-[min(1200px,96vw)] sm:p-5 phone:h-dvh phone:max-h-none phone:max-w-full phone:rounded-none phone:border-0"
        onKeyDown={(e) => {
          const step = 60;
          if (e.key === '+' || e.key === '=') zoomBy(1.25);
          else if (e.key === '-') zoomBy(0.8);
          else if (e.key === '0') fit();
          else if (e.key === 'ArrowLeft') setView({ ...shown, x: shown.x + step });
          else if (e.key === 'ArrowRight') setView({ ...shown, x: shown.x - step });
          else if (e.key === 'ArrowUp') setView({ ...shown, y: shown.y + step });
          else if (e.key === 'ArrowDown') setView({ ...shown, y: shown.y - step });
          else return;
          e.preventDefault();
        }}
      >
        <div className="flex items-center gap-2 pe-8">
          <DialogTitle className="min-w-0 flex-1 truncate text-base">{t('diagram.label')}</DialogTitle>
          <DialogDescription className="sr-only">{t('diagram.enlargedHint')}</DialogDescription>
          <Button
            variant="ghost"
            size="icon-sm"
            className="rounded-full"
            onClick={() => zoomBy(0.8)}
            aria-label={t('diagram.zoomOut')}
            title={t('diagram.zoomOut')}
          >
            <Minus />
          </Button>
          <span className="w-12 text-center text-xs text-muted-foreground tabular-nums">
            {Math.round(shown.scale * 100)}%
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            className="rounded-full"
            onClick={() => zoomBy(1.25)}
            aria-label={t('diagram.zoomIn')}
            title={t('diagram.zoomIn')}
          >
            <Plus />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            className="rounded-full"
            onClick={fit}
            aria-label={t('diagram.fit')}
            title={t('diagram.fit')}
          >
            <Scan />
          </Button>
          <Button variant="secondary" size="sm" className="rounded-full" onClick={() => onSave('png')}>
            <Download /> {t('diagram.formatPng')}
          </Button>
          <Button variant="secondary" size="sm" className="rounded-full" onClick={() => onSave('svg')}>
            <Download /> {t('diagram.formatSvg')}
          </Button>
        </div>
        <div
          ref={setFrame}
          onWheel={onWheel}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={() => setDrag(null)}
          onPointerCancel={() => setDrag(null)}
          onDoubleClick={fit}
          className="relative min-h-0 flex-1 touch-none overflow-hidden rounded-2xl border bg-background"
          style={{ cursor: drag ? 'grabbing' : 'grab' }}
        >
          <img
            src={picture.src}
            alt={t('diagram.label')}
            draggable={false}
            className="absolute top-0 max-w-none select-none"
            style={{
              // Pinned to the physical left in both directions: the pan's translate counts from there.
              left: 0,
              width: content.width,
              height: picture.height ? content.height : 'auto',
              transformOrigin: '0 0',
              transform: `translate(${shown.x}px, ${shown.y}px) scale(${shown.scale})`,
            }}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
