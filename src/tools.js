import axios from 'axios';
import * as cheerio from 'cheerio';
import { Type } from '@google/genai';
import { db, getBusiness } from './db.js';

const META_API = 'https://graph.facebook.com/v26.0';

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371, dLat = (lat2 - lat1) * Math.PI / 180, dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return Number((R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(1));
}

export const BUILTIN_TOOL_DECLARATIONS = [
  {
    name: 'audit_website_seo_and_geo',
    description: 'Performs a live server-side HTML crawl of a website, checking Title, Meta Description, H1, OpenGraph, Canonical, JSON-LD Schema, missing image ALTs, robots.txt, sitemap.xml, /llms.txt (2026 AI Search GEO), response latency, and live Google PageSpeed score.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: { type: Type.STRING, description: 'Full website URL including https://' }
      },
      required: ['url']
    }
  },
  {
    name: 'scan_local_rivals_and_meta_ads',
    description: 'Queries OpenStreetMap Overpass API to locate real physical businesses within a km radius of the business coordinates AND queries Meta Ad Library API (India) for active competitor ads.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        radius_km: { type: Type.NUMBER, description: 'Search radius in kilometers (5 to 50)' },
        search_keyword: { type: Type.STRING, description: 'Industry or rival brand keyword to inspect in India Meta Ad Library' }
      },
      required: ['radius_km', 'search_keyword']
    }
  },
  {
    name: 'fetch_instagram_reels_and_score_boost',
    description: 'Fetches live Instagram Business Reels and Insights (reach, shares, saved, comments, avg watch time) via Instagram Graph API v26.0 and computes the mathematical Boost Readiness Score to determine the exact best Reel to boost.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        limit: { type: Type.NUMBER, description: 'Number of recent Reels to analyze (default 10)' }
      }
    }
  },
  {
    name: 'manage_inventory_and_stock_triggers',
    description: 'Reads or updates the business inventory SQLite database and detects Stock-to-Ad triggers (stock = 0 requires pausing ads; idle >= 21 days requires clearance Reels/boosts).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: { type: Type.STRING, enum: ['LIST_AND_ANALYZE', 'UPDATE_STOCK', 'ADD_SKU'] },
        sku_name: { type: Type.STRING, description: 'SKU or service slot name' },
        stock_qty: { type: Type.NUMBER, description: 'New stock count' },
        days_unsold: { type: Type.NUMBER, description: 'Days unsold (for ADD_SKU)' },
        unit_margin_inr: { type: Type.NUMBER, description: 'Unit margin in INR' },
        linked_adset_id: { type: Type.STRING, description: 'Optional Meta Ad Set ID' }
      },
      required: ['action']
    }
  },
  {
    name: 'meta_ads_read_or_propose_action',
    description: 'Reads live Meta Ads Manager campaign insights OR creates a Human-in-the-Loop Approval Ticket to launch a PAUSED geo-fenced Ad Set or pause an existing Ad Set via Meta Marketing API v26.0.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        mode: { type: Type.STRING, enum: ['READ_LIVE_INSIGHTS', 'PROPOSE_GEOFENCED_ADSET', 'PROPOSE_PAUSE_ADSET'] },
        adset_name: { type: Type.STRING, description: 'Name for the new Ad Set' },
        adset_id: { type: Type.STRING, description: 'Existing Ad Set ID to pause' },
        daily_budget_inr: { type: Type.NUMBER, description: 'Daily budget in INR (e.g. 300)' },
        radius_km: { type: Type.NUMBER, description: 'Geo-fence radius in km around business' },
        rationale: { type: Type.STRING, description: 'Clear business reason why the owner should approve this action' }
      },
      required: ['mode']
    }
  },
  {
    name: 'save_persistent_memory',
    description: 'Saves an important business decision, client preference, rival insight, or strategic goal into permanent SQLite memory so Jarvis remembers it in future sessions.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        category: { type: Type.STRING, description: 'e.g. STRATEGY, RIVAL, SEO, PREFERENCE' },
        fact: { type: Type.STRING, description: 'Concise factual insight to remember permanently' }
      },
      required: ['category', 'fact']
    }
  },
  {
    name: 'send_phone_alert',
    description: 'Sends an immediate summary or urgent alert to the business owner phone via Telegram Bot API.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        message: { type: Type.STRING, description: 'Crisp alert text to push to the owner phone' }
      },
      required: ['message']
    }
  }
];

