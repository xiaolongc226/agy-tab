/**
 * Live end-to-end test for AgyTab:
 *   Spawns the ACTUAL installed `~/.agytab/run-host.sh` Native Messaging host,
 *   communicates via Chrome's 4-byte length-prefixed Native Messaging protocol,
 *   starts a real `agy acp` session, verifies model/config discovery, and completes
 *   a full round-trip where the live Antigravity model invokes our embedded Chrome MCP
 *   `browser_read_page` tool (auto-approved under `auto-safe`) and `browser_click`
 *   (requiring explicit permission approval!).
 */
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { NativeMessagingReader, writeNativeMessage } from '../bridge/native-framing.js';

const wrapperPath = path.join(os.homedir(), '.agytab', 'run-host.sh');

function runLiveE2E() {
  return new Promise((resolve, reject) => {
    const proc = spawn(wrapperPath, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    const pending = new Map();
    let nextId = 1;
    let streamedText = '';
    const toolCallsObserved = [];
    const permissionsObserved = [];

    proc.stderr.on('data', (d) => console.error('[host stderr]', d.toString().trim()));

    const reader = new NativeMessagingReader(
      proc.stdout,
      (msg) => {
        if (msg.kind === 'response') {
          const entry = pending.get(msg.id);
          if (!entry) return;
          pending.delete(msg.id);
          if (msg.ok) entry.resolve(msg.result);
          else entry.reject(new Error(msg.error?.message || 'RPC error'));
          return;
        }

        if (msg.kind === 'tool_call') {
          console.log(`[E2E] Received Chrome tool_call from Antigravity: ${msg.toolName}`, msg.args);
          toolCallsObserved.push(msg);

          if (msg.toolName === 'browser_read_page') {
            writeNativeMessage(proc.stdin, {
              kind: 'tool_result',
              callId: msg.callId,
              result: {
                tabId: msg.args.tabId,
                url: 'https://demo.agytab.local/article',
                title: 'AgyTab Live Test Page',
                headings: [{ level: 'h1', text: 'AgyTab Verification' }],
                text: 'Welcome to AgyTab Live Test. The verification code on this page is AGY-TAB-7742.',
                interactive: [{ ref: '@e1', tag: 'button', label: 'Confirm Verification' }],
              },
            });
          } else if (msg.toolName === 'browser_click') {
            writeNativeMessage(proc.stdin, {
              kind: 'tool_result',
              callId: msg.callId,
              result: {
                tabId: msg.args.tabId,
                clicked: true,
                tag: 'button',
                label: 'Confirm Verification',
              },
            });
          } else {
            writeNativeMessage(proc.stdin, {
              kind: 'tool_result',
              callId: msg.callId,
              result: { ok: true },
            });
          }
          return;
        }

        if (msg.kind === 'event') {
          if (msg.event === 'session.update') {
            const u = msg.payload?.update;
            if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.text) {
              streamedText += u.content.text;
            }
          } else if (msg.event === 'permission.request') {
            console.log(
              `[E2E] Received permission.request for ${msg.payload.toolCall?.name}:`,
              msg.payload.toolCall?.args
            );
            permissionsObserved.push(msg.payload);
            const allowOpt =
              (msg.payload.options || []).find((o) => o.kind === 'allow_once') ||
              msg.payload.options?.[0];
            rpc('permission.respond', {
              requestId: msg.payload.requestId,
              optionId: allowOpt.optionId,
            }).catch((err) => console.error('permission.respond error:', err));
          }
        }
      },
      (err) => reject(err)
    );

    function rpc(type, payload = {}) {
      const id = nextId++;
      return new Promise((res, rej) => {
        pending.set(id, { resolve: res, reject: rej });
        writeNativeMessage(proc.stdin, { id, type, payload });
      });
    }

    (async () => {
      try {
        console.log('[E2E] 1. Initializing native host + agy acp...');
        const initRes = await rpc('init');
        assert.ok(initRes.serverInfo?.name, 'Expected serverInfo.name');
        console.log(`[E2E]    Connected to ${initRes.serverInfo.name} v${initRes.serverInfo.version}`);

        console.log('[E2E] 2. Creating per-tab ACP session with embedded chrome_browser MCP...');
        const sessionRes = await rpc('session.create', { approvalPolicy: 'auto-safe' });
        const sessionId = sessionRes.sessionId;
        assert.ok(sessionId, 'Expected sessionId');
        assert.ok(Array.isArray(sessionRes.configOptions), 'Expected configOptions');
        const modelOpt = sessionRes.configOptions.find((c) => c.id === 'model');
        console.log(`[E2E]    Session ${sessionId} created (${modelOpt?.options?.length || 0} models available)`);

        console.log('[E2E] 3. Sending prompt requiring browser_read_page (auto-approved) + browser_click (approval prompt)...');
        const promptRes = await rpc('session.prompt', {
          sessionId,
          text:
            'Read this page with browser_read_page (tabId 101), then click the "Confirm Verification" button using browser_click, and finally reply with the exact verification code found on the page.',
          context: {
            tabId: 101,
            windowId: 1,
            url: 'https://demo.agytab.local/article',
            title: 'AgyTab Live Test Page',
            scope: 'current-window',
          },
        });

        console.log('[E2E] 4. Turn completed:', promptRes.stopReason);
        console.log('[E2E]    Streamed reply:', streamedText.trim());

        assert.ok(
          toolCallsObserved.some((c) => c.toolName === 'browser_read_page'),
          'Expected Antigravity to call browser_read_page'
        );
        assert.ok(
          toolCallsObserved.some((c) => c.toolName === 'browser_click'),
          'Expected Antigravity to call browser_click'
        );
        assert.ok(
          permissionsObserved.some((p) => p.toolCall?.name === 'browser_click'),
          'Expected auto-safe policy to ask user approval before browser_click'
        );
        assert.ok(
          !permissionsObserved.some((p) => p.toolCall?.name === 'browser_read_page'),
          'Expected auto-safe policy to auto-approve read-only browser_read_page'
        );
        assert.match(streamedText, /AGY-TAB-7742/, 'Expected model reply to contain verification code');

        console.log('[E2E] 5. Closing session and shutting down host cleanly...');
        await rpc('session.close', { sessionId });
        reader.destroy();
        proc.stdin.end();
        proc.kill('SIGTERM');
        resolve();
      } catch (err) {
        reader.destroy();
        proc.kill('SIGTERM');
        reject(err);
      }
    })();

    setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error('Live E2E test timed out after 90s'));
    }, 90000).unref();
  });
}

runLiveE2E()
  .then(() => {
    console.log('\n✅ ALL LIVE E2E CHECKS PASSED!');
    process.exit(0);
  })
  .catch((err) => {
    console.error('\n❌ LIVE E2E TEST FAILED:', err);
    process.exit(1);
  });
