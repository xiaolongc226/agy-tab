/**
 * AgyTab Side Panel & Full-Page Agent UI controller.
 */
import { renderMarkdown, escapeHtml } from './markdown.js';

const params = new URLSearchParams(location.search);
const isFullMode = params.get('mode') === 'full';
const pinnedTabId = params.get('tabId') ? Number(params.get('tabId')) : null;

// DOM refs
const appEl = document.getElementById('app');
const statusPill = document.getElementById('statusPill');
const statusText = document.getElementById('statusText');
const btnHistory = document.getElementById('btnHistory');
const btnCloseHistory = document.getElementById('btnCloseHistory');
const btnNewChat = document.getElementById('btnNewChat');
const btnHandoff = document.getElementById('btnHandoff');
const btnExport = document.getElementById('btnExport');
const btnFullPage = document.getElementById('btnFullPage');
const btnTheme = document.getElementById('btnTheme');

const handoffBanner = document.getElementById('handoffBanner');
const handoffTitle = document.getElementById('handoffTitle');
const handoffDesc = document.getElementById('handoffDesc');
const btnCloseHandoff = document.getElementById('btnCloseHandoff');
const btnCopyHandoffPrompt = document.getElementById('btnCopyHandoffPrompt');
const btnCopyHandoffPath = document.getElementById('btnCopyHandoffPath');
const btnCopyCliResume = document.getElementById('btnCopyCliResume');
const btnOpenHubBanner = document.getElementById('btnOpenHubBanner');
const btnOpenHubDrawer = document.getElementById('btnOpenHubDrawer');

const tabContextPill = document.getElementById('tabContextPill');
const tabFavicon = document.getElementById('tabFavicon');
const tabTitle = document.getElementById('tabTitle');
const tabBadge = document.getElementById('tabBadge');
const usageBadge = document.getElementById('usageBadge');

const tabPopover = document.getElementById('tabPopover');
const popTabId = document.getElementById('popTabId');
const popUrl = document.getElementById('popUrl');
const popSession = document.getElementById('popSession');

const historyDrawer = document.getElementById('historyDrawer');
const historyForPage = document.getElementById('historyForPage');
const historyRecent = document.getElementById('historyRecent');

const chatStream = document.getElementById('chatStream');
const bridgeBanner = document.getElementById('bridgeBanner');
const bannerTitle = document.getElementById('bannerTitle');
const bannerDesc = document.getElementById('bannerDesc');
const btnBannerRetry = document.getElementById('btnBannerRetry');
const btnBannerLogin = document.getElementById('btnBannerLogin');
const emptyState = document.getElementById('emptyState');
const messagesList = document.getElementById('messagesList');
const permissionsList = document.getElementById('permissionsList');
const sessionError = document.getElementById('sessionError');

const selectionChip = document.getElementById('selectionChip');
const selectionChipText = document.getElementById('selectionChipText');
const btnExpandSelection = document.getElementById('btnExpandSelection');
const btnDismissSelection = document.getElementById('btnDismissSelection');

const attachmentsStrip = document.getElementById('attachmentsStrip');
const slashMenu = document.getElementById('slashMenu');
const composerBox = document.getElementById('composerBox');
const promptInput = document.getElementById('promptInput');
const btnAttach = document.getElementById('btnAttach');
const fileInput = document.getElementById('fileInput');
const modelSelect = document.getElementById('modelSelect');
const effortSelect = document.getElementById('effortSelect');
const approvalSelect = document.getElementById('approvalSelect');
const scopeSelect = document.getElementById('scopeSelect');
const btnPlanMode = document.getElementById('btnPlanMode');
const btnSend = document.getElementById('btnSend');
const iconSend = document.getElementById('iconSend');
const iconStop = document.getElementById('iconStop');

if (isFullMode) {
  appEl.classList.add('full-mode');
  btnFullPage.classList.add('hidden');
}

// Local UI state
let bridge = { status: 'connecting', serverInfo: null, error: null };
let prefs = { theme: 'system' };
let tabState = null;
let lastHandoff = null;
let attachments = [];
let includeSelection = true;
let lastDismissedSelection = '';

const port = chrome.runtime.connect({ name: 'agytab-ui' });

