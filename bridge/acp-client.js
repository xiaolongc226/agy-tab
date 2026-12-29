/**
 * ACP (Agent Client Protocol v1) stdio JSON-RPC client for `agy acp`.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

export function findAgyBinary(explicitPath) {
  if (explicitPath && fs.existsSync(explicitPath)) return explicitPath;
  if (process.env.AGY_BIN && fs.existsSync(process.env.AGY_BIN)) return process.env.AGY_BIN;

  const home = os.homedir();
  const candidates = [
    path.join(home, '.local', 'bin', 'agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy',
    path.join(home, '.gemini', 'antigravity', 'bin', 'agy'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'agy';
}

export class AcpClient extends EventEmitter {
  constructor(options = {}) {
    super();
    this.agyBin = findAgyBinary(options.agyBin);
    this.extraArgs = options.extraArgs || ['--sandbox', '--disable-telemetry'];
    this.cwd = options.cwd || os.homedir();
    this.logger = options.logger || (() => {});
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.stdoutBuf = '';
    this.initialized = false;
    this.serverInfo = null;
    this.capabilities = null;
    this.authMethods = [];
  }

  async start() {
    if (this.proc) return this.serverInfo;

    const env = {
      ...process.env,
      PATH: [
        path.dirname(this.agyBin),
        path.join(os.homedir(), '.local', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/usr/bin',
        '/bin',
        process.env.PATH || '',
      ]
        .filter(Boolean)
        .join(':'),
    };

    const args = ['acp', ...this.extraArgs];
    this.logger('info', `Spawning ${this.agyBin} ${args.join(' ')}`);

    this.proc = spawn(this.agyBin, args, {
      cwd: this.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => this._onStdout(chunk));

    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk) => {
      const text = chunk.trim();
      if (text) this.logger('stderr', text);
    });

    this.proc.on('error', (err) => {
      this.logger('error', `agy acp spawn error: ${err.message}`);
      this._rejectAll(err);
      this.emit('error', err);
    });

    this.proc.on('exit', (code, signal) => {
      this.logger('warn', `agy acp exited code=${code} signal=${signal}`);
      const err = new Error(`agy acp exited (code=${code}, signal=${signal})`);
      this._rejectAll(err);
      this.proc = null;
      this.initialized = false;
      this.emit('exit', { code, signal });
    });

    const initResult = await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: {
        name: 'agy-tab',
        version: '0.1.0',
      },
    });

    this.initialized = true;
    this.serverInfo = initResult?.agentInfo || { name: 'Antigravity ACP Server', version: 'unknown' };
    this.capabilities = initResult?.agentCapabilities || {};
    this.authMethods = initResult?.authMethods || [];
    return initResult;
  }

  _onStdout(chunk) {
    this.stdoutBuf += chunk;
    let idx;
    while ((idx = this.stdoutBuf.indexOf('\n')) >= 0) {
      const line = this.stdoutBuf.slice(0, idx).trim();
      this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch (err) {
        this.logger('warn', `Non-JSON stdout from agy acp: ${line.slice(0, 200)}`);
        continue;
      }
      this._handleMessage(msg);
    }
  }

  _handleMessage(msg) {
    // Response to our outgoing JSON-RPC request
    if (msg.id !== undefined && !msg.method) {
      const key = String(msg.id);
      const entry = this.pending.get(key);
      if (!entry) return;
      this.pending.delete(key);
      if (msg.error) {
        const err = new Error(msg.error.message || 'ACP JSON-RPC error');
        err.code = msg.error.code;
        err.data = msg.error.data;
        entry.reject(err);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // Incoming request from agent (e.g. session/request_permission)
    if (msg.id !== undefined && msg.method) {
      this.emit('agent_request', msg);
      return;
    }

    // Notification from agent (e.g. session/update)
    if (msg.method) {
      this.emit('notification', msg);
    }
  }

  request(method, params = {}, timeoutMs = 0) {
    if (!this.proc || !this.proc.stdin.writable) {
      return Promise.reject(new Error('agy acp process is not running'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      let timer = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(String(id));
          reject(new Error(`ACP request timeout (${method})`));
        }, timeoutMs);
      }
      this.pending.set(String(id), {
        resolve: (val) => {
          if (timer) clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          if (timer) clearTimeout(timer);
          reject(err);
        },
      });
      this._write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method, params = {}) {
    if (!this.proc || !this.proc.stdin.writable) return;
    this._write({ jsonrpc: '2.0', method, params });
  }

  respond(id, result) {
    if (!this.proc || !this.proc.stdin.writable) return;
    this._write({ jsonrpc: '2.0', id, result });
  }

  respondError(id, code, message, data) {
    if (!this.proc || !this.proc.stdin.writable) return;
    const error = { code, message };
    if (data !== undefined) error.data = data;
    this._write({ jsonrpc: '2.0', id, error });
  }

  _write(obj) {
    this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  _rejectAll(err) {
    for (const entry of this.pending.values()) {
      entry.reject(err);
    }
    this.pending.clear();
  }

  async stop() {
    if (!this.proc) return;
    const p = this.proc;
    this.proc = null;
    this.initialized = false;
    try {
      p.stdin.end();
    } catch {}
    p.kill('SIGTERM');
  }
}
