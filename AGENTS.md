# Agent Installation Guide (`AGENTS.md`)

If a user gives you this repository (`https://github.com/xiaolongc226/agy-tab`) and asks you to install or set up **AgyTab**, follow these exact steps:

## Prerequisites Check

1. Check **Node.js 18+**:
   ```bash
   node --version
   ```
   (No `npm install` is required — AgyTab has zero external runtime dependencies.)
2. Check **Antigravity CLI (`agy`)**:
   ```bash
   which agy || ls ~/.local/bin/agy
   agy --version
   ```
   If `agy` is missing on macOS/Linux, install it with the official installer:
   ```bash
   curl -fsSL https://antigravity.google/cli/install.sh | bash
   ```
3. Check **Antigravity authentication**:
   ```bash
   agy login --status
   ```
   If not signed in, run `agy login` (or let the user sign in via Google OAuth in the browser / sidebar).

## Install & Verify

1. Clone this repository into a stable directory (do not delete it after installing, because Chrome loads `extension/` and `~/.agytab/run-host.sh` invokes `bridge/host.js` from this folder):
   ```bash
   git clone https://github.com/xiaolongc226/agy-tab.git ~/agy-tab
   cd ~/agy-tab
   ```
2. Register the Chrome Native Messaging Host:
   ```bash
   npm run install:host
   ```
   - This automatically creates `~/.agytab/run-host.sh` with absolute `node` and `agy` paths.
   - It registers `com.agytab.bridge.json` for Google Chrome (and Arc / Brave / Chrome Beta / Canary if present), automatically whitelisting both the unpacked Extension ID (`ekecnmffdcpegjcnbcgijmfmeceiejmc`) and the Chrome Web Store Extension ID (`cldclocaieajfgcbmkaimbcghokadich`).
   - If the user repackaged the extension with a custom Extension ID, pass `--ext-id=<CUSTOM_ID>`.
3. Verify the installation:
   ```bash
   npm test
   npm run install:host -- --check
   ```
4. Guide the user (or use browser controls if available) to load the unpacked extension in Chrome:
   - Open `chrome://extensions`
   - Enable **Developer mode**
   - Click **Load unpacked** and select `~/agy-tab/extension`
   - Pin **AgyTab** to the Chrome toolbar and click it to open the sidebar.
   - Confirm the status pill displays green **Antigravity** and test with `"Summarize this page"`.
