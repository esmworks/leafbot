/** Words only the phone app's apps screens use; the rest come from the web app's catalog. */
export const tr = {
  'apps.loadFailed': 'Uygulamalar yüklenemedi',
  'apps.catalogUnknown': 'Bu uygulama listede yok.',
  'discover.searchSkills': 'Beceri ara',
  // The phone adds a ready-made bot as it is; changing it first is on the computer.
  'discover.botsHint': 'Kendi becerileri ve rutinleriyle gelen botlar. Tek dokunuşla ekle.',
  'discover.managerNote':
    'Bu bot yönetici olarak eklenir: diğer botlarını listeleyip onlara iş verebilir, konuşmalarını okuyabilir, bot kurup değiştirebilir ve seni bekleyen kartları yalnız açıkça söylediğin şekilde cevaplayabilir. Bunlar olmadan eklemek istersen bilgisayarda önce özelleştir.',
};

export const en: Record<keyof typeof tr, string> = {
  'apps.loadFailed': 'The apps could not be loaded',
  'apps.catalogUnknown': 'This app is not in the list.',
  'discover.searchSkills': 'Search skills',
  'discover.botsHint': 'Bots that come with their own skills and routines. Add one in a tap.',
  'discover.managerNote':
    'This bot is added as a manager: it can list your other bots and give them work, read their conversations, set up and change bots, and answer cards waiting for you, only in the way you plainly said. To add it without that, customise it first on the computer.',
};
