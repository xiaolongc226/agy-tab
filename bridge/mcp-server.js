/**
 * Embedded loopback Streamable HTTP MCP server exposing scoped Chrome browser tools
 * directly to `agy acp` sessions.
 */
import http from 'node:http';
import crypto from 'node:crypto';

export const CHROME_BROWSER_TOOLS = [
  {
    name: 'browser_list_tabs',
    description:
      'List open Chrome tabs within the allowed scope (current tab, current window, or all windows). Returns tabId, windowId, title, url, active, and pinned flags. Use this to compare multiple tabs or find another tab to inspect.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Anchor tabId from the current browser context.',
        },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'browser_read_page',
    description:
      'Read the live content of a Chrome tab: page title, URL, headings, clean body text, links, and interactive elements tagged with stable reference IDs (@e1, @e2, ...). Always pass an explicit tabId.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target Chrome tabId to read.',
        },
        maxChars: {
          type: 'integer',
          description: 'Maximum text characters to return (default 24000, max 60000).',
        },
        includeInteractive: {
          type: 'boolean',
          description: 'Include interactive element refs (@e1, @e2, ...) for clicking/typing (default true).',
        },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'browser_get_selection',
    description:
      'Get the currently highlighted text selection and surrounding paragraph context from a Chrome tab.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target Chrome tabId.',
        },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'browser_click',
    description:
      'Click an element on a Chrome tab using an interactive ref from browser_read_page (e.g. "@e3") or a CSS selector.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target Chrome tabId.',
        },
        ref: {
          type: 'string',
          description: 'Interactive element reference returned by browser_read_page, e.g. "@e3" or "e3".',
        },
        selector: {
          type: 'string',
          description: 'Fallback CSS selector if ref is not used.',
        },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'browser_type',
    description:
      'Type or fill text into an input, textarea, select, or contenteditable element on a Chrome tab.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target Chrome tabId.',
        },
        ref: {
          type: 'string',
          description: 'Interactive element ref from browser_read_page (e.g. "@e5").',
        },
        selector: {
          type: 'string',
          description: 'Fallback CSS selector if ref is not used.',
        },
        text: {
          type: 'string',
          description: 'Text value to type/fill.',
        },
        clear: {
          type: 'boolean',
          description: 'Clear existing text before typing (default true).',
        },
        submit: {
          type: 'boolean',
          description: 'Press Enter / submit the enclosing form after typing (default false).',
        },
      },
      required: ['tabId', 'text'],
    },
  },
  {
    name: 'browser_scroll',
    description: 'Scroll a Chrome tab up, down, to top, to bottom, or to a specific element ref.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target Chrome tabId.',
        },
        direction: {
          type: 'string',
          enum: ['down', 'up', 'top', 'bottom'],
          description: 'Scroll direction.',
        },
        amount: {
          type: 'integer',
          description: 'Pixels to scroll when direction is up/down (default 600).',
        },
        ref: {
          type: 'string',
          description: 'Optional element ref (e.g. "@e4") to scroll into view.',
        },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'browser_navigate',
    description: 'Navigate a Chrome tab to a URL, or perform back, forward, or reload.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target Chrome tabId.',
        },
        url: {
          type: 'string',
          description: 'HTTP/HTTPS URL to navigate to.',
        },
        action: {
          type: 'string',
          enum: ['goto', 'back', 'forward', 'reload'],
          description: 'Navigation action (defaults to "goto" if url is provided).',
        },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'browser_open_tab',
    description: 'Open a new Chrome tab in the anchor tab window and return its new tabId.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Anchor tabId identifying the window where the new tab should open.',
        },
        url: {
          type: 'string',
          description: 'HTTP/HTTPS URL to open.',
        },
        active: {
          type: 'boolean',
          description: 'Whether to focus the new tab immediately (default false).',
        },
      },
      required: ['tabId', 'url'],
    },
  },
  {
    name: 'browser_highlight',
    description:
      'Highlight a specific text snippet on the webpage with an optional annotation note and scroll it into view. Pass clear: true to remove existing highlights.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target Chrome tabId.',
        },
        text: {
          type: 'string',
          description: 'Exact text snippet on the page to highlight.',
        },
        note: {
          type: 'string',
          description: 'Optional short annotation shown on hover.',
        },
        clear: {
          type: 'boolean',
          description: 'Clear previous AgyTab highlights before adding new ones (default false).',
        },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'browser_screenshot',
    description:
      'Capture a PNG screenshot of the currently visible area of a Chrome tab so you can inspect visual layout, charts, or UI elements.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target Chrome tabId.',
        },
      },
      required: ['tabId'],
    },
  },
];

