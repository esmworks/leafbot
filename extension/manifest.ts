/**
 * The extension's manifest, written into the build by `vite.config.ts`.
 *
 * - `key` is the public half of the extension's key: it fixes the id, so the server can let
 *   exactly this extension's pages in (`CHROME_EXTENSION_ID` in `shared/src/chrome.ts`). A test
 *   checks that the two agree. It is the Chrome Web Store item's public key, so a build loaded
 *   unpacked has the same id as the one installed from the store. The store refuses a new item
 *   whose manifest has a `key`, but takes it in updates when it matches.
 * - At install only the Leaf Bot account's host is reachable (`host_permissions`): the panel signs
 *   in there and asks it for tickets; servers are reached through the tunnel, never by address.
 *   Each site a bot may read is asked for one at a time with Chrome's own prompt
 *   (`optional_host_permissions`).
 * - `tabs` lists the address and title of the open tabs for the bots; `scripting` reads the text
 *   of a page the person allowed.
 */
export const EXTENSION_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA08H3Vk75Fgl3YnMe2oxDjIKLvg2+0U/NkU3f35GWfPM6N6urCIiT7OXNigcqrGMtDLc/Ji16xRFIoaGgS8COAX66973LZFbPp49JlhEvxDUs4XML4hx3YBaJUd2ywQPNFM8ljiEuFzbv3N7lRh815HTnhD6ReeMMSHsM9J93hRE40a+f5Rpt8bLDa3kZzTjlrNmi4koEo4z5ViSHcUkwqTzdvP7eyARKDz2DrrNeLmSNB/Cn57M1WiagUAk1/tnYIffcz2QFdBLuzvCzLuXfk1ZTLvh04ZVsoetpoxj2GPQdh7WuAcsxgsNikqcHGhr5yqhK6kfC7Hc3T5e1FRB6zwIDAQAB';

export function manifest(version: string) {
  return {
    manifest_version: 3,
    name: '__MSG_name__',
    description: '__MSG_description__',
    default_locale: 'en',
    version,
    minimum_chrome_version: '116',
    key: EXTENSION_KEY,
    icons: {
      16: 'icons/icon-16.png',
      32: 'icons/icon-32.png',
      48: 'icons/icon-48.png',
      128: 'icons/icon-128.png',
    },
    action: {
      default_title: '__MSG_open__',
      default_icon: { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png' },
    },
    side_panel: { default_path: 'sidepanel.html' },
    background: { service_worker: 'background.js', type: 'module' },
    permissions: ['sidePanel', 'storage', 'tabs', 'scripting'],
    host_permissions: ['https://api.leafbot.app/*'],
    optional_host_permissions: ['http://*/*', 'https://*/*'],
  };
}
