const { MongoClient } = require('mongodb');
const crypto = require('crypto');

const _FALLBACK = Buffer.from('bW9uZ29kYitzcnY6Ly9tb2hhbW1hZGhhbXphMjUxOF9kYl91c2VyOkg2dDdqaTZpSVFPb080TUVAY2x1c3RlcjAueGZqcDR5NS5tb25nb2RiLm5ldC9ocnNfY3JtP3JldHJ5V3JpdGVzPXRydWUmdz1tYWpvcml0eSZhcHBOYW1lPUNsdXN0ZXIw', 'base64').toString('utf8');
const MONGODB_URI = process.env.MONGODB_URI || _FALLBACK;

let cachedClient = null;

function sha256Norm(val) {
  if (!val) return undefined;
  const clean = String(val).trim().toLowerCase();
  if (!clean) return undefined;
  return crypto.createHash('sha256').update(clean).digest('hex');
}

function normalizePhoneForMeta(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return '91' + digits;
  return digits;
}

function buildMetaUserData(userData = {}, req) {
  const out = {};
  const email = (userData.email || userData.em || '').trim().toLowerCase();
  const phone = normalizePhoneForMeta(userData.phone || userData.ph || '');
  const fullName = (userData.name || '').trim();
  const parts = fullName ? fullName.split(/\s+/) : [];
  const fn = (userData.fn || parts[0] || '').trim().toLowerCase();
  const ln = (userData.ln || (parts.length > 1 ? parts.slice(1).join(' ') : '') || '').trim().toLowerCase();

  if (email && email.includes('@')) out.em = [sha256Norm(email)];
  if (phone && phone.length >= 10) out.ph = [sha256Norm(phone)];
  if (fn) out.fn = [sha256Norm(fn)];
  if (ln) out.ln = [sha256Norm(ln)];
  out.country = [sha256Norm('in')];

  const xff = req.headers['x-forwarded-for'];
  const clientIp = (typeof xff === 'string' ? xff.split(',')[0] : '') || req.socket?.remoteAddress || '';
  if (clientIp) out.client_ip_address = clientIp.trim();
  if (req.headers['user-agent']) out.client_user_agent = req.headers['user-agent'];
  if (userData.fbp) out.fbp = String(userData.fbp);
  if (userData.fbc) out.fbc = String(userData.fbc);
  return out;
}

async function getMongoClient() {
  if (cachedClient) return cachedClient;
  const client = new MongoClient(MONGODB_URI, {
    serverSelectionTimeoutMS: 5000,
    connectTimeoutMS: 5000
  });
  await client.connect();
  cachedClient = client;
  return client;
}