export async function executeBuiltinTool(name, args, businessId) {
  const biz = getBusiness(businessId);

  if (name === 'audit_website_seo_and_geo') {
    const targetUrl = args.url || biz.website;
    const origin = new URL(targetUrl).origin;
    const start = Date.now();
    const { data: html, status } = await axios.get(targetUrl, {
      timeout: 12000,
      headers: { 'User-Agent': 'SuperJarvisCrawler/2.0' }
    });
    const loadMs = Date.now() - start;
    const $ = cheerio.load(html);

    const checkFile = async (p) => {
      try {
        const r = await axios.get(`${origin}${p}`, { timeout: 5000, validateStatus: () => true });
        return r.status === 200;
      } catch { return false; }
    };

    const [hasRobots, hasSitemap, hasLlmsTxt] = await Promise.all([
      checkFile('/robots.txt'),
      checkFile('/sitemap.xml'),
      checkFile('/llms.txt')
    ]);

    const title = $('title').text().trim();
    const metaDesc = $('meta[name="description"]').attr('content')?.trim() || '';
    const h1s = $('h1').map((_, el) => $(el).text().trim()).get();
    const canonical = $('link[rel="canonical"]').attr('href') || null;
    const ogTitle = $('meta[property="og:title"]').attr('content') || null;
    const images = $('img');
    const missingAlt = images.filter((_, el) => !$(el).attr('alt')?.trim()).length;
    const schemaCount = $('script[type="application/ld+json"]').length;
    const hasViewport = $('meta[name="viewport"]').length > 0;

    let psiMobilePerf = null;
    if (process.env.GOOGLE_PSI_API_KEY) {
      try {
        const psi = await axios.get(
          `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(targetUrl)}&strategy=mobile&category=PERFORMANCE&key=${process.env.GOOGLE_PSI_API_KEY}`,
          { timeout: 20000 }
        );
        psiMobilePerf = Math.round((psi.data?.lighthouseResult?.categories?.performance?.score || 0) * 100);
      } catch {}
    }

    let score = 100;
    const issues = [];
    if (!title || title.length < 30 || title.length > 65) { score -= 12; issues.push(`Title length ${title.length} chars (ideal 45-60)`); }
    if (!metaDesc || metaDesc.length < 110) { score -= 12; issues.push('Meta description missing or under 110 chars'); }
    if (h1s.length !== 1) { score -= 10; issues.push(`Found ${h1s.length} H1 tags (ideal exactly 1)`); }
    if (!canonical) { score -= 8; issues.push('Missing canonical URL tag'); }
    if (!ogTitle) { score -= 6; issues.push('Missing OpenGraph social preview tags'); }
    if (missingAlt > 0) { score -= 8; issues.push(`${missingAlt}/${images.length} images missing ALT text`); }
    if (schemaCount === 0) { score -= 14; issues.push('Missing LocalBusiness/Organization JSON-LD Schema'); }
    if (!hasViewport) { score -= 10; issues.push('Missing mobile viewport tag'); }
    if (!hasLlmsTxt) { score -= 10; issues.push('Missing /llms.txt for 2026 AI Search (GEO) visibility'); }
    if (!hasSitemap) { score -= 5; issues.push('Missing /sitemap.xml'); }
    if (!hasRobots) { score -= 5; issues.push('Missing /robots.txt'); }

    return {
      url: targetUrl,
      httpStatus: status,
      loadMs,
      seoGeoScore: Math.max(0, score),
      psiMobilePerf,
      extracted: { title, metaDesc, h1s, canonical, schemaCount, totalImages: images.length, missingAlt, hasRobots, hasSitemap, hasLlmsTxt },
      issues
    };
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
        city: el.tags['addr:city'] || biz.city,
        distanceKm: haversineKm(biz.lat, biz.lng, el.lat, el.lon),
        metaAdLibraryUrl: `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=IN&q=${encodeURIComponent(el.tags.name)}`
      }));
    } catch (e) {
      localPlaces = [{ warning: `Overpass API timeout: ${e.message}` }];
    }

    let activeMetaAds = [];
    if (process.env.META_ACCESS_TOKEN && args.search_keyword) {
      try {
        const { data } = await axios.get(`${META_API}/ads_archive`, {
          params: {
            access_token: process.env.META_ACCESS_TOKEN,
            ad_reached_countries: "['IN']",
            ad_active_status: 'ACTIVE',
            search_terms: args.search_keyword,
            fields: 'page_name,ad_delivery_start_time,ad_creative_bodies,ad_snapshot_url',
            limit: 6
          },
          timeout: 12000
        });
        activeMetaAds = data.data || [];
      } catch (e) {
        activeMetaAds = [{ note: `Meta Ad Library query failed: ${e.response?.data?.error?.message || e.message}` }];
      }
    } else {
      activeMetaAds = [{ note: 'Set META_ACCESS_TOKEN in .env to pull live India Meta Ad Library creatives programmatically.' }];
    }

    return { center: { city: biz.city, lat: biz.lat, lng: biz.lng, radiusKm }, localPlacesCount: localPlaces.length, localPlaces: localPlaces.slice(0, 10), activeMetaAds };
  }

  if (name === 'fetch_instagram_reels_and_score_boost') {
    const token = process.env.META_ACCESS_TOKEN;
    const igId = process.env.IG_BUSINESS_ACCOUNT_ID;
    if (!token || !igId) {
      return {
        connected: false,
        instructions: 'Add IG_BUSINESS_ACCOUNT_ID and META_ACCESS_TOKEN (with instagram_basic, instagram_manage_insights) in .env to pull live Reels automatically.'
      };
    }

    const { data: mediaRes } = await axios.get(`${META_API}/${igId}/media`, {
      params: { fields: 'id,caption,media_type,media_product_type,permalink,timestamp', limit: args.limit || 10, access_token: token }
    });
    const reels = (mediaRes.data || []).filter(m => m.media_product_type === 'REELS' || m.media_type === 'VIDEO');

    const scored = [];
    for (const r of reels.slice(0, 6)) {
      try {
        const { data: ins } = await axios.get(`${META_API}/${r.id}/insights`, {
          params: { metric: 'reach,shares,saved,comments,ig_reels_avg_watch_time', access_token: token }
        });
        const map = Object.fromEntries((ins.data || []).map(m => [m.name, m.values?.[0]?.value || 0]));
        const reach = Math.max(1, map.reach || 1);
        const shareRate = ((map.shares || 0) / reach) * 100;
        const saveRate = ((map.saved || 0) / reach) * 100;
        const commentRate = ((map.comments || 0) / reach) * 100;
        const watchBonus = Math.min(40, ((map.ig_reels_avg_watch_time || 0) / 1000) * 2.2);
        const boostScore = Number(Math.min(100, shareRate * 12 + saveRate * 10 + commentRate * 6 + watchBonus).toFixed(1));
        scored.push({ id: r.id, caption: (r.caption || '').slice(0, 90), permalink: r.permalink, metrics: map, boostScore });
      } catch {}
    }

    scored.sort((a, b) => b.boostScore - a.boostScore);
    return { connected: true, analyzedCount: scored.length, winner: scored[0] || null, allScored: scored };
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
      if (s.stock_qty === 0) {
        triggers.push({ severity: 'CRITICAL', type: 'PAUSE_AD', sku: s.sku_name, linked_adset_id: s.linked_adset_id, reason: 'Stock is 0 — pause linked Meta Ad Set immediately.' });
      } else if (s.stock_qty >= 10 && s.days_unsold >= 21) {
        triggers.push({ severity: 'HIGH', type: 'CLEARANCE_CAMPAIGN', sku: s.sku_name, reason: `${s.stock_qty} units stagnant for ${s.days_unsold} days — run a geo-targeted clearance Reel + ₹400/day boost.` });
      }
    }
    return { totalSkus: items.length, items, stockToAdTriggers: triggers };
  }

  if (name === 'meta_ads_read_or_propose_action') {
    if (args.mode === 'READ_LIVE_INSIGHTS') {
      if (!process.env.META_ACCESS_TOKEN || !process.env.META_AD_ACCOUNT_ID) {
        return { connected: false, instructions: 'Set META_ACCESS_TOKEN and META_AD_ACCOUNT_ID in .env to read live Meta Ads spend, CTR, and CPL.' };
      }
      const { data } = await axios.get(`${META_API}/act_${process.env.META_AD_ACCOUNT_ID}/insights`, {
        params: { date_preset: 'last_7d', fields: 'campaign_name,spend,impressions,clicks,ctr,cpc', access_token: process.env.META_ACCESS_TOKEN }
      });
      return { connected: true, last7DaysInsights: data.data || [] };
    }

    // Financial & Write Safety: Always create an auditable Approval Ticket in SQLite
    const payload = args.mode === 'PROPOSE_PAUSE_ADSET'
      ? { mode: 'PAUSE_ADSET', adset_id: args.adset_id }
      : {
          mode: 'CREATE_GEOFENCED_ADSET',
          name: args.adset_name || `${biz.name} Local Geo Boost`,
          daily_budget_inr: args.daily_budget_inr || 300,
          lat: biz.lat,
          lng: biz.lng,
          radius_km: args.radius_km || 15
        };

    const title = args.mode === 'PROPOSE_PAUSE_ADSET'
      ? `Pause Meta Ad Set ${args.adset_id}`
      : `Launch PAUSED Geo-Ad: ${payload.name} (₹${payload.daily_budget_inr}/day, ${payload.radius_km}km)`;

    const info = db.prepare(`
      INSERT INTO approvals (business_id, tool_name, title, rationale, payload_json, status)
      VALUES (?, ?, ?, ?, ?, 'PENDING')
    `).run(biz.id, 'meta_ads_executor', title, args.rationale || 'Recommended by Business Jarvis', JSON.stringify(payload));

    return {
      queuedForApproval: true,
      approvalId: info.lastInsertRowid,
      title,
      message: 'Action queued in Approval Gate. Owner must tap Approve in Mission Control to execute live on Meta Marketing API v26.0.'
    };
  }

  if (name === 'save_persistent_memory') {
    db.prepare('INSERT INTO memory_facts (business_id, category, fact) VALUES (?, ?, ?)').run(biz.id, args.category, args.fact);
    return { saved: true };
  }

  if (name === 'send_phone_alert') {
    if (!process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_CHAT_ID) {
      return { sent: false, note: 'Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env for free instant phone push notifications.' };
    }
    await axios.post(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      chat_id: process.env.TELEGRAM_CHAT_ID,
      text: `🤖 *Super Jarvis (${biz.name})*\n\n${args.message}`,
      parse_mode: 'Markdown'
    });
    return { sent: true, channel: 'Telegram' };
  }

  throw new Error(`Unknown built-in tool: ${name}`);
}

