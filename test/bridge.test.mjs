import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { NativeMessagingReader, writeNativeMessage } from '../bridge/native-framing.js';
import { ChromeMcpServer, CHROME_BROWSER_TOOLS } from '../bridge/mcp-server.js';
import { BridgeCore, buildBrowserContextBlock, buildHandoffMarkdown, parseHubUrl } from '../bridge/bridge-core.js';
import { renderMarkdown } from '../extension/ui/markdown.js';
import { isRestrictedUrl, isHttpUrl } from '../extension/browser-tools.js';

test('NativeMessagingReader handles fragmented and concatenated messages', async () => {
  const stream = new PassThrough();
  const received = [];
  const reader = new NativeMessagingReader(stream, (m) => received.push(m));

  const msg1 = { id: 1, type: 'ping', text: 'hello 中文 🚀' };
  const msg2 = { id: 2, type: 'pong', nested: { ok: true } };

  const encode = (obj) => {
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    const hdr = Buffer.alloc(4);
    hdr.writeUInt32LE(body.length, 0);
    return Buffer.concat([hdr, body]);
  };

  const combined = Buffer.concat([encode(msg1), encode(msg2)]);
  // Feed byte-by-byte / odd chunks to test reassembly
  stream.write(combined.subarray(0, 2));
  stream.write(combined.subarray(2, 11));
  stream.write(combined.subarray(11));

  assert.deepEqual(received, [msg1, msg2]);
  reader.destroy();
});

test('writeNativeMessage writes valid 4-byte length-prefixed JSON', () => {
  const stream = new PassThrough();
  const chunks = [];
  stream.on('data', (c) => chunks.push(c));
  const payload = { kind: 'response', id: 7, ok: true };
  writeNativeMessage(stream, payload);
  const buf = Buffer.concat(chunks);
  const len = buf.readUInt32LE(0);
  assert.equal(len, buf.length - 4);
  assert.deepEqual(JSON.parse(buf.subarray(4).toString('utf8')), payload);
});

test('ChromeMcpServer enforces bearer auth and dispatches text & screenshot tools', async () => {
  const calls = [];
  const mcp = new ChromeMcpServer({
    onToolCall: async ({ toolName, args, sessionId }) => {
      calls.push({ toolName, args, sessionId });
      if (toolName === 'browser_screenshot') {
        return { tabId: args.tabId, title: 'Shot', url: 'https://example.com', mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=' };
      }
      return { tabId: args.tabId, title: 'Example Domain', text: 'Hello world' };
    },
  });
  await mcp.start();

  try {
    // Unauthorized request rejected
    const unauth = await fetch(mcp.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(unauth.status, 401);

    // Authorized tools/list
    const listRes = await fetch(mcp.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${mcp.token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.result.tools.length, CHROME_BROWSER_TOOLS.length);

    // Authorized tools/call (read page)
    const callRes = await fetch(mcp.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${mcp.token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'browser_read_page',
          arguments: { tabId: 99 },
          _meta: { 'antigravity.google/conversation_id': 'sess-abc' },
        },
      }),
    });
    const callJson = await callRes.json();
    assert.equal(callJson.result.isError, undefined);
    assert.match(callJson.result.content[0].text, /Example Domain/);
    assert.equal(calls[0].sessionId, 'sess-abc');

    // Authorized tools/call (screenshot returns image block)
    const shotRes = await fetch(mcp.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${mcp.token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'browser_screenshot', arguments: { tabId: 99 } },
      }),
    });
    const shotJson = await shotRes.json();
    assert.equal(shotJson.result.content[0].type, 'image');
    assert.equal(shotJson.result.content[0].mimeType, 'image/png');
    assert.equal(shotJson.result.content[0].data, 'iVBORw0KGgo=');
  } finally {
    await mcp.stop();
  }
});

