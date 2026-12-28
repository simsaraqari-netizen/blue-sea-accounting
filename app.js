/**
 * البحر الأزرق العقارية — منطق تطبيق الهاتف (PWA) والمزامنة الثنائية مع Google Sheets
 */
(() => {
  const Engine = window.AccountingEngine;
  const STORAGE_KEYS = {
    API_URL: 'bs_api_url_v1',
    SESSION_AUTH: 'bs_saved_session_v1',
    CACHED_DATA: 'bs_cached_data_v1',
    CUSTOM_CATALOG: 'bs_custom_catalog_v1',
    DEMO_TX: 'bs_demo_tx_v1',
    DEMO_EMPS: 'bs_demo_emps_v1',
    DEMO_USERS: 'bs_demo_users_v1'
  };

  function loadLocalCatalog() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.CUSTOM_CATALOG) || 'null');
      if (parsed && typeof parsed === 'object') {
        return {
          types: Array.isArray(parsed.types) ? parsed.types : [],
          details: parsed.details && typeof parsed.details === 'object' ? parsed.details : {}
        };
      }
    } catch {}
    return { types: [], details: {} };
  }

  function saveLocalCatalog(cat) {
    try { localStorage.setItem(STORAGE_KEYS.CUSTOM_CATALOG, JSON.stringify(cat)); } catch {}
  }

  function mergeCatalogs(a, b) {
    const typesMap = new Map();
    [...(a.types || []), ...(b.types || [])].forEach((t) => {
      if (t && t.name) typesMap.set(String(t.name).trim(), { name: String(t.name).trim(), direction: t.direction === 'inflow' ? 'inflow' : 'outflow' });
    });
    const details = {};
    const allKeys = new Set([...Object.keys(a.details || {}), ...Object.keys(b.details || {})]);
    allKeys.forEach((k) => {
      const merged = Array.from(new Set([...((a.details && a.details[k]) || []), ...((b.details && b.details[k]) || [])].map((x) => String(x || '').trim()).filter(Boolean)));
      if (merged.length) details[k] = merged;
    });
    return { types: Array.from(typesMap.values()), details };
  }

  const savedSession = (() => {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEYS.SESSION_AUTH) || 'null') || {}; }
    catch { return {}; }
  })();

  const DEFAULT_API_URL = 'https://script.google.com/macros/s/AKfycbzTNNBmTnZlRMv2EuQphSH-xbb4DLX619BE2QxJ1Tg32feV6pbHfi8NJfwU8SbbLpHc/exec';
  const rawSavedUrl = localStorage.getItem(STORAGE_KEYS.API_URL) || '';
  const validSavedUrl = rawSavedUrl.startsWith('https://script.google.com/macros/s/') ? rawSavedUrl : '';
  if (rawSavedUrl && !validSavedUrl) localStorage.removeItem(STORAGE_KEYS.API_URL);

  const state = {
    apiUrl: validSavedUrl || DEFAULT_API_URL,
    phone: savedSession.phone || '',
    password: savedSession.password || '',
    role: null,
    roleLabel: '',
    permissions: {},
    spreadsheetTitle: 'المحاسب العقاري',
    syncedAt: '',
    openingBalance: { cashbox: 0, partnerB: 0, partnerA: 0 },
    employees: [],
    customCatalog: loadLocalCatalog(),
    rawTransactions: [],
    transactions: [],
    analytics: null,
    activeView: 'dashboard',
    pendingDeleteRow: null,
    mediaItems: [], // حتى 10 مرفقات: { kind: 'existing', url } أو { kind: 'new', name, mimeType, dataUrl, base64 }
    ledgerLimit: 40,
    ledgerPeriod: 'all',
    charts: {}
  };

  function parseAttachmentUrls(raw) {
    return String(raw || '').split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean);
  }

  function autoGrowTextarea(el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 132) + 'px';
  }

  function renderMediaGrid() {
    const grid = $('#tx-media-grid');
    const counter = $('#tx-media-counter');
    if (counter) counter.textContent = `(${state.mediaItems.length} / 10)`;
    if (!grid) return;
    if (!state.mediaItems.length) {
      grid.hidden = true;
      grid.innerHTML = '';
      return;
    }
    grid.hidden = false;
    grid.innerHTML = state.mediaItems.map((item, idx) => {
      let inner = '';
      if (item.kind === 'new') {
        if (item.mimeType && item.mimeType.startsWith('image/')) {
          inner = `<img src="${esc(item.dataUrl)}" alt="${esc(item.name)}">`;
        } else {
          inner = `<div class="media-tile-pdf">PDF<br>${esc((item.name || '').slice(0, 18))}</div>`;
        }
      } else {
        const driveId = extractDriveFileId(item.url);
        const thumb = driveId
          ? `https://lh3.googleusercontent.com/d/${encodeURIComponent(driveId)}=w240`
          : (item.url.startsWith('data:image/') ? item.url : '');
        inner = thumb
          ? `<img src="${esc(thumb)}" alt="مرفق" onerror="this.style.display='none';this.nextElementSibling.style.display='block';"><div class="media-tile-pdf" style="display:none;">ملف</div>`
          : `<div class="media-tile-pdf">PDF / ملف</div>`;
      }
      return `
        <div class="media-tile">
          ${inner}
          <button type="button" class="media-remove-btn" data-remove-media="${idx}" aria-label="إزالة المرفق" title="إزالة">✕</button>
        </div>
      `;
    }).join('');
  }

  function compressImageIfNeeded(file) {
    return new Promise((resolve, reject) => {
      const isCompressible = file.type && /^image\/(jpeg|jpg|png|webp)$/i.test(file.type) && file.size > 350 * 1024;
      if (!isCompressible) {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('تعذر قراءة الملف المرفق'));
        reader.onload = () => {
          const dataUrl = String(reader.result || '');
          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
          resolve({ name: file.name, mimeType: file.type || 'application/octet-stream', base64, dataUrl });
        };
        reader.readAsDataURL(file);
        return;
      }

      const img = new Image();
      const objUrl = URL.createObjectURL(file);
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        reject(new Error('تعذر معالجة الصورة'));
      };
      img.onload = () => {
        URL.revokeObjectURL(objUrl);
        const maxDim = 1600;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
        const base64 = dataUrl.split(',')[1];
        const jpgName = file.name.replace(/\.[^.]+$/, '') + '.jpg';
        resolve({ name: jpgName, mimeType: 'image/jpeg', base64, dataUrl });
      };
      img.src = objUrl;
    });
  }

  function readAttachmentFile(file) {
    if (!file) return Promise.resolve(null);
    const maxBytes = 12 * 1024 * 1024; // يقبل صور الجوال حتى 12MB ويضغطها تلقائياً إلى ~250KB
    if (file.size > maxBytes) {
      return Promise.reject(new Error('حجم الملف كبير جداً (الحد الأقصى 12 ميجابايت)'));
    }
    return compressImageIfNeeded(file);
  }

  function normalizeDigits(str) {
    return String(str || '')
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 1776))
      .replace(/[\s\-()+\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
      .trim();
  }

  /* ===================== أدوات مساعدة ===================== */
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let toastTimer = null;
  function showToast(msg, variant = '') {
    const el = $('#toast');
    el.textContent = msg;
    el.className = 'toast show' + (variant ? ' ' + variant : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, 3200);
  }

  function isLiveMode() {
    return Boolean(state.apiUrl && state.apiUrl.startsWith('https://'));
  }

  /* ===================== طبقة الاتصال (Live vs Demo) ===================== */
  function getDemoUsers() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.DEMO_USERS) || 'null');
      if (Array.isArray(saved) && saved.length) return saved;
    } catch {}
    return [
      { phone: '65814909', password: '65814909', name: 'ابوادم (مدير النظام)', role: 'super_admin' },
      { phone: '65548099', password: '65548099', name: 'ابواسلام', role: 'partner_b' },
      { phone: '00000000', password: '0000', name: 'موظف إدخال', role: 'staff' }
    ];
  }

  function getDemoStore() {
    let txs = null;
    let emps = null;
    try { txs = JSON.parse(localStorage.getItem(STORAGE_KEYS.DEMO_TX) || 'null'); } catch {}
    try { emps = JSON.parse(localStorage.getItem(STORAGE_KEYS.DEMO_EMPS) || 'null'); } catch {}
    if (!Array.isArray(txs)) {
      txs = JSON.parse(JSON.stringify(window.DEMO_DATA.transactions));
      localStorage.setItem(STORAGE_KEYS.DEMO_TX, JSON.stringify(txs));
    }
    if (!Array.isArray(emps)) {
      emps = [...window.DEMO_DATA.employees];
      localStorage.setItem(STORAGE_KEYS.DEMO_EMPS, JSON.stringify(emps));
    }
    return { txs, emps };
  }

  function authenticateDemoUser(phone, password) {
    const p = normalizeDigits(phone);
    const pw = normalizeDigits(password);
    return getDemoUsers().find((u) => normalizeDigits(u.phone) === p && normalizeDigits(u.password) === pw) || null;
  }

  function partnerDisplayName(p) {
    if (p === 'أ') return 'ابوادم';
    if (p === 'ب') return 'ابواسلام';
    return p || 'كلاهما';
  }

  function roleMeta(role) {
    const isSuper = role === 'super_admin' || (role === 'admin' && normalizeDigits(state.phone) === '65814909');
    const isAdmin = isSuper || role === 'admin';
    const labels = {
      super_admin: 'مدير النظام',
      admin: 'مدير',
      partner_b: 'ابواسلام',
      staff: 'موظف إدخال'
    };
    const permissions = {
      canAdd: true,
      canEdit: isAdmin,
      canEditOwn: isAdmin || role === 'partner_b',
      canDelete: isAdmin,
      canViewReports: isAdmin || role === 'partner_b',
      canViewPartnerA: isAdmin,
      canViewCashbox: isSuper,
      canManageSettings: isAdmin
    };
    return { roleLabel: labels[role] || '', permissions };
  }

  function canEditTx(tx) {
    if (!tx) return false;
    if (state.permissions.canEdit) return true;
    if (state.permissions.canEditOwn && tx.createdBy) {
      return normalizeDigits(tx.createdBy) === normalizeDigits(state.phone);
    }
    return false;
  }

  async function apiCall(action, payload = {}) {
    if (!isLiveMode()) {
      return demoApiCall(action, payload);
    }
    const res = await fetch(state.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, phone: state.phone, password: state.password, ...payload })
    });
    if (!res.ok) throw new Error('فشل الاتصال بخادم Google Sheets (' + res.status + ')');
    const json = await res.json();
    if (!json.ok) throw new Error(json.error || 'تعذّر تنفيذ العملية');
    return json;
  }

  async function demoApiCall(action, payload = {}) {
    const user = authenticateDemoUser(state.phone, state.password);
    if (!user) throw new Error('رقم الهاتف أو كلمة المرور غير صحيحة');
    const role = user.role;
    const meta = roleMeta(role);
    const store = getDemoStore();

    if (action === 'auth') {
      return { ok: true, role, userName: user.name, phone: user.phone, roleLabel: user.name || meta.roleLabel, permissions: meta.permissions };
    }
    if (action === 'getAll') {
      return {
        ok: true,
        spreadsheetTitle: window.DEMO_DATA.spreadsheetTitle,
        syncedAt: Engine.formatNow(),
        role,
        roleLabel: user.name || meta.roleLabel,
        permissions: meta.permissions,
        openingBalance: window.DEMO_DATA.openingBalance,
        employees: store.emps,
        transactions: store.txs
      };
    }
    if (action === 'addTransaction') {
      const nextRow = store.txs.length ? Math.max(...store.txs.map((t) => t.rowNumber)) + 1 : 4;
      const d = payload.data;
      const pct = d.customPartnerAPct !== '' && d.customPartnerAPct !== null && d.customPartnerAPct !== undefined
        ? Number(d.customPartnerAPct)
        : Engine.getDefaultPartnerAPct(d.partner);
      store.txs.push({
        rowNumber: nextRow,
        date: d.date || Engine.formatNow(),
        description: d.description,
        employee: d.employee || '',
        partner: d.partner,
        partnerAPct: pct,
        isCustomPct: d.customPartnerAPct !== '' && d.customPartnerAPct !== null && d.customPartnerAPct !== undefined,
        amount: Number(d.amount),
        type: d.type,
        attachmentUrl: [
          ...(Array.isArray(d.keptAttachmentUrls) ? d.keptAttachmentUrls : []),
          ...(Array.isArray(d.attachments) ? d.attachments.map((a) => a.dataUrl).filter(Boolean) : [])
        ].join('\n')
      });
      localStorage.setItem(STORAGE_KEYS.DEMO_TX, JSON.stringify(store.txs));
      return { ok: true, rowNumber: nextRow, message: 'تم حفظ الحركة (معاينة تجريبية)' };
    }
    if (action === 'updateTransaction') {
      const idx = store.txs.findIndex((t) => t.rowNumber === Number(payload.rowNumber));
      if (idx === -1) throw new Error('الحركة غير موجودة');
      const d = payload.data;
      const pct = d.customPartnerAPct !== '' && d.customPartnerAPct !== null && d.customPartnerAPct !== undefined
        ? Number(d.customPartnerAPct)
        : Engine.getDefaultPartnerAPct(d.partner);
      store.txs[idx] = {
        ...store.txs[idx],
        date: d.date || store.txs[idx].date,
        description: d.description,
        employee: d.employee || '',
        partner: d.partner,
        partnerAPct: pct,
        isCustomPct: d.customPartnerAPct !== '' && d.customPartnerAPct !== null && d.customPartnerAPct !== undefined,
        amount: Number(d.amount),
        type: d.type,
        attachmentUrl: [
          ...(Array.isArray(d.keptAttachmentUrls) ? d.keptAttachmentUrls : []),
          ...(Array.isArray(d.attachments) ? d.attachments.map((a) => a.dataUrl).filter(Boolean) : [])
        ].join('\n')
      };
      localStorage.setItem(STORAGE_KEYS.DEMO_TX, JSON.stringify(store.txs));
      return { ok: true, message: 'تم تعديل الحركة (معاينة تجريبية)' };
    }
    if (action === 'deleteTransaction') {
      store.txs = store.txs.filter((t) => t.rowNumber !== Number(payload.rowNumber));
      localStorage.setItem(STORAGE_KEYS.DEMO_TX, JSON.stringify(store.txs));
      return { ok: true, message: 'تم حذف الحركة (معاينة تجريبية)' };
    }
    if (action === 'addEmployee') {
      const name = String(payload.name || '').trim();
      if (!name) throw new Error('يرجى إدخال اسم الموظف');
      if (!store.emps.includes(name)) {
        store.emps.push(name);
        localStorage.setItem(STORAGE_KEYS.DEMO_EMPS, JSON.stringify(store.emps));
      }
      return { ok: true, name, message: 'تمت إضافة الموظف' };
    }
    if (action === 'getUsers') {
      return { ok: true, users: getDemoUsers().map(({ phone, name, role: r }) => ({ phone, name, role: r })) };
    }
    if (action === 'saveUser') {
      const u = payload.user || {};
      const phone = normalizeDigits(u.phone);
      const password = normalizeDigits(u.password);
      if (phone.length < 4 || password.length < 4) throw new Error('رقم الهاتف وكلمة المرور يجب أن يكونا 4 أرقام/أحرف على الأقل');
      const users = getDemoUsers();
      const idx = users.findIndex((x) => normalizeDigits(x.phone) === phone);
      if (idx >= 0) users[idx] = { phone, password, name: u.name || users[idx].name, role: u.role || 'staff' };
      else users.push({ phone, password, name: u.name || phone, role: u.role || 'staff' });
      localStorage.setItem(STORAGE_KEYS.DEMO_USERS, JSON.stringify(users));
      return { ok: true, message: 'تم حفظ بيانات المستخدم بنجاح' };
    }
    if (action === 'deleteUser') {
      const target = normalizeDigits(payload.targetPhone);
      if (target === normalizeDigits(state.phone)) throw new Error('لا يمكنك حذف حسابك النشط حالياً');
      const users = getDemoUsers().filter((x) => normalizeDigits(x.phone) !== target);
      if (!users.some((x) => x.role === 'admin')) throw new Error('يجب الإبقاء على حساب مدير واحد على الأقل');
      localStorage.setItem(STORAGE_KEYS.DEMO_USERS, JSON.stringify(users));
      return { ok: true, message: 'تم حذف المستخدم بنجاح' };
    }
    throw new Error('أمر غير معروف');
  }

  /* ===================== تحميل البيانات والعرض ===================== */
  function applyPayloadToState(res) {
    state.role = res.role;
    state.roleLabel = res.roleLabel;
    const isSuper = res.role === 'super_admin' || (res.role === 'admin' && normalizeDigits(state.phone) === '65814909');
    const isAdmin = isSuper || res.role === 'admin';
    state.permissions = {
      ...(res.permissions || {}),
      canEdit: isAdmin,
      canEditOwn: Boolean((res.permissions && res.permissions.canEditOwn) || isAdmin || res.role === 'partner_b'),
      canViewCashbox: Boolean((res.permissions && res.permissions.canViewCashbox) || isSuper)
    };
    state.spreadsheetTitle = 'المحاسب العقاري';
    state.syncedAt = res.syncedAt || Engine.formatNow();
    state.openingBalance = res.openingBalance || { cashbox: 0, partnerB: 0, partnerA: 0 };
    state.employees = res.employees || [];
    state.employeeProfiles = res.employeeProfiles || {};
    if (res.customCatalog) {
      state.customCatalog = mergeCatalogs(state.customCatalog, res.customCatalog);
      saveLocalCatalog(state.customCatalog);
    }
    if (Engine && typeof Engine.registerCustomTypes === 'function') Engine.registerCustomTypes(state.customCatalog.types);
    state.rawTransactions = res.transactions || [];
    state.transactions = Engine.enrichTransactions(state.rawTransactions, state.openingBalance);
    state.linkedMap = buildLinkedMap(state.transactions);
    state.analytics = Engine.computeAnalytics(state.transactions, state.employees);

    applyPermissionsUI();
    populateSelects();
    renderAllViews();
  }

  function hydrateFromCache() {
    try {
      const cached = JSON.parse(localStorage.getItem(STORAGE_KEYS.CACHED_DATA) || 'null');
      if (cached && cached.phone === normalizeDigits(state.phone) && cached.payload && Array.isArray(cached.payload.transactions)) {
        applyPayloadToState(cached.payload);
        return true;
      }
    } catch {}
    return false;
  }

  async function applyServerStateOrSync(res) {
    if (res && res.state && res.state.ok && Array.isArray(res.state.transactions)) {
      applyPayloadToState(res.state);
      try {
        localStorage.setItem(STORAGE_KEYS.CACHED_DATA, JSON.stringify({
          phone: normalizeDigits(state.phone),
          savedAt: Date.now(),
          payload: res.state
        }));
      } catch {}
      return;
    }
    await syncData(true);
  }

  async function syncData(silent = false) {
    const syncBtn = $('#btn-sync');
    if (syncBtn) syncBtn.classList.add('spinning');
    try {
      const res = await apiCall('getAll');
      applyPayloadToState(res);
      try {
        localStorage.setItem(STORAGE_KEYS.CACHED_DATA, JSON.stringify({
          phone: normalizeDigits(state.phone),
          savedAt: Date.now(),
          payload: res
        }));
      } catch {}
      if (!silent) showToast(isLiveMode() ? 'تمت المزامنة مع Google Sheet بنجاح' : 'تم تحديث البيانات بنجاح', 'success');
    } catch (err) {
      showToast(err.message || 'تعذر جلب البيانات', 'error');
      throw err;
    } finally {
      if (syncBtn) syncBtn.classList.remove('spinning');
    }
  }

  function applyPermissionsUI() {
    $('#header-title').textContent = state.spreadsheetTitle;
    const sidebarTitle = $('#sidebar-title');
    if (sidebarTitle) sidebarTitle.textContent = state.spreadsheetTitle;

    const statusText = `${state.roleLabel} • ${isLiveMode() ? 'متزامن' : 'معاينة'} ${state.syncedAt ? '(' + state.syncedAt.slice(11) + ')' : ''}`;
    const dotCls = 'sync-dot ' + (isLiveMode() ? '' : 'demo');
    $('#sync-dot').className = dotCls;
    $('#header-role-status').textContent = statusText;
    const sDot = $('#sidebar-sync-dot');
    const sStatus = $('#sidebar-role-status');
    if (sDot) sDot.className = dotCls;
    if (sStatus) sStatus.textContent = state.roleLabel;

    const connectBtn = $('#btn-connect-now');
    if (connectBtn) connectBtn.hidden = isLiveMode();

    $$('.side-link[data-requires]').forEach((btn) => {
      const req = btn.getAttribute('data-requires');
      btn.hidden = !state.permissions[req];
    });

    const isAnyAdmin = state.role === 'super_admin' || state.role === 'admin';
    const empPerfCard = $('#employees-perf-card');
    if (empPerfCard) empPerfCard.hidden = !isAnyAdmin;
    const empNavLabel = $('#nav-employees-label');
    if (empNavLabel) empNavLabel.textContent = isAnyAdmin ? 'الموظفين والسلف' : 'متابعة السلف';

    const superOpt = document.querySelector('#user-role option[value="super_admin"]');
    if (superOpt) superOpt.hidden = !state.permissions.canViewCashbox;

    $('#admin-users-section').hidden = !state.permissions.canManageSettings;
    $('#btn-add-employee').hidden = !isAnyAdmin;
  }

  const TYPE_SINGULAR = {
    'عمولات': 'عمولة',
    'إيرادات': 'إيراد',
    'إيداع شركاء': 'إيداع شريك',
    'تسديد سلفة': 'تسديد سلفة',
    'مصاريف': 'مصروف',
    'اعلانات': 'إعلان',
    'عمولات موظفين': 'عمولة موظف',
    'مسحوبات': 'مسحوبات',
    'سلف': 'سلفة',
    'تسديد مستحقات': 'تسديد مستحقات',
    'مبالغ تحت التسوية': 'مبلغ تحت التسوية',
    'تحت التسوية': 'تحت التسوية'
  };

  function typeDisplayName(t) {
    return TYPE_SINGULAR[t] || t;
  }

  function getDetailOptionsForType(type) {
    const savedCustom = (state.customCatalog && state.customCatalog.details && state.customCatalog.details[type]) || [];
    const mergeOpts = (defaults, dynamic = []) => {
      const out = [];
      const seen = new Set();
      [...defaults, ...savedCustom, ...dynamic].forEach((x) => {
        const clean = String(x || '').trim();
        if (clean && clean !== 'أخرى' && !seen.has(clean)) {
          seen.add(clean);
          out.push(clean);
        }
      });
      out.push('أخرى');
      return out;
    };

    if (type === 'عمولات') {
      return mergeOpts(['إيجار', 'بيع', 'بدل', 'إدارة أملاك']);
    }
    if (type === 'إيرادات') {
      return mergeOpts(['إيراد عام', 'إيجار', 'عمولة']);
    }
    if (type === 'مصاريف') {
      const defaults = ['شحن رصيد هاتف', 'شحن رصيد إعلانات', 'إيجار مكتب', 'إقامة', 'إنترنت وراوتر', 'ضيافة ومستلزمات'];
      const dynamic = [];
      state.transactions.forEach((tx) => {
        if (tx.type !== 'مصاريف' || !tx.description) return;
        let clean = tx.description
          .replace(/[\r\n]+/g, ' ')
          .replace(/^(مصروفات|مصاريف|مصروف|حساب|دفع)\s+/g, '')
          .trim();
        if (tx.employee) {
          clean = clean.replace(new RegExp(`\\s*(إلى|الي|لـ?|من)\\s*${tx.employee.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*$`), '').trim();
          clean = clean.replace(new RegExp(`\\s*${tx.employee.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), '').trim();
        }
        if (clean.length >= 2 && clean.length <= 36 && clean !== 'أخرى') {
          dynamic.push(clean);
        }
      });
      return mergeOpts(defaults, dynamic.slice(0, 20));
    }
    if (type === 'اعلانات') {
      const defaults = ['شحن رصيد إعلانات', 'فورسيل', 'إعلان ممول'];
      const dynamic = [];
      state.transactions.forEach((tx) => {
        if (tx.type !== 'اعلانات' || !tx.description) return;
        let clean = tx.description.replace(/[\r\n]+/g, ' ').replace(/^(اعلانات|إعلانات|إعلان|اعلان)\s+/g, '').trim();
        if (clean.length >= 2 && clean.length <= 36 && clean !== 'أخرى') {
          dynamic.push(clean);
        }
      });
      return mergeOpts(defaults, dynamic.slice(0, 12));
    }
    // أي نوع مخصص أضافه المستخدم يظهر له التفصيل أيضاً
    const isCustomType = (state.customCatalog && state.customCatalog.types || []).some((t) => t.name === type);
    if (isCustomType || savedCustom.length > 0) {
      return mergeOpts([], []);
    }
    return null; // أنواع لا تحتاج تفصيلاً مثل مسحوبات، إيداع شركاء، سلف...
  }

  function updateDetailSelect(type) {
    const group = $('#tx-detail-group');
    const sel = $('#tx-detail');
    if (!group || !sel) return;
    const opts = getDetailOptionsForType(type);
    if (!opts) {
      group.hidden = true;
      sel.innerHTML = '';
      return;
    }
    const prev = sel.value;
    sel.innerHTML = opts.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join('');
    if (opts.includes(prev)) sel.value = prev;
    group.hidden = false;
  }

  function updateTypeSelectColor() {
    const sel = $('#tx-type');
    if (!sel) return;
    const dir = Engine.getDrCr(sel.value);
    sel.classList.remove('type-inflow', 'type-outflow');
    if (dir === 'مدين') sel.classList.add('type-inflow');
    else if (dir === 'دائن') sel.classList.add('type-outflow');
  }

  function buildAutoTitle() {
    const isEdit = Boolean($('#tx-row-number').value);
    const manualDesc = ($('#tx-description').value || '').trim();
    if (isEdit && manualDesc) return manualDesc;

    const type = $('#tx-type').value;
    const singular = typeDisplayName(type);
    const dir = Engine.getDrCr(type);
    const detailGroup = $('#tx-detail-group');
    const detailVal = detailGroup && !detailGroup.hidden ? ($('#tx-detail').value || '').trim() : '';
    const detailPart = detailVal && detailVal !== 'أخرى' ? detailVal : '';
    const emp = ($('#tx-employee').value || '').trim();

    const parts = [singular];
    if (detailPart) parts.push(detailPart);
    if (emp) {
      parts.push(dir === 'مدين' ? `من ${emp}` : `إلى ${emp}`);
    }
    if (manualDesc) {
      const prefix = parts.join(' ').trim();
      const norm = (s) => s.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').trim();
      if (norm(manualDesc).startsWith(norm(prefix)) || norm(manualDesc).startsWith(norm(singular))) {
        return manualDesc;
      }
      parts.push(manualDesc);
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function populateSelects() {
    // نوع المعاملة في النموذج والفلتر (بالمفرد وملوّن أخضر للوارد وأحمر للمنصرف)
    const txTypeSel = $('#tx-type');
    const filterTypeSel = $('#filter-type');
    const curFilterType = filterTypeSel.value;

    txTypeSel.innerHTML = Engine.ALL_TYPES.map((t) => {
      const dir = Engine.getDrCr(t);
      const color = dir === 'مدين' ? '#059669' : (dir === 'دائن' ? '#E11D48' : '');
      const style = color ? ` style="color:${color};font-weight:600;"` : '';
      return `<option value="${esc(t)}"${style}>${esc(typeDisplayName(t))}</option>`;
    }).join('');

    filterTypeSel.innerHTML = '<option value="">كل الأنواع</option>' +
      Engine.ALL_TYPES.map((t) => `<option value="${esc(t)}">${esc(typeDisplayName(t))}</option>`).join('');
    filterTypeSel.value = curFilterType;

    // الموظفين في النموذج والفلتر
    const empNames = Array.from(new Set([
      ...state.employees,
      ...state.transactions.map((t) => t.employee).filter(Boolean)
    ])).sort();

    const txEmpSel = $('#tx-employee');
    const filterEmpSel = $('#filter-employee');
    const curFilterEmp = filterEmpSel.value;

    txEmpSel.innerHTML = '<option value="">الموظف (اختياري — بدون موظف)</option>' +
      empNames.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    filterEmpSel.innerHTML = '<option value="">كل الموظفين</option>' +
      empNames.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    filterEmpSel.value = curFilterEmp;
  }

  function renderAllViews() {
    renderDashboard();
    renderLedger();
    renderEmployees();
    if (state.permissions.canViewReports) {
      renderReports();
    }
    if (state.permissions.canViewPartnerA) {
      renderPartnerA();
    }
  }

  /* ===================== 1. الرئيسية ===================== */
  function renderDashboard() {
    const a = state.analytics;
    const isStaff = !state.permissions.canViewReports;
    const kpiEl = $('#dashboard-kpis');

    if (isStaff) {
      kpiEl.innerHTML = `
        <div class="kpi-card hero">
          <span class="kpi-label">إجمالي الحركات المسجلة</span>
          <span class="kpi-value">${state.transactions.length}</span>
          <div class="kpi-meta"><span>وضع الإدخال السريع للموظف</span><span>جاهز للتسجيل</span></div>
        </div>
      `;
    } else {
      const pBClass = a.partnerB.remaining >= 0 ? 'pos' : 'neg';
      kpiEl.innerHTML = `
        <div class="kpi-card">
          <span class="kpi-label">المتبقي لأبواسلام</span>
          <span class="kpi-value ${pBClass}">${Engine.formatMoney(a.partnerB.remaining)}</span>
          <div class="kpi-meta"><span>مسحوبات ابواسلام: <strong class="${a.partnerB.withdrawals > 0 ? 'neg-text' : ''}">${Engine.formatMoney(a.partnerB.withdrawals)}</strong></span></div>
          <div class="kpi-actions">
            <button type="button" class="kpi-ico-btn pdf" data-export-partner-b="pdf" aria-label="كشف حساب PDF" title="كشف حساب PDF">
              <svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>
            </button>
            <button type="button" class="kpi-ico-btn wa" data-export-partner-b="wa" aria-label="إرسال واتساب" title="إرسال واتساب">
              <svg viewBox="0 0 24 24"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
            </button>
          </div>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">باقي السلف القائمة</span>
          <span class="kpi-value ${a.totalLoansRemaining > 0 ? 'neg' : ''}">${Engine.formatMoney(a.totalLoansRemaining)}</span>
          <div class="kpi-meta"><span>عدد الحركات: ${state.transactions.length}</span></div>
        </div>
      `;
    }

    // أحدث 6 حركات
    const recent = [...state.transactions].reverse().slice(0, 6);
    $('#recent-tx-list').innerHTML = recent.length
      ? renderTxList(recent)
      : '<p style="color:var(--text-muted);text-align:center;">لا توجد حركات مسجلة بعد.</p>';
  }

  /* ===================== 2. السجل ===================== */
  function parseTxDate(dateStr) {
    const s = normalizeDigits(String(dateStr || '')).trim();
    if (!s) return null;
    // DD-MM-YYYY or DD/MM/YYYY (مع أو بدون وقت)
    const m1 = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
    if (m1) return new Date(Number(m1[3]), Number(m1[2]) - 1, Number(m1[1]));
    // YYYY-MM-DD
    const m2 = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (m2) return new Date(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
    return null;
  }

  function renderLedger() {
    const q = ($('#filter-search').value || '').trim().toLowerCase();
    const fType = $('#filter-type').value;
    const fEmp = $('#filter-employee').value;
    const fPartner = $('#filter-partner').value;
    const period = state.ledgerPeriod || 'all';

    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const weekStart = new Date(todayStart.getTime() - 6 * 86400000);
    const fromVal = ($('#filter-date-from') && $('#filter-date-from').value) || '';
    const toVal = ($('#filter-date-to') && $('#filter-date-to').value) || '';
    const customFrom = fromVal ? parseTxDate(fromVal) : null;
    const customTo = toVal ? parseTxDate(toVal) : null;

    const filtered = [...state.transactions].reverse().filter((tx) => {
      if (fType && tx.type !== fType) return false;
      if (fEmp && tx.employee !== fEmp) return false;
      if (fPartner && tx.partner !== fPartner) return false;
      if (period !== 'all') {
        const d = parseTxDate(tx.date);
        if (!d) return false;
        if (period === 'today' && d.getTime() !== todayStart.getTime()) return false;
        if (period === 'week' && (d < weekStart || d > todayStart)) return false;
        if (period === 'month' && (d.getFullYear() !== now.getFullYear() || d.getMonth() !== now.getMonth())) return false;
        if (period === 'custom') {
          if (customFrom && d < customFrom) return false;
          if (customTo && d > customTo) return false;
        }
      }
      if (q) {
        const hay = `${tx.description} ${tx.date} ${tx.employee} ${tx.type}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    $('#ledger-count-badge').textContent = `${filtered.length} حركة`;
    const sumIn = filtered.reduce((s, t) => s + (t.drCr === 'مدين' ? t.amount : 0), 0);
    const sumOut = filtered.reduce((s, t) => s + (t.drCr === 'دائن' ? t.amount : 0), 0);
    const netFiltered = sumIn - sumOut;
    const summaryBar = $('#ledger-summary-bar');
    if (summaryBar) {
      summaryBar.innerHTML = `
        <div><span>إجمالي الوارد (مدين)</span><strong style="color:var(--success);">+${Engine.formatMoney(sumIn)}</strong></div>
        <div><span>إجمالي المنصرف (دائن)</span><strong style="color:var(--danger);">-${Engine.formatMoney(sumOut)}</strong></div>
        <div><span>صافي الفلترة</span><strong style="color:${netFiltered >= 0 ? 'var(--success)' : 'var(--danger)'};">${Engine.formatMoney(netFiltered)}</strong></div>
      `;
    }
    const visible = filtered.slice(0, state.ledgerLimit);
    $('#ledger-tx-list').innerHTML = visible.length
      ? renderTxList(visible)
      : '<p style="color:var(--text-muted);text-align:center;">لا توجد نتائج مطابقة للبحث.</p>';

    const moreWrap = $('#ledger-load-more-wrap');
    const moreBtn = $('#btn-ledger-load-more');
    if (moreWrap && moreBtn) {
      const remaining = filtered.length - visible.length;
      moreWrap.hidden = remaining <= 0;
      if (remaining > 0) moreBtn.textContent = `عرض المزيد (${remaining} حركة متبقية)`;
    }
  }

  function extractDriveFileId(url) {
    if (!url) return '';
    const m1 = url.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
    if (m1) return m1[1];
    const m2 = url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    return m2 ? m2[1] : '';
  }

  function renderAttachmentSquare(rawUrls, desc) {
    const urls = parseAttachmentUrls(rawUrls);
    if (!urls.length) return '';
    const firstUrl = urls[0];
    const driveId = extractDriveFileId(firstUrl);
    const isDataImg = firstUrl.startsWith('data:image/');
    const isDataPdf = firstUrl.startsWith('data:application/pdf');
    const thumbSrc = driveId
      ? `https://lh3.googleusercontent.com/d/${encodeURIComponent(driveId)}=w240`
      : (isDataImg ? firstUrl : '');

    return `
      <button type="button" class="tx-media-square" data-preview-urls="${esc(rawUrls)}" data-preview-title="${esc(desc || 'مرفق')}" aria-label="عرض المرفقات" title="عرض المرفقات (${urls.length})">
        ${thumbSrc
          ? `<img src="${esc(thumbSrc)}" alt="مرفق" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='inline';"><span class="tx-media-fallback" style="display:none;">ملف</span>`
          : `<span class="tx-media-fallback">${isDataPdf ? 'PDF' : 'ملف'}</span>`}
        ${urls.length > 1 ? `<span class="tx-media-count-badge">+${urls.length - 1}</span>` : ''}
      </button>
    `;
  }

  function renderSinglePreviewInto(container, url) {
    const driveId = extractDriveFileId(url);
    if (driveId) {
      const thumbUrl = `https://lh3.googleusercontent.com/d/${encodeURIComponent(driveId)}=w240`;
      const imgUrl = `https://lh3.googleusercontent.com/d/${encodeURIComponent(driveId)}=w1200`;
      const iframeUrl = `https://drive.google.com/file/d/${encodeURIComponent(driveId)}/preview`;
      container.innerHTML = `
        <img id="preview-fast-img" class="preview-img" src="${esc(thumbUrl)}" alt="معاينة المرفق">
        <div style="text-align:center;margin-top:10px;">
          <button type="button" class="btn-sm" id="btn-switch-pdf-viewer">عرض بملف PDF / عارض Google الكامل</button>
        </div>
      `;
      const img = container.querySelector('#preview-fast-img');
      const switchBtn = container.querySelector('#btn-switch-pdf-viewer');
      const loadIframe = () => {
        container.innerHTML = `<iframe class="preview-frame" src="${esc(iframeUrl)}" allow="autoplay"></iframe>`;
      };
      // ترقية سلسة للصورة عالية الدقة بعد العرض الفوري للمصغرة
      const hiImg = new Image();
      hiImg.onload = () => { if (img && img.isConnected) img.src = imgUrl; };
      hiImg.onerror = () => { if (img && !img.naturalWidth) loadIframe(); };
      hiImg.src = imgUrl;
      img.addEventListener('error', loadIframe);
      if (switchBtn) switchBtn.addEventListener('click', loadIframe);
    } else if (url.startsWith('data:image/')) {
      container.innerHTML = `<img class="preview-img" src="${esc(url)}" alt="معاينة المرفق">`;
    } else if (url.startsWith('data:application/pdf')) {
      container.innerHTML = `<iframe class="preview-frame" src="${esc(url)}"></iframe>`;
    } else {
      container.innerHTML = `<p style="text-align:center;color:var(--text-muted);">اضغط على «فتح خارجي» لعرض الملف.</p>`;
    }
  }

  function openAttachmentPreview(rawUrls, title) {
    const urls = parseAttachmentUrls(rawUrls);
    if (!urls.length) return;
    const dialog = $('#preview-dialog');
    const body = $('#preview-dialog-body');
    const titleEl = $('#preview-dialog-title');
    const extLink = $('#preview-open-external');
    if (!dialog || !body) return;

    titleEl.textContent = (title || 'معاينة المرفق') + (urls.length > 1 ? ` (${urls.length} مرفقات)` : '');
    body.innerHTML = `<div id="preview-stage"></div>` + (urls.length > 1
      ? `<div class="preview-gallery-thumbs" id="preview-gallery-thumbs"></div>`
      : '');

    const stage = $('#preview-stage');
    const showIndex = (idx) => {
      const targetUrl = urls[idx] || urls[0];
      extLink.href = targetUrl;
      renderSinglePreviewInto(stage, targetUrl);
      $$('#preview-gallery-thumbs .preview-gallery-thumb').forEach((b, i) => b.classList.toggle('active', i === idx));
    };

    if (urls.length > 1) {
      const thumbsEl = $('#preview-gallery-thumbs');
      thumbsEl.innerHTML = urls.map((u, idx) => {
        const dId = extractDriveFileId(u);
        const tSrc = dId ? `https://lh3.googleusercontent.com/d/${encodeURIComponent(dId)}=w160` : (u.startsWith('data:image/') ? u : '');
        return `<button type="button" class="preview-gallery-thumb ${idx === 0 ? 'active' : ''}" data-gallery-idx="${idx}">${tSrc ? `<img src="${esc(tSrc)}" alt="">` : `${idx + 1}`}</button>`;
      }).join('');
      thumbsEl.addEventListener('click', (e) => {
        const b = e.target.closest('[data-gallery-idx]');
        if (b) showIndex(Number(b.dataset.galleryIdx));
      });
    }

    showIndex(0);
    dialog.showModal();
  }

  const MIRROR_PREFIX_RE = /^(سداد من حساب (?:ابوادم|ابواسلام)|تحصيل إلى حساب (?:ابوادم|ابواسلام))\s*—\s*(.+)$/;

  function buildLinkedMap(txs) {
    const map = {};
    const list = Array.isArray(txs) ? txs : [];
    const used = new Set();
    for (let i = 0; i < list.length; i++) {
      const mTx = list[i];
      const match = String(mTx.description || '').trim().match(MIRROR_PREFIX_RE);
      if (!match) continue;
      const prefixLabel = match[1].trim();
      const origDesc = match[2].trim();
      let origin = list.find((o) =>
        o.rowNumber !== mTx.rowNumber &&
        !used.has(o.rowNumber) &&
        String(o.date || '').trim() === String(mTx.date || '').trim() &&
        String(o.description || '').trim() === origDesc &&
        Math.abs(Number(o.amount) - Number(mTx.amount)) < 0.001
      );
      if (!origin) {
        origin = list.find((o) =>
          o.rowNumber !== mTx.rowNumber &&
          !used.has(o.rowNumber) &&
          String(o.date || '').trim() === String(mTx.date || '').trim() &&
          String(o.description || '').trim() === origDesc
        );
      }
      if (origin) {
        used.add(mTx.rowNumber);
        used.add(origin.rowNumber);
        map[mTx.rowNumber] = {
          linkedRow: origin.rowNumber,
          role: 'mirror',
          prefix: prefixLabel,
          otherDesc: origin.description,
          label: `↳ منبثق تلقائياً من: ${origin.description}`
        };
        map[origin.rowNumber] = {
          linkedRow: mTx.rowNumber,
          role: 'origin',
          prefix: prefixLabel,
          otherDesc: mTx.description,
          label: `🔗 مرتبط بـ: ${prefixLabel}`
        };
      }
    }
    return map;
  }

  function renderTxList(txs) {
    const list = Array.isArray(txs) ? txs : [];
    const byRow = new Map(list.map((t) => [t.rowNumber, t]));
    const rendered = new Set();
    const html = [];
    for (let i = 0; i < list.length; i++) {
      const tx = list[i];
      if (rendered.has(tx.rowNumber)) continue;
      const link = state.linkedMap && state.linkedMap[tx.rowNumber];
      const peer = link && !rendered.has(link.linkedRow) ? byRow.get(link.linkedRow) : null;
      if (peer) {
        rendered.add(tx.rowNumber);
        rendered.add(peer.rowNumber);
        // نعرض الحركة الأصلية في الأعلى ثم القيد المتولد منها ملتصقاً أسفلها داخل إطار واحد
        const first = link.role === 'origin' ? tx : peer;
        const second = link.role === 'origin' ? peer : tx;
        html.push(`<div class="tx-linked-group">${renderTxCard(first)}${renderTxCard(second)}</div>`);
      } else {
        rendered.add(tx.rowNumber);
        html.push(renderTxCard(tx));
      }
    }
    return html.join('');
  }

  function renderTxCard(tx) {
    const isIn = tx.drCr === 'مدين';
    const isOut = tx.drCr === 'دائن';
    const sign = isIn ? '+' : (isOut ? '-' : '');
    const amtCls = isIn ? 'inflow' : (isOut ? 'outflow' : '');
    const typeBadgeCls = isIn ? 'badge-inflow' : (isOut ? 'badge-outflow' : '');
    const pctAVal = Math.round(tx.partnerAPct * 10000) / 100;
    const pctBVal = Math.round((100 - pctAVal) * 100) / 100;
    const pctLabel = `${pctAVal}% ابوادم / ${pctBVal}% ابواسلام`;
    const EDIT_ICO = '<svg class="ico" viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
    const DEL_ICO = '<svg class="ico" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>';

    // استخراج التفصيل المختصر إن وُجد في بداية العنوان (مثل إيجار / بيع / شحن رصيد هاتف)
    const singularType = typeDisplayName(tx.type);
    let detectedDetail = '';
    const descClean = String(tx.description || '').trim();
    if (tx.type === 'عمولات') {
      const m = descClean.match(/(إيجار|ايجار|بيع|بدل|إدارة أملاك|ادارة املاك)/);
      if (m) detectedDetail = m[1];
    } else if (tx.type === 'مصاريف' && descClean.startsWith('مصروف ')) {
      const rest = descClean.slice(6).split(/\s+(إلى|الي|ل|من)\s*/)[0].trim();
      if (rest && rest.length <= 24) detectedDetail = rest;
    }

    const metaParts = [
      `<span>${esc(partnerDisplayName(tx.partner))} (${pctLabel})</span>`
    ];
    const shareCls = isOut ? ' class="neg-text"' : '';
    if (state.permissions.canViewPartnerA) {
      metaParts.push(`<span>ابوادم: <span${shareCls}>${Engine.formatMoney(tx.shareA)}</span></span>`);
      metaParts.push(`<span>ابواسلام: <span${shareCls}>${Engine.formatMoney(tx.shareB)}</span></span>`);
    }
    if (state.permissions.canViewReports) {
      const balCls = tx.balanceB < 0 ? ' class="neg-text"' : '';
      metaParts.push(`<span>المتبقي لأبواسلام: <strong${balCls}>${Engine.formatMoney(tx.balanceB)}</strong></span>`);
    }
    if (tx.isCustomPct) metaParts.push(`<span class="badge badge-warn">نسبة مخصصة</span>`);
    if (tx.hasDrCrMismatch) metaParts.push(`<span class="badge badge-warn">تعارض دائن/مدين</span>`);

    const linkInfo = (state.linkedMap && state.linkedMap[tx.rowNumber]) || null;
    const isMirror = Boolean(linkInfo && linkInfo.role === 'mirror');
    const cardCls = `tx-item${isMirror ? ' tx-card-mirror' : ''}`;

    return `
      <article class="${cardCls}">
        <div class="tx-upper">
          ${tx.attachmentUrl ? renderAttachmentSquare(tx.attachmentUrl, tx.description) : ''}
          <div class="tx-upper-info">
            <p class="tx-row-title">${esc(tx.description || 'بدون بيان')}</p>
            <div class="tx-row-mid">
              <div class="tx-badges">
                <span class="badge ${typeBadgeCls}">${esc(singularType)}</span>
                ${detectedDetail ? `<span class="badge">${esc(detectedDetail)}</span>` : ''}
                ${tx.employee ? `<span class="badge">${esc(tx.employee)}</span>` : ''}
              </div>
              <div class="tx-amount ${amtCls}">${sign}${Engine.formatMoney(tx.amount)}</div>
            </div>
          </div>
        </div>
        <div class="tx-row-meta">
          ${metaParts.join(' <span class="tx-sep">|</span> ')}
        </div>
        <div class="tx-footer">
          <span>${esc(tx.date)}</span>
          <div class="tx-actions">
            ${!isMirror && canEditTx(tx) ? `<button type="button" class="tx-ico-btn" data-edit-row="${tx.rowNumber}" aria-label="تعديل" title="تعديل">${EDIT_ICO}</button>` : ''}
            ${!isMirror && state.permissions.canDelete ? `<button type="button" class="tx-ico-btn danger" data-delete-row="${tx.rowNumber}" aria-label="حذف" title="حذف">${DEL_ICO}</button>` : ''}
          </div>
        </div>
      </article>
    `;
  }

  let chartJsPromise = null;
  function ensureChartJsLoaded() {
    if (typeof window.Chart !== 'undefined') return Promise.resolve();
    if (chartJsPromise) return chartJsPromise;
    chartJsPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js';
      s.onload = () => {
        const isDark = document.documentElement.dataset.theme === 'dark';
        if (window.Chart) {
          window.Chart.defaults.font.family = "'Cairo', sans-serif";
          window.Chart.defaults.color = isDark ? '#CBD5E1' : '#334155';
          window.Chart.defaults.borderColor = isDark ? '#1F2937' : '#E2E8F0';
        }
        resolve();
      };
      s.onerror = reject;
      document.head.appendChild(s);
    });
    return chartJsPromise;
  }

  /* ===================== 3. التقارير والرسوم البيانية ===================== */
  function renderReports() {
    const a = state.analytics;
    const summaryEl = $('#reports-summary-kpis');
    if (summaryEl) {
      summaryEl.innerHTML = `
      <div class="kpi-card">
        <span class="kpi-label">إجمالي العمولات والإيرادات</span>
        <span class="kpi-value pos">${Engine.formatMoney(a.totalPartners.collections)}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">إجمالي المصاريف والعمولات</span>
        <span class="kpi-value neg">${Engine.formatMoney(a.totalPartners.expenses)}</span>
      </div>
    `;
    }

    if (state.activeView !== 'reports') return;
    if (typeof window.Chart === 'undefined') {
      ensureChartJsLoaded().then(() => {
        if (state.activeView === 'reports') renderReports();
      }).catch(() => {});
      return;
    }
    const activeEmps = a.employees.filter((e) => e.commissionsCollected > 0 || e.totalOut > 0);
    const loanEmps = a.employees.filter((e) => e.loansTaken > 0);

    drawChart('chart-emp-perf', {
      type: 'bar',
      data: {
        labels: activeEmps.map((e) => e.name),
        datasets: [
          { label: 'التحصيل', data: activeEmps.map((e) => e.commissionsCollected), backgroundColor: '#2563EB' },
          { label: 'المنصرف', data: activeEmps.map((e) => e.totalOut), backgroundColor: '#94A3B8' },
          { label: 'صافي المساهمة', data: activeEmps.map((e) => e.netContribution), backgroundColor: '#059669' }
        ]
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } }
    });

    const commEmps = a.employees.filter((e) => e.commissionsCollected > 0);
    drawChart('chart-commissions-pie', {
      type: 'doughnut',
      data: {
        labels: commEmps.map((e) => e.name),
        datasets: [{
          data: commEmps.map((e) => e.commissionsCollected),
          backgroundColor: ['#2563EB', '#059669', '#0EA5E9', '#6366F1', '#14B8A6', '#F59E0B', '#64748B', '#0F172A']
        }]
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } }
    });

    drawChart('chart-loans', {
      type: 'bar',
      data: {
        labels: loanEmps.length ? loanEmps.map((e) => e.name) : ['لا توجد سلف'],
        datasets: [
          { label: 'المستلم', data: loanEmps.map((e) => e.loansTaken), backgroundColor: '#2563EB' },
          { label: 'المسدد', data: loanEmps.map((e) => e.loansRepaid), backgroundColor: '#059669' },
          { label: 'المتبقي', data: loanEmps.map((e) => e.loansRemaining), backgroundColor: '#E11D48' }
        ]
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } }
    });

    const expTypes = ['مصاريف', 'اعلانات', 'عمولات موظفين', 'مسحوبات', 'سلف'];
    drawChart('chart-expenses', {
      type: 'bar',
      data: {
        labels: expTypes,
        datasets: [{
          label: 'المبلغ',
          data: expTypes.map((t) => a.byType[t] || 0),
          backgroundColor: ['#E11D48', '#F59E0B', '#2563EB', '#6366F1', '#64748B']
        }]
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
    });
  }

  function drawChart(canvasId, config) {
    if (state.charts[canvasId]) state.charts[canvasId].destroy();
    const ctx = document.getElementById(canvasId);
    if (!ctx) return;
    state.charts[canvasId] = new window.Chart(ctx, config);
  }

  /* ===================== 4. الموظفين والسلف ===================== */
  function renderEmployees() {
    const emps = state.analytics.employees;
    const sum = (fn) => emps.reduce((s, e) => s + fn(e), 0);

    if (state.role === 'super_admin' || state.role === 'admin') {
      $('#employees-perf-table').innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>الموظف</th>
            <th class="num">عمولات محصلة</th>
            <th class="num">عمولات مدفوعة</th>
            <th class="num">مصاريف وإعلانات</th>
            <th class="num">صافي المساهمة</th>
            <th>كشف</th>
          </tr>
        </thead>
        <tbody>
          ${emps.map((e) => {
            const prof = (state.employeeProfiles && state.employeeProfiles[e.name]) || {};
            const metaLine = [prof.title, prof.phone].filter(Boolean).join(' • ');
            return `
            <tr>
              <td>
                <strong>${esc(e.name)}</strong>
                ${metaLine ? `<div style="font-size:0.72rem;color:var(--text-muted);">${esc(metaLine)}</div>` : ''}
              </td>
              <td class="num ${e.commissionsCollected > 0 ? 'pos' : ''}">${Engine.formatMoney(e.commissionsCollected)}</td>
              <td class="num ${e.commissionsPaid > 0 ? 'neg' : ''}">${Engine.formatMoney(e.commissionsPaid)}</td>
              <td class="num ${e.expensesRecorded > 0 ? 'neg' : ''}">${Engine.formatMoney(e.expensesRecorded)}</td>
              <td class="num ${e.netContribution < 0 ? 'neg' : (e.netContribution > 0 ? 'pos' : '')}"><strong>${Engine.formatMoney(e.netContribution)}</strong></td>
              <td>
                <div style="display:flex;gap:4px;flex-wrap:wrap;">
                  <button type="button" class="btn-sm" data-edit-emp="${esc(e.name)}">تعديل</button>
                  <button type="button" class="btn-sm" data-print-emp="${esc(e.name)}">PDF</button>
                  <button type="button" class="btn-sm whatsapp" data-wa-emp="${esc(e.name)}">واتساب</button>
                </div>
              </td>
            </tr>
          `;
          }).join('')}
        </tbody>
        <tfoot>
          <tr>
            <td>الإجمالي (${emps.length})</td>
            <td class="num pos">${Engine.formatMoney(sum((e) => e.commissionsCollected))}</td>
            <td class="num ${sum((e) => e.commissionsPaid) > 0 ? 'neg' : ''}">${Engine.formatMoney(sum((e) => e.commissionsPaid))}</td>
            <td class="num ${sum((e) => e.expensesRecorded) > 0 ? 'neg' : ''}">${Engine.formatMoney(sum((e) => e.expensesRecorded))}</td>
            <td class="num ${sum((e) => e.netContribution) < 0 ? 'neg' : 'pos'}">${Engine.formatMoney(sum((e) => e.netContribution))}</td>
            <td></td>
          </tr>
        </tfoot>
      </table>
    `;
    } else {
      $('#employees-perf-table').innerHTML = '';
    }

    $('#employees-loans-table').innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>الموظف</th>
            <th class="num">السلف المستلمة</th>
            <th class="num">المسدد</th>
            <th class="num">باقي السلف</th>
            <th>حالة السداد</th>
          </tr>
        </thead>
        <tbody>
          ${emps.map((e) => `
            <tr>
              <td><strong>${esc(e.name)}</strong></td>
              <td class="num ${e.loansTaken > 0 ? 'neg' : ''}">${Engine.formatMoney(e.loansTaken)}</td>
              <td class="num ${e.loansRepaid > 0 ? 'pos' : ''}">${Engine.formatMoney(e.loansRepaid)}</td>
              <td class="num ${e.loansRemaining > 0 ? 'neg' : ''}"><strong>${Engine.formatMoney(e.loansRemaining)}</strong></td>
              <td><span class="badge ${e.loansRemaining > 0 ? 'badge-outflow' : 'badge-neutral'}">${esc(e.loanStatus)}</span></td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr>
            <td>الإجمالي</td>
            <td class="num ${sum((e) => e.loansTaken) > 0 ? 'neg' : ''}">${Engine.formatMoney(sum((e) => e.loansTaken))}</td>
            <td class="num ${sum((e) => e.loansRepaid) > 0 ? 'pos' : ''}">${Engine.formatMoney(sum((e) => e.loansRepaid))}</td>
            <td class="num ${sum((e) => e.loansRemaining) > 0 ? 'neg' : ''}">${Engine.formatMoney(sum((e) => e.loansRemaining))}</td>
            <td>${sum((e) => e.loansRemaining) > 0 ? 'متبقي سلف قائمة' : 'تم سداد كافة السلف'}</td>
          </tr>
        </tfoot>
      </table>
    `;
  }

  /* ===================== 5. كشف حساب ابوادم (المحمي) ===================== */
  function renderPartnerA() {
    const pA = state.analytics.partnerA;
    $('#partner-a-kpis').innerHTML = `
      <div class="kpi-card">
        <span class="kpi-label">إجمالي إيرادات ابوادم</span>
        <span class="kpi-value pos">${Engine.formatMoney(pA.collections)}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">إجمالي مصاريف ابوادم</span>
        <span class="kpi-value neg">${Engine.formatMoney(pA.expenses)}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">إجمالي مسحوبات ابوادم</span>
        <span class="kpi-value">${Engine.formatMoney(pA.withdrawals)}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">إجمالي إيداعات ابوادم</span>
        <span class="kpi-value">${Engine.formatMoney(pA.deposits)}</span>
      </div>
    `;

    const pATxs = [...state.transactions]
      .filter((t) => t.partner === 'أ' || t.partner === 'كلاهما' || t.shareA > 0)
      .reverse();

    $('#partner-a-tx-list').innerHTML = pATxs.length
      ? renderTxList(pATxs)
      : '<p style="color:var(--text-muted);text-align:center;">لا توجد حركات لأبوادم.</p>';
  }

  /* ===================== PDF & واتساب ===================== */
  function printStatement(title, summaryPairs, txs, amountColLabel = 'المبلغ', amountFn = (t) => t.amount) {
    const html = `
      <h1>${esc(state.spreadsheetTitle)} — ${esc(title)}</h1>
      <p>تاريخ استخراج الكشف: ${esc(Engine.formatNow())} | عدد الحركات: ${txs.length}</p>
      <table>
        <thead><tr>${summaryPairs.map(([k]) => `<th>${esc(k)}</th>`).join('')}</tr></thead>
        <tbody><tr>${summaryPairs.map(([, v]) => `<td><strong>${esc(v)}</strong></td>`).join('')}</tr></tbody>
      </table>
      <table>
        <thead>
          <tr>
            <th>التاريخ</th>
            <th>البيان</th>
            <th>الموظف</th>
            <th>النوع</th>
            <th>الشريك</th>
            <th>${esc(amountColLabel)}</th>
          </tr>
        </thead>
        <tbody>
          ${txs.map((t) => `
            <tr>
              <td>${esc(t.date)}</td>
              <td>${esc(t.description)}</td>
              <td>${esc(t.employee || '-')}</td>
              <td>${esc(t.type)}</td>
              <td>${esc(partnerDisplayName(t.partner))}</td>
              <td>${Engine.formatMoney(amountFn(t))}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
    $('#print-statement').innerHTML = html;
    window.print();
  }

  function shareWhatsApp(text) {
    const url = `https://wa.me/?text=${encodeURIComponent(text)}`;
    window.open(url, '_blank', 'noopener');
  }

  function exportPartnerStatement(partnerKey, mode) {
    const isA = partnerKey === 'A';
    const p = isA ? state.analytics.partnerA : state.analytics.partnerB;
    const title = isA ? 'كشف حساب ابوادم' : 'كشف حساب ابواسلام';
    const txs = state.transactions.filter((t) => isA ? (t.partner === 'أ' || t.partner === 'كلاهما' || t.shareA > 0) : (t.partner === 'ب' || t.partner === 'كلاهما' || t.shareB > 0));

    if (mode === 'pdf') {
      const summary = [
        ['الإيرادات والتحصيل', Engine.formatMoney(p.collections)],
        ['إجمالي المصروفات', Engine.formatMoney(p.expenses)],
        ['الإيداعات', Engine.formatMoney(p.deposits)],
        ['المسحوبات', Engine.formatMoney(p.withdrawals)]
      ];
      if (!isA) summary.push(['الرصيد المتبقي', Engine.formatMoney(p.remaining)]);
      printStatement(title, summary, txs, isA ? 'نصيب ابوادم' : 'نصيب ابواسلام', (t) => isA ? t.shareA : t.shareB);
    } else {
      const lines = [
        `• الإيرادات والتحصيل: *${Engine.formatMoney(p.collections)}*`,
        `• إجمالي المصروفات: *${Engine.formatMoney(p.expenses)}*`,
        `• الإيداعات: *${Engine.formatMoney(p.deposits)}*`,
        `• المسحوبات: *${Engine.formatMoney(p.withdrawals)}*`
      ];
      if (!isA) lines.push(`• الرصيد المتبقي: *${Engine.formatMoney(p.remaining)}*`);
      const msg = Engine.buildWhatsAppStatement(title, lines, txs);
      shareWhatsApp(msg);
    }
  }

  function exportEmployeeStatement(empName, mode) {
    const emp = state.analytics.employees.find((e) => e.name === empName);
    if (!emp) return;
    const txs = state.transactions.filter((t) => t.employee === empName);
    const title = `كشف حساب الموظف: ${empName}`;

    if (mode === 'pdf') {
      printStatement(title, [
        ['العمولات المحصلة', Engine.formatMoney(emp.commissionsCollected)],
        ['عمولات مدفوعة', Engine.formatMoney(emp.commissionsPaid)],
        ['مصاريف وإعلانات', Engine.formatMoney(emp.expensesRecorded)],
        ['صافي المساهمة', Engine.formatMoney(emp.netContribution)],
        ['باقي السلف', Engine.formatMoney(emp.loansRemaining)]
      ], txs);
    } else {
      const msg = Engine.buildWhatsAppStatement(title, [
        `• العمولات المحصلة: *${Engine.formatMoney(emp.commissionsCollected)}*`,
        `• عمولات مدفوعة: *${Engine.formatMoney(emp.commissionsPaid)}*`,
        `• مصاريف وإعلانات: *${Engine.formatMoney(emp.expensesRecorded)}*`,
        `• صافي المساهمة: *${Engine.formatMoney(emp.netContribution)}*`,
        `• باقي السلف (${emp.loanStatus}): *${Engine.formatMoney(emp.loansRemaining)}*`
      ], txs);
      shareWhatsApp(msg);
    }
  }

  /* ===================== نافذة إضافة / تعديل حركة ===================== */
  function syncPartnerRadioFromPct(pctADisp) {
    let targetPartner = 'كلاهما';
    if (pctADisp >= 100) targetPartner = 'أ';
    else if (pctADisp <= 0) targetPartner = 'ب';
    const rad = document.querySelector(`input[name="partner"][value="${CSS.escape(targetPartner)}"]`);
    if (rad) rad.checked = true;
  }

  function updateLivePreview(source = 'a') {
    const amount = parseFloat(normalizeDigits($('#tx-amount').value || '0').replace(/,/g, '')) || 0;
    const type = $('#tx-type').value;
    const partnerRadio = document.querySelector('input[name="partner"]:checked');
    const partner = partnerRadio ? partnerRadio.value : 'كلاهما';

    const aInput = $('#tx-custom-pct');
    const bInput = $('#tx-partner-b-pct');
    const slider = $('#tx-pct-slider');
    const roundPct = (v) => Math.round(v * 100) / 100;
    let pctADisp = roundPct(Engine.getDefaultPartnerAPct(partner) * 100);

    if (source === 'slider' && slider) {
      pctADisp = Math.max(0, Math.min(100, roundPct(parseFloat(slider.value) || 0)));
      const pctBDisp = roundPct(100 - pctADisp);
      aInput.value = String(pctADisp);
      bInput.value = String(pctBDisp);
      syncPartnerRadioFromPct(pctADisp);
    } else if (source === 'b') {
      const rawB = normalizeDigits(bInput.value || '');
      if (rawB !== '') {
        let numB = parseFloat(rawB);
        if (!isNaN(numB)) {
          numB = Math.max(0, Math.min(100, roundPct(numB)));
          pctADisp = roundPct(100 - numB);
          aInput.value = String(pctADisp);
          if (slider) slider.value = String(Math.round(pctADisp));
          syncPartnerRadioFromPct(pctADisp);
        }
      }
    } else if (source === 'a') {
      const rawA = normalizeDigits(aInput.value || '');
      if (rawA !== '') {
        let numA = parseFloat(rawA);
        if (!isNaN(numA)) {
          numA = Math.max(0, Math.min(100, roundPct(numA)));
          pctADisp = numA;
          const pctBDisp = roundPct(100 - pctADisp);
          bInput.value = String(pctBDisp);
          if (slider) slider.value = String(Math.round(pctADisp));
          syncPartnerRadioFromPct(pctADisp);
        }
      }
    } else {
      // source === 'radio' أو 'init'
      const rawA = normalizeDigits(aInput.value || '');
      if (rawA !== '' && !isNaN(parseFloat(rawA))) {
        pctADisp = Math.max(0, Math.min(100, roundPct(parseFloat(rawA))));
      }
      const pctBDisp = roundPct(100 - pctADisp);
      if (source === 'radio' || document.activeElement !== aInput) aInput.value = String(pctADisp);
      if (source === 'radio' || document.activeElement !== bInput) bInput.value = String(pctBDisp);
      if (slider) slider.value = String(Math.round(pctADisp));
    }

    const pctA = pctADisp / 100;
    const pctBDisp = roundPct(100 - pctADisp);
    const pctBtn = $('#btn-toggle-custom-pct');
    const pctWrap = $('#tx-pct-editor-wrap');
    if (pctBtn && (!pctWrap || pctWrap.hidden)) {
      const isStd = pctADisp === 0 || pctADisp === 25 || pctADisp === 100;
      pctBtn.textContent = isStd ? 'تغيير النسبة' : `${pctADisp}% / ${pctBDisp}%`;
    }

    const drCr = Engine.getDrCr(type);
    const drCrEl = $('#prev-drcr');
    const shareAEl = $('#prev-share-a');
    const shareBEl = $('#prev-share-b');
    if (drCrEl) {
      drCrEl.textContent = drCr === 'مدين' ? '+ وارد' : (drCr === 'دائن' ? '- منصرف' : 'تسوية');
      drCrEl.classList.toggle('inflow', drCr === 'مدين');
      drCrEl.classList.toggle('outflow', drCr === 'دائن');
    }
    const prevColor = drCr === 'دائن' ? 'var(--danger)' : (drCr === 'مدين' ? 'var(--success)' : '');
    if (shareAEl) {
      shareAEl.textContent = Engine.formatMoney(amount * pctA);
      shareAEl.style.color = prevColor;
    }
    if (shareBEl) {
      shareBEl.textContent = Engine.formatMoney(amount * (1 - pctA));
      shareBEl.style.color = prevColor;
    }

    // تحديث خيار مصدر الدفع / وجهة التحصيل (يظهر عند الإضافة والتعديل للعمولات/الإيرادات/المصاريف)
    const sourceGroup = $('#tx-source-group');
    const sourceLegend = $('#tx-source-legend');
    const sourceHint = $('#tx-source-hint');
    const isEditMode = Boolean($('#tx-row-number').value);
    const outflowSourceTypes = ['مصاريف', 'اعلانات', 'عمولات موظفين', 'سلف'];
    const inflowSourceTypes = ['عمولات', 'إيرادات', 'تسديد سلفة'];
    const isOutflowSrc = Engine.getDrCr(type) === 'دائن' && !['مسحوبات', 'تسديد مستحقات'].includes(type);
    const isInflowSrc = Engine.getDrCr(type) === 'مدين' && type !== 'إيداع شركاء';
    // إخفاء خيار "كلاهما (25% / 75%)" في المصاريف ليكون الأساس 100% مع زر تغيير النسبة
    const bothPill = $('#partner-both-pill');
    if (bothPill) {
      bothPill.hidden = !isInflowSrc;
    }
    if (sourceGroup) {
      const showSrc = isOutflowSrc || isInflowSrc;
      sourceGroup.hidden = !showSrc;
      if (showSrc && sourceLegend) {
        sourceLegend.textContent = isOutflowSrc ? 'مصدر الدفع (دُفع من)' : 'وجهة التحصيل (دخل في)';
      }
      if (showSrc && sourceHint) {
        const srcVal = (document.querySelector('input[name="fundingSource"]:checked') || {}).value || '';
        if (!srcVal) {
          sourceHint.hidden = true;
          sourceHint.textContent = '';
        } else {
          const who = srcVal === 'partner_a' ? 'ابوادم' : 'ابواسلام';
          const shareB = amount * (1 - pctA);
          const editRowNum = Number($('#tx-row-number').value || 0);
          const hasExistingLink = isEditMode && state.linkedMap && Boolean(state.linkedMap[editRowNum]);
          const prefix = isEditMode
            ? (hasExistingLink ? 'سيُحدَّث القيد المرتبط تلقائياً:' : 'سيُضاف قيد تسوية:')
            : 'سيُسجَّل تلقائياً:';
          if (isOutflowSrc) {
            const netB = (srcVal === 'partner_b' ? amount : 0) - shareB;
            sourceHint.textContent = `${prefix} سداد من حساب ${who} (${Engine.formatMoney(amount)}) • الأثر على المتبقي لأبواسلام: ${netB >= 0 ? '+' : ''}${Engine.formatMoney(netB)}`;
          } else {
            const netB = shareB - (srcVal === 'partner_b' ? amount : 0);
            sourceHint.textContent = `${prefix} تحصيل إلى حساب ${who} (${Engine.formatMoney(amount)}) • الأثر على المتبقي لأبواسلام: ${netB >= 0 ? '+' : ''}${Engine.formatMoney(netB)}`;
          }
          sourceHint.hidden = false;
        }
      }
    }

    updateTypeSelectColor();
    $$('#tx-form select').forEach((s) => s.classList.toggle('is-empty', !s.value));
  }

  function applyDefaultSplitForType(type) {
    const isInflow = Engine.getDrCr(type) === 'مدين' && type !== 'إيداع شركاء';
    if (isInflow) {
      const rBoth = $('#partner-both');
      if (rBoth) rBoth.checked = true;
      $('#tx-custom-pct').value = '25';
    } else {
      // في المصاريف الأساس تحميلها بالكامل 100% على ابواسلام مع خيار تحميلها على ابوادم
      const rB = $('#partner-b');
      if (rB) rB.checked = true;
      $('#tx-custom-pct').value = '0';
    }
  }

  function setPctEditorOpen(open) {
    const wrap = $('#tx-pct-editor-wrap');
    const btn = $('#btn-toggle-custom-pct');
    if (wrap) wrap.hidden = !open;
    if (btn) {
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) {
        btn.textContent = 'إخفاء';
      } else {
        const aVal = parseFloat(normalizeDigits($('#tx-custom-pct').value || ''));
        const pctADisp = isNaN(aVal) ? 25 : Math.round(aVal * 100) / 100;
        const pctBDisp = Math.round((100 - pctADisp) * 100) / 100;
        const isStd = pctADisp === 0 || pctADisp === 25 || pctADisp === 100;
        btn.textContent = isStd ? 'تغيير النسبة' : `${pctADisp}% / ${pctBDisp}%`;
      }
    }
  }

  function openTxDialog(prefillType = '', editRowNumber = null) {
    const form = $('#tx-form');
    form.reset();
    $('#tx-row-number').value = '';
    state.mediaItems = [];

    if (editRowNumber) {
      const tx = state.transactions.find((t) => t.rowNumber === Number(editRowNumber));
      if (!tx) return;
      if (!canEditTx(tx)) {
        showToast('يمكنك تعديل الحركات التي أضفتها فقط', 'error');
        return;
      }
      $('#tx-dialog-title').textContent = `تعديل الحركة (صف ${tx.rowNumber})`;
      $('#tx-submit-btn').textContent = 'حفظ التعديلات في الشيت';
      $('#tx-row-number').value = tx.rowNumber;
      $('#tx-amount').value = tx.amount;
      $('#tx-type').value = tx.type;
      updateDetailSelect(tx.type);
      $('#tx-description').value = tx.description;
      $('#tx-employee').value = tx.employee || '';
      $('#tx-date').value = tx.date;
      const rad = document.querySelector(`input[name="partner"][value="${CSS.escape(tx.partner)}"]`);
      if (rad) rad.checked = true;
      const savedPct = Math.round(tx.partnerAPct * 10000) / 100;
      $('#tx-custom-pct').value = String(savedPct);
      const isStandardPct = savedPct === 0 || savedPct === 25 || savedPct === 100;
      setPctEditorOpen(!isStandardPct);
      const srcA = $('#source-partner-a');
      const srcB = $('#source-partner-b');
      if (srcA) srcA.checked = false;
      if (srcB) srcB.checked = false;
      const existingLink = state.linkedMap && state.linkedMap[tx.rowNumber];
      const peerTx = existingLink ? state.transactions.find((t) => t.rowNumber === existingLink.linkedRow) : null;
      if (peerTx) {
        if (peerTx.partner === 'أ' && srcA) srcA.checked = true;
        else if (peerTx.partner === 'ب' && srcB) srcB.checked = true;
      }
      state.mediaItems = parseAttachmentUrls(tx.attachmentUrl).map((url) => ({ kind: 'existing', url }));
    } else {
      $('#tx-dialog-title').textContent = 'تسجيل حركة مالية جديدة';
      $('#tx-submit-btn').textContent = 'حفظ ومزامنة مع الشيت';
      $('#tx-date').value = Engine.formatNow();
      if (prefillType) $('#tx-type').value = prefillType;
      updateDetailSelect($('#tx-type').value);
      applyDefaultSplitForType($('#tx-type').value);
      setPctEditorOpen(false);
      // الافتراضي: حساب المستخدم المسجّل حالياً (ابوادم أو ابواسلام) بدون صندوق الشركة
      const defSrc = $(state.role === 'partner_b' ? '#source-partner-b' : '#source-partner-a');
      if (defSrc) defSrc.checked = true;
    }

    renderMediaGrid();
    autoGrowTextarea($('#tx-description'));
    const txErr = $('#tx-form-error');
    if (txErr) { txErr.textContent = ''; txErr.hidden = true; }
    updateLivePreview('init');
    if (!['tx-form', 'employee-form', 'settings'].includes(state.activeView)) {
      state.previousView = state.activeView || 'dashboard';
    }
    switchView('tx-form');
    if (window.innerWidth >= 768) $('#tx-amount').focus();
  }

  /* ===================== التنقل والأحداث ===================== */
  function openDrawer() {
    $('#app-sidebar').classList.add('open');
    $('#drawer-backdrop').hidden = false;
    $('#btn-open-drawer').setAttribute('aria-expanded', 'true');
  }

  function closeDrawer() {
    $('#app-sidebar').classList.remove('open');
    $('#drawer-backdrop').hidden = true;
    $('#btn-open-drawer').setAttribute('aria-expanded', 'false');
  }

  function switchView(viewName, opts = {}) {
    if (!Array.isArray(state.viewHistory)) state.viewHistory = [];
    if (!opts.fromBack && state.activeView && state.activeView !== viewName) {
      state.viewHistory.push(state.activeView);
      if (state.viewHistory.length > 20) state.viewHistory.shift();
    }
    if (viewName === 'dashboard') {
      state.viewHistory = [];
    }
    state.activeView = viewName;
    $$('.view-section').forEach((sec) => { sec.hidden = sec.id !== `view-${viewName}`; });
    $$('.side-link[data-view]').forEach((btn) => { btn.classList.toggle('active', btn.dataset.view === viewName); });
    const settingsSideBtn = $('#sidebar-settings-btn');
    if (settingsSideBtn) settingsSideBtn.classList.toggle('active', viewName === 'settings');
    const backBtn = $('#btn-header-back');
    if (backBtn) backBtn.hidden = viewName === 'dashboard';
    const headerTitle = $('#header-title');
    if (headerTitle) headerTitle.textContent = state.spreadsheetTitle || 'المحاسب العقاري';
    closeDrawer();
    if (viewName === 'reports' && state.permissions.canViewReports) {
      renderReports();
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function goBackOneStep() {
    if (Array.isArray(state.viewHistory) && state.viewHistory.length > 0) {
      const prev = state.viewHistory.pop();
      switchView(prev || 'dashboard', { fromBack: true });
    } else {
      switchView(state.previousView && state.previousView !== state.activeView ? state.previousView : 'dashboard', { fromBack: true });
    }
  }

  function setupDialogLightDismissFallback() {
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e, dialog) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
        let pressedOutside = false;
        dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e, dialog); });
        dialog.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e, dialog)) dialog.close(); });
      }
    }
  }

  function bindEvents() {
    setupDialogLightDismissFallback();

    // توحيد الأرقام تلقائياً في كامل التطبيق: أي رقم عربي يُكتب يتحول فوراً لإنجليزي دون أخطاء
    document.addEventListener('input', (e) => {
      const el = e.target;
      if (!el || (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA')) return;
      if (el.type === 'checkbox' || el.type === 'radio' || el.type === 'hidden') return;
      const orig = el.value;
      const converted = orig
        .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632))
        .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 1776))
        .replace(/٫/g, '.');
      if (converted !== orig) {
        const start = el.selectionStart;
        const end = el.selectionEnd;
        el.value = converted;
        if (typeof start === 'number' && typeof end === 'number') {
          try { el.setSelectionRange(start, end); } catch {}
        }
      }
    }, true);

    // أزرار إغلاق النوافذ
    $$('[data-close-dialog]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = document.getElementById(btn.dataset.closeDialog);
        if (d) d.close();
      });
    });

    // إظهار / إخفاء كلمة المرور
    const togglePassBtn = $('#toggle-login-pass');
    if (togglePassBtn) {
      togglePassBtn.addEventListener('click', () => {
        const input = $('#login-password');
        const showing = input.type === 'text';
        input.type = showing ? 'password' : 'text';
        togglePassBtn.setAttribute('aria-pressed', String(!showing));
        togglePassBtn.textContent = showing ? 'إظهار' : 'إخفاء';
      });
    }

    // تسجيل الدخول برقم الهاتف وكلمة المرور
    $('#login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const phone = normalizeDigits($('#login-phone').value);
      const password = normalizeDigits($('#login-password').value);
      const errEl = $('#login-error');
      errEl.textContent = '';
      if (!phone || !password) { errEl.textContent = 'يرجى إدخال رقم الهاتف وكلمة المرور'; return; }

      const btn = $('#login-submit-btn');
      btn.disabled = true;
      btn.textContent = 'جارٍ التحقق...';
      try {
        state.phone = phone;
        state.password = password;
        await apiCall('auth');
        localStorage.setItem(STORAGE_KEYS.SESSION_AUTH, JSON.stringify({ phone, password }));
        $('#login-screen').hidden = true;
        $('#app-shell').hidden = false;
        try {
          await syncData(true);
        } catch (syncErr) {
          showToast(syncErr.message || 'تعذر تحميل البيانات — اضغط تحديث', 'error');
        }
      } catch (err) {
        state.phone = '';
        state.password = '';
        errEl.textContent = err.message || 'رقم الهاتف أو كلمة المرور غير صحيحة';
      } finally {
        btn.disabled = false;
        btn.textContent = 'دخول للنظام';
      }
    });

    async function loadUsersList() {
      if (!state.permissions.canManageSettings) return;
      const listEl = $('#users-list');
      try {
        const res = await apiCall('getUsers');
        const roleNames = { super_admin: 'مدير النظام', admin: 'مدير', partner_b: 'ابواسلام (إضافة + تعديل حركاته)', staff: 'موظف' };
        listEl.innerHTML = (res.users || []).map((u) => `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;font-size:0.82rem;">
            <div>
              <strong>${esc(u.name)}</strong>
              <span class="badge" style="margin-inline-start:6px;">${esc(roleNames[u.role] || u.role)}</span>
              <div style="color:var(--text-muted);direction:ltr;text-align:start;">${esc(u.phone)}</div>
            </div>
            ${normalizeDigits(u.phone) !== normalizeDigits(state.phone)
              ? `<button type="button" class="btn-sm danger" data-delete-user="${esc(u.phone)}">حذف</button>`
              : '<span class="badge">الحالي</span>'}
          </div>
        `).join('');
      } catch {
        listEl.innerHTML = '';
      }
    }

    // فتح الإعدادات داخل الصفحة (مع بقاء القائمة الجانبية) أو من شاشة الدخول
    const openSettings = () => {
      if ($('#app-shell').hidden) {
        $('#login-api-url').value = state.apiUrl;
        $('#login-setup-dialog').showModal();
        return;
      }
      if (!['tx-form', 'employee-form', 'settings'].includes(state.activeView)) {
        state.previousView = state.activeView || 'dashboard';
      }
      $('#settings-api-url').value = state.apiUrl;
      switchView('settings');
      loadUsersList();
    };
    $('#open-setup-from-login').addEventListener('click', openSettings);
    const loginSetupForm = $('#login-setup-form');
    if (loginSetupForm) {
      loginSetupForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const url = ($('#login-api-url').value || '').trim();
        if (url && !url.startsWith('https://script.google.com/macros/s/')) {
          showToast('هذا ليس رابط Web App — يجب أن يبدأ بـ https://script.google.com/macros/s/ وينتهي بـ /exec', 'error');
          return;
        }
        state.apiUrl = url;
        if (url) localStorage.setItem(STORAGE_KEYS.API_URL, url);
        else localStorage.removeItem(STORAGE_KEYS.API_URL);
        $('#login-setup-dialog').close();
        showToast(url ? 'تم حفظ رابط Google Sheet بنجاح' : 'تم التبديل لوضع المعاينة التجريبي', 'success');
      });
    }
    const btnSettings = $('#btn-settings');
    if (btnSettings) btnSettings.addEventListener('click', openSettings);
    const connectNowBtn = $('#btn-connect-now');
    if (connectNowBtn) connectNowBtn.addEventListener('click', () => { closeDrawer(); openSettings(); });

    // أزرار الرجوع من صفحات النماذج إلى الصفحة السابقة
    $$('[data-back-view]').forEach((btn) => {
      btn.addEventListener('click', () => goBackOneStep());
    });

    // حفظ رابط Apps Script
    $('#settings-api-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const url = ($('#settings-api-url').value || '').trim();
      if (url && !url.startsWith('https://script.google.com/macros/s/')) {
        showToast('هذا ليس رابط Web App — يجب أن يبدأ بـ https://script.google.com/macros/s/ وينتهي بـ /exec', 'error');
        return;
      }
      state.apiUrl = url;
      if (url) localStorage.setItem(STORAGE_KEYS.API_URL, url);
      else localStorage.removeItem(STORAGE_KEYS.API_URL);

      showToast(url ? 'تم حفظ رابط Google Sheet بنجاح' : 'تم التبديل لوضع المعاينة التجريبي', 'success');
      if (state.phone && state.password) await syncData(false);
    });

    // مسح الرابط والعودة للوضع التجريبي
    const resetApiBtn = $('#btn-reset-api');
    if (resetApiBtn) {
      resetApiBtn.addEventListener('click', () => {
        $('#settings-api-url').value = '';
        state.apiUrl = '';
        localStorage.removeItem(STORAGE_KEYS.API_URL);
        showToast('تم مسح الرابط وتفعيل وضع المعاينة', 'success');
      });
    }

    // فحص الاتصال بالرابط
    $('#btn-test-api').addEventListener('click', async () => {
      const url = ($('#settings-api-url').value || '').trim();
      if (!url) { showToast('أدخل رابط Web App أولاً', 'error'); return; }
      try {
        const res = await fetch(url);
        const json = await res.json();
        if (json.ok) showToast('الاتصال ناجح: ' + (json.service || 'API يعمل'), 'success');
        else showToast('الرابط لا يستجيب بالصيغة المتوقعة', 'error');
      } catch {
        showToast('تعذر الاتصال بالرابط — تأكد من نشره بصلاحية Anyone', 'error');
      }
    });

    // حفظ أو إضافة مستخدم (للمدير)
    $('#settings-user-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const user = {
        name: $('#user-name').value.trim(),
        role: $('#user-role').value,
        phone: normalizeDigits($('#user-phone').value),
        password: normalizeDigits($('#user-password').value)
      };
      try {
        const res = await apiCall('saveUser', { user });
        if (user.phone === normalizeDigits(state.phone)) {
          state.password = user.password;
          localStorage.setItem(STORAGE_KEYS.SESSION_AUTH, JSON.stringify({ phone: state.phone, password: state.password }));
        }
        showToast(res.message || 'تم حفظ المستخدم', 'success');
        $('#settings-user-form').reset();
        await loadUsersList();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    $('#users-list').addEventListener('click', async (e) => {
      const delBtn = e.target.closest('[data-delete-user]');
      if (!delBtn) return;
      try {
        const res = await apiCall('deleteUser', { targetPhone: delBtn.dataset.deleteUser });
        showToast(res.message || 'تم حذف المستخدم', 'success');
        await loadUsersList();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // مزامنة وخروج ومسح الكاش
    const syncBtnEl = $('#btn-sync');
    if (syncBtnEl) syncBtnEl.addEventListener('click', () => { closeDrawer(); syncData(false); });
    $$('[data-clear-cache]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        showToast('جارٍ مسح الكاش وتسريع التطبيق...');
        try {
          if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(keys.map((k) => caches.delete(k)));
          }
          if ('serviceWorker' in navigator) {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((r) => r.unregister()));
          }
        } catch {}
        window.location.reload();
      });
    });
    const performLogout = () => {
      localStorage.removeItem(STORAGE_KEYS.SESSION_AUTH);
      localStorage.removeItem(STORAGE_KEYS.CACHED_DATA);
      state.phone = '';
      state.password = '';
      $('#login-phone').value = '';
      $('#login-password').value = '';
      $('#app-shell').hidden = true;
      $('#login-screen').hidden = false;
    };

    // القائمة الجانبية (Drawer) على الهاتف
    $('#btn-open-drawer').addEventListener('click', openDrawer);
    $('#btn-close-drawer').addEventListener('click', closeDrawer);
    $('#drawer-backdrop').addEventListener('click', closeDrawer);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && $('#app-sidebar').classList.contains('open')) closeDrawer();
    });

    // التنقل الجانبي والأزرار السريعة
    $$('.side-link[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
    $('#sidebar-add-btn').addEventListener('click', () => { closeDrawer(); openTxDialog(); });
    $('#sidebar-settings-btn').addEventListener('click', () => { closeDrawer(); openSettings(); });
    $('#sidebar-logout-btn').addEventListener('click', () => { closeDrawer(); performLogout(); });
    $('#btn-view-all-tx').addEventListener('click', () => switchView('ledger'));

    // الضغط على الهيدر الثابت يعيد للرئيسية ويحدّث البيانات
    const handleHeaderHomeRefresh = () => {
      if (state.activeView !== 'dashboard') {
        switchView('dashboard');
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      syncData(false);
    };
    const headerBackBtn = $('#btn-header-back');
    if (headerBackBtn) {
      headerBackBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        goBackOneStep();
      });
    }
    const headerAddBtn = $('#btn-header-add');
    if (headerAddBtn) {
      headerAddBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openTxDialog();
      });
    }
    const appHeader = $('#app-header');
    if (appHeader) {
      appHeader.addEventListener('click', (e) => {
        if (e.target.closest('.header-actions, #btn-open-drawer, #btn-header-back, #btn-header-add')) return;
        handleHeaderHomeRefresh();
      });
    }

    // فلاتر السجل (مع Debounce 150ms للبحث وترقيم تدريجي سريع)
    const filterForm = $('#ledger-filter-form');
    if (filterForm) filterForm.addEventListener('submit', (e) => e.preventDefault());
    let searchTimer = null;
    $('#filter-search').addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { state.ledgerLimit = 40; renderLedger(); }, 150);
    });
    ['#filter-type', '#filter-employee', '#filter-partner'].forEach((sel) => {
      $(sel).addEventListener('change', () => { state.ledgerLimit = 40; renderLedger(); });
    });
    const periodChipsEl = $('#filter-period-chips');
    const customDatesRow = $('#filter-custom-dates');
    if (periodChipsEl) {
      periodChipsEl.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-period]');
        if (!chip) return;
        state.ledgerPeriod = chip.dataset.period || 'all';
        $$('#filter-period-chips .period-chip').forEach((c) => c.classList.toggle('active', c === chip));
        if (customDatesRow) customDatesRow.hidden = state.ledgerPeriod !== 'custom';
        state.ledgerLimit = 40;
        renderLedger();
      });
    }
    ['#filter-date-from', '#filter-date-to'].forEach((sel) => {
      const el = $(sel);
      if (el) el.addEventListener('change', () => { state.ledgerLimit = 40; renderLedger(); });
    });
    const loadMoreBtn = $('#btn-ledger-load-more');
    if (loadMoreBtn) {
      loadMoreBtn.addEventListener('click', () => {
        state.ledgerLimit += 40;
        renderLedger();
      });
    }

    // معاينة النموذج المباشرة + التزامن الذكي بين نوع المعاملة والتفصيل والعنوان التلقائي والنسبة الافتراضية
    $('#tx-type').addEventListener('change', () => {
      updateDetailSelect($('#tx-type').value);
      if (!$('#tx-row-number').value) {
        applyDefaultSplitForType($('#tx-type').value);
      }
      updateLivePreview('radio');
    });
    // إضافة نوع معاملة جديد أو تفصيل جديد وحفظه دائماً في الموقع والشيت
    const toggleAddTypeBtn = $('#btn-toggle-add-type');
    const addTypeBox = $('#tx-add-type-box');
    const saveNewTypeBtn = $('#btn-save-new-type');
    const cancelNewTypeBtn = $('#btn-cancel-new-type');
    if (toggleAddTypeBtn && addTypeBox) {
      toggleAddTypeBtn.addEventListener('click', () => {
        addTypeBox.hidden = !addTypeBox.hidden;
        if (!addTypeBox.hidden) $('#new-tx-type-name').focus();
      });
    }
    if (cancelNewTypeBtn && addTypeBox) {
      cancelNewTypeBtn.addEventListener('click', () => {
        $('#new-tx-type-name').value = '';
        addTypeBox.hidden = true;
      });
    }
    if (saveNewTypeBtn) {
      saveNewTypeBtn.addEventListener('click', () => {
        const name = ($('#new-tx-type-name').value || '').trim();
        const direction = $('#new-tx-type-dir').value === 'inflow' ? 'inflow' : 'outflow';
        if (!name) { showToast('اكتب اسم نوع المعاملة الجديد أولاً', 'error'); return; }
        state.customCatalog = mergeCatalogs(state.customCatalog, { types: [{ name, direction }], details: {} });
        saveLocalCatalog(state.customCatalog);
        if (Engine && typeof Engine.registerCustomTypes === 'function') Engine.registerCustomTypes(state.customCatalog.types);
        populateSelects();
        $('#tx-type').value = name;
        $('#new-tx-type-name').value = '';
        if (addTypeBox) addTypeBox.hidden = true;
        updateDetailSelect(name);
        if (!$('#tx-row-number').value) applyDefaultSplitForType(name);
        updateLivePreview('radio');
        showToast(`تمت إضافة "${name}" وحفظها في القائمة`, 'success');
        if (isLiveMode()) {
          apiCall('saveCustomCatalog', { catalog: state.customCatalog }).catch(() => {});
        }
      });
    }

    const toggleAddDetailBtn = $('#btn-toggle-add-detail');
    const addDetailBox = $('#tx-add-detail-box');
    const saveNewDetailBtn = $('#btn-save-new-detail');
    const cancelNewDetailBtn = $('#btn-cancel-new-detail');
    if (toggleAddDetailBtn && addDetailBox) {
      toggleAddDetailBtn.addEventListener('click', () => {
        addDetailBox.hidden = !addDetailBox.hidden;
        if (!addDetailBox.hidden) $('#new-tx-detail-name').focus();
      });
    }
    if (cancelNewDetailBtn && addDetailBox) {
      cancelNewDetailBtn.addEventListener('click', () => {
        $('#new-tx-detail-name').value = '';
        addDetailBox.hidden = true;
      });
    }
    if (saveNewDetailBtn) {
      saveNewDetailBtn.addEventListener('click', () => {
        const curType = $('#tx-type').value;
        const detName = ($('#new-tx-detail-name').value || '').trim();
        if (!curType || !detName) { showToast('اكتب اسم التفصيل الجديد أولاً', 'error'); return; }
        state.customCatalog = mergeCatalogs(state.customCatalog, { types: [], details: { [curType]: [detName] } });
        saveLocalCatalog(state.customCatalog);
        updateDetailSelect(curType);
        $('#tx-detail').value = detName;
        $('#new-tx-detail-name').value = '';
        if (addDetailBox) addDetailBox.hidden = true;
        updateLivePreview('init');
        showToast(`تمت إضافة "${detName}" وحفظها في القائمة`, 'success');
        if (isLiveMode()) {
          apiCall('saveCustomCatalog', { catalog: state.customCatalog }).catch(() => {});
        }
      });
    }

    const togglePctBtn = $('#btn-toggle-custom-pct');
    if (togglePctBtn) {
      togglePctBtn.addEventListener('click', () => {
        const wrap = $('#tx-pct-editor-wrap');
        setPctEditorOpen(wrap ? wrap.hidden : true);
      });
    }
    ['#tx-amount', '#tx-detail', '#tx-description', '#tx-employee'].forEach((sel) => {
      const el = $(sel);
      if (!el) return;
      el.addEventListener('input', () => updateLivePreview('init'));
      el.addEventListener('change', () => updateLivePreview('init'));
    });
    $('#tx-custom-pct').addEventListener('input', () => updateLivePreview('a'));
    $('#tx-custom-pct').addEventListener('change', () => updateLivePreview('a'));
    $('#tx-custom-pct').addEventListener('focus', (e) => e.target.select());
    $('#tx-partner-b-pct').addEventListener('input', () => updateLivePreview('b'));
    $('#tx-partner-b-pct').addEventListener('change', () => updateLivePreview('b'));
    $('#tx-partner-b-pct').addEventListener('focus', (e) => e.target.select());
    const pctSlider = $('#tx-pct-slider');
    if (pctSlider) {
      pctSlider.addEventListener('input', () => updateLivePreview('slider'));
      pctSlider.addEventListener('change', () => updateLivePreview('slider'));
    }

    $$('input[name="fundingSource"]').forEach((r) => r.addEventListener('change', () => updateLivePreview('init')));

    $$('input[name="partner"]').forEach((r) => r.addEventListener('change', () => {
      const defPct = Math.round(Engine.getDefaultPartnerAPct(r.value) * 100);
      $('#tx-custom-pct').value = String(defPct);
      updateLivePreview('radio');
    }));
    $$('[data-pct-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('#tx-custom-pct').value = btn.dataset.pctPreset;
        updateLivePreview('a');
      });
    });

    // تمدد بوكس البيان تلقائياً حتى 5 أسطر
    const descArea = $('#tx-description');
    if (descArea) descArea.addEventListener('input', () => autoGrowTextarea(descArea));

    // إدارة بوكس الوسائط المتعدد (حتى 10 صور أو ملفات PDF)
    const triggerMediaBtn = $('#btn-trigger-media');
    const attInputEl = $('#tx-attachment');
    if (triggerMediaBtn && attInputEl) {
      triggerMediaBtn.addEventListener('click', () => {
        if (state.mediaItems.length >= 10) {
          showToast('وصلت للحد الأقصى (10 مرفقات)', 'error');
          return;
        }
        attInputEl.click();
      });
      attInputEl.addEventListener('change', async () => {
        const files = Array.from(attInputEl.files || []);
        attInputEl.value = '';
        for (const f of files) {
          if (state.mediaItems.length >= 10) {
            showToast('تم الوصول للحد الأقصى (10 مرفقات)', 'error');
            break;
          }
          try {
            const read = await readAttachmentFile(f);
            if (read) state.mediaItems.push({ kind: 'new', ...read });
          } catch (err) {
            showToast(err.message, 'error');
          }
        }
        renderMediaGrid();
      });
    }
    const mediaGridEl = $('#tx-media-grid');
    if (mediaGridEl) {
      mediaGridEl.addEventListener('click', (e) => {
        const rm = e.target.closest('[data-remove-media]');
        if (!rm) return;
        const idx = Number(rm.dataset.removeMedia);
        state.mediaItems.splice(idx, 1);
        renderMediaGrid();
      });
    }

    // حفظ حركة جديدة أو معدلة
    $('#tx-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const amount = parseFloat(normalizeDigits($('#tx-amount').value || '').replace(/,/g, ''));
      const description = buildAutoTitle();
      const type = $('#tx-type').value;
      const employee = $('#tx-employee').value;
      const date = ($('#tx-date').value || '').trim() || Engine.formatNow();
      const partner = (document.querySelector('input[name="partner"]:checked') || {}).value || 'كلاهما';
      const customRaw = normalizeDigits($('#tx-custom-pct').value || '');
      const rowNumber = $('#tx-row-number').value;

      const txErr = $('#tx-form-error');
      const showTxError = (msg) => {
        if (txErr) { txErr.textContent = msg; txErr.hidden = false; }
        showToast(msg, 'error');
      };
      if (txErr) { txErr.textContent = ''; txErr.hidden = true; }

      if (isNaN(amount) || amount <= 0) {
        showTxError('يرجى إدخال مبلغ صحيح أكبر من صفر');
        $('#tx-amount').focus();
        return;
      }
      if (!description) {
        showTxError('يرجى إدخال البيان');
        $('#tx-description').focus();
        return;
      }

      let customPartnerAPct = '';
      if (customRaw !== '') {
        const pctNum = parseFloat(customRaw);
        if (isNaN(pctNum) || pctNum < 0 || pctNum > 100) {
          showTxError('نسبة ابوادم يجب أن تكون بين 0 و 100');
          return;
        }
        customPartnerAPct = pctNum / 100;
      }

      const newMedia = state.mediaItems.filter((m) => m.kind === 'new');
      const keptAttachmentUrls = state.mediaItems.filter((m) => m.kind === 'existing').map((m) => m.url);

      const btn = $('#tx-submit-btn');
      btn.disabled = true;
      btn.textContent = newMedia.length ? `جارٍ رفع ${newMedia.length} مرفق والحفظ...` : 'جارٍ الحفظ والمزامنة...';
      try {
        const attachments = newMedia.map((a) => ({
          name: a.name,
          mimeType: a.mimeType,
          base64: a.base64,
          dataUrl: isLiveMode() ? undefined : a.dataUrl
        }));
        const data = {
          amount, description, type, employee, date, partner, customPartnerAPct,
          attachments,
          keptAttachmentUrls
        };
        const fundingSource = (document.querySelector('input[name="fundingSource"]:checked') || {}).value || '';
        const isOutflowSrc = Engine.getDrCr(type) === 'دائن' && !['مسحوبات', 'تسديد مستحقات'].includes(type);
        const isInflowSrc = Engine.getDrCr(type) === 'مدين' && type !== 'إيداع شركاء';
        const hasPartnerSource = Boolean(fundingSource) && (isOutflowSrc || isInflowSrc);

        const isPartnerA = fundingSource === 'partner_a';
        const whoName = isPartnerA ? 'ابوادم' : 'ابواسلام';
        const pCode = isPartnerA ? 'أ' : 'ب';
        const pPct = isPartnerA ? 1 : 0;
        let mirrorData = hasPartnerSource ? {
          amount,
          description: isOutflowSrc ? `سداد من حساب ${whoName} — ${description}` : `تحصيل إلى حساب ${whoName} — ${description}`,
          type: isOutflowSrc ? 'إيداع شركاء' : 'مسحوبات',
          employee: '',
          date,
          partner: pCode,
          customPartnerAPct: pPct
        } : null;

        // التحقق مما إذا كانت الحركة المعدّلة مرتبطة بحركة أخرى لتحديثها تلقائياً معها دون تكرار
        const existingLink = rowNumber && state.linkedMap ? state.linkedMap[Number(rowNumber)] : null;
        const linkedPeerTx = existingLink ? state.transactions.find((t) => t.rowNumber === existingLink.linkedRow) : null;
        let linkedPeerUpdate = null;
        if (rowNumber && linkedPeerTx) {
          if (mirrorData) {
            linkedPeerUpdate = { rowNumber: linkedPeerTx.rowNumber, data: mirrorData };
            mirrorData = null; // تحديث القيد المرتبط الموجود بدلاً من إنشاء قيد ثانٍ مكرر
          } else if (existingLink.role === 'origin') {
            linkedPeerUpdate = {
              rowNumber: linkedPeerTx.rowNumber,
              data: {
                amount,
                description: `${existingLink.prefix} — ${description}`,
                type: linkedPeerTx.type,
                employee: linkedPeerTx.employee || '',
                date,
                partner: linkedPeerTx.partner,
                customPartnerAPct: linkedPeerTx.partnerAPct
              }
            };
          } else {
            linkedPeerUpdate = {
              rowNumber: linkedPeerTx.rowNumber,
              data: {
                amount,
                description: linkedPeerTx.description,
                type: linkedPeerTx.type,
                employee: linkedPeerTx.employee || '',
                date,
                partner: linkedPeerTx.partner,
                customPartnerAPct: linkedPeerTx.partnerAPct
              }
            };
          }
        }

        // تحديث فوري للواجهة (Optimistic UI) عند عدم وجود مرفقات جديدة قيد الرفع
        const useOptimistic = newMedia.length === 0;
        const prevRaw = useOptimistic ? state.rawTransactions.slice() : null;
        const syncBtn = $('#btn-sync');

        if (useOptimistic) {
          const effPct = customPartnerAPct !== '' ? Number(customPartnerAPct) : Engine.getDefaultPartnerAPct(partner);
          const ownerPh = normalizeDigits(state.phone);
          const nextMaxRow = state.rawTransactions.reduce((m, t) => Math.max(m, Number(t.rowNumber) || 0), 3) + 1;
          const makeLocalTx = (d, rNum) => ({
            rowNumber: rNum,
            date: d.date,
            description: d.description,
            employee: d.employee || '',
            partner: d.partner,
            partnerAPct: d.customPartnerAPct !== '' && d.customPartnerAPct !== undefined ? Number(d.customPartnerAPct) : Engine.getDefaultPartnerAPct(d.partner),
            isCustomPct: true,
            amount: Number(d.amount),
            type: d.type,
            attachmentUrl: (d.keptAttachmentUrls || []).join('\n'),
            createdBy: ownerPh
          });

          if (rowNumber) {
            state.rawTransactions = state.rawTransactions.map((t) => {
              if (t.rowNumber === Number(rowNumber)) {
                return { ...t, ...makeLocalTx({ ...data, customPartnerAPct: effPct }, Number(rowNumber)), createdBy: t.createdBy || ownerPh };
              }
              if (linkedPeerUpdate && t.rowNumber === linkedPeerUpdate.rowNumber) {
                return { ...t, ...makeLocalTx(linkedPeerUpdate.data, linkedPeerUpdate.rowNumber), attachmentUrl: t.attachmentUrl || '', createdBy: t.createdBy || ownerPh };
              }
              return t;
            });
            if (mirrorData) state.rawTransactions.push(makeLocalTx(mirrorData, nextMaxRow));
          } else if (mirrorData) {
            const pair = isOutflowSrc ? [mirrorData, { ...data, customPartnerAPct: effPct }] : [{ ...data, customPartnerAPct: effPct }, mirrorData];
            state.rawTransactions.push(makeLocalTx(pair[0], nextMaxRow));
            state.rawTransactions.push(makeLocalTx(pair[1], nextMaxRow + 1));
          } else {
            state.rawTransactions.push(makeLocalTx({ ...data, customPartnerAPct: effPct }, nextMaxRow));
          }
          state.transactions = Engine.enrichTransactions(state.rawTransactions, state.openingBalance);
          state.linkedMap = buildLinkedMap(state.transactions);
          state.analytics = Engine.computeAnalytics(state.transactions, state.employees);
          renderAllViews();
          switchView(state.previousView || 'dashboard');
          btn.disabled = false;
          btn.textContent = 'حفظ ومزامنة مع الشيت';
          if (syncBtn) syncBtn.classList.add('spinning');
          showToast(
            rowNumber
              ? (linkedPeerUpdate ? 'تم تعديل الحركتين المترابطتين، جارٍ المزامنة...' : 'تم التعديل، جارٍ المزامنة مع الشيت...')
              : 'تم الحفظ، جارٍ المزامنة مع الشيت...',
            'success'
          );
        }

        const runServerSync = async () => {
          let serverRes = null;
          if (rowNumber) {
            serverRes = await apiCall('updateTransaction', { rowNumber: Number(rowNumber), data });
            if (linkedPeerUpdate) {
              serverRes = await apiCall('updateTransaction', { rowNumber: linkedPeerUpdate.rowNumber, data: linkedPeerUpdate.data });
            }
            if (mirrorData) {
              serverRes = await apiCall('addTransaction', { data: mirrorData });
            }
          } else if (mirrorData) {
            const items = isOutflowSrc ? [mirrorData, data] : [data, mirrorData];
            if (isLiveMode()) {
              try {
                serverRes = await apiCall('addTransactions', { items });
              } catch (batchErr) {
                if (String(batchErr && batchErr.message).includes('أمر غير معروف')) {
                  await apiCall('addTransaction', { data: items[0] });
                  serverRes = await apiCall('addTransaction', { data: items[1] });
                } else {
                  throw batchErr;
                }
              }
            } else {
              await apiCall('addTransaction', { data: items[0] });
              serverRes = await apiCall('addTransaction', { data: items[1] });
            }
          } else {
            serverRes = await apiCall('addTransaction', { data });
          }
          return serverRes;
        };

        if (useOptimistic) {
          runServerSync()
            .then((serverRes) => applyServerStateOrSync(serverRes))
            .then(() => {
              showToast(
                rowNumber
                  ? (hasPartnerSource ? 'تم تعديل الحركة وإضافة قيد التسوية في الشيت' : 'تمت مزامنة التعديل في الشيت بنجاح')
                  : (hasPartnerSource ? 'تم تسجيل الحركة وتسوية الحساب في الشيت' : 'تمت مزامنة الحركة في الشيت بنجاح'),
                'success'
              );
            })
            .catch((err) => {
              if (prevRaw) {
                state.rawTransactions = prevRaw;
                state.transactions = Engine.enrichTransactions(state.rawTransactions, state.openingBalance);
                state.analytics = Engine.computeAnalytics(state.transactions, state.employees);
                renderAllViews();
              }
              showToast(err.message || 'تعذر المزامنة مع الشيت — تم التراجع', 'error');
            })
            .finally(() => {
              if (syncBtn) syncBtn.classList.remove('spinning');
            });
          return;
        }

        const serverRes = await runServerSync();
        switchView(state.previousView || 'dashboard');
        await applyServerStateOrSync(serverRes);
        showToast(
          rowNumber
            ? (hasPartnerSource ? 'تم تعديل الحركة وإضافة قيد التسوية في الشيت' : 'تم تعديل الحركة ومزامنتها في الشيت')
            : (hasPartnerSource ? 'تم تسجيل الحركة وتسوية الحساب تلقائياً في الشيت' : 'تمت إضافة الحركة ومزامنتها في الشيت'),
          'success'
        );
      } catch (err) {
        let msg = err.message || 'فشل الحفظ';
        if (msg.includes('DriveApp') || msg.includes('drive')) {
          msg = 'يجب تفعيل صلاحية Google Drive في Apps Script: افتح Apps Script واضغط Run مرة واحدة ثم وافق على الصلاحية.';
        }
        showTxError(msg);
      } finally {
        btn.disabled = false;
        btn.textContent = 'حفظ ومزامنة مع الشيت';
      }
    });

    // تفويض أحداث تعديل/حذف/معاينة مرفق/كشف موظف
    document.addEventListener('click', (e) => {
      const prevBtn = e.target.closest('[data-preview-urls]');
      if (prevBtn) { openAttachmentPreview(prevBtn.dataset.previewUrls, prevBtn.dataset.previewTitle); return; }

      const editBtn = e.target.closest('[data-edit-row]');
      if (editBtn) { openTxDialog('', editBtn.dataset.editRow); return; }

      const delBtn = e.target.closest('[data-delete-row]');
      if (delBtn) {
        const rowNum = Number(delBtn.dataset.deleteRow);
        const link = state.linkedMap && state.linkedMap[rowNum];
        state.pendingDeleteRows = link ? [rowNum, link.linkedRow] : [rowNum];
        state.pendingDeleteRow = rowNum;
        if (link) {
          $('#delete-dialog-msg').textContent = `هذه الحركة مرتبطة بحركة أخرى («${link.otherDesc}» — صف ${link.linkedRow}). سيتم حذف الحركتين المترابطتين معاً تلقائياً للحفاظ على دقة الحسابات. هل أنت متأكد؟`;
        } else {
          $('#delete-dialog-msg').textContent = `هل أنت متأكد من حذف الحركة في الصف رقم (${rowNum}) نهائياً من الشيت؟`;
        }
        $('#delete-dialog').showModal();
        return;
      }

      const editEmp = e.target.closest('[data-edit-emp]');
      if (editEmp) { openEmployeeForm(editEmp.dataset.editEmp); return; }

      const printEmp = e.target.closest('[data-print-emp]');
      if (printEmp) { exportEmployeeStatement(printEmp.dataset.printEmp, 'pdf'); return; }

      const waEmp = e.target.closest('[data-wa-emp]');
      if (waEmp) { exportEmployeeStatement(waEmp.dataset.waEmp, 'wa'); return; }

      const expPartnerB = e.target.closest('[data-export-partner-b]');
      if (expPartnerB) { exportPartnerStatement('B', expPartnerB.dataset.exportPartnerB); return; }
    });

    // تأكيد الحذف (حذف فوري بصرياً + حذف الحركتين المترابطتين معاً تلقائياً)
    $('#delete-dialog').addEventListener('close', async () => {
      const dialog = $('#delete-dialog');
      const val = dialog.returnValue;
      dialog.returnValue = '';
      const rowsToDelete = (Array.isArray(state.pendingDeleteRows) && state.pendingDeleteRows.length)
        ? [...new Set(state.pendingDeleteRows.map(Number).filter(Boolean))].sort((a, b) => b - a)
        : (state.pendingDeleteRow ? [Number(state.pendingDeleteRow)] : []);
      state.pendingDeleteRow = null;
      state.pendingDeleteRows = null;

      if (val === 'confirm' && rowsToDelete.length) {
        const prevRaw = state.rawTransactions.slice();
        const delSet = new Set(rowsToDelete);
        state.rawTransactions = state.rawTransactions.filter((t) => !delSet.has(Number(t.rowNumber)));
        state.transactions = Engine.enrichTransactions(state.rawTransactions, state.openingBalance);
        state.linkedMap = buildLinkedMap(state.transactions);
        state.analytics = Engine.computeAnalytics(state.transactions, state.employees);
        renderAllViews();
        const isPair = rowsToDelete.length > 1;
        showToast(isPair ? 'تم حذف الحركتين المترابطتين، جارٍ المزامنة...' : 'تم حذف الحركة، جارٍ المزامنة مع الشيت...', 'success');

        try {
          let res = null;
          if (isPair && isLiveMode()) {
            try {
              res = await apiCall('deleteTransactions', { rowNumbers: rowsToDelete });
            } catch (batchErr) {
              if (String(batchErr && batchErr.message).includes('أمر غير معروف')) {
                for (const r of rowsToDelete) {
                  res = await apiCall('deleteTransaction', { rowNumber: r });
                }
              } else {
                throw batchErr;
              }
            }
          } else {
            for (const r of rowsToDelete) {
              res = await apiCall('deleteTransaction', { rowNumber: r });
            }
          }
          await applyServerStateOrSync(res);
          showToast(isPair ? 'تم حذف الحركتين المترابطتين وتحديث الشيت بنجاح' : 'تم حذف الحركة وتحديث الشيت بنجاح', 'success');
        } catch (err) {
          state.rawTransactions = prevRaw;
          state.transactions = Engine.enrichTransactions(state.rawTransactions, state.openingBalance);
          state.linkedMap = buildLinkedMap(state.transactions);
          state.analytics = Engine.computeAnalytics(state.transactions, state.employees);
          renderAllViews();
          showToast(err.message || 'تعذر الحذف', 'error');
        }
      }
    });

    // فتح صفحة إضافة أو تعديل موظف (مع بقاء القائمة الجانبية)
    function openEmployeeForm(editName = '') {
      $('#employee-form').reset();
      const isEdit = Boolean(editName);
      const prof = (isEdit && state.employeeProfiles && state.employeeProfiles[editName]) || {};
      $('#edit-emp-old-name').value = editName;
      $('#emp-dialog-title').textContent = isEdit ? `تعديل بيانات الموظف: ${editName}` : 'إضافة موظف جديد';
      $('#btn-save-employee').textContent = isEdit ? 'حفظ التعديلات' : 'إضافة الموظف';
      $('#new-emp-name').value = editName || '';
      $('#new-emp-phone').value = prof.phone || '';
      $('#new-emp-title').value = prof.title || '';
      $('#new-emp-notes').value = prof.notes || '';
      const delBtn = $('#btn-delete-employee');
      if (delBtn) delBtn.hidden = !isEdit;
      state.previousView = 'employees';
      switchView('employee-form');
      $('#new-emp-name').focus();
    }

    $('#btn-add-employee').addEventListener('click', () => openEmployeeForm(''));

    $('#employee-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const oldName = ($('#edit-emp-old-name').value || '').trim();
      const profile = {
        name: ($('#new-emp-name').value || '').trim(),
        phone: normalizeDigits($('#new-emp-phone').value || ''),
        title: ($('#new-emp-title').value || '').trim(),
        notes: ($('#new-emp-notes').value || '').trim()
      };
      if (!profile.name) return;
      const btn = $('#btn-save-employee');
      btn.disabled = true;
      btn.textContent = 'جارٍ الحفظ...';
      try {
        let res;
        if (oldName) {
          res = await apiCall('updateEmployee', { oldName, profile });
        } else {
          res = await apiCall('addEmployee', { name: profile.name, profile });
        }
        switchView('employees');
        await applyServerStateOrSync(res);
        showToast(oldName ? `تم تحديث بيانات الموظف "${profile.name}" بنجاح` : `تمت إضافة الموظف "${profile.name}" بنجاح`, 'success');
      } catch (err) {
        showToast(err.message || 'تعذر حفظ بيانات الموظف', 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = oldName ? 'حفظ التعديلات' : 'إضافة الموظف';
      }
    });

    const delEmpBtn = $('#btn-delete-employee');
    if (delEmpBtn) {
      delEmpBtn.addEventListener('click', async () => {
        const oldName = ($('#edit-emp-old-name').value || '').trim();
        if (!oldName) return;
        if (!confirm(`هل تريد حذف الموظف "${oldName}" من القائمة؟ (لن تُحذف حركاته المالية السابقة)`)) return;
        try {
          const res = await apiCall('deleteEmployee', { name: oldName });
          switchView('employees');
          await applyServerStateOrSync(res);
          showToast(`تم حذف "${oldName}" من قائمة الموظفين`, 'success');
        } catch (err) {
          showToast(err.message || 'تعذر حذف الموظف', 'error');
        }
      });
    }

    // أزرار تصدير PDF وواتساب للشركاء
    const printA = $('#btn-print-partner-a');
    const waA = $('#btn-wa-partner-a');
    if (printA) printA.addEventListener('click', () => exportPartnerStatement('A', 'pdf'));
    if (waA) waA.addEventListener('click', () => exportPartnerStatement('A', 'wa'));

    // زر تحميل نسخة احتياطية Excel (CSV) من الإعدادات
    const exportCsvBtn = $('#btn-export-csv');
    if (exportCsvBtn) {
      exportCsvBtn.addEventListener('click', () => {
        if (!state.transactions || !state.transactions.length) {
          showToast('لا توجد حركات لتصديرها حالياً', 'error');
          return;
        }
        const canA = Boolean(state.permissions.canViewPartnerA);
        const canRep = Boolean(state.permissions.canViewReports);
        const headers = ['رقم الصف', 'التاريخ', 'البيان', 'الموظف', 'الشريك', 'نسبة ابوادم %', 'المبلغ', 'النوع', 'التوجيه'];
        if (canA) headers.push('نصيب ابوادم');
        if (canRep) {
          headers.push('نصيب ابواسلام', 'المتبقي لأبواسلام');
        }
        const csvCell = (val) => `"${String(val == null ? '' : val).replace(/"/g, '""')}"`;
        const rows = [headers.map(csvCell).join(',')];
        state.transactions.forEach((t) => {
          const pctA = Math.round((Number(t.partnerAPct) || 0) * 10000) / 100;
          const cols = [
            t.rowNumber,
            t.date,
            t.description,
            t.employee || '',
            partnerDisplayName(t.partner),
            pctA + '%',
            Number(t.amount || 0).toFixed(2),
            t.type,
            t.drCr
          ];
          if (canA) cols.push(Number(t.shareA || 0).toFixed(2));
          if (canRep) {
            cols.push(Number(t.shareB || 0).toFixed(2), Number(t.balanceB || 0).toFixed(2));
          }
          rows.push(cols.map(csvCell).join(','));
        });
        const now = new Date();
        const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        const blob = new Blob(['\uFEFF' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `نسخة_احتياطية_المحاسب_العقاري_${stamp}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast(`تم تحميل النسخة الاحتياطية (${state.transactions.length} حركة)`, 'success');
      });
    }
  }

  /* ===================== التثبيت كتطبيق (PWA Install) ===================== */
  let deferredInstallPrompt = null;

  function setupInstallApp() {
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    const buttons = $$('[data-install-app]');
    if (isStandalone) {
      buttons.forEach((b) => { b.hidden = true; });
      return;
    }

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      buttons.forEach((b) => { b.hidden = true; });
      showToast('تم تثبيت التطبيق على جهازك بنجاح', 'success');
    });

    buttons.forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (deferredInstallPrompt) {
          deferredInstallPrompt.prompt();
          const choice = await deferredInstallPrompt.userChoice;
          if (choice.outcome === 'accepted') {
            deferredInstallPrompt = null;
          }
        } else {
          $('#install-dialog').showModal();
        }
      });
    });
  }

  /* ===================== الوضع الليلي والنهاري ===================== */
  const THEME_KEY = 'bs_theme_v1';
  const SUN_SVG = '<svg class="ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';
  const MOON_SVG = '<svg class="ico" viewBox="0 0 24 24"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(THEME_KEY, theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#0B0F19' : '#FFFFFF');
    const isDark = theme === 'dark';
    $$('[data-toggle-theme]').forEach((btn) => {
      const label = btn.querySelector('.theme-label');
      const svg = btn.querySelector('svg');
      if (svg) svg.outerHTML = isDark ? SUN_SVG : MOON_SVG;
      if (label) label.textContent = isDark ? 'الوضع النهاري' : 'الوضع الليلي';
    });
    if (window.Chart) {
      window.Chart.defaults.font.family = "'Cairo', sans-serif";
      window.Chart.defaults.color = isDark ? '#CBD5E1' : '#334155';
      window.Chart.defaults.borderColor = isDark ? '#1F2937' : '#E2E8F0';
      if (state.activeView === 'reports' && state.permissions.canViewReports && state.analytics) {
        renderReports();
      }
    }
  }

  function setupThemeToggle() {
    const current = document.documentElement.dataset.theme || localStorage.getItem(THEME_KEY) || 'light';
    applyTheme(current);
    $$('[data-toggle-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        applyTheme(next);
      });
    });
  }

  /* ===================== التشغيل الأولي ===================== */
  async function init() {
    bindEvents();
    setupInstallApp();
    setupThemeToggle();

    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      let swRefreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (swRefreshing) return;
        swRefreshing = true;
        window.location.reload();
      });
      navigator.serviceWorker.register('./sw.js').then((reg) => {
        reg.update().catch(() => {});
      }).catch(() => {});
    }

    if (state.phone && state.password) {
      $('#login-screen').hidden = true;
      $('#app-shell').hidden = false;
      const hadCache = hydrateFromCache();
      try {
        await syncData(true);
        return;
      } catch (err) {
        if (!String(err && err.message).includes('غير صحيحة')) {
          return; // لا تخرج المستخدم أبداً إلا إذا كانت بيانات الدخول غير صحيحة فعلاً
        }
        localStorage.removeItem(STORAGE_KEYS.SESSION_AUTH);
        localStorage.removeItem(STORAGE_KEYS.CACHED_DATA);
        state.phone = '';
        state.password = '';
      }
    }
    $('#login-screen').hidden = false;
    $('#app-shell').hidden = true;
  }

  document.addEventListener('DOMContentLoaded', init);
})();