export const READ_ONLY_BROWSER_TOOLS = new Set([
  'browser_list_tabs',
  'browser_read_page',
  'browser_get_selection',
  'browser_scroll',
  'browser_highlight',
  'browser_screenshot',
]);

export class ChromeMcpServer {
  constructor({ onToolCall, logger }) {
    this.onToolCall = onToolCall;
    this.logger = logger || (() => {});
    this.token = crypto.randomBytes(24).toString('hex');
    this.server = null;
    this.port = 0;
  }

  get url() {
    return `http://127.0.0.1:${this.port}/mcp`;
  }

  get acpServerConfig() {
    return {
      type: 'http',
      name: 'chrome_browser',
      url: this.url,
      headers: [{ name: 'Authorization', value: `Bearer ${this.token}` }],
    };
  }

  async start() {
    if (this.server) return this.port;

    this.server = http.createServer((req, res) => {
      this._handleHttp(req, res).catch((err) => {
        this.logger('error', `MCP HTTP error: ${err.message}`);
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: err.message } }));
        }
      });
    });

    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.port = this.server.address().port;
        this.logger('info', `Embedded MCP server listening on ${this.url}`);
        resolve();
      });
    });
    return this.port;
  }

  async stop() {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    await new Promise((resolve) => srv.close(() => resolve()));
  }

  async _handleHttp(req, res) {
    // Reject non-POST (e.g. .well-known oauth probes) quickly
    if (req.url !== '/mcp') {
      res.writeHead(404);
      res.end();
      return;
    }

    const auth = req.headers['authorization'] || '';
    if (auth !== `Bearer ${this.token}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    if (req.method === 'DELETE') {
      res.writeHead(200);
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405);
      res.end();
      return;
    }

    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');

    let rpc;
    try {
      rpc = JSON.parse(raw);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      return;
    }

    // Notifications (no id) get 202 Accepted
    if (rpc.id === undefined || rpc.id === null) {
      res.writeHead(202);
      res.end();
      return;
    }

    const { id, method, params = {} } = rpc;
    let result;

    try {
      if (method === 'initialize' || method === 'server/discover') {
        result = {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'agy-tab-chrome-mcp', version: '0.1.0' },
        };
      } else if (method === 'ping') {
        result = {};
      } else if (method === 'tools/list') {
        result = { tools: CHROME_BROWSER_TOOLS };
      } else if (method === 'tools/call') {
        const toolName = params.name;
        const toolArgs = params.arguments || {};
        const conversationId = params._meta?.['antigravity.google/conversation_id'] || null;
        result = await this._dispatchTool(toolName, toolArgs, conversationId);
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
          })
        );
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: `Browser tool error: ${err.message}` }],
          },
        })
      );
    }
  }

  async _dispatchTool(toolName, args, sessionId) {
    if (!CHROME_BROWSER_TOOLS.some((t) => t.name === toolName)) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Unknown Chrome browser tool: ${toolName}` }],
      };
    }

    const res = await this.onToolCall({ toolName, args, sessionId });
    if (res?.isError) {
      return {
        isError: true,
        content: [{ type: 'text', text: String(res.error || 'Tool call failed') }],
      };
    }

    // Special handling for screenshot returning an image content block
    if (toolName === 'browser_screenshot' && res?.dataBase64) {
      return {
        content: [
          {
            type: 'image',
            data: res.dataBase64,
            mimeType: res.mimeType || 'image/png',
          },
          {
            type: 'text',
            text: JSON.stringify({
              tabId: res.tabId,
              title: res.title,
              url: res.url,
              width: res.width,
              height: res.height,
            }),
          },
        ],
      };
    }

    return {
      content: [
        {
          type: 'text',
          text: typeof res === 'string' ? res : JSON.stringify(res, null, 2),
        },
      ],
    };
  }
}
