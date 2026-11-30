import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import type { BrowserProfile } from '@leafbot/shared';
import { useEffect, useState } from 'react';

const OWN = 'own';
const NEW = 'new';

/**
 * Which browser a bot works in. A profile keeps its own sign-ins and site data, so two bots on one
 * profile sign in once for both, and one bot working for two accounts of a site keeps them apart in
 * two. A change is saved at once: the bot's open tabs close, and the next tab opens in the new
 * storage, so the page never keeps cookies of a browser it no longer belongs to.
 */
export function BrowserProfilePicker({ botId, current }: { botId: string; current: string | null }) {
  const t = useT();
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [value, setValue] = useState(current ?? OWN);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void api
      .browserProfiles()
      .then((all: BrowserProfile[]) => {
        if (live) setProfiles(all);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const choose = async (profileId: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await api.setBotBrowserProfile(botId, profileId);
      setValue(profileId ?? OWN);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      const made = await api.addBrowserProfile(trimmed);
      setProfiles((all) => [...all, made]);
      setName('');
      await choose(made.id);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  /** Empties the profile's sign-ins, keeping the profile and the bots on it. */
  const clear = async (profileId: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.clearBrowserProfile(profileId);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** Deletes the profile; its bots go back to a profile of their own. */
  const remove = async (profileId: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.removeBrowserProfile(profileId);
      setProfiles((all) => all.filter((p) => p.id !== profileId));
      if (value === profileId) setValue(OWN);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-2xl bg-secondary/60 px-4 py-3">
      <span className="block text-sm font-medium">{t('bot.browserProfile')}</span>
      <span className="block text-xs text-muted-foreground">{t('bot.browserProfileHint')}</span>
      <div className="flex gap-2">
        <Select
          value={value}
          disabled={busy}
          onValueChange={(v) => {
            if (v === NEW) return setValue(NEW);
            void choose(v === OWN ? null : v);
          }}
        >
          <SelectTrigger aria-label={t('bot.browserProfile')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={OWN}>{t('bot.browserProfileOwn')}</SelectItem>
            {profiles.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
            <SelectItem value={NEW}>{t('bot.browserProfileNew')}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {value === NEW && (
        <div className="flex gap-2">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={40}
            placeholder={t('bot.browserProfileName')}
            className="rounded-xl"
          />
          <Button type="button" onClick={() => void create()} disabled={busy || !name.trim()}>
            {t('bot.browserProfileCreate')}
          </Button>
        </div>
      )}
      {profiles.some((p) => p.id === value) && (
        <div className="flex gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void clear(value)}>
            {t('bot.browserProfileClear')}
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void remove(value)}>
            {t('bot.browserProfileDelete')}
          </Button>
        </div>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