port.onMessage.addListener((msg) => {
  if (msg.type === 'bridge.state') {
    bridge = msg.bridge;
    if (msg.prefs) prefs = msg.prefs;
    applyTheme(prefs.theme);
    renderBridgeStatus();
  } else if (msg.type === 'tab.state') {
    tabState = msg.state;
    // Reset dismissed state when selection text changes
    if (tabState.selection && tabState.selection !== lastDismissedSelection) {
      includeSelection = true;
    }
    renderTabState();
  } else if (msg.type === 'history.list') {
    renderHistoryList(msg);
  } else if (msg.type === 'handoff.result') {
    showHandoffResult(msg.result);
  } else if (msg.type === 'ui.error') {
    sessionError.textContent = msg.message;
    sessionError.classList.remove('hidden');
  }
});

port.postMessage({
  type: 'ui.attach',
  tabId: pinnedTabId,
  pinned: isFullMode && Boolean(pinnedTabId),
});

// --- Theme ---
function applyTheme(theme) {
  if (theme === 'dark' || theme === 'light') {
    document.documentElement.setAttribute('data-theme', theme);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
}

btnTheme.addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme');
  const next = cur === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  port.postMessage({ type: 'ui.setTheme', theme: next });
});

// --- Bridge Status ---
function renderBridgeStatus() {
  statusPill.className = `status-pill status-${bridge.status}`;
  if (bridge.status === 'connected') {
    const ver = bridge.serverInfo?.version ? ` v${bridge.serverInfo.version}` : '';
    statusText.textContent = `Antigravity${ver}`;
    bridgeBanner.classList.add('hidden');
  } else if (bridge.status === 'connecting') {
    statusText.textContent = 'Connecting…';
    bridgeBanner.classList.add('hidden');
  } else if (bridge.status === 'auth_required') {
    statusText.textContent = 'Sign in required';
    bannerTitle.textContent = 'Sign in to Antigravity';
    bannerDesc.textContent =
      'Antigravity CLI needs authentication. Click Sign in below or run `agy login` in your terminal.';
    btnBannerLogin.classList.remove('hidden');
    bridgeBanner.classList.remove('hidden');
  } else {
    statusText.textContent = 'Disconnected';
    bannerTitle.textContent = 'Cannot reach local Antigravity bridge';
    bannerDesc.textContent =
      (bridge.error || 'Native messaging host not found.') +
      '\n\nRun `npm run install:host` inside the agy-tab folder, then click Reconnect.';
    btnBannerLogin.classList.add('hidden');
    bridgeBanner.classList.remove('hidden');
  }
}

statusPill.addEventListener('click', () => {
  if (bridge.status !== 'connected') {
    port.postMessage({ type: 'ui.reconnect' });
  }
});

btnBannerRetry.addEventListener('click', () => {
  port.postMessage({ type: 'ui.reconnect' });
});

btnBannerLogin.addEventListener('click', () => {
  port.postMessage({ type: 'ui.authenticate', methodId: 'oauth-personal' });
});

// --- Tab State & Messages Rendering ---
function formatToolSummary(tc) {
  const args = tc.args || {};
  switch (tc.name) {
    case 'browser_read_page':
      return `tab #${args.tabId ?? ''}`;
    case 'browser_list_tabs':
      return 'open tabs';
    case 'browser_get_selection':
      return `tab #${args.tabId ?? ''}`;
    case 'browser_click':
      return args.ref || args.selector || '';
    case 'browser_type':
      return `${args.ref || args.selector || ''} → "${String(args.text || '').slice(0, 28)}"`;
    case 'browser_scroll':
      return args.ref || args.direction || 'down';
    case 'browser_navigate':
      return args.url || args.action || '';
    case 'browser_open_tab':
      return args.url || '';
    case 'browser_highlight':
      return args.text ? `"${String(args.text).slice(0, 32)}"` : 'clear';
    case 'browser_screenshot':
      return `tab #${args.tabId ?? ''}`;
    default:
      return tc.title || '';
  }
}

