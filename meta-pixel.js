/* ==========================================================================
   HRS WEB SOLUTIONS — META PIXEL + CONVERSIONS API (CAPI) TRACKING ENGINE
   Supports: PageView, ViewContent, InitiateCheckout, AddPaymentInfo, Purchase, Contact
   ========================================================================== */
(function initHrsMetaPixel() {
  if (window.HRS_META && window.HRS_META.__initialized) return;

  const LS_PIXEL_KEY = 'osp_meta_pixel_id';
  const LS_TEST_CODE_KEY = 'osp_meta_test_code';
  const LS_CAPI_ENABLED_KEY = 'osp_meta_capi_enabled';

  // Active Meta Pixel ID (instant 0ms init; can also be overridden from /admin Cloud Settings):
  const HARDCODED_PIXEL_ID = '4291564931134181';

  const state = {
    __initialized: true,
    pixelId: '',
    capiEnabled: false,
    testEventCode: '',
    fbqReady: false,
    configLoaded: false,
    pageTracked: false,
    userData: {},
    queue: []
  };

  const debugMode = new URLSearchParams(window.location.search).get('pixel_debug') === '1';

  function logDebug(msg, payload) {
    if (!debugMode) return;
    console.log('[HRS Meta Pixel]', msg, payload || '');
    try {
      let box = document.getElementById('hrsMetaDebugBox');
      if (!box && document.body) {
        box = document.createElement('div');
        box.id = 'hrsMetaDebugBox';
        box.style.cssText = 'position:fixed;bottom:14px;right:14px;z-index:99999;max-width:340px;background:#070d1f;color:#e2e8f0;border:1px solid #3b82f6;border-radius:12px;padding:10px 12px;font-family:monospace;font-size:11px;box-shadow:0 12px 35px rgba(0,0,0,0.65);line-height:1.45;';
        box.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;color:#60a5fa;font-weight:700;"><span>Meta Pixel Debug</span><button onclick="this.parentElement.parentElement.remove()" style="color:#94a3b8;background:none;border:none;cursor:pointer;">✕</button></div><div id="hrsMetaDebugLog"></div>';
        document.body.appendChild(box);
      }
      const logEl = document.getElementById('hrsMetaDebugLog');
      if (logEl) {
        const line = document.createElement('div');
        line.style.cssText = 'border-top:1px solid rgba(255,255,255,0.08);padding-top:3px;margin-top:3px;word-break:break-word;';
        line.textContent = `${msg}${payload ? ' ' + JSON.stringify(payload) : ''}`;
        logEl.appendChild(line);
      }
    } catch (e) {}
  }

  function getCookie(name) {
    try {
      const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
      return m ? decodeURIComponent(m[1]) : '';
    } catch (e) {
      return '';
    }
  }

  function getFbc() {
    const cookieFbc = getCookie('_fbc');
    if (cookieFbc) return cookieFbc;
    try {
      const fbclid = new URLSearchParams(window.location.search).get('fbclid');
      if (fbclid) return 'fb.1.' + Date.now() + '.' + fbclid;
    } catch (e) {}
    return '';
  }

  function cleanPixelId(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    return digits.length >= 8 && digits.length <= 22 ? digits : '';
  }

  function genEventId(prefix) {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function normalizeCustomerForMeta(data = {}) {
    const out = {};
    const email = String(data.email || data.em || '').trim().toLowerCase();
    const digits = String(data.phone || data.ph || '').replace(/\D/g, '');
    const phone = digits.length === 10 ? '91' + digits : digits;
    const fullName = String(data.name || '').trim();
    const parts = fullName ? fullName.split(/\s+/) : [];
    const fn = String(data.fn || parts[0] || '').trim().toLowerCase();
    const ln = String(data.ln || (parts.length > 1 ? parts.slice(1).join(' ') : '') || '').trim().toLowerCase();

    if (email && email.includes('@')) out.em = email;
    if (phone && phone.length >= 10) out.ph = phone;
    if (fn) out.fn = fn;
    if (ln) out.ln = ln;
    out.country = 'in';
    return out;
  }

  function ensureFbqStub() {
    if (window.fbq) return;
    !(function (f, b, e, v, n, t, s) {
      if (f.fbq) return;
      n = f.fbq = function () {
        n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
      };
      if (!f._fbq) f._fbq = n;
      n.push = n;
      n.loaded = !0;
      n.version = '2.0';
      n.queue = [];
      t = b.createElement(e);
      t.async = !0;
      t.src = v;
      s = b.getElementsByTagName(e)[0];
      if (s && s.parentNode) s.parentNode.insertBefore(t, s);
      else b.head.appendChild(t);
    })(window, document, 'script', 'https://connect.facebook.net/en_US/fbevents.js');
  }

  function bootstrapPixel(pixelId) {
    const validId = cleanPixelId(pixelId);
    if (!validId) return false;

    const alreadySame = state.fbqReady && state.pixelId === validId;
    state.pixelId = validId;

    if (!alreadySame) {
      ensureFbqStub();
      const advMatch = Object.keys(state.userData).length ? state.userData : undefined;
      if (advMatch) window.fbq('init', validId, advMatch);
      else window.fbq('init', validId);
      state.fbqReady = true;
      logDebug('Initialized Pixel ID: ' + validId);
    }

    flushQueue();
    return true;
  }

  function sendServerCapi(eventName, params, userData, eventId) {
    if (window.location.protocol === 'file:') return;
    if (!state.pixelId && !state.capiEnabled) return;
    try {
      const payload = {
        action: 'track_meta_event',
        event_name: eventName,
        event_id: eventId,
        event_source_url: window.location.href,
        custom_data: params || {},
        user_data: {
          email: userData.email || userData.em || '',
          phone: userData.phone || userData.ph || '',
          name: userData.name || '',
          fn: userData.fn || '',
          ln: userData.ln || '',
          fbp: getCookie('_fbp'),
          fbc: getFbc()
        }
      };
      fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify(payload)
      }).catch(() => {});
    } catch (e) {}
  }

  function dispatchEvent(eventName, params = {}, userData = {}, eventId) {
    const eid = eventId || genEventId(eventName.toLowerCase().slice(0, 4));

    if (userData && (userData.email || userData.phone || userData.name || userData.em || userData.ph)) {
      const merged = { ...state.userData, ...normalizeCustomerForMeta(userData) };
      state.userData = merged;
      if (state.fbqReady && state.pixelId && window.fbq) {
        window.fbq('init', state.pixelId, merged);
      }
    }

    if (state.fbqReady && state.pixelId && window.fbq) {
      window.fbq('track', eventName, params, { eventID: eid });
      logDebug(`Fired ${eventName} (${eid})`, params);
    }

    sendServerCapi(eventName, params, userData, eid);
    return eid;
  }

  function flushQueue() {
    if (!state.fbqReady || !state.queue.length) return;
    const pending = state.queue.splice(0, state.queue.length);
    pending.forEach(item => dispatchEvent(item.eventName, item.params, item.userData, item.eventId));
  }

  function getStoredUser() {
    try {
      const u = JSON.parse(localStorage.getItem('osp_auth_user') || '{}');
      return {
        name: u.name || localStorage.getItem('osp_buyer_name') || '',
        phone: u.phone || localStorage.getItem('osp_buyer_phone') || '',
        email: u.email || localStorage.getItem('osp_buyer_email') || ''
      };
    } catch (e) {
      return {};
    }
  }

  function fireInitialPageAndContent() {
    if (state.pageTracked) return;
    state.pageTracked = true;

    const path = (window.location.pathname || '/').toLowerCase();
    const params = new URLSearchParams(window.location.search);
    const planParam = (params.get('plan') || '').toLowerCase();

    track('PageView', {});

    if (path.includes('pricing') || path === '/' || path.includes('index.html')) {
      const is3200 = planParam === '3200' || planParam === 'bundle' || planParam === 'master';
      track('ViewContent', {
        content_name: is3200 ? 'Outreach Studio Pro - Master Bundle (₹3,200)' : 'Outreach Studio Pro - Specialist Plan (₹1,999)',
        content_ids: [is3200 ? 'osp_master_3200' : 'osp_specialist_1999'],
        content_type: 'product',
        currency: 'INR',
        value: is3200 ? 3200 : 1999
      });
    } else if (path.includes('features') || path.includes('how-it-works') || path.includes('leads-vault') || path.includes('services') || path.includes('portfolio') || path.includes('why-us')) {
      track('ViewContent', {
        content_name: document.title || path,
        content_ids: ['osp_specialist_1999'],
        content_type: 'product',
        currency: 'INR',
        value: 1999
      });
    }
  }

  function track(eventName, params = {}, userData = {}, eventId) {
    const eid = eventId || genEventId(eventName.toLowerCase().slice(0, 4));

    if (eventName === 'Purchase') {
      const orderId = params.order_id || '';
      if (orderId && String(orderId).startsWith('pay_founder_sim_')) {
        logDebug('Skipped Purchase (founder simulation): ' + orderId);
        return null;
      }
      if (Number(params.value) < 100) {
        logDebug('Skipped Purchase (₹1 live test mode): ' + params.value);
        return null;
      }
      if (orderId && localStorage.getItem('osp_meta_pur_' + orderId)) {
        logDebug('Skipped duplicate Purchase: ' + orderId);
        return null;
      }
      if (orderId) {
        try { localStorage.setItem('osp_meta_pur_' + orderId, '1'); } catch (e) {}
      }
    }

    if (!state.fbqReady) {
      if (!state.configLoaded) {
        state.queue.push({ eventName, params, userData, eventId: eid });
        logDebug(`Queued ${eventName} waiting for Pixel ID`);
        return eid;
      }
      logDebug(`No Meta Pixel ID configured yet — skipped ${eventName}`);
      if (state.capiEnabled) sendServerCapi(eventName, params, userData, eid);
      return eid;
    }

    return dispatchEvent(eventName, params, userData, eid);
  }

  function setUserData(userData = {}) {
    state.userData = { ...state.userData, ...normalizeCustomerForMeta(userData) };
    if (state.fbqReady && state.pixelId && window.fbq) {
      window.fbq('init', state.pixelId, state.userData);
    }
  }

  async function loadConfigAndInit() {
    // Seed known user details if available
    const savedUser = getStoredUser();
    if (savedUser.email || savedUser.phone || savedUser.name) {
      state.userData = normalizeCustomerForMeta(savedUser);
    }

    // Immediate local/cached Pixel ID (zero-delay firing)
    const cachedId = cleanPixelId(window.HRS_META_PIXEL_ID || localStorage.getItem(LS_PIXEL_KEY) || HARDCODED_PIXEL_ID);
    try {
      state.capiEnabled = localStorage.getItem(LS_CAPI_ENABLED_KEY) === 'true';
      state.testEventCode = localStorage.getItem(LS_TEST_CODE_KEY) || '';
    } catch (e) {}

    if (cachedId) {
      bootstrapPixel(cachedId);
    }

    fireInitialPageAndContent();

    // Refresh authoritative Pixel ID from MongoDB site_config
    if (window.location.protocol !== 'file:') {
      try {
        const resp = await fetch('/api/sync?action=get_site_config', { cache: 'no-store' });
        if (resp.ok) {
          const cfg = await resp.json();
          const cloudId = cleanPixelId(cfg.metaPixelId);
          state.capiEnabled = Boolean(cfg.metaCapiEnabled);
          state.testEventCode = cfg.metaTestEventCode || '';
          try {
            localStorage.setItem(LS_CAPI_ENABLED_KEY, state.capiEnabled ? 'true' : 'false');
            localStorage.setItem(LS_TEST_CODE_KEY, state.testEventCode);
            if (cloudId) localStorage.setItem(LS_PIXEL_KEY, cloudId);
            else if (cfg.success && cfg.metaPixelId === '') localStorage.removeItem(LS_PIXEL_KEY);
          } catch (e) {}

          state.configLoaded = true;
          if (cloudId) {
            bootstrapPixel(cloudId);
          } else if (!cachedId) {
            state.queue = [];
            logDebug('Meta Pixel ID not set yet. Paste it in /admin -> Settings.');
          }
          return;
        }
      } catch (e) {}
    }

    state.configLoaded = true;
    if (!cachedId) state.queue = [];
  }

  // Track WhatsApp CTA clicks across all pages as Contact
  document.addEventListener('click', (e) => {
    const link = e.target && e.target.closest ? e.target.closest('a[href*="wa.me"]') : null;
    if (!link) return;
    track('Contact', {
      content_name: (link.textContent || 'WhatsApp Inquiry').trim().slice(0, 80),
      content_category: 'WhatsApp'
    });
  });

  window.HRS_META = {
    track,
    setUserData,
    getState: () => ({ ...state }),
    refreshConfig: loadConfigAndInit
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadConfigAndInit);
  } else {
    loadConfigAndInit();
  }
})();
