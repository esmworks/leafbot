import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { AppMascot } from '@/components/AppMascot';
import { NetworkIcon } from '@/components/NetworkIcon';
import { useT } from '@/i18n';
import { useSettings } from '@/lib/queries';
import { useGrokMoveOffer } from './GrokMoveOffer';
import { dayOf, keepShareAsk, NETWORKS, noteDay, readShareAsk, shareAskDue, shareUrl } from '@/lib/shareAsk';

/** How long after the app opens the card comes in, so it does not land on a screen still loading. */
const SETTLE_MS = 4000;

/**
 * A small card at the top right asking someone who keeps coming back to the app to tell others
 * about it in a post, with a button per network that opens a ready post in the browser. It shows
 * once on this device (see `shareAsk.ts` for when), and waits while the first-run offer to bring
 * bots over is still open, so two asks never stand on the screen together.
 */
export function ShareAsk() {
  const t = useT();
  const settings = useSettings();
  const [due, setDue] = useState(false);
  // Only an offer that is on the screen (or not decided yet) is in the way: most people never get it.
  const offer = useGrokMoveOffer();
  const offerOpen = !offer.settled || offer.shown;

  useEffect(() => {
    const state = noteDay(readShareAsk(), dayOf(new Date()));
    keepShareAsk(state);
    if (!shareAskDue(state)) return;
    const timer = setTimeout(() => setDue(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, []);

  const putAway = () => {
    setDue(false);
    keepShareAsk({ ...readShareAsk(), done: true });
  };

  const text = t('shareAsk.post');
  return (
    <AnimatePresence>
      {due && settings.isSuccess && !offerOpen && (
        <motion.section
          role="dialog"
          aria-labelledby="share-ask-title"
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.18 }}
          className="fixed end-4 top-14 z-40 w-[22rem] max-w-[calc(100vw-2rem)] rounded-2xl border bg-popover p-4 text-popover-foreground shadow-lg"
        >
          <button
            type="button"
            onClick={putAway}
            aria-label={t('actionCard.close')}
            title={t('actionCard.close')}
            className="absolute end-2 top-2 flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="size-4" />
          </button>
          <div className="flex gap-3 pe-6">
            <div className="size-12 shrink-0">
              <AppMascot />
            </div>
            <div className="min-w-0">
              <h2 id="share-ask-title" className="text-sm font-semibold">
                {t('shareAsk.title')}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">{t('shareAsk.body')}</p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap justify-end gap-1">
            {NETWORKS.map(({ id, name }) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  window.open(shareUrl(id, text), '_blank', 'noopener,noreferrer');
                  putAway();
                }}
                aria-label={t('shareAsk.on', { network: name })}
                title={t('shareAsk.on', { network: name })}
                className="flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <NetworkIcon network={id} className="size-[18px]" />
              </button>
            ))}
          </div>
        </motion.section>
      )}
    </AnimatePresence>
  );
}
