import axios from 'axios';
import * as cheerio from 'cheerio';
import { GoogleGenAI, Type } from '@google/genai';
import { db, getBusiness } from './db.js';

const META_API = 'https://graph.facebook.com/v26.0';

export function cleanGeminiKey() {
  return (process.env.GEMINI_API_KEY || '').trim().replace(/^["']|["']$/g, '');
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371, dLat = (lat2 - lat1) * Math.PI / 180, dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return Number((R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(1));
}

export const BUILTIN_TOOL_DECLARATIONS = [
  {
    name: 'live_market_and_competitor_research',
    description: 'Uses live Google Search grounding to research real competitors in the target city/region, current Indian pricing benchmarks, trending Instagram Reel formats, industry demand, or local business leads.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        research_query: { type: Type.STRING, description: 'Specific live market research query (e.g. "top web development agencies in Belagavi Hubballi pricing services 2026")' }
      },
      required: ['research_query']
    }
  },
  {
    name: 'audit_website_seo_and_geo',
    description: 'Performs a live server-side HTML crawl checking Title, Meta Description, H1, Canonical, OpenGraph, JSON-LD Schema, ALT tags, robots.txt, sitemap.xml, /llms.txt (AI Search GEO), and mobile PageSpeed.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: { type: Type.STRING, description: 'Full URL starting with https://' }
      },
      required: ['url']
    }
  },
  {
    name: 'scan_local_rivals_and_meta_ads',
    description: 'Queries OpenStreetMap Overpass API for nearby physical businesses within a km radius AND India Meta Ad Library API for active competitor ads.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        radius_km: { type: Type.NUMBER, description: 'Radius in km (5 to 50)' },
        search_keyword: { type: Type.STRING, description: 'Keyword to inspect in India Meta Ad Library' }
      },
      required: ['radius_km', 'search_keyword']
    }
  },
  {
    name: 'manage_sales_pipeline_crm',
    description: 'Reads, adds, or updates leads/deals in the persistent SQLite Sales CRM pipeline and computes total pipeline value vs monthly revenue goal.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: { type: Type.STRING, enum: ['LIST_PIPELINE', 'ADD_DEAL', 'UPDATE_STAGE'] },
        client_name: { type: Type.STRING },
        phone: { type: Type.STRING },
        offer_interest: { type: Type.STRING },
        deal_value_inr: { type: Type.NUMBER },
        stage: { type: Type.STRING, enum: ['NEW', 'CONTACTED', 'PROPOSAL', 'WON', 'LOST'] },
        next_action: { type: Type.STRING }
      },
      required: ['action']
    }
  },
  {
    name: 'calculate_growth_unit_economics',
    description: 'Calculates exact Indian SMB ad budget, required leads, break-even ROAS, and deals needed to hit a monthly revenue target.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        target_revenue_inr: { type: Type.NUMBER, description: 'Monthly revenue target in INR' },
        average_deal_value_inr: { type: Type.NUMBER, description: 'Average ticket size in INR' },
        estimated_cpl_inr: { type: Type.NUMBER, description: 'Estimated Cost Per Lead on Meta/Google in INR (e.g. 80 to 250)' },
        lead_to_sale_conversion_pct: { type: Type.NUMBER, description: 'Lead-to-close percentage (e.g. 10 to 25)' }
      },
      required: ['target_revenue_inr', 'average_deal_value_inr', 'estimated_cpl_inr', 'lead_to_sale_conversion_pct']
    }
  },
  {
    name: 'fetch_instagram_reels_and_score_boost',
    description: 'Fetches live Instagram Business Reels and Insights via Instagram Graph API v26.0 and computes the Boost Readiness Score.',
    parameters: {
      type: Type.OBJECT,
      properties: { limit: { type: Type.NUMBER } }
    }
  },
  {
    name: 'manage_inventory_and_stock_triggers',
    description: 'Reads/updates inventory SQLite database and detects Stock-to-Ad triggers (0 stock -> pause ads; 21+ idle days -> clearance push).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: { type: Type.STRING, enum: ['LIST_AND_ANALYZE', 'UPDATE_STOCK', 'ADD_SKU'] },
        sku_name: { type: Type.STRING },
        stock_qty: { type: Type.NUMBER },
        days_unsold: { type: Type.NUMBER },
        unit_margin_inr: { type: Type.NUMBER },
        linked_adset_id: { type: Type.STRING }
      },
      required: ['action']
    }
  },
  {
    name: 'meta_ads_read_or_propose_action',
    description: 'Reads live Meta Ads insights OR queues a Human-in-the-Loop Approval Ticket to launch a PAUSED geo-fenced Ad Set or pause an Ad Set.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        mode: { type: Type.STRING, enum: ['READ_LIVE_INSIGHTS', 'PROPOSE_GEOFENCED_ADSET', 'PROPOSE_PAUSE_ADSET'] },
        adset_name: { type: Type.STRING },
        adset_id: { type: Type.STRING },
        daily_budget_inr: { type: Type.NUMBER },
        radius_km: { type: Type.NUMBER },
        rationale: { type: Type.STRING }
      },
      required: ['mode']
    }
  },
  {
    name: 'save_persistent_memory',
    description: 'Saves a permanent business fact, target client profile, pricing decision, or competitor finding to SQLite memory.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        category: { type: Type.STRING },
        fact: { type: Type.STRING }
      },
      required: ['category', 'fact']
    }
  },
  {
    name: 'send_phone_alert',
    description: 'Pushes an instant alert or summary to the owner phone via Telegram Bot API.',
    parameters: {
      type: Type.OBJECT,
      properties: { message: { type: Type.STRING } },
      required: ['message']
    }
  }
];

