/**
 * Scoped Chrome browser tool executor for AgyTab.
 * Validates scope on every tool invocation before touching Chrome tabs or DOM.
 */

const BLOCKED_URL_PREFIXES = [
  'chrome://',
  'chrome-extension://',
  'edge://',
  'brave://',
  'devtools://',
  'about:',
  'view-source:',
  'javascript:',
];

export function isRestrictedUrl(url) {
  if (!url) return true;
  const lower = url.toLowerCase();
  return BLOCKED_URL_PREFIXES.some((p) => lower.startsWith(p));
}

export function isHttpUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

async function getTabOrThrow(tabId) {
  if (!Number.isInteger(tabId)) {
    throw new Error(`Explicit integer tabId is required (got ${JSON.stringify(tabId)})`);
  }
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    throw new Error(`Tab ${tabId} does not exist or was closed.`);
  }
}

async function assertTabInScope(targetTab, anchorTabId, scope) {
  if (scope === 'all-windows') return;
  if (!anchorTabId) return;

  if (scope === 'current-tab') {
    if (targetTab.id !== anchorTabId) {
      throw new Error(
        `Scope violation: current scope is "current-tab" (tab ${anchorTabId}), cannot access tab ${targetTab.id}.`
      );
    }
    return;
  }

  // Default: 'current-window'
  try {
    const anchorTab = await chrome.tabs.get(anchorTabId);
    if (targetTab.windowId !== anchorTab.windowId) {
      throw new Error(
        `Scope violation: current scope is "current-window" (window ${anchorTab.windowId}), cannot access tab ${targetTab.id} in window ${targetTab.windowId}.`
      );
    }
  } catch (err) {
    if (String(err.message).startsWith('Scope violation')) throw err;
    // Anchor tab closed; allow fallback only if target tab exists
  }
}

async function ensureContentScript(tabId) {
  try {
    const pong = await chrome.tabs.sendMessage(tabId, { type: 'agytab.ping' });
    if (pong?.ok) return;
  } catch {
    // Inject page-bridge dynamically for tabs opened before extension install/reload
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/page-bridge.js'],
    });
  }
}

async function sendToPage(tabId, action, payload = {}) {
  const tab = await getTabOrThrow(tabId);
  if (isRestrictedUrl(tab.url)) {
    throw new Error(`Cannot inspect or interact with restricted browser page: ${tab.url || 'unknown'}`);
  }
  await ensureContentScript(tabId);
  const res = await chrome.tabs.sendMessage(tabId, { type: 'agytab.action', action, payload });
  if (!res) throw new Error(`No response from page script on tab ${tabId}`);
  if (res.error) throw new Error(res.error);
  return res.result;
}

