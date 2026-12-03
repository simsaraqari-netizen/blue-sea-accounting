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

  // رموز الدخول الافتراضية (يمكن تغييرها من إعدادات المدير داخل التطبيق)
  DEFAULT_PINS: {
    admin: '65814909',  // المدير / الشريك أ (ابوادم) — صلاحية كاملة + كشف الشريك أ
    partner_b: '2222',  // الشريك ب (ابوبسام) — عرض التقارير والإضافة والتعديل
    staff: '0000'       // الموظف / مدخل البيانات — تسجيل الحركات وعرض السجل فقط
  }
};

/**
 * نقطة الدخول لطلبات GET (فحص الاتصال فقط)
 */
function doGet(e) {
  return jsonResponse({
    ok: true,
    service: 'البحر الأزرق العقارية API',
    version: '1.0.0',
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
    const pin = String(body.pin || '').trim();

    // التحقق من الصلاحية عبر الـ PIN
    const role = resolveRole(pin);
    if (!role) {
      return jsonResponse({ ok: false, error: 'رمز الدخول (PIN) غير صحيح', code: 'UNAUTHORIZED' });
    }

    switch (action) {
      case 'auth':
        return jsonResponse({
          ok: true,
          role: role,
          permissions: getPermissions(role),
          roleLabel: getRoleLabel(role)
        });

      case 'getAll':
        return jsonResponse(handleGetAll(role));

      case 'addTransaction':
        return jsonResponse(handleAddTransaction(body.data, role));

      case 'updateTransaction':
        if (role === 'staff') {
          return jsonResponse({ ok: false, error: 'ليس لديك صلاحية تعديل الحركات السابقة' });
        }
        return jsonResponse(handleUpdateTransaction(body.rowNumber, body.data, role));

      case 'deleteTransaction':
        if (role !== 'admin') {
          return jsonResponse({ ok: false, error: 'حذف الحركات متاح للمدير فقط' });
        }
        return jsonResponse(handleDeleteTransaction(body.rowNumber));

      case 'addEmployee':
        if (role === 'staff') {
          return jsonResponse({ ok: false, error: 'إضافة موظف جديد متاحة للمدير أو الشريك فقط' });
        }
        return jsonResponse(handleAddEmployee(body.name));

      case 'updatePins':
        if (role !== 'admin') {
          return jsonResponse({ ok: false, error: 'تغيير رموز الدخول متاح للمدير فقط' });
        }
        return jsonResponse(handleUpdatePins(body.pins));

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
 * الصلاحيات ورموز الدخول (Script Properties)
 * ============================================================================ */

function getPins() {
  const props = PropertiesService.getScriptProperties();
  return {
    admin: props.getProperty('PIN_ADMIN') || CONFIG.DEFAULT_PINS.admin,
    partner_b: props.getProperty('PIN_PARTNER_B') || CONFIG.DEFAULT_PINS.partner_b,
    staff: props.getProperty('PIN_STAFF') || CONFIG.DEFAULT_PINS.staff
  };
}

function resolveRole(pin) {
  if (!pin) return null;
  const pins = getPins();
  if (pin === pins.admin) return 'admin';
  if (pin === pins.partner_b) return 'partner_b';
  if (pin === pins.staff) return 'staff';
  return null;
}

function getRoleLabel(role) {
  if (role === 'admin') return 'المدير (الشريك أ - ابوادم)';
  if (role === 'partner_b') return 'الشريك ب (ابوبسام)';
  return 'موظف / مدخل بيانات';
}

function getPermissions(role) {
  return {
    canAdd: true,
    canEdit: role === 'admin' || role === 'partner_b',
    canDelete: role === 'admin',
    canViewReports: role === 'admin' || role === 'partner_b',
    canViewPartnerA: role === 'admin',
    canManageSettings: role === 'admin'
  };
}

function handleUpdatePins(newPins) {
  if (!newPins || typeof newPins !== 'object') {
    return { ok: false, error: 'بيانات رموز الدخول غير صالحة' };
  }
  const props = PropertiesService.getScriptProperties();
  const current = getPins();
  const admin = String(newPins.admin || current.admin).trim();
  const partner_b = String(newPins.partner_b || current.partner_b).trim();
  const staff = String(newPins.staff || current.staff).trim();

  if (admin.length < 4 || partner_b.length < 4 || staff.length < 4) {
    return { ok: false, error: 'يجب أن يكون كل رمز مكوناً من 4 أرقام أو أحرف على الأقل' };
  }
  if (admin === partner_b || admin === staff || partner_b === staff) {
    return { ok: false, error: 'يجب أن تكون رموز الصلاحيات الثلاثة مختلفة عن بعضها' };
  }

  props.setProperty('PIN_ADMIN', admin);
  props.setProperty('PIN_PARTNER_B', partner_b);
  props.setProperty('PIN_STAFF', staff);
  return { ok: true, message: 'تم تحديث رموز الدخول بنجاح' };
}

/* ============================================================================
 * قراءة جميع البيانات من الشيت
 * ============================================================================ */

function handleGetAll(role) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(CONFIG.MAIN_SHEET);
  if (!sheet) {
    return { ok: false, error: 'لم يتم العثور على الورقة: ' + CONFIG.MAIN_SHEET };
  }

  const lastRow = sheet.getLastRow();
  const openingRowValues = sheet.getRange(3, 1, 1, 12).getValues()[0];
  const openingCashbox = Number(openingRowValues[8]) || 0;
  const openingPartnerB = Number(openingRowValues[11]) || 0;

  const transactions = [];
  const employeesSet = {};

  // إضافة الموظفين المحفوظين يدوياً في الخصائص
  const savedEmps = getSavedEmployees();
  savedEmps.forEach(function(n) { if (n) employeesSet[n] = true; });

  if (lastRow >= CONFIG.DATA_START_ROW) {
    const numRows = lastRow - CONFIG.DATA_START_ROW + 1;
    const values = sheet.getRange(CONFIG.DATA_START_ROW, 1, numRows, 12).getValues();
    const displayValues = sheet.getRange(CONFIG.DATA_START_ROW, 1, numRows, 12).getDisplayValues();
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
        cashbox: cashbox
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
    roleLabel: getRoleLabel(role),
    permissions: getPermissions(role),
    openingBalance: {
      cashbox: openingCashbox,
      partnerB: openingPartnerB
    },
    employees: employees,
    transactionTypes: [].concat(CONFIG.INFLOW_TYPES, CONFIG.OUTFLOW_TYPES, CONFIG.SETTLEMENT_TYPES),
    inflowTypes: CONFIG.INFLOW_TYPES,
    outflowTypes: CONFIG.OUTFLOW_TYPES,
    transactions: transactions
  };
}

/* ============================================================================
 * إضافة حركة جديدة (مع الحفاظ الكامل على معادلات الشيت)
 * ============================================================================ */

function handleAddTransaction(data, role) {
  const validationError = validateTransactionData(data);
  if (validationError) return { ok: false, error: validationError };

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(CONFIG.MAIN_SHEET);
    const targetRow = findFirstEmptyRow(sheet);

    writeTransactionToRow(sheet, targetRow, data);
    SpreadsheetApp.flush();

    return {
      ok: true,
      rowNumber: targetRow,
      message: 'تم تسجيل الحركة في الشيت بنجاح (صف ' + targetRow + ')'
    };
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================================
 * تعديل حركة موجودة
 * ============================================================================ */

function handleUpdateTransaction(rowNumber, data, role) {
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
    writeTransactionToRow(sheet, row, data);
    SpreadsheetApp.flush();

    return {
      ok: true,
      rowNumber: row,
      message: 'تم تعديل الحركة في الشيت بنجاح'
    };
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================================
 * حذف حركة مع إصلاح المعادلات التراكمية (منع خطأ #REF!)
 * ============================================================================ */

function handleDeleteTransaction(rowNumber) {
  const row = Number(rowNumber);
  if (!row || row < CONFIG.DATA_START_ROW) {
    return { ok: false, error: 'رقم الصف غير صالح للحذف' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(CONFIG.MAIN_SHEET);
    const lastRow = sheet.getLastRow();
    if (row > lastRow) {
      return { ok: false, error: 'الصف غير موجود في الشيت' };
    }

    sheet.deleteRow(row);

    // إعادة بناء معادلات ARRAYFORMULA إذا تم حذف الصف 4
    if (row === CONFIG.DATA_START_ROW) {
      sheet.getRange('J4').setFormula('=ARRAYFORMULA(IF(A4:A="", "", F4:F * E4:E))');
      sheet.getRange('K4').setFormula('=ARRAYFORMULA(IF(A4:A="", "", F4:F * (1 - E4:E)))');
    }

    // إصلاح معادلة الصندوق (I) والمتبقي لابوبسام (L) في الصف الذي حلّ مكان المحذوف
    const repairRow = row;
    if (repairRow <= sheet.getMaxRows()) {
      ensureRowFormulas(sheet, repairRow, false);
    }

    SpreadsheetApp.flush();
    return {
      ok: true,
      message: 'تم حذف الحركة وتحديث الأرصدة التراكمية بنجاح'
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

function handleAddEmployee(name) {
  const clean = String(name || '').trim();
  if (!clean) return { ok: false, error: 'يرجى إدخال اسم الموظف' };
  const list = getSavedEmployees();
  if (list.indexOf(clean) === -1) {
    list.push(clean);
    PropertiesService.getScriptProperties().setProperty('CUSTOM_EMPLOYEES', JSON.stringify(list));
  }
  return { ok: true, name: clean, message: 'تمت إضافة الموظف بنجاح' };
}

/* ============================================================================
 * دوال مساعدة لكتابة الصفوف والحفاظ على المعادلات
 * ============================================================================ */

function validateTransactionData(data) {
  if (!data || typeof data !== 'object') return 'بيانات الحركة مفقودة';
  if (!String(data.description || '').trim()) return 'يرجى إدخال البيان';
  const amount = Number(data.amount);
  if (isNaN(amount) || amount <= 0) return 'يرجى إدخال مبلغ صحيح أكبر من صفر';
  const allTypes = [].concat(CONFIG.INFLOW_TYPES, CONFIG.OUTFLOW_TYPES, CONFIG.SETTLEMENT_TYPES);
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

  // العمود E (نسبة الشريك أ): إذا خصص المستخدم نسبة يدوية نكتبها كرقم، وإلا نضع المعادلة التلقائية
  const defaultPct = partner === 'أ' ? 1 : (partner === 'ب' ? 0 : 0.5);
  const hasCustomPct = data.customPartnerAPct !== undefined &&
                       data.customPartnerAPct !== null &&
                       data.customPartnerAPct !== '' &&
                       Math.abs(Number(data.customPartnerAPct) - defaultPct) > 0.0001;

  if (hasCustomPct) {
    const pctNum = Number(data.customPartnerAPct);
    const cellE = sheet.getRange(row, 5);
    cellE.setValue(pctNum);
    cellE.setNumberFormat('0%');
  } else {
    sheet.getRange(row, 5).setFormula(
      '=IF(A' + row + '="","", IF(D' + row + '="كلاهما", 50%, IF(D' + row + '="أ", 100%, IF(D' + row + '="ب", 0%, 50%))))'
    );
  }

  // ضمان وجود معادلات H, I, L في هذا الصف
  ensureRowFormulas(sheet, row, false);
}

function ensureRowFormulas(sheet, row, overwriteE) {
  if (overwriteE) {
    sheet.getRange(row, 5).setFormula(
      '=IF(A' + row + '="","", IF(D' + row + '="كلاهما", 50%, IF(D' + row + '="أ", 100%, IF(D' + row + '="ب", 0%, 50%))))'
    );
  }
  sheet.getRange(row, 8).setFormula(
    '=IF(A' + row + '="","", IF(OR(G' + row + '="إيرادات", G' + row + '="عمولات", G' + row + '="إيداع شركاء", G' + row + '="تسديد سلفة"), "مدين", IF(OR(G' + row + '="مصاريف", G' + row + '="اعلانات", G' + row + '="مسحوبات", G' + row + '="سلف", G' + row + '="تسديد مستحقات", G' + row + '="عمولات موظفين"), "دائن", "")))'
  );
  sheet.getRange(row, 9).setFormula(
    '=IF(A' + row + '="","", I' + (row - 1) + ' + IF(OR(G' + row + '="إيرادات", G' + row + '="عمولات", G' + row + '="إيداع شركاء", G' + row + '="تسديد سلفة"), F' + row + ', IF(OR(G' + row + '="مصاريف", G' + row + '="اعلانات", G' + row + '="مسحوبات", G' + row + '="سلف", G' + row + '="تسديد مستحقات", G' + row + '="عمولات موظفين"), -F' + row + ', 0)))'
  );
  sheet.getRange(row, 12).setFormula(
    '=IF(A' + row + '="","", L' + (row - 1) + ' + IF(OR(G' + row + '="إيرادات", G' + row + '="عمولات"), K' + row + ', 0) - IF(OR(G' + row + '="مصاريف", G' + row + '="اعلانات", G' + row + '="عمولات موظفين"), K' + row + ', 0) + IF(OR(G' + row + '="إيداع شركاء", G' + row + '="تسديد سلفة"), K' + row + ', 0) - IF(OR(G' + row + '="مسحوبات", G' + row + '="سلف", G' + row + '="تسديد مستحقات"), K' + row + ', 0))'
  );
}

/**
 * ختم زمني تلقائي عند الإدخال المباشر داخل Google Sheets (لا يتعارض مع التطبيق)
 */
function onEdit(e) {
  try {
    if (!e || !e.range) return;
    const sheet = e.range.getSheet();
    if (sheet.getName() !== CONFIG.MAIN_SHEET) return;
    const row = e.range.getRow();
    const col = e.range.getColumn();
    if (row >= CONFIG.DATA_START_ROW && col >= 2 && col <= 7) {
      const dateCell = sheet.getRange(row, 1);
      if (!String(dateCell.getDisplayValue()).trim()) {
        dateCell.setValue(formatDateNow());
      }
    }
  } catch (err) {
    // تجاهل أي خطأ صامت في onEdit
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
  if (isNaN(num)) return 0.5;
  return num > 1 ? num / 100 : num;
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
