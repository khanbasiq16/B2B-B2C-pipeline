import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { decryptSecret } from "../ai/crypto";
import { logger } from "../lib/logger";
import type { mcpServers } from "../db/schema";

const log = logger.child({ module: "mcp:client" });
const CONNECT_TIMEOUT_MS = 20_000;

type ServerRow = typeof mcpServers.$inferSelect;

export interface DiscoveredTool {
  name: string;
  description: string | null;
  inputSchema: Record<string, unknown> | null;
}

export interface DiscoveryResult {
  ok: boolean;
  tools: DiscoveredTool[];
  resourceCount: number;
  promptCount: number;
  serverName: string | null;
  error?: string;
  latencyMs: number;
}

/**
 * Auth material is stored encrypted because it routinely contains bearer
 * tokens. It is decrypted here, used for one connection, and never logged or
 * returned to the browser.
 */
function decodeSecretJson(payload: string | null): Record<string, string> {
  if (!payload) return {};
  try {
    const parsed = JSON.parse(decryptSecret(payload));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch (err) {
    log.warn({ err }, "could not decode stored MCP secret");
    return {};
  }
}

function buildTransport(row: ServerRow): Transport {
  const headers = decodeSecretJson(row.authEncrypted);

  switch (row.transport) {
    case "STREAMABLE_HTTP":
    case "HTTP": {
      if (!row.url) throw new Error("This MCP server needs a URL");
      return new StreamableHTTPClientTransport(new URL(row.url), {
        requestInit: { headers },
      });
    }
    case "SSE": {
      if (!row.url) throw new Error("This MCP server needs a URL");
      return new SSEClientTransport(new URL(row.url), { requestInit: { headers } });
    }
    case "STDIO": {
      if (!row.command) throw new Error("This MCP server needs a command");
      return new StdioClientTransport({
        command: row.command,
        args: row.args ?? [],
        env: { ...decodeSecretJson(row.envEncrypted) },
      });
    }
    default:
      throw new Error(`Unsupported MCP transport: ${row.transport}`);
  }
}

/** Opens a connection, runs `work`, and always closes it again. */
export async function withMcpClient<T>(
  row: ServerRow,
  work: (client: Client) => Promise<T>
): Promise<T> {
  const client = new Client(
    { name: "b2b-leadgen-pipeline", version: "1.0.0" },
    { capabilities: {} }
  );
  const transport = buildTransport(row);

  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error(`Timed out connecting to ${row.name}`)), CONNECT_TIMEOUT_MS)
  );

  try {
    await Promise.race([client.connect(transport), timeout]);
    return await work(client);
  } finally {
    await client.close().catch(() => {
      /* the connection is being torn down anyway */
    });
  }
}

/**
 * Connects and reports what the server offers. Discovery alone grants nothing:
 * every tool starts disabled and must be explicitly permitted by an admin.
 */
export async function discoverMcpServer(row: ServerRow): Promise<DiscoveryResult> {
  const started = Date.now();
  try {
    return await withMcpClient(row, async (client) => {
      const toolsResponse = await client.listTools();
      const tools: DiscoveredTool[] = toolsResponse.tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? null,
        inputSchema: (tool.inputSchema ?? null) as Record<string, unknown> | null,
      }));

      // Resources and prompts are optional in the protocol; a server that does
      // not implement them throws rather than returning an empty list.
      let resourceCount = 0;
      let promptCount = 0;
      try {
        resourceCount = (await client.listResources()).resources.length;
      } catch {
        /* server does not expose resources */
      }
      try {
        promptCount = (await client.listPrompts()).prompts.length;
      } catch {
        /* server does not expose prompts */
      }

      const info = client.getServerVersion();
      return {
        ok: true,
        tools,
        resourceCount,
        promptCount,
        serverName: info?.name ?? null,
        latencyMs: Date.now() - started,
      };
    });
  } catch (err) {
    const message = (err as Error).message;
    log.warn({ tag: "[MCP]", server: row.name, transport: row.transport, error: message }, "discovery failed");
    return {
      ok: false,
      tools: [],
      resourceCount: 0,
      promptCount: 0,
      serverName: null,
      error: message,
      latencyMs: Date.now() - started,
    };
  }
}

/** Invokes one tool. Callers must have already checked permissions. */
export async function callMcpTool(
  row: ServerRow,
  toolName: string,
  args: Record<string, unknown>
): Promise<{ ok: boolean; content: string; error?: string }> {
  try {
    return await withMcpClient(row, async (client) => {
      const result = await client.callTool({ name: toolName, arguments: args });
      const blocks = Array.isArray(result.content) ? result.content : [];
      const text = blocks
        .map((block) => (block && typeof block === "object" && "text" in block ? String(block.text) : ""))
        .filter(Boolean)
        .join("\n");
      return { ok: !result.isError, content: text };
    });
  } catch (err) {
    return { ok: false, content: "", error: (err as Error).message };
  }
}
