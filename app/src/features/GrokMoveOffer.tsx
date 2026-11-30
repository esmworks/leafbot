import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRightLeft } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import { useSession, useSettings } from '@/lib/queries';
import { useUi } from '@/lib/store';

/**
 * Once per person, after the first-run questions: the way to bring their bots over from Grok Bot.
 * Only those who may import see it. On the owner's own computer it waits for the Grok Bot app to
 * be there, so someone who never used it is not asked. Any answer closes it for good; the steps
 * stay under Settings → Import.
 */
export function GrokMoveOffer() {
  const t = useT();
  const qc = useQueryClient();
  const offer = useGrokMoveOffer();
  const openSettings = useUi((s) => s.openSettings);
  const [closed, setClosed] = useState(false);
  const seen = useMutation({
    mutationFn: () => api.updateSettings({ grokMoveOffered: true }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['settings'] }),
  });
  const done = (start: boolean) => {
    setClosed(true);
    seen.mutate();
    if (start) openSettings('import');
  };
  return (
    <Dialog open={offer.shown && !closed} onOpenChange={(open) => !open && done(false)}>
      <DialogContent className="rounded-2xl sm:max-w-sm">
        <DialogHeader className="items-center text-center sm:text-center">
          <ArrowRightLeft className="mb-2 size-8 text-muted-foreground" aria-hidden />
          <DialogTitle>{t('grokMove.offer.title')}</DialogTitle>
          <DialogDescription>{t('grokMove.offer.body')}</DialogDescription>
        </DialogHeader>
        <div className="mt-2 flex flex-col gap-2">
          <Button className="rounded-xl" autoFocus onClick={() => done(true)}>
            {t('grokMove.offer.start')}
          </Button>
          <Button variant="ghost" className="rounded-xl" onClick={() => done(false)}>
            {t('grokMove.offer.notNow')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Whether the offer to move bots over stands on the screen (`shown`), and whether that is known yet
 * (`settled`). Other first-run windows wait while it is unknown or shown, so two never stack. The
 * flag alone does not tell: it stays unset for everyone the offer is never shown to.
 */
export function useGrokMoveOffer(): { shown: boolean; settled: boolean } {
  const settings = useSettings();
  const session = useSession();
  const role = session.data?.user?.role;
  // An older server sends no flag; the offer is then never shown.
  const due = settings.data?.grokMoveOffered === false && (role === 'owner' || role === 'admin');
  const look = useQuery({
    queryKey: ['grok-look'],
    queryFn: api.grokLook,
    enabled: due && role === 'owner',
    retry: false,
    staleTime: 60_000,
  });
  const fits =
    role === 'admin' ||
    look.isError ||
    (!!look.data && (!look.data.onComputer || look.data.appBots !== null));
  const settled =
    !settings.isPending && !session.isPending && (!due || role === 'admin' || look.isError || !!look.data);
  return { shown: due && fits, settled };
}