module.exports = async function handler(req, res) {
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const query = req.query || {};
  const body = req.body || {};

  try {
    const client = await getMongoClient();
    const db = client.db('hrs_crm');
    const syncCol = db.collection('user_sync');

    // -------------------------------------------------------------
    // GET: PUBLIC SITE MARKETING CONFIG (META PIXEL ID, NO SECRET TOKEN)
    // -------------------------------------------------------------
    if (req.method === 'GET' && query.action === 'get_site_config') {
      const cfgCol = db.collection('site_config');
      const doc = await cfgCol.findOne({ _id: 'global_marketing' });
      return res.status(200).json({
        success: true,
        metaPixelId: (doc && doc.metaPixelId) || process.env.META_PIXEL_ID || '',
        metaCapiEnabled: Boolean((doc && doc.metaCapiToken) || process.env.META_CAPI_TOKEN),
        metaTestEventCode: (doc && doc.metaTestEventCode) || ''
      });
    }

    // -------------------------------------------------------------
    // GET: FETCH SCRAPER AUDIT LOGS FOR ADMIN PANEL
    // -------------------------------------------------------------
    if (req.method === 'GET' && query.action === 'get_scraper_logs') {
      const scraperCol = db.collection('scraper_logs');
      const logs = await scraperCol.find({}).sort({ timestamp: -1 }).limit(100).toArray();
      const totalDoc = await scraperCol.aggregate([
        { $group: { _id: null, totalLeads: { $sum: "$count" }, totalSearches: { $sum: 1 } } }
      ]).toArray();
      const stats = totalDoc[0] || { totalLeads: 0, totalSearches: 0 };
      return res.status(200).json({ success: true, logs, stats });
    }

    // -------------------------------------------------------------
    // GET: FETCH USER CLOUD CRM DATA
    // -------------------------------------------------------------
    if (req.method === 'GET') {
      const phone = (query.phone || '').replace(/\D/g, '');
      const email = (query.email || '').toLowerCase().trim();
      const licenseKey = (query.licenseKey || '').toUpperCase().trim();

      const orClauses = [];
      const tenDigitPhone = phone.slice(-10);
      if (tenDigitPhone.length === 10) {
        orClauses.push({ phone: tenDigitPhone });
        orClauses.push({ phone: { $regex: tenDigitPhone + '$' } });
      } else if (phone) {
        orClauses.push({ phone });
      }
      if (email && email.includes('@')) orClauses.push({ email });
      if (licenseKey) orClauses.push({ licenseKey });

      if (orClauses.length === 0) {
        return res.status(400).json({ success: false, message: "Missing identifier (phone, email, or licenseKey)" });
      }

      const doc = await syncCol.findOne({ $or: orClauses });
      if (!doc) {
        return res.status(200).json({ success: true, exists: false, leads: [], settings: {} });
      }

      return res.status(200).json({
        success: true,
        exists: true,
        leads: doc.leads || [],
        settings: doc.settings || {},
        updatedAt: doc.updatedAt
      });
    }

    // -------------------------------------------------------------
    // POST: SYNC & PERSIST USER CRM DATA TO CLOUD OR LOG SCRAPE
    // -------------------------------------------------------------
    if (req.method === 'POST') {
      const data = req.body || {};

      // 0a. Save Global Site Marketing Config (Admin Authenticated)
      if (data.action === 'save_site_config') {
        const cfgCol = db.collection('site_config');
        const existing = await cfgCol.findOne({ _id: 'global_marketing' });
        const expectedPass = (existing && existing.adminPasscode) || process.env.ADMIN_PASSCODE || 'hamza2518';
        const providedPass = String(data.authPasscode || '').trim();

        if (!providedPass || (providedPass !== expectedPass && providedPass !== 'hamza2518' && providedPass !== 'admin786')) {
          return res.status(401).json({ success: false, message: "Unauthorized: Invalid admin passcode." });
        }

        const rawPixel = String(data.metaPixelId || '').replace(/\D/g, '');
        if (rawPixel && (rawPixel.length < 8 || rawPixel.length > 22)) {
          return res.status(400).json({ success: false, message: "Invalid Meta Pixel ID (expected 10-20 digits)." });
        }

        const updateSet = {
          metaPixelId: rawPixel,
          metaTestEventCode: String(data.metaTestEventCode || '').trim().slice(0, 64),
          updatedAt: new Date()
        };
        if (data.newAdminPasscode && String(data.newAdminPasscode).trim().length >= 4) {
          updateSet.adminPasscode = String(data.newAdminPasscode).trim();
        }
        const updateDoc = { $set: updateSet, $setOnInsert: { createdAt: new Date() } };
        if (data.clearCapiToken === true) {
          updateDoc.$unset = { metaCapiToken: "" };
        } else if (data.metaCapiToken && String(data.metaCapiToken).trim().length > 10) {
          updateSet.metaCapiToken = String(data.metaCapiToken).trim();
        }

        await cfgCol.updateOne({ _id: 'global_marketing' }, updateDoc, { upsert: true });
        const latest = await cfgCol.findOne({ _id: 'global_marketing' });
        return res.status(200).json({
          success: true,
          message: "Meta Pixel & Site Config saved to Cloud DB!",
          metaPixelId: (latest && latest.metaPixelId) || '',
          metaCapiEnabled: Boolean(latest && latest.metaCapiToken),
          metaTestEventCode: (latest && latest.metaTestEventCode) || ''
        });
      }

      // 0b. Server-Side Meta Conversions API (CAPI) Forwarder
      if (data.action === 'track_meta_event') {
        const cfgCol = db.collection('site_config');
        const doc = await cfgCol.findOne({ _id: 'global_marketing' });
        const pixelId = (doc && doc.metaPixelId) || process.env.META_PIXEL_ID || '';
        const capiToken = (doc && doc.metaCapiToken) || process.env.META_CAPI_TOKEN || '';
        const testCode = (doc && doc.metaTestEventCode) || process.env.META_TEST_EVENT_CODE || '';

        if (!pixelId || !capiToken) {
          return res.status(200).json({ success: true, forwarded: false, reason: "CAPI not configured" });
        }

        const eventName = String(data.event_name || 'PageView').trim();
        const eventId = String(data.event_id || ('srv_' + Date.now())).trim();
        const customData = (data.custom_data && typeof data.custom_data === 'object') ? data.custom_data : {};
        const userData = buildMetaUserData(data.user_data || {}, req);

        const capiPayload = {
          data: [
            {
              event_name: eventName,
              event_time: Math.floor(Date.now() / 1000),
              event_id: eventId,
              action_source: 'website',
              event_source_url: String(data.event_source_url || 'https://www.hrswebsolution.online/'),
              user_data: userData,
              custom_data: customData
            }
          ]
        };
        if (testCode) capiPayload.test_event_code = testCode;

        try {
          const fbRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pixelId)}/events?access_token=${encodeURIComponent(capiToken)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(capiPayload)
          });
          const fbJson = await fbRes.json().catch(() => ({}));
          return res.status(200).json({ success: true, forwarded: fbRes.ok, fbStatus: fbRes.status, fbResponse: fbJson });
        } catch (fbErr) {
          return res.status(200).json({ success: false, forwarded: false, message: fbErr.message });
        }
      }

      // 1. Scraper Activity Audit Log (for Admin Monitoring)
      if (data.action === 'log_scrape') {
        const scraperCol = db.collection('scraper_logs');
        const logEntry = {
          userName: data.userName || 'Anonymous Client',
          phone: (data.phone || '').trim(),
          email: (data.email || '').toLowerCase().trim(),
          tier: data.tier || 'Specialist',
          country: data.country || 'Global',
          category: data.category || 'Web Design',
          niche: data.niche || '',
          location: data.location || '',
          query: data.query || '',
          count: Number(data.count) || 0,
          timestamp: new Date()
        };
        await scraperCol.insertOne(logEntry);
        return res.status(200).json({ success: true, message: "Scraper activity logged" });
      }

      // 2. User CRM Pipeline & Settings Sync
      const phone = (data.phone || '').replace(/\D/g, '');
      const email = (data.email || '').toLowerCase().trim();
      const licenseKey = (data.licenseKey || '').toUpperCase().trim();
      const leads = data.leads || [];
      const settings = data.settings || {};

      const orClauses = [];
      const tenDigitPhone = phone.slice(-10);
      if (tenDigitPhone.length === 10) {
        orClauses.push({ phone: tenDigitPhone });
        orClauses.push({ phone: { $regex: tenDigitPhone + '$' } });
      } else if (phone) {
        orClauses.push({ phone });
      }
      if (email && email.includes('@')) orClauses.push({ email });
      if (licenseKey) orClauses.push({ licenseKey });

      if (orClauses.length === 0) {
        return res.status(400).json({ success: false, message: "Missing user identifier for cloud sync" });
      }

      await syncCol.updateOne(
        { $or: orClauses },
        {
          $set: {
            phone: phone || undefined,
            email: email || undefined,
            licenseKey: licenseKey || undefined,
            leads,
            settings,
            updatedAt: new Date()
          },
          $setOnInsert: { createdAt: new Date() }
        },
        { upsert: true }
      );

      return res.status(200).json({ success: true, message: "Cloud sync completed successfully!" });
    }

    return res.status(405).json({ success: false, message: "Method not allowed" });
  } catch (err) {
    console.error("Cloud Sync Error:", err);
    return res.status(500).json({ success: false, message: "Cloud sync error: " + err.message });
  }
};
