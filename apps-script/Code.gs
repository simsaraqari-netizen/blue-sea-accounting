/**
 * ============================================================================
 * البحر الأزرق العقارية — Google Apps Script Web App API
 * مزامنة ثنائية الاتجاه (Two-Way Sync) بين تطبيق الهاتف وملف Google Sheets
 * ============================================================================
 *
 * طريقة التفعيل:
 * 1. افتح ملف Google Sheet الخاص بـ "البحر الازرق العقارية"
 * 2. من القائمة العلوية اختر: الإضافات (Extensions) > Apps Script
 * 3. انسخ هذا الكود بالكامل والصقه في ملف Code.gs (واحفظ Ctrl+S / Cmd+S)
 * 4. اضغط: نشر (Deploy) > نشر جديد (New deployment)
 * 5. النوع: تطبيق ويب (Web app)
 *    - التنفيذ باسم (Execute as): أنا (Me)
 *    - من لديه صلاحية الوصول (Who has access): أي شخص (Anyone)
 * 6. اضغط نشر (Deploy) وانسخ رابط Web App URL ثم الصقه في إعدادات التطبيق.
 *
 * ملاحظة أمان:
 * كلمات المرور (PIN) الافتراضية أدناه يمكن تغييرها مباشرة من داخل التطبيق
 * (من حساب المدير) وتُحفظ بأمان داخل Script Properties.
 */

const CONFIG = {
  MAIN_SHEET: 'التقرير المطور الاخير',
  SUMMARY_SHEET: 'ملخص الحسابات والتحليلات',
  PARTNER_A_SHEET: 'حساب الشريك أ',
  DATA_START_ROW: 4,
  TIMEZONE: 'Asia/Kuwait', // يمكنك تغييره إلى Asia/Riyadh أو Africa/Cairo حسب توقيتك

  // أنواع المعاملات المطابقة تماماً للتحقق من البيانات في الشيت
  INFLOW_TYPES: ['إيرادات', 'عمولات', 'إيداع شركاء', 'تسديد سلفة'],
  OUTFLOW_TYPES: ['مصاريف', 'اعلانات', 'مسحوبات', 'سلف', 'تسديد مستحقات', 'عمولات موظفين'],
  SETTLEMENT_TYPES: ['مبالغ تحت التسوية', 'تحت التسوية'],

  // حسابات الدخول الافتراضية (رقم الهاتف + كلمة المرور — قابلة للتعديل من إعدادات المدير داخل التطبيق)
  DEFAULT_USERS: [
    { phone: '65814909', password: '65814909', name: 'ابوادم (مدير النظام)', role: 'super_admin' },
    { phone: '65548099', password: '65548099', name: 'ابواسلام', role: 'partner_b' },
    { phone: '00000000', password: '0000', name: 'موظف إدخال', role: 'staff' }
  ]
};

/**
 * نقطة الدخول لطلبات GET (فحص الاتصال فقط)
 */
function doGet(e) {
  return jsonResponse({
    ok: true,
    service: 'البحر الأزرق العقارية API',
    version: '2.0.0',
    message: 'الربط يعمل بنجاح. استخدم التطبيق للوصول للبيانات.'
  });
}

/**
 * نقطة الدخول لطلبات POST (تستقبل JSON كنص text/plain لتجنب مشاكل CORS)
 */
