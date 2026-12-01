import { useQuery } from '@tanstack/react-query';
import type { Locale, SpeechVoice } from '@leafbot/shared';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useT } from '@/i18n';
import { api } from '@/lib/api';

/** Stands for "no voice chosen"; a select item cannot have an empty value. */
const DEFAULT = '__default';

/** One line for a voice in the list: its name, then what the service says of it. */
const voiceLabel = (v: SpeechVoice) =>
  [v.name, v.gender, v.note, v.language].filter((x, i) => x && (i === 0 || x !== v.name)).join(' · ');

/**
 * Picks one of the voices the server's speech service offers. The first entry is "no voice of its
 * own" (`defaultLabel` says whose voice then reads). A voice saved earlier that the service no
 * longer lists still shows, so it can be seen and replaced.
 */
export function VoiceSelect({
  value,
  onChange,
  defaultLabel,
  language,
  className,
  disabled,
  'aria-label': ariaLabel,
}: {
  value: string;
  onChange(voice: string): void;
  defaultLabel: string;
  language?: Locale;
  className?: string;
  disabled?: boolean;
  'aria-label'?: string;
}) {
  const t = useT();
  const { data, isPending, isError } = useQuery({
    queryKey: ['speech-voices', language ?? ''],
    queryFn: () => api.speechVoices(language),
    staleTime: 5 * 60_000,
  });
  const voices = data?.voices ?? [];
  const known = !value || voices.some((v) => v.id === value);
  return (
    <Select
      value={value || DEFAULT}
      onValueChange={(v) => onChange(v === DEFAULT ? '' : v)}
      disabled={disabled}
    >
      <SelectTrigger className={className} aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={DEFAULT}>{defaultLabel}</SelectItem>
        {!known && <SelectItem value={value}>{value}</SelectItem>}
        {voices.map((v) => (
          <SelectItem key={v.id} value={v.id}>
            {voiceLabel(v)}
          </SelectItem>
        ))}
        {isPending && <div className="px-2 py-1.5 text-sm text-muted-foreground">{t('voice.loading')}</div>}
        {isError && <div className="px-2 py-1.5 text-sm text-muted-foreground">{t('voice.failed')}</div>}
        {!isPending && !isError && !voices.length && (
          <div className="px-2 py-1.5 text-sm text-muted-foreground">{t('voice.noneListed')}</div>
        )}
      </SelectContent>
    </Select>
  );
}
