/**
 * بيانات تجريبية للمعاينة الفورية قبل ربط رابط Google Apps Script
 * (تُحفظ التعديلات محلياً في المتصفح أثناء وضع المعاينة، وتتحول للمزامنة اللحظية فور إدخال رابط الربط)
 */
window.DEMO_DATA = {
  spreadsheetTitle: 'البحر الازرق العقارية (معاينة تجريبية)',
  employees: [
    'ابوصابر', 'ابوحفني', 'مروة', 'مصطفي', 'ابوبدر',
    'ابوسارة', 'ابوخالد', 'ابوسالم', 'ابوسمير', 'ام صقر', 'ابوعمر', 'ابونور'
  ],
  openingBalance: { cashbox: 0, partnerB: 0, partnerA: 0 },
  transactions: [
    { rowNumber: 4, date: '12-07-2026 23:41', description: 'عمولة تأجير شقة - السالمية', employee: 'ابوصابر', partner: 'كلاهما', partnerAPct: 0.5, isCustomPct: false, amount: 450, type: 'عمولات' },
    { rowNumber: 5, date: '13-07-2026 11:20', description: 'عمولة عقد تجاري', employee: 'ابوحفني', partner: 'كلاهما', partnerAPct: 0.5, isCustomPct: false, amount: 1200, type: 'عمولات' },
    { rowNumber: 6, date: '13-07-2026 14:15', description: 'صرف عمولة الموظف 50%', employee: 'ابوحفني', partner: 'كلاهما', partnerAPct: 0.5, isCustomPct: false, amount: 600, type: 'عمولات موظفين' },
    { rowNumber: 7, date: '14-07-2026 10:05', description: 'حملة إعلانات ممولة إنستغرام', employee: 'ابوبدر', partner: 'كلاهما', partnerAPct: 0.5, isCustomPct: false, amount: 85, type: 'اعلانات' },
    { rowNumber: 8, date: '15-07-2026 16:30', description: 'إيداع رأسمال تشغيلي', employee: '', partner: 'ب', partnerAPct: 0, isCustomPct: false, amount: 500, type: 'إيداع شركاء' },
    { rowNumber: 9, date: '16-07-2026 12:00', description: 'سلفة شخصية', employee: 'ابوسارة', partner: 'كلاهما', partnerAPct: 0.5, isCustomPct: false, amount: 90, type: 'سلف' },
    { rowNumber: 10, date: '17-07-2026 18:10', description: 'سلفة موظف', employee: 'ابوبدر', partner: 'كلاهما', partnerAPct: 0.5, isCustomPct: false, amount: 40, type: 'سلف' },
    { rowNumber: 11, date: '18-07-2026 19:00', description: 'تسديد جزء من السلفة', employee: 'ابوبدر', partner: 'كلاهما', partnerAPct: 0.5, isCustomPct: false, amount: 10, type: 'تسديد سلفة' },
    { rowNumber: 12, date: '19-07-2026 13:45', description: 'مصاريف مكتب وضيافة', employee: '', partner: 'ب', partnerAPct: 0, isCustomPct: false, amount: 45, type: 'مصاريف' },
    { rowNumber: 13, date: '20-07-2026 17:20', description: 'مسحوبات شخصية ابوادم', employee: '', partner: 'أ', partnerAPct: 1, isCustomPct: false, amount: 250, type: 'مسحوبات' },
    { rowNumber: 14, date: '21-07-2026 20:00', description: 'صفقة خاصة بنسبة مخصصة 20% لأبوادم', employee: 'مصطفي', partner: 'كلاهما', partnerAPct: 0.2, isCustomPct: true, amount: 500, type: 'عمولات' },
    { rowNumber: 15, date: '22-07-2026 15:10', description: 'مسحوبات شخصية ابوبسام', employee: '', partner: 'ب', partnerAPct: 0, isCustomPct: false, amount: 300, type: 'مسحوبات' }
  ]
};
