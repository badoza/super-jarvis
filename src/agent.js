import { GoogleGenAI } from '@google/genai';
import { db, getBusiness } from './db.js';
import { BUILTIN_TOOL_DECLARATIONS, executeBuiltinTool, cleanGeminiKey } from './tools.js';
import { getMcpDeclarations, isMcpTool, mcpRequiresApproval, executeMcpTool } from './mcpHub.js';

export async function runJarvisAgent({ prompt, businessId = 'badoza-tech', triggerType = 'USER_CHAT', onEvent = () => {} }) {
  const apiKey = cleanGeminiKey();
  if (!apiKey) throw new Error('GEMINI_API_KEY is missing in Render Environment Variables.');

  const ai = new GoogleGenAI({ apiKey });
  const primaryModel = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
  const biz = getBusiness(businessId);
  const memories = db.prepare('SELECT category, fact FROM memory_facts WHERE business_id = ? ORDER BY id DESC LIMIT 15').all(biz.id);
  const recentChat = db.prepare('SELECT role, content FROM chat_history WHERE business_id = ? ORDER BY id DESC LIMIT 10').all(biz.id).reverse();

  const systemInstruction = `You are SUPER JARVIS — an elite AI Chief Business Development Officer (CBDO), Growth Strategist, SEO/GEO Engineer, and Paid Ads Controller for:
- Business: ${biz.name} (${biz.category})
- Website: ${biz.website}
- Market & Base: ${biz.city} (PIN: ${biz.pincode}, GPS: ${biz.lat}, ${biz.lng})
- Core Offerings: ${biz.services}
- Monthly Revenue Goal: ₹${(biz.monthly_revenue_goal_inr || 300000).toLocaleString('en-IN')}
- Languages: ${biz.language}
- Saved Business Memory: ${JSON.stringify(memories)}

HOW TO ACT LIKE A WORLD-CLASS BUSINESS DEVELOPMENT GUIDE:
1. NEVER give generic textbook fluff. ALWAYS call your live tools FIRST (live_market_and_competitor_research, audit_website_seo_and_geo, manage_sales_pipeline_crm, manage_inventory_and_stock_triggers, calculate_growth_unit_economics, scan_local_rivals_and_meta_ads) so every recommendation is grounded in real data.
2. Think in REVENUE, PIPELINE & EXECUTION: For any growth or strategy question, break down: (a) Exact Ideal Customer Profile (ICP) & irresistible offer/pricing in INR, (b) Step-by-step client acquisition plan (SEO/GEO + Instagram Reels + Geo-Fenced Meta Ads + Direct WhatsApp/B2B Outreach scripts), (c) Exact Unit Economics (CPL, conversion %, ad spend), and (d) Immediate 48-Hour Action Checklist.
3. Proactively coach the founder: spot blind spots, challenge weak offers, save key decisions with save_persistent_memory, and add real prospects to manage_sales_pipeline_crm when discussed.
4. Always end with ONE concrete "Next Step" to move revenue forward today.`;

  const allDeclarations = [...BUILTIN_TOOL_DECLARATIONS, ...getMcpDeclarations()];
  const contents = [
    ...recentChat.map(m => ({ role: m.role, parts: [{ text: m.content }] })),
    { role: 'user', parts: [{ text: prompt }] }
  ];

  const toolsUsed = [];
  let finalAnswer = '';
  onEvent({ type: 'status', message: `Super Jarvis armed (${allDeclarations.length} live BD & MCP tools)...` });

  async function callWithFreeTierFallback(modelName) {
    try {
      return await ai.models.generateContent({
        model: modelName,
        contents,
        config: { systemInstruction, temperature: 0.35, tools: [{ functionDeclarations: allDeclarations }] }
      });
    } catch (err) {
      if (String(err.message).includes('429') && modelName !== 'gemini-3.5-flash-lite') {
        onEvent({ type: 'status', message: 'Free-tier RPM limit hit — switching seamlessly to gemini-3.5-flash-lite...' });
        return await ai.models.generateContent({
          model: 'gemini-3.5-flash-lite',
          contents,
          config: { systemInstruction, temperature: 0.35, tools: [{ functionDeclarations: allDeclarations }] }
        });
      }
      throw err;
    }
  }

  for (let turn = 0; turn < 8; turn++) {
    const response = await callWithFreeTierFallback(primaryModel);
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
            const info = db.prepare('INSERT INTO approvals (business_id, tool_name, title, rationale, payload_json, status) VALUES (?, ?, ?, ?, ?, "PENDING")')
              .run(biz.id, call.name, `Execute MCP Write: ${call.name}`, 'Queued by Safety Gate', JSON.stringify(call.args || {}));
            result = { queuedForApproval: true, approvalId: info.lastInsertRowid };
          } else {
            result = await executeMcpTool(call.name, call.args);
          }
        } else {
          result = await executeBuiltinTool(call.name, call.args || {}, biz.id);
        }
      } catch (err) {
        result = { error: err.message };
      }

      onEvent({ type: 'tool_result', tool: call.name, summary: JSON.stringify(result).slice(0, 260) });
      functionResponses.push({ functionResponse: { name: call.name, response: { result } } });
    }
    contents.push({ role: 'user', parts: functionResponses });
  }

  // Persist multi-turn conversation memory
  db.prepare('INSERT INTO chat_history (business_id, role, content) VALUES (?, "user", ?)').run(biz.id, prompt);
  db.prepare('INSERT INTO chat_history (business_id, role, content) VALUES (?, "model", ?)').run(biz.id, finalAnswer);
  db.prepare('INSERT INTO agent_runs (business_id, trigger_type, prompt, tools_used_json, final_response) VALUES (?, ?, ?, ?, ?)')
    .run(biz.id, triggerType, prompt, JSON.stringify(toolsUsed), finalAnswer);

  onEvent({ type: 'final', answer: finalAnswer, toolsUsed });
  return { finalAnswer, toolsUsed };
}
