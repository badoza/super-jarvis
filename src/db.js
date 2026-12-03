import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const dataDir = path.resolve('data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

export const db = new Database(path.join(dataDir, 'jarvis.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS businesses (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    website TEXT NOT NULL,
    city TEXT NOT NULL,
    pincode TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    services TEXT NOT NULL,
    language TEXT DEFAULT 'English',
    monthly_revenue_goal_inr INTEGER DEFAULT 300000,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS inventory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id TEXT NOT NULL,
    sku_name TEXT NOT NULL,
    stock_qty INTEGER NOT NULL DEFAULT 0,
    days_unsold INTEGER NOT NULL DEFAULT 0,
    unit_margin_inr REAL DEFAULT 0,
    linked_adset_id TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS deals_crm (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id TEXT NOT NULL,
    client_name TEXT NOT NULL,
    phone TEXT DEFAULT '',
    offer_interest TEXT NOT NULL,
    deal_value_inr INTEGER DEFAULT 0,
    stage TEXT DEFAULT 'NEW', -- NEW | CONTACTED | PROPOSAL | WON | LOST
    next_action TEXT DEFAULT 'Send intro WhatsApp message',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS chat_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id TEXT NOT NULL,
    role TEXT NOT NULL, -- user | model
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS approvals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    title TEXT NOT NULL,
    rationale TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT DEFAULT 'PENDING',
    execution_result TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS memory_facts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id TEXT NOT NULL,
    category TEXT NOT NULL,
    fact TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS agent_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id TEXT NOT NULL,
    trigger_type TEXT NOT NULL,
    prompt TEXT NOT NULL,
    tools_used_json TEXT NOT NULL,
    final_response TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
  );
`);

const bizCount = db.prepare('SELECT COUNT(*) AS c FROM businesses').get().c;
if (bizCount === 0) {
  db.prepare(`
    INSERT INTO businesses (id, name, category, website, city, pincode, lat, lng, services, language, monthly_revenue_goal_inr)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'badoza-tech',
    'Badoza Tech Solutions',
    'Software, Cloud Governance & Digital Transformation Agency',
    'https://badoza.store',
    'Gokak & Belagavi, Karnataka',
    '591307',
    16.1691,
    74.8239,
    'Mobile-First Websites & PWAs, E-Commerce Stores, Custom Apps, Microsoft Entra ID & Cloud Security, Local SEO & Digital Branding',
    'English + Kannada',
    300000
  );

  const insertSku = db.prepare(`
    INSERT INTO inventory (business_id, sku_name, stock_qty, days_unsold, unit_margin_inr, linked_adset_id)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  insertSku.run('badoza-tech', 'SMB Website + Local SEO Launch Pack', 6, 4, 15000, '');
  insertSku.run('badoza-tech', 'Ready E-Commerce Store Template Slots', 15, 25, 9500, '');
  insertSku.run('badoza-tech', 'Enterprise Entra ID Security Audit Slot', 0, 0, 35000, 'sample_adset_001');

  db.prepare(`
    INSERT INTO deals_crm (business_id, client_name, phone, offer_interest, deal_value_inr, stage, next_action)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run('badoza-tech', 'Belagavi Local Retail Prospect', '', 'E-Commerce Store + Local SEO', 25000, 'NEW', 'Send 60-sec video audit + WhatsApp pitch');
}

export function getBusiness(id = 'badoza-tech') {
  return db.prepare('SELECT * FROM businesses WHERE id = ?').get(id)
    || db.prepare('SELECT * FROM businesses LIMIT 1').get();
}
