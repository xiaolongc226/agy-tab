#!/usr/bin/env node
/**
 * Uninstalls the AgyTab Chrome Native Messaging Host manifests and wrapper script.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOST_NAME = 'com.agytab.bridge';
const home = os.homedir();
const appSupport = path.join(home, 'Library', 'Application Support');

const dirs =
  process.platform === 'darwin'
    ? [
        path.join(appSupport, 'Google', 'Chrome', 'NativeMessagingHosts'),
        path.join(appSupport, 'Google', 'Chrome Beta', 'NativeMessagingHosts'),
        path.join(appSupport, 'Google', 'Chrome Canary', 'NativeMessagingHosts'),
        path.join(appSupport, 'Arc', 'User Data', 'NativeMessagingHosts'),
        path.join(appSupport, 'BraveSoftware', 'Brave-Browser', 'NativeMessagingHosts'),
        path.join(appSupport, 'Microsoft Edge', 'NativeMessagingHosts'),
      ]
    : [
        path.join(home, '.config', 'google-chrome', 'NativeMessagingHosts'),
        path.join(home, '.config', 'chromium', 'NativeMessagingHosts'),
      ];

for (const dir of dirs) {
  const file = path.join(dir, `${HOST_NAME}.json`);
  try {
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
      console.log(`Removed: ${file}`);
    }
  } catch (err) {
    console.warn(`Skipped: ${file} (${err.code || err.message})`);
  }
}

const wrapper = path.join(home, '.agytab', 'run-host.sh');
if (fs.existsSync(wrapper)) {
  fs.unlinkSync(wrapper);
  console.log(`Removed: ${wrapper}`);
}

console.log('AgyTab native host uninstalled.');
