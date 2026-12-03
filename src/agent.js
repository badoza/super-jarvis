import { GoogleGenAI } from '@google/genai';
import { db, getBusiness } from './db.js';
import { BUILTIN_TOOL_DECLARATIONS, executeBuiltinTool } from './tools.js';
import { getMcpDeclarations, isMcpTool, mcpRequiresApproval, executeMcpTool } from './mcpHub.js';

export async function runJarvisAgent({ prompt, businessId = 'badoza-tech', triggerType = 'USER_CHAT', onEvent = () => {} }) {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is required in .env to run the autonomous agent loop.');
  }

  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const model = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
  const biz = getBusiness(businessId);
  const memories = db.prepare('SELECT category, fact FROM memory_facts WHERE business_id = ? ORDER BY id DESC LIMIT 15').all(biz.id);

  const systemInstruction = `You are SUPER JARVIS, an autonomous Chief Growth Officer, Technical SEO Engineer, Paid Ads Strategist, and Operations Controller for:
- Business: ${biz.name} (${biz.category})
- Website: ${biz.website}
- Location: ${biz.city} (PIN: ${biz.pincode}, GPS: ${biz.lat}, ${biz.lng})
- Offerings: ${biz.services}
- Preferred Language: ${biz.language}
- Persistent Memory: ${JSON.stringify(memories)}

CRITICAL OPERATING RULES:
1. NEVER guess or fabricate live data. ALWAYS call your tools FIRST to inspect live SEO, live rivals, live inventory, or live Meta/Instagram metrics before advising.
2. When asked for a "Monday Brief", "full business audit", or "check everything", call MULTIPLE tools in parallel (audit_website_seo_and_geo, manage_inventory_and_stock_triggers, scan_local_rivals_and_meta_ads, fetch_instagram_reels_and_score_boost).
3. If inventory stock hits 0 and has a linked_adset_id, immediately call meta_ads_read_or_propose_action(mode="PROPOSE_PAUSE_ADSET") so the owner can pause it in 1 tap.
4. Give executive, concrete Indian market output: exact INR budgets, exact pin-code/km radius, exact <title>/H1 rewrites, and exact next-week Reel hooks/scripts.
5. You can also answer any general business, technical, or strategy question accurately.`;

  const allDeclarations = [...BUILTIN_TOOL_DECLARATIONS, ...getMcpDeclarations()];
  const contents = [{ role: 'user', parts: [{ text: prompt }] }];
  const toolsUsed = [];
  let finalAnswer = '';

  onEvent({ type: 'status', message: `Jarvis online (${allDeclarations.length} live tools armed)...` });

  // Autonomous Multi-Turn ReAct Loop (up to 8 reasoning + tool-execution rounds)
  for (let turn = 0; turn < 8; turn++) {
    const response = await ai.models.generateContent({
      model,
      contents,
      config: {
        systemInstruction,
        temperature: 0.3,
        tools: [{ functionDeclarations: allDeclarations }]
      }
    });

    const candidateContent = response.candidates?.[0]?.content;
    if (candidateContent) contents.push(candidateContent);

    const calls = response.functionCalls;
    if (!calls || calls.length === 0) {
      finalAnswer = response.text || 'Completed analysis.';
      break;
    }

    const functionResponses = [];

    for (const call of calls) {
      toolsUsed.push({ name: call.name, args: call.args });
      onEvent({ type: 'tool_start', tool: call.name, args: call.args });

      let result;
      try {
        if (isMcpTool(call.name)) {
          if (mcpRequiresApproval(call.name)) {
            const info = db.prepare(`
              INSERT INTO approvals (business_id, tool_name, title, rationale, payload_json, status)
              VALUES (?, ?, ?, ?, ?, 'PENDING')
            `).run(biz.id, call.name, `Execute MCP Write Tool: ${call.name}`, 'Queued by MCP Safety Gate', JSON.stringify(call.args || {}));
            result = { queuedForApproval: true, approvalId: info.lastInsertRowid };
            onEvent({ type: 'approval_created', approvalId: info.lastInsertRowid, tool: call.name });
          } else {
            result = await executeMcpTool(call.name, call.args);
          }
        } else {
          result = await executeBuiltinTool(call.name, call.args || {}, biz.id);
          if (result?.queuedForApproval) {
            onEvent({ type: 'approval_created', approvalId: result.approvalId, tool: call.name });
          }
        }
      } catch (err) {
        result = { error: err.message };
      }

      onEvent({ type: 'tool_result', tool: call.name, summary: JSON.stringify(result).slice(0, 260) });
      functionResponses.push({
        functionResponse: {
          name: call.name,
          response: { result }
        }
      });
    }

    contents.push({ role: 'user', parts: functionResponses });
  }

  db.prepare(`
    INSERT INTO agent_runs (business_id, trigger_type, prompt, tools_used_json, final_response)
    VALUES (?, ?, ?, ?, ?)
  `).run(biz.id, triggerType, prompt, JSON.stringify(toolsUsed), finalAnswer);

  onEvent({ type: 'final', answer: finalAnswer, toolsUsed });
  return { finalAnswer, toolsUsed };
}
