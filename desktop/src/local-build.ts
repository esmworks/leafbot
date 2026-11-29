// What a macOS build is packaged as when it will not be signed with the Developer ID.
//
// macOS keeps Screen Recording, Accessibility and Input Monitoring for an app ID together with the
// signature of the copy that was allowed. A build without the Developer ID is signed ad hoc, and an
// ad hoc signature is pinned to that one build. When such a build carried the released app's ID,
// allowing it moved the permissions over to it: the installed app then showed "Allow" again while
// its switch in System Settings stayed on. So these builds get an ID and a name of their own, and
// show as a separate row in System Settings.
//
// No imports: dist.mjs runs this file with Node's own type stripping, before anything is built.

/** The released app's ID, as in electron-builder.yml. */
export const APP_ID = 'com.esmworks.leafbot';
/** The ID and name of a build that is not signed with the Developer ID. */
export const LOCAL_APP_ID = 'com.esmworks.leafbot.local';
export const LOCAL_PRODUCT_NAME = 'Leaf Bot Local';

export interface SigningContext {
  platform: string;
  env: Record<string, string | undefined>;
  /** The output of `security find-identity -v -p codesigning`; empty when it cannot be read. */
  identities: () => string;
}

/**
 * Whether electron-builder will sign this macOS build with a Developer ID: a certificate given in
 * CSC_LINK, or one it finds in the keychain unless CSC_IDENTITY_AUTO_DISCOVERY is false. Without
 * either it signs ad hoc.
 */
export function signsWithDeveloperId({ env, identities }: SigningContext): boolean {
  if (env.CSC_LINK) return true;
  if (env.CSC_IDENTITY_AUTO_DISCOVERY === 'false') return false;
  return identities().includes('"Developer ID Application:');
}

/** The electron-builder options that give a build without the Developer ID its own ID and name. */
export function localBuildArgs(ctx: SigningContext): string[] {
  if (ctx.platform !== 'darwin' || signsWithDeveloperId(ctx)) return [];
  return [`-c.appId=${LOCAL_APP_ID}`, `-c.productName=${LOCAL_PRODUCT_NAME}`];
}

/** The app ID in a bundle's Info.plist (the XML form electron-builder writes), or null. */
export function bundleIdOf(infoPlist: string): string | null {
  const m = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/.exec(infoPlist);
  return m?.[1]?.trim() || null;
}
