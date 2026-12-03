/**
 * The address the phone shows a saved app's icon (SVG markup the server checked) from. It is base64
 * rather than the percent-encoded address the computer uses: expo-image on Android reads everything
 * after the comma of a `data:` address as base64, so a percent-encoded icon would draw nothing there.
 */
export function appIconUri(icon: string): string {
  let bin = '';
  for (const b of new TextEncoder().encode(icon)) bin += String.fromCharCode(b);
  return `data:image/svg+xml;base64,${btoa(bin)}`;
}