export async function executeApprovedMetaAction(payload) {
  const token = process.env.META_ACCESS_TOKEN;
  const adAcc = process.env.META_AD_ACCOUNT_ID;
  if (!token) throw new Error('META_ACCESS_TOKEN missing in .env');

  if (payload.mode === 'PAUSE_ADSET') {
    const { data } = await axios.post(`${META_API}/${payload.adset_id}`, { status: 'PAUSED' }, {
      headers: { Authorization: `Bearer ${token}` }
    });
    return { executed: true, metaResponse: data };
  }

  if (payload.mode === 'CREATE_GEOFENCED_ADSET') {
    if (!adAcc || !process.env.META_DEFAULT_CAMPAIGN_ID) {
      throw new Error('META_AD_ACCOUNT_ID and META_DEFAULT_CAMPAIGN_ID required in .env');
    }
    const { data } = await axios.post(`${META_API}/act_${adAcc}/adsets`, {
      name: payload.name,
      campaign_id: process.env.META_DEFAULT_CAMPAIGN_ID,
      daily_budget: Math.round(payload.daily_budget_inr * 100),
      billing_event: 'IMPRESSIONS',
      optimization_goal: 'REACH',
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
      status: 'PAUSED',
      targeting: {
        geo_locations: {
          custom_locations: [{ latitude: payload.lat, longitude: payload.lng, radius: payload.radius_km, distance_unit: 'kilometer' }]
        },
        publisher_platforms: ['instagram', 'facebook'],
        instagram_positions: ['reels', 'stream', 'story']
      }
    }, { headers: { Authorization: `Bearer ${token}` } });
    return { executed: true, adSetId: data.id, metaResponse: data };
  }
  throw new Error('Unsupported approval payload mode');
}