function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const body = JSON.parse(raw);
    const action = body.action || '';
    const phone = normalizeDigits(body.phone || '');
    const password = normalizeDigits(body.password || '');

    // التحقق من الصلاحية عبر رقم الهاتف وكلمة المرور
    const user = authenticateUser(phone, password);
    if (!user) {
      return jsonResponse({ ok: false, error: 'رقم الهاتف أو كلمة المرور غير صحيحة', code: 'UNAUTHORIZED' });
    }
    const role = user.role;

    switch (action) {
      case 'auth':
        return jsonResponse({
          ok: true,
          role: role,
          userName: user.name,
          phone: user.phone,
          permissions: getPermissions(role),
          roleLabel: user.name || getRoleLabel(role)
        });

      case 'getAll':
        return jsonResponse(handleGetAll(user));

      case 'addTransaction':
        return jsonResponse(handleAddTransaction(body.data, user));

      case 'addTransactions':
        return jsonResponse(handleAddTransactions(body.items, user));

      case 'updateTransaction':
        if (role === 'staff') {
          return jsonResponse({ ok: false, error: 'ليس لديك صلاحية تعديل الحركات السابقة' });
        }
        return jsonResponse(handleUpdateTransaction(body.rowNumber, body.data, user));

      case 'deleteTransaction':
        if (role !== 'super_admin' && role !== 'admin') {
          return jsonResponse({ ok: false, error: 'حذف الحركات متاح للمدير فقط' });
        }
        return jsonResponse(handleDeleteTransaction(body.rowNumber, user));

      case 'deleteTransactions':
        if (role !== 'super_admin' && role !== 'admin') {
          return jsonResponse({ ok: false, error: 'حذف الحركات متاح للمدير فقط' });
        }
        return jsonResponse(handleDeleteTransactions(body.rowNumbers, user));

      case 'addEmployee':
        if (role === 'staff') {
          return jsonResponse({ ok: false, error: 'إضافة موظف جديد متاحة للمدير أو الشريك فقط' });
        }
        return jsonResponse(handleAddEmployee(body.name, body.profile, user));

      case 'updateEmployee':
        if (role !== 'super_admin' && role !== 'admin') {
          return jsonResponse({ ok: false, error: 'تعديل بيانات الموظفين متاح للمدير فقط' });
        }
        return jsonResponse(handleUpdateEmployee(body.oldName, body.profile, user));

      case 'deleteEmployee':
        if (role !== 'super_admin' && role !== 'admin') {
          return jsonResponse({ ok: false, error: 'حذف الموظفين متاح للمدير فقط' });
        }
        return jsonResponse(handleDeleteEmployee(body.name, user));

      case 'saveCustomCatalog':
        if (role === 'staff') {
          return jsonResponse({ ok: false, error: 'تعديل التصنيفات متاح للمدير أو الشريك فقط' });
        }
        return jsonResponse(handleSaveCustomCatalog(body.catalog));

      case 'getUsers':
        if (role !== 'super_admin' && role !== 'admin') {
          return jsonResponse({ ok: false, error: 'إدارة المستخدمين متاحة للمدير فقط' });
        }
        return jsonResponse({ ok: true, users: getUsers().map(function(u) { return { phone: u.phone, name: u.name, role: u.role }; }) });

      case 'saveUser':
        if (role !== 'super_admin' && role !== 'admin') {
          return jsonResponse({ ok: false, error: 'إدارة المستخدمين متاحة للمدير فقط' });
        }
        if (body.user && body.user.role === 'super_admin' && role !== 'super_admin') {
          return jsonResponse({ ok: false, error: 'منح صلاحية مدير النظام متاح لمدير النظام فقط' });
        }
        return jsonResponse(handleSaveUser(body.user));

      case 'deleteUser':
        if (role !== 'super_admin' && role !== 'admin') {
          return jsonResponse({ ok: false, error: 'إدارة المستخدمين متاحة للمدير فقط' });
        }
        return jsonResponse(handleDeleteUser(body.targetPhone, user.phone));

      default:
        return jsonResponse({ ok: false, error: 'أمر غير معروف: ' + action });
    }
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: 'حدث خطأ في الخادم: ' + (err && err.message ? err.message : String(err))
    });
  }
}

/* ============================================================================
 * الصلاحيات وحسابات الدخول (Script Properties)
 * ============================================================================ */