function renderTabState() {
  if (!tabState) return;

  // Tab context bar
  tabTitle.textContent = tabState.title || tabState.url || 'Untitled Tab';
  if (tabState.favIconUrl && !tabState.restricted) {
    tabFavicon.src = tabState.favIconUrl;
    tabFavicon.classList.remove('hidden');
  } else {
    tabFavicon.classList.add('hidden');
  }
  if (tabState.restricted) {
    tabBadge.textContent = 'Browser page';
    tabBadge.classList.remove('hidden');
  } else {
    tabBadge.classList.add('hidden');
  }

  // Popover details
  popTabId.textContent = String(tabState.tabId ?? '—');
  popUrl.textContent = tabState.url || '—';
  popSession.textContent = tabState.sessionId ? tabState.sessionId.slice(0, 14) + '…' : 'Not started';

  // Context usage
  if (tabState.usage && tabState.usage.used > 0) {
    const pct = Math.min(100, Math.round((tabState.usage.used / (tabState.usage.size || 1048576)) * 100));
    const kUsed = (tabState.usage.used / 1000).toFixed(1);
    usageBadge.textContent = `${kUsed}k (${pct}%)`;
    usageBadge.classList.remove('hidden');
  } else {
    usageBadge.classList.add('hidden');
  }

  // Sync pickers from ACP configOptions
  syncConfigPickers();

  // Selection chip
  if (tabState.selection && includeSelection) {
    selectionChipText.textContent = tabState.selection;
    selectionChip.classList.remove('hidden');
  } else {
    selectionChip.classList.add('hidden');
  }

  // Messages
  const hasMessages = (tabState.messages || []).length > 0;
  emptyState.classList.toggle('hidden', hasMessages);

  const shouldStickBottom =
    chatStream.scrollHeight - chatStream.scrollTop - chatStream.clientHeight < 90;

  messagesList.innerHTML = '';
  for (const m of tabState.messages || []) {
    if (m.role === 'user') {
      const wrap = document.createElement('div');
      wrap.className = 'msg msg-user';
      const bubble = document.createElement('div');
      bubble.className = 'msg-user-bubble';
      if (m.quote) {
        const q = document.createElement('div');
        q.className = 'msg-quote';
        q.textContent = m.quote;
        bubble.appendChild(q);
      }
      if (Array.isArray(m.attachments) && m.attachments.length > 0) {
        const attRow = document.createElement('div');
        attRow.className = 'attachments-strip';
        attRow.style.marginBottom = '6px';
        for (const a of m.attachments) {
          const chip = document.createElement('span');
          chip.className = 'att-chip';
          chip.textContent = a.name;
          attRow.appendChild(chip);
        }
        bubble.appendChild(attRow);
      }
      const textNode = document.createElement('div');
      textNode.textContent = m.text;
      bubble.appendChild(textNode);
      wrap.appendChild(bubble);
      messagesList.appendChild(wrap);
    } else {
      const wrap = document.createElement('div');
      wrap.className = 'msg msg-assistant';

      if (m.thoughts) {
        const details = document.createElement('details');
        details.className = 'thought-box';
        const sum = document.createElement('summary');
        sum.innerHTML = `<span>Thinking</span>${m.streaming && !m.text ? '<span class="streaming-dot"></span>' : ''}`;
        const body = document.createElement('div');
        body.className = 'thought-content';
        body.textContent = m.thoughts;
        details.appendChild(sum);
        details.appendChild(body);
        wrap.appendChild(details);
      }

      if (Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
        const toolList = document.createElement('div');
        toolList.className = 'tool-list';
        for (const tc of m.toolCalls) {
          const d = document.createElement('details');
          d.className = 'tool-card';
          const status = tc.status || 'in_progress';
          const label = tc.isBrowserTool ? `Chrome · ${tc.name.replace(/^browser_/, '')}` : tc.name;
          d.innerHTML = `
            <summary>
              <span class="tool-card-left">
                <span class="tool-name">${escapeHtml(label)}</span>
                <span class="tool-summary">${escapeHtml(formatToolSummary(tc))}</span>
              </span>
              <span class="tool-status tool-status-${escapeHtml(status)}">${escapeHtml(status)}</span>
            </summary>
            <div class="tool-detail">${escapeHtml(
              JSON.stringify(tc.args || {}, null, 2) + (tc.output ? `\n\nResult:\n${tc.output}` : '')
            )}</div>
          `;
          toolList.appendChild(d);
        }
        wrap.appendChild(toolList);
      }

      const body = document.createElement('div');
      body.className = 'msg-assistant-body';
      if (m.text) {
        body.innerHTML = renderMarkdown(m.text) + (m.streaming ? '<span class="streaming-dot"></span>' : '');
      } else if (m.streaming) {
        body.innerHTML = '<span class="streaming-dot"></span>';
      }
      wrap.appendChild(body);

      if (!m.streaming && m.text) {
        const actions = document.createElement('div');
        actions.className = 'msg-actions';
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'msg-action-btn';
        copyBtn.textContent = 'Copy';
        copyBtn.addEventListener('click', () => {
          navigator.clipboard.writeText(m.text);
          copyBtn.textContent = 'Copied';
          setTimeout(() => (copyBtn.textContent = 'Copy'), 1200);
        });
        actions.appendChild(copyBtn);
        const handoffBtn = document.createElement('button');
        handoffBtn.type = 'button';
        handoffBtn.className = 'msg-action-btn';
        handoffBtn.textContent = 'Continue in Antigravity App';
        handoffBtn.addEventListener('click', () => {
          port.postMessage({ type: 'ui.handoff' });
        });
        actions.appendChild(handoffBtn);
        wrap.appendChild(actions);
      }

      messagesList.appendChild(wrap);
    }
  }

  // Permission Cards
  permissionsList.innerHTML = '';
  for (const perm of tabState.pendingPermissions || []) {
    const card = document.createElement('div');
    card.className = 'perm-card';
    const title = perm.toolCall?.isBrowserTool
      ? `Allow Chrome action: ${perm.toolCall.name}`
      : `Allow tool: ${perm.toolCall?.title || perm.toolCall?.name || 'Action'}`;
    card.innerHTML = `
      <div class="perm-head">${escapeHtml(title)}</div>
      <div class="perm-args">${escapeHtml(JSON.stringify(perm.toolCall?.args || {}, null, 2))}</div>
    `;
    const btnRow = document.createElement('div');
    btnRow.className = 'perm-actions';
    for (const opt of perm.options || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = opt.kind?.startsWith('allow') ? 'btn-primary' : 'btn-secondary';
      btn.textContent = opt.name || opt.optionId;
      btn.addEventListener('click', () => {
        port.postMessage({
          type: 'ui.respondPermission',
          requestId: perm.requestId,
          optionId: opt.optionId,
        });
      });
      btnRow.appendChild(btn);
    }
    card.appendChild(btnRow);
    permissionsList.appendChild(card);
  }

  // Error display
  if (tabState.error) {
    sessionError.textContent = tabState.error;
    sessionError.classList.remove('hidden');
  } else {
    sessionError.classList.add('hidden');
  }

  // Send/Stop button state
  if (tabState.running) {
    btnSend.classList.add('stopping');
    btnSend.title = 'Stop current response';
    iconSend.classList.add('hidden');
    iconStop.classList.remove('hidden');
  } else {
    btnSend.classList.remove('stopping');
    btnSend.title = 'Send message (Enter)';
    iconSend.classList.remove('hidden');
    iconStop.classList.add('hidden');
  }

  if (shouldStickBottom) {
    chatStream.scrollTop = chatStream.scrollHeight;
  }
}

