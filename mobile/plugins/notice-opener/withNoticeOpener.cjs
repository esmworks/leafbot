// Adds the notification service extension that opens notices sealed for this phone (see
// NotificationService.swift) to the iOS project `expo prebuild` makes, and tells EAS to sign it.
// It shares the app group the widgets already use, where the app leaves the keys.
const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod, withXcodeProject } = require('expo/config-plugins');

const NAME = 'LeafBotNotices';
const SOURCES = ['NotificationService.swift', 'NoticeSeal.swift'];

const plistEscape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function infoPlist({ group, version, build }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>$(DEVELOPMENT_LANGUAGE)</string>
  <key>CFBundleDisplayName</key>
  <string>${NAME}</string>
  <key>CFBundleExecutable</key>
  <string>$(EXECUTABLE_NAME)</string>
  <key>CFBundleIdentifier</key>
  <string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>$(PRODUCT_NAME)</string>
  <key>CFBundlePackageType</key>
  <string>XPC!</string>
  <key>CFBundleShortVersionString</key>
  <string>${plistEscape(version)}</string>
  <key>CFBundleVersion</key>
  <string>${plistEscape(build)}</string>
  <key>LeafBotAppGroup</key>
  <string>${plistEscape(group)}</string>
  <key>NSExtension</key>
  <dict>
    <key>NSExtensionPointIdentifier</key>
    <string>com.apple.usernotifications.service</string>
    <key>NSExtensionPrincipalClass</key>
    <string>$(PRODUCT_MODULE_NAME).NotificationService</string>
  </dict>
</dict>
</plist>
`;
}

function entitlements(group) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.application-groups</key>
  <array>
    <string>${plistEscape(group)}</string>
  </array>
</dict>
</plist>
`;
}

/** Writes the extension's sources, Info.plist and entitlements next to the app's own. */
const withFiles = (config, props) =>
  withDangerousMod(config, [
    'ios',
    (config) => {
      const dir = path.join(config.modRequest.platformProjectRoot, NAME);
      fs.mkdirSync(dir, { recursive: true });
      for (const file of SOURCES) fs.copyFileSync(path.join(__dirname, file), path.join(dir, file));
      fs.writeFileSync(path.join(dir, `${NAME}-Info.plist`), infoPlist(props));
      fs.writeFileSync(path.join(dir, `${NAME}.entitlements`), entitlements(props.group));
      return config;
    },
  ]);

/** Adds the extension as a target the app embeds, built and signed with the app. */
const withTarget = (config, props) =>
  withXcodeProject(config, (config) => {
    const project = config.modResults;
    if (project.pbxTargetByName(NAME)) return config;
    const objects = project.hash.project.objects;
    // The project `expo prebuild` makes may lack these sections, which adding a target needs.
    objects.PBXTargetDependency ??= {};
    objects.PBXContainerItemProxy ??= {};

    const group = project.addPbxGroup([...SOURCES, `${NAME}-Info.plist`, `${NAME}.entitlements`], NAME, NAME);
    const main = project.getFirstProject().firstProject.mainGroup;
    project.addToPbxGroup(group.uuid, main);

    const target = project.addTarget(NAME, 'app_extension', NAME, props.bundleIdentifier);
    project.addBuildPhase(SOURCES, 'PBXSourcesBuildPhase', 'Sources', target.uuid);
    project.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', target.uuid);
    project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid);

    const configs = project.pbxXCBuildConfigurationSection();
    for (const key of Object.keys(configs)) {
      const settings = configs[key].buildSettings;
      if (!settings || settings.PRODUCT_NAME !== `"${NAME}"`) continue;
      Object.assign(settings, {
        CODE_SIGN_ENTITLEMENTS: `${NAME}/${NAME}.entitlements`,
        CODE_SIGN_STYLE: 'Automatic',
        INFOPLIST_FILE: `${NAME}/${NAME}-Info.plist`,
        IPHONEOS_DEPLOYMENT_TARGET: props.deploymentTarget,
        PRODUCT_BUNDLE_IDENTIFIER: `"${props.bundleIdentifier}"`,
        SWIFT_VERSION: '5.0',
        TARGETED_DEVICE_FAMILY: '"1,2"',
        APPLICATION_EXTENSION_API_ONLY: 'YES',
        MARKETING_VERSION: `"${props.version}"`,
        CURRENT_PROJECT_VERSION: `"${props.build}"`,
        ...(props.teamId ? { DEVELOPMENT_TEAM: props.teamId } : {}),
      });
    }
    return config;
  });

/** EAS makes a provisioning profile for each extension it is told of. */
function withEas(config, props) {
  const ios = config.extra?.eas?.build?.experimental?.ios ?? {};
  const extensions = (ios.appExtensions ?? []).filter((e) => e.targetName !== NAME);
  extensions.push({
    targetName: NAME,
    bundleIdentifier: props.bundleIdentifier,
    entitlements: { 'com.apple.security.application-groups': [props.group] },
  });
  config.extra = {
    ...config.extra,
    eas: {
      ...config.extra?.eas,
      build: {
        ...config.extra?.eas?.build,
        experimental: {
          ...config.extra?.eas?.build?.experimental,
          ios: { ...ios, appExtensions: extensions },
        },
      },
    },
  };
  return config;
}

module.exports = function withNoticeOpener(config, options = {}) {
  const appId = config.ios?.bundleIdentifier;
  if (!appId) throw new Error('withNoticeOpener: ios.bundleIdentifier is needed');
  const props = {
    group: options.groupIdentifier ?? `group.${appId}`,
    bundleIdentifier: `${appId}.${NAME}`,
    deploymentTarget: config.ios?.deploymentTarget ?? '16.4',
    // The extension's version is the app's: App Store Connect wants them the same.
    version: config.ios?.version ?? config.version ?? '1.0',
    build: config.ios?.buildNumber ?? '1',
    teamId: config.ios?.appleTeamId,
  };
  config = withEas(config, props);
  config = withFiles(config, props);
  return withTarget(config, props);
};