export async function executeBrowserTool({ toolName, args = {}, anchorTabId, scope = 'current-window' }) {
  const tabId = args.tabId !== undefined ? Number(args.tabId) : anchorTabId;

  switch (toolName) {
    case 'browser_list_tabs': {
      const anchorTab = await getTabOrThrow(tabId);
      await assertTabInScope(anchorTab, anchorTabId, scope);
      let tabs;
      if (scope === 'current-tab') {
        tabs = [anchorTab];
      } else if (scope === 'all-windows') {
        tabs = await chrome.tabs.query({});
      } else {
        tabs = await chrome.tabs.query({ windowId: anchorTab.windowId });
      }
      return {
        scope,
        anchorTabId,
        tabs: tabs.map((t) => ({
          tabId: t.id,
          windowId: t.windowId,
          title: t.title || 'Untitled',
          url: t.url || '',
          active: Boolean(t.active),
          pinned: Boolean(t.pinned),
          restricted: isRestrictedUrl(t.url),
        })),
      };
    }

    case 'browser_read_page': {
      const tab = await getTabOrThrow(tabId);
      await assertTabInScope(tab, anchorTabId, scope);
      const result = await sendToPage(tab.id, 'readPage', {
        maxChars: Math.min(Number(args.maxChars) || 24000, 60000),
        includeInteractive: args.includeInteractive !== false,
      });
      return { tabId: tab.id, windowId: tab.windowId, ...result };
    }

    case 'browser_get_selection': {
      const tab = await getTabOrThrow(tabId);
      await assertTabInScope(tab, anchorTabId, scope);
      const result = await sendToPage(tab.id, 'getSelection', {});
      return { tabId: tab.id, ...result };
    }

    case 'browser_click': {
      const tab = await getTabOrThrow(tabId);
      await assertTabInScope(tab, anchorTabId, scope);
      const result = await sendToPage(tab.id, 'click', {
        ref: args.ref,
        selector: args.selector,
      });
      return { tabId: tab.id, ...result };
    }

    case 'browser_type': {
      const tab = await getTabOrThrow(tabId);
      await assertTabInScope(tab, anchorTabId, scope);
      const result = await sendToPage(tab.id, 'type', {
        ref: args.ref,
        selector: args.selector,
        text: args.text ?? '',
        clear: args.clear !== false,
        submit: Boolean(args.submit),
      });
      return { tabId: tab.id, ...result };
    }

    case 'browser_scroll': {
      const tab = await getTabOrThrow(tabId);
      await assertTabInScope(tab, anchorTabId, scope);
      const result = await sendToPage(tab.id, 'scroll', {
        direction: args.direction || 'down',
        amount: Number(args.amount) || 600,
        ref: args.ref,
      });
      return { tabId: tab.id, ...result };
    }

    case 'browser_navigate': {
      const tab = await getTabOrThrow(tabId);
      await assertTabInScope(tab, anchorTabId, scope);
      const action = args.action || (args.url ? 'goto' : 'reload');
      if (action === 'goto') {
        if (!isHttpUrl(args.url)) {
          throw new Error(`Only http:// and https:// URLs are allowed (got "${args.url}")`);
        }
        const updated = await chrome.tabs.update(tab.id, { url: args.url });
        return { tabId: updated.id, action: 'goto', url: args.url, status: updated.status };
      }
      if (action === 'back') {
        await chrome.tabs.goBack(tab.id);
        return { tabId: tab.id, action: 'back' };
      }
      if (action === 'forward') {
        await chrome.tabs.goForward(tab.id);
        return { tabId: tab.id, action: 'forward' };
      }
      if (action === 'reload') {
        await chrome.tabs.reload(tab.id);
        return { tabId: tab.id, action: 'reload' };
      }
      throw new Error(`Unknown navigate action: ${action}`);
    }

    case 'browser_open_tab': {
      const anchorTab = await getTabOrThrow(tabId);
      await assertTabInScope(anchorTab, anchorTabId, scope);
      if (scope === 'current-tab') {
        throw new Error('Scope violation: cannot open a new tab when scope is "current-tab".');
      }
      if (!isHttpUrl(args.url)) {
        throw new Error(`Only http:// and https:// URLs are allowed (got "${args.url}")`);
      }
      const created = await chrome.tabs.create({
        windowId: anchorTab.windowId,
        url: args.url,
        active: Boolean(args.active),
        openerTabId: anchorTab.id,
      });
      return {
        tabId: created.id,
        windowId: created.windowId,
        url: args.url,
        active: Boolean(created.active),
      };
    }

    case 'browser_highlight': {
      const tab = await getTabOrThrow(tabId);
      await assertTabInScope(tab, anchorTabId, scope);
      const result = await sendToPage(tab.id, 'highlight', {
        text: args.text || '',
        note: args.note || '',
        clear: Boolean(args.clear),
      });
      return { tabId: tab.id, ...result };
    }

    case 'browser_screenshot': {
      const tab = await getTabOrThrow(tabId);
      await assertTabInScope(tab, anchorTabId, scope);
      if (isRestrictedUrl(tab.url)) {
        throw new Error(`Cannot screenshot restricted browser page: ${tab.url || 'unknown'}`);
      }
      // captureVisibleTab captures the active tab of the given window
      if (!tab.active) {
        await chrome.tabs.update(tab.id, { active: true });
        await new Promise((r) => setTimeout(r, 150));
      }
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
      return {
        tabId: tab.id,
        title: tab.title || '',
        url: tab.url || '',
        mimeType: 'image/png',
        dataBase64: base64,
      };
    }

    default:
      throw new Error(`Unsupported browser tool: ${toolName}`);
  }
}