function syncConfigPickers() {
  if (!tabState) return;
  const opts = tabState.configOptions || [];
  const modelOpt = opts.find((c) => c.id === 'model');
  if (modelOpt && Array.isArray(modelOpt.options)) {
    const sig = modelOpt.options.map((o) => o.value).join(',');
    if (modelSelect.dataset.sig !== sig) {
      modelSelect.dataset.sig = sig;
      modelSelect.innerHTML = '';
      for (const o of modelOpt.options) {
        const el = document.createElement('option');
        el.value = o.value;
        el.textContent = o.name;
        modelSelect.appendChild(el);
      }
    }
    if (modelOpt.currentValue) modelSelect.value = modelOpt.currentValue;
  }

  const effortOpt = opts.find((c) => c.id === 'thought_level');
  if (effortOpt && Array.isArray(effortOpt.options)) {
    const sig = effortOpt.options.map((o) => o.value).join(',');
    if (effortSelect.dataset.sig !== sig) {
      effortSelect.dataset.sig = sig;
      effortSelect.innerHTML = '';
      for (const o of effortOpt.options) {
        const el = document.createElement('option');
        el.value = o.value;
        el.textContent = o.name;
        effortSelect.appendChild(el);
      }
    }
    if (effortOpt.currentValue) effortSelect.value = effortOpt.currentValue;
    effortSelect.classList.remove('hidden');
  }

  const modeOpt = opts.find((c) => c.id === 'mode');
  const isPlan = (modeOpt?.currentValue || tabState.modes?.currentModeId) === 'plan';
  btnPlanMode.classList.toggle('active', isPlan);

  if (tabState.approvalPolicy) approvalSelect.value = tabState.approvalPolicy;
  if (tabState.scope) scopeSelect.value = tabState.scope;
}

