/** The most an app's icon may hold, as SVG markup. */
export const APP_ICON_MAX = 16_000;

/** Why an icon a bot drew was not taken; each names what the bot has to change. */
export type AppIconProblem = 'notSvg' | 'tooLarge' | 'noViewBox' | 'script' | 'outside';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * An app's icon as a bot drew it: SVG markup with an svg root. It is shown only as an image (an
 * `<img>` of a `data:` address), where scripts, links and outside files do nothing; the check keeps
 * out what would not draw there, so the bot hears why and draws it again instead of the person
 * seeing an empty tile. An svg element without the namespace an image needs gets it.
 */
export function appIcon(raw: string): { icon: string } | { problem: AppIconProblem } {
  const svg = raw
    .trim()
    .replace(/^<\?xml[^>]*\?>\s*/i, '')
    .replace(/^<!--[\s\S]*?-->\s*/, '');
  if (svg.length > APP_ICON_MAX) return { problem: 'tooLarge' };
  const root = /^<svg\b[^>]*>/i.exec(svg)?.[0];
  if (!root || !/<\/svg>$/i.test(svg)) return { problem: 'notSvg' };
  if (!/\bviewBox\s*=/i.test(root)) return { problem: 'noViewBox' };
  if (/<script\b|<foreignObject\b|\son[a-z]+\s*=/i.test(svg)) return { problem: 'script' };
  // An image loads nothing from elsewhere: a picture or font from outside would be missing.
  if (/\b(?:xlink:)?href\s*=\s*["']?\s*(?:https?:|\/\/)|url\(\s*["']?\s*(?:https?:|\/\/)|@import/i.test(svg))
    return { problem: 'outside' };
  if (/\bxmlns\s*=/i.test(root)) return { icon: svg };
  return { icon: svg.replace(/^<svg\b/i, `<svg xmlns="${SVG_NS}"`) };
}

/** The address an `<img>` shows an icon from. */
export const appIconSrc = (icon: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(icon)}`;
