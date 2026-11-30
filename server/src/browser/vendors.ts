/**
 * The bot checks a page may put in front of the bot, each named once: the markup that names it, and
 * the gesture its card takes. A vendor is known by something an ordinary page does not carry by
 * accident — the frame its card is drawn in, or an element of its own — so the code asks whose check
 * this is, rather than collecting the words a card may say in every language it may say them in.
 * Words are left for the one case that has no name to go by: a site that draws its own card.
 */
export interface Vendor {
  /** The vendor's name, as a person reading the code knows it. */
  name: string;
  /** The frame its card is drawn in, when the card is a frame. */
  frame?: string;
  /** An element the vendor puts on the page itself, when the card is not a frame. */
  card?: string;
  /** What passes a card of this vendor's. */
  gesture: 'tick-box' | 'hold' | 'puzzle';
}

export const VENDORS = {
  /** A box to tick, drawn small enough to sit in a form. */
  turnstile: {
    name: 'Cloudflare Turnstile',
    frame: 'iframe[src*="challenges.cloudflare.com"]',
    card: '.cf-turnstile',
    gesture: 'tick-box',
  },
  /** A card whose control fills while it is held. */
  datadome: { name: 'DataDome', frame: 'iframe[src*="captcha-delivery.com"]', gesture: 'hold' },
  /** A button that fills while it is held, drawn by the page's own script. */
  perimeterx: { name: 'PerimeterX', card: '#px-captcha', gesture: 'hold' },
  /** A whole document that is the challenge. */
  imperva: { name: 'Imperva', frame: 'iframe[src*="_Incapsula_Resource"]', gesture: 'hold' },
  /** A small box that runs a verification of its own. */
  akamai: {
    name: 'Akamai',
    card: '#sec-if-cpt-container, #sec-cpt-if, #sec-container',
    gesture: 'hold',
  },
  /** A picture to read and answer. */
  recaptcha: {
    name: 'reCAPTCHA',
    frame: 'iframe[src*="recaptcha"]',
    card: '.g-recaptcha',
    gesture: 'puzzle',
  },
  hcaptcha: { name: 'hCaptcha', frame: 'iframe[src*="hcaptcha.com"]', card: '.h-captcha', gesture: 'puzzle' },
  /** A picture to read and type back, in place of the page. */
  awsWaf: { name: 'AWS WAF', card: 'body > #captcha-container', gesture: 'puzzle' },
} as const satisfies Record<string, Vendor>;

/** The frames a vendored card is drawn in, by the address a frame keeps even out of the document. */
export const FRAME_VENDORS: readonly { source: string; vendor: Vendor }[] = [
  { source: 'challenges.cloudflare.com', vendor: VENDORS.turnstile },
  { source: 'captcha-delivery.com', vendor: VENDORS.datadome },
  { source: '_Incapsula_Resource', vendor: VENDORS.imperva },
];

/** The elements a held card is pressed at: the control itself, or the frame it is drawn in. */
export const HOLD_AT: readonly string[] = [
  VENDORS.perimeterx.card,
  VENDORS.datadome.frame,
  VENDORS.imperva.frame,
  '#sec-container',
];

/** Where a pictured challenge is cut out and given to the bot to read. */
export const PUZZLE_AT: readonly string[] = [
  VENDORS.awsWaf.card,
  '#captcha-container',
  VENDORS.perimeterx.card,
  VENDORS.datadome.frame,
  VENDORS.imperva.frame,
  'iframe[src*="bframe"]',
  'iframe[src*="frame=challenge"]',
  '#sec-container',
];
