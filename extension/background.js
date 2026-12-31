/**
 * AgyTab Extension Service Worker (Manifest V3).
 *
 * Responsibilities:
 *  - Manages the Chrome Native Messaging connection to `com.agytab.bridge` (`agy acp`).
 *  - Maintains per-tab conversation sessions, message history, drafts, live selections,
 *    and tool/permission state.
 *  - Persists a URL-indexed Page Conversation History in `chrome.storage.local`.
 *  - Executes scoped Chrome browser tool calls requested by the Antigravity agent via MCP.
 *  - Streams live state updates to Side Panel & Full-Page Agent views over `chrome.runtime.Port`.
 */
import { executeBrowserTool, isRestrictedUrl } from './browser-tools.js';

const NATIVE_HOST_NAME = 'com.agytab.bridge';
const HISTORY_STORAGE_KEY = 'agytab_page_history_v1';
const PREFS_STORAGE_KEY = 'agytab_prefs_v1';
const CONFIG_CACHE_STORAGE_KEY = 'agytab_config_options_v1';
const MAX_HISTORY_ENTRIES = 200;

const FALLBACK_CONFIG_OPTIONS = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: '',
    options: [
      { value: 'gemini-4-neon', name: 'Gemini Neon' },
      { value: 'gemini-4-carbon', name: 'Gemini Carbon' },
      { value: 'gemini-4-hydrogen', name: 'Gemini Hydrogen' },
      { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
    ],
  },
  {
    id: 'thought_level',
    name: 'Thinking Level',
    category: 'thought_level',
    type: 'select',
    currentValue: 'high',
    options: [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' },
      { value: 'xhigh', name: 'Extra' },
    ],
  },
  {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: 'default',
    options: [
      { value: 'default', name: 'Default' },
      { value: 'accept-edits', name: 'Accept edits' },
      { value: 'auto', name: 'Auto' },
      { value: 'plan', name: 'Plan' },
    ],
  },
];

let cachedConfigOptions = FALLBACK_CONFIG_OPTIONS;

// --- Native Host Transport ---
let nativePort = null;
let bridgeState = {
  status: 'disconnected', // disconnected | connecting | connected | auth_required | error
  serverInfo: null,
  authMethods: [],
  error: null,
};
let nextRpcId = 1;
const pendingBridgeRpcs = new Map();

// --- Per-Tab Session State ---
// tabId -> TabSession
const tabSessions = new Map();
// sessionId -> Set<tabId>
const sessionToTabs = new Map();
// Connected UI ports: port -> { viewId, boundTabId, pinned }
const uiPorts = new Map();

// User defaults persisted in chrome.storage.local
let userPrefs = {
  model: '',
  thoughtLevel: '',
  mode: 'default',
  approvalPolicy: 'auto-safe', // ask | auto-safe | full
  scope: 'current-window', // current-tab | current-window | all-windows
  theme: 'system', // system | dark | light
};

async function loadPrefs() {
  try {
    const data = await chrome.storage.local.get([PREFS_STORAGE_KEY, CONFIG_CACHE_STORAGE_KEY]);
    if (data[PREFS_STORAGE_KEY]) {
      userPrefs = { ...userPrefs, ...data[PREFS_STORAGE_KEY] };
    }
    if (Array.isArray(data[CONFIG_CACHE_STORAGE_KEY]) && data[CONFIG_CACHE_STORAGE_KEY].length > 0) {
      cachedConfigOptions = data[CONFIG_CACHE_STORAGE_KEY];
    }
  } catch {}
}

async function cacheConfigOptions(configOptions) {
  if (!Array.isArray(configOptions) || configOptions.length === 0) return;
  cachedConfigOptions = configOptions;
  try {
    await chrome.storage.local.set({ [CONFIG_CACHE_STORAGE_KEY]: configOptions });
  } catch {}
}

function buildInitialConfigOptions() {
  return cachedConfigOptions.map((opt) => {
    const cloned = { ...opt, options: Array.isArray(opt.options) ? [...opt.options] : [] };
    if (cloned.id === 'model' && userPrefs.model) cloned.currentValue = userPrefs.model;
    if (cloned.id === 'thought_level' && userPrefs.thoughtLevel) cloned.currentValue = userPrefs.thoughtLevel;
    if (cloned.id === 'mode' && userPrefs.mode) cloned.currentValue = userPrefs.mode;
    return cloned;
  });
}