function normalizeDigits(str) {
  return String(str || '')
    .replace(/[٠-٩]/g, function(d) { return String(d.charCodeAt(0) - 1632); })
    .replace(/[۰-۹]/g, function(d) { return String(d.charCodeAt(0) - 1776); })
    .replace(/[\s\-()+\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .trim();
}

function getUsers() {
  const raw = PropertiesService.getScriptProperties().getProperty('USERS_JSON');
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch (e) {}
  }
  return CONFIG.DEFAULT_USERS.slice();
}

function authenticateUser(phone, password) {
  if (!phone || !password) return null;
  const users = getUsers();
  for (let i = 0; i < users.length; i++) {
    if (normalizeDigits(users[i].phone) === phone && normalizeDigits(users[i].password) === password) {
      return users[i];
    }
  }
  return null;
}

function getRoleLabel(role) {
  if (role === 'super_admin') return 'مدير النظام (الصلاحية العليا)';
  if (role === 'admin') return 'مدير';
  if (role === 'partner_b') return 'ابواسلام';
  return 'موظف إدخال';
}

function getPermissions(role) {
  const isSuper = role === 'super_admin';
  const isAdmin = isSuper || role === 'admin';
  return {
    canAdd: true,
    canEdit: isAdmin,
    canEditOwn: isAdmin || role === 'partner_b',
    canDelete: isAdmin,
    canViewReports: isAdmin || role === 'partner_b',
    canViewPartnerA: isAdmin,
    canViewCashbox: isSuper,
    canManageSettings: isAdmin
  };
}

function handleSaveUser(u) {
  if (!u || typeof u !== 'object') return { ok: false, error: 'بيانات المستخدم غير صالحة' };
  const phone = normalizeDigits(u.phone);
  const password = normalizeDigits(u.password);
  const name = String(u.name || '').trim();
  const role = String(u.role || 'staff').trim();

  if (phone.length < 4) return { ok: false, error: 'رقم الهاتف غير صالح' };
  if (['super_admin', 'admin', 'partner_b', 'staff'].indexOf(role) === -1) return { ok: false, error: 'الصلاحية غير معروفة' };

  const users = getUsers();
  let updated = false;
  for (let i = 0; i < users.length; i++) {
    if (normalizeDigits(users[i].phone) === phone) {
      const nextPass = password.length >= 4 ? password : users[i].password;
      users[i] = { phone: phone, password: nextPass, name: name || users[i].name, role: role };
      updated = true;
      break;
    }
  }
  if (!updated) {
    if (password.length < 4) return { ok: false, error: 'كلمة المرور يجب أن تكون 4 أحرف/أرقام على الأقل' };
    users.push({ phone: phone, password: password, name: name || getRoleLabel(role), role: role });
  }
  PropertiesService.getScriptProperties().setProperty('USERS_JSON', JSON.stringify(users));
  return { ok: true, message: updated ? 'تم تحديث بيانات المستخدم بنجاح' : 'تمت إضافة المستخدم بنجاح' };
}

function handleDeleteUser(targetPhone, currentPhone) {
  const clean = normalizeDigits(targetPhone);
  if (!clean) return { ok: false, error: 'رقم الهاتف غير صالح' };
  if (clean === normalizeDigits(currentPhone)) {
    return { ok: false, error: 'لا يمكنك حذف حسابك النشط حالياً' };
  }
  const users = getUsers().filter(function(u) { return normalizeDigits(u.phone) !== clean; });
  if (!users.some(function(u) { return u.role === 'super_admin' || u.role === 'admin'; })) {
    return { ok: false, error: 'يجب الإبقاء على حساب مدير واحد على الأقل' };
  }
  PropertiesService.getScriptProperties().setProperty('USERS_JSON', JSON.stringify(users));
  return { ok: true, message: 'تم حذف المستخدم بنجاح' };
}

/* ============================================================================
 * قراءة جميع البيانات من الشيت
 * ============================================================================ */

function handleGetAll(user) {
  const role = user.role;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(CONFIG.MAIN_SHEET);
  if (!sheet) {
    return { ok: false, error: 'لم يتم العثور على الورقة: ' + CONFIG.MAIN_SHEET };
  }

  const maxSheetRow = sheet.getLastRow();
  const openingRowValues = sheet.getRange(3, 1, 1, 12).getValues()[0];
  const openingCashbox = Number(openingRowValues[8]) || 0;
  const openingPartnerB = Number(openingRowValues[11]) || 0;

  const transactions = [];
  const employeesSet = {};

  // إضافة الموظفين المحفوظين يدوياً في الخصائص
  const savedEmps = getSavedEmployees();
  savedEmps.forEach(function(n) { if (n) employeesSet[n] = true; });

  // تحديد آخر صف فعلي يحتوي على بيانات (بدلاً من قراءة 994 صفاً فارغاً فيها معادلات)
  let actualLastRow = CONFIG.DATA_START_ROW - 1;
  if (maxSheetRow >= CONFIG.DATA_START_ROW) {
    const checkCount = maxSheetRow - CONFIG.DATA_START_ROW + 1;
    const colAB = sheet.getRange(CONFIG.DATA_START_ROW, 1, checkCount, 2).getDisplayValues();
    for (let i = colAB.length - 1; i >= 0; i--) {
      if (colAB[i][0].trim() || colAB[i][1].trim()) {
        actualLastRow = CONFIG.DATA_START_ROW + i;
        break;
      }
    }
  }

  if (actualLastRow >= CONFIG.DATA_START_ROW) {
    const numRows = actualLastRow - CONFIG.DATA_START_ROW + 1;
    const values = sheet.getRange(CONFIG.DATA_START_ROW, 1, numRows, 14).getValues();
    const displayValues = sheet.getRange(CONFIG.DATA_START_ROW, 1, numRows, 14).getDisplayValues();
    const formulas = sheet.getRange(CONFIG.DATA_START_ROW, 5, numRows, 1).getFormulas(); // العمود E للتحقق من النسبة اليدوية

    for (let i = 0; i < numRows; i++) {
      const row = values[i];
      const disp = displayValues[i];
      const dateStr = String(disp[0] || '').trim();
      const desc = String(row[1] || '').trim();
      const amount = parseAmount(row[5]);
      const txType = String(row[6] || '').trim();

      // تجاهل الصفوف الفارغة تماماً
      if (!dateStr && !desc && !amount && !txType) continue;

      const employee = String(row[2] || '').trim();
      if (employee) employeesSet[employee] = true;

      const partner = String(row[3] || '').trim();
      const partnerAPct = typeof row[4] === 'number' ? row[4] : parsePercent(disp[4]);
      const isCustomPct = !formulas[i][0]; // إذا لم توجد معادلة في E فهي نسبة مخصصة يدوياً

      const drCr = String(row[7] || '').trim();
      const cashbox = Number(row[8]) || 0;
      const shareA = Number(row[9]) || 0;
      const shareB = Number(row[10]) || 0;
      const balanceB = Number(row[11]) || 0;
      const attachmentUrl = String(row[12] || '').trim();
      const createdBy = normalizeDigits(row[13] || '');

      const tx = {
        rowNumber: CONFIG.DATA_START_ROW + i,
        date: dateStr,
        description: desc,
        employee: employee,
        partner: partner,
        partnerAPct: partnerAPct,
        isCustomPct: isCustomPct,
        amount: amount,
        type: txType,
        drCr: drCr,
        cashbox: cashbox,
        attachmentUrl: attachmentUrl,
        createdBy: createdBy
      };

      // إخفاء حصص وأرصدة الشركاء عن دور الموظف العادي
      if (role !== 'staff') {
        tx.shareA = shareA;
        tx.shareB = shareB;
        tx.balanceB = balanceB;
      }

      transactions.push(tx);
    }
  }

  const employees = Object.keys(employeesSet).sort();

  return {
    ok: true,
    spreadsheetTitle: ss.getName(),
    syncedAt: formatDateNow(),
    role: role,
    roleLabel: user.name || getRoleLabel(role),
    permissions: getPermissions(role),
    openingBalance: {
      cashbox: openingCashbox,
      partnerB: openingPartnerB
    },
    employees: employees,
    employeeProfiles: getEmployeeProfiles(),
    customCatalog: getCustomCatalog(),
    transactionTypes: [].concat(getAllInflowTypes(), getAllOutflowTypes(), CONFIG.SETTLEMENT_TYPES),
    inflowTypes: getAllInflowTypes(),
    outflowTypes: getAllOutflowTypes(),
    transactions: transactions
  };
}

/* ============================================================================
 * إضافة حركة جديدة (مع الحفاظ الكامل على معادلات الشيت)
 * ============================================================================ */

function handleAddTransaction(data, user) {
  return handleAddTransactions([data], user);
}

function handleAddTransactions(items, user) {
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, error: 'بيانات الحركة مفقودة' };
  }
  for (let i = 0; i < items.length; i++) {
    const validationError = validateTransactionData(items[i]);
    if (validationError) return { ok: false, error: validationError };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(CONFIG.MAIN_SHEET);
    let targetRow = findFirstEmptyRow(sheet);
    const ownerPhone = normalizeDigits(user && user.phone);
    if (!String(sheet.getRange(1, 14).getDisplayValue()).trim()) {
      sheet.getRange(1, 14).setValue('أضيف بواسطة');
    }

    const rowNumbers = [];
    for (let i = 0; i < items.length; i++) {
      writeTransactionToRow(sheet, targetRow, items[i]);
      const ownerCell = sheet.getRange(targetRow, 14);
      try { ownerCell.setNumberFormat('@'); } catch (e) {}
      ownerCell.setValue(ownerPhone);
      rowNumbers.push(targetRow);
      targetRow++;
    }
    SpreadsheetApp.flush();

    return {
      ok: true,
      rowNumber: rowNumbers[rowNumbers.length - 1],
      rowNumbers: rowNumbers,
      state: handleGetAll(user),
      message: 'تم تسجيل الحركة في الشيت بنجاح'
    };
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================================
 * تعديل حركة موجودة
 * ============================================================================ */

function handleUpdateTransaction(rowNumber, data, user) {
  const row = Number(rowNumber);
  if (!row || row < CONFIG.DATA_START_ROW) {
    return { ok: false, error: 'رقم الصف غير صالح للتعديل' };
  }
  const validationError = validateTransactionData(data);
  if (validationError) return { ok: false, error: validationError };

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(CONFIG.MAIN_SHEET);
    const role = user ? user.role : '';
    if (role === 'partner_b') {
      const ownerPhone = normalizeDigits(sheet.getRange(row, 14).getDisplayValue());
      if (!ownerPhone || ownerPhone !== normalizeDigits(user.phone)) {
        return { ok: false, error: 'يمكنك تعديل الحركات التي أضفتها فقط' };
      }
    }
    writeTransactionToRow(sheet, row, data);
    SpreadsheetApp.flush();

    return {
      ok: true,
      rowNumber: row,
      state: handleGetAll(user),
      message: 'تم تعديل الحركة في الشيت بنجاح'
    };
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================================
 * حذف حركة مع إصلاح المعادلات التراكمية (منع خطأ #REF!)
 * ============================================================================ */

function handleDeleteTransaction(rowNumber, user) {
  return handleDeleteTransactions([rowNumber], user);
}

function handleDeleteTransactions(rowNumbers, user) {
  if (!Array.isArray(rowNumbers) || rowNumbers.length === 0) {
    return { ok: false, error: 'رقم الصف غير صالح للحذف' };
  }
  // ترتيب تنازلي لحذف الصف الأكبر أولاً حتى لا تتغير أرقام الصفوف الأصغر
  const rows = rowNumbers
    .map(function(n) { return Number(n); })
    .filter(function(n) { return n >= CONFIG.DATA_START_ROW; })
    .sort(function(a, b) { return b - a; });

  if (rows.length === 0) {
    return { ok: false, error: 'رقم الصف غير صالح للحذف' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(CONFIG.MAIN_SHEET);
    let lowestDeleted = Infinity;

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (i > 0 && r === rows[i - 1]) continue;
      if (r <= sheet.getLastRow()) {
        sheet.deleteRow(r);
        if (r < lowestDeleted) lowestDeleted = r;
      }
    }

    if (lowestDeleted === CONFIG.DATA_START_ROW) {
      sheet.getRange('J4').setFormula('=ARRAYFORMULA(IF(A4:A="", "", F4:F * E4:E))');
      sheet.getRange('K4').setFormula('=ARRAYFORMULA(IF(A4:A="", "", F4:F * (1 - E4:E)))');
    }

    if (lowestDeleted !== Infinity && lowestDeleted <= sheet.getMaxRows()) {
      ensureRowFormulas(sheet, lowestDeleted, false, true);
    }

    SpreadsheetApp.flush();
    return {
      ok: true,
      state: user ? handleGetAll(user) : undefined,
      message: rows.length > 1 ? 'تم حذف الحركتين المترابطتين وتحديث الأرصدة بنجاح' : 'تم حذف الحركة وتحديث الأرصدة التراكمية بنجاح'
    };
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================================
 * إدارة الموظفين
 * ============================================================================ */

function getSavedEmployees() {
  const raw = PropertiesService.getScriptProperties().getProperty('CUSTOM_EMPLOYEES');
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

function getEmployeeProfiles() {
  const raw = PropertiesService.getScriptProperties().getProperty('EMPLOYEE_PROFILES');
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? obj : {};
  } catch (e) {
    return {};
  }
}

function saveEmployeeProfiles(profiles) {
  PropertiesService.getScriptProperties().setProperty('EMPLOYEE_PROFILES', JSON.stringify(profiles || {}));
}

function handleAddEmployee(name, profile, user) {
  const clean = String((profile && profile.name) || name || '').trim();
  if (!clean) return { ok: false, error: 'يرجى إدخال اسم الموظف' };
  const list = getSavedEmployees();
  if (list.indexOf(clean) === -1) {
    list.push(clean);
    PropertiesService.getScriptProperties().setProperty('CUSTOM_EMPLOYEES', JSON.stringify(list));
  }
  if (profile && typeof profile === 'object') {
    const profiles = getEmployeeProfiles();
    profiles[clean] = {
      name: clean,
      phone: normalizeDigits(profile.phone || ''),
      title: String(profile.title || '').trim(),
      notes: String(profile.notes || '').trim()
    };
    saveEmployeeProfiles(profiles);
  }
  return { ok: true, name: clean, state: user ? handleGetAll(user) : undefined, message: 'تمت إضافة الموظف بنجاح' };
}

function handleUpdateEmployee(oldName, profile, user) {
  const oldClean = String(oldName || '').trim();
  const newName = String((profile && profile.name) || '').trim();
  if (!oldClean) return { ok: false, error: 'اسم الموظف القديم مفقود' };
  if (!newName) return { ok: false, error: 'يرجى إدخال اسم الموظف' };

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    // 1. تحديث قائمة الموظفين المحفوظة
    let list = getSavedEmployees();
    list = list.map(function(n) { return n === oldClean ? newName : n; });
    if (list.indexOf(newName) === -1) list.push(newName);
    PropertiesService.getScriptProperties().setProperty('CUSTOM_EMPLOYEES', JSON.stringify(list));

    // 2. تحديث ملف بيانات الموظف (الهاتف، الوظيفة، الملاحظات)
    const profiles = getEmployeeProfiles();
    if (oldClean !== newName && profiles[oldClean]) {
      delete profiles[oldClean];
    }
    profiles[newName] = {
      name: newName,
      phone: normalizeDigits((profile && profile.phone) || ''),
      title: String((profile && profile.title) || '').trim(),
      notes: String((profile && profile.notes) || '').trim()
    };
    saveEmployeeProfiles(profiles);

    // 3. إذا تغيّر الاسم، نحدّث جميع الحركات السابقة في عمود الموظف (C) داخل الشيت
    if (oldClean !== newName) {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      const sheet = ss.getSheetByName(CONFIG.MAIN_SHEET);
      if (sheet) {
        const lastRow = sheet.getLastRow();
        if (lastRow >= CONFIG.DATA_START_ROW) {
          const numRows = lastRow - CONFIG.DATA_START_ROW + 1;
          const rangeC = sheet.getRange(CONFIG.DATA_START_ROW, 3, numRows, 1);
          const vals = rangeC.getValues();
          let changed = false;
          for (let i = 0; i < vals.length; i++) {
            if (String(vals[i][0] || '').trim() === oldClean) {
              vals[i][0] = newName;
              changed = true;
            }
          }
          if (changed) {
            rangeC.setValues(vals);
            SpreadsheetApp.flush();
          }
        }
      }
    }

    return {
      ok: true,
      name: newName,
      state: user ? handleGetAll(user) : undefined,
      message: 'تم تحديث بيانات الموظف بنجاح'
    };
  } finally {
    lock.releaseLock();
  }
}

function handleDeleteEmployee(name, user) {
  const clean = String(name || '').trim();
  if (!clean) return { ok: false, error: 'اسم الموظف غير صالح' };
  const list = getSavedEmployees().filter(function(n) { return n !== clean; });
  PropertiesService.getScriptProperties().setProperty('CUSTOM_EMPLOYEES', JSON.stringify(list));
  const profiles = getEmployeeProfiles();
  if (profiles[clean]) {
    delete profiles[clean];
    saveEmployeeProfiles(profiles);
  }
  return {
    ok: true,
    state: user ? handleGetAll(user) : undefined,
    message: 'تم حذف الموظف من القائمة بنجاح'
  };
}

/* ============================================================================
 * دوال مساعدة لكتابة الصفوف والحفاظ على المعادلات
 * ============================================================================ */

function getCustomCatalog() {
  const raw = PropertiesService.getScriptProperties().getProperty('CUSTOM_CATALOG_JSON');
  if (!raw) return { types: [], details: {} };
  try {
    const parsed = JSON.parse(raw);
    return {
      types: Array.isArray(parsed.types) ? parsed.types : [],
      details: parsed.details && typeof parsed.details === 'object' ? parsed.details : {}
    };
  } catch (e) {
    return { types: [], details: {} };
  }
}

function handleSaveCustomCatalog(catalog) {
  if (!catalog || typeof catalog !== 'object') return { ok: false, error: 'بيانات غير صالحة' };
  const cleanTypes = [];
  const seenT = {};
  (Array.isArray(catalog.types) ? catalog.types : []).forEach(function(item) {
    const name = String((item && item.name) || '').trim();
    const direction = item && item.direction === 'inflow' ? 'inflow' : 'outflow';
    if (name && !seenT[name]) {
      seenT[name] = true;
      cleanTypes.push({ name: name, direction: direction });
    }
  });
  const cleanDetails = {};
  if (catalog.details && typeof catalog.details === 'object') {
    Object.keys(catalog.details).forEach(function(k) {
      const arr = Array.isArray(catalog.details[k]) ? catalog.details[k] : [];
      const uniq = [];
      arr.forEach(function(v) {
        const s = String(v || '').trim();
        if (s && uniq.indexOf(s) === -1) uniq.push(s);
      });
      if (uniq.length) cleanDetails[k] = uniq;
    });
  }
  const merged = { types: cleanTypes, details: cleanDetails };
  PropertiesService.getScriptProperties().setProperty('CUSTOM_CATALOG_JSON', JSON.stringify(merged));
  return { ok: true, customCatalog: merged, message: 'تم حفظ التصنيفات بنجاح' };
}

function getAllInflowTypes() {
  const list = CONFIG.INFLOW_TYPES.slice();
  getCustomCatalog().types.forEach(function(t) {
    if (t.direction === 'inflow' && list.indexOf(t.name) === -1) list.push(t.name);
  });
  return list;
}

function getAllOutflowTypes() {
  const list = CONFIG.OUTFLOW_TYPES.slice();
  getCustomCatalog().types.forEach(function(t) {
    if (t.direction === 'outflow' && list.indexOf(t.name) === -1) list.push(t.name);
  });
  return list;
}

function validateTransactionData(data) {
  if (!data || typeof data !== 'object') return 'بيانات الحركة مفقودة';
  if (!String(data.description || '').trim()) return 'يرجى إدخال البيان';
  const amount = Number(data.amount);
  if (isNaN(amount) || amount <= 0) return 'يرجى إدخال مبلغ صحيح أكبر من صفر';
  const allTypes = [].concat(getAllInflowTypes(), getAllOutflowTypes(), CONFIG.SETTLEMENT_TYPES);
  if (allTypes.indexOf(data.type) === -1) return 'نوع المعاملة غير معتمد في الشيت';
  if (['أ', 'ب', 'كلاهما'].indexOf(data.partner) === -1) return 'يرجى اختيار الشريك (أ / ب / كلاهما)';
  return null;
}

function findFirstEmptyRow(sheet) {
  const maxRows = sheet.getMaxRows();
  const checkRows = Math.min(maxRows - CONFIG.DATA_START_ROW + 1, 990);
  const colsAB = sheet.getRange(CONFIG.DATA_START_ROW, 1, checkRows, 2).getDisplayValues();
  for (let i = 0; i < colsAB.length; i++) {
    if (!colsAB[i][0].trim() && !colsAB[i][1].trim()) {
      return CONFIG.DATA_START_ROW + i;
    }
  }
  return CONFIG.DATA_START_ROW + colsAB.length;
}

function writeTransactionToRow(sheet, row, data) {
  const dateStr = String(data.date || '').trim() || formatDateNow();
  const desc = String(data.description || '').trim();
  const employee = String(data.employee || '').trim();
  const partner = String(data.partner || 'كلاهما').trim();
  const amount = Number(data.amount);
  const txType = String(data.type || '').trim();

  // كتابة الأعمدة المدخلة A, B, C, D
  sheet.getRange(row, 1, 1, 4).setValues([[dateStr, desc, employee, partner]]);
  // كتابة المبلغ ونوع المعاملة F, G
  sheet.getRange(row, 6, 1, 2).setValues([[amount, txType]]);

  // العمود E (نسبة الشريك أ): إذا خصص المستخدم نسبة يدوية نكتبها كرقم، وإلا نضع المعادلة التلقائية (25% ابوادم / 75% ابواسلام)
  const defaultPct = partner === 'أ' ? 1 : (partner === 'ب' ? 0 : 0.25);
  const hasCustomPct = data.customPartnerAPct !== undefined &&
                       data.customPartnerAPct !== null &&
                       data.customPartnerAPct !== '' &&
                       Math.abs(Number(data.customPartnerAPct) - defaultPct) > 0.0001;

  if (hasCustomPct) {
    const pctNum = Number(data.customPartnerAPct);
    const cellE = sheet.getRange(row, 5);
    cellE.setValue(pctNum);
    try { cellE.setNumberFormat('0.##%'); } catch (e) {}
  } else {
    sheet.getRange(row, 5).setFormula(
      '=IF(A' + row + '="","", IF(D' + row + '="كلاهما", 25%, IF(D' + row + '="أ", 100%, IF(D' + row + '="ب", 0%, 25%))))'
    );
  }

  // ضمان وجود معادلات H, I, L في هذا الصف (مع دعم أنواع المعاملات المخصصة)
  const isCustomType = CONFIG.INFLOW_TYPES.indexOf(txType) === -1 &&
                       CONFIG.OUTFLOW_TYPES.indexOf(txType) === -1 &&
                       CONFIG.SETTLEMENT_TYPES.indexOf(txType) === -1;
  ensureRowFormulas(sheet, row, false, isCustomType);

  // حفظ المرفقات (حتى 10 صور أو ملفات PDF) في Google Drive ووضع روابطها في العمود M (13) مفصولة بسطر جديد
  const hasNewArr = Array.isArray(data.attachments) && data.attachments.length > 0;
  const hasKeptArr = Array.isArray(data.keptAttachmentUrls);
  if (hasNewArr || hasKeptArr) {
    if (!String(sheet.getRange(1, 13).getDisplayValue()).trim()) {
      sheet.getRange(1, 13).setValue('المرفق');
    }
    const finalUrls = hasKeptArr ? data.keptAttachmentUrls.filter(Boolean) : [];
    if (hasNewArr) {
      const limit = Math.max(0, 10 - finalUrls.length);
      for (let idx = 0; idx < Math.min(data.attachments.length, limit); idx++) {
        const att = data.attachments[idx];
        if (att && att.base64) {
          finalUrls.push(saveAttachmentToDrive(att, row, desc));
        }
      }
    }
    if (finalUrls.length > 0) {
      sheet.getRange(row, 13).setValue(finalUrls.join('\n'));
    } else {
      sheet.getRange(row, 13).clearContent();
    }
  } else if (data.attachment && data.attachment.base64) {
    if (!String(sheet.getRange(1, 13).getDisplayValue()).trim()) {
      sheet.getRange(1, 13).setValue('المرفق');
    }
    const fileUrl = saveAttachmentToDrive(data.attachment, row, desc);
    sheet.getRange(row, 13).setValue(fileUrl);
  } else if (data.removeAttachment) {
    sheet.getRange(row, 13).clearContent();
  }
}

function saveAttachmentToDrive(attachment, row, desc) {
  const folderName = 'مرفقات المحاسب العقاري';
  const folders = DriveApp.getFoldersByName(folderName);
  const folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(folderName);

  const bytes = Utilities.base64Decode(attachment.base64);
  const mimeType = attachment.mimeType || 'application/octet-stream';
  const safeName = String(attachment.name || ('attachment_' + row)).replace(/[\\/:*?"<>|]/g, '_');
  const fileName = 'row' + row + '_' + Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd_HHmm') + '_' + safeName;
  const blob = Utilities.newBlob(bytes, mimeType, fileName);
  const file = folder.createFile(blob);
  file.setDescription(desc || '');
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return file.getUrl();
}

function ensureRowFormulas(sheet, row, overwriteE, forceRepair) {
  if (overwriteE) {
    sheet.getRange(row, 5).setFormula(
      '=IF(A' + row + '="","", IF(D' + row + '="كلاهما", 25%, IF(D' + row + '="أ", 100%, IF(D' + row + '="ب", 0%, 25%))))'
    );
  }
  // تسريع: لا نعيد كتابة معادلات H, I, L إذا كانت موجودة مسبقاً في الصف (إلا عند إصلاح صف بعد الحذف)
  if (!forceRepair) {
    const existing = sheet.getRange(row, 8, 1, 5).getFormulas()[0];
    if (existing[0] && existing[1] && existing[4]) return;
  }
  const inOr = getAllInflowTypes().map(function(t) { return 'G' + row + '="' + t.replace(/"/g, '') + '"'; }).join(', ');
  const outOr = getAllOutflowTypes().map(function(t) { return 'G' + row + '="' + t.replace(/"/g, '') + '"'; }).join(', ');
  const inMainOr = getAllInflowTypes().filter(function(t) { return t !== 'إيداع شركاء' && t !== 'تسديد سلفة'; }).map(function(t) { return 'G' + row + '="' + t.replace(/"/g, '') + '"'; }).join(', ');
  const outMainOr = getAllOutflowTypes().filter(function(t) { return t !== 'مسحوبات' && t !== 'سلف' && t !== 'تسديد مستحقات'; }).map(function(t) { return 'G' + row + '="' + t.replace(/"/g, '') + '"'; }).join(', ');
  sheet.getRange(row, 8).setFormula(
    '=IF(A' + row + '="","", IF(OR(' + inOr + '), "مدين", IF(OR(' + outOr + '), "دائن", "")))'
  );
  sheet.getRange(row, 9).setFormula(
    '=IF(A' + row + '="","", I' + (row - 1) + ' + IF(OR(' + inOr + '), F' + row + ', IF(OR(' + outOr + '), -F' + row + ', 0)))'
  );
  sheet.getRange(row, 12).setFormula(
    '=IF(A' + row + '="","", L' + (row - 1) + ' + IF(OR(' + inMainOr + '), K' + row + ', 0) - IF(OR(' + outMainOr + '), K' + row + ', 0) + IF(OR(G' + row + '="إيداع شركاء", G' + row + '="تسديد سلفة"), K' + row + ', 0) - IF(OR(G' + row + '="مسحوبات", G' + row + '="سلف", G' + row + '="تسديد مستحقات"), K' + row + ', 0))'
  );
}

/**
 * كود onEdit الأصلي الخاص بالشيت (محفوظ بالكامل بدون تغيير)
 * - تحويل الأرقام العربية إلى إنجليزية تلقائياً
 * - الختم الزمني التلقائي في العمود A وإزالته عند تفريغ الصف
 * - التوزيع الذكي للعمولات والمصروفات وعكس إشارة السلف
 */
function onEdit(e) {
  var sheet = e.source.getActiveSheet();
  var range = e.range;
  var value = e.value;
  var row = range.getRow();
  var col = range.getColumn();

  if (row < 3) return;

  // 1. تحويل الأرقام العربية إلى إنجليزية تلقائياً عند الكتابة
  if (value && typeof value === 'string') {
    var arabicNumbers = [/٠/g, /١/g, /٢/g, /٣/g, /٤/g, /٥/g, /٦/g, /٧/g, /٨/g, /٩/g];
    var convertedValue = value;
    for (var i = 0; i < 10; i++) {
      convertedValue = convertedValue.replace(arabicNumbers[i], i);
    }
    if (convertedValue !== value) {
      if (!isNaN(convertedValue)) {
        range.setValue(Number(convertedValue));
        value = convertedValue;
      } else {
        range.setValue(convertedValue);
        value = convertedValue;
      }
    }
  }

  // 2. إدارة التاريخ والوقت تلقائياً (إضافة أو حذف)
  if (col > 1) {
    var timestampCell = sheet.getRange(row, 1);
    var lastColumn = sheet.getLastColumn();
    var isRowEmpty = true;

    if (lastColumn > 1) {
      var rowValues = sheet.getRange(row, 2, 1, lastColumn - 1).getValues()[0];
      for (var j = 0; j < rowValues.length; j++) {
        if (rowValues[j] !== '') {
          isRowEmpty = false;
          break;
        }
      }
    }

    if (isRowEmpty) {
      timestampCell.clearContent();
    } else if (timestampCell.getValue() === '') {
      var today = new Date();
      var dd = String(today.getDate()).padStart(2, '0');
      var mm = String(today.getMonth() + 1).padStart(2, '0');
      var yyyy = today.getFullYear();
      var hh = String(today.getHours()).padStart(2, '0');
      var min = String(today.getMinutes()).padStart(2, '0');
      var formattedDate = dd + '-' + mm + '-' + yyyy + ' ' + hh + ':' + min;

      try { timestampCell.setNumberFormat('@'); } catch (e) {}
      timestampCell.setValue(formattedDate);
    }
  }

  // 3. التوزيع الذكي للعمولات والمصروفات (خاص بشيت "التقرير النهائي")
  if (sheet.getName() === 'Copy of Copy of Copy of التقرير النهائي') {
    if (col === 3 || col === 4 || col === 8) {
      var commCell = sheet.getRange(row, 3);
      var expCell = sheet.getRange(row, 8);
      var empCell = sheet.getRange(row, 4);
      var distCell = sheet.getRange(row, 5);

      var comm = parseFloat(commCell.getValue()) || 0;
      var exp = parseFloat(expCell.getValue()) || 0;
      var emps = empCell.getValue().toString();

      if ((comm === 0 && exp === 0) || !emps) {
        distCell.clearContent();
        return;
      }

      var empList = emps.split(',').map(function(item) { return item.trim(); }).filter(function(item) { return item.length > 0; });
      var count = empList.length;

      if (count === 0) {
        distCell.clearContent();
        return;
      }

      var resultText = [];

      if (comm > 0) {
        var splitComm = (comm / count).toFixed(2);
        var percentComm = (100 / count).toFixed(0);
        for (var k = 0; k < count; k++) {
          resultText.push('🟢 ' + empList[k] + ': +' + splitComm + ' دينار (' + percentComm + '%)');
        }
      }

      if (exp > 0) {
        var splitExp = (exp / count).toFixed(2);
        var percentExp = (100 / count).toFixed(0);
        for (var m = 0; m < count; m++) {
          resultText.push('🔴 ' + empList[m] + ': -' + splitExp + ' دينار (' + percentExp + '%)');
        }
      }

      distCell.setValue(resultText.join('\n'));
    }
  }

  // 4. عكس إشارة السلف وتسديد المستحقات في المسحوبات
  if (sheet.getName() === 'التقرير') {
    if (col === 5 || col === 9) {
      var targetCell = sheet.getRange(row, 6);
      if (value && !isNaN(value)) {
        targetCell.setValue(-Number(value));
      } else if (value === '' || value === undefined) {
        targetCell.clearContent();
      }
    }
  }
}

function formatDateNow() {
  return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'dd-MM-yyyy HH:mm');
}

function parseAmount(val) {
  if (typeof val === 'number') return val;
  const cleaned = String(val || '0').replace(/,/g, '').trim();
  const num = parseFloat(cleaned);
  return isNaN(num) ? 0 : num;
}

function parsePercent(str) {
  const cleaned = String(str || '0').replace('%', '').trim();
  const num = parseFloat(cleaned);
  if (isNaN(num)) return 0.25;
  return num > 1 ? num / 100 : num;
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
