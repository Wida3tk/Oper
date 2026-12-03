import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("protects customer data with team authorization", async () => {
  const source = await read("../app/api/customers/route.ts");
  const auth = await read("../app/api/_lib/operations.ts");
  assert.match(source, /authorize\(req, \["sales", "finance", "academy", "viewer"\]\)/);
  assert.match(source, /viewerOnly/);
  assert.match(source, /phone: null, email: null/);
  assert.match(auth, /cf-access-authenticated-user-email/);
  assert.match(auth, /host\.endsWith\("\.workers\.dev"\) \? cloudflareIdentity/);
});

test("records payments and updates the order balance", async () => {
  const source = await read("../app/api/payments/route.ts");
  assert.match(source, /INSERT INTO payments/);
  assert.match(source, /UPDATE orders SET paid=/);
  assert.match(source, /RECORD_PAYMENT/);
});

test("loads the customer directory from the live API", async () => {
  const source = await read("../app/page.tsx");
  const api = await read("../app/api/customers/route.ts");
  assert.match(source, /function LiveCustomers/);
  assert.match(source, /apiJson\("\/api\/customers"\)/);
  assert.match(source, /view\s*===\s*"customers"\s*&&\s*<LiveCustomers/);
  assert.match(api, /LEFT JOIN orders o ON o\.id=\(/);
  assert.match(api, /latest\.payment_plan='رسوم مقعد'/);
});

test("supports a custom final installment while preserving the order balance", async () => {
  const source = await read("../app/api/finance/route.ts");
  assert.match(source, /regularAmountCents=cents\(body\.regularAmount\)/);
  assert.match(source, /finalAmountCents=cents\(body\.finalAmount\)/);
  assert.match(source, /scheduledTotal!==remaining/);
  assert.match(source, /i===count-1\?finalAmountCents:regularAmountCents/);
});

test("stores payment reference links with an audit trail", async () => {
  const source = await read("../app/api/payments/route.ts");
  assert.match(source, /export async function PATCH/);
  assert.match(source, /UPDATE payments SET reference=/);
  assert.match(source, /INSERT INTO order_payment_references/);
  assert.match(source, /UPDATE_PAYMENT_REFERENCE/);
});

test("uses the employee-selected purchase date for the initial sale", async () => {
  const page = await read("../app/page.tsx");
  const intake = await read("../app/api/intake/route.ts");
  assert.match(page, /تاريخ دفع العميل الفعلي، ويُحتسب بناءً عليه ضمن مبيعات اليوم/);
  assert.match(page, /purchaseDate/);
  assert.match(intake, /const paidAt = `\$\{purchaseDate\}T12:00:00\.000Z`/);
  assert.match(intake, /paymentId,orderId,amount,paidAt/);
});

test("opens a prepared WhatsApp installment reminder and records its status", async () => {
  const page = await read("../app/page.tsx");
  const css = await read("../app/globals.css");
  assert.match(page, /sendInstallmentReminder/);
  assert.match(page, /https:\/\/wa\.me\/\$\{digits\}\?text=\$\{encodeURIComponent\(message\)\}/);
  assert.match(page, /إرسال مرجع العملية/);
  assert.match(page, /action: "installment_status", installmentId: installment\.id, status/);
  assert.match(page, /إرسال \$\{reminderStatus\(inst\)\} عبر واتساب/);
  assert.match(css, /\.installment-whatsapp-reminder/);
});

test("keeps finance tools compact and installments collapsible", async () => {
  const page = await read("../app/page.tsx");
  const css = await read("../app/globals.css");
  assert.match(page, /className="finance-action-toolbar"/);
  assert.match(page, /رسوم المقعد/);
  assert.match(page, /activeFinanceTool==="discount"/);
  assert.match(page, /activeFinanceTool==="withdrawal"/);
  assert.match(page, /activeFinanceTool==="undo"/);
  assert.match(page, /<details className=\{`installment-card/);
  assert.match(page, /<summary>[\s\S]*installment-card-title/);
  assert.match(css, /\.finance-action-toolbar\{display:grid;grid-template-columns:repeat\(4/);
  assert.match(css, /\.installment-card\[open\]/);
  assert.match(css, /@media\(max-width:720px\)\{\.finance-action-toolbar\{grid-template-columns:repeat\(2/);
});

test("creates readable sequential order numbers by program family", async () => {
  const operations = await read("../app/api/_lib/operations.ts");
  const intake = await read("../app/api/intake/route.ts");
  assert.match(operations, /return "ABA"/);
  assert.match(operations, /return "OBM"/);
  assert.match(operations, /return "CA"/);
  assert.match(operations, /return "CEU"/);
  assert.match(operations, /order_number_sequences/);
  assert.match(intake, /nextOrderNumber/);
});

test("shows whether each enrolled program is live or recorded", async () => {
  const api = await read("../app/api/enrollments/route.ts");
  const page = await read("../app/page.tsx");
  assert.match(api, /o\.delivery program_delivery/);
  assert.match(page, /ops-program-delivery/);
  assert.match(page, /نمط البرنامج/);
});

test("offers competency assessment only with the ABAT track", async () => {
  const api = await read("../app/api/intake/route.ts");
  const page = await read("../app/page.tsx");
  assert.match(api, /competencyAssessment&&!isAbat/);
  assert.match(api, /competency_assessment/);
  assert.match(page, /مع تقييم كفاءة/);
  assert.match(page, /isAbat &&/);
});

test("limits language selection to organizational behavior management", async () => {
  const api = await read("../app/api/intake/route.ts");
  const page = await read("../app/page.tsx");
  assert.match(api, /isObm&&!isSupervision&&!language/);
  assert.match(api, /orderLanguage=isObm\?language:""/);
  assert.match(page, /isObm && !isSupervision && <Field label="اللغة \*">/);
  assert.match(page, /نوع الاشتراك \*/);
});

test("calculates payment behavior from installments and recorded reminders", async () => {
  const finance = await read("../app/api/finance/route.ts");
  const operations = await read("../app/api/_lib/operations.ts");
  assert.match(finance, /function paymentBehavior/);
  assert.match(finance, /RECORD_INSTALLMENT_REMINDER/);
  assert.match(finance, /تذكير ثاني/);
  assert.match(finance, /تذكير نهائي/);
  assert.match(finance, /موافقة تمديد/);
  assert.match(operations, /reminder_count/);
});

test("completes ordinary Asara registrations but keeps competency assessment operational", async () => {
  const intake = await read("../app/api/intake/route.ts");
  const transition = await read("../app/api/enrollments/transition/route.ts");
  const page = await read("../app/page.tsx");
  assert.match(intake, /isAsara=source==="عصارة"/);
  assert.match(intake, /else if\(autoAsara&&!isCompetencyService\)/);
  assert.match(intake, /status,completed_at,created_at,updated_at/);
  assert.match(intake, /VALUES\(\?,\?,\?,\?,'مكتمل',\?,\?,\?\)/);
  assert.match(intake, /autoAsara&&!isCompetencyService\?"مكتمل"/);
  assert.match(page, /إضافة خدمة التقييم/);
  assert.match(page, /ربط المقيم وإكمال التقييم/);
  assert.match(transition, /ربط المقيم وإكمال تقييم الكفاءة/);
});

test("routes supervision through onboarding and collection without course activation", async () => {
  const intake = await read("../app/api/intake/route.ts");
  const transition = await read("../app/api/enrollments/transition/route.ts");
  const finance = await read("../app/api/finance/route.ts");
  const operations = await read("../app/api/_lib/operations.ts");
  const page = await read("../app/page.tsx");
  assert.match(page, /selectedProgram\?\.name\.includes\("الإشراف"\)/);
  assert.match(intake, /program\.name\.includes\("الإشراف"\)/);
  assert.match(operations, /'PRG-SUP','SUP','الإشراف'/);
  assert.match(intake, /isSupervision\?50/);
  assert.match(intake, /isSupervision\?"collection":"sale"/);
  assert.match(transition, /enrollment\.order_type==="إشراف"/);
  assert.match(transition, /to:"مكتمل",column:"completed_at"/);
  assert.match(finance, /order\.order_type,first/);
});

test("keeps subscription type to subscription and trial only", async () => {
  const page = await read("../app/page.tsx");
  assert.doesNotMatch(page, /<option>برنامج مباشر<\/option>/);
  assert.doesNotMatch(page, /<option>إشراف<\/option>/);
  assert.match(page, /<option>اشتراك<\/option>/);
  assert.match(page, /<option>تجربة<\/option>/);
});

test("shows seat reservation for eligible live ABA and OBM programs", async () => {
  const intake = await read("../app/api/intake/route.ts");
  const page = await read("../app/page.tsx");
  assert.match(page, /form\.delivery === "مباشر"/);
  assert.match(page, /هل تم حجز المقعد/);
  assert.match(intake, /delivery==="مباشر"&&\["تحليل السلوك التطبيقي","إدارة السلوك التنظيمي"\]/);
  assert.doesNotMatch(intake, /!isAsara&&delivery==="مباشر"/);
});

test("treats competency assessment as a standalone service without journey or delivery controls", async () => {
  const intake = await read("../app/api/intake/route.ts");
  const page = await read("../app/page.tsx");
  assert.match(page, /isCompetencyService/);
  assert.match(page, /!isStandaloneService && <Field label="نوع الاشتراك/);
  assert.match(page, /!isAbat && !isStandaloneService && <Field label="نمط البرنامج/);
  assert.match(intake, /isCompetencyService\?"خدمة"/);
  assert.match(intake, /الخدمات المستقلة لا تدعم نوع التجربة/);
});

test("requires a clear course name for recorded continuing education", async () => {
  const page = await read("../app/page.tsx");
  assert.match(page, /<Field label="اسم الدورة \*">/);
  assert.match(page, /placeholder="اكتب اسم الدورة"/);
  assert.match(page, /isContinuingEducation && !form\.track\.trim\(\)/);
});

test("separates legacy seat fees from both contract and first payment", async () => {
  const api = await readFile(new URL("../app/api/finance/route.ts", import.meta.url), "utf8");
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(api, /"separate_legacy_seat_fee","set_legacy_seat_fee"/);
  assert.match(api, /deltaCents=feeCents-previousFeeCents/);
  assert.match(api, /newTotalCents=totalCents-deltaCents,newFirstCents=firstCents-deltaCents,newPaidCents=paidCents-deltaCents/);
  assert.match(page, /حفظ تعديل الرسوم/);
  assert.match(page, /بقاء المتبقي والأقساط كما هي/);
});

test("shows a visible confirmation after financial and operational updates", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /sulukera:success/);
  assert.match(page, /تم تحديث جدول الأقساط/);
  assert.match(page, /تم تنفيذ الإجراء بنجاح/);
  assert.match(page, /role="status" aria-live="polite"/);
});

test("allows finance to update the actual payment date independently", async () => {
  const api = await readFile(new URL("../app/api/finance/route.ts", import.meta.url), "utf8");
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(api, /action==="update_payment_date"/);
  assert.match(api, /UPDATE_PAYMENT_DATE/);
  assert.match(page, /تاريخ الاستحقاق/);
  assert.match(page, /تاريخ السداد الفعلي/);
});

test("allows finance to update installment due dates used by forecasts", async () => {
  const api = await readFile(new URL("../app/api/finance/route.ts", import.meta.url), "utf8");
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(api, /action==="update_installment_due_date"/);
  assert.match(api, /UPDATE_INSTALLMENT_DUE_DATE/);
  assert.match(page, /update_installment_due_date/);
  assert.match(page, /installmentDueDates/);
});

test("lets finance set the visible payment date on the financial record", async () => {
  const api = await readFile(new URL("../app/api/finance/route.ts", import.meta.url), "utf8");
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(api, /action==="update_payment_record_date"/);
  assert.match(api, /UPDATE_PAYMENT_RECORD_DATE/);
  assert.match(page, /finance-payment-date/);
  assert.match(page, /تاريخ السداد/);
  assert.match(page, /selectedPaymentRecordId/);
  assert.match(page, /payment\.id === selectedPaymentRecordId/);
});

test("loads the saved installment split instead of proposing a new schedule", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /syncScheduleFromSavedTable/);
  assert.match(page, /setCount\(String\(openInstallments\.length\)\)/);
  assert.match(page, /setRegularAmountInput/);
  assert.match(page, /setFinalAmount/);
  assert.match(page, /setScheduleEdit\("existing"\)/);
});

test("supports an audited undo for recent financial mistakes", async () => {
  const api = await readFile(new URL("../app/api/finance/route.ts", import.meta.url), "utf8");
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(api, /action==="undo_last_finance_action"/);
  assert.match(api, /finance_undo_log/);
  assert.match(api, /UNDO_FINANCE_ACTION/);
  assert.match(page, /تراجع عن آخر إجراء/);
  assert.match(page, /سيُحفظ التراجع في سجل النظام/);
});

test("shows subscription classification and delivery on finance cards", async () => {
  const api = await readFile(new URL("../app/api/finance/route.ts", import.meta.url), "utf8");
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(api, /o\.track program_track,o\.delivery program_delivery/);
  assert.match(page, /المسار:/);
  assert.match(page, /النمط:/);
  assert.match(page, /مع تقييم كفاءة/);
});

test("merges the finance customer profile into the drawer header with an LTR phone", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(page, /finance-person-details/);
  assert.doesNotMatch(page, /Section title="بيانات العميل والطلب"/);
  assert.match(page, /dir="ltr">\{selected\.phone\}/);
  assert.match(css, /unicode-bidi:embed/);
});

test("stores four editable reminder templates and replaces finance variables", async () => {
  const page = await read("../app/page.tsx");
  const api = await read("../app/api/reminder-templates/route.ts");
  assert.match(page, /قوالب رسائل التذكير/);
  assert.match(page, /اسم_العميل:selected\.customer_name/);
  assert.match(page, /المبلغ:sar\(installment\.amount\)/);
  assert.match(page, /نوع_التذكير:status/);
  assert.match(page, /replaceAll\(`\{\{\$\{key\}\}\}`/);
  assert.match(api, /reminder_message_templates/);
  assert.match(api, /first:[\s\S]*second:[\s\S]*third:[\s\S]*final:/);
});

test("explains live dashboard metrics and removes the seat reservation reflection", async () => {
  const page = await read("../app/page.tsx");
  const api = await read("../app/api/dashboard/home/route.ts");
  assert.match(page, /العمليات المعلّقة حتى اعتمادها/);
  assert.match(page, /قيمة العقود المنشأة/);
  assert.match(page, /إجمالي المقبوض الفعلي/);
  assert.match(page, /onOpenCustomers/);
  assert.match(page, /onOpenFinance/);
  assert.doesNotMatch(page, /label="حجز مقعد" value=\{data\.operations\.activeReservations\}/);
  assert.doesNotMatch(api, /activeReservations/);
});

test("renders the redesigned operations dashboard from live data only", async () => {
  const page = await read("../app/page.tsx");
  const css = await read("../app/globals.css");
  assert.match(page, /<div className="ops-home" aria-busy=\{loading\}>/);
  assert.match(page, /data\.tasks\.map\(task=>/);
  assert.match(page, /onOpenFinanceReview\(key\)/);
  assert.match(page, /if\(!data\)return loading\?<HomeDashboardSkeleton\/>/);
  assert.match(page, /\{f&&<section className="oh-panel oh-finance"/);
  assert.doesNotMatch(page, /className="home-dashboard"/);
  assert.match(css, /--sk-brand:#315efb/);
  assert.match(css, /prefers-reduced-motion:reduce\)\{\.ops-home \*/);
  assert.match(css, /\.oh-main,\.oh-aside\{display:contents\}/);
  assert.doesNotMatch(css, /\.home-metric\{/);
});

test("renders the application shell on design tokens without invented status", async () => {
  const page = await read("../app/page.tsx");
  const css = await read("../app/globals.css");
  assert.match(page, /<nav className="sk-crumbs" aria-label="مسار الصفحة">/);
  assert.match(page, /<h1>\{titles\[view\]\[0\]\}<\/h1>/);
  assert.match(page, /<header className="sk-page-head">/);
  assert.match(page, /aria-current=\{view === id \? "page" : undefined\}/);
  assert.doesNotMatch(page, /سلامة النظام|99\.9%|متصل وآمن/);
  assert.doesNotMatch(css, /\.health\{|\.workspace\{|\.page-date\{/);
  assert.match(css, /--sk-ring-inverse:/);
  assert.match(css, /\.shell :is\(\.sidebar,\.topbar,\.sk-page-head\) :is\(button,input,a\):focus-visible\{outline:none;box-shadow:var\(--sk-ring\)\}/);
});

test("tracks motivational weekly targets from Sunday through Saturday, week 1 from day 1", async () => {
  const page = await read("../app/page.tsx");
  const css = await read("../app/globals.css");
  const api = await read("../app/api/dashboard/home/route.ts");
  const operations = await read("../app/api/_lib/operations.ts");
  assert.match(page, /const weekRanges=monthWeeks\(month\);/);
  assert.match(page, /تحدي الأسبوع/);
  assert.match(page, /\{weekdayName\(selectedWeeklyProgress\.start\)\}–\{weekdayName\(selectedWeeklyProgress\.end\)\}/);
  assert.match(page, /saveWeeklyTarget/);
  assert.match(page, /هدف الأسبوع/);
  assert.match(page, /إجمالي المبيعات/);
  assert.match(page, /إجمالي التحصيل/);
  assert.match(api, /weekly_sales_targets/);
  assert.match(operations, /weekly_sales_targets/);
  assert.match(page, /weekly-challenge-compact/);
  assert.match(page, /weekly-edit-trigger/);
  assert.match(page, /setSelectedWeek/);
  assert.match(css, /\.goals-rail/);
  assert.match(css, /\.weekly-target-popover/);
  assert.match(css, /\.chart-total-cards/);
  assert.match(css, /\.sales-performance \.goals-rail\{order:-1/);
  assert.match(page, /activityPageSize=8/);
  assert.match(page, /activity-nav/);
  assert.doesNotMatch(page, /مسار العملاء الحالي/);
  assert.match(page, /weekLabels=\["الأول","الثاني","الثالث","الرابع","الخامس","السادس"\]/);
});

test("aligns paid installment details as a compact right-side panel", async () => {
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.installment-list>article>\.paid-ref\{width:min\(100%,500px\)/);
  assert.match(css, /margin-left:auto/);
  assert.match(css, /border-right:1px solid #c8e7d7/);
});

test("shows and edits the customer cohort from the customer card", async () => {
  const api = await readFile(new URL("../app/api/customers/route.ts", import.meta.url), "utf8");
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /رقم الدفعة/);
  assert.match(page, /إضافة رقم الدفعة/);
  assert.match(page, /CustomerCohortEditor/);
  assert.match(api, /cohort_label=\?/);
  assert.match(api, /UPDATE_CUSTOMER_DATA/);
});

test("uses readable order numbers and hides cohorts for recorded programs", async () => {
  const page = await read("../app/page.tsx");
  const api = await read("../app/api/customers/route.ts");
  assert.match(api, /o\.order_number/);
  assert.match(api, /ensureOrderNumberSchema/);
  assert.match(page, /row\.order_number \|\| row\.order_id/);
  assert.match(page, /selectedDetails\.delivery !==/);
});

test("separates pending finance reviews by transaction type", async () => {
  const dashboard = await read("../app/api/dashboard/home/route.ts");
  const page = await read("../app/page.tsx");
  assert.match(dashboard, /reviewBreakdown/);
  assert.match(dashboard, /THEN 'installments'/);
  assert.match(dashboard, /THEN 'bank'/);
  assert.match(dashboard, /THEN 'paytabs'/);
  assert.match(dashboard, /THEN 'tamara'/);
  assert.match(dashboard, /THEN 'supervision'/);
  assert.match(page, /finance-review-breakdown/);
  assert.match(page, /onOpenFinanceReview/);
  assert.match(page, /financeReviewFilter/);
  assert.match(page, /finance-review-filter/);
  assert.match(page, /reviewTypeFilter/);
  assert.match(page, /\["tamara","تمارا"\]/);
});

test("routes Tamara payments to finance review", async () => {
  const intake = await read("../app/api/intake/route.ts");
  assert.match(intake, /\["تحويل بنكي", "Paytabs", "تمارا"\]\.includes\(method\)/);
  assert.match(intake, /مراجعة عملية تمارا/);
});

test("records withdrawals as audited refunds without deleting payments", async () => {
  const finance = await read("../app/api/finance/route.ts");
  const dashboard = await read("../app/api/dashboard/home/route.ts");
  const reports = await read("../app/api/reports/export/route.ts");
  const page = await read("../app/page.tsx");
  assert.match(finance, /CREATE TABLE IF NOT EXISTS withdrawals/);
  assert.match(finance, /action==="register_withdrawal"/);
  assert.match(finance, /UPDATE installments SET status='ملغي'/);
  assert.match(finance, /UPDATE orders SET paid=\?,status='منسحب'/);
  assert.match(finance, /REGISTER_WITHDRAWAL/);
  assert.doesNotMatch(finance, /register_withdrawal[\s\S]{0,3000}DELETE FROM payments/);
  assert.match(dashboard, /salesRefunds/);
  assert.match(dashboard, /collectionRefunds/);
  assert.match(reports, /withdrawals/);
  assert.match(page, /اعتماد الانسحاب والاسترداد/);
});

test("keeps B2B commercial values outside core sales and collection ledgers", async () => {
  const b2b = await read("../app/api/b2b/route.ts");
  const finance = await read("../app/api/finance/route.ts");
  assert.match(b2b, /CREATE TABLE IF NOT EXISTS b2b_partnerships/);
  assert.match(b2b, /CREATE TABLE IF NOT EXISTS b2b_opportunities/);
  assert.doesNotMatch(b2b, /INSERT INTO payments/);
  assert.doesNotMatch(b2b, /INSERT INTO orders/);
  assert.doesNotMatch(finance, /b2b_partnerships|b2b_opportunities/);
});

test("scopes B2B organizations to the assigned employee and exposes dashboard progress", async () => {
  const b2b = await read("../app/api/b2b/route.ts");
  const page = await read("../app/page.tsx");
  assert.match(b2b, /CREATE TABLE IF NOT EXISTS b2b_teams/);
  assert.match(b2b, /CREATE TABLE IF NOT EXISTS b2b_assignments/);
  assert.match(b2b, /owner_email=\? OR EXISTS\(SELECT 1 FROM b2b_assignments/);
  assert.match(b2b, /الجهة غير متاحة ضمن نطاق عملك/);
  assert.match(page, /تقدم فرص الشراكة/);
  assert.match(page, /تم التواصل اليوم/);
  assert.match(page, /b2b-inline-stage/);
});

test("requires B2B employee submissions to be approved and restricts direct partnership creation", async () => {
  const b2b = await read("../app/api/b2b/route.ts");
  const staff = await read("../app/api/staff/route.ts");
  const page = await read("../app/page.tsx");
  assert.match(b2b, /approval_status TEXT NOT NULL DEFAULT 'approved'/);
  assert.match(b2b, /action==="review_business"/);
  assert.match(b2b, /autoApprove=isAdmin\(auth\)\|\|can\(auth,"b2b.review"\)/);
  assert.match(b2b, /action==="create_partnership"/);
  assert.match(b2b, /b2b.partnerships.create/);
  assert.match(staff, /b2b.review/);
  assert.match(staff, /b2b.partnerships.create/);
  assert.match(page, /إرسال الجهة للاعتماد/);
  assert.match(page, /بانتظار الاعتماد/);
});

test("tracks direct corporate training requests without converting them to partnerships", async () => {
  const b2b = await read("../app/api/b2b/route.ts");
  const page = await read("../app/page.tsx");
  assert.match(b2b, /opportunity_kind TEXT NOT NULL DEFAULT 'partnership'/);
  assert.match(b2b, /trainee_count INTEGER/);
  assert.match(b2b, /requested_program TEXT/);
  assert.match(b2b, /trainingStages/);
  assert.match(b2b, /طلبات التدريب المؤسسي تُغلق بالتنفيذ ولا تتحول إلى شراكات/);
  assert.match(page, /طلب تدريب مؤسسي/);
  assert.match(page, /عدد المتدربين/);
  assert.match(page, /طلبات الجهات/);
});

test("allows only admins to cascade-delete a B2B organization with an audit record", async () => {
  const b2b = await read("../app/api/b2b/route.ts");
  const page = await read("../app/page.tsx");
  assert.match(b2b, /export async function DELETE/);
  assert.match(b2b, /if\(!isAdmin\(auth\)\)/);
  assert.match(b2b, /DELETE FROM b2b_activities WHERE account_id/);
  assert.match(b2b, /DELETE FROM b2b_partnerships WHERE account_id/);
  assert.match(b2b, /DELETE FROM b2b_opportunities WHERE account_id/);
  assert.match(b2b, /DELETE_B2B_ACCOUNT/);
  assert.match(page, /حذف الجهة نهائيًا/);
  assert.match(page, /window\.confirm/);
});

test("lets finance apply a custom discount and rebalance open installments", async () => {
  const finance = await read("../app/api/finance/route.ts");
  const page = await read("../app/page.tsx");
  assert.match(finance, /action==="update_discount_percent"/);
  assert.match(finance, /discountPercent<0\|\|discountPercent>100/);
  assert.match(finance, /UPDATE installments SET amount_cents/);
  assert.match(finance, /UPDATE_DISCOUNT_PERCENT/);
  assert.match(page, /finance-discount-editor/);
  assert.match(page, /step="0\.01" value=\{customDiscount\}/);
  assert.match(finance, /auth\.roles\.includes\("finance"\).*finance\.total\.edit/);
});

test("keeps payment references and customer notes actionable near the top of cards", async () => {
  const page = await read("../app/page.tsx");
  const notes = await read("../app/api/customers/notes/route.ts");
  const css = await read("../app/globals.css");
  assert.match(page, /className="finance-card-reference"/);
  assert.match(page, /orderId=\{selected\.order_id\}/);
  assert.match(page, /selected\.order_payment_reference \|\| selectedReferencePayment\?\.reference/);
  const financeApi = await read("../app/api/finance/route.ts");
  assert.match(financeApi, /CREATE TABLE IF NOT EXISTS order_payment_references/);
  assert.match(financeApi, /action==="update_order_payment_reference"/);
  assert.match(page, /<Section title="ملاحظات العميل">\s*<CustomerNotes customerId=\{selected\.customer_id\}/);
  assert.match(notes, /authorize\(req, \["sales", "finance", "academy"\]\)/);
  assert.match(page, /className="customer-note-latest"/);
  assert.match(page, /className="customer-note-archive"/);
  assert.match(page, /profile-delivery.*selectedRow\.program_delivery/);
  assert.match(page, /selectedRow\.created_at.*أضيف في/);
  assert.match(css, /operations-drawer \.detail-contact>div\{display:flex;min-width:0;min-height:94px/);
});

test("prevents duplicate intake submissions and recent repeated registrations", async () => {
  const intake = await read("../app/api/intake/route.ts");
  const page = await read("../app/page.tsx");
  assert.match(intake, /CREATE TABLE IF NOT EXISTS intake_submissions/);
  assert.match(intake, /submission_key TEXT PRIMARY KEY/);
  assert.match(intake, /created_at>=datetime\('now','-10 minutes'\)/);
  assert.match(page, /submissionKey: currentSubmissionKey/);
  assert.match(page, /crypto\.randomUUID\(\)/);
});

test("routes every eligible direct program to program activation", async () => {
  const page = await read("../app/page.tsx");
  const transition = await read("../app/api/enrollments/transition/route.ts");
  assert.match(page, /const isDirectProgram = \(row: LiveEnrollment\) =>/);
  assert.match(page, /focus === "program-activation" \? isDirectProgram\(row\)/);
  assert.match(page, /row\.order_type !== "إشراف"/);
  assert.match(page, /\["الاقتصاد السلوكي", "انتقائية الطعام"\]\.includes\(row\.program_name\)/);
  assert.doesNotMatch(page, /focus === "program-activation" && status === "تم الإسناد"/);
  assert.match(transition, /activated:\{from:\["اكتمل التسجيل","تم إنشاء الحساب"\]/);
});

test("offers track filtering for ABA and OBM operational lists", async () => {
  const page = await read("../app/page.tsx");
  assert.match(page, /const pathFilterPrograms = \["تحليل السلوك التطبيقي", "إدارة السلوك التنظيمي", "التعليم المستمر"\]/);
  assert.match(page, /tertiaryLabel=\{programFilter === "التعليم المستمر" \? "التصنيف المعتمد" : "المسار"\}/);
  assert.match(page, /programPathLabel\(row\) === subprogramFilter/);
});

test("keeps navigation counters aligned with their operational queues", async () => {
  const page = await read("../app/page.tsx");
  const css = await read("../app/globals.css");
  assert.match(page, /const isDirectActivation = \(row: LiveEnrollment\) =>/);
  assert.match(page, /\["اكتمل التسجيل", "تم إنشاء الحساب"\]\.includes\(row\.status\) && !isDirectActivation\(row\)/);
  assert.match(page, /isDirectActivation\(row\) && \["اكتمل التسجيل", "تم إنشاء الحساب"\]\.includes\(row\.status\)/);
  assert.match(css, /nav-group:not\(\.expanded\):not\(\.static\) \.nav-group-items>button\{height:0!important/);
  assert.match(css, /background:#3b82a0!important/);
  assert.match(page, /id === "work"\s*\? undefined/);
});

test("removes the seat reservation page and routes active reservations into onboarding", async () => {
  const page = await read("../app/page.tsx");
  const operations = await read("../app/api/_lib/operations.ts");
  assert.doesNotMatch(page, /\["reservations", "حجوزات المقاعد", "reservations"\]/);
  assert.doesNotMatch(page, /view === "reservations" && <Reservations/);
  assert.match(operations, /converted_enrollment_id IS NULL AND status NOT IN/);
  assert.match(operations, /'تهيئة العميل واستكمال بياناته'/);
});

test("treats manual continuing education titles as operational notes in activation", async () => {
  const page = await read("../app/page.tsx");
  assert.match(page, /const continuingEducationClassifications = \["الاقتصاد السلوكي", "انتقائية الطعام"\]/);
  assert.match(page, /const programPathLabel = \(row: LiveEnrollment\) => liveProgramClassification\(row\)/);
  assert.match(page, /ملاحظة تشغيلية: \{liveProgramOperationalNote\(row\)\}/);
  assert.match(page, /التصنيف: \{liveProgramClassification\(row\)\}/);
});

test("keeps continuing education notes out of classifications and search", async () => {
  const page = await read("../app/page.tsx");
  const css = await read("../app/globals.css");
  assert.match(page, /value\.includes\("الاقتصاد السلوكي"\)/);
  assert.match(page, /value\.includes\("انتقائية الطعام"\)/);
  assert.match(page, /function customerOperationalNote/);
  assert.match(page, /<th>ملاحظة عملياتية<\/th>/);
  assert.match(page, /customerProgramCategory\(row\) === "التعليم المستمر" \? customerProgramLabel\(row\)/);
  assert.match(page, /filter\(label=>label!=="—"\)/);
  assert.match(css, /\.operational-note-cell span/);
});

test("numbers and exports the filtered customer directory", async () => {
  const page = await read("../app/page.tsx");
  const css = await read("../app/globals.css");
  assert.match(page, /const exportCustomers=/);
  assert.match(page, /تصدير النتائج/);
  assert.match(page, /text\/csv;charset=utf-8/);
  assert.match(page, /<th className="customer-row-number">#<\/th>/);
  assert.match(page, /className="customer-name-cell"/);
  assert.match(css, /\.customer-export/);
  assert.match(css, /\.customer-name-cell>i/);
});

test("opens actionable operations customers and removes resolved green cases", async () => {
  const page = await read("../app/page.tsx");
  const api = await read("../app/api/operations-center/route.ts");
  const css = await read("../app/globals.css");
  assert.match(page, /onOpenCustomer=\{open\}/);
  assert.match(page, /className=\{`\$\{item\.severity\} \$\{item\.customer_id\?"customer-actionable":""\}`\}/);
  assert.match(page, /فتح ملف العميل/);
  assert.match(api, /NOT IN \('closed','finance_resolved'\)/);
  assert.match(api, /c\.id customer_id,c\.name customer_name,c\.phone,c\.email/);
  assert.match(css, /\.operations-exceptions article\.customer-actionable/);
});

test("lets academy record attention actions while team events stay admin-only", async () => {
  const api = await read("../app/api/operations-center/route.ts");
  const post = api.slice(api.indexOf("export async function POST"), api.indexOf("export async function DELETE"));
  assert.match(post, /const auth = await authorize\(req, \["academy"\]\);/);
  assert.match(post, /if \(!auth\.roles\.includes\("academy"\)\) return Response\.json\(\{ error: "تسجيل الإجراء متاح لفريق التشغيل فقط" \}, \{ status: 403 \}\);/);
  assert.match(post, /if \(!auth\.roles\.includes\("admin"\)\) return Response\.json\(\{ error: "هذه الخاصية متاحة للإدارة فقط" \}, \{ status: 403 \}\);/);
  assert.match(api, /export async function DELETE\(req: Request\) \{\r?\n  const auth = await authorize\(req, \[\]\);/);
  assert.match(api, /const canTakeAttentionAction = auth\.roles\.includes\("academy"\);/);
});

test("closes withdrawal follow-ups for good and hides them from the attention list", async () => {
  const api = await read("../app/api/operations-center/route.ts");
  assert.match(api, /AND COALESCE\(f\.state,''\)!='closed'\r?\n      AND \(w\.id IS NOT NULL OR/);
  assert.match(api, /INSERT INTO attention_followups\(order_id,state,final_action_by_email,final_action_at,updated_at\) VALUES\(\?,'closed',\?,\?,\?\) ON CONFLICT\(order_id\) DO UPDATE SET state='closed'/);
  assert.doesNotMatch(api, /UPDATE attention_followups SET state='closed'/);
});

test("lists tasks due today next to overdue ones and names the staff behind each case", async () => {
  const page = await read("../app/page.tsx");
  const api = await read("../app/api/operations-center/route.ts");
  assert.match(api, /CASE WHEN date\(t\.due_at\)<date\('now','\+3 hours'\) THEN 'overdue' ELSE 'due_today' END task_state/);
  assert.match(api, /date\(t\.due_at\)<=date\('now','\+3 hours'\)/);
  assert.match(api, /overdue: overdue\.results\.length - dueToday,/);
  assert.match(api, /SELECT email,display_name FROM staff_accounts/);
  assert.match(page, /staffLabel\(item\.responsible_name, item\.responsible_email\)/);
  assert.doesNotMatch(page, /\? "reservations" : "registration"/);
});

test("counts dashboard customers once, on Riyadh dates, without deleted or withdrawn files", async () => {
  const page = await read("../app/page.tsx");
  const api = await read("../app/api/dashboard/home/route.ts");
  assert.match(api, /SELECT COUNT\(DISTINCT x\.customer_id\) count FROM \(SELECT CASE entity_type/);
  assert.match(api, /JOIN customers c ON c\.id=x\.customer_id WHERE c\.deleted_at IS NULL/);
  assert.match(api, /date\(created_at,'\+3 hours'\)=date\('now','\+3 hours'\) AND deleted_at IS NULL/);
  assert.match(api, /WHERE c\.deleted_at IS NULL AND e\.status!='منسحب'/);
  assert.match(api, /FROM withdrawals w JOIN orders o ON o\.id=w\.order_id JOIN customers c ON c\.id=o\.customer_id WHERE c\.deleted_at IS NULL/);
  assert.doesNotMatch(api, /COUNT\(DISTINCT entity_id\)/);
  assert.match(page, /const todayKey=now\.toLocaleDateString\("en-CA"\);/);
});

test("renders the customer directory and the customer profile sheet from live fields", async () => {
  const page = await read("../app/page.tsx");
  const css = await read("../app/globals.css");
  assert.match(page, /<div className="ops-home ops-customers">/);
  assert.match(page, /\(statusFilter === "الكل" \|\| row\.state === statusFilter\)/);
  assert.match(page, /journeyStatus: String\(row\.state \|\| ""\)/);
  assert.match(page, /const customerJourneySteps = \["الشراء", "التواصل", "إنشاء الحساب", "إسناد المقررات", "التحقق من الوصول"\];/);
  assert.match(page, /"تم الإسناد": \[4, /);
  assert.match(page, /<aside\s+className="cp-sheet"\s+role="dialog"\s+aria-modal="true"\s+aria-labelledby="customer-drawer-title"/);
  assert.match(page, /<dt>المتبقي من قيمة البرنامج<\/dt><dd>\{sar\(Math\.max\(selected\.total - selected\.paid, 0\)\)\}<small className="cp-vat">/);
  assert.match(page, /date: date\.toLocaleDateString\("en-GB", \{/);
  assert.doesNotMatch(page, /className="drawer customer-drawer"/);
  assert.doesNotMatch(css, /\.customer-drawer[{ .>,:]/);
  assert.match(css, /\.cp-sheet \.primary\{width:auto;padding:0 14px;font-size:var\(--sk-fs-sm\)\}/);
});

test("renders the operations center as a filterable priority queue with one agenda", async () => {
  const page = await read("../app/page.tsx");
  const css = await read("../app/globals.css");
  assert.match(page, /<div className="ops-home ops-work" aria-busy=\{loading\}>/);
  assert.match(page, /const operationsCaseKinds = \[\["all", "الكل"\], \["overdue", "متأخرة"\], \["due_today", "مستحقة اليوم"\], \["policy", "السياسة والانسحاب"\], \["data", "بيانات ناقصة"\]\]/);
  assert.match(page, /onClick=\{\(\) => focusQueue\("overdue"\)\}/);
  assert.match(page, /\.\.\.data\.events\.map\(\(item\) => \(\{ id: `event-\$\{item\.id\}`/);
  assert.match(page, /\.\.\.data\.schedule\.map\(\(item\) => \(\{ id: `schedule-\$\{item\.id\}`/);
  assert.match(page, /if \(!data\) return loading \? <HomeDashboardSkeleton \/> : <LiveState/);
  assert.match(page, /تعرض القائمة أول 50 حالة من كل نوع/);
  assert.match(page, /<LiveWork onNavigate=\{go\} onOpenCustomer=\{open\} currentEmail=\{currentUser\.email\} \/>/);
  assert.doesNotMatch(page, /className="operations-command"|className="team-events-board"|className="exception-meta"/);
  assert.doesNotMatch(css, /\.operations-command\{|\.exception-meta\{|\.team-events-board\{/);
  assert.match(css, /\.oh-metric\.danger \.oh-metric-icon/);
});

test("organizes onboarding by certificate and distinguishes employee work from customer waiting", async () => {
  const page = await read("../app/page.tsx");
  const css = await read("../app/globals.css");
  const transition = await read("../app/api/enrollments/transition/route.ts");
  assert.match(page, /className="onboarding-tabs"/);
  assert.match(page, /شهادة تحليل السلوك التطبيقي/);
  assert.match(page, /شهادة إدارة السلوك التنظيمي/);
  assert.match(page, /بانتظار إجراء الموظف/);
  assert.match(page, /بانتظار العميل/);
  assert.match(page, /تمت إضافته للمنصة/);
  assert.match(page, /أكد العميل إنشاء الحساب/);
  assert.match(transition, /to:"بانتظار إنشاء الحساب"/);
  assert.match(transition, /account_created:\{from:\["بانتظار إنشاء الحساب","اكتمل التسجيل"\]/);
  assert.match(page, /<div className=\{`ac-board \$\{focus\}`\}>/);
  assert.match(page, /<section className="oh-panel ac-column"/);
  assert.match(css, /\.ac-board\{display:grid;gap:16px\}/);
  assert.match(css, /\.ac-list>li\+li\{border-top:1px solid var\(--sk-line\)\}/);
});

test("keeps academy queues usable: read-only roles, correct journey, undo, scoped attention", async () => {
  const page = await read("../app/page.tsx");
  const transition = await read("../app/api/enrollments/transition/route.ts");
  assert.match(transition, /authorize\(req,\["academy"\]\)/);
  assert.match(page, /const canAdvanceEnrollments = currentUser\.roles\.includes\("admin"\) \|\| currentUser\.roles\.includes\("academy"\);/);
  assert.match(page, /\{canAdvance && nextLabel && onAdvance && <button/);
  assert.match(page, /"بانتظار إنشاء الحساب": \[2, /);
  assert.match(page, /const selectedJourneyStage = selectedRow \? customerJourneyStages\[selectedRow\.status\] : undefined;/);
  assert.match(page, /isCompetency\(row\) \? "إضافة خدمة التقييم" : "تمت إضافته للمنصة"/);
  assert.match(page, /const attentionRows = visibleRows\.filter\(\(row\) => Boolean\(row\.needs_attention\) && inPageScope\(row\)\);/);
  assert.match(page, /if \(!loaded\) return <HomeDashboardSkeleton \/>;/);
  assert.match(page, /moveTimer\.current = setTimeout\(\(\) => \{ if \(pendingRef\.current === move\) void commitMove\(move\); \}, 6000\);/);
  assert.match(page, /window\.addEventListener\("beforeunload", flush\);/);
  assert.match(page, /keepalive,/);
  assert.match(page, /<button type="button" onClick=\{undoMove\}>تراجع<\/button>/);
  assert.doesNotMatch(page, /const stageIndex = \(status: string\) =>/);
});

test("uses the local date for every 'today' default in the app", async () => {
  const page = await read("../app/page.tsx");
  assert.doesNotMatch(page, /new Date\(\)\.toISOString\(\)\.slice\(0, ?(7|10)\)/);
  assert.match(page, /purchaseDate: new Date\(\)\.toLocaleDateString\("en-CA"\),/);
  // Finance compares payment days with "today", so it uses the Riyadh day, not the device's time zone.
  assert.match(page, /const todayKey = riyadhToday\(\);/);
  assert.match(page, /const riyadhToday = \(\) => new Date\(\)\.toLocaleDateString\("en-CA", \{ timeZone: "Asia\/Riyadh" \}\);/);
});

test("aligns the contact page with the trials API and surfaces stuck new enrollments", async () => {
  const page = await read("../app/page.tsx");
  const trials = await read("../app/api/trials/route.ts");
  assert.match(trials, /authorize\(req,\["sales","academy","viewer"\]\)/);
  assert.match(trials, /authorize\(req,\["sales"\]\)/);
  assert.match(page, /const canDecideTrials = currentUser\.roles\.includes\("admin"\) \|\| currentUser\.roles\.includes\("sales"\);/);
  assert.match(page, /\{canViewTrials && <TrialHandoff canDecide=\{canDecideTrials\} \/>\}/);
  assert.match(page, /\{canDecide && <div className="tr-actions">/);
  assert.match(page, /decisionTimer\.current = setTimeout\(\(\) => \{ if \(pendingRef\.current === decision\) void commitDecision\(decision\); \}, 6000\);/);
  assert.match(page, /<LiveAcademy focus="contact"/);
  assert.match(page, /if \(focus === "contact" && !pendingMove && \(!loaded \|\| !visibleRows\.some\(\(row\) => row\.status === "جديد"\)\)\) return null;/);
  assert.match(page, /\.sort\(\(a, b\) => daysLeft\(a\) - daysLeft\(b\)\);/);
});

test("registers customers with a live summary, a real start-over and no future purchase dates", async () => {
  const page = await read("../app/page.tsx");
  assert.match(page, /<div className="ops-home rg-shell">/);
  assert.match(page, /<aside className="rg-summary" aria-label="ملخص التسجيل">/);
  assert.match(page, /const blankForm = useRef\(form\);/);
  assert.match(page, /onClick=\{startOver\}/);
  assert.match(page, /if \(form\.purchaseDate > todayISO\) \{/);
  assert.match(page, /max=\{todayISO\}/);
  assert.match(page, /aria-pressed=\{form\.source === x\}/);
  assert.doesNotMatch(page, /label="إجمالي البرنامج"/);
  assert.match(page, /mode: !isStandaloneService && form\.journey === "تجربة" \? "trial" : "payment",/);
});

test("lets finance edit customer data and the source and cohort of the open order", async () => {
  const page = await read("../app/page.tsx");
  const api = await read("../app/api/customers/route.ts");
  assert.match(api, /!can\(auth, "customers\.manage"\) && !\(orderId && auth\.roles\.includes\("finance"\)\)/);
  assert.match(api, /LEFT JOIN orders o ON o\.customer_id=c\.id AND o\.id=\$\{orderId \? "\?"/);
  assert.match(api, /الطلب غير موجود لهذا العميل/);
  assert.match(api, /رقم الجوال مسجل لعميل آخر/);
  assert.match(page, /canEditCustomer=\{has\("customers\.manage"\) \|\| currentUser\.roles\.includes\("finance"\)\}/);
  assert.match(page, /\{canEditCustomer && <CustomerDataEditor\s+orderId=\{selected\.order_id\}/);
  assert.match(page, /\{showCohort && <label>رقم الدفعة/);
});

test("builds the five-stage B2B partnership lifecycle with gated approvals", async () => {
  const page = await read("../app/page.tsx");
  const b2b = await read("../app/api/b2b/route.ts");
  assert.match(page, /الاستكشاف والتقييم/);
  assert.match(page, /التفاوض والاتفاقية/);
  assert.match(page, /التفعيل والعمليات/);
  assert.match(page, /قياس الأثر/);
  assert.match(page, /التجديد أو الخروج/);
  assert.match(page, /b2b-kanban/);
  assert.match(b2b, /update_lifecycle/);
  assert.match(b2b, /اتفاقية السرية NDA/);
  assert.match(b2b, /fit_decision/);
});

test("keeps B2B governance documents and finance isolated inside the partnership file", async () => {
  const page = await read("../app/page.tsx");
  const b2b = await read("../app/api/b2b/route.ts");
  assert.match(page, /مركز المستندات/);
  assert.match(page, /اعتماد المرحلة/);
  assert.match(page, /المؤشرات المالية للشراكة/);
  assert.match(page, /مستقلة تمامًا عن مبيعات وتحصيل الأفراد/);
  assert.match(b2b, /b2b_partnership_finance/);
  assert.match(b2b, /record_approval/);
});

test("starts partnerships with optional initial compatibility data", async () => {
  const page = await read("../app/page.tsx");
  const b2b = await read("../app/api/b2b/route.ts");
  assert.match(page, /المرحلة الأولى · البيانات الأولية/);
  assert.match(page, /عميل سابق[\s\S]{0,120}قاعدة بيانات سلوكيرا[\s\S]{0,120}طلب وارد/);
  assert.match(page, /مذكرة تفاهم[\s\S]{0,120}شراكة تدريب[\s\S]{0,120}اتفاقية تسويق/);
  assert.match(page, /<option value="BOTH">جميع المجالات<\/option>/);
  assert.match(page, /action:\s*"create_partnership_initial"/);
  assert.match(b2b, /partnership_type TEXT/);
  assert.match(b2b, /contact_status TEXT/);
  assert.match(b2b, /stage:'?مرحلة الملاءمة'?|مرحلة الملاءمة/);
  assert.doesNotMatch(b2b, /create_partnership_initial[\s\S]{0,700}اسم الجهة والمسؤول وتواريخ الاتفاقية مطلوبة/);
});

test("tracks partnership contact meetings fit decisions and agreement milestones", async () => {
  const page = await read("../app/page.tsx");
  const b2b = await read("../app/api/b2b/route.ts");
  const css = await read("../app/globals.css");
  assert.match(page, /لم يتم التواصل.*تم التواصل الأول.*في انتظار الرد.*تم تحديد اجتماع.*تم الاجتماع/s);
  assert.match(page, /محضر الاجتماع/);
  assert.match(page, /الحضور من سلوكيرا/);
  assert.match(page, /اعتماد[\s\S]{0,120}رفض[\s\S]{0,120}تأجيل/);
  assert.match(page, /تم إرسال النموذج.*إعداد الاتفاقية.*تم إرسال الاتفاقية.*تم توقيع الجهة.*تم توقيع الطرفين/s);
  assert.doesNotMatch(page, /قرارات الملاءمة وتقدم الاتفاقيات/);
  assert.doesNotMatch(page, /negotiation-agreement-panel/);
  assert.match(page, /update_agreement_step/);
  assert.match(b2b, /if\(action==="update_agreement_step"\)/);
  assert.match(page, /meetingMinutes\.length>0 && canFitDecision && String\(selected\.lifecycle_stage \|\| "الاستكشاف والتقييم"\) === "الاستكشاف والتقييم"/);
  assert.match(b2b, /update_partnership_pipeline/);
  assert.match(b2b, /update_partnership_contact/);
  assert.match(b2b, /add_partnership_meeting/);
  assert.match(b2b, /ensureSchemaOnce/);
  assert.match(page, /action: "update_partnership_contact"/);
  assert.match(page, /حفظ محضر الاجتماع/);
  assert.doesNotMatch(page, /حفظ تحديث مسار الجهة والمحضر/);
  assert.match(page, /selected\.lifecycle_stage\) === "التفاوض والاتفاقية"/);
  assert.match(page, /activities\.slice\(0,3\)/);
  assert.match(page, /عرض المزيد/);
  assert.doesNotMatch(page, /<h3>آخر التحديثات<\/h3>/);
  assert.match(b2b, /fit_decided_by_email/);
  assert.match(css, /partnership-card-progress/);
});

test("automates the approved partnership through agreement activation and impact", async () => {
  const page = await read("../app/page.tsx");
  const b2b = await read("../app/api/b2b/route.ts");
  assert.match(page, /إنشاء مجموعة التواصل عبر واتساب/);
  assert.match(page, /إرسال درع الشراكة/);
  assert.match(page, /الإعلان عن الشراكة عبر منصات التواصل/);
  assert.match(page, /المبلغ الإجمالي المقدم/);
  assert.match(page, /عدد المتدربين/);
  assert.match(page, /إعداد عرض السعر/);
  assert.match(page, /إرسال العرض المالي/);
  assert.match(page, /update_partnership_execution/);
  assert.match(b2b, /const approvalTypes = \["مدير الشراكات","الإدارة القانونية"\]/);
  assert.match(b2b, /يلزم اعتماد مدير الشراكات قبل الموافقة على الملاءمة/);
  assert.match(b2b, /يلزم اعتماد الإدارة القانونية قبل تسجيل توقيع الطرفين/);
  assert.match(b2b, /financialOfferSentAt/);
  assert.match(b2b, /nextStage=sentAt\?"قياس الأثر"/);
});

test("persists multiple B2B meeting minutes and unlocks approved lifecycle transitions", async () => {
  const page = await read("../app/page.tsx");
  const b2b = await read("../app/api/b2b/route.ts");
  assert.match(b2b, /CREATE TABLE IF NOT EXISTS b2b_meeting_minutes/);
  assert.match(b2b, /INSERT INTO b2b_meeting_minutes/);
  assert.match(b2b, /SELECT \* FROM b2b_meeting_minutes/);
  assert.match(b2b, /target==="التفاوض والاتفاقية"&&row\.fit_decision!=="اعتماد"/);
  assert.match(page, /محاضر الاجتماعات السابقة/);
  assert.match(page, /setMeetingMinutes\(data\.meetings\|\|\[\]\)/);
  assert.match(page, /canConvert=\{has\("b2b\.partnerships\.manage"\)\|\|has\("b2b\.manage"\)\}/);
});

test("edits B2B organization and contact data with an audit trail", async () => {
  const page = await read("../app/page.tsx");
  const b2b = await read("../app/api/b2b/route.ts");
  assert.match(page, /تعديل البيانات/);
  assert.match(page, /saveAccount/);
  assert.match(page, /اسم مسؤول الجهة/);
  assert.match(b2b, /action==="update_account"/);
  assert.match(b2b, /UPDATE_B2B_ACCOUNT/);
  assert.match(b2b, /تعديل بيانات الجهة/);
  assert.match(page, /اسم ممثل الجهة/);
  assert.match(b2b, /contactName=String\(body\.contactName/);
});

test("keeps partnership intake out of business sales and shows organization logos", async () => {
  const page = await read("../app/page.tsx");
  const b2b = await read("../app/api/b2b/route.ts");
  assert.match(b2b, /ALTER TABLE b2b_accounts ADD COLUMN logo_data TEXT/);
  assert.match(b2b, /workspace='partnerships'/);
  assert.match(b2b, /COALESCE\(o\.workspace,'business'\)='business'/);
  assert.match(page, /شعار الجهة/);
  assert.match(page, /row\.logo_data/);
  assert.match(page, /image\/png,image\/jpeg,image\/webp/);
});

test("shows the current organization contact status on external B2B cards", async () => {
  const page = await read("../app/page.tsx");
  const b2b = await read("../app/api/b2b/route.ts");
  assert.match(page, /b2b-contact-state/);
  assert.match(page, /row\.contact_status \|\| "لم يتم التواصل"/);
  assert.match(b2b, /a\.contact_status/);
});

test("labels the combined B2B path in Arabic everywhere", async () => {
  const page = await read("../app/page.tsx");
  assert.match(page, /path==="BOTH"\?"جميع المجالات"/);
  assert.match(page, /b2bPathLabel\(row\.path\)/);
});

test("keeps organization cards focused on operational identity fields", async () => {
  const page = await read("../app/page.tsx");
  assert.match(page, /نوع الشراكة غير محدد/);
  assert.match(page, /ممثل الجهة/);
  assert.match(page, /حالة الجهة/);
  assert.match(page, /المدينة/);
  assert.doesNotMatch(page, /الانتهاء <b>\{row\.end_date/);
});

test("supports multiple organization representatives with one primary contact", async () => {
  const page = await read("../app/page.tsx");
  const b2b = await read("../app/api/b2b/route.ts");
  assert.match(page, /إضافة ممثل آخر/);
  assert.match(page, /تعيين كأساسي/);
  assert.match(b2b, /action==="save_contact"/);
  assert.match(b2b, /action==="delete_contact"/);
  assert.match(b2b, /SET is_primary=0/);
});

test("shows the Sulukera owner and a visual organization status signal", async () => {
  const page = await read("../app/page.tsx");
  const b2b = await read("../app/api/b2b/route.ts");
  assert.match(page, /منسق الشراكة/);
  assert.match(page, /b2b-contact-signal/);
  assert.match(page, /row\.owner_name \|\| "غير مسند"/);
  assert.match(b2b, /owner_name/);
});

test("keeps partnership intake lightweight and schedules contact meetings", async () => {
  const page = await read("../app/page.tsx");
  const b2b = await read("../app/api/b2b/route.ts");
  assert.match(page, /B2B_CONTACT_STATUSES/);
  assert.match(page, /تم تحديد موعد اجتماع/);
  assert.match(page, /regionOther/);
  assert.match(page, /sourceOther/);
  assert.match(page, /b2b-card-meeting-date/);
  assert.match(page, /selected\.partnership_id \|\| selected\.agreement_signed_at/);
  assert.match(b2b, /contactStatuses/);
  assert.match(b2b, /meeting_scheduled_at,workspace/);
});

test("filters and manually orders partnership cards by priority", async () => {
  const page = await read("../app/page.tsx");
  const b2b = await read("../app/api/b2b/route.ts");
  assert.match(page, /columnPriorities/);
  assert.match(page, /kanban-priority-filter/);
  assert.match(page, /kanban-card-order/);
  assert.match(page, /منسق الشراكة/);
  assert.match(b2b, /sort_order INTEGER/);
  assert.match(b2b, /reorder_partnership_card/);
});

test("keeps partnership decisions inside the card and isolates rejected organizations", async () => {
  const page = await read("../app/page.tsx");
  const b2b = await read("../app/api/b2b/route.ts");
  assert.match(page, /1 من 1/);
  assert.match(page, /drawer-lifecycle/);
  assert.match(page, /آخر التحديثات/);
  assert.match(page, /b2b-inline-contacts/);
  assert.doesNotMatch(page, /kanban-fit-decision/);
  assert.match(b2b, /lifecycle_stage='غير مناسب'/);
  assert.match(b2b, /decisionChanged&&fitDecision==="اعتماد"/);
});

test("adds scalable partnership filters deferred outcomes and dated cards", async () => {
  const page=await read("../app/page.tsx");
  const b2b=await read("../app/api/b2b/route.ts");
  const css=await read("../app/globals.css");
  assert.match(page,/columnPriorities/);
  assert.match(page,/columnStatuses/);
  assert.match(page,/أول تواصل/);
  assert.match(page,/مدة الحالة/);
  assert.match(page,/مؤجل/);
  assert.match(page,/غير مناسب/);
  assert.match(b2b,/first_contact_at/);
  assert.match(b2b,/fitDecision==="تأجيل"/);
  assert.match(css,/grid-auto-columns:minmax\(280px,1fr\)/);
});

test("shows the shared partnership workspace with a compact employee lifecycle", async () => {
  const page = await read("../app/page.tsx");
  const b2b = await read("../app/api/b2b/route.ts");
  assert.match(b2b, /employeeStages=\["الاستكشاف والتقييم","التفاوض والاتفاقية","التفعيل والعمليات","غير مناسب","مؤجل"\]/);
  assert.match(b2b, /scope:"all"/);
  assert.match(page, /تاريخ أول تواصل/);
  assert.match(page, /مدة الحالة/);
  assert.match(page, /منذ \$\{daysSince\(row\.first_contact_at\)\} يوم/);
  assert.doesNotMatch(page, /آخر انتقال <b>/);
});

test("provides a dedicated B2B login path and persistent notification reads", async()=>{
  const page=await read("../app/page.tsx");
  const notifications=await read("../app/api/notifications/route.ts");
  assert.match(page,/=== "\/b2b"/);
  assert.match(page,/بوابة فريق الشراكات/);
  assert.match(page,/b2bPortal \? "b2b-partnerships"/);
  assert.match(page,/sulukera_notification_queue_signature/);
  assert.match(page,/تم الاطلاع/);
  assert.match(notifications,/notification_reads/);
  assert.match(notifications,/export async function POST/);
});

test("exports an isolated B2B backup and protects administrative endpoints", async()=>{
  const page=await read("../app/page.tsx");
  const reports=await read("../app/api/reports/export/route.ts");
  const staff=await read("../app/api/staff/route.ts");
  assert.match(page,/الشراكات وقطاع الأعمال/);
  assert.match(reports,/b2b_meeting_minutes/);
  assert.match(reports,/b2b_partnership_finance/);
  assert.match(reports,/can\(auth,"reports\.view"\)/);
  assert.match(staff,/can\(auth,"users\.manage"\)/);
});

test("uses a compact B2B drawer with on-demand representatives and intake classification", async()=>{
  const page=await read("../app/page.tsx");
  const b2b=await read("../app/api/b2b/route.ts");
  const css=await read("../app/globals.css");
  assert.match(page,/إضافة ممثل آخر/);
  assert.match(page,/B2BIntakeDecisionPanel/);
  assert.match(page,/مناسب/);
  assert.match(page,/غير مناسب/);
  assert.match(b2b,/decision==="idea"/);
  assert.match(css,/\.b2b-drawer>header\{padding:14px 18px\}/);
});

test("forecasts selected-month collections from open scheduled installments only", async()=>{
  const page=await read("../app/page.tsx");
  const finance=await read("../app/api/finance/route.ts");
  assert.match(finance,/requestedForecastMonth/);
  assert.match(finance,/item\.status!=="مدفوع"&&item\.status!=="ملغي"/);
  assert.match(finance,/forecastMonth/);
  // An order under «تطبيق السياسة» is paused: out of the forecast, counted separately, no reminder button.
  assert.match(finance,/order\.withdrawal\|\|onPolicy\(order\)\?\[\]:monthOpen\(order\)/);
  assert.match(finance,/paused_installments:pausedItems\.length/);
  assert.match(finance,/if\(installments\.some\(x=>String\(x\.status\)==="تطبيق السياسة"\)\)return \{label:"تطبيق السياسة"/);
  assert.match(page,/selectedOnPolicy && <small className="installment-reminder-meta">موقوف: تطبيق السياسة/);
  assert.match(page,/!selectedOnPolicy && <button type="button" className="installment-whatsapp-reminder"/);
  assert.match(page,/توقع تحصيل/);
  assert.match(page,/متوقع التحصيل/);
  assert.match(page,/عالي المخاطر/);
  assert.match(page,/شهر التوقع/);
});

test("keeps seat transfers compact and exposes a month-selectable collection dashboard", async()=>{
  const page=await read("../app/page.tsx");
  const css=await read("../app/globals.css");
  assert.match(page,/<details>/);
  assert.match(page,/عرض الطلبات/);
  assert.match(page,/collectionMonth/);
  assert.match(page,/لوحة التحصيل الفعلية/);
  assert.match(page,/المتبقي من أقساط الشهر/);
  assert.match(css,/\.collection-dashboard/);
});

test("tracks OBM trainees in a portable post-activation module", async()=>{
  const page=await read("../app/page.tsx");
  const api=await read("../app/api/trainee-progress/route.ts");
  const customers=await read("../app/api/customers/route.ts");
  const schema=await read("../db/schema.ts");
  assert.match(page,/تقدم المتدربين/);
  assert.match(api,/الممارس/);
  assert.match(api,/الخبير \/ المستشار/);
  assert.match(api,/المشروع/);
  assert.match(api,/e\.status='مكتمل'/);
  assert.match(api,/c\.deleted_at IS NULL/);
  assert.match(api,/o\.status!='محذوف'/);
  assert.match(api,/إدارة السلوك التنظيمي/);
  assert.match(api,/UPDATE_TRAINEE_PROGRESS/);
  assert.match(api,/trainee_progress_events/);
  assert.match(api,/format.*portable/);
  assert.match(api,/due_at/);
  assert.match(schema,/traineeProgress/);
  assert.match(schema,/traineeProgressEvents/);
  assert.match(page,/"مكتمل":3/);
  assert.match(page,/الموعد المستهدف/);
  assert.match(page,/سجل التقدم/);
  assert.match(page,/تصدير للنقل/);
  assert.match(customers,/DELETE FROM trainee_progress/);
});

test("audits data quality without automatically mutating customer records",async()=>{
  const page=await read("../app/page.tsx");
  const quality=await read("../app/api/data-quality/route.ts");
  const intake=await read("../app/api/intake/route.ts");
  assert.match(page,/مركز جودة البيانات/);
  assert.match(page,/لا يغيّر أي سجل تلقائيًا/);
  assert.match(page,/مراجعة وتصحيح/);
  assert.match(quality,/readOnlyAudit: true/);
  assert.doesNotMatch(quality,/export async function (POST|PATCH|DELETE)/);
  assert.match(intake,/صيغة البريد الإلكتروني غير صحيحة/);
});

test("warns about existing customers and records seller, store order number and seat fee", async () => {
  const page = await read("../app/page.tsx");
  const intake = await read("../app/api/intake/route.ts");
  const lookup = await read("../app/api/intake/lookup/route.ts");
  const ops = await read("../app/api/_lib/operations.ts");
  const customers = await read("../app/api/customers/route.ts");
  // Intake and the lookup share one match so the alert names the file the order will join.
  assert.match(ops, /export async function findExistingCustomers/);
  assert.equal((intake.match(/findExistingCustomers\(db, ?phone, ?email\)\)\[0\]/g) || []).length, 2);
  assert.doesNotMatch(intake, /SELECT id FROM customers WHERE phone=\? OR email=\?/);
  assert.match(lookup, /authorize\(req, \["sales"\]\)/);
  assert.match(lookup, /export async function POST/);
  assert.doesNotMatch(lookup, /export async function GET/);
  assert.match(page, /fetch\("\/api\/intake\/lookup", \{ method: "POST"/);
  assert.match(page, /<ExistingCustomerAlert matches=\{existingMatches\}/);
  assert.match(page, /هذا الملف محذوف/);
  // Seller is the signed-in staff member, shown by display name in the customer file.
  assert.doesNotMatch(intake, /'غير مسند'/);
  assert.match(intake, /competencyAssessment\?1:0,auth.email,sellers.closedBy,sellers.deliveredBy,cohort/);
  assert.match(customers, /COALESCE\(NULLIF\(sa\.display_name,''\),o\.owner\) owner/);
  assert.match(page, /<dt>سجّل الطلب<\/dt>/);
  // Store order number for سلة/عصارة goes to the payment reference, which the API caps.
  assert.match(page, /\{!directPayment && \(\s*<Field label="رقم الطلب في المتجر">/);
  assert.match(intake, /reference\.length>300/);
  // Seat fee is suggested from the programme setting and stays editable.
  assert.match(page, /const programSeatFee = Number\(selectedProgram\?\.seatFee \|\| 0\)/);
  assert.match(page, /set\("seatFee", String\(programSeatFee\)\)/);
});

test("holds scheduled live programmes until the assignment date", async () => {
  const page = await read("../app/page.tsx");
  const intake = await read("../app/api/intake/route.ts");
  const ops = await read("../app/api/_lib/operations.ts");
  const center = await read("../app/api/operations-center/route.ts");
  const finance = await read("../app/api/finance/route.ts");
  const customers = await read("../app/api/customers/route.ts");
  // Intake keeps a future assignment date as a waiting reservation, without an enrollment yet.
  assert.match(intake, /heldUntilAssignment=isScheduled&&assignmentDate>riyadhToday/);
  assert.match(intake, /enrollmentId=seatOnly\|\|heldUntilAssignment\?null:id\("ENR"\)/);
  assert.match(intake, /else if\(!heldUntilAssignment\)statements\.push\(db\.prepare\("INSERT INTO enrollments/);
  assert.match(intake, /heldUntilAssignment\?"بانتظار الإسناد"/);
  assert.match(intake, /hasSeatReservation\?"حجز مع تسجيل":"برنامج مباشر"/);
  // Promotion waits for the Riyadh day and never revives cancelled or withdrawn reservations.
  assert.match(ops, /status NOT IN \('منسحب','ملغي','تم النقل','تم التحويل','نقل قيد المراجعة'\) AND \(assignment_date IS NULL OR assignment_date='' OR date\(assignment_date\)<=date\('now','\+3 hours'\)\)/);
  assert.match(finance, /UPDATE seat_reservations SET status='منسحب',updated_at=\? WHERE order_id=\? AND converted_enrollment_id IS NULL/);
  // Waiting customers show in the Operations Center and in their file.
  assert.match(center, /'بانتظار الإسناد','حجز فقط'\)/);
  assert.match(customers, /r\.converted_enrollment_id IS NULL AND r\.status IN \('بانتظار الإسناد','حجز فقط'\)\) assignment_date/);
  assert.match(page, /ينتقل إلى التهيئة تلقائياً في \$\{row\.assignment_date\}/);
  assert.match(page, /بانتظار الإسناد حتى ذلك اليوم/);
});

test("supervision asks only for the fixed 50 SAR seat, with no cohort or schedule", async () => {
  const page = await read("../app/page.tsx");
  const intake = await read("../app/api/intake/route.ts");
  assert.match(intake, /if\(isSupervision\)\{cohort="";startDate="";assignmentDate=""\}/);
  assert.match(intake, /const isScheduled=!isSupervision&&\(\(!isAsara&&isDirectProgram\)\|\|hasSeatReservation\);\s*if\(isScheduled\)\{/);
  assert.match(intake, /isSupervision\?"حجز مع تسجيل":String\(body\.seatBookingType/);
  assert.match(intake, /seatFee = hasSeatReservation \? \(isSupervision\?50:/);
  assert.match(page, /const scheduledJourney = \(hasSeatReservation && !isSupervision\) \|\| \(!asara && directProgram\);/);
  assert.match(page, /\{hasSeatReservation && !isSupervision && \(\s*<Field label="نوع حجز المقعد \*">/);
  assert.match(page, /cohort: scheduledJourney \? form\.cohort : ""/);
  assert.match(page, /const autoAsara = asara && !isStandaloneService && !hasSeatReservation;/);
  assert.match(page, /!selected\.program\.includes\("الإشراف"\) && <div className="customer-cohort-field">/);
});

test("keeps approved list prices with VAT and shows amounts before and after VAT", async () => {
  const page = await read("../app/page.tsx");
  const programs = await read("../app/api/programs/route.ts");
  const ops = await read("../app/api/_lib/operations.ts");
  // Prices from the pricing guide, VAT included, seeded once and then edited by admins only.
  assert.match(ops, /\["PRG-ABA","QBA","مباشر",15525\]/);
  assert.match(ops, /\["PRG-COMP","","خدمة",375\]/);
  assert.match(ops, /\["PRG-SUP","","مباشر",1200\]/);
  assert.match(ops, /key='program-prices-v1'/);
  assert.match(programs, /export async function PATCH\(req: Request\) \{\s*const auth = await authorize\(req, \["finance"\]\);/);
  assert.match(programs, /'UPDATE_PROGRAM_PRICES'/);
  assert.match(programs, /\["مسجل","مباشر","خدمة"\]\.includes\(delivery\)\|\|!\(price>0\)/);
  // Registration suggests the list price (exact track first, then any track) and stays editable.
  assert.match(page, /p\.track === form\.track\.trim\(\) && p\.delivery === priceDelivery\) \|\| programPrices\.find\(\(p\) => p\.track === "" && p\.delivery === priceDelivery\)/);
  assert.match(page, /const baseInput = form\.priceEdited \|\| !listPrice \? form\.contractTotal : String\(listPrice\);/);
  assert.match(page, /contractTotal: e\.target\.value, priceEdited: true/);
  // Amounts stay VAT-inclusive; the amount before VAT is shown beside them.
  assert.match(page, /const withoutVat = \(amount: number\) => Math\.round\(\(Number\(amount \|\| 0\) \/ 1\.15\) \* 100\) \/ 100;/);
  assert.match(page, /<dt>قيمة الطلب \(شامل الضريبة\)<\/dt>/);
  assert.match(page, /شامل ضريبة 15% · بدون ضريبة:/);
  assert.match(page, /تعديل الأسعار/);
  // Discount approval levels are internal policy and are not enforced in the form.
  assert.match(page, /\[0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50\]\.map/);
});

test("renders finance as a filterable ledger with amounts before and after VAT", async () => {
  const page = await read("../app/page.tsx");
  const css = await read("../app/globals.css");
  // One page on the design system: segment tabs, metric ribbon, month panel, filters and a table.
  assert.match(page, /<div className="ops-home ops-finance" aria-busy=\{loading\}>/);
  assert.match(page, /className="oh-segment fin-tabs" role="tablist" aria-label="أقسام المالية"/);
  assert.match(page, /className="oh-pulse oc-pulse fin-pulse"/);
  assert.match(page, /className="table-wrap cu-table fin-table"/);
  assert.doesNotMatch(page, /finance-order-card|className="finance-tabs"|finance-kpis/);
  // The collections tab counts the files it lists, not every order with a balance.
  assert.match(page, /التحصيل<span className="oc-seg-count">\{collectionRows\.length\}<\/span>/);
  // Every money figure keeps its VAT-inclusive amount and shows the amount before VAT.
  assert.match(page, /const beforeVat = \(n: number\) => `بدون ضريبة \$\{sar\(withoutVat\(n\)\)\}`;/);
  assert.match(page, /<b>\{sar\(payment\.amount\)\}<\/b><small>\{beforeVat\(payment\.amount\)\}<\/small>/);
  assert.match(page, /<b>\{sar\(selected\.remaining\)\}<\/b>\s*<small>\{beforeVat\(selected\.remaining\)\}<\/small>/);
  assert.match(page, /<small>\{beforeVat\(inst\.amount\)\}<\/small>/);
  // The finance file is a labelled dialog and its buttons stay readable on phones.
  assert.match(page, /className="drawer finance-center-drawer" role="dialog" aria-modal="true"/);
  assert.match(page, /aria-label="إغلاق الملف المالي"/);
  assert.match(css, /\.finance-center-drawer \.primary\{width:auto;padding:0 14px;font-size:var\(--sk-fs-sm\)\}/);
  assert.match(css, /:is\(\.ops-customers,\.ops-finance\) \.cu-table th\{position:sticky/);
});

test("computes finance totals like the home dashboard and fixes the audited calculation errors", async () => {
  const page = await read("../app/page.tsx");
  const finance = await read("../app/api/finance/route.ts");
  const customers = await read("../app/api/customers/route.ts");
  // #1 Sales and collections: confirmed payments of the flow minus completed refunds charged to it.
  assert.match(page, /payment\.flow_type === flow && payment\.classification_status === "confirmed" && inPeriod\(saleDate\(payment\)\)/);
  assert.match(page, /row\.withdrawal\?\.status === "مكتمل" && row\.withdrawal\.refund_source === flow/);
  assert.match(page, /const salesMonth = confirmedNet\("sale", \(day\) => day\.startsWith\(monthKey\)\);/);
  assert.match(page, /const collectionsMonth = confirmedNet\("collection", \(day\) => day\.startsWith\(collectionMonth\)\);/);
  assert.match(page, /payment\.classification_status === "pending"\)\.reduce/);
  // #2 Metrics no longer sum the sales list, which also holds supervision collections and seat-only fees.
  assert.doesNotMatch(page, /const salesTotal = salesEntries\.reduce/);
  assert.match(page, /payment\.flow_type === "seat_fee" \? "رسوم مقعد" : payment\.flow_type === "collection"/);
  // #3a Seat fees from the registration form show, stay out of the programme's paid amount, and can't go through the legacy tool.
  assert.match(finance, /reservation_kind IN \('حجز مقعد','إشراف','حجز مع تسجيل','حجز مقعد فقط'\)\),0\) ELSE 0 END seat_fee/);
  assert.match(customers, /reservation_kind IN \('حجز مقعد','إشراف','حجز مع تسجيل','حجز مقعد فقط'\)/);
  assert.match(finance, /programPaidCents=orderPayments\.filter\(\(x:Record<string,unknown>\)=>x\.flow_type!=="seat_fee"\)/);
  assert.match(finance, /رسوم المقعد مسجلة من نموذج التسجيل ومنفصلة عن قيمة البرنامج، فلا تُعدّل من هنا/);
  assert.match(page, /disabled=\{Boolean\(selected\.registration_seat_fee\)\}/);
  // #4 Cancelled installments are never late and don't shape payment behaviour.
  assert.match(finance, /display_status:x\.status!=="مدفوع"&&x\.status!=="ملغي"&&String\(x\.due_date\)<today/);
  assert.match(finance, /paymentBehavior\(orderInstallments\.filter\(\(x:Record<string,unknown>\)=>x\.status!=="ملغي"\),today\)/);
  // #6 Riyadh days for "today" and for recorded payment dates.
  assert.match(finance, /const today=riyadhDate\(\);/);
  assert.match(finance, /money\(installment\.amount_cents\),riyadhPaidAt\(\),/);
  assert.doesNotMatch(finance, /const today=new Date\(\)\.toISOString\(\)\.slice\(0,10\);/);
});

test("lays out the finance file like the customer file, with the review action and balance first", async () => {
  const page = await read("../app/page.tsx");
  const css = await read("../app/globals.css");
  const file = page.slice(page.indexOf('className="drawer finance-center-drawer"'), page.indexOf("</aside>", page.indexOf('className="drawer finance-center-drawer"')));
  assert.match(file, /<header className="cp-head fin-head">[\s\S]*className="cp-close" aria-label="إغلاق الملف المالي"/);
  assert.match(file, /<p className="cp-meta"><span dir="ltr">\{selected\.phone\}<\/span>/);
  // Order inside the file: review action, balance, order details, then the existing tools and schedule.
  const at = (needle) => file.indexOf(needle);
  assert.ok(at("approve_finance_review") > 0 && at("approve_finance_review") < at("`fin-balance"));
  assert.ok(at("`fin-balance") < at("finance-person-details"));
  assert.ok(at("finance-person-details") < at('className="finance-action-toolbar"'));
  assert.ok(at('className="finance-action-toolbar"') < at('<Section title="حالة السداد">'));
  assert.equal((file.match(/approve_finance_review/g) || []).length, 1);
  assert.match(file, /<b>\{sar\(selected\.remaining\)\}<\/b>\s*<small>\{beforeVat\(selected\.remaining\)\}<\/small>/);
  assert.match(file, /\{selectedPaidPct\}% من قيمة البرنامج مدفوع/);
  assert.doesNotMatch(page, /className="finance-hero"|drawer-subscription-meta/);
  assert.match(css, /\.fin-head\{position:sticky;top:0;z-index:2\}/);
  assert.match(css, /section\.transfer-review-panel>details>summary span b\{color:var\(--sk-ink\);font-size:var\(--sk-fs-md\)\}/);
});

test("shows the customer's phone on every finance row", async () => {
  const page = await read("../app/page.tsx");
  assert.equal((page.match(/\{row\.phone && <small dir="ltr" className="fin-phone">\{row\.phone\}<\/small>\}/g) || []).length, 2);
});

test("renders the B2B main screen on the design system with a 12px floor", async () => {
  const page = await read("../app/page.tsx");
  const css = await read("../app/globals.css");
  assert.match(page, /<div className="ops-home ops-b2b b2b-workspace" aria-busy=\{loading\}>/);
  assert.match(page, /<header className="b2b-masthead">/);
  assert.match(page, /className="oh-pulse b2b-pulse"/);
  assert.match(page, /<ol className="b2b-feed">/);
  assert.match(page, /<ol className="b2b-funnel-steps">/);
  assert.match(page, /aria-pressed=\{kindFilter === "partnership" && stageFilter === stage\}/);
  assert.match(page, /className="cu-filters b2b-filters"/);
  assert.match(page, /<p className="oc-result-line cu-result" aria-live="polite">\s*\{visibleRows\.length\} من \{rows\.length\} جهة/);
  assert.doesNotMatch(page, /className="b2b-hero"|className="b2b-kpis"|className="b2b-toolbar"/);
  assert.match(css, /\/\* B2B 12px floor \(Phase 5\)/);
  assert.match(css, /\.b2b-pulse>div\{grid-template-columns:repeat\(5,minmax\(0,1fr\)\)\}/);
});

test("lays out the B2B partner file like the customer file", async () => {
  const page = await read("../app/page.tsx");
  const css = await read("../app/globals.css");
  assert.match(page, /<aside className="b2b-drawer" role="dialog" aria-modal="true" aria-labelledby="b2b-file-title">/);
  assert.match(page, /<header className="cp-head b2b-file-head">\s*<button type="button" className="cp-close" aria-label="إغلاق الملف"/);
  assert.match(page, /<h2 id="b2b-file-title">\{selected\.account_name\}<\/h2>/);
  assert.match(css, /\/\* Phase 5 part 2: B2B partner file/);
  assert.match(css, /\.ops-b2b \.b2b-drawer>\.b2b-file-head\{[^}]*background:var\(--sk-surface\)/);
  assert.match(css, /\.ops-b2b \.b2b-file-head \.drawer-lifecycle-track span:after\{top:10px;right:auto;left:56%/);
});
test("shows shares as donuts with percentage legends and the cumulative chart against the target", async () => {
  const page = await read("../app/page.tsx");
  const css = await read("../app/globals.css");
  assert.match(page, /function ShareDonut\(/);
  assert.match(page, /function ShareLegend\(/);
  assert.match(page, /const sharePercents=/);
  // Home: trainee donut, cash split percentages, trend layer, target line and hover readout.
  assert.match(page, /<ShareDonut segments=\{traineeShares\} label="توزيع المتدربين حسب البرنامج"/);
  assert.match(page, /مبيعات <b>\{salesPercent\}%<\/b>/);
  assert.match(page, /<svg className="oh-trend"/);
  assert.match(page, /className="oh-chart-target"/);
  assert.match(page, /className=\{`oh-chart-tip/);
  // Reports: donuts instead of bars, and no invented scale for the workload chart.
  assert.match(page, /<ShareDonut segments=\{programSegments\} label="التسجيلات حسب البرنامج"/);
  assert.match(page, /<ShareDonut segments=\{departmentSegments\} label="المهام المفتوحة حسب القسم"/);
  assert.doesNotMatch(page, /Math\.min\(count \* 12, 100\)/);
  // Finance forecast: status donut over the month's due amount.
  assert.match(page, /<ShareDonut segments=\{forecastShares\}/);
  assert.match(css, /--sk-cat-1:#315efb;--sk-cat-2:#eb6834;--sk-cat-3:#1baf7a;--sk-cat-4:#eda100/);
  assert.doesNotMatch(css, /\.oh-share\{/);
});
test("computes home numbers on Riyadh days and labels where each one comes from", async () => {
  const page = await read("../app/page.tsx");
  const home = await read("../app/api/dashboard/home/route.ts");
  // Riyadh day of the stored moment for payments, refunds and contracts; seat fees are not contract payments.
  assert.match(home, /SELECT date\(COALESCE\(p\.paid_at,p\.created_at\),'\+3 hours'\) day,/);
  assert.match(home, /AND substr\(date\(COALESCE\(p\.paid_at,p\.created_at\),'\+3 hours'\),1,7\)=\?/);
  assert.match(home, /SELECT date\(w\.withdrawn_at,'\+3 hours'\) day,/);
  assert.match(home, /substr\(date\(o\.created_at,'\+3 hours'\),1,7\)=\? AND p\.classification_status='confirmed' AND COALESCE\(p\.flow_type,''\)!='seat_fee'/);
  assert.doesNotMatch(home, /substr\(COALESCE\(p\.paid_at,p\.created_at\),1,(7|10)\)/);
  // The finance page uses the same day rule, so both screens agree.
  assert.match(page, /const saleDate = \(payment: FinancePayment\) =>\s*riyadhDayOf\(/);
  assert.match(page, /inPeriod\(riyadhDayOf\(String\(row\.withdrawal\.withdrawn_at \|\| ""\)\)\)/);
  // Labels say which day, the real share of the target, and what the trainee centre counts.
  assert.match(page, /mode==="daily"\?`مبيعات \$\{displayDayLabel\}`/);
  assert.match(page, /<b>\{f\.target\?`\$\{targetPercent\}%`:"—"\}<\/b>/);
  assert.match(page, /centerValue=\{String\(traineeTotal\)\} centerLabel="تسجيل"/);
  assert.match(page, /ولا تدخل رسوم المقعد\./);
  // Weekly challenge: the sales plan's Sunday–Saturday weeks, shared with the team board.
  assert.match(page, /weekLabels=\["الأول","الثاني","الثالث","الرابع","الخامس","السادس"\]/);
  assert.doesNotMatch(page, /السبت–الخميس|firstFridayDay/);
});
test("gives the finance role its core permissions on the server and in the screens", async () => {
  const page = await read("../app/page.tsx");
  const operations = await read("../app/api/_lib/operations.ts");
  const server = operations.match(/export function can\(.*$/m)?.[0] ?? "";
  // Exactly these six, so a wider list can't slip in unnoticed.
  assert.match(server, /auth\.roles\.includes\("finance"\)&&\["customers\.view","customers\.manage","finance\.view","finance\.total\.edit","finance\.installments\.manage","finance\.payments\.record"\]\.includes\(permission\)/);
  assert.match(page, /currentUser\.roles\.includes\("finance"\) && \["customers\.view", "customers\.manage", "finance\.view", "finance\.total\.edit", "finance\.installments\.manage", "finance\.payments\.record"\]\.includes\(permission\)/);
  assert.doesNotMatch(server, /"(sales|academy|viewer)"/);
});
// Loads the shared sales rules as plain JavaScript, so the arithmetic itself is tested.
const salesPlan = async () => {
  const ts = (await import("typescript")).default;
  const code = ts.transpileModule(await read("../app/sales-plan.ts"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
};

test("puts every sale on its plan line", async () => {
  const { salesProductOf, salesProducts, recordedCourses } = await salesPlan();
  const aba = "تحليل السلوك التطبيقي", obm = "إدارة السلوك التنظيمي", ce = "التعليم المستمر";
  for (const [program, track, delivery, expected] of [
    [aba, "QBA", "مباشر", "aba-live"], [aba, "QASP-S", "مسجل", "aba-rec"], [aba, "ABAT", "مسجل", "abat"],
    [obm, "P", "مسجل", "obm-p-rec"], [obm, "P", "مباشر", "obm-p-live"], [obm, "E", "مسجل", "obm-ec-rec"], [obm, "C", "مباشر", "obm-ec-live"], [obm, "غير محدد", "مسجل", "other"],
    ["تقييم الكفاءة", "غير محدد", "خدمة", "competency"], [ce, "ACT", "مسجل", "act"], [ce, "الاقتصاد السلوكي", "مباشر", "be"], ["الاقتصاد السلوكي", "", "مسجل", "be"],
    [ce, "انتقائية الطعام", "مباشر", "food"], [ce, "دورة PECS", "مسجل", "pecs"], [ce, "دورة قديمة", "مسجل", "ceu"], [ce, "Fact sheet", "مسجل", "ceu"],
  ]) assert.equal(salesProductOf(program, track, delivery), expected, `${program} ${track} ${delivery}`);
  // Every course in the form's list has its own line.
  for (const course of recordedCourses) assert.notEqual(salesProductOf(ce, course, "مسجل"), "ceu", course);
  assert.equal(new Set(salesProducts.map((product) => product.key)).size, salesProducts.length);
});

test("splits months into Sunday–Saturday weeks that match the sales plan", async () => {
  const { monthWeeks } = await salesPlan();
  // The dates in «خطة ديسمبر 26» and «خطة نوفمبر 26».
  assert.deepEqual(monthWeeks("2026-12"), [{ start: 1, end: 5 }, { start: 6, end: 12 }, { start: 13, end: 19 }, { start: 20, end: 26 }, { start: 27, end: 31 }]);
  assert.deepEqual(monthWeeks("2026-11"), [{ start: 1, end: 7 }, { start: 8, end: 14 }, { start: 15, end: 21 }, { start: 22, end: 28 }, { start: 29, end: 30 }]);
  for (let year = 2026; year <= 2028; year++) for (let month = 1; month <= 12; month++) {
    const weeks = monthWeeks(`${year}-${String(month).padStart(2, "0")}`), days = weeks.flatMap(({ start, end }) => Array.from({ length: end - start + 1 }, (_, index) => start + index));
    assert.deepEqual(days, Array.from({ length: new Date(year, month, 0).getDate() }, (_, index) => index + 1));
    assert.ok(weeks.length <= 6);
  }
});

test("counts confirmed sales before tax, less refunds, and keeps pending ones apart", async () => {
  const { summarizeSales } = await salesPlan();
  const summary = summarizeSales([
    { orderId: "A", day: "2026-12-05", product: "abat", amount: 599, pending: false },
    { orderId: "B", day: "2026-12-06", product: "obm-ec-rec", amount: 4817, pending: false },
    { orderId: "C", day: "2026-12-07", product: "act", amount: 800, pending: true },
    { orderId: "B", day: "2026-12-31", product: "obm-ec-rec", amount: -1150, pending: false },
  ], "2026-12");
  assert.equal(summary.achieved, 3709.57); // (599 + 4817 − 1150) ÷ 1.15
  assert.equal(summary.pending, 695.65);
  assert.equal(summary.deals, 2); // B is only partly refunded
  assert.deepEqual(summary.products, { abat: 520.87, "obm-ec-rec": 3188.7 });
  assert.deepEqual(summary.weeks, [520.87, 4188.7, 0, 0, -1000]);
});

test("records who closed and delivered each deal and keeps targets in the managers' hands", async () => {
  const page = await read("../app/page.tsx");
  const intake = await read("../app/api/intake/route.ts");
  const trials = await read("../app/api/trials/route.ts");
  const targets = await read("../app/api/sales-targets/route.ts");
  const operations = await read("../app/api/_lib/operations.ts");
  // Both names are required on the server, for a registration and for a trial that subscribes.
  for (const route of [intake, trials]) assert.match(route, /const sellers ?= ?await readSellers\(db, ?body\);\s*if ?\(!sellers\.ok\) ?return sellers\.response;/);
  assert.match(operations, /if\(!team\.has\(closedBy\)\|\|!team\.has\(deliveredBy\)\)/);
  assert.match(intake, /owner,closed_by_email,delivered_by_email/);
  assert.doesNotMatch(trials, /'غير مسند'/);
  // Writing targets or moving a deal needs the managers' permission; a seller only reads their own rows.
  assert.equal(targets.match(/if \(!can\(auth, "sales\.team\.manage"\)\) return forbidden\(\);/g)?.length, 2);
  assert.match(targets, /if \(!manager\) return forbidden\(\);/);
  assert.match(targets, /const own = deals\.filter\(\(deal\) => deal\.closedBy === auth\.email\);/);
  // Only sale payments count: instalment collections, supervision and seat fees stay out.
  assert.match(targets, /p\.flow_type='sale' AND p\.classification_status IN \('confirmed','pending'\)/);
  assert.match(page, /label="من أتمم الصفقة \*"/);
  assert.match(page, /label="من سلّم العميل \*"/);
  assert.match(page, /\(id === "sales-team" && has\("sales\.team\.manage"\)\)/);
  assert.match(page, /recordedCourses\.map\(\(course\) => <option key=\{course\}>/);
});
test("keeps split installments intact and limits finance to programme prices", async () => {
  const page = await read("../app/page.tsx");
  const finance = await read("../app/api/finance/route.ts");
  const programs = await read("../app/api/programs/route.ts");
  const intake = await read("../app/api/intake/route.ts");
  // The discount, the first payment and the contract total all go through the same protected rebalancing.
  assert.equal(finance.match(/rebalanceOpenInstallments\(open(\.results)?,await splitInstallmentIds\(db,orderId\),remaining(Cents)?\)/g)?.length, 3);
  assert.equal(finance.match(/if\(!plan\)return installmentBalanceConflict\(\);/g)?.length, 3);
  assert.match(finance, /if\(action==="update_contract_total"\)\{\s*if\(!can\(auth,"finance\.total\.edit"\)\|\|!can\(auth,"finance\.installments\.manage"\)\)/);
  assert.match(finance, /if\(action==="split_installment"\)\{\s*if\(!can\(auth,"finance\.installments\.manage"\)\)/);
  assert.match(programs, /if \(!isAdmin && \(!Array\.isArray\(body\.prices\) \|\| Object\.keys\(body\)\.some\(/);
  assert.match(page, /<Programs pricesOnly=\{!currentUser\.roles\.includes\("admin"\)\} \/>/);
  assert.match(page, /<InstallmentSplit installment=\{inst\} saving=\{saving\} save=\{post\} \/>/);
  assert.match(intake, /discountPercent<0\|\|discountPercent>=100/);
  assert.match(intake, /salesNote\.length > 2000/);
});
