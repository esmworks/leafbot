// Turns down a site's optional cookies when its notice asks: the button that refuses them, or that keeps only the
// necessary ones, is pressed once. A notice that offers no such button is left for the person; nothing is accepted for
// them. It runs where the page cannot see it (an extension's content script, or the server's own world in a page),
// for the first seconds of a page, when notices come.
(() => {
  if (globalThis.orbConsent) return;
  globalThis.orbConsent = true;

  // The buttons of the common notice makers that refuse the optional cookies.
  const KNOWN = [
    '#onetrust-reject-all-handler',
    '#CybotCookiebotDialogBodyButtonDecline',
    '#didomi-notice-disagree-button',
    '[data-testid="uc-deny-all-button"]',
    '.cky-btn-reject',
    '.cmplz-deny',
    '.osano-cm-denyAll',
    '.iubenda-cs-reject-btn',
    '.fc-cta-do-not-consent',
  ];
  // What a refusing button says, once lowercased and with its punctuation gone.
  const REFUSE = new RegExp('^(?:' + [
    // Turkish
    '(?:sadece|yalnızca|yalnizca) (?:zorunlu|gerekli)(?: olan)? (?:çerez(?:ler)?(?:i|e)?|cerez(?:ler)?(?:i|e)?)(?: (?:kabul ediyorum|kabul et|onayla|izin ver|kullan))?',
    '(?:sadece|yalnızca|yalnizca) (?:zorunlu|gerekli)(?: olanlar(?:ı|i)?)?(?: (?:kabul ediyorum|kabul et|onayla))?',
    '(?:zorunlu|gerekli) (?:olmayan(?:lar(?:ı|i))?|çerezler dışındakileri) reddet',
    '(?:tümünü|tumunu|hepsini|tüm çerezleri|tum cerezleri|çerezleri|cerezleri) reddet',
    'reddet(?:iyorum)?',
    'kabul etmiyorum',
    // English
    '(?:reject|decline|deny|refuse)(?: all)?(?: (?:optional|non essential|additional) cookies| cookies)?',
    '(?:i )?do not (?:accept|agree)',
    '(?:accept |allow |use )?(?:only )?(?:strictly )?(?:necessary|essential|required)(?: cookies)?(?: only)?',
    'continue without accepting',
    // German, French, Spanish, Italian, Dutch
    '(?:alle )?ablehnen',
    'nur (?:notwendige|essenzielle|erforderliche)(?: cookies)?(?: (?:akzeptieren|zulassen|erlauben))?',
    '(?:tout )?refuser(?: tout)?',
    'continuer sans accepter',
    'rechazar(?: todo| todas)?(?: las cookies)?',
    'rifiuta(?: tutto| tutti)?',
    '(?:alles )?weigeren',
  ].join('|') + ')$', 'u');
  // What a cookie notice says, so a "Reject" elsewhere on a page is never pressed.
  const COOKIE = /cookie|çerez|cerez/iu;
  // The names notice makers give their boxes.
  const NAMED = /cookie|consent|gdpr|kvkk|çerez|cerez|\bcmp\b/iu;
  const BUTTONS = 'button, [role="button"], input[type="button"], a';
  const LONG = 15000;

  const words = (e) => (e.innerText || e.value || e.getAttribute('aria-label') || '')
    .toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const shown = (e) => {
    const r = e.getBoundingClientRect();
    const s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
  };
  // The roots to search: the document and the open shadow roots in it, where some notices are drawn.
  const roots = () => {
    const found = [document];
    for (let i = 0; i < found.length && i < 40; i++) {
      for (const e of found[i].querySelectorAll('*')) if (e.shadowRoot) found.push(e.shadowRoot);
    }
    return found;
  };
  // Whether a button sits in a cookie notice: a box that lies over the page (fixed or sticky), a dialog, or one a
  // notice maker named, whose words speak of cookies. The page itself is never taken for one, so a form's "Reject" on
  // a page that links to its cookie policy is left alone.
  const PAGE = new Set(['BODY', 'HTML', 'MAIN', 'ARTICLE', 'FORM']);
  const notice = (e) => {
    const role = e.getAttribute && (e.getAttribute('role') || '');
    const s = getComputedStyle(e);
    return s.position === 'fixed' || s.position === 'sticky' || role === 'dialog' || role === 'alertdialog'
      || (e.getAttribute && e.getAttribute('aria-modal') === 'true') || NAMED.test(e.id || '') || NAMED.test(String(e.className || ''));
  };
  const inNotice = (button) => {
    let e = button.parentElement || (button.getRootNode && button.getRootNode().host) || null;
    for (let up = 0; e && up < 10; up++) {
      if (PAGE.has(e.tagName)) return false;
      if (e.nodeType === 1 && notice(e)) return COOKIE.test((e.innerText || '').slice(0, 4000));
      e = e.parentElement || (e.getRootNode && e.getRootNode().host) || null;
    }
    return false;
  };
  const refusal = () => {
    for (const root of roots()) {
      for (const selector of KNOWN) {
        const e = root.querySelector(selector);
        if (e && shown(e)) return e;
      }
      for (const e of root.querySelectorAll(BUTTONS)) {
        const said = words(e);
        if (said && said.length <= 80 && REFUSE.test(said) && shown(e) && inNotice(e)) return e;
      }
    }
    return null;
  };

  const started = Date.now();
  let pressed = false;
  let pending = 0;
  let watcher = null;
  const look = () => {
    pending = 0;
    if (pressed) return;
    if (Date.now() - started > LONG) {
      if (watcher) watcher.disconnect();
      return;
    }
    const e = refusal();
    if (e) {
      pressed = true;
      if (watcher) watcher.disconnect();
      e.click();
    }
  };
  const soon = () => { if (!pending && !pressed) pending = setTimeout(look, 250); };
  const begin = () => {
    look();
    if (pressed) return;
    watcher = new MutationObserver(soon);
    watcher.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    setTimeout(look, LONG + 50);
  };
  if (document.documentElement && document.body) begin();
  else document.addEventListener('DOMContentLoaded', begin, { once: true });
})();
