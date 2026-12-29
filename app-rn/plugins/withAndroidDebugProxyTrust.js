const fs = require('node:fs');
const path = require('node:path');

const { withAndroidManifest, withDangerousMod } = require('@expo/config-plugins');

const PROXY_CA_PATH_ENV = 'BINU_DEBUG_PROXY_CA_PATH';
const BUNDLED_PROXY_CA_RESOURCE = 'binu_debug_proxy_ca';

function createNetworkSecurityConfig(includeBundledProxyCa, allowDevServer = false, localDrm = '') {
  const bundledProxyCa = includeBundledProxyCa
    ? `\n      <certificates src="@raw/${BUNDLED_PROXY_CA_RESOURCE}" />`
    : '';

  return `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
${
  allowDevServer
    ? `  <domain-config cleartextTrafficPermitted="true">
    <domain>localhost</domain>
    <domain>127.0.0.1</domain>
    <domain>10.0.2.2</domain>
  </domain-config>
`
    : localDrm
      ? `  <domain-config cleartextTrafficPermitted="true">
    <domain>${localDrm}</domain>
  </domain-config>
`
      : ''
}\
  <debug-overrides>
    <trust-anchors>
      <certificates src="system" />
      <certificates src="user" />${bundledProxyCa}
    </trust-anchors>
  </debug-overrides>
</network-security-config>
`;
}

function withAndroidDebugProxyTrust(config) {
  // Only the explicitly configured loopback viewer may use HTTP in release.
  // Production HTTPS does not add a cleartext exception or trust proxy CAs.
  const drmUrl = new URL(config.extra?.drmBaseUrl ?? 'http://127.0.0.1:18080');
  const localDrm =
    drmUrl.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(drmUrl.hostname)
      ? drmUrl.hostname
      : '';
  config = withAndroidManifest(config, (config) => {
    const application = config.modResults.manifest.application?.[0];
    if (!application) {
      throw new Error('Could not find the Android <application> element.');
    }

    application.$['android:networkSecurityConfig'] = '@xml/network_security_config';
    return config;
  });

  return withDangerousMod(config, [
    'android',
    async (config) => {
      const configuredProxyCaPath = process.env[PROXY_CA_PATH_ENV];
      const proxyCaPath = configuredProxyCaPath
        ? path.resolve(config.modRequest.projectRoot, configuredProxyCaPath)
        : undefined;
      const resourceDirectory = path.join(
        config.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'res',
        'xml',
      );
      const rawResourceDirectory = path.join(
        config.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'res',
        'raw',
      );
      const bundledProxyCaPath = path.join(
        rawResourceDirectory,
        `${BUNDLED_PROXY_CA_RESOURCE}.cer`,
      );

      await fs.promises.mkdir(resourceDirectory, { recursive: true });
      await fs.promises.mkdir(rawResourceDirectory, { recursive: true });

      if (proxyCaPath) {
        await fs.promises.copyFile(proxyCaPath, bundledProxyCaPath);
      } else {
        await fs.promises.rm(bundledProxyCaPath, { force: true });
      }

      await fs.promises.writeFile(
        path.join(resourceDirectory, 'network_security_config.xml'),
        createNetworkSecurityConfig(Boolean(proxyCaPath), false, localDrm),
        'utf8',
      );
      // Metro uses HTTP on loopback; a network security config supersedes
      // usesCleartextTraffic. Permit it only in the debug resource overlay.
      const debugResourceDirectory = path.join(
        config.modRequest.platformProjectRoot,
        'app',
        'src',
        'debug',
        'res',
        'xml',
      );
      await fs.promises.mkdir(debugResourceDirectory, { recursive: true });
      await fs.promises.writeFile(
        path.join(debugResourceDirectory, 'network_security_config.xml'),
        createNetworkSecurityConfig(Boolean(proxyCaPath), true),
        'utf8',
      );
      return config;
    },
  ]);
}

module.exports = withAndroidDebugProxyTrust;
