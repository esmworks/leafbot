import { useLocale } from '@/i18n';
import { initials } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * A person's picture where a bot would show its avatar: the picture they set, else their initials.
 * It is decoration beside the name, so it has no text of its own.
 */
export function PersonAvatar({
  name,
  avatar,
  size = 28,
  className,
}: {
  name: string;
  avatar?: string | null;
  size?: number;
  className?: string;
}) {
  const intl = useLocale((s) => s.intl);
  return (
    <span
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-secondary font-semibold text-secondary-foreground',
        className,
      )}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}
    >
      {avatar?.startsWith('data:image/') ? (
        <img src={avatar} alt="" draggable={false} className="size-full object-cover" />
      ) : (
        initials(name, intl)
      )}
    </span>
  );
}