// --- Delegated Clicks inside Chat Stream (Copy code + Smart Links) ---
chatStream.addEventListener('click', (e) => {
  const copyBtn = e.target.closest('[data-copy-code]');
  if (copyBtn) {
    const code = copyBtn.closest('.md-code-block')?.querySelector('pre code')?.textContent || '';
    navigator.clipboard.writeText(code);
    copyBtn.textContent = 'Copied';
    setTimeout(() => (copyBtn.textContent = 'Copy'), 1200);
    return;
  }

  const link = e.target.closest('a.md-link');
  if (link) {
    e.preventDefault();
    const target = e.metaKey || e.ctrlKey || e.shiftKey ? 'new' : link.dataset.navTarget || 'new';
    port.postMessage({ type: 'ui.openLink', url: link.href, target });
  }
});

// --- Composer & Sending ---
function resizePrompt() {
  promptInput.style.height = 'auto';
  promptInput.style.height = Math.min(promptInput.scrollHeight, 150) + 'px';
}

function sendCurrentPrompt(overrideText) {
  const text = (overrideText !== undefined ? overrideText : promptInput.value).trim();
  if (!text && attachments.length === 0) return;

  // Local shortcuts
  if (text === '/clear' || text === '/new') {
    promptInput.value = '';
    resizePrompt();
    port.postMessage({ type: 'ui.newChat' });
    return;
  }

  port.postMessage({
    type: 'ui.send',
    text: text || 'Please examine the attached file(s).',
    attachments: [...attachments],
    includeSelection,
  });

  if (overrideText === undefined) {
    promptInput.value = '';
    resizePrompt();
  }
  attachments = [];
  renderAttachments();
  slashMenu.classList.add('hidden');
}

btnSend.addEventListener('click', () => {
  if (tabState?.running) {
    port.postMessage({ type: 'ui.cancel' });
  } else {
    sendCurrentPrompt();
  }
});

promptInput.addEventListener('input', () => {
  resizePrompt();
  updateSlashMenu();
});

promptInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!tabState?.running) {
      sendCurrentPrompt();
    }
  } else if (e.key === 'Escape') {
    slashMenu.classList.add('hidden');
    tabPopover.classList.add('hidden');
    historyDrawer.classList.add('hidden');
  }
});

// Slash command autocomplete
function updateSlashMenu() {
  const val = promptInput.value;
  if (!val.startsWith('/') || val.includes(' ')) {
    slashMenu.classList.add('hidden');
    return;
  }
  const query = val.slice(1).toLowerCase();
  const baseCommands = [
    { name: 'clear', description: 'Start a fresh conversation for this tab' },
    { name: 'plan', description: 'Plan carefully before taking actions' },
    { name: 'compact', description: 'Compact conversation history to free context' },
  ];
  const remote = (tabState?.availableCommands || []).filter(
    (c) => !baseCommands.some((b) => b.name === c.name)
  );
  const matches = [...baseCommands, ...remote]
    .filter((c) => c.name.toLowerCase().includes(query))
    .slice(0, 8);

  if (matches.length === 0) {
    slashMenu.classList.add('hidden');
    return;
  }

  slashMenu.innerHTML = '';
  for (const cmd of matches) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'slash-item';
    btn.innerHTML = `<span class="slash-cmd">/${escapeHtml(cmd.name)}</span><span class="slash-desc">${escapeHtml(cmd.description || '')}</span>`;
    btn.addEventListener('click', () => {
      promptInput.value = `/${cmd.name} `;
      slashMenu.classList.add('hidden');
      promptInput.focus();
    });
    slashMenu.appendChild(btn);
  }
  slashMenu.classList.remove('hidden');
}

// Starter prompt buttons
document.querySelectorAll('.starter-card').forEach((card) => {
  card.addEventListener('click', () => {
    const prompt = card.dataset.prompt;
    if (prompt) sendCurrentPrompt(prompt);
  });
});

// Selection chip controls
btnExpandSelection.addEventListener('click', () => {
  const expanded = selectionChip.classList.toggle('expanded');
  btnExpandSelection.textContent = expanded ? 'Collapse' : 'Expand';
});

