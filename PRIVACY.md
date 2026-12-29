# Privacy Policy for AgyTab

Last updated: December 29, 2026

## Overview

**AgyTab** is an open-source Chrome extension that connects your browser sidebar to your locally installed **Google Antigravity CLI (`agy acp`)** over Chrome Native Messaging.

AgyTab does **not** operate any cloud server, telemetry endpoint, analytics service, or third-party data broker.

## Data Flow

1. **Local-only bridge**: The Chrome extension communicates solely with the local Native Messaging Host (`com.agytab.bridge`) running on your own computer. The local bridge starts `agy acp` and an authenticated loopback-only (`127.0.0.1`) MCP server.
2. **Data sent to your Antigravity account**: When you submit a message or approve a browser tool call, the extension sends your prompt, active tab metadata (URL, title), explicitly requested page content/screenshots, selected text, and any files you attach to your locally authenticated Google Antigravity CLI session. That data is processed by Google Antigravity according to your Google Account / Workspace / Enterprise terms.
3. **Local browser storage**: Conversation history indexes (session IDs, titles, associated URLs) and UI preferences (model, thinking level, approval mode, scope, theme) are stored locally in `chrome.storage.local` on your device.

## Chrome Permissions Used

- `sidePanel`: Renders the AgyTab chat sidebar alongside web pages.
- `tabs` & `activeTab`: Identifies the active tab and (within your chosen scope) lists open tabs for multi-tab comparison and navigation.
- `scripting` & `<all_urls>`: Injects the lightweight page bridge script to extract readable text, tag interactive elements, track selected text quotes, highlight passages, and execute user-approved form/click actions.
- `storage`: Persists local UI preferences and page conversation history indexes.
- `nativeMessaging`: Communicates securely with the local `com.agytab.bridge` host on your machine.
- `contextMenus`: Adds the "Ask AgyTab about selection" right-click menu item.

## User Control

- Every browser action is restricted by your chosen tab scope (**This Tab**, **Window**, or **All**).
- By default (**Safe Auto**), mutating actions (clicks, typing, navigation, opening tabs) and local commands require your explicit approval in the sidebar before running.
- You can clear local data at any time by removing the extension and running `npm run uninstall:host`.

## Contact

Source code and issue tracker: https://github.com/xiaolongc226/agy-tab
