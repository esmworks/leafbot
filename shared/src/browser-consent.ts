/**
 * A cookie notice drawn over a page is closed by the browser, not by the bot: it is in the way of
 * the page under it, the person watching sees it stay, and a step spent on it is spent on every
 * site. The banner is refused, never accepted: only the cookies a site needs work without asking.
 *
 * The script below is the whole of it, run in the page by the server and by the desktop app's
 * browser alike. It looks for one visible reject control of a consent platform (a selector) or a
 * control whose whole label refuses optional cookies in a language we know, inside something that
 * is a box over the page (a dialog, a fixed or sticky layer, a consent container) and whose text
 * says "cookie". A bare "consent" is not enough: sign-in and terms boxes say that too. It looks
 * into open shadow roots, where some platforms build the box. It clicks once and stops; without a
 * reject control the box stays for the bot to work with.
 *
 * It keeps out of the way of a field that is being filled (a password or a one-time code) so a
 * click cannot take the focus from it, and gives up after [WATCH_MS].
 */

/** How long the script keeps looking for a box; a box that comes later than this is the bot's. */
export const WATCH_MS = 15_000;

/** Controls of consent platforms, which are refused by their own id or class. */
export const REJECT_SELECTORS: readonly string[] = [
  '#onetrust-reject-all-handler',
  '#CybotCookiebotDialogBodyButtonDecline',
  '#didomi-notice-disagree-button',
  '.cky-btn-reject',
  '.cmplz-btn.cmplz-deny',
  '.osano-cm-denyAll',
  '.iubenda-cs-reject-btn',
  '[data-testid="uc-deny-all-button"]',
  '[data-testid="reject-all-button"]',
  '#axeptio_btn_dismiss',
  '.fc-cta-do-not-consent',
];

/** What a reject control reads as, in the languages likely to be met; the whole label must match. */
const REJECT_LABELS: readonly string[] = [
  '(?:reject|decline|deny|refuse|disagree)(?: all)?(?: (?:optional |non essential |additional )?cookies)?',
  '(?:i )?do not (?:accept|agree)',
  '(?:use |allow |accept )?(?:strictly )?(?:necessary|essential|required) (?:cookies )?only',
  '(?:use |allow |accept )?only (?:strictly )?(?:necessary|essential|required)(?: cookies)?',
  'continue without (?:accepting|agreeing|consent)',
  '(?:alle )?(?:cookies )?ablehnen',
  'nur (?:notwendige|essenzielle|erforderliche)(?: cookies)?(?: (?:akzeptieren|zulassen|erlauben|verwenden))?',
  '(?:tout )?refuser(?: tout)?',
  'continuer sans accepter',
  'rechazar(?: todo| todas)?(?: las cookies)?',
  'rifiuta(?: tutto| tutti)?',
  'odrzuć(?: wszystkie)?',
  '(?:alles )?weigeren',
  'rejeitar(?: tudo| todos)?',
  // Turkish: the dotless i is written both ways across sites, so both are taken.
  '(?:tüm|tum)(?:ünü|unu)? reddet',
  '(?:tüm|tum)(?:ünü|unu)? kabul etme',
  '(?:yalnızca|yalnizca|sadece) (?:gerekli|zorunlu)(?: çerezler)?(?:i)?',
  '(?:reddet|kabul etme)',
  '(?:sadece|yalnızca) (?:zorunlu|gerekli) çerezler',
];

/** The whole label of a reject control. */
export const REJECT_LABEL = new RegExp(`^(?:${REJECT_LABELS.join('|')})$`, 'iu');

/** The word that has to be in the container of the control before it counts as a cookie box. */
export const COOKIE_TEXT = /cookie|ciasteczk|çerez/iu;

/** Id and class names of a consent container. */
export const CONSENT_NAME = /cookie|consent|gdpr|cmp|çerez/iu;

/** A label as the page script reads it: lowercased, letters and digits only. */
export function labelText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Whether a control's whole label refuses cookies. */
export function isRejectLabel(raw: string): boolean {
  const text = labelText(raw);
  return text.length > 0 && text.length <= 60 && REJECT_LABEL.test(text);
}

/** Whether the script runs on this address at all. */
export function mayRefuse(url: string): boolean {
  return url.startsWith('https://') || url.startsWith('http://');
}

/**
 * Run in the page by the server and by the desktop app's browser: refuse one cookie box, once.
 * Written as text for `page.evaluate` and `webContents.executeJavaScript` alike.
 */