export async function executeBuiltinTool(name, args, businessId) {
  const biz = getBusiness(businessId);

  if (name === 'live_market_and_competitor_research') {
    const apiKey = cleanGeminiKey();
    const ai = new GoogleGenAI({ apiKey });
    const res = await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: `Perform factual, up-to-date market research for an Indian business (${biz.name} in ${biz.city}): ${args.research_query}. Return concrete names, prices, channels, and actionable takeaways.`,
      config: { tools: [{ googleSearch: {} }], temperature: 0.2 }
    });
    return { query: args.research_query, findings: res.text };
  }

  if (name === 'manage_sales_pipeline_crm') {
    if (args.action === 'ADD_DEAL' && args.client_name) {
      db.prepare('INSERT INTO deals_crm (business_id, client_name, phone, offer_interest, deal_value_inr, stage, next_action) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(biz.id, args.client_name, args.phone || '', args.offer_interest || 'General Inquiry', args.deal_value_inr || 0, args.stage || 'NEW', args.next_action || 'Follow up within 24h');
    } else if (args.action === 'UPDATE_STAGE' && args.client_name) {
      db.prepare('UPDATE deals_crm SET stage = ?, next_action = COALESCE(?, next_action), updated_at = CURRENT_TIMESTAMP WHERE business_id = ? AND client_name LIKE ?')
        .run(args.stage || 'CONTACTED', args.next_action || null, biz.id, `%${args.client_name}%`);
    }
    const deals = db.prepare('SELECT * FROM deals_crm WHERE business_id = ? ORDER BY id DESC').all(biz.id);
    const openValue = deals.filter(d => !['WON', 'LOST'].includes(d.stage)).reduce((s, d) => s + (d.deal_value_inr || 0), 0);
    const wonValue = deals.filter(d => d.stage === 'WON').reduce((s, d) => s + (d.deal_value_inr || 0), 0);
    return { monthlyRevenueGoalINR: biz.monthly_revenue_goal_inr, wonRevenueINR: wonValue, openPipelineINR: openValue, deals };
  }

  if (name === 'calculate_growth_unit_economics') {
    const dealsNeeded = Math.ceil(args.target_revenue_inr / Math.max(1, args.average_deal_value_inr));
    const convRate = Math.max(1, args.lead_to_sale_conversion_pct) / 100;
    const leadsNeeded = Math.ceil(dealsNeeded / convRate);
    const monthlyAdSpendINR = leadsNeeded * args.estimated_cpl_inr;
    const dailyAdBudgetINR = Math.ceil(monthlyAdSpendINR / 30);
    const projectedROAS = Number((args.target_revenue_inr / Math.max(1, monthlyAdSpendINR)).toFixed(2));
    return {
      targetRevenueINR: args.target_revenue_inr,
      dealsNeededPerMonth: dealsNeeded,
      leadsNeededPerMonth: leadsNeeded,
      estimatedMonthlyAdSpendINR: monthlyAdSpendINR,
      recommendedDailyBudgetINR: dailyAdBudgetINR,
      projectedROAS: `${projectedROAS}x`
    };
  }

  if (name === 'audit_website_seo_and_geo') {
    const targetUrl = args.url || biz.website;
    const origin = new URL(targetUrl).origin;
    const start = Date.now();
    const { data: html, status } = await axios.get(targetUrl, { timeout: 12000, headers: { 'User-Agent': 'SuperJarvisCrawler/3.0' } });
    const loadMs = Date.now() - start;
    const $ = cheerio.load(html);

    const checkFile = async (p) => {
      try { return (await axios.get(`${origin}${p}`, { timeout: 5000, validateStatus: () => true })).status === 200; }
      catch { return false; }
    };
    const [hasRobots, hasSitemap, hasLlmsTxt] = await Promise.all([checkFile('/robots.txt'), checkFile('/sitemap.xml'), checkFile('/llms.txt')]);

    const title = $('title').text().trim();
    const metaDesc = $('meta[name="description"]').attr('content')?.trim() || '';
    const h1s = $('h1').map((_, el) => $(el).text().trim()).get();
    const canonical = $('link[rel="canonical"]').attr('href') || null;
    const ogTitle = $('meta[property="og:title"]').attr('content') || null;
    const images = $('img');
    const missingAlt = images.filter((_, el) => !$(el).attr('alt')?.trim()).length;
    const schemaCount = $('script[type="application/ld+json"]').length;
    const hasViewport = $('meta[name="viewport"]').length > 0;

    let score = 100;
    const issues = [];
    if (!title || title.length < 30 || title.length > 65) { score -= 12; issues.push(`Title length ${title.length} chars (ideal 45-60)`); }
    if (!metaDesc || metaDesc.length < 110) { score -= 12; issues.push('Meta description missing or under 110 chars'); }
    if (h1s.length !== 1) { score -= 10; issues.push(`Found ${h1s.length} H1 tags (ideal exactly 1)`); }
    if (!canonical) { score -= 8; issues.push('Missing canonical URL tag'); }
    if (!ogTitle) { score -= 6; issues.push('Missing OpenGraph tags'); }
    if (missingAlt > 0) { score -= 8; issues.push(`${missingAlt}/${images.length} images missing ALT text`); }
    if (schemaCount === 0) { score -= 14; issues.push('Missing LocalBusiness JSON-LD Schema'); }
    if (!hasViewport) { score -= 10; issues.push('Missing mobile viewport tag'); }
    if (!hasLlmsTxt) { score -= 10; issues.push('Missing /llms.txt for 2026 AI Search (GEO)'); }
    if (!hasSitemap) { score -= 5; issues.push('Missing /sitemap.xml'); }
    if (!hasRobots) { score -= 5; issues.push('Missing /robots.txt'); }

    return { url: targetUrl, httpStatus: status, loadMs, seoGeoScore: Math.max(0, score), extracted: { title, metaDesc, h1s, canonical, schemaCount, totalImages: images.length, missingAlt, hasRobots, hasSitemap, hasLlmsTxt }, issues };
  }

  if (name === 'scan_local_rivals_and_meta_ads') {
    const radiusKm = Math.min(50, Math.max(3, Number(args.radius_km) || 15));
    let localPlaces = [];
    try {
      const q = `[out:json][timeout:15];(node["name"]["shop"](around:${radiusKm * 1000},${biz.lat},${biz.lng});node["name"]["office"](around:${radiusKm * 1000},${biz.lat},${biz.lng});node["name"]["amenity"~"cafe|restaurant|clinic"](around:${radiusKm * 1000},${biz.lat},${biz.lng}););out body 15;`;
      const { data } = await axios.post('https://overpass-api.de/api/interpreter', `data=${encodeURIComponent(q)}`, { timeout: 15000 });
      localPlaces = (data.elements || []).map(el => ({
        name: el.tags.name,
        type: el.tags.shop || el.tags.office || el.tags.amenity || 'business',
        distanceKm: haversineKm(biz.lat, biz.lng, el.lat, el.lon),
        metaAdLibraryUrl: `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=IN&q=${encodeURIComponent(el.tags.name)}`
      }));
    } catch (e) { localPlaces = [{ warning: `Overpass timeout: ${e.message}` }]; }

    let activeMetaAds = [];
    if (process.env.META_ACCESS_TOKEN && args.search_keyword) {
      try {
        const { data } = await axios.get(`${META_API}/ads_archive`, {
          params: { access_token: process.env.META_ACCESS_TOKEN, ad_reached_countries: "['IN']", ad_active_status: 'ACTIVE', search_terms: args.search_keyword, fields: 'page_name,ad_delivery_start_time,ad_creative_bodies,ad_snapshot_url', limit: 6 }
        });
        activeMetaAds = data.data || [];
      } catch (e) { activeMetaAds = [{ note: e.response?.data?.error?.message || e.message }]; }
    } else {
      activeMetaAds = [{ note: 'META_ACCESS_TOKEN not configured; use live_market_and_competitor_research for web competitor intel.' }];
    }
    return { center: { city: biz.city, radiusKm }, localPlaces: localPlaces.slice(0, 10), activeMetaAds };
  }

  if (name === 'fetch_instagram_reels_and_score_boost') {
    const token = process.env.META_ACCESS_TOKEN, igId = process.env.IG_BUSINESS_ACCOUNT_ID;
    if (!token || !igId) return { connected: false, instructions: 'Add IG_BUSINESS_ACCOUNT_ID and META_ACCESS_TOKEN in Render Environment to score live Reels.' };
    const { data: mediaRes } = await axios.get(`${META_API}/${igId}/media`, { params: { fields: 'id,caption,media_type,media_product_type,permalink', limit: args.limit || 10, access_token: token } });
    const reels = (mediaRes.data || []).filter(m => m.media_product_type === 'REELS' || m.media_type === 'VIDEO');
    const scored = [];
    for (const r of reels.slice(0, 6)) {
      try {
        const { data: ins } = await axios.get(`${META_API}/${r.id}/insights`, { params: { metric: 'reach,shares,saved,comments,ig_reels_avg_watch_time', access_token: token } });
        const map = Object.fromEntries((ins.data || []).map(m => [m.name, m.values?.[0]?.value || 0]));
        const reach = Math.max(1, map.reach || 1);
        const boostScore = Number(Math.min(100, ((map.shares || 0) / reach) * 1200 + ((map.saved || 0) / reach) * 1000 + ((map.comments || 0) / reach) * 600 + Math.min(40, ((map.ig_reels_avg_watch_time || 0) / 1000) * 2.2)).toFixed(1));
        scored.push({ id: r.id, caption: (r.caption || '').slice(0, 90), permalink: r.permalink, metrics: map, boostScore });
      } catch {}
    }
    scored.sort((a, b) => b.boostScore - a.boostScore);
    return { connected: true, winner: scored[0] || null, allScored: scored };
  }

  if (name === 'manage_inventory_and_stock_triggers') {
    if (args.action === 'ADD_SKU' && args.sku_name) {
      db.prepare('INSERT INTO inventory (business_id, sku_name, stock_qty, days_unsold, unit_margin_inr, linked_adset_id) VALUES (?, ?, ?, ?, ?, ?)')
        .run(biz.id, args.sku_name, args.stock_qty ?? 0, args.days_unsold ?? 0, args.unit_margin_inr ?? 0, args.linked_adset_id || '');
    } else if (args.action === 'UPDATE_STOCK' && args.sku_name) {
      db.prepare('UPDATE inventory SET stock_qty = ?, updated_at = CURRENT_TIMESTAMP WHERE business_id = ? AND sku_name LIKE ?')
        .run(args.stock_qty ?? 0, biz.id, `%${args.sku_name}%`);
    }
    const items = db.prepare('SELECT * FROM inventory WHERE business_id = ?').all(biz.id);
    const triggers = [];
    for (const s of items) {
      if (s.stock_qty === 0) triggers.push({ severity: 'CRITICAL', type: 'PAUSE_AD', sku: s.sku_name, linked_adset_id: s.linked_adset_id, reason: 'Stock hit 0 — pause linked ad set.' });
      else if (s.stock_qty >= 10 && s.days_unsold >= 21) triggers.push({ severity: 'HIGH', type: 'CLEARANCE_CAMPAIGN', sku: s.sku_name, reason: `${s.stock_qty} units idle ${s.days_unsold} days — launch clearance Reel + ₹400/day geo-boost.` });
    }
    return { totalSkus: items.length, items, stockToAdTriggers: triggers };
  }

  if (name === 'meta_ads_read_or_propose_action') {
    if (args.mode === 'READ_LIVE_INSIGHTS') {
      if (!process.env.META_ACCESS_TOKEN || !process.env.META_AD_ACCOUNT_ID) return { connected: false, instructions: 'Set META_ACCESS_TOKEN and META_AD_ACCOUNT_ID in Render Environment.' };
      const { data } = await axios.get(`${META_API}/act_${process.env.META_AD_ACCOUNT_ID}/insights`, { params: { date_preset: 'last_7d', fields: 'campaign_name,spend,impressions,clicks,ctr,cpc', access_token: process.env.META_ACCESS_TOKEN } });
      return { connected: true, last7DaysInsights: data.data || [] };
    }
    const payload = args.mode === 'PROPOSE_PAUSE_ADSET'
      ? { mode: 'PAUSE_ADSET', adset_id: args.adset_id }
      : { mode: 'CREATE_GEOFENCED_ADSET', name: args.adset_name || `${biz.name} Local Geo Boost`, daily_budget_inr: args.daily_budget_inr || 300, lat: biz.lat, lng: biz.lng, radius_km: args.radius_km || 15 };
    const title = args.mode === 'PROPOSE_PAUSE_ADSET' ? `Pause Meta Ad Set ${args.adset_id}` : `Launch PAUSED Geo-Ad: ${payload.name} (₹${payload.daily_budget_inr}/day, ${payload.radius_km}km)`;
    const info = db.prepare('INSERT INTO approvals (business_id, tool_name, title, rationale, payload_json, status) VALUES (?, ?, ?, ?, ?, "PENDING")')
      .run(biz.id, 'meta_ads_executor', title, args.rationale || 'Proposed by Super Jarvis', JSON.stringify(payload));
    return { queuedForApproval: true, approvalId: info.lastInsertRowid, title };
  }

  if (name === 'save_persistent_memory') {
    db.prepare('INSERT INTO memory_facts (business_id, category, fact) VALUES (?, ?, ?)').run(biz.id, args.category, args.fact);
    return { saved: true };
  }

  if (name === 'send_phone_alert') {
    if (!process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_CHAT_ID) return { sent: false, note: 'Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID for instant phone pushes.' };
    await axios.post(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, { chat_id: process.env.TELEGRAM_CHAT_ID, text: `🤖 *Super Jarvis (${biz.name})*\n\n${args.message}`, parse_mode: 'Markdown' });
    return { sent: true };
  }

  throw new Error(`Unknown tool: ${name}`);
}

