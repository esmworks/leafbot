import type { PinChangedError } from '@leafbot/client/tunnel';
import { Loader2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useT } from '@/i18n';

/**
 * A server shows another key than the one this browser saw for it first, so nothing was opened. The
 * person compares the two fingerprints and either trusts the new one or leaves.
 */
export function IdentityChanged({
  name,
  change,
  onTrust,
  onCancel,
}: {
  name: string;
  change: PinChangedError;
  onTrust: () => Promise<void>;
  onCancel: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onCancel()}>
      <DialogContent className="flex flex-col gap-4 rounded-3xl sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('bots.identity.title')}</DialogTitle>
          <DialogDescription>{t('bots.identity.lead', { name })}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          <Fingerprint label={t('bots.identity.before')} value={change.oldFingerprint} />
          <Fingerprint label={t('bots.identity.now')} value={change.newFingerprint} />
          <p className="text-sm text-muted-foreground">{t('bots.identity.why', { name })}</p>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" className="rounded-full" disabled={busy} onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button
            className="rounded-full"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onTrust().finally(() => setBusy(false));
            }}
          >
            {busy && <Loader2 className="size-4 animate-spin" />}
            {t('bots.identity.trust')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Fingerprint({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-1">
      <div className="text-xs text-muted-foreground">{label}</div>
      <code className="block break-all rounded-lg bg-muted px-3 py-2 text-sm">{value}</code>
    </div>
  );
}
