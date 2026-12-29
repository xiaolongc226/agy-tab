#!/usr/bin/env node
/**
 * Chrome Native Messaging Host entry point for AgyTab.
 * IMPORTANT: Never write logs to stdout; stdout is reserved strictly for Native Messaging framing.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NativeMessagingReader, writeNativeMessage } from './native-framing.js';
import { BridgeCore } from './bridge-core.js';

const logDir = path.join(os.homedir(), 'Library', 'Logs', 'AgyTab');
let logStream = null;
try {
  fs.mkdirSync(logDir, { recursive: true });
  logStream = fs.createWriteStream(path.join(logDir, 'bridge.log'), { flags: 'a' });
} catch {}

function logger(level, message) {
  if (!logStream) return;
  const ts = new Date().toISOString();
  logStream.write(`[${ts}] [${level}] ${message}\n`);
}

logger('info', `AgyTab native host starting (pid=${process.pid}, node=${process.version})`);

const bridge = new BridgeCore({
  sendMessage: (msg) => writeNativeMessage(process.stdout, msg),
  logger,
});

const reader = new NativeMessagingReader(
  process.stdin,
  (msg) => {
    bridge.handleIncoming(msg).catch((err) => {
      logger('error', `Unhandled bridge message error: ${err.stack || err.message}`);
    });
  },
  (err) => {
    logger('error', `Native framing error: ${err.message}`);
  }
);

async function shutdown(reason) {
  logger('info', `Shutting down native host (${reason})`);
  reader.destroy();
  await bridge.stop();
  if (logStream) logStream.end();
  process.exit(0);
}

process.stdin.on('end', () => shutdown('stdin end'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('uncaughtException', (err) => {
  logger('error', `Uncaught exception: ${err.stack || err.message}`);
});
process.on('unhandledRejection', (err) => {
  logger('error', `Unhandled rejection: ${err?.stack || err}`);
});
