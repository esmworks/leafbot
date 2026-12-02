// Ready-made parts a bot's `.jsx` page imports from 'leafbot/ui', so an app made in one turn looks and works
// like a finished one: the same spacing, colours, focus rings and states everywhere, numbers right-aligned and
// formatted, and the dialogs the sandbox takes away (confirm, alert) given back as part of the page.
//
// Styled with the page's Tailwind theme colours, so they follow light and dark. The words they show and the
// locale they format in come from the server through `globalThis.__leafbotUi`, set before the page runs.
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';

const ui = () => globalThis.__leafbotUi ?? { locale: undefined, text: {} };
const say = (key, fallback) => ui().text[key] ?? fallback;

/** Joins class names, leaving out the empty ones. */
export const cx = (...parts) => parts.flat().filter(Boolean).join(' ');

// Icons drawn here, so the parts need no icon library on the page.
const Svg = ({ d, className }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    className={cx('size-4 shrink-0', className)}
  >
    {d.map((p) => (
      <path key={p} d={p} />
    ))}
  </svg>
);
const CLOSE = ['M18 6 6 18', 'm6 6 12 12'];
const UP = ['m18 15-6-6-6 6'];
const DOWN = ['m6 9 6 6 6-6'];
const INBOX = [
  'M22 12h-6l-2 3h-4l-2-3H2',
  'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z',
];

// ---- Formatting ----------------------------------------------------------------------------------------

/** A date from a value; a day alone ('2026-12-01') is that day here, not midnight in UTC, which is the day before west of it. */
const asDate = (v) => {
  if (v instanceof Date) return v;
  const day = typeof v === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  return day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(v);
};

/** A number in the person's locale: 1.234,5 in Turkish. */
export const formatNumber = (n, options) =>
  n == null || n === '' || Number.isNaN(Number(n))
    ? ''
    : new Intl.NumberFormat(ui().locale, options).format(Number(n));
/** An amount of money, in Turkish lira unless another currency is given. */
export const formatMoney = (n, currency = 'TRY', options) =>
  formatNumber(n, { style: 'currency', currency, ...options });
/** A share given as a fraction: 0.25 is 25 %. */
export const formatPercent = (n, options) =>
  formatNumber(n, { style: 'percent', maximumFractionDigits: 1, ...options });
/** A date, or a date and time with `{ time: true }`. Empty for a missing or invalid value. */
export const formatDate = (v, { time = false, ...options } = {}) => {
  if (v == null || v === '') return '';
  const d = asDate(v);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(ui().locale, {
    dateStyle: 'medium',
    ...(time && { timeStyle: 'short' }),
    ...options,
  }).format(d);
};
/** How long ago or how far ahead a moment is: "3 gün önce". */
export const formatRelative = (v) => {
  const d = asDate(v);
  if (Number.isNaN(d.getTime())) return '';
  const s = (d.getTime() - Date.now()) / 1000;
  const steps = [
    [60, 'second'],
    [3600, 'minute'],
    [86400, 'hour'],
    [604800, 'day'],
    [2629800, 'week'],
    [31557600, 'month'],
    [Infinity, 'year'],
  ];
  const sizes = {
    second: 1,
    minute: 60,
    hour: 3600,
    day: 86400,
    week: 604800,
    month: 2629800,
    year: 31557600,
  };
  const [, unit] = steps.find(([limit]) => Math.abs(s) < limit);
  return new Intl.RelativeTimeFormat(ui().locale, { numeric: 'auto' }).format(
    Math.round(s / sizes[unit]),
    unit,
  );
};

// ---- Layout --------------------------------------------------------------------------------------------

/**
 * A desktop-style app that fills its window: a bar with the title and actions, an optional sidebar, and the
 * work area, which scrolls by itself. In the chat it is 520 pixels high.
 */
