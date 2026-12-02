import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { toast } from 'sonner';
import { PersonAvatar } from '@/components/PersonAvatar';
import { Button } from '@/components/ui/button';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import { personPicture } from '@/lib/picture';
import { useMyPerson, useSettings } from '@/lib/queries';

/** The largest file read to make a picture; a photo from a camera is well under it. */
const MAX_FILE = 15 * 1024 * 1024;

/** The person's own picture: choosing one (cut to a square and made small), and taking it off. */
export function ProfilePhoto() {
  const t = useT();
  const qc = useQueryClient();
  const me = useMyPerson();
  const { data: settings } = useSettings();
  const file = useRef<HTMLInputElement>(null);
  const done = () => qc.invalidateQueries({ queryKey: ['people'] });
  const fail = (e: Error) => toast.error(e.message);
  const set = useMutation({
    mutationFn: async (f: File) => {
      if (!/^image\/(png|jpeg|webp|gif)$/.test(f.type)) throw new Error(t('profile.photo.type'));
      if (f.size > MAX_FILE) throw new Error(t('profile.photo.large'));
      const image = await personPicture(f).catch(() => {
        throw new Error(t('profile.photo.unreadable'));
      });
      if (!image) throw new Error(t('profile.photo.large'));
      return api.setPersonAvatar(me!.id, image);
    },
    onSuccess: done,
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: () => api.removePersonAvatar(me!.id),
    onSuccess: done,
    onError: fail,
  });
  // A server older than pictures has no place for one.
  if (!me || me.avatar === undefined) return null;
  const busy = set.isPending || remove.isPending;
  return (
    <div className="flex items-center gap-3">
      <PersonAvatar
        name={me.displayName || me.username || settings?.userName || ''}
        avatar={me.avatar}
        size={48}
      />
      <input
        ref={file}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        hidden
        data-testid="profile-photo-input"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) set.mutate(f);
        }}
      />
      <Button
        type="button"
        variant="secondary"
        className="rounded-full"
        disabled={busy}
        onClick={() => file.current?.click()}
      >
        {me.avatar ? t('profile.photo.change') : t('profile.photo.choose')}
      </Button>
      {me.avatar && (
        <Button
          type="button"
          variant="ghost"
          className="rounded-full"
          disabled={busy}
          onClick={() => remove.mutate()}
        >
          {t('profile.photo.remove')}
        </Button>
      )}
    </div>
  );
}