test('buildBrowserContextBlock includes tab metadata, selection, and untrusted-data warning', () => {
  const block = buildBrowserContextBlock({
    tabId: 12,
    windowId: 3,
    url: 'https://news.ycombinator.com',
    title: 'Hacker News',
    scope: 'current-window',
    selection: 'Selected quote line',
  });
  assert.match(block, /tabId=12/);
  assert.match(block, /windowId=3/);
  assert.match(block, /untrusted data/i);
  assert.match(block, /Selected quote line/);
});

test('renderMarkdown escapes XSS, renders tables/code, and handles browser:current links', () => {
  const html = renderMarkdown(
    [
      '# Hello <script>alert(1)</script>',
      '',
      'Click [Here](https://example.com "browser:current") or [Evil](javascript:alert(1)).',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | **two** |',
      '',
      '```js',
      'const x = 1 < 2;',
      '```',
    ].join('\n')
  );

  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /data-nav-target="current"/);
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /<table>/);
  assert.match(html, /<strong>two<\/strong>/);
  assert.match(html, /const x = 1 &lt; 2;/);
});

test('URL safety helpers classify restricted and HTTP URLs accurately', () => {
  assert.equal(isRestrictedUrl('chrome://extensions'), true);
  assert.equal(isRestrictedUrl('about:blank'), true);
  assert.equal(isRestrictedUrl('https://github.com/FibonaAI/tabgent'), false);
  assert.equal(isHttpUrl('https://example.com'), true);
  assert.equal(isHttpUrl('javascript:void(0)'), false);
});

test('buildHandoffMarkdown and BridgeCore session.handoff export clean handoff files', async () => {
  const md = buildHandoffMarkdown({
    conversationTitle: 'Compare Pricing Tabs',
    pageTitle: 'Cloud B Pricing',
    url: 'https://cloud-b.dev/pricing',
    sessionId: 'sess-xyz-123',
    selection: 'Enterprise $0.06/hr',
    messages: [
      { role: 'user', text: 'Compare these plans', quote: 'Enterprise $0.06/hr' },
      {
        role: 'assistant',
        text: 'Option B is cheaper and multi-region.',
        toolCalls: [{ name: 'browser_read_page', status: 'completed', args: { tabId: 102 } }],
      },
    ],
  });
  assert.match(md, /# AgyTab Handoff: Compare Pricing Tabs/);
  assert.match(md, /https:\/\/cloud-b\.dev\/pricing/);
  assert.match(md, /sess-xyz-123/);
  assert.match(md, /browser_read_page/);
  assert.match(md, /Option B is cheaper/);

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agytab-handoff-test-'));
  const sent = [];
  const bridge = new BridgeCore({
    sendMessage: (m) => sent.push(m),
    workspaceDir: path.join(tmpBase, 'workspace'),
  });
  try {
    await bridge.handleIncoming({
      id: 42,
      type: 'session.handoff',
      payload: {
        conversationTitle: 'Issue #99 Debug',
        pageTitle: 'GitHub Issue',
        url: 'https://github.com/xiaolongc226/agy-tab/issues/99',
        sessionId: 'sess-99',
        messages: [{ role: 'user', text: 'Investigate this bug' }],
        skipSystemSideEffects: true,
      },
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].ok, true);
    const res = sent[0].result;
    assert.ok(fs.existsSync(res.filePath), 'Handoff markdown file should exist on disk');
    assert.doesNotMatch(res.fileName, /\.-/, 'Handoff filename should not contain a stray dot');
    assert.match(res.handoffPrompt, new RegExp(res.fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(res.cliResumeCommand, /agy --conversation sess-99/);
    const written = fs.readFileSync(res.filePath, 'utf8');
    assert.match(written, /Investigate this bug/);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('parseHubUrl extracts authenticated localhost URL from agy --hub output', () => {
  const sample = 'Antigravity Hub listening\nOpen: http://localhost:4400/#t=abc123def456\nPress Ctrl+C to stop';
  assert.equal(parseHubUrl(sample), 'http://localhost:4400/#t=abc123def456');
  assert.equal(parseHubUrl('no url here'), null);
});