export function AppShell({ title, subtitle, icon, actions, sidebar, children, className }) {
  return (
    <div className={cx('flex h-screen min-h-[520px] flex-col bg-bg text-fg', className)}>
      <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-3 border-b border-line px-4 py-2">
        {icon && (
          <span className="grid size-8 place-items-center rounded-lg bg-accent/15 text-accent">{icon}</span>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-semibold">{title}</h1>
          {subtitle && <p className="truncate text-xs text-muted">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {sidebar && (
          <aside className="max-h-48 shrink-0 overflow-auto border-b border-line bg-surface p-3 md:max-h-none md:w-60 md:border-r md:border-b-0">
            {sidebar}
          </aside>
        )}
        <main className="min-h-0 min-w-0 flex-1 overflow-auto">{children}</main>
      </div>
    </div>
  );
}

/** A list of places in a sidebar; the chosen one is marked. */
export function NavList({ items, value, onChange }) {
  return (
    <nav className="flex flex-col gap-0.5">
      {items.map((it) => {
        const on = it.id === value;
        return (
          <button
            key={it.id}
            type="button"
            onClick={() => onChange(it.id)}
            aria-current={on ? 'page' : undefined}
            className={cx(
              'flex items-center gap-2 rounded-lg px-3 py-2 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/50',
              on ? 'bg-accent/15 font-medium text-fg' : 'text-muted hover:bg-surface-2 hover:text-fg',
            )}
          >
            {it.icon}
            <span className="min-w-0 flex-1 truncate">{it.label}</span>
            {it.count != null && <span className="text-xs tabular-nums text-muted">{it.count}</span>}
          </button>
        );
      })}
    </nav>
  );
}

/** A page that reads top to bottom: a title, a line saying what it is, actions, and centred content. */
export function Page({ title, description, actions, children, wide = false, className }) {
  return (
    <div className={cx('mx-auto w-full p-4 sm:p-6', wide ? 'max-w-7xl' : 'max-w-5xl', className)}>
      {(title || actions) && (
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            {title && <h1 className="text-xl font-semibold tracking-tight">{title}</h1>}
            {description && <p className="mt-1 text-sm text-muted">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className="space-y-6">{children}</div>
    </div>
  );
}

/** A bordered panel, with a title and actions when given. */
export function Card({ title, description, actions, children, padded = true, className }) {
  return (
    <section className={cx('rounded-2xl border border-line bg-surface', className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3">
          <div className="min-w-0">
            {title && <h2 className="text-sm font-semibold">{title}</h2>}
            {description && <p className="text-xs text-muted">{description}</p>}
          </div>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={padded ? 'p-5' : undefined}>{children}</div>
    </section>
  );
}

/** One number that matters, with what it is and how it moved. A positive `change` is good unless `inverse`. */
export function Stat({ label, value, hint, change, inverse = false, icon }) {
  const good = change == null ? null : inverse ? change < 0 : change > 0;
  return (
    <div className="rounded-2xl border border-line bg-surface p-5">
      <div className="flex items-center justify-between gap-2 text-sm text-muted">
        <span className="truncate">{label}</span>
        {icon}
      </div>
      <div className="mt-2 text-2xl font-semibold tabular-nums tracking-tight">{value}</div>
      {(hint || change != null) && (
        <div className="mt-1 flex items-center gap-2 text-xs">
          {change != null && change !== 0 && (
            <span
              className={cx(
                'inline-flex items-center gap-0.5 font-medium tabular-nums',
                good ? 'text-accent' : 'text-danger',
              )}
            >
              <Svg d={change > 0 ? UP : DOWN} className="size-3" />
              {formatPercent(Math.abs(change))}
            </span>
          )}
          {hint && <span className="text-muted">{hint}</span>}
        </div>
      )}
    </div>
  );
}

/** A grid that puts its children side by side as the width allows. */
export function Grid({ children, min = 220, className }) {
  return (
    <div
      className={cx('grid gap-4', className)}
      style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(${min}px, 100%), 1fr))` }}
    >
      {children}
    </div>
  );
}

// ---- Controls ------------------------------------------------------------------------------------------

const BUTTON = {
  primary: 'bg-accent text-accent-fg hover:opacity-90',
  secondary: 'border border-line bg-surface text-fg hover:bg-surface-2',
  ghost: 'text-fg hover:bg-surface-2',
  danger: 'bg-danger text-bg hover:opacity-90',
};

/** A button: `primary` for the main action, `secondary`, `ghost` in toolbars, `danger` for removing. */
export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  loading = false,
  children,
  className,
  type = 'button',
  disabled,
  ...rest
}) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={cx(
        'inline-flex shrink-0 items-center justify-center gap-2 rounded-lg font-medium outline-none transition focus-visible:ring-2 focus-visible:ring-accent/50 disabled:pointer-events-none disabled:opacity-50',
        size === 'sm' ? 'h-8 px-3 text-xs' : 'h-9 px-4 text-sm',
        BUTTON[variant] ?? BUTTON.secondary,
        className,
      )}
      {...rest}
    >
      {loading ? <Spinner className="size-4" /> : icon}
      {children}
    </button>
  );
}

/** A button with only an icon; `label` is what a screen reader says and what shows on hover. */
export function IconButton({ label, children, className, type = 'button', ...rest }) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={cx(
        'inline-grid size-8 shrink-0 place-items-center rounded-lg text-muted outline-none transition hover:bg-surface-2 hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/50 disabled:opacity-50',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

const FIELD =
  'w-full rounded-lg border border-line bg-bg px-3 text-sm text-fg outline-none transition placeholder:text-muted focus:border-accent focus:ring-2 focus:ring-accent/30 disabled:opacity-50 aria-[invalid=true]:border-danger';

const FieldContext = createContext(null);

/** A label above a control, with a hint or an error below it. The control inside is tied to the label. */
export function Field({ label, hint, error, children, className }) {
  const id = useId();
  return (
    <FieldContext.Provider
      value={{ id, error: !!error, describedBy: hint || error ? `${id}-note` : undefined }}
    >
      <div className={cx('flex flex-col gap-1.5', className)}>
        {label && (
          <label htmlFor={id} className="text-sm font-medium">
            {label}
          </label>
        )}
        {children}
        {(error || hint) && (
          <p id={`${id}-note`} className={cx('text-xs', error ? 'text-danger' : 'text-muted')}>
            {error || hint}
          </p>
        )}
      </div>
    </FieldContext.Provider>
  );
}

const useField = (props) => {
  const f = useContext(FieldContext);
  return f
    ? { id: props.id ?? f.id, 'aria-invalid': f.error || undefined, 'aria-describedby': f.describedBy }
    : {};
};

export function Input({ className, ...rest }) {
  return <input className={cx(FIELD, 'h-9', className)} {...useField(rest)} {...rest} />;
}

export function Textarea({ className, rows = 4, ...rest }) {
  return <textarea rows={rows} className={cx(FIELD, 'py-2', className)} {...useField(rest)} {...rest} />;
}

/** A drop-down list from `options` ([{ value, label }] or plain strings), or from <option> children. */
export function Select({ options, children, className, ...rest }) {
  return (
    <select className={cx(FIELD, 'h-9 pr-8', className)} {...useField(rest)} {...rest}>
      {options
        ? options.map((o) => {
            const item = typeof o === 'object' ? o : { value: o, label: o };
            return (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            );
          })
        : children}
    </select>
  );
}

export function Checkbox({ label, className, ...rest }) {
  return (
    <label className={cx('inline-flex cursor-pointer items-center gap-2 text-sm', className)}>
      <input type="checkbox" className="size-4 rounded border-line accent-[var(--lb-accent)]" {...rest} />
      {label}
    </label>
  );
}

/** An on/off switch; `onChange` gets the new value. */
export function Switch({ checked, onChange, label, disabled }) {
  return (
    <label
      className={cx('inline-flex items-center gap-2 text-sm', disabled ? 'opacity-50' : 'cursor-pointer')}
    >
      <button
        type="button"
        role="switch"
        aria-checked={!!checked}
        disabled={disabled}
        onClick={() => onChange?.(!checked)}
        className={cx(
          'relative h-5 w-9 shrink-0 rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/50',
          checked ? 'bg-accent' : 'bg-line',
        )}
      >
        <span
          className={cx(
            'absolute top-0.5 left-0.5 size-4 rounded-full bg-white shadow transition-transform',
            checked && 'translate-x-4',
          )}
        />
      </button>
      {label}
    </label>
  );
}

const TONES = {
  neutral: 'bg-surface-2 text-muted',
  accent: 'bg-accent/15 text-accent',
  danger: 'bg-danger/15 text-danger',
  warning: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  info: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
};

/** A short status label: `neutral`, `accent` (done, good), `warning`, `danger` or `info`. */
export function Badge({ tone = 'neutral', children, className }) {
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium',
        TONES[tone] ?? TONES.neutral,
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Tabs over [{ id, label }]; the arrow keys move between them. */
export function Tabs({ tabs, value, onChange, className }) {
  const refs = useRef({});
  const move = (e, i) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = tabs[(i + step + tabs.length) % tabs.length];
    onChange(next.id);
    refs.current[next.id]?.focus();
  };
  return (
    <div role="tablist" className={cx('flex gap-1 overflow-x-auto border-b border-line', className)}>
      {tabs.map((t, i) => {
        const on = t.id === value;
        return (
          <button
            key={t.id}
            ref={(el) => (refs.current[t.id] = el)}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(t.id)}
            onKeyDown={(e) => move(e, i)}
            className={cx(
              '-mb-px flex shrink-0 items-center gap-2 border-b-2 px-3 py-2 text-sm outline-none transition-colors focus-visible:text-fg',
              on ? 'border-accent font-medium text-fg' : 'border-transparent text-muted hover:text-fg',
            )}
          >
            {t.icon}
            {t.label}
            {t.count != null && <span className="text-xs tabular-nums text-muted">{t.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

// ---- Data ----------------------------------------------------------------------------------------------

const NUMERIC = new Set(['number', 'money', 'percent']);

const cellText = (col, row) => {
  const v = typeof col.value === 'function' ? col.value(row) : row[col.key];
  if (col.format) return col.format(v, row);
  if (col.type === 'money') return formatMoney(v, col.currency);
  if (col.type === 'number') return formatNumber(v);
  if (col.type === 'percent') return formatPercent(v);
  if (col.type === 'date') return formatDate(v, { time: !!col.time });
  return v == null ? '' : String(v);
};

const sortValue = (col, row) => {
  const v = typeof col.value === 'function' ? col.value(row) : row[col.key];
  if (col.type === 'date') return v == null || v === '' ? -Infinity : asDate(v).getTime();
  if (NUMERIC.has(col.type)) return v == null || v === '' ? -Infinity : Number(v);
  return v == null ? '' : String(v).toLocaleLowerCase(ui().locale);
};

/**
 * A table of `rows` by `columns` ([{ key, label, type?, render?, format?, value?, align?, sortable? }]).
 * `type` is 'number', 'money' (with `currency`), 'percent' or 'date' (with `time`): such cells are
 * formatted, right-aligned and sorted as numbers. A header sorts by its column when clicked.
 */
export function Table({
  columns,
  rows,
  rowKey = 'id',
  onRowClick,
  empty,
  loading = false,
  className,
  initialSort,
}) {
  const [sort, setSort] = useState(initialSort ?? null);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col) return rows;
    const dir = sort.dir === 'desc' ? -1 : 1;
    return [...rows].sort((a, b) => {
      const x = sortValue(col, a);
      const y = sortValue(col, b);
      return (typeof x === 'string' ? x.localeCompare(y, ui().locale) : x - y) * dir;
    });
  }, [rows, columns, sort]);
  const toggle = (key) =>
    setSort((s) => (s?.key !== key ? { key, dir: 'asc' } : s.dir === 'asc' ? { key, dir: 'desc' } : null));
  const keyOf = (row, i) => (typeof rowKey === 'function' ? rowKey(row) : (row[rowKey] ?? i));
  const right = (c) => (c.align ? c.align === 'right' : NUMERIC.has(c.type));
  return (
    <div className={cx('overflow-x-auto', className)}>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-line text-xs text-muted">
            {columns.map((c) => {
              const on = sort?.key === c.key;
              const label = (
                <>
                  {c.label}
                  {on && <Svg d={sort.dir === 'asc' ? UP : DOWN} className="size-3" />}
                </>
              );
              return (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                  className={cx(
                    'px-3 py-2 font-medium whitespace-nowrap',
                    right(c) ? 'text-right' : 'text-left',
                    c.width,
                  )}
                >
                  {c.sortable === false ? (
                    label
                  ) : (
                    <button
                      type="button"
                      onClick={() => toggle(c.key)}
                      className={cx(
                        'inline-flex items-center gap-1 rounded outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/50',
                        right(c) && 'flex-row-reverse',
                      )}
                    >
                      {label}
                    </button>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <tr>
              <td colSpan={columns.length} className="px-3 py-10">
                <Loading />
              </td>
            </tr>
          ) : sorted.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className="px-3 py-10 text-center text-muted">
                {empty ?? say('empty', 'Nothing here yet.')}
              </td>
            </tr>
          ) : (
            sorted.map((row, i) => (
              <tr
                key={keyOf(row, i)}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                className={cx(
                  'border-b border-line last:border-0',
                  onRowClick && 'cursor-pointer hover:bg-surface-2',
                )}
              >
                {columns.map((c) => (
                  <td
                    key={c.key}
                    className={cx(
                      'px-3 py-2.5',
                      right(c) ? 'text-right tabular-nums whitespace-nowrap' : 'text-left',
                      c.className,
                    )}
                  >
                    {c.render ? c.render(row) : cellText(c, row)}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

/** What a list shows while it has nothing: an icon, what is missing and what to do about it. */
export function EmptyState({ icon, title, description, action, className }) {
  return (
    <div className={cx('flex flex-col items-center justify-center gap-2 px-6 py-12 text-center', className)}>
      <div className="mb-1 grid size-12 place-items-center rounded-2xl bg-surface-2 text-muted">
        {icon ?? <Svg d={INBOX} className="size-6" />}
      </div>
      {title && <h3 className="text-sm font-semibold">{title}</h3>}
      {description && <p className="max-w-sm text-sm text-muted">{description}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Spinner({ className }) {
  return (
    <span
      role="status"
      className={cx(
        'inline-block size-5 animate-spin rounded-full border-2 border-line border-t-accent',
        className,
      )}
    />
  );
}

/** A spinner with a word, for a part still loading. */
export function Loading({ label }) {
  return (
    <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted">
      <Spinner className="size-4" />
      {label ?? say('loading', 'Loading…')}
    </div>
  );
}

// ---- Overlays ------------------------------------------------------------------------------------------

/** A dialog over the page: Escape or a click outside closes it, and focus goes into it while open. */
export function Dialog({ open, onClose, title, description, children, footer, size = 'md' }) {
  const box = useRef(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement;
    const first = box.current?.querySelector(
      'input,select,textarea,button:not([data-close]),[tabindex]:not([tabindex="-1"])',
    );
    (first ?? box.current)?.focus();
    const key = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close.current?.();
      }
    };
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('keydown', key, true);
      before?.focus?.();
    };
  }, [open]);
  if (!open) return null;
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}
    >
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        tabIndex={-1}
        className={cx(
          'flex max-h-full w-full flex-col rounded-2xl border border-line bg-surface text-fg shadow-xl outline-none',
          size === 'sm' ? 'max-w-sm' : size === 'lg' ? 'max-w-3xl' : 'max-w-lg',
        )}
      >
        <div className="flex items-start gap-3 px-5 pt-5 pb-4">
          <div className="min-w-0 flex-1">
            {title && (
              <h2 id={titleId} className="text-base font-semibold">
                {title}
              </h2>
            )}
            {description && <p className="mt-1 text-sm text-muted">{description}</p>}
          </div>
          {onClose && (
            <IconButton label={say('close', 'Close')} onClick={onClose} data-close="" className="-mt-1 -mr-1">
              <Svg d={CLOSE} />
            </IconButton>
          )}
        </div>
        {children && <div className="min-h-0 overflow-auto px-5 pb-4">{children}</div>}
        {footer && (
          <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** Shows a part in a root of its own at the end of the page, and gives a way to take it away. */
const mount = (render) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const unmount = () => {
    root.unmount();
    host.remove();
  };
  root.render(render(unmount));
  return unmount;
};

/**
 * Asks the person to confirm, as the sandbox ignores the browser's own confirm(): resolves true when
 * they say yes. Give `danger: true` for something that cannot be undone.
 */
export function confirm({ title, message, confirmLabel, cancelLabel, danger = false } = {}) {
  return new Promise((resolve) => {
    mount((unmount) => {
      const done = (yes) => {
        unmount();
        resolve(yes);
      };
      return (
        <Dialog
          open
          size="sm"
          title={title}
          description={message}
          onClose={() => done(false)}
          footer={
            <>
              <Button onClick={() => done(false)}>{cancelLabel ?? say('cancel', 'Cancel')}</Button>
              <Button variant={danger ? 'danger' : 'primary'} onClick={() => done(true)}>
                {confirmLabel ?? say('confirm', 'OK')}
              </Button>
            </>
          }
        />
      );
    });
  });
}

let toasts = null;

function Toasts({ register }) {
  const [list, setList] = useState([]);
  useEffect(() => register(setList), [register]);
  return (
    <div
      className="pointer-events-none fixed right-4 bottom-4 z-[60] flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
      aria-live="polite"
    >
      {list.map((t) => (
        <div
          key={t.id}
          role="status"
          className={cx(
            'pointer-events-auto flex items-start gap-3 rounded-xl border bg-surface px-4 py-3 text-sm shadow-lg',
            t.tone === 'danger' ? 'border-danger/40' : 'border-line',
          )}
        >
          <span
            className={cx(
              'mt-1.5 size-2 shrink-0 rounded-full',
              t.tone === 'danger' ? 'bg-danger' : 'bg-accent',
            )}
          />
          <span className="min-w-0 flex-1">{t.message}</span>
        </div>
      ))}
    </div>
  );
}

/** A short note in the corner that goes away by itself: `toast('Kaydedildi')`, or `{ tone: 'danger' }`. */
export function toast(message, { tone = 'accent', duration = 3500 } = {}) {
  if (!toasts) {
    toasts = { set: null, list: [], next: 0 };
    const register = (set) => {
      toasts.set = set;
      set(toasts.list);
    };
    mount(() => <Toasts register={register} />);
  }
  const id = ++toasts.next;
  const update = (list) => {
    toasts.list = list;
    toasts.set?.(list);
  };
  update([...toasts.list, { id, message, tone }].slice(-4));
  setTimeout(() => update(toasts.list.filter((t) => t.id !== id)), duration);
}

// ---- Keys ----------------------------------------------------------------------------------------------

/**
 * Runs `handler` on a key, such as 'mod+s' (⌘ on a Mac, Ctrl elsewhere), 'mod+k', 'shift+n', 'delete' or
 * 'escape'. Single keys are left alone while the person types in a field.
 */
export function useShortcut(keys, handler, { enabled = true } = {}) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!enabled) return;
    const want = (Array.isArray(keys) ? keys : [keys]).map((k) => {
      const parts = k.toLowerCase().split('+');
      return {
        key: parts.pop(),
        mod: parts.includes('mod'),
        shift: parts.includes('shift'),
        alt: parts.includes('alt'),
      };
    });
    const onKey = (e) => {
      const typing =
        e.target instanceof HTMLElement &&
        (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      for (const w of want) {
        if (w.key !== key || w.mod !== mod || w.shift !== e.shiftKey || w.alt !== e.altKey) continue;
        if (typing && !w.mod && key !== 'escape') continue;
        e.preventDefault();
        ref.current(e);
        return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [Array.isArray(keys) ? keys.join(',') : keys, enabled]);
}
