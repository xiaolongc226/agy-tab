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

1. Clone this repository into a stable directory (do not delete it after installing, because `~/.agytab/run-host.sh` invokes `bridge/host.js` from this folder, and unpacked Chrome installs load `extension/` from here):
   ```bash
   git clone https://github.com/xiaolongc226/agy-tab.git ~/agy-tab
   cd ~/agy-tab
   ```
2. Register the Chrome Native Messaging Host:
   ```bash
   npm run install:host
   ```
   - Creates `~/.agytab/run-host.sh` with absolute `node` and `agy` paths.
   - Registers `com.agytab.bridge.json` for Google Chrome (and Arc / Brave / Chrome Beta / Canary if present), automatically whitelisting both:
     - Unpacked Extension ID: `ekecnmffdcpegjcnbcgijmfmeceiejmc`
     - Chrome Web Store Extension ID: `cldclocaieajfgcbmkaimbcghokadich`
   - If the user repackaged the extension with a custom Extension ID, pass `--ext-id=<CUSTOM_ID>`.
3. Verify the installation:
   ```bash
   npm test
   npm run install:host -- --check
   ```
4. Guide the user to install the Chrome extension (either option works immediately with the registered host):
   - **Option A — Chrome Web Store** (once approved/published):
     Open `https://chromewebstore.google.com/detail/cldclocaieajfgcbmkaimbcghokadich` and click **Add to Chrome**.
   - **Option B — Load unpacked** (available immediately):
     - Open `chrome://extensions`
     - Enable **Developer mode**
     - Click **Load unpacked** and select `~/agy-tab/extension`
   - Pin **AgyTab** to the Chrome toolbar, click it to open the sidebar, confirm the status pill shows green **Antigravity**, and test with `"Summarize this page"`.

## Notes for Agents
- Conversations created in AgyTab are persisted in Antigravity CLI (`agy acp`) under `~/.agytab/workspace` (accessible in AgyTab's History Drawer or via `cd ~/.agytab/workspace && agy` -> `/resume`), and do not live-sync with the Antigravity Desktop App sidebar.
- AgyTab is inspired by [FibonaAI/tabgent](https://github.com/FibonaAI/tabgent) (MIT).
