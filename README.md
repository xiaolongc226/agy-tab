# AgyTab — Antigravity in Every Tab

**Your Google Antigravity agent in every Chrome tab.**

**AgyTab** 是 Google Antigravity 版的 [Tabgent](https://github.com/FibonaAI/tabgent)：一个开源 Chrome Manifest V3 侧边栏扩展，直接通过官方 `agy acp`（Agent Client Protocol）与你本机已登录的 Google Antigravity 账号相连，**无需额外配置 API Key**、**无任何云端中转服务器**、**零第三方 npm 依赖**。

---

## 一键交给你的 Agent 安装（推荐 / Agent-Ready）

直接把下面这段提示词发给你的 AI Agent（Antigravity / Codex / Claude Code 等），即可自动完成环境检查、克隆与本机桥接安装：

```text
请帮我安装 AgyTab（https://github.com/xiaolongc226/agy-tab）：

1. 检查本机是否已安装 Node.js 18+ 和 Antigravity CLI（agy）；如果缺少 agy，请使用官方脚本安装（curl -fsSL https://antigravity.google/cli/install.sh | bash），并运行 `agy login --status` 确认登录状态。
2. 将仓库克隆到稳定的本地目录（例如 ~/agy-tab），阅读仓库内的 AGENTS.md。
3. 在仓库目录运行 `npm run install:host` 和 `npm test` 验证本机 Native Messaging Host 与测试通过。
4. 引导我打开 chrome://extensions 开启开发者模式，点击「加载已解压的扩展程序」选择 ~/agy-tab/extension，并确认侧边栏显示绿色 Antigravity 连接状态。
```

> 也可以直接把仓库链接 `https://github.com/xiaolongc226/agy-tab` 发给你的 Agent 说“帮我安装这个插件”，仓库内置了 [AGENTS.md](AGENTS.md) 供 Agent 自动遵循。

---

## 手动快速安装（macOS / Linux）

### 前置要求
- **Google Chrome**（或 Arc / Brave / Edge）
- **Node.js 18+**（无需 `npm install`）
- **Antigravity CLI (`agy`)** 且已登录：
  ```bash
  curl -fsSL https://antigravity.google/cli/install.sh | bash
  agy login --status
  ```

### 安装步骤
1. 克隆仓库到稳定目录：
   ```bash
   git clone https://github.com/xiaolongc226/agy-tab.git ~/agy-tab
   cd ~/agy-tab
   ```
2. 注册 Chrome Native Messaging Host（macOS 也可直接双击 `Install.command`）：
   ```bash
   npm run install:host
   ```
   > 脚本会自动同时注册本地解压版扩展 ID 与 Chrome 应用商店正式版 ID（`cldclocaieajfgcbmkaimbcghokadich`），两种安装方式均可开箱即用。
3. 打开 Chrome 访问 `chrome://extensions`，开启右上角 **开发者模式（Developer mode）**。
4. 点击 **加载已解压的扩展程序（Load unpacked）**，选择 `~/agy-tab/extension`。
5. 将 **AgyTab** 固定到工具栏，点击图标打开侧边栏，看到绿色 **Antigravity** 状态胶囊后，试试发送：**“总结这个页面”**。

---

## 核心特性

- **按 Tab 隔离会话**：每个浏览器标签页拥有独立的 Antigravity 会话，切换标签页自动切换对应对话；支持一键在完整标签页中展开会话。
- **实时页面与多标签页上下文**：自动感知当前页标题、URL、划词选区（支持右键菜单 `Ask AgyTab about selection`），可跨 Tab 对比信息。
- **受控 Chrome 浏览器工具（Embedded Streamable HTTP MCP）**：
  - `browser_read_page`：提取正文、标题与交互元素引用（`@e1`, `@e2`, ...）
  - `browser_list_tabs`：列出允许范围内的打开标签页
  - `browser_get_selection`：获取页面划词选区与上下文
  - `browser_click` / `browser_type` / `browser_scroll`：点击（带动画波纹提示）、表单输入（兼容 React/Vue）、滚动
  - `browser_navigate` / `browser_open_tab`：页面跳转与新建标签页
  - `browser_highlight`：直接在网页正文中高亮关键句子并附加悬停批注
  - `browser_screenshot`：截取当前可见页面 PNG 供多模态模型直接查看
- **权限与作用域控制**：
  - 审批策略：`Safe Auto`（自动放行只读浏览工具，点击/输入/跳转及本机命令弹窗确认）、`Ask`（全部确认）、`Full`（全部自动放行）
  - 标签页作用域：`This Tab`（仅当前页）、`Window`（当前窗口，默认）、`All`（所有窗口）
- **模型、思考深度与模式切换**：动态读取你账号可用的 Antigravity 模型、Thinking Level（Low / Medium / High / Extra）以及 Plan 模式。
- **页面会话历史与附件**：按 URL 索引保存历史会话（随时恢复），支持拖拽/粘贴截图和文件附件，支持一键导出 Markdown。

---

## 架构

```text
Chrome Side Panel (extension/ui/)
  ↕ chrome.runtime.Port
Extension Service Worker (extension/background.js + browser-tools.js)
  ↕ Chrome Native Messaging (stdin/stdout 4-byte length-prefixed JSON)
Local Node.js Bridge (bridge/host.js + bridge-core.js)
  ↕ ACP JSON-RPC over stdio           ↕ Streamable HTTP MCP (127.0.0.1 + Bearer Token)
agy acp --sandbox  ←──────────────────┘
```

---

## 开发、打包与测试

```bash
# 运行单元测试
npm test

# 运行真实端到端测试（拉起本机 Native Host -> 真实 agy acp -> 真实 MCP 浏览器工具闭环）
npm run test:e2e

# 打包 Chrome 应用商店上传包与商店素材（输出到 dist/）
npm run package:cws

# 检查本机安装状态
npm run install:host -- --check

# 卸载本机 Native Messaging Host
npm run uninstall:host
```

日志文件位于 `~/Library/Logs/AgyTab/bridge.log`。隐私说明见 [PRIVACY.md](PRIVACY.md)。

## License

[MIT](LICENSE)