export async function executeApprovedMetaAction(payload) {
  const token = process.env.META_ACCESS_TOKEN, adAcc = process.env.META_AD_ACCOUNT_ID;
  if (!token) throw new Error('META_ACCESS_TOKEN missing');
  if (payload.mode === 'PAUSE_ADSET') {
    const { data } = await axios.post(`${META_API}/${payload.adset_id}`, { status: 'PAUSED' }, { headers: { Authorization: `Bearer ${token}` } });
    return { executed: true, metaResponse: data };
  }
  if (payload.mode === 'CREATE_GEOFENCED_ADSET') {
    if (!adAcc || !process.env.META_DEFAULT_CAMPAIGN_ID) throw new Error('META_AD_ACCOUNT_ID & META_DEFAULT_CAMPAIGN_ID required');
    const { data } = await axios.post(`${META_API}/act_${adAcc}/adsets`, {
      name: payload.name, campaign_id: process.env.META_DEFAULT_CAMPAIGN_ID, daily_budget: Math.round(payload.daily_budget_inr * 100),
      billing_event: 'IMPRESSIONS', optimization_goal: 'REACH', bid_strategy: 'LOWEST_COST_WITHOUT_CAP', status: 'PAUSED',
      targeting: { geo_locations: { custom_locations: [{ latitude: payload.lat, longitude: payload.lng, radius: payload.radius_km, distance_unit: 'kilometer' }] }, publisher_platforms: ['instagram', 'facebook'], instagram_positions: ['reels', 'stream', 'story'] }
    }, { headers: { Authorization: `Bearer ${token}` } });
    return { executed: true, adSetId: data.id };
  }
  throw new Error('Unsupported mode');
}
