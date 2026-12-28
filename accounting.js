/**
 * محرك الحسابات المطابق 100% لمعادلات شيت «البحر الازرق العقارية»
 */
window.AccountingEngine = (() => {
  const INFLOW_TYPES = ['إيرادات', 'عمولات', 'إيداع شركاء', 'تسديد سلفة'];
  const OUTFLOW_TYPES = ['مصاريف', 'اعلانات', 'مسحوبات', 'سلف', 'تسديد مستحقات', 'عمولات موظفين'];
  const SETTLEMENT_TYPES = ['مبالغ تحت التسوية', 'تحت التسوية'];
  const ALL_TYPES = [...INFLOW_TYPES, ...OUTFLOW_TYPES, ...SETTLEMENT_TYPES];

  const TYPE_COLORS = {
    'عمولات': { bg: '#DCFCE7', text: '#166534', border: '#86EFAC' },
    'إيرادات': { bg: '#D1FAE5', text: '#065F46', border: '#6EE7B7' },
    'إيداع شركاء': { bg: '#E0F2FE', text: '#075985', border: '#7DD3FC' },
    'تسديد سلفة': { bg: '#CCFBF1', text: '#115E59', border: '#5EEAD4' },
    'مصاريف': { bg: '#FEE2E2', text: '#991B1B', border: '#FCA5A5' },
    'اعلانات': { bg: '#FFEDD5', text: '#9A3412', border: '#FDBA74' },
    'عمولات موظفين': { bg: '#FEF3C7', text: '#92400E', border: '#FCD34D' },
    'مسحوبات': { bg: '#F3E8FF', text: '#6B21A8', border: '#D8B4FE' },
    'سلف': { bg: '#FCE7F3', text: '#9D174D', border: '#F9A8D4' },
    'تسديد مستحقات': { bg: '#E2E8F0', text: '#334155', border: '#CBD5E1' },
    'مبالغ تحت التسوية': { bg: '#F1F5F9', text: '#475569', border: '#CBD5E1' },
    'تحت التسوية': { bg: '#F1F5F9', text: '#475569', border: '#CBD5E1' }
  };

  function getDefaultPartnerAPct(partner) {
    if (partner === 'أ') return 1;
    if (partner === 'ب') return 0;
    return 0.25; // كلاهما أو غير محدد (25% ابوادم / 75% ابواسلام)
  }

  function getDrCr(type) {
    if (INFLOW_TYPES.includes(type)) return 'مدين';
    if (OUTFLOW_TYPES.includes(type)) return 'دائن';
    return '';
  }

  function round2(n) {
    return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  }

  function formatMoney(n) {
    const val = Number(n) || 0;
    return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function formatNow() {
    const d = new Date();
    const pad = (x) => String(x).padStart(2, '0');
    return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  /**
   * إعادة احتساب الأرصدة التراكمية (الصندوق، نصيب أ، نصيب ب، المتبقي لأبواسلام، المتبقي لأبوادم)
   * مطابقة تماماً لمعادلات الأعمدة E, H, I, J, K, L في الشيت
   */
  function enrichTransactions(rawList, opening = { cashbox: 0, partnerB: 0, partnerA: 0 }) {
    let runningCashbox = Number(opening.cashbox) || 0;
    let runningPartnerB = Number(opening.partnerB) || 0;
    let runningPartnerA = Number(opening.partnerA) || 0;

    return rawList.map((tx) => {
      const amount = Number(tx.amount) || 0;
      const partner = tx.partner || 'كلاهما';
      const pctA = typeof tx.partnerAPct === 'number' && !isNaN(tx.partnerAPct)
        ? tx.partnerAPct
        : getDefaultPartnerAPct(partner);
      const drCr = tx.drCr || getDrCr(tx.type);
      const expectedDrCr = getDrCr(tx.type);
      const hasDrCrMismatch = Boolean(expectedDrCr && drCr && drCr !== expectedDrCr);

      // معادلة العمود I (الصندوق) — بدقة كاملة مطابقة لـ Google Sheets
      if (INFLOW_TYPES.includes(tx.type)) {
        runningCashbox += amount;
      } else if (OUTFLOW_TYPES.includes(tx.type)) {
        runningCashbox -= amount;
      }

      // معادلتا العمودين J و K — بدون تقريب صفّي لتطابق SUMPRODUCT في Google Sheets
      const shareA = amount * pctA;
      const shareB = amount * (1 - pctA);

      // معادلة العمود L (المتبقي لأبواسلام) ونفس المنطق لأبوادم
      const deltaForShare = (share) => {
        if (tx.type === 'إيرادات' || tx.type === 'عمولات' || tx.type === 'إيداع شركاء' || tx.type === 'تسديد سلفة') {
          return share;
        }
        if (tx.type === 'مصاريف' || tx.type === 'اعلانات' || tx.type === 'عمولات موظفين' ||
            tx.type === 'مسحوبات' || tx.type === 'سلف' || tx.type === 'تسديد مستحقات') {
          return -share;
        }
        return 0;
      };

      runningPartnerB += deltaForShare(shareB);
      runningPartnerA += deltaForShare(shareA);

      return {
        ...tx,
        amount,
        partner,
        partnerAPct: pctA,
        drCr,
        hasDrCrMismatch,
        cashbox: round2(runningCashbox),
        shareA,
        shareB,
        balanceB: round2(runningPartnerB),
        balanceA: round2(runningPartnerA)
      };
    });
  }

  /**
   * حساب جميع الملخصات المطابقة لورقة «ملخص الحسابات والتحليلات» وورقة «حساب الشريك أ»
   */
  function computeAnalytics(enriched, extraEmployees = []) {
    const emptyPartner = () => ({
      collections: 0, // عمولات + إيرادات
      expenses: 0,    // مصاريف + عمولات موظفين + اعلانات
      netProfit: 0,
      deposits: 0,    // إيداع شركاء
      withdrawals: 0, // مسحوبات
      loansOut: 0,    // سلف
      loansRepaid: 0, // تسديد سلفة
      duesPaid: 0,    // تسديد مستحقات
      remaining: 0
    });

    const partnerA = emptyPartner();
    const partnerB = emptyPartner();

    let totalInflow = 0;
    let totalOutflow = 0;
    const byType = {};
    ALL_TYPES.forEach((t) => { byType[t] = 0; });

    const empMap = new Map();
    const ensureEmp = (name) => {
      if (!name) return null;
      if (!empMap.has(name)) {
        empMap.set(name, {
          name,
          commissionsCollected: 0,
          commissionsPaid: 0,
          expensesRecorded: 0,
          totalOut: 0,
          netContribution: 0,
          loansTaken: 0,
          loansRepaid: 0,
          loansRemaining: 0,
          loanStatus: 'لا توجد سلف'
        });
      }
      return empMap.get(name);
    };

    extraEmployees.forEach((n) => ensureEmp(n));

    const accumulatePartner = (target, share, type) => {
      if (type === 'عمولات' || type === 'إيرادات') target.collections += share;
      else if (type === 'مصاريف' || type === 'عمولات موظفين' || type === 'اعلانات') target.expenses += share;
      else if (type === 'إيداع شركاء') target.deposits += share;
      else if (type === 'مسحوبات') target.withdrawals += share;
      else if (type === 'سلف') target.loansOut += share;
      else if (type === 'تسديد سلفة') target.loansRepaid += share;
      else if (type === 'تسديد مستحقات') target.duesPaid += share;
    };

    enriched.forEach((tx) => {
      const amt = tx.amount;
      byType[tx.type] = round2((byType[tx.type] || 0) + amt);

      if (tx.drCr === 'مدين') totalInflow += amt;
      else if (tx.drCr === 'دائن') totalOutflow += amt;

      accumulatePartner(partnerA, tx.shareA, tx.type);
      accumulatePartner(partnerB, tx.shareB, tx.type);

      if (tx.employee) {
        const emp = ensureEmp(tx.employee);
        if (tx.type === 'عمولات') emp.commissionsCollected += amt;
        else if (tx.type === 'عمولات موظفين') emp.commissionsPaid += amt;
        else if (tx.type === 'مصاريف' || tx.type === 'اعلانات') emp.expensesRecorded += amt;
        else if (tx.type === 'سلف') emp.loansTaken += amt;
        else if (tx.type === 'تسديد سلفة') emp.loansRepaid += amt;
      }
    });

    const finalizePartner = (p) => {
      p.collections = round2(p.collections);
      p.expenses = round2(p.expenses);
      p.netProfit = round2(p.collections - p.expenses);
      p.deposits = round2(p.deposits);
      p.withdrawals = round2(p.withdrawals);
      p.loansOut = round2(p.loansOut);
      p.loansRepaid = round2(p.loansRepaid);
      p.duesPaid = round2(p.duesPaid);
      p.remaining = round2(p.netProfit + p.deposits - p.withdrawals - p.loansOut + p.loansRepaid - p.duesPaid);
      return p;
    };

    finalizePartner(partnerA);
    finalizePartner(partnerB);

    const totalPartners = {
      collections: round2(partnerA.collections + partnerB.collections),
      expenses: round2(partnerA.expenses + partnerB.expenses),
      netProfit: round2(partnerA.netProfit + partnerB.netProfit),
      deposits: round2(partnerA.deposits + partnerB.deposits),
      withdrawals: round2(partnerA.withdrawals + partnerB.withdrawals),
      loansOut: round2(partnerA.loansOut + partnerB.loansOut),
      loansRepaid: round2(partnerA.loansRepaid + partnerB.loansRepaid),
      duesPaid: round2(partnerA.duesPaid + partnerB.duesPaid),
      remaining: round2(partnerA.remaining + partnerB.remaining)
    };

    const employees = Array.from(empMap.values()).map((e) => {
      e.commissionsCollected = round2(e.commissionsCollected);
      e.commissionsPaid = round2(e.commissionsPaid);
      e.expensesRecorded = round2(e.expensesRecorded);
      e.totalOut = round2(e.commissionsPaid + e.expensesRecorded);
      e.netContribution = round2(e.commissionsCollected - e.totalOut);
      e.loansTaken = round2(e.loansTaken);
      e.loansRepaid = round2(e.loansRepaid);
      e.loansRemaining = round2(e.loansTaken - e.loansRepaid);
      e.loanStatus = e.loansTaken === 0
        ? 'لا توجد سلف'
        : (e.loansRemaining <= 0 ? 'تم السداد بالكامل' : 'متبقي عليه سلف');
      return e;
    }).sort((a, b) => b.commissionsCollected - a.commissionsCollected);

    const currentCashbox = enriched.length ? enriched[enriched.length - 1].cashbox : 0;
    const currentPartnerB = enriched.length ? enriched[enriched.length - 1].balanceB : 0;
    const currentPartnerA = enriched.length ? enriched[enriched.length - 1].balanceA : 0;

    return {
      cashbox: currentCashbox,
      totalInflow: round2(totalInflow),
      totalOutflow: round2(totalOutflow),
      partnerA,
      partnerB,
      totalPartners,
      currentPartnerA,
      currentPartnerB,
      byType,
      employees,
      totalLoansRemaining: round2(employees.reduce((s, e) => s + e.loansRemaining, 0))
    };
  }

  /**
   * بناء نص كشف حساب جاهز للمشاركة عبر واتساب
   */
  function buildWhatsAppStatement(title, summaryLines, transactions) {
    const lines = [
      `*المحاسب العقاري*`,
      `📋 *${title}*`,
      `🗓️ تاريخ الكشف: ${formatNow()}`,
      `━━━━━━━━━━━━━━━`,
      ...summaryLines,
      `━━━━━━━━━━━━━━━`,
      `آخر ${Math.min(transactions.length, 15)} حركات:`
    ];
    transactions.slice(-15).reverse().forEach((tx, idx) => {
      lines.push(`${idx + 1}. [${tx.date}] ${tx.type} — ${tx.description}: *${formatMoney(tx.amount)}*`);
    });
    return lines.join('\n');
  }

  function registerCustomTypes(customTypes) {
    if (!Array.isArray(customTypes)) return;
    customTypes.forEach((item) => {
      const name = String((item && item.name) || '').trim();
      const dir = (item && item.direction) === 'inflow' ? 'inflow' : 'outflow';
      if (!name) return;
      if (dir === 'inflow' && !INFLOW_TYPES.includes(name)) INFLOW_TYPES.push(name);
      if (dir === 'outflow' && !OUTFLOW_TYPES.includes(name)) OUTFLOW_TYPES.push(name);
      if (!ALL_TYPES.includes(name)) ALL_TYPES.push(name);
    });
  }

  return {
    INFLOW_TYPES,
    OUTFLOW_TYPES,
    SETTLEMENT_TYPES,
    ALL_TYPES,
    TYPE_COLORS,
    registerCustomTypes,
    getDefaultPartnerAPct,
    getDrCr,
    round2,
    formatMoney,
    formatNow,
    enrichTransactions,
    computeAnalytics,
    buildWhatsAppStatement
  };
})();