async function savePrefs(partial) {
  userPrefs = { ...userPrefs, ...partial };
  try {
    await chrome.storage.local.set({ [PREFS_STORAGE_KEY]: userPrefs });
  } catch {}
}

function createEmptyTabState(tabId, tabMeta = {}) {
  return {
    tabId,
    windowId: tabMeta.windowId ?? null,
    url: tabMeta.url || '',
    title: tabMeta.title || 'New Tab',
    favIconUrl: tabMeta.favIconUrl || '',
    restricted: isRestrictedUrl(tabMeta.url),
    sessionId: null,
    conversationTitle: '',
    messages: [], // { id, role: 'user'|'assistant', text, thoughts, toolCalls: [], attachments: [], timestamp, streaming }
    pendingPermissions: [], // { requestId, toolCall, options }
    configOptions: buildInitialConfigOptions(),
    models: null,
    modes: { currentModeId: userPrefs.mode || 'default' },
    availableCommands: [],
    usage: null,
    running: false,
    selection: '',
    approvalPolicy: userPrefs.approvalPolicy,
    scope: userPrefs.scope,
    error: null,
  };
}

async function getOrCreateTabState(tabId) {
  if (tabSessions.has(tabId)) {
    const state = tabSessions.get(tabId);
    try {
      const tab = await chrome.tabs.get(tabId);
      state.windowId = tab.windowId;
      state.url = tab.url || state.url;
      state.title = tab.title || state.title;
      state.favIconUrl = tab.favIconUrl || state.favIconUrl;
      state.restricted = isRestrictedUrl(tab.url);
    } catch {}
    return state;
  }
  let tabMeta = {};
  try {
    tabMeta = await chrome.tabs.get(tabId);
  } catch {}
  const state = createEmptyTabState(tabId, tabMeta);
  tabSessions.set(tabId, state);
  return state;
}

function bindSessionToTab(sessionId, tabId) {
  if (!sessionId) return;
  if (!sessionToTabs.has(sessionId)) {
    sessionToTabs.set(sessionId, new Set());
  }
  sessionToTabs.get(sessionId).add(tabId);
}

function unbindSessionFromTab(sessionId, tabId) {
  if (!sessionId) return;
  const set = sessionToTabs.get(sessionId);
  if (!set) return;
  set.delete(tabId);
  if (set.size === 0) sessionToTabs.delete(sessionId);
}

function broadcastBridgeState() {
  for (const port of uiPorts.keys()) {
    try {
      port.postMessage({ type: 'bridge.state', bridge: bridgeState, prefs: userPrefs });
    } catch {}
  }
}

function broadcastTabState(tabId) {
  const state = tabSessions.get(tabId);
  if (!state) return;
  for (const [port, meta] of uiPorts.entries()) {
    if (meta.boundTabId === tabId) {
      try {
        port.postMessage({ type: 'tab.state', state });
      } catch {}
    }
  }
}

// --- Native Messaging Management ---
function connectNativeHost() {
  if (nativePort) return nativePort;
  bridgeState = { ...bridgeState, status: 'connecting', error: null };
  broadcastBridgeState();

  const port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
  nativePort = port;

  port.onMessage.addListener((msg) => {
    handleNativeMessage(msg).catch((err) => {
      console.error('[AgyTab] Error handling native message:', err);
    });
  });

  port.onDisconnect.addListener(() => {
    const errMsg = chrome.runtime.lastError?.message || 'Native host disconnected';
    nativePort = null;
    for (const entry of pendingBridgeRpcs.values()) {
      entry.reject(new Error(errMsg));
    }
    pendingBridgeRpcs.clear();
    bridgeState = {
      status: 'error',
      serverInfo: null,
      authMethods: [],
      error: errMsg,
    };
    // Mark running sessions as stopped
    for (const [tid, st] of tabSessions.entries()) {
      if (st.running) {
        st.running = false;
        st.error = `Bridge disconnected: ${errMsg}`;
        broadcastTabState(tid);
      }
    }
    broadcastBridgeState();
  });

  return port;
}

