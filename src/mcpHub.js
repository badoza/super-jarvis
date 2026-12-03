import fs from 'fs';
import path from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const mcpClients = new Map();
const mcpToolRegistry = new Map();

function sanitizeSchemaForGemini(schema) {
  if (!schema || typeof schema !== 'object') return { type: 'OBJECT', properties: {} };
  const clean = {};
  if (schema.type) clean.type = String(schema.type).toUpperCase();
  if (schema.description) clean.description = schema.description;
  if (schema.enum) clean.enum = schema.enum;
  if (schema.properties) {
    clean.properties = {};
    for (const [k, v] of Object.entries(schema.properties)) {
      clean.properties[k] = sanitizeSchemaForGemini(v);
    }
  }
  if (schema.items) clean.items = sanitizeSchemaForGemini(schema.items);
  if (Array.isArray(schema.required)) clean.required = schema.required;
  return clean;
}

function resolveEnvVars(envObj = {}) {
  const out = { ...process.env };
  for (const [k, v] of Object.entries(envObj)) {
    out[k] = String(v).replace(/\$\{(\w+)\}/g, (_, name) => process.env[name] || '');
  }
  return out;
}

export async function initMcpHub() {
  const cfgPath = path.resolve('mcp-servers.json');
  if (!fs.existsSync(cfgPath)) return;

  const config = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  for (const srv of config.servers || []) {
    if (!srv.enabled) continue;
    try {
      const transport = new StdioClientTransport({
        command: srv.command,
        args: srv.args || [],
        env: resolveEnvVars(srv.env)
      });
      const client = new Client({ name: 'super-jarvis-core', version: '2.0.0' }, { capabilities: {} });
      await client.connect(transport);
      const { tools } = await client.listTools();

      mcpClients.set(srv.name, { client, requireApprovalFor: srv.requireApprovalFor || [] });
      for (const tool of tools) {
        const namespaced = `mcp__${srv.name}__${tool.name}`;
        mcpToolRegistry.set(namespaced, {
          serverName: srv.name,
          originalName: tool.name,
          declaration: {
            name: namespaced,
            description: `[MCP:${srv.name}] ${tool.description || tool.name}`,
            parameters: sanitizeSchemaForGemini(tool.inputSchema)
          }
        });
      }
      console.log(`[MCP Hub] Connected "${srv.name}" (${tools.length} tools loaded)`);
    } catch (err) {
      console.error(`[MCP Hub] Failed to connect "${srv.name}":`, err.message);
    }
  }
}

export function getMcpDeclarations() {
  return Array.from(mcpToolRegistry.values()).map(t => t.declaration);
}

export function isMcpTool(name) {
  return mcpToolRegistry.has(name);
}

export function mcpRequiresApproval(name) {
  const meta = mcpToolRegistry.get(name);
  if (!meta) return false;
  const server = mcpClients.get(meta.serverName);
  const lower = meta.originalName.toLowerCase();
  return (server?.requireApprovalFor || []).some(word => lower.includes(word));
}

export async function executeMcpTool(name, args) {
  const meta = mcpToolRegistry.get(name);
  if (!meta) throw new Error(`Unknown MCP tool: ${name}`);
  const { client } = mcpClients.get(meta.serverName);
  const res = await client.callTool({ name: meta.originalName, arguments: args || {} });
  return res;
}
