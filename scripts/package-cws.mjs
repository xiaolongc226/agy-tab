#!/usr/bin/env node
/**
 * Builds a Chrome Web Store compliant .zip package (with `key` stripped from manifest.json)
 * plus required store listing assets (1280x800 screenshot, 440x280 promo tile, and copy guide).
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const extDir = path.join(repoRoot, 'extension');
const distDir = path.join(repoRoot, 'dist');
const stageDir = path.join(distDir, 'cws-stage');
const assetsDir = path.join(distDir, 'cws-assets');

function copyDirClean(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirClean(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

// Minimal pure-Node PNG encoder for CWS store graphics (no external deps)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

function fillRect(buf, w, h, x0, y0, rw, rh, [r, g, b, a = 255], radius = 0) {
  const xStart = Math.max(0, Math.floor(x0));
  const yStart = Math.max(0, Math.floor(y0));
  const xEnd = Math.min(w, Math.ceil(x0 + rw));
  const yEnd = Math.min(h, Math.ceil(y0 + rh));
  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      if (radius > 0) {
        const dx = Math.max(x0 + radius - x, 0, x - (x0 + rw - 1 - radius));
        const dy = Math.max(y0 + radius - y, 0, y - (y0 + rh - 1 - radius));
        if (dx * dx + dy * dy > radius * radius) continue;
      }
      const idx = (y * w + x) * 4;
      if (a === 255) {
        buf[idx] = r;
        buf[idx + 1] = g;
        buf[idx + 2] = b;
        buf[idx + 3] = 255;
      } else {
        const alpha = a / 255;
        buf[idx] = Math.round(buf[idx] * (1 - alpha) + r * alpha);
        buf[idx + 1] = Math.round(buf[idx + 1] * (1 - alpha) + g * alpha);
        buf[idx + 2] = Math.round(buf[idx + 2] * (1 - alpha) + b * alpha);
        buf[idx + 3] = 255;
      }
    }
  }
}

function generateScreenshot1280x800(outPath) {
  const w = 1280;
  const h = 800;
  const buf = Buffer.alloc(w * h * 4);
  // Subtle dark navy gradient backdrop
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const t = (x * 0.4 + y * 0.6) / (w * 0.4 + h * 0.6);
      const idx = (y * w + x) * 4;
      buf[idx] = Math.round(10 + t * 14);
      buf[idx + 1] = Math.round(16 + t * 22);
      buf[idx + 2] = Math.round(30 + t * 44);
      buf[idx + 3] = 255;
    }
  }
  // Mock Chrome window shell
  fillRect(buf, w, h, 44, 38, 1192, 724, [18, 24, 36, 255], 16);
  // Top Chrome tab strip
  fillRect(buf, w, h, 44, 38, 1192, 48, [26, 35, 52, 255], 16);
  fillRect(buf, w, h, 44, 70, 1192, 16, [26, 35, 52, 255], 0);
  // Window traffic lights
  fillRect(buf, w, h, 68, 55, 12, 12, [239, 68, 68], 6);
  fillRect(buf, w, h, 88, 55, 12, 12, [245, 158, 11], 6);
  fillRect(buf, w, h, 108, 55, 12, 12, [34, 197, 94], 6);
  // Active tab + inactive tab
  fillRect(buf, w, h, 144, 48, 220, 38, [15, 23, 42], 10);
  fillRect(buf, w, h, 374, 52, 190, 30, [34, 46, 68], 8);
  // Webpage viewport (left 790px)
  fillRect(buf, w, h, 56, 98, 774, 650, [248, 250, 252], 10);
  // Webpage skeleton lines + AgyTab blue highlight passage
  fillRect(buf, w, h, 100, 148, 360, 28, [30, 41, 59], 6);
  fillRect(buf, w, h, 100, 196, 640, 14, [148, 163, 184], 4);
  fillRect(buf, w, h, 100, 222, 600, 14, [148, 163, 184], 4);
  fillRect(buf, w, h, 100, 254, 650, 38, [66, 133, 244, 64], 6);
  fillRect(buf, w, h, 100, 290, 650, 3, [66, 133, 244, 255], 0);
  fillRect(buf, w, h, 100, 316, 580, 14, [148, 163, 184], 4);
  fillRect(buf, w, h, 100, 342, 610, 14, [148, 163, 184], 4);
  fillRect(buf, w, h, 100, 392, 640, 160, [226, 232, 240], 10);
  fillRect(buf, w, h, 100, 580, 520, 14, [148, 163, 184], 4);
  fillRect(buf, w, h, 100, 606, 590, 14, [148, 163, 184], 4);

  // AgyTab Side Panel (right 384px)
  fillRect(buf, w, h, 842, 98, 382, 650, [12, 16, 23], 10);
  // Side panel header + green connected status pill
  fillRect(buf, w, h, 842, 98, 382, 48, [18, 24, 36], 10);
  fillRect(buf, w, h, 860, 111, 22, 22, [37, 99, 235], 6);
  fillRect(buf, w, h, 892, 116, 70, 12, [232, 238, 247], 4);
  fillRect(buf, w, h, 974, 112, 108, 20, [22, 163, 74, 48], 10);
  fillRect(buf, w, h, 984, 119, 6, 6, [34, 197, 94], 3);
  // User bubble
  fillRect(buf, w, h, 930, 174, 276, 54, [23, 37, 62], 12);
  fillRect(buf, w, h, 948, 190, 220, 10, [191, 219, 254], 4);
  fillRect(buf, w, h, 948, 208, 150, 10, [147, 197, 253], 4);
  // Tool activity pill (Chrome · read_page)
  fillRect(buf, w, h, 860, 246, 346, 36, [22, 30, 45], 8);
  fillRect(buf, w, h, 874, 258, 130, 10, [96, 165, 250], 4);
  fillRect(buf, w, h, 1134, 256, 58, 16, [22, 163, 74, 60], 8);
  // Assistant response block
  fillRect(buf, w, h, 860, 298, 346, 180, [18, 24, 36], 10);
  fillRect(buf, w, h, 876, 316, 300, 11, [226, 232, 240], 4);
  fillRect(buf, w, h, 876, 338, 280, 11, [203, 213, 225], 4);
  fillRect(buf, w, h, 876, 360, 310, 11, [203, 213, 225], 4);
  fillRect(buf, w, h, 876, 392, 250, 11, [148, 163, 184], 4);
  fillRect(buf, w, h, 876, 414, 290, 11, [148, 163, 184], 4);
  fillRect(buf, w, h, 876, 436, 210, 11, [148, 163, 184], 4);
  // Approval card
  fillRect(buf, w, h, 860, 496, 346, 94, [37, 99, 235, 36], 10);
  fillRect(buf, w, h, 876, 512, 210, 12, [147, 197, 253], 4);
  fillRect(buf, w, h, 876, 544, 86, 28, [37, 99, 235], 7);
  fillRect(buf, w, h, 972, 544, 72, 28, [30, 41, 59], 7);
  // Composer box + single-line bottom toolbar
  fillRect(buf, w, h, 860, 622, 346, 110, [22, 30, 45], 12);
  fillRect(buf, w, h, 876, 640, 230, 11, [100, 116, 139], 4);
  fillRect(buf, w, h, 876, 692, 74, 24, [30, 41, 59], 6);
  fillRect(buf, w, h, 956, 692, 54, 24, [30, 41, 59], 6);
  fillRect(buf, w, h, 1016, 692, 62, 24, [30, 41, 59], 6);
  fillRect(buf, w, h, 1084, 692, 54, 24, [30, 41, 59], 6);
  fillRect(buf, w, h, 1164, 690, 28, 28, [37, 99, 235], 8);

  fs.writeFileSync(outPath, encodePng(w, h, buf));
}

function generatePromo440x280(outPath) {
  const w = 440;
  const h = 280;
  const buf = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const t = (x + y) / (w + h);
      const idx = (y * w + x) * 4;
      buf[idx] = Math.round(16 + t * 28);
      buf[idx + 1] = Math.round(32 + t * 72);
      buf[idx + 2] = Math.round(110 + t * 115);
      buf[idx + 3] = 255;
    }
  }
  // Mini browser + sidebar emblem
  fillRect(buf, w, h, 42, 36, 356, 208, [12, 16, 23, 235], 16);
  fillRect(buf, w, h, 56, 52, 204, 176, [241, 245, 249], 10);
  fillRect(buf, w, h, 72, 74, 140, 14, [30, 41, 59], 4);
  fillRect(buf, w, h, 72, 100, 168, 22, [66, 133, 244, 70], 4);
  fillRect(buf, w, h, 72, 134, 150, 10, [148, 163, 184], 4);
  fillRect(buf, w, h, 72, 154, 160, 10, [148, 163, 184], 4);
  fillRect(buf, w, h, 270, 52, 114, 176, [22, 30, 45], 10);
  fillRect(buf, w, h, 282, 68, 90, 26, [37, 99, 235], 8);
  fillRect(buf, w, h, 282, 106, 90, 48, [30, 41, 59], 8);
  fillRect(buf, w, h, 282, 166, 90, 48, [15, 23, 42], 8);

  fs.writeFileSync(outPath, encodePng(w, h, buf));
}

function main() {
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  copyDirClean(extDir, stageDir);

  // Strip "key" from manifest.json — Chrome Web Store rejects initial uploads containing "key"
  const stagedManifestPath = path.join(stageDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(stagedManifestPath, 'utf8'));
  const version = manifest.version;
  if ((manifest.description || '').length > 132) {
    throw new Error(`manifest.description exceeds Chrome Web Store 132-char limit (${manifest.description.length})`);
  }
  delete manifest.key;
  fs.writeFileSync(stagedManifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  const zipName = `agy-tab-cws-v${version}.zip`;
  const zipPath = path.join(distDir, zipName);
  fs.rmSync(zipPath, { force: true });

  execFileSync('zip', ['-r', '-q', zipPath, '.'], { cwd: stageDir });
  fs.rmSync(stageDir, { recursive: true, force: true });

  const shotPath = path.join(assetsDir, 'screenshot-1-sidebar.png');
  const promoPath = path.join(assetsDir, 'promo-small-440x280.png');
  generateScreenshot1280x800(shotPath);
  generatePromo440x280(promoPath);

  const listingDoc = `# Chrome Web Store Listing Copy (AgyTab v${version})

- **Extension Name**: AgyTab — Antigravity in Every Tab
- **Summary (<= 132 chars)**: Your Google Antigravity agent in every Chrome tab. Per-tab chat, live page & multi-tab context, highlights, and scoped browser tools.
- **Category**: Productivity (or Developer Tools)
- **Language**: English (and Simplified Chinese)
- **Homepage URL**: https://github.com/xiaolongc226/agy-tab
- **Privacy Policy URL**: https://github.com/xiaolongc226/agy-tab/blob/main/PRIVACY.md

## Detailed Description
AgyTab brings your locally signed-in Google Antigravity agent directly into Google Chrome's Side Panel — inspired by Tabgent.

Key features:
• Per-Tab Conversations: Each Chrome tab maintains its own Antigravity session. Switch tabs to switch conversations, or expand any chat into a full-page tab.
• Live Page & Multi-Tab Context: Summarize articles, compare open tabs in your window, quote selected text, or attach screenshots and files.
• Scoped Browser Tools: Read clean page text, list tabs, highlight passages directly on the page, take screenshots, and fill forms or click buttons with explicit user approval.
• One-Click Handoff to Antigravity App: Export any browser tab conversation (URL, selection, transcript) to ~/.agytab/handoffs/, copy the ready-to-paste handoff prompt, and launch Antigravity Desktop App in one click.
• Privacy & Local Bridge: Connects directly to your local Antigravity CLI (\`agy acp\`) via Chrome Native Messaging. No AgyTab cloud servers or API keys required.

Requirements:
Requires the local AgyTab Native Messaging Host and Google Antigravity CLI (\`agy\`). Setup instructions: https://github.com/xiaolongc226/agy-tab

## Single Purpose Description (Privacy Tab)
Provide a Chrome Side Panel AI assistant that connects to the user's locally installed Google Antigravity CLI to answer questions about open tabs and perform user-approved browser actions.

## Permission Justifications (Privacy Tab)
- **sidePanel**: Displays the AgyTab assistant chat interface inside Chrome's native side panel.
- **tabs**: Reads active tab metadata (URL, title) to bind per-tab conversations and lists tabs within the user's selected scope for cross-tab comparison.
- **activeTab**: Grants temporary access to the active tab when invoked via the toolbar icon or context menu.
- **scripting**: Dynamically injects the page bridge script into already-open tabs when reading page text, highlighting passages, or performing user-approved actions.
- **storage**: Stores user preferences (theme, model, scope, approval mode) and URL-indexed conversation history locally in chrome.storage.local.
- **nativeMessaging**: Communicates locally with the user-installed com.agytab.bridge host that runs Google Antigravity CLI (\`agy acp\`).
- **contextMenus**: Adds the "Ask AgyTab about selection" right-click shortcut on selected webpage text.
- **Host permissions (<all_urls>)**: Allows the user to read, quote, highlight, and interact with whichever website they are currently browsing, strictly enforced by user-chosen tab/window scope and approval policies.
- **Remote code**: No — all JavaScript is bundled inside the extension package.
`;
  fs.writeFileSync(path.join(assetsDir, 'store-listing.md'), listingDoc, 'utf8');

  console.log(`Built Chrome Web Store package: ${zipPath}`);
  console.log(`Generated store screenshot   : ${shotPath}`);
  console.log(`Generated small promo tile   : ${promoPath}`);
  console.log(`Generated listing copy guide : ${path.join(assetsDir, 'store-listing.md')}`);
}

main();
