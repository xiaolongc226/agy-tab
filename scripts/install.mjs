#!/usr/bin/env node
/**
 * Installs or checks the AgyTab Chrome Native Messaging Host on macOS (and Linux).
 * Computes the deterministic Extension ID directly from extension/manifest.json's `key`,
 * and optionally allows additional extension IDs (e.g. Chrome Web Store ID via --ext-id=...).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findAgyBinary } from '../bridge/acp-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const extDir = path.join(repoRoot, 'extension');
const manifestPath = path.join(extDir, 'manifest.json');
const hostJsPath = path.join(repoRoot, 'bridge', 'host.js');
const HOST_NAME = 'com.agytab.bridge';
const CWS_EXTENSION_ID = 'cldclocaieajfgcbmkaimbcghokadich';

function computeExtensionIdFromKey(keyB64) {
  const der = Buffer.from(keyB64, 'base64');
  const hash = crypto.createHash('sha256').update(der).digest();
  const alphabet = 'abcdefghijklmnop';
  let id = '';
  for (let i = 0; i < 16; i++) {
    id += alphabet[(hash[i] >> 4) & 0xf];
    id += alphabet[hash[i] & 0xf];
  }
  return id;
}

function getNativeHostDirs() {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    const appSupport = path.join(home, 'Library', 'Application Support');
    const browsers = [
      { name: 'Google Chrome', base: path.join(appSupport, 'Google', 'Chrome') },
      { name: 'Google Chrome Beta', base: path.join(appSupport, 'Google', 'Chrome Beta') },
      { name: 'Google Chrome Canary', base: path.join(appSupport, 'Google', 'Chrome Canary') },
      { name: 'Arc', base: path.join(appSupport, 'Arc', 'User Data') },
      { name: 'Brave', base: path.join(appSupport, 'BraveSoftware', 'Brave-Browser') },
      { name: 'Microsoft Edge', base: path.join(appSupport, 'Microsoft Edge') },
    ];
    return browsers
      .filter((b) => b.name === 'Google Chrome' || fs.existsSync(b.base))
      .map((b) => ({ name: b.name, dir: path.join(b.base, 'NativeMessagingHosts') }));
  }
  return [
    {
      name: 'Google Chrome',
      dir: path.join(home, '.config', 'google-chrome', 'NativeMessagingHosts'),
    },
    {
      name: 'Chromium',
      dir: path.join(home, '.config', 'chromium', 'NativeMessagingHosts'),
    },
  ];
}

function parseExtraExtIds() {
  const ids = new Set();
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--ext-id=')) {
      const val = arg.slice('--ext-id='.length).trim();
      if (val) ids.add(val);
    }
  }
  if (process.env.AGYTAB_CWS_ID) {
    ids.add(process.env.AGYTAB_CWS_ID.trim());
  }
  return Array.from(ids);
}

function main() {
  const isCheckOnly = process.argv.includes('--check');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const unpackedExtId = computeExtensionIdFromKey(manifest.key);
  const allExtIds = Array.from(new Set([unpackedExtId, CWS_EXTENSION_ID, ...parseExtraExtIds()]));
  const nodeBin = process.execPath;
  const agyBin = findAgyBinary();
  const wrapperPath = path.join(os.homedir(), '.agytab', 'run-host.sh');

  console.log(isCheckOnly ? 'AgyTab Installation Check' : 'AgyTab Native Host Installer');
  console.log('----------------------------');
  console.log(`Extension IDs: ${allExtIds.join(', ')}`);
  console.log(`Node binary  : ${nodeBin} (${process.version})`);
  console.log(`agy binary   : ${agyBin}`);

  let agyOk = false;
  try {
    const version = execFileSync(agyBin, ['--version'], { encoding: 'utf8' }).trim();
    console.log(`agy version  : ${version}`);
    agyOk = true;
  } catch {
    console.warn(
      'WARNING: Could not execute `agy --version`. Install Antigravity CLI with:\n' +
        '  curl -fsSL https://antigravity.google/cli/install.sh | bash'
    );
  }

  try {
    const status = execFileSync(agyBin, ['login', '--status'], { encoding: 'utf8' }).trim();
    console.log(`Auth status  : ${status}`);
  } catch {
    console.warn('WARNING: Not signed in to `agy`. Run `agy login` in a terminal to sign in.');
  }

  const targets = getNativeHostDirs();

  if (isCheckOnly) {
    const wrapperExists = fs.existsSync(wrapperPath);
    console.log(`Wrapper      : ${wrapperExists ? 'OK' : 'MISSING'} (${wrapperPath})`);
    let anyRegistered = false;
    for (const t of targets) {
      const outPath = path.join(t.dir, `${HOST_NAME}.json`);
      const exists = fs.existsSync(outPath);
      if (exists) anyRegistered = true;
      console.log(`Host (${t.name}): ${exists ? 'REGISTERED' : 'not registered'}`);
    }
    if (!agyOk || !wrapperExists || !anyRegistered) {
      process.exitCode = 1;
    }
    return;
  }

  const agyTabHome = path.join(os.homedir(), '.agytab');
  fs.mkdirSync(agyTabHome, { recursive: true });
  const wrapperContent = [
    '#!/bin/sh',
    `export AGY_BIN="${agyBin}"`,
    `export PATH="${path.dirname(agyBin)}:${path.dirname(nodeBin)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"`,
    `exec "${nodeBin}" "${hostJsPath}" "$@"`,
    '',
  ].join('\n');
  fs.writeFileSync(wrapperPath, wrapperContent, { mode: 0o755 });
  fs.chmodSync(wrapperPath, 0o755);
  fs.chmodSync(hostJsPath, 0o755);

  const hostManifest = {
    name: HOST_NAME,
    description: 'AgyTab local bridge connecting Chrome to Google Antigravity (agy acp)',
    path: wrapperPath,
    type: 'stdio',
    allowed_origins: allExtIds.map((id) => `chrome-extension://${id}/`),
  };

  let installedCount = 0;
  for (const t of targets) {
    try {
      fs.mkdirSync(t.dir, { recursive: true });
      const outPath = path.join(t.dir, `${HOST_NAME}.json`);
      fs.writeFileSync(outPath, JSON.stringify(hostManifest, null, 2) + '\n', 'utf8');
      console.log(`Registered   : ${t.name} -> ${outPath}`);
      installedCount++;
    } catch (err) {
      console.warn(`Skipped      : ${t.name} (${err.code || err.message})`);
    }
  }
  if (installedCount === 0) {
    throw new Error('Could not register Native Messaging Host for any browser.');
  }

  console.log('\nNext steps in Chrome:');
  console.log('1. Open chrome://extensions and enable "Developer mode"');
  console.log(`2. Click "Load unpacked" and select:\n   ${extDir}`);
  console.log('3. Pin AgyTab in the Chrome toolbar and click it to open the Antigravity sidebar!');
}

main();