btnDismissSelection.addEventListener('click', () => {
  includeSelection = false;
  lastDismissedSelection = tabState?.selection || '';
  selectionChip.classList.add('hidden');
});

// --- Attachments (upload, paste image, drag & drop) ---
async function addFiles(fileList) {
  for (const file of Array.from(fileList || [])) {
    if (file.size > 10 * 1024 * 1024) continue;
    if (file.type.startsWith('image/')) {
      const dataUrl = await readAsDataUrl(file);
      const base64 = dataUrl.split(',')[1] || '';
      attachments.push({
        name: file.name || 'image.png',
        kind: 'image',
        mimeType: file.type,
        dataBase64: base64,
        previewUrl: dataUrl,
      });
    } else {
      const textContent = await readAsText(file);
      attachments.push({
        name: file.name,
        kind: 'file',
        mimeType: file.type || 'text/plain',
        textContent,
      });
    }
  }
  renderAttachments();
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

function readAsText(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = reject;
    r.readAsText(file);
  });
}

function renderAttachments() {
  if (attachments.length === 0) {
    attachmentsStrip.classList.add('hidden');
    attachmentsStrip.innerHTML = '';
    return;
  }
  attachmentsStrip.classList.remove('hidden');
  attachmentsStrip.innerHTML = '';
  attachments.forEach((att, idx) => {
    const chip = document.createElement('span');
    chip.className = 'att-chip';
    if (att.kind === 'image' && att.previewUrl) {
      const img = document.createElement('img');
      img.src = att.previewUrl;
      img.className = 'att-thumb';
      chip.appendChild(img);
    }
    const name = document.createElement('span');
    name.className = 'att-name';
    name.textContent = att.name;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'att-remove';
    rm.innerHTML = '&times;';
    rm.addEventListener('click', () => {
      attachments.splice(idx, 1);
      renderAttachments();
    });
    chip.appendChild(name);
    chip.appendChild(rm);
    attachmentsStrip.appendChild(chip);
  });
}

btnAttach.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  addFiles(fileInput.files);
  fileInput.value = '';
});

promptInput.addEventListener('paste', (e) => {
  const files = Array.from(e.clipboardData?.files || []);
  if (files.length > 0) {
    e.preventDefault();
    addFiles(files);
  }
});

composerBox.addEventListener('dragover', (e) => {
  e.preventDefault();
  composerBox.classList.add('drag-over');
});
composerBox.addEventListener('dragleave', () => composerBox.classList.remove('drag-over'));
composerBox.addEventListener('drop', (e) => {
  e.preventDefault();
  composerBox.classList.remove('drag-over');
  addFiles(e.dataTransfer?.files);
});

// --- Toolbar Pickers ---
modelSelect.addEventListener('change', () => {
  port.postMessage({ type: 'ui.setConfig', configId: 'model', value: modelSelect.value });
});

effortSelect.addEventListener('change', () => {
  port.postMessage({ type: 'ui.setConfig', configId: 'thought_level', value: effortSelect.value });
});

approvalSelect.addEventListener('change', () => {
  port.postMessage({ type: 'ui.setApprovalPolicy', approvalPolicy: approvalSelect.value });
});

scopeSelect.addEventListener('change', () => {
  port.postMessage({ type: 'ui.setScope', scope: scopeSelect.value });
});

btnPlanMode.addEventListener('click', () => {
  const nextMode = btnPlanMode.classList.contains('active') ? 'default' : 'plan';
  port.postMessage({ type: 'ui.setConfig', configId: 'mode', value: nextMode });
});

// --- Header Controls & Popovers ---
btnNewChat.addEventListener('click', () => {
  port.postMessage({ type: 'ui.newChat' });
});

btnHandoff.addEventListener('click', () => {
  port.postMessage({ type: 'ui.handoff' });
});

function showHandoffResult(res) {
  if (!res?.ok) return;
  lastHandoff = res;
  // Also copy via browser clipboard API as cross-platform fallback
  if (res.handoffPrompt && !res.copiedToClipboard) {
    navigator.clipboard.writeText(res.handoffPrompt).catch(() => {});
  }
  handoffTitle.textContent = res.appLaunched
    ? 'Switched to Antigravity App — press ⌘V to paste'
    : 'Handoff file saved & prompt copied';
  handoffDesc.textContent = `Context saved to:\n${res.filePath}`;
  handoffBanner.classList.remove('hidden');
  chatStream.scrollTop = 0;
}