function bridgeRequest(type, payload = {}) {
  const port = connectNativeHost();
  const id = nextRpcId++;
  return new Promise((resolve, reject) => {
    pendingBridgeRpcs.set(id, { resolve, reject });
    try {
      port.postMessage({ id, type, payload });
    } catch (err) {
      pendingBridgeRpcs.delete(id);
      reject(err);
    }
  });
}

async function ensureBridgeInitialized() {
  if (bridgeState.status === 'connected' && nativePort) {
    return bridgeState;
  }
  try {
    const res = await bridgeRequest('init', {});
    bridgeState = {
      status: 'connected',
      serverInfo: res.serverInfo || { name: 'Antigravity ACP Server', version: '' },
      authMethods: res.authMethods || [],
      error: null,
    };
    broadcastBridgeState();
    return bridgeState;
  } catch (err) {
    const isAuth = err.code === -32000 || /auth/i.test(err.message || '');
    bridgeState = {
      status: isAuth ? 'auth_required' : 'error',
      serverInfo: null,
      authMethods: bridgeState.authMethods,
      error: err.message || String(err),
    };
    broadcastBridgeState();
    throw err;
  }
}

async function handleNativeMessage(msg) {
  if (!msg || typeof msg !== 'object') return;

  if (msg.kind === 'response') {
    const entry = pendingBridgeRpcs.get(msg.id);
    if (!entry) return;
    pendingBridgeRpcs.delete(msg.id);
    if (msg.ok) {
      entry.resolve(msg.result);
    } else {
      const err = new Error(msg.error?.message || 'Bridge RPC failed');
      err.code = msg.error?.code;
      entry.reject(err);
    }
    return;
  }

  if (msg.kind === 'tool_call') {
    await handleBrowserToolCall(msg);
    return;
  }

  if (msg.kind === 'event') {
    handleBridgeEvent(msg.event, msg.payload);
  }
}

async function handleBrowserToolCall({ callId, sessionId, toolName, args }) {
  // Determine anchor tabId and scope for the requesting session
  let anchorTabId = null;
  let scope = userPrefs.scope || 'current-window';

  const tabsForSession = sessionId ? sessionToTabs.get(sessionId) : null;
  if (tabsForSession && tabsForSession.size > 0) {
    anchorTabId = Array.from(tabsForSession)[0];
    const st = tabSessions.get(anchorTabId);
    if (st) scope = st.scope || scope;
  } else if (args?.tabId) {
    anchorTabId = Number(args.tabId);
    const st = tabSessions.get(anchorTabId);
    if (st) scope = st.scope || scope;
  }

  try {
    const result = await executeBrowserTool({
      toolName,
      args,
      anchorTabId,
      scope,
    });
    nativePort?.postMessage({ kind: 'tool_result', callId, result });
  } catch (err) {
    nativePort?.postMessage({
      kind: 'tool_result',
      callId,
      error: err.message || String(err),
    });
  }
}

function getOrStartAssistantMessage(state) {
  const last = state.messages[state.messages.length - 1];
  if (last && last.role === 'assistant' && last.streaming) {
    return last;
  }
  const msg = {
    id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    role: 'assistant',
    text: '',
    thoughts: '',
    toolCalls: [],
    timestamp: Date.now(),
    streaming: true,
  };
  state.messages.push(msg);
  return msg;
}

function handleBridgeEvent(event, payload = {}) {
  if (event === 'bridge.disconnected' || event === 'bridge.error') {
    bridgeState = {
      ...bridgeState,
      status: 'error',
      error: payload.reason || payload.message || 'Antigravity disconnected',
    };
    broadcastBridgeState();
    return;
  }

  if (event === 'permission.request') {
    const { sessionId } = payload;
    const tids = sessionToTabs.get(sessionId);
    if (!tids) return;
    for (const tid of tids) {
      const state = tabSessions.get(tid);
      if (!state) continue;
      state.pendingPermissions.push({
        requestId: payload.requestId,
        toolCall: payload.toolCall,
        options: payload.options || [],
      });
      broadcastTabState(tid);
    }
    return;
  }

  if (event === 'session.update') {
    const { sessionId, update } = payload;
    const tids = sessionToTabs.get(sessionId);
    if (!tids || !update) return;

    for (const tid of tids) {
      const state = tabSessions.get(tid);
      if (!state) continue;
      applySessionUpdate(state, update);
      broadcastTabState(tid);
    }
  }
}

