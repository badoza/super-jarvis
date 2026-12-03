import express from 'express';
import cors from 'cors';
import axios from 'axios';
import * as cheerio from 'cheerio';
import 'dotenv/config';

const app = express();
app.use(cors());
app.use(express.json());

// Health check
app.get('/', (_, res) => res.json({ status: 'Business Jarvis API Live' }));

// 1. Server-Side Raw HTML SEO & GEO Auditor (Bypasses Browser CORS)
app.get('/api/seo-audit', async (req, res) => {
  try {
    const { url } = req.query;
    const start = Date.now();
    const { data: html } = await axios.get(url, { timeout: 10000, headers: { 'User-Agent': 'BusinessJarvisBot/1.0' } });
    const loadMs = Date.now() - start;
    const $ = cheerio.load(html);

    const title = $('title').text().trim();
    const metaDesc = $('meta[name="description"]').attr('content')?.trim() || '';
    const h1Count = $('h1').length;
    const missingAlt = $('img').filter((_, el) => !$(el).attr('alt')?.trim()).length;
    const hasSchema = $('script[type="application/ld+json"]').length > 0;
    const hasViewport = $('meta[name="viewport"]').length > 0;

    let seoScore = 100;
    const issues = [];
    if (!title || title.length < 30 || title.length > 65) { seoScore -= 15; issues.push({ severity: 'HIGH', issue: 'Title tag length suboptimal', fix: `Current: "${title || 'None'}". Aim for 45–60 chars with city keyword.` }); }
    if (!metaDesc || metaDesc.length < 110) { seoScore -= 15; issues.push({ severity: 'HIGH', issue: 'Meta description missing or short', fix: 'Write a 120–155 character offer summary.' }); }
    if (h1Count !== 1) { seoScore -= 10; issues.push({ severity: 'MEDIUM', issue: `Found ${h1Count} H1 tags (ideal: 1)`, fix: 'Use one primary keyword-rich H1.' }); }
    if (missingAlt > 0) { seoScore -= 10; issues.push({ severity: 'MEDIUM', issue: `${missingAlt} images missing ALT text`, fix: 'Add descriptive alt tags for Google Images.' }); }
    if (!hasSchema) { seoScore -= 15; issues.push({ severity: 'HIGH', issue: 'Missing LocalBusiness JSON-LD Schema', fix: 'Paste the generated JSON-LD schema into <head>.' }); }
    if (!hasViewport) { seoScore -= 15; issues.push({ severity: 'HIGH', issue: 'Missing mobile viewport tag', fix: 'Add responsive viewport meta tag.' }); }

    res.json({ source: 'Render Live HTML Crawler', url, seoScore: Math.max(0, seoScore), perfScore: loadMs < 1200 ? 92 : 70, issues, scannedAt: new Date().toLocaleString() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. Secure Gemini Proxy (Keeps GEMINI_API_KEY hidden on Render Environment Variables)
app.post('/api/gemini', async (req, res) => {
  try {
    const model = req.body.model || 'gemini-3.8-flash';
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return res.status(400).json({ error: 'GEMINI_API_KEY not configured on Render' });

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
    const { data } = await axios.post(url, {
      systemInstruction: req.body.systemInstruction,
      contents: req.body.contents,
      generationConfig: req.body.generationConfig || { temperature: 0.45 }
    });
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    res.json({ text });
  } catch (err) {
    res.status(500).json({ error: err.response?.data || err.message });
  }
});

// 3. Meta Marketing API v26.0 Geo-Fenced Ad Set Creator (PAUSED for safety)
app.post('/api/meta/adset', async (req, res) => {
  try {
    const { adAccountId, accessToken, campaignId, name, dailyBudgetINR, lat, lng, radiusKm = 15 } = req.body;
    const { data } = await axios.post(
      `https://graph.facebook.com/v26.0/act_${adAccountId}/adsets`,
      {
        name,
        campaign_id: campaignId || process.env.DEFAULT_META_CAMPAIGN_ID,
        daily_budget: Math.round(dailyBudgetINR * 100),
        billing_event: 'IMPRESSIONS',
        optimization_goal: 'REACH',
        bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
        status: 'PAUSED',
        targeting: {
          geo_locations: { custom_locations: [{ latitude: lat, longitude: lng, radius: radiusKm, distance_unit: 'kilometer' }] },
          publisher_platforms: ['instagram', 'facebook'],
          instagram_positions: ['reels', 'stream', 'story']
        }
      },
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.response?.data || err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Business Jarvis Backend listening on ${PORT}`));
