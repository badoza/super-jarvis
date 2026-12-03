import express from 'express';
import cors from 'cors';
import cron from 'node-cron';
import 'dotenv/config';
import { GoogleGenAI } from '@google/genai';
import { db, getBusiness } from './db.js';
import { initMcpHub, isMcpTool, executeMcpTool } from './mcpHub.js';
import { runJarvisAgent } from './agent.js';
import { executeApprovedMetaAction, executeBuiltinTool, cleanGeminiKey } from './tools.js';

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// Built-in 24/7 Autonomous Scheduler (no separate scheduler.js file required)
function startAutonomousScheduler() {
  cron.schedule('0 * * * *', async () => {
    const businesses = db.prepare('SELECT id, name FROM businesses').all();
    for (const biz of businesses) {
      const zeroStock = db.prepare("SELECT * FROM inventory WHERE business_id = ? AND stock_qty = 0 AND linked_adset_id != ''").all(biz.id);
      for (const sku of zeroStock) {
        if (process.env.AUTO_PAUSE_ZERO_STOCK === 'true') {
          try {
            await executeApprovedMetaAction({ mode: 'PAUSE_ADSET', adset_id: sku.linked_adset_id });
            await executeBuiltinTool('send_phone_alert', { message: `AUTO-PAUSED Ad Set ${sku.linked_adset_id} because "${sku.sku_name}" hit 0 stock.` }, biz.id);
          } catch (e) { console.error('[Cron Auto-Pause Error]', e.message); }
        } else {
          await executeBuiltinTool('meta_ads_read_or_propose_action', {
            mode: 'PROPOSE_PAUSE_ADSET',
            adset_id: sku.linked_adset_id,
            rationale: `Hourly watchdog detected "${sku.sku_name}" stock hit 0.`
          }, biz.id);
        }
      }
    }
  });

  cron.schedule('30 7 * * 1', async () => {
    const businesses = db.prepare('SELECT id, name FROM businesses').all();
    for (const biz of businesses) {
      try {
        await runJarvisAgent({
          businessId: biz.id,
          triggerType: 'CRON_MONDAY',
          prompt: 'Run a complete Monday Morning Growth Brief: audit our website SEO/GEO, check inventory triggers, scan nearby rivals, score our latest Reels, queue any urgent Meta ad pauses or geo-boosts for approval, and push a concise summary via send_phone_alert.'
        });
      } catch (err) {
        console.error(`[Cron Monday Brief Failed] ${biz.name}:`, err.message);
      }
    }
  }, { timezone: 'Asia/Kolkata' });

  console.log('[Scheduler] 24/7 Autonomous Watchdog & Monday 7:30 AM IST Brief armed.');
}

// 1-Click Free-Tier Gemini Key Diagnostic
app.get('/api/test-key', async (_, res) => {
  const apiKey = cleanGeminiKey();
  const model = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
  if (!apiKey) return res.status(400).json({ ok: false, error: 'GEMINI_API_KEY not set in Render Environment Variables' });

  try {
    const ai = new GoogleGenAI({ apiKey });
    const r = await ai.models.generateContent({ model, contents: 'Reply with OK only.' });
    res.json({ ok: true, keyPrefix: apiKey.slice(0, 4) + '...', model, reply: r.text?.trim() });
  } catch (err) {
    res.status(500).json({
      ok: false,
      keyPrefix: apiKey.slice(0, 4) + '...',
      model,
      error: err.message,
      fixHint: 'Ensure GEMINI_API_KEY is a valid key from aistudio.google.com restricted to Gemini API (not Agent Platform).'
    });
  }
});

app.post('/api/agent/stream', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
  const { prompt, businessId = 'badoza-tech', triggerType = 'USER_CHAT' } = req.body;

  try { await runJarvisAgent({ prompt, businessId, triggerType, onEvent: send }); }
  catch (err) { send({ type: 'error', message: err.message }); }
  finally { res.end(); }
});

app.get('/api/state', (req, res) => {
  const biz = getBusiness(req.query.businessId);
  res.json({
    business: biz,
    businesses: db.prepare('SELECT id, name, city FROM businesses').all(),
    inventory: db.prepare('SELECT * FROM inventory WHERE business_id = ?').all(biz.id),
    deals: db.prepare('SELECT * FROM deals_crm WHERE business_id = ? ORDER BY id DESC LIMIT 15').all(biz.id),
    approvals: db.prepare('SELECT * FROM approvals WHERE business_id = ? ORDER BY id DESC LIMIT 20').all(biz.id)
  });
});

app.post('/api/inventory/:id/qty', (req, res) => {
  db.prepare('UPDATE inventory SET stock_qty = MAX(0, stock_qty + ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run(Number(req.body.delta) || 0, req.params.id);
  res.json({ ok: true });
});

app.post('/api/approvals/:id/:decision', async (req, res) => {
  const row = db.prepare('SELECT * FROM approvals WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  if (req.params.decision === 'reject') {
    db.prepare("UPDATE approvals SET status = 'REJECTED' WHERE id = ?").run(row.id);
    return res.json({ status: 'REJECTED' });
  }
  try {
    const payload = JSON.parse(row.payload_json);
    const result = isMcpTool(row.tool_name) ? await executeMcpTool(row.tool_name, payload) : await executeApprovedMetaAction(payload);
    db.prepare("UPDATE approvals SET status = 'EXECUTED', execution_result = ? WHERE id = ?").run(JSON.stringify(result), row.id);
    res.json({ status: 'EXECUTED', result });
  } catch (err) {
    db.prepare("UPDATE approvals SET status = 'FAILED', execution_result = ? WHERE id = ?").run(err.message, row.id);
    res.status(500).json({ status: 'FAILED', error: err.message });
  }
});

// Fallback message if public/index.html was not uploaded yet
app.get('/', (_, res) => {
  res.status(404).send('Server is running, but public/index.html is missing in GitHub. Upload public/index.html, or visit /api/test-key to test Gemini.');
});

const PORT = process.env.PORT || 4000;
await initMcpHub();
startAutonomousScheduler();
app.listen(PORT, () => console.log(`🚀 Super Jarvis v3.0 BD OS live on port ${PORT}`));
