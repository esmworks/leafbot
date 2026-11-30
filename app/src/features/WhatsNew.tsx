import { unseenAnnouncement } from '@leafbot/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import { useSettings } from '@/lib/queries';
import { useGrokMoveOffer } from './GrokMoveOffer';

/**
 * Once per person and release highlight: what changed that is worth knowing, in a few lines. It
 * waits until the offer to move bots over is answered, so two windows never stack, and a person
 * who started after the highlight never sees it (their first run marks it seen). Closing it in any
 * way marks it seen on every device.
 */
export function WhatsNew() {
  const t = useT();
  const qc = useQueryClient();
  const settings = useSettings();
  const [closed, setClosed] = useState(false);
  const data = settings.data;
  // An older server sends no field; nothing is shown then.
  const entry =
    data && data.seenAnnouncement !== undefined ? unseenAnnouncement(data.seenAnnouncement) : null;
  const offer = useGrokMoveOffer();
  const due = !!entry && offer.settled && !offer.shown;
  const seen = useMutation({
    mutationFn: (id: string) => api.updateSettings({ seenAnnouncement: id }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['settings'] }),
  });
  const close = () => {
    setClosed(true);
    if (entry) seen.mutate(entry.id);
  };
  return (
    <Dialog open={due && !closed} onOpenChange={(open) => !open && close()}>
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <Sparkles className="mb-2 size-7 text-muted-foreground" aria-hidden />
          <DialogTitle>{t('whatsNew.title')}</DialogTitle>
          <DialogDescription>{t('whatsNew.body')}</DialogDescription>
        </DialogHeader>
        <ul className="mt-1 flex flex-col gap-3">
          {entry?.items.map((item) => (
            <li key={item}>
              <p className="text-sm font-medium">{t(`whatsNew.item.${item}.title`)}</p>
              <p className="text-sm leading-relaxed text-muted-foreground">
                {t(`whatsNew.item.${item}.body`)}
              </p>
            </li>
          ))}
        </ul>
        <Button className="mt-2 rounded-xl" autoFocus onClick={close}>
          {t('whatsNew.close')}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