export const CONSENT_SCRIPT = String.raw`(() => {
  if (globalThis.__leafbotConsent) return;
  globalThis.__leafbotConsent = true;
  const selectors = ${JSON.stringify(REJECT_SELECTORS)};
  const rejectLabel = new RegExp(${JSON.stringify(REJECT_LABEL.source)}, 'iu');
  const cookieText = new RegExp(${JSON.stringify(COOKIE_TEXT.source)}, 'iu');
  const consentName = new RegExp(${JSON.stringify(CONSENT_NAME.source)}, 'iu');
  const candidates = 'button, [role=button], input[type=button], input[type=submit], a';
  let done = false;
  let pending = 0;
  const watched = new WeakSet();

  // Every document and open shadow root, so a box built from web components is found too.
  const roots = () => {
    const found = [document];
    for (let index = 0; index < found.length && index < 50; index++) {
      for (const element of found[index].querySelectorAll('*')) if (element.shadowRoot) found.push(element.shadowRoot);
    }
    return found;
  };
  const visible = (element) => {
    if (element.getClientRects().length === 0 || element.disabled) return false;
    const style = getComputedStyle(element);
    return style.visibility !== 'hidden' && style.display !== 'none';
  };
  const label = (element) =>
    (element.getAttribute('aria-label') || element.innerText || element.value || '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  const safeLink = (element) => {
    if (element.tagName !== 'A') return true;
    const href = element.getAttribute('href');
    return !href || href.startsWith('#') || href.startsWith('javascript:');
  };
  // A field is being filled, so a click on a box would take its focus away: wait.
  const filling = () => {
    const element = document.activeElement;
    if (!element || element === document.body) return false;
    if (element.tagName !== 'INPUT' && element.tagName !== 'TEXTAREA') return false;
    const type = (element.getAttribute('type') || '').toLowerCase();
    if (type === 'password') return true;
    const auto = (element.getAttribute('autocomplete') || '').toLowerCase();
    if (/one-time-code|cc-(?:number|exp|csc|name)|(?:current|new)-password/.test(auto)) return true;
    return /(?:\bpass)?code\b/.test(label(element) + ' ' + (element.getAttribute('name') || ''));
  };
  const deepText = (node, depth) => {
    let content = node.nodeType === Node.ELEMENT_NODE ? node.innerText || '' : '';
    if (node.nodeType !== Node.ELEMENT_NODE)
      for (const child of node.children)
        if (child.tagName !== 'STYLE' && child.tagName !== 'SCRIPT') content += ' ' + (child.innerText || '');
    if (depth >= 5) return content;
    if (node.shadowRoot) content += ' ' + deepText(node.shadowRoot, depth + 1);
    for (const element of node.querySelectorAll('*')) {
      if (content.length >= 5000) break;
      if (element.shadowRoot) content += ' ' + deepText(element.shadowRoot, depth + 1);
    }
    return content;
  };
  // A dialog, a fixed or sticky layer, or a container named for consent, in a tree that says
  // "cookie": the control is part of a box over the page, not of the page itself.
  const inBanner = (element) => {
    let text = false;
    let container = false;
    let node = element;
    for (let depth = 0; node && node !== document.body && node !== document.documentElement && depth < 15; depth++) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (!text) {
          const content = deepText(node, 0);
          if (content.length < 5000 && cookieText.test(content)) text = true;
        }
        const role = node.getAttribute('role');
        const position = getComputedStyle(node).position;
        if (
          node.tagName === 'DIALOG' ||
          role === 'dialog' ||
          role === 'alertdialog' ||
          node.getAttribute('aria-modal') === 'true' ||
          position === 'fixed' ||
          position === 'sticky' ||
          consentName.test(node.id) ||
          consentName.test(node.getAttribute('class') || '')
        )
          container = true;
        if (text && container) return true;
      }
      node = node.parentElement || node.getRootNode().host;
    }
    return false;
  };
  const find = (all) => {
    for (const root of all) {
      for (const selector of selectors) {
        const element = root.querySelector(selector);
        if (element && visible(element)) return element;
      }
    }
    for (const root of all) {
      for (const element of root.querySelectorAll(candidates)) {
        const text = label(element);
        if (text.length > 0 && text.length <= 60 && rejectLabel.test(text) && safeLink(element) && visible(element) && inBanner(element))
          return element;
      }
    }
    return null;
  };
  const stop = () => {
    done = true;
    globalThis.__leafbotConsent = 'stopped';
    clearTimeout(pending);
    observer.disconnect();
  };
  globalThis.__leafbotConsentStop = stop;
  const observer = new MutationObserver(() => {
    if (!done && !pending) pending = setTimeout(scan, 250);
  });
  const options = {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'open'],
  };
  const watch = (all) => {
    for (const root of all) {
      if (watched.has(root)) continue;
      watched.add(root);
      observer.observe(root === document ? document.documentElement : root, options);
    }
  };
  function scan() {
    pending = 0;
    if (done) return;
    const all = roots();
    watch(all);
    const target = find(all);
    if (!target) return;
    // A box found while a field is being filled waits for the field to be left; nothing on the
    // page has to change for that, so the look repeats by itself.
    if (filling()) {
      pending = setTimeout(scan, 400);
      return;
    }
    stop();
    target.click();
  }
  setTimeout(stop, ${WATCH_MS});
  scan();
})();`;

/** Stops the script of the page's current run; a person who took the browser keeps its box. */
export const CONSENT_STOP = 'globalThis.__leafbotConsentStop?.()';