btnCloseHandoff.addEventListener('click', () => handoffBanner.classList.add('hidden'));

btnCopyHandoffPrompt.addEventListener('click', () => {
  if (!lastHandoff?.handoffPrompt) return;
  navigator.clipboard.writeText(lastHandoff.handoffPrompt);
  btnCopyHandoffPrompt.textContent = 'Copied!';
  setTimeout(() => (btnCopyHandoffPrompt.textContent = 'Copy Prompt'), 1200);
});

btnCopyHandoffPath.addEventListener('click', () => {
  if (!lastHandoff?.filePath) return;
  navigator.clipboard.writeText(lastHandoff.filePath);
  btnCopyHandoffPath.textContent = 'Copied!';
  setTimeout(() => (btnCopyHandoffPath.textContent = 'Copy Path'), 1200);
});

btnCopyCliResume.addEventListener('click', () => {
  if (!lastHandoff?.cliResumeCommand) return;
  navigator.clipboard.writeText(lastHandoff.cliResumeCommand);
  btnCopyCliResume.textContent = 'Copied!';
  setTimeout(() => (btnCopyCliResume.textContent = 'CLI Resume'), 1200);
});

function openAntigravityHub(btn) {
  const prevText = btn.textContent;
  btn.textContent = 'Opening…';
  btn.disabled = true;
  port.postMessage({ type: 'ui.openHub' });
  setTimeout(() => {
    btn.textContent = prevText;
    btn.disabled = false;
  }, 2200);
}

btnOpenHubBanner.addEventListener('click', () => openAntigravityHub(btnOpenHubBanner));
btnOpenHubDrawer.addEventListener('click', () => {
  openAntigravityHub(btnOpenHubDrawer);
  historyDrawer.classList.add('hidden');
});

btnFullPage.addEventListener('click', () => {
  port.postMessage({ type: 'ui.openFullPage' });
});

btnExport.addEventListener('click', () => {
  if (!tabState || !(tabState.messages || []).length) return;
  const lines = [
    `# ${tabState.conversationTitle || tabState.title || 'AgyTab Conversation'}`,
    '',
    `- URL: ${tabState.url || 'N/A'}`,
    `- Exported: ${new Date().toISOString()}`,
    '',
    '---',
    '',
  ];
  for (const m of tabState.messages) {
    lines.push(`## ${m.role === 'user' ? 'User' : 'Antigravity'}`);
    if (m.quote) lines.push(`> ${m.quote.replace(/\n/g, '\n> ')}\n`);
    lines.push(m.text || '');
    lines.push('');
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `agytab-${Date.now()}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

tabContextPill.addEventListener('click', () => {
  tabPopover.classList.toggle('hidden');
});

btnHistory.addEventListener('click', () => {
  const opening = historyDrawer.classList.contains('hidden');
  historyDrawer.classList.toggle('hidden', !opening);
  if (opening) {
    port.postMessage({ type: 'ui.getHistory' });
  }
});

btnCloseHistory.addEventListener('click', () => historyDrawer.classList.add('hidden'));

function renderHistoryList({ forPage = [], recent = [] }) {
  const renderBucket = (container, items, emptyText) => {
    container.innerHTML = '';
    if (!items.length) {
      container.innerHTML = `<div class="history-empty">${escapeHtml(emptyText)}</div>`;
      return;
    }
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'history-item' + (tabState?.sessionId === item.sessionId ? ' active' : '');
      const dateStr = item.updatedAt ? new Date(item.updatedAt).toLocaleString() : '';
      btn.innerHTML = `
        <span class="history-item-title">${escapeHtml(item.title || 'Untitled')}</span>
        <span class="history-item-meta">${escapeHtml(dateStr)} · ${escapeHtml(item.pageTitle || item.lastUrl || '')}</span>
      `;
      btn.addEventListener('click', () => {
        port.postMessage({ type: 'ui.loadHistory', sessionId: item.sessionId });
        historyDrawer.classList.add('hidden');
      });
      container.appendChild(btn);
    }
  };

  renderBucket(historyForPage, forPage, 'No saved chats for this URL yet.');
  renderBucket(historyRecent, recent, 'No recent chats yet.');
}