function applySessionUpdate(state, update) {
  const kind = update.sessionUpdate;
  switch (kind) {
    case 'agent_message_chunk': {
      const text = update.content?.text || '';
      if (!text) break;
      const msg = getOrStartAssistantMessage(state);
      msg.text += text;
      break;
    }

    case 'agent_thought_chunk': {
      const text = update.content?.text || '';
      if (!text) break;
      const msg = getOrStartAssistantMessage(state);
      msg.thoughts += text;
      break;
    }

    case 'user_message_chunk': {
      // Used during session/load history replay
      const text = update.content?.text || '';
      if (!text || text.startsWith('<browser_context>')) break;
      const last = state.messages[state.messages.length - 1];
      if (last && last.role === 'user' && last.replaying) {
        last.text += text;
      } else {
        state.messages.push({
          id: `replay_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          role: 'user',
          text,
          timestamp: Date.now(),
          replaying: true,
        });
      }
      break;
    }

    case 'tool_call':
    case 'tool_call_update': {
      const msg = getOrStartAssistantMessage(state);
      const id = update.toolCallId || `tc_${Date.now()}`;
      let existing = msg.toolCalls.find((t) => t.id === id);

      const isChromeMcp =
        update.name === 'call_mcp_tool' && update.args?.ServerName === 'chrome_browser';
      const displayName = isChromeMcp ? update.args?.ToolName || 'browser_tool' : update.name || update.title || 'tool';
      const displayArgs = isChromeMcp ? update.args?.Arguments || {} : update.args || update.rawInput || {};

      // Hide internal schema-read noise from cluttering the main feed (keep subtle)
      const isSchemaRead =
        update.name === 'read_file' &&
        typeof update.args?.Path === 'string' &&
        update.args.Path.includes('/mcp/chrome_browser/');

      if (isSchemaRead) break;

      if (!existing) {
        existing = {
          id,
          name: displayName,
          isBrowserTool: isChromeMcp,
          title: update.title || displayName,
          args: displayArgs,
          status: update.status || 'in_progress',
          output: '',
        };
        msg.toolCalls.push(existing);
      } else {
        if (update.status) existing.status = update.status;
        if (update.title) existing.title = update.title;
        if (displayArgs && Object.keys(displayArgs).length > 0) existing.args = displayArgs;
      }

      if (typeof update.rawOutput === 'string' && update.rawOutput) {
        existing.output = update.rawOutput;
      } else if (Array.isArray(update.content)) {
        const textOut = update.content
          .map((c) => c?.content?.text || c?.text || '')
          .filter(Boolean)
          .join('\n');
        if (textOut) existing.output = textOut;
      }
      break;
    }

    case 'session_info_update': {
      if (update.title) {
        state.conversationTitle = update.title;
        recordHistoryEntry(state).catch(() => {});
      }
      break;
    }

    case 'config_option_update': {
      if (Array.isArray(update.configOptions)) {
        state.configOptions = update.configOptions;
      }
      break;
    }

    case 'current_mode_update': {
      if (state.modes && update.currentModeId) {
        state.modes.currentModeId = update.currentModeId;
      }
      if (Array.isArray(state.configOptions)) {
        const modeOpt = state.configOptions.find((c) => c.id === 'mode');
        if (modeOpt && update.currentModeId) modeOpt.currentValue = update.currentModeId;
      }
      break;
    }

    case 'available_commands_update': {
      if (Array.isArray(update.availableCommands)) {
        state.availableCommands = update.availableCommands;
      }
      break;
    }

    case 'usage_update': {
      state.usage = {
        used: update.used ?? state.usage?.used ?? 0,
        size: update.size ?? state.usage?.size ?? 1048576,
        turnUsage: update._meta?.antigravity?.turnUsage || state.usage?.turnUsage || null,
      };
      break;
    }
  }
}

// --- Page Conversation History (chrome.storage.local) ---
async function getHistoryList() {
  try {
    const data = await chrome.storage.local.get(HISTORY_STORAGE_KEY);
    return Array.isArray(data[HISTORY_STORAGE_KEY]) ? data[HISTORY_STORAGE_KEY] : [];
  } catch {
    return [];
  }
}

async function recordHistoryEntry(state, latestUrl) {
  if (!state.sessionId) return;
  // Only persist conversations that have at least one user message
  const hasUserMsg = state.messages.some((m) => m.role === 'user');
  if (!hasUserMsg) return;

  const list = await getHistoryList();
  const idx = list.findIndex((item) => item.sessionId === state.sessionId);
  const urlToAdd = latestUrl || state.url || '';

  const firstUserText = state.messages.find((m) => m.role === 'user')?.text || '';
  const title = state.conversationTitle || firstUserText.slice(0, 60) || state.title || 'Untitled Chat';

  if (idx >= 0) {
    const existing = list[idx];
    const urls = new Set(existing.urls || []);
    if (urlToAdd && !isRestrictedUrl(urlToAdd)) urls.add(urlToAdd);
    list[idx] = {
      ...existing,
      title,
      urls: Array.from(urls),
      lastUrl: urlToAdd || existing.lastUrl,
      pageTitle: state.title || existing.pageTitle,
      updatedAt: Date.now(),
      messageCount: state.messages.length,
    };
  } else {
    list.unshift({
      sessionId: state.sessionId,
      title,
      urls: urlToAdd && !isRestrictedUrl(urlToAdd) ? [urlToAdd] : [],
      lastUrl: urlToAdd,
      pageTitle: state.title || '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messageCount: state.messages.length,
    });
  }

  list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const trimmed = list.slice(0, MAX_HISTORY_ENTRIES);
  await chrome.storage.local.set({ [HISTORY_STORAGE_KEY]: trimmed });
}

// --- Session Lifecycle Operations ---
async function ensureTabSession(tabId) {
  const state = await getOrCreateTabState(tabId);
  if (state.sessionId) return state;

  await ensureBridgeInitialized();
  const res = await bridgeRequest('session.create', {
    model: userPrefs.model || undefined,
    thoughtLevel: userPrefs.thoughtLevel || undefined,
    mode: userPrefs.mode || undefined,
    approvalPolicy: state.approvalPolicy,
  });

  state.sessionId = res.sessionId;
  state.models = res.models || null;
  state.modes = res.modes || null;
  state.configOptions = res.configOptions || buildInitialConfigOptions();
  cacheConfigOptions(res.configOptions).catch(() => {});
  bindSessionToTab(state.sessionId, tabId);
  broadcastTabState(tabId);
  return state;
}

async function resetTabSession(tabId) {
  const state = await getOrCreateTabState(tabId);
  if (state.sessionId) {
    unbindSessionFromTab(state.sessionId, tabId);
    bridgeRequest('session.close', { sessionId: state.sessionId }).catch(() => {});
  }
  state.sessionId = null;
  state.conversationTitle = '';
  state.messages = [];
  state.pendingPermissions = [];
  state.configOptions = buildInitialConfigOptions();
  state.modes = { currentModeId: userPrefs.mode || 'default' };
  state.usage = null;
  state.running = false;
  state.error = null;
  broadcastTabState(tabId);
  // Lazy session creation: do NOT call session/new until the user sends a prompt
  return state;
}

async function loadHistorySessionIntoTab(tabId, sessionId) {
  const state = await getOrCreateTabState(tabId);
  await ensureBridgeInitialized();

  if (state.sessionId && state.sessionId !== sessionId) {
    unbindSessionFromTab(state.sessionId, tabId);
  }

  state.sessionId = sessionId;
  state.messages = [];
  state.pendingPermissions = [];
  state.error = null;
  state.running = false;
  bindSessionToTab(sessionId, tabId);
  broadcastTabState(tabId);

  try {
    const res = await bridgeRequest('session.load', {
      sessionId,
      approvalPolicy: state.approvalPolicy,
    });
    if (res?.configOptions) state.configOptions = res.configOptions;
    if (res?.models) state.models = res.models;
    if (res?.modes) state.modes = res.modes;
    // Mark any replayed messages finished
    for (const m of state.messages) {
      delete m.replaying;
      m.streaming = false;
    }
    broadcastTabState(tabId);
  } catch (err) {
    state.error = `Could not resume session: ${err.message}`;
    broadcastTabState(tabId);
  }
}

async function sendPromptForTab(tabId, { text, attachments = [], includeSelection = true }) {
  const state = await ensureTabSession(tabId);

  // Refresh latest tab metadata before submitting
  try {
    const tab = await chrome.tabs.get(tabId);
    state.windowId = tab.windowId;
    state.url = tab.url || state.url;
    state.title = tab.title || state.title;
    state.restricted = isRestrictedUrl(tab.url);
  } catch {}

  const usedSelection = includeSelection ? state.selection : '';

  // Append user message to UI stream immediately
  state.messages.push({
    id: `user_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    role: 'user',
    text,
    quote: usedSelection || '',
    attachments: attachments.map((a) => ({
      name: a.name,
      kind: a.kind,
      mimeType: a.mimeType,
      previewUrl: a.previewUrl || null,
    })),
    url: state.url,
    timestamp: Date.now(),
  });
  state.error = null;
  state.running = true;
  broadcastTabState(tabId);

  // Persist URL association in page history immediately
  recordHistoryEntry(state, state.url).catch(() => {});

  try {
    const res = await bridgeRequest('session.prompt', {
      sessionId: state.sessionId,
      text,
      attachments,
      context: {
        tabId: state.tabId,
        windowId: state.windowId,
        url: state.url,
        title: state.title,
        scope: state.scope,
        selection: usedSelection,
      },
    });

    const last = state.messages[state.messages.length - 1];
    if (last && last.role === 'assistant') {
      last.streaming = false;
      last.stopReason = res?.stopReason || 'end_turn';
    }
    if (res?.usage) {
      state.usage = { ...(state.usage || {}), turnUsage: res.usage };
    }
    state.running = false;
    state.pendingPermissions = [];
    recordHistoryEntry(state, state.url).catch(() => {});
    broadcastTabState(tabId);
  } catch (err) {
    const last = state.messages[state.messages.length - 1];
    if (last && last.role === 'assistant') last.streaming = false;
    state.running = false;
    state.pendingPermissions = [];
    if (err.code === -32000) {
      bridgeState = { ...bridgeState, status: 'auth_required', error: err.message };
      broadcastBridgeState();
    }
    state.error = err.message || String(err);
    broadcastTabState(tabId);
  }
}

// --- UI Port Handling (Sidebar & Full-Page Views) ---
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'agytab-ui') return;

  const meta = {
    viewId: `view_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    boundTabId: null,
    pinned: false,
  };
  uiPorts.set(port, meta);

  port.postMessage({ type: 'bridge.state', bridge: bridgeState, prefs: userPrefs });

  port.onMessage.addListener((msg) => {
    handleUiMessage(port, meta, msg).catch((err) => {
      try {
        port.postMessage({ type: 'ui.error', message: err.message || String(err) });
      } catch {}
    });
  });

  port.onDisconnect.addListener(() => {
    uiPorts.delete(port);
  });
});

async function handleUiMessage(port, meta, msg) {
  switch (msg.type) {
    case 'ui.attach': {
      let tabId = msg.tabId ? Number(msg.tabId) : null;
      meta.pinned = Boolean(msg.pinned);
      if (!tabId) {
        const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
        tabId = active?.id ?? null;
      }
      meta.boundTabId = tabId;
      await ensureBridgeInitialized().catch(() => {});
      if (tabId) {
        const state = await getOrCreateTabState(tabId);
        port.postMessage({ type: 'tab.state', state });
      }
      break;
    }

    case 'ui.reconnect': {
      if (nativePort) {
        try {
          nativePort.disconnect();
        } catch {}
        nativePort = null;
      }
      await ensureBridgeInitialized();
      if (meta.boundTabId) {
        const state = await getOrCreateTabState(meta.boundTabId);
        port.postMessage({ type: 'tab.state', state });
      }
      break;
    }

    case 'ui.authenticate': {
      await bridgeRequest('authenticate', { methodId: msg.methodId || 'oauth-personal' });
      bridgeState = { ...bridgeState, status: 'connected', error: null };
      broadcastBridgeState();
      if (meta.boundTabId) {
        const state = await getOrCreateTabState(meta.boundTabId);
        port.postMessage({ type: 'tab.state', state });
      }
      break;
    }

    case 'ui.send': {
      if (!meta.boundTabId) return;
      await sendPromptForTab(meta.boundTabId, {
        text: msg.text,
        attachments: msg.attachments || [],
        includeSelection: msg.includeSelection !== false,
      });
      break;
    }

    case 'ui.cancel': {
      if (!meta.boundTabId) return;
      const state = tabSessions.get(meta.boundTabId);
      if (state?.sessionId) {
        await bridgeRequest('session.cancel', { sessionId: state.sessionId });
        state.running = false;
        state.pendingPermissions = [];
        broadcastTabState(meta.boundTabId);
      }
      break;
    }

    case 'ui.newChat': {
      if (!meta.boundTabId) return;
      await resetTabSession(meta.boundTabId);
      break;
    }

    case 'ui.setConfig': {
      if (!meta.boundTabId) return;
      const state = await getOrCreateTabState(meta.boundTabId);
      if (msg.configId === 'model') await savePrefs({ model: msg.value });
      if (msg.configId === 'thought_level') await savePrefs({ thoughtLevel: msg.value });
      if (msg.configId === 'mode') await savePrefs({ mode: msg.value });

      if (state.sessionId) {
        const res = await bridgeRequest('session.setConfig', {
          sessionId: state.sessionId,
          configId: msg.configId,
          value: msg.value,
        });
        if (Array.isArray(res?.configOptions)) {
          state.configOptions = res.configOptions;
          cacheConfigOptions(res.configOptions).catch(() => {});
        }
      }
      if (Array.isArray(state.configOptions)) {
        const opt = state.configOptions.find((c) => c.id === msg.configId);
        if (opt) opt.currentValue = msg.value;
      }
      if (msg.configId === 'mode') {
        state.modes = { ...(state.modes || {}), currentModeId: msg.value };
      }
      broadcastTabState(meta.boundTabId);
      break;
    }

    case 'ui.setApprovalPolicy': {
      if (!meta.boundTabId) return;
      const state = await getOrCreateTabState(meta.boundTabId);
      state.approvalPolicy = msg.approvalPolicy;
      await savePrefs({ approvalPolicy: msg.approvalPolicy });
      if (state.sessionId) {
        await bridgeRequest('session.setApprovalPolicy', {
          sessionId: state.sessionId,
          approvalPolicy: msg.approvalPolicy,
        });
      }
      broadcastTabState(meta.boundTabId);
      break;
    }

    case 'ui.setScope': {
      if (!meta.boundTabId) return;
      const state = await getOrCreateTabState(meta.boundTabId);
      state.scope = msg.scope;
      await savePrefs({ scope: msg.scope });
      broadcastTabState(meta.boundTabId);
      break;
    }

    case 'ui.setTheme': {
      await savePrefs({ theme: msg.theme });
      broadcastBridgeState();
      break;
    }

    case 'ui.clearSelection': {
      if (!meta.boundTabId) return;
      const state = tabSessions.get(meta.boundTabId);
      if (state) {
        state.selection = '';
        broadcastTabState(meta.boundTabId);
      }
      break;
    }

    case 'ui.respondPermission': {
      if (!meta.boundTabId) return;
      const state = tabSessions.get(meta.boundTabId);
      if (state) {
        state.pendingPermissions = state.pendingPermissions.filter((p) => p.requestId !== msg.requestId);
        broadcastTabState(meta.boundTabId);
      }
      await bridgeRequest('permission.respond', {
        requestId: msg.requestId,
        optionId: msg.optionId,
      });
      break;
    }

    case 'ui.getHistory': {
      const all = await getHistoryList();
      const state = meta.boundTabId ? tabSessions.get(meta.boundTabId) : null;
      const currentUrl = state?.url || '';
      const forPage = all.filter((e) => currentUrl && (e.urls || []).includes(currentUrl));
      port.postMessage({
        type: 'history.list',
        forPage,
        recent: all.slice(0, 40),
        currentUrl,
      });
      break;
    }

    case 'ui.loadHistory': {
      if (!meta.boundTabId || !msg.sessionId) return;
      await loadHistorySessionIntoTab(meta.boundTabId, msg.sessionId);
      break;
    }

    case 'ui.openFullPage': {
      const targetTabId = meta.boundTabId;
      const url = chrome.runtime.getURL(`ui/sidebar.html?mode=full&tabId=${targetTabId || ''}`);
      await chrome.tabs.create({ url });
      break;
    }

    case 'ui.handoff': {
      if (!meta.boundTabId) return;
      const state = await getOrCreateTabState(meta.boundTabId);
      const res = await bridgeRequest('session.handoff', {
        sessionId: state.sessionId || '',
        conversationTitle: state.conversationTitle || '',
        pageTitle: state.title || '',
        url: state.url || '',
        selection: state.selection || '',
        messages: state.messages || [],
      });
      port.postMessage({ type: 'handoff.result', result: res });
      break;
    }

    case 'ui.openHub': {
      const res = await bridgeRequest('hub.open', {});
      if (res?.url) {
        // Reuse existing localhost Hub tab if open, otherwise create a new tab
        const baseOrigin = new URL(res.url).origin;
        const tabs = await chrome.tabs.query({});
        const existing = tabs.find((t) => (t.url || '').startsWith(baseOrigin));
        if (existing?.id) {
          await chrome.tabs.update(existing.id, { active: true });
          if (existing.windowId) {
            await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
          }
        } else {
          await chrome.tabs.create({ url: res.url });
        }
      }
      break;
    }

    case 'ui.openLink': {
      const url = msg.url;
      if (!url) return;
      if (msg.target === 'current' && meta.boundTabId) {
        await chrome.tabs.update(meta.boundTabId, { url });
      } else {
        await chrome.tabs.create({ url });
      }
      break;
    }
  }
}

// --- Chrome Tab & Selection Events ---
chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  for (const [port, meta] of uiPorts.entries()) {
    if (meta.pinned) continue;
    // Follow active tab in the same window (or any window if unbound)
    try {
      const boundTab = meta.boundTabId ? await chrome.tabs.get(meta.boundTabId).catch(() => null) : null;
      if (!boundTab || boundTab.windowId === windowId) {
        meta.boundTabId = tabId;
        const state = await getOrCreateTabState(tabId);
        port.postMessage({ type: 'tab.state', state });
      }
    } catch {}
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const state = tabSessions.get(tabId);
  if (!state) return;
  if (changeInfo.url || changeInfo.title || changeInfo.favIconUrl || changeInfo.status === 'complete') {
    state.url = tab.url || state.url;
    state.title = tab.title || state.title;
    state.favIconUrl = tab.favIconUrl || state.favIconUrl;
    state.restricted = isRestrictedUrl(tab.url);
    if (changeInfo.url) state.selection = '';
    broadcastTabState(tabId);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  const state = tabSessions.get(tabId);
  if (!state) return;
  // Keep session alive if a pinned full-page view is still viewing it
  const stillViewed = Array.from(uiPorts.values()).some((m) => m.pinned && m.boundTabId === tabId);
  if (!stillViewed) {
    if (state.sessionId) {
      unbindSessionFromTab(state.sessionId, tabId);
      bridgeRequest('session.close', { sessionId: state.sessionId }).catch(() => {});
    }
    tabSessions.delete(tabId);
  }
});

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === 'agytab.selectionChanged' && sender.tab?.id) {
    const tabId = sender.tab.id;
    const state = tabSessions.get(tabId);
    if (state) {
      state.selection = msg.text || '';
      broadcastTabState(tabId);
    }
  }
});

// --- Extension Lifecycle & Context Menu ---
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'agytab-quote-selection',
      title: 'Ask AgyTab about selection',
      contexts: ['selection'],
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== 'agytab-quote-selection' || !tab?.id) return;
  const state = await getOrCreateTabState(tab.id);
  state.selection = (info.selectionText || '').trim().slice(0, 8000);
  broadcastTabState(tab.id);
  try {
    await chrome.sidePanel.open({ tabId: tab.id });
  } catch {}
});

loadPrefs();
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
