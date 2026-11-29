import { describe, expect, it } from 'vitest';
import { APP_ID, bundleIdOf, LOCAL_APP_ID, LOCAL_PRODUCT_NAME, localBuildArgs } from './local-build';

const DEV_ID =
  '  1) ABCDEF "Developer ID Application: Someone (TEAM123456)"\n     1 valid identities found\n';
const APPLE_DEV =
  '  1) ABCDEF "Apple Development: someone@example.com (XYZ)"\n     1 valid identities found\n';
const NONE = '     0 valid identities found\n';

const local = [`-c.appId=${LOCAL_APP_ID}`, `-c.productName=${LOCAL_PRODUCT_NAME}`];

describe('localBuildArgs', () => {
  it('keeps the released ID for a Mac build signed with a Developer ID from the keychain', () => {
    expect(localBuildArgs({ platform: 'darwin', env: {}, identities: () => DEV_ID })).toEqual([]);
  });

  it('keeps the released ID when the certificate comes in CSC_LINK, without asking the keychain', () => {
    const args = localBuildArgs({
      platform: 'darwin',
      env: { CSC_LINK: 'base64', CSC_IDENTITY_AUTO_DISCOVERY: 'true' },
      identities: () => {
        throw new Error('not asked');
      },
    });
    expect(args).toEqual([]);
  });

  it('gives an ad hoc signed Mac build its own ID and name', () => {
    expect(localBuildArgs({ platform: 'darwin', env: {}, identities: () => NONE })).toEqual(local);
    // A keychain that cannot be read (a sandboxed shell) finds nothing either.
    expect(localBuildArgs({ platform: 'darwin', env: {}, identities: () => '' })).toEqual(local);
  });

  it('counts only a Developer ID: a development certificate gives another signature too', () => {
    expect(localBuildArgs({ platform: 'darwin', env: {}, identities: () => APPLE_DEV })).toEqual(local);
  });

  it('gives its own ID when the keychain is not to be searched, even with a Developer ID in it', () => {
    const env = { CSC_IDENTITY_AUTO_DISCOVERY: 'false' };
    expect(localBuildArgs({ platform: 'darwin', env, identities: () => DEV_ID })).toEqual(local);
  });

  it('leaves other systems as they are', () => {
    for (const platform of ['win32', 'linux']) {
      expect(localBuildArgs({ platform, env: {}, identities: () => NONE })).toEqual([]);
    }
  });
});

describe('bundleIdOf', () => {
  it('reads the app ID from an XML Info.plist', () => {
    const plist = `<?xml version="1.0"?><plist><dict>
      <key>CFBundleExecutable</key><string>Leaf Bot Local</string>
      <key>CFBundleIdentifier</key>
      <string>${LOCAL_APP_ID}</string>
    </dict></plist>`;
    expect(bundleIdOf(plist)).toBe(LOCAL_APP_ID);
  });

  it('gives null without one', () => {
    expect(bundleIdOf('<plist><dict></dict></plist>')).toBeNull();
    expect(APP_ID).toBe('com.esmworks.leafbot');
  });
});
