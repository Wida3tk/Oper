import { authorize, can, ensureFinanceClassificationSchema, id, operationalDb } from "../_lib/operations";

export const dynamic="force-dynamic";
const cents=(value:unknown)=>Math.round(Number(value||0)*100);
const money=(value:number)=>value/100;
type OpenInstallment = { id: string; amount_cents: number };

async function splitInstallmentIds(db: ReturnType<typeof operationalDb>, orderId: string) {
 const {results}=await db.prepare(`
  SELECT a.entity_id, a.details FROM audit_log a
  WHERE a.action='SPLIT_INSTALLMENT' AND json_extract(a.details,'$.orderId')=?
 `).bind(orderId).all<{entity_id:string;details:string}>();
 const ids=new Set<string>();
 for(const split of results){
  ids.add(split.entity_id);
  const {parts}=JSON.parse(split.details) as {parts:{id:string}[]};
  for(const part of parts) ids.add(part.id);
 }
 return ids;
}

function rebalanceOpenInstallments(open: OpenInstallment[], fixed: Set<string>, remaining: number) {
 const adjustable=open.filter(item=>!fixed.has(item.id));
 const fixedTotal=open.reduce((sum,item)=>sum+(fixed.has(item.id)?item.amount_cents:0),0);
 const available=remaining-fixedTotal;
 if(available<0 || (!adjustable.length && available!==0) ||
   (available>0 && available<adjustable.length)) return null;
 const regular=adjustable.length?Math.floor(available/adjustable.length):0;
 return adjustable.map((item,index)=>({
  id:item.id, amount:index===adjustable.length-1?available-regular*index:regular,
 }));
}

function installmentBalanceConflict(){
 return Response.json({error:"لا يمكن توزيع الرصيد الجديد مع الحفاظ على مبالغ الأقساط المقسّمة. راجع جدول الأقساط."},{status:409});
}
// Business dates are Riyadh days; payment dates use the same noon-UTC form as the date-edit actions.
const riyadhDate=()=>new Date(Date.now()+3*36e5).toISOString().slice(0,10);
const riyadhPaidAt=()=>`${riyadhDate()}T12:00:00.000Z`;
async function ensureFinanceUndoSchema(db:ReturnType<typeof operationalDb>){
 await db.prepare("CREATE TABLE IF NOT EXISTS finance_undo_log(id TEXT PRIMARY KEY,target_audit_id TEXT NOT NULL UNIQUE,order_id TEXT NOT NULL,undone_by_email TEXT NOT NULL,undone_at TEXT NOT NULL)").run();
}
async function ensureWithdrawalSchema(db:ReturnType<typeof operationalDb>){
 await db.prepare("CREATE TABLE IF NOT EXISTS withdrawals(id TEXT PRIMARY KEY,order_id TEXT NOT NULL UNIQUE,reason TEXT NOT NULL,withdrawn_at TEXT NOT NULL,gross_paid REAL NOT NULL,non_refundable_amount REAL NOT NULL DEFAULT 0,refund_amount REAL NOT NULL DEFAULT 0,refund_source TEXT NOT NULL,refund_method TEXT NOT NULL,reference TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'مكتمل',created_by_email TEXT NOT NULL,created_at TEXT NOT NULL)").run();
}
async function ensureOrderPaymentReferenceSchema(db:ReturnType<typeof operationalDb>){
 await db.prepare("CREATE TABLE IF NOT EXISTS order_payment_references(order_id TEXT PRIMARY KEY,reference TEXT NOT NULL,updated_by_email TEXT NOT NULL,updated_at TEXT NOT NULL)").run();
}
function paymentBehavior(installments:Record<string,unknown>[],today:string){
 const paid=installments.filter(x=>x.status==="مدفوع"),overdue=installments.filter(x=>x.status!=="مدفوع"&&String(x.due_date)<today);
 const summary=`${paid.length} قسط مسدد · ${overdue.length} متأخر · ${installments.reduce((sum,x)=>sum+Number(x.reminder_count||0),0)} تذكير مسجل`;
 if(!installments.length)return {label:"جديد",tone:"neutral",summary};
 // Payment default pauses the whole order, so it outranks a majority of committed instalments.
 if(installments.some(x=>String(x.status)==="تطبيق السياسة"))return {label:"تطبيق السياسة",tone:"red",summary};
 const behaviorOf=(x:Record<string,unknown>)=>{const reminders=Number(x.reminder_count||0);if(String(x.status)==="تطبيق السياسة")return "تطبيق السياسة";if(reminders>=4)return "تذكير نهائي";if(reminders===3)return "تذكير ثالث";if(reminders===2)return "تذكير ثاني";if(reminders===1)return "تذكير أول";if(String(x.status)==="موافقة تمديد")return "موافقة تمديد";if(String(x.status)==="متأخر"||String(x.due_date)<today&&String(x.status)!=="مدفوع")return "متأخر";return "ملتزم"};
 const counts=new Map<string,number>();for(const installment of installments){const label=behaviorOf(installment);counts.set(label,(counts.get(label)||0)+1)}
 const priority=["تطبيق السياسة","تذكير نهائي","تذكير ثالث","تذكير ثاني","تذكير أول","متأخر","موافقة تمديد","ملتزم"],label=[...counts].sort((a,b)=>b[1]-a[1]||priority.indexOf(a[0])-priority.indexOf(b[0]))[0]?.[0]||"ملتزم";
 const tone=label==="ملتزم"?"green":label==="تطبيق السياسة"||label==="متأخر"||label==="تذكير نهائي"?"red":label==="تذكير ثالث"||label==="تذكير ثاني"?"purple":"amber";return {label,tone,summary};
}

export async function GET(req:Request){
 const auth=await authorize(req,["finance","viewer"]);if(!auth.ok)return auth.response;
 if(!can(auth,"finance.view"))return Response.json({error:"لا تملكين صلاحية عرض المالية"},{status:403});
 const db=operationalDb();
 // شاشة التحصيل يجب أن تبقى قراءة خالصة. تشغيل ترحيلات CREATE/ALTER هنا
 // كان يستهلك عمليات كتابة مع كل فتح أو تحديث للشاشة.
 const [ordersResult,paymentsResult,installmentsResult,notesResult,undoResult,withdrawalsResult,orderReferencesResult]=await Promise.all([
  db.prepare("SELECT o.id order_id,o.program_id,o.order_type,o.track program_track,o.delivery program_delivery,o.language program_language,o.competency_assessment,o.purchase_source,o.cohort_label,o.payment_plan,o.base_total,o.total stored_total,o.discount_percent,o.status order_status,o.finance_review_status,c.id customer_id,c.name customer_name,c.phone,c.email,p.name program_name,CASE WHEN o.seat_reservation=1 THEN COALESCE((SELECT MAX(r.fee_amount) FROM seat_reservations r WHERE r.order_id=o.id AND r.reservation_kind IN ('حجز مقعد','إشراف','حجز مع تسجيل','حجز مقعد فقط')),0) ELSE 0 END seat_fee,EXISTS(SELECT 1 FROM seat_reservations r WHERE r.order_id=o.id AND r.reservation_kind IN ('حجز مع تسجيل','حجز مقعد فقط') AND r.fee_amount>0) registration_seat_fee FROM orders o JOIN customers c ON c.id=o.customer_id LEFT JOIN programs p ON p.id=o.program_id WHERE c.deleted_at IS NULL ORDER BY CASE o.finance_review_status WHEN 'pending' THEN 0 ELSE 1 END,o.updated_at DESC LIMIT 200").all<Record<string,unknown>>(),
  db.prepare("SELECT pay.id,pay.order_id,pay.amount,pay.due_date,pay.paid_at,pay.status,pay.method,pay.reference,pay.proof_asset_key,pay.flow_type,pay.classification_status,pay.created_at,(SELECT pi.id FROM payment_intents pi WHERE pi.resulting_order_id=pay.order_id AND ABS(pi.amount-pay.amount)<0.001 ORDER BY pi.created_at LIMIT 1) payment_intent_id,(SELECT pi.status FROM payment_intents pi WHERE pi.resulting_order_id=pay.order_id AND ABS(pi.amount-pay.amount)<0.001 ORDER BY pi.created_at LIMIT 1) reconciliation_status FROM payments pay ORDER BY COALESCE(pay.paid_at,pay.created_at) DESC").all<Record<string,unknown>>(),
  db.prepare("SELECT id,order_id,sequence,amount_cents,due_date,status,paid_payment_id,paid_at,reference,reminder_count,first_reminder_at,second_reminder_at,last_reminded_by_email FROM installments ORDER BY order_id,sequence").all<Record<string,unknown>>(),
  db.prepare("SELECT order_id,note,updated_by_email,updated_at FROM finance_notes").all<Record<string,unknown>>(),
  db.prepare("SELECT a.id,a.action,a.entity_type,a.entity_id,a.details,a.created_at FROM audit_log a LEFT JOIN finance_undo_log u ON u.target_audit_id=a.id WHERE u.target_audit_id IS NULL AND a.action IN ('UPDATE_FIRST_PAYMENT','SET_LEGACY_SEAT_FEE','PAY_INSTALLMENT','UPDATE_INSTALLMENT_DUE_DATE','UPDATE_PAYMENT_DATE','UPDATE_PAYMENT_RECORD_DATE','UPDATE_INSTALLMENT_STATUS') ORDER BY a.created_at DESC").all<Record<string,unknown>>()
  ,db.prepare("SELECT * FROM withdrawals ORDER BY created_at DESC").all<Record<string,unknown>>()
  ,db.prepare("SELECT order_id,reference FROM order_payment_references").all<Record<string,unknown>>()
 ]);
 const today=riyadhDate();
 const orders=ordersResult.results.map(order=>{
  const orderPayments=paymentsResult.results.filter(x=>x.order_id===order.order_id);
  // Seat-fee payments are not part of the programme contract, so they don't count towards its paid amount.
  const withdrawal=withdrawalsResult.results.find(x=>x.order_id===order.order_id),grossPaidCents=orderPayments.reduce((sum,x)=>sum+cents(x.amount),0),programPaidCents=orderPayments.filter((x:Record<string,unknown>)=>x.flow_type!=="seat_fee").reduce((sum:number,x:Record<string,unknown>)=>sum+cents(x.amount),0),refundCents=cents(withdrawal?.refund_amount),paidCents=Math.max(programPaidCents-refundCents,0),totalCents=cents(order.stored_total),remainingCents=withdrawal?0:Math.max(totalCents-paidCents,0);
  // A cancelled installment (withdrawal) is never late.
  const orderInstallments=installmentsResult.results.filter(x=>x.order_id===order.order_id).map(x=>({...x,status:x.status==="قادم"?"ملتزم":x.status,amount:money(Number(x.amount_cents)),display_status:x.status!=="مدفوع"&&x.status!=="ملغي"&&String(x.due_date)<today?"متأخر":x.status==="قادم"?"ملتزم":x.status}));
  const note=notesResult.results.find(x=>x.order_id===order.order_id);
  const undo=undoResult.results.map(row=>{try{return {...row,parsed:JSON.parse(String(row.details||"{}"))}}catch{return {...row,parsed:{}}}}).find(row=>row.entity_type==="order"?row.entity_id===order.order_id:row.parsed?.orderId===order.order_id);
  const undoLabels:Record<string,string>={UPDATE_FIRST_PAYMENT:"تعديل الدفعة الأولى",SET_LEGACY_SEAT_FEE:"تعديل رسوم المقعد",PAY_INSTALLMENT:"تسجيل سداد القسط",UPDATE_INSTALLMENT_DUE_DATE:"تعديل تاريخ الاستحقاق",UPDATE_PAYMENT_DATE:"تعديل تاريخ سداد القسط",UPDATE_PAYMENT_RECORD_DATE:"تعديل تاريخ السداد",UPDATE_INSTALLMENT_STATUS:"تعديل حالة السداد"};
  const orderReference=orderReferencesResult.results.find(x=>x.order_id===order.order_id);
  return {...order,total:money(totalCents),gross_paid:money(grossPaidCents),refunded:money(refundCents),paid:money(paidCents),remaining:money(remainingCents),overpayment:money(Math.max(paidCents-totalCents,0)),payments:orderPayments,installments:orderInstallments,order_payment_reference:String(orderReference?.reference||""),withdrawal:withdrawal||null,registration_seat_fee:Boolean(order.registration_seat_fee),payment_behavior:paymentBehavior(orderInstallments.filter((x:Record<string,unknown>)=>x.status!=="ملغي"),today),finance_note:note?.note||"",undo_available:undo?{id:undo.id,action:undo.action,label:undoLabels[String(undo.action)]||"آخر تحديث مالي",created_at:undo.created_at}:null};
 });
 const requestedForecastMonth=new URL(req.url).searchParams.get("forecastMonth")||"",forecastMonth=/^\d{4}-(0[1-9]|1[0-2])$/.test(requestedForecastMonth)?requestedForecastMonth:today.slice(0,7),totalCents=orders.reduce((s,o)=>s+cents(o.total),0),paidCents=orders.reduce((s,o)=>s+cents(o.paid),0),remainingCents=orders.reduce((s,o)=>s+cents(o.remaining),0);
 // An order under «تطبيق السياسة» (payment default) is paused: its open instalments are not expected, only counted as paused.
 const onPolicy=(order:{installments:Record<string,unknown>[]})=>order.installments.some((x:Record<string,unknown>)=>x.status==="تطبيق السياسة");
 const monthOpen=(order:{installments:Record<string,unknown>[]})=>order.installments.filter((item:Record<string,unknown>)=>item.status!=="مدفوع"&&item.status!=="ملغي"&&String(item.due_date||"").startsWith(forecastMonth));
 const pausedItems=orders.flatMap(order=>order.withdrawal||!onPolicy(order)?[]:monthOpen(order));
 const forecastItems=orders.flatMap(order=>order.withdrawal||onPolicy(order)?[]:monthOpen(order).map(item=>{
  const reminders=Number(item.reminder_count||0),status=String(item.status||""),risk=["تطبيق السياسة","إنذار","تذكير نهائي","تذكير ثالث"].includes(status)||reminders>=2,followUp=!risk&&(reminders>=1||status==="موافقة تمديد");
  return {customer_name:order.customer_name,program_name:order.program_name,order_id:order.order_id,installment_id:item.id,amount:Number(item.amount||0),due_date:String(item.due_date),status,reminder_count:reminders,category:risk?"risk":followUp?"follow_up":"expected"};
 })).sort((a,b)=>a.due_date.localeCompare(b.due_date)||b.amount-a.amount);
 const forecast={month:forecastMonth,due:forecastItems.reduce((sum,item)=>sum+item.amount,0),expected:forecastItems.filter(item=>item.category==="expected").reduce((sum,item)=>sum+item.amount,0),follow_up:forecastItems.filter(item=>item.category==="follow_up").reduce((sum,item)=>sum+item.amount,0),risk:forecastItems.filter(item=>item.category==="risk").reduce((sum,item)=>sum+item.amount,0),installments:forecastItems.length,paused:pausedItems.reduce((sum:number,item:Record<string,unknown>)=>sum+Number(item.amount||0),0),paused_installments:pausedItems.length,items:forecastItems.slice(0,10)};
 return Response.json({orders,summary:{total:money(totalCents),paid:money(paidCents),remaining:money(remainingCents),overdue:orders.reduce((s,o)=>s+o.installments.filter(x=>x.display_status==="متأخر").length,0),forecast}});
}

function dueDate(start:string,offset:number){
 const [year,month,day]=start.split("-").map(Number),targetMonth=month-1+offset,targetYear=year+Math.floor(targetMonth/12),normalizedMonth=((targetMonth%12)+12)%12,lastDay=new Date(Date.UTC(targetYear,normalizedMonth+1,0)).getUTCDate();
 return `${targetYear}-${String(normalizedMonth+1).padStart(2,"0")}-${String(Math.min(day,lastDay)).padStart(2,"0")}`;
}

export async function POST(req:Request){
 const auth=await authorize(req,["finance"]);if(!auth.ok)return auth.response;
 const body=await req.json() as Record<string,unknown>,action=String(body.action||""),orderId=String(body.orderId||"");
 if(!orderId)return Response.json({error:"رقم الطلب مطلوب"},{status:400});
 const db=operationalDb(),now=new Date().toISOString();
 // التهيئة لا تُنفّذ إلا قبل عملية تغيير فعلية، وليس عند عرض البيانات.
 await Promise.all([ensureFinanceClassificationSchema(db),ensureFinanceUndoSchema(db),ensureWithdrawalSchema(db),ensureOrderPaymentReferenceSchema(db)]);
 const order=await db.prepare("SELECT id,total,base_total,discount_percent,order_type,purchase_source,finance_review_status FROM orders WHERE id=?").bind(orderId).first<{id:string,total:number;base_total:number;discount_percent:number;order_type:string;purchase_source:string;finance_review_status:string}>();
 if(!order)return Response.json({error:"الطلب غير موجود"},{status:404});
 if(action==="update_order_payment_reference"){
  if(!can(auth,"finance.payments.record"))return Response.json({error:"ليس لديك صلاحية تعديل مرجع السداد"},{status:403});
  const reference=String(body.reference||"").trim();
  if(!/^https?:\/\/\S+$/i.test(reference))return Response.json({error:"رابط مرجع السداد الصحيح مطلوب"},{status:400});
  await db.batch([
   db.prepare("INSERT INTO order_payment_references(order_id,reference,updated_by_email,updated_at) VALUES(?,?,?,?) ON CONFLICT(order_id) DO UPDATE SET reference=excluded.reference,updated_by_email=excluded.updated_by_email,updated_at=excluded.updated_at").bind(orderId,reference,auth.email,now),
   db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'UPDATE_ORDER_PAYMENT_REFERENCE','order',?,?,?)").bind(id("AUD"),auth.email,orderId,JSON.stringify({reference}),now)
  ]);
  return Response.json({ok:true,orderId,reference,updatedBy:auth.email,updatedAt:now});
 }
 const paidRow=await db.prepare("SELECT COALESCE(SUM(amount),0) paid FROM payments WHERE order_id=?").bind(orderId).first<{paid:number}>(),paidCents=cents(paidRow?.paid);
 if(action==="register_withdrawal"){
  if(!can(auth,"finance.payments.record"))return Response.json({error:"تسجيل الانسحاب متاح للمالية فقط"},{status:403});
  const existing=await db.prepare("SELECT id FROM withdrawals WHERE order_id=?").bind(orderId).first();if(existing)return Response.json({error:"تم تسجيل انسحاب لهذا العميل مسبقاً"},{status:409});
  const reason=String(body.reason||"").trim(),withdrawnAt=String(body.withdrawnAt||""),refundSource=String(body.refundSource||""),refundMethod=String(body.refundMethod||"").trim(),reference=String(body.reference||"").trim(),refundCents=cents(body.refundAmount),nonRefundableCents=cents(body.nonRefundableAmount);
  if(!reason||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(withdrawnAt)||!["sale","collection"].includes(refundSource)||!refundMethod||!reference)return Response.json({error:"سبب وتاريخ ومصدر وطريقة ومرجع الاسترداد مطلوبة"},{status:400});
  if(refundCents<0||nonRefundableCents<0||refundCents+nonRefundableCents>paidCents)return Response.json({error:"مجموع المسترد وغير المسترد لا يمكن أن يتجاوز إجمالي المدفوع"},{status:400});
  const withdrawalId=id("WDR"),refundAmount=money(refundCents),nonRefundableAmount=money(nonRefundableCents),grossPaid=money(paidCents),netPaid=money(paidCents-refundCents);
  await db.batch([
   db.prepare("INSERT INTO withdrawals(id,order_id,reason,withdrawn_at,gross_paid,non_refundable_amount,refund_amount,refund_source,refund_method,reference,status,created_by_email,created_at) VALUES(?,?,?,?,?,?,?,?,?,?, 'مكتمل',?,?)").bind(withdrawalId,orderId,reason,withdrawnAt,grossPaid,nonRefundableAmount,refundAmount,refundSource,refundMethod,reference,auth.email,now),
   db.prepare("UPDATE installments SET status='ملغي',updated_at=? WHERE order_id=? AND status!='مدفوع'").bind(now,orderId),
   db.prepare("UPDATE orders SET paid=?,status='منسحب',academy_status='منسحب',updated_at=? WHERE id=?").bind(netPaid,now,orderId),
   db.prepare("UPDATE enrollments SET status='منسحب',updated_at=? WHERE order_id=?").bind(now,orderId),
   // A customer still waiting for the assignment date must not be moved into onboarding later.
   db.prepare("UPDATE seat_reservations SET status='منسحب',updated_at=? WHERE order_id=? AND converted_enrollment_id IS NULL").bind(now,orderId),
   db.prepare("UPDATE workflow_tasks SET status='مكتملة',completed_at=? WHERE entity_id IN (SELECT id FROM enrollments WHERE order_id=?) AND status!='مكتملة'").bind(now,orderId),
   db.prepare("INSERT INTO attention_followups(order_id,state,finance_action_by_email,finance_action_at,updated_at) VALUES(?,'finance_resolved',?,?,?) ON CONFLICT(order_id) DO UPDATE SET state='finance_resolved',finance_action_by_email=excluded.finance_action_by_email,finance_action_at=excluded.finance_action_at,final_action_by_email=NULL,final_action_at=NULL,updated_at=excluded.updated_at").bind(orderId,auth.email,now,now),
   db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'REGISTER_WITHDRAWAL','order',?,?,?)").bind(id("AUD"),auth.email,orderId,JSON.stringify({withdrawalId,reason,withdrawnAt,grossPaid,nonRefundableAmount,refundAmount,refundSource,refundMethod,reference}),now)
  ]);
  return Response.json({ok:true,withdrawalId,status:"منسحب",refundAmount,netPaid});
 }
 const lockedWithdrawal=await db.prepare("SELECT id FROM withdrawals WHERE order_id=?").bind(orderId).first();
 if(lockedWithdrawal&&!['note','update_payment_reference'].includes(action))return Response.json({error:"الملف منسحب ومغلق أمام الإجراءات المالية الجديدة"},{status:409});
 if(action==="undo_last_finance_action"){
  if(!can(auth,"finance.payments.record")||!can(auth,"finance.installments.manage"))return Response.json({error:"ليس لديك صلاحية التراجع عن الإجراءات المالية"},{status:403});
  const target=await db.prepare("SELECT a.id,a.action,a.entity_type,a.entity_id,a.details FROM audit_log a LEFT JOIN finance_undo_log u ON u.target_audit_id=a.id WHERE u.target_audit_id IS NULL AND a.action IN ('UPDATE_FIRST_PAYMENT','SET_LEGACY_SEAT_FEE','PAY_INSTALLMENT','UPDATE_INSTALLMENT_DUE_DATE','UPDATE_PAYMENT_DATE','UPDATE_PAYMENT_RECORD_DATE','UPDATE_INSTALLMENT_STATUS') AND ((a.entity_type='order' AND a.entity_id=?) OR json_extract(a.details,'$.orderId')=?) ORDER BY a.created_at DESC LIMIT 1").bind(orderId,orderId).first<{id:string;action:string;entity_type:string;entity_id:string;details:string}>();
  if(!target)return Response.json({error:"لا يوجد إجراء مالي متاح للتراجع لهذا العميل"},{status:409});
  let details:Record<string,unknown>={};try{details=JSON.parse(target.details||"{}")}catch{}
  const statements=[];
  if(target.action==="UPDATE_INSTALLMENT_DUE_DATE"){
   statements.push(db.prepare("UPDATE installments SET due_date=?,updated_at=? WHERE id=? AND order_id=?").bind(String(details.previousDueDate||""),now,target.entity_id,orderId));
  }else if(target.action==="UPDATE_PAYMENT_DATE"){
   const paymentId=String(details.paymentId||"");if(!paymentId)return Response.json({error:"بيانات التراجع عن تاريخ السداد غير مكتملة"},{status:409});
   statements.push(db.prepare("UPDATE payments SET paid_at=? WHERE id=? AND order_id=?").bind(details.previousPaymentPaidAt||null,paymentId,orderId),db.prepare("UPDATE installments SET paid_at=?,updated_at=? WHERE id=? AND order_id=?").bind(details.previousInstallmentPaidAt||null,now,target.entity_id,orderId));
  }else if(target.action==="UPDATE_PAYMENT_RECORD_DATE"){
   statements.push(db.prepare("UPDATE payments SET paid_at=? WHERE id=? AND order_id=?").bind(details.previousPaidAt||null,target.entity_id,orderId),db.prepare("UPDATE installments SET paid_at=?,updated_at=? WHERE paid_payment_id=? AND order_id=?").bind(details.previousPaidAt||null,now,target.entity_id,orderId));
  }else if(target.action==="UPDATE_INSTALLMENT_STATUS"){
   statements.push(db.prepare("UPDATE installments SET status=?,reminder_count=?,first_reminder_at=?,second_reminder_at=?,last_reminded_by_email=?,updated_at=? WHERE id=? AND order_id=?").bind(String(details.previousStatus||"ملتزم"),Number(details.previousReminderCount||0),details.previousFirstReminderAt||null,details.previousSecondReminderAt||null,details.previousLastRemindedByEmail||null,now,target.entity_id,orderId));
  }else if(target.action==="UPDATE_FIRST_PAYMENT"){
   if((await splitInstallmentIds(db,orderId)).size)
    return Response.json({error:"التراجع عن الدفعة الأولى غير متاح لهذا الطلب بعد تقسيم أقساطه. استخدم تعديل الدفعة الأولى لموازنة الرصيد مع الحفاظ على الأجزاء."},{status:409});
   const paymentId=String(details.paymentId||"");const previousAmount=Number(details.previousAmount||0);
   if(!paymentId)return Response.json({error:"بيانات التراجع عن الدفعة الأولى غير مكتملة"},{status:409});
   const other=await db.prepare("SELECT COALESCE(SUM(amount),0) paid FROM payments WHERE order_id=? AND id!=?").bind(orderId,paymentId).first<{paid:number}>(),restoredPaid=cents(other?.paid)+cents(previousAmount);
   if(details.createdPayment){
    statements.push(db.prepare("DELETE FROM payments WHERE id=? AND order_id=?").bind(paymentId,orderId));
    const previousInstallments=Array.isArray(details.previousOpenInstallments)?details.previousOpenInstallments:[];
    for(const installment of previousInstallments){const item=installment as Record<string,unknown>;if(item.id&&Number.isFinite(Number(item.amount_cents)))statements.push(db.prepare("UPDATE installments SET amount_cents=?,updated_at=? WHERE id=? AND order_id=? AND status!='مدفوع'").bind(Number(item.amount_cents),now,String(item.id),orderId))}
   }
   else statements.push(db.prepare("UPDATE payments SET amount=? WHERE id=? AND order_id=?").bind(previousAmount,paymentId,orderId),db.prepare("UPDATE payment_intents SET amount=?,updated_at=? WHERE resulting_order_id=? AND id=(SELECT id FROM payment_intents WHERE resulting_order_id=? ORDER BY created_at LIMIT 1)").bind(previousAmount,now,orderId,orderId));
   statements.push(db.prepare("UPDATE orders SET paid=?,status=?,updated_at=? WHERE id=?").bind(money(restoredPaid),restoredPaid===cents(order.total)?"مدفوع":restoredPaid>0?"مدفوع جزئياً":"غير مدفوع",now,orderId));
  }else if(target.action==="PAY_INSTALLMENT"){
   const paymentId=String(details.paymentId||"");if(!paymentId)return Response.json({error:"بيانات التراجع عن السداد غير مكتملة"},{status:409});
   const payment=await db.prepare("SELECT amount FROM payments WHERE id=? AND order_id=?").bind(paymentId,orderId).first<{amount:number}>();if(!payment)return Response.json({error:"دفعة السداد لم تعد موجودة"},{status:409});
   const restoredPaid=paidCents-cents(payment.amount);if(restoredPaid<0)return Response.json({error:"تعذر موازنة الرصيد عند التراجع"},{status:409});
   statements.push(db.prepare("UPDATE installments SET status=?,paid_payment_id=?,paid_at=?,reference=?,updated_at=? WHERE id=? AND order_id=?").bind(String(details.previousStatus||"ملتزم"),details.previousPaidPaymentId||null,details.previousPaidAt||null,details.previousReference||null,now,target.entity_id,orderId),db.prepare("DELETE FROM payments WHERE id=? AND order_id=?").bind(paymentId,orderId),db.prepare("UPDATE orders SET paid=?,status=?,updated_at=? WHERE id=?").bind(money(restoredPaid),restoredPaid===cents(order.total)?"مدفوع":restoredPaid>0?"مدفوع جزئياً":"غير مدفوع",now,orderId));
  }else if(target.action==="SET_LEGACY_SEAT_FEE"){
   const previousFeeCents=cents(details.previousSeatFee),currentFeeCents=cents(details.seatFee),deltaCents=previousFeeCents-currentFeeCents;
   const first=await db.prepare("SELECT id,amount FROM payments WHERE order_id=? ORDER BY CASE WHEN flow_type='sale' THEN 0 ELSE 1 END,COALESCE(paid_at,created_at),created_at LIMIT 1").bind(orderId).first<{id:string;amount:number}>();if(!first)return Response.json({error:"لا توجد دفعة يمكن إعادة موازنتها"},{status:409});
   const newTotal=cents(order.total)-deltaCents,newFirst=cents(first.amount)-deltaCents,newPaid=paidCents-deltaCents;if(newTotal<1||newFirst<0||newPaid<0)return Response.json({error:"تعذر موازنة رسوم المقعد عند التراجع"},{status:409});
   statements.push(db.prepare("UPDATE payments SET amount=? WHERE id=?").bind(money(newFirst),first.id),db.prepare("UPDATE orders SET total=?,paid=?,seat_reservation=?,status=?,updated_at=? WHERE id=?").bind(money(newTotal),money(newPaid),previousFeeCents>0?1:0,newPaid===newTotal?"مدفوع":newPaid>0?"مدفوع جزئياً":"غير مدفوع",now,orderId),db.prepare("UPDATE payment_intents SET amount=MAX(amount-?,0),updated_at=? WHERE id=(SELECT id FROM payment_intents WHERE resulting_order_id=? ORDER BY created_at LIMIT 1)").bind(money(deltaCents),now,orderId),db.prepare("UPDATE seat_reservations SET fee_amount=?,updated_at=? WHERE order_id=? AND reservation_kind IN ('حجز مقعد','إشراف')").bind(money(previousFeeCents),now,orderId));
  }
  statements.push(db.prepare("INSERT INTO finance_undo_log(id,target_audit_id,order_id,undone_by_email,undone_at) VALUES(?,?,?,?,?)").bind(id("UND"),target.id,orderId,auth.email,now),db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'UNDO_FINANCE_ACTION','order',?,?,?)").bind(id("AUD"),auth.email,orderId,JSON.stringify({targetAuditId:target.id,targetAction:target.action}),now));
  await db.batch(statements);return Response.json({ok:true,undone:target.action});
 }
 if(["review_legacy_installments","approve_finance_review"].includes(action)){
  if(!can(auth,"finance.installments.manage"))return Response.json({error:"ليس لديك صلاحية مراجعة الأقساط"},{status:403});
  const review=await db.prepare("SELECT finance_review_status FROM orders WHERE id=?").bind(orderId).first<{finance_review_status:string}>();
  if(review?.finance_review_status!=="pending")return Response.json({error:"الطلب لا ينتظر مراجعة المالية"},{status:409});
  const first=await db.prepare("SELECT id FROM payments WHERE order_id=? ORDER BY COALESCE(paid_at,created_at),created_at LIMIT 1").bind(orderId).first<{id:string}>();
  await db.batch([
   db.prepare("UPDATE payments SET flow_type=CASE WHEN ?='إشراف' THEN 'collection' WHEN id=? THEN 'sale' ELSE 'collection' END,classification_status='confirmed' WHERE order_id=?").bind(order.order_type,first?.id||"",orderId),
   db.prepare("UPDATE orders SET finance_review_status='approved',updated_at=? WHERE id=?").bind(now,orderId),
   db.prepare("UPDATE payment_intents SET status='معتمدة',reviewed_by_finance_email=?,reviewed_at=?,updated_at=? WHERE resulting_order_id=?").bind(auth.email,now,now,orderId),
   db.prepare("UPDATE workflow_tasks SET status='مكتملة',completed_at=? WHERE entity_type='payment' AND entity_id IN (SELECT id FROM payments WHERE order_id=?) AND status!='مكتملة'").bind(now,orderId),
   db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'APPROVE_LEGACY_INSTALLMENTS','order',?,'{}',?)").bind(id("AUD"),auth.email,orderId,now)
  ]);
  return Response.json({ok:true});
 }
 if(action==="update_discount_percent"){
  if(!auth.roles.includes("finance")&&!can(auth,"finance.total.edit"))return Response.json({error:"ليس لديك صلاحية تعديل نسبة الخصم"},{status:403});
  const discountPercent=Number(body.discountPercent);
  if(!Number.isFinite(discountPercent)||discountPercent<0||discountPercent>100)return Response.json({error:"نسبة الخصم يجب أن تكون بين 0 و100"},{status:400});
  const previousPercent=Number(order.discount_percent||0),storedBaseCents=cents(order.base_total),derivedBaseCents=previousPercent<100?Math.round(cents(order.total)/(1-previousPercent/100)):cents(order.total),baseCents=storedBaseCents>0?storedBaseCents:derivedBaseCents,newTotalCents=Math.round(baseCents*(1-discountPercent/100));
  if(newTotalCents<paidCents)return Response.json({error:`بعد الخصم يصبح إجمالي العقد أقل من المبلغ المدفوع (${money(paidCents).toFixed(2)} ر.س)`},{status:400});
  const open=await db.prepare("SELECT id,amount_cents FROM installments WHERE order_id=? AND status NOT IN ('مدفوع','ملغي') ORDER BY sequence").bind(orderId).all<OpenInstallment>(),remainingCents=newTotalCents-paidCents,statements=[];
  if(open.results.length){
   const plan=rebalanceOpenInstallments(open.results,await splitInstallmentIds(db,orderId),remainingCents);
   if(!plan)return installmentBalanceConflict();
   for(const item of plan)statements.push(item.amount===0
    ? db.prepare("DELETE FROM installments WHERE id=? AND order_id=?").bind(item.id,orderId)
    : db.prepare("UPDATE installments SET amount_cents=?,updated_at=? WHERE id=? AND order_id=?").bind(item.amount,now,item.id,orderId));
  }
  statements.push(db.prepare("UPDATE orders SET base_total=?,discount_percent=?,total=?,paid=?,status=?,updated_at=? WHERE id=?").bind(money(baseCents),discountPercent,money(newTotalCents),money(paidCents),newTotalCents===paidCents?"مدفوع":paidCents>0?"مدفوع جزئياً":"غير مدفوع",now,orderId),db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'UPDATE_DISCOUNT_PERCENT','order',?,?,?)").bind(id("AUD"),auth.email,orderId,JSON.stringify({orderId,previousPercent,discountPercent,baseTotal:money(baseCents),previousTotal:Number(order.total||0),total:money(newTotalCents),remaining:money(remainingCents),rebalancedInstallments:open.results.length}),now));
  await db.batch(statements);return Response.json({ok:true,discountPercent,total:money(newTotalCents),paid:money(paidCents),remaining:money(remainingCents)});
 }
 if(action==="update_contract_total"){
  if(!can(auth,"finance.total.edit")||!can(auth,"finance.installments.manage"))return Response.json({error:"ليس لديك صلاحية تعديل إجمالي العقد"},{status:403});
  const editable=await db.prepare("SELECT o.id FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.id=? AND o.total>0 AND c.deleted_at IS NULL AND o.status NOT IN ('منسحب','محذوف') AND NOT EXISTS (SELECT 1 FROM withdrawals w WHERE w.order_id=o.id)").bind(orderId).first();
  if(!editable)return Response.json({error:"لا يمكن تعديل إجمالي هذا العقد"},{status:409});
  const programPaid=await db.prepare("SELECT COALESCE(SUM(amount),0) paid FROM payments WHERE order_id=? AND COALESCE(flow_type,'')!='seat_fee'").bind(orderId).first<{paid:number}>();
  const programPaidCents=cents(programPaid?.paid),totalCents=cents(body.total),remaining=totalCents-programPaidCents;
  if(!Number.isSafeInteger(totalCents)||totalCents<=0||remaining<0)return Response.json({error:"أدخلي إجمالياً صحيحاً لا يقل عن الدفعات المسجلة"},{status:400});
  if(totalCents===cents(order.total))return Response.json({ok:true});
  const discount=Number(order.discount_percent||0);
  if(discount>=100)return Response.json({error:"عدّلي نسبة الخصم أولاً؛ الخصم الحالي 100%"},{status:400});
  const openStatus="status NOT IN ('مدفوع','ملغي') AND paid_payment_id IS NULL";
  const {results:open}=await db.prepare(`SELECT id,amount_cents FROM installments WHERE order_id=? AND ${openStatus} ORDER BY sequence`).bind(orderId).all<OpenInstallment>();
  // Parts of a split installment keep their amounts, as they do when the discount or first payment changes.
  const plan=open.length?rebalanceOpenInstallments(open,await splitInstallmentIds(db,orderId),remaining):[];
  if(!plan)return installmentBalanceConflict();
  await db.batch([
   db.prepare("UPDATE orders SET total=?,base_total=?,status=?,updated_at=? WHERE id=?").bind(money(totalCents),money(Math.round(totalCents/(1-discount/100))),remaining===0?"مدفوع":programPaidCents>0?"مدفوع جزئياً":"غير مدفوع",now,orderId),
   ...plan.map(item=>item.amount===0
    ?db.prepare(`UPDATE installments SET status='ملغي',updated_at=? WHERE id=? AND ${openStatus}`).bind(now,item.id)
    :db.prepare(`UPDATE installments SET amount_cents=?,updated_at=? WHERE id=? AND ${openStatus}`).bind(item.amount,now,item.id)),
   db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'UPDATE_CONTRACT_TOTAL','order',?,?,?)").bind(id("AUD"),auth.email,orderId,JSON.stringify({previousTotal:order.total,total:money(totalCents),remaining:money(remaining),installments:open.length}),now),
  ]);
  return Response.json({ok:true});
 }
 if(action==="schedule"){
  if(!can(auth,"finance.total.edit")||!can(auth,"finance.installments.manage"))return Response.json({error:"لا تملكين صلاحية تعديل الإجمالي والأقساط"},{status:403});
  const totalCents=cents(body.total),count=Math.floor(Number(body.count||0)),start=String(body.start||"");
  const regularAmountCents=cents(body.regularAmount),finalAmountCents=cents(body.finalAmount);
  if(totalCents<paidCents)return Response.json({error:"إجمالي العقد لا يمكن أن يكون أقل من الدفعات المسجلة"},{status:400});
  if(count<1||count>36||!/^\d{4}-\d{2}-\d{2}$/.test(start))return Response.json({error:"عدد الأقساط وتاريخ البداية مطلوبان"},{status:400});
  const remaining=totalCents-paidCents;if(remaining<1)return Response.json({error:"إجمالي العقد الحالي يساوي المبلغ المدفوع. عدّلي إجمالي العقد إلى قيمته الكاملة أولاً، ثم أنشئي جدول الأقساط"},{status:400});
  if(finalAmountCents<1||(count>1&&regularAmountCents<1))return Response.json({error:"مبلغ القسط الشهري ومبلغ الدفعة الأخيرة مطلوبان"},{status:400});
  const scheduledTotal=(count>1?(count-1)*regularAmountCents:0)+finalAmountCents;
  if(scheduledTotal!==remaining)return Response.json({error:`مجموع جدول الأقساط يجب أن يساوي المتبقي على العميل (${money(remaining).toFixed(2)} ر.س)`},{status:400});
  const paidSeq=await db.prepare("SELECT COALESCE(MAX(sequence),0) seq FROM installments WHERE order_id=? AND status='مدفوع'").bind(orderId).first<{seq:number}>();
  const statements=[db.prepare("UPDATE orders SET total=?,paid=?,payment_plan='أقساط',status=?,updated_at=? WHERE id=?").bind(money(totalCents),money(paidCents),remaining===0?"مدفوع":paidCents>0?"مدفوع جزئياً":"غير مدفوع",now,orderId),db.prepare("DELETE FROM installments WHERE order_id=? AND status!='مدفوع'").bind(orderId)];
  for(let i=0;i<count;i++)statements.push(db.prepare("INSERT INTO installments(id,order_id,sequence,amount_cents,due_date,status,created_at,updated_at) VALUES(?,?,?,?,?,'قادم',?,?)").bind(id("INS"),orderId,Number(paidSeq?.seq||0)+i+1,i===count-1?finalAmountCents:regularAmountCents,dueDate(start,i),now,now));
  await db.batch(statements);return Response.json({ok:true});
 }
 if(action==="update_first_payment"){
  if(!can(auth,"finance.payments.record"))return Response.json({error:"لا تملكين صلاحية تعديل الدفعة الأولى"},{status:403});
  const amountCents=cents(body.amount);if(amountCents<0||amountCents>cents(order.total))return Response.json({error:"قيمة الدفعة الأولى يجب أن تكون بين صفر وإجمالي عقد البرنامج"},{status:400});
  const first=await db.prepare("SELECT id,amount FROM payments WHERE order_id=? ORDER BY CASE WHEN flow_type='sale' THEN 0 ELSE 1 END,COALESCE(paid_at,created_at),created_at LIMIT 1").bind(orderId).first<{id:string;amount:number}>();
  const paymentId=first?.id||id("PAY"),createdPayment=!first;
  const otherPaid=first?await db.prepare("SELECT COALESCE(SUM(amount),0) paid FROM payments WHERE order_id=? AND id!=?").bind(orderId,first.id).first<{paid:number}>():{paid:0},newPaidCents=cents(otherPaid?.paid)+amountCents;
  if(newPaidCents>cents(order.total))return Response.json({error:"إجمالي الدفعات يتجاوز عقد البرنامج"},{status:400});
  const open=await db.prepare("SELECT id,amount_cents FROM installments WHERE order_id=? AND status NOT IN ('مدفوع','ملغي') ORDER BY sequence").bind(orderId).all<OpenInstallment>(),remainingCents=cents(order.total)-newPaidCents;
  if(remainingCents>0&&!open.results.length){const installmentCount=await db.prepare("SELECT COUNT(*) count FROM installments WHERE order_id=?").bind(orderId).first<{count:number}>();if(Number(installmentCount?.count||0)>0)return Response.json({error:"جميع الأقساط الحالية مسددة؛ لا يمكن تخفيض الدفعة الأولى دون إنشاء استحقاق جديد"},{status:409})}
  const statements=[];
  if(first)statements.push(db.prepare("UPDATE payments SET amount=? WHERE id=?").bind(money(amountCents),paymentId),db.prepare("UPDATE payment_intents SET amount=?,updated_at=? WHERE resulting_order_id=? AND id=(SELECT payment_intent_id FROM (SELECT pi.id payment_intent_id FROM payment_intents pi WHERE pi.resulting_order_id=? ORDER BY pi.created_at LIMIT 1))").bind(money(amountCents),now,orderId,orderId));
  else if(amountCents>0)statements.push(db.prepare("INSERT INTO payments(id,order_id,amount,paid_at,status,method,reference,flow_type,classification_status,created_at) VALUES(?,?,?,?,?,?,?,'sale',?,?)").bind(paymentId,orderId,money(amountCents),riyadhPaidAt(),"مسجلة",String(order.purchase_source||"غير محدد"),"",order.finance_review_status==="approved"?"confirmed":"pending",now));
  statements.push(db.prepare("UPDATE orders SET paid=?,status=?,updated_at=? WHERE id=?").bind(money(newPaidCents),newPaidCents===cents(order.total)?"مدفوع":newPaidCents>0?"مدفوع جزئياً":"غير مدفوع",now,orderId));
  if(open.results.length){
   const plan=rebalanceOpenInstallments(open.results,await splitInstallmentIds(db,orderId),remainingCents);
   if(!plan)return installmentBalanceConflict();
   for(const item of plan)statements.push(item.amount===0
    ? db.prepare("DELETE FROM installments WHERE id=? AND order_id=?").bind(item.id,orderId)
    : db.prepare("UPDATE installments SET amount_cents=?,updated_at=? WHERE id=? AND order_id=?").bind(item.amount,now,item.id,orderId));
  }
  statements.push(db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'UPDATE_FIRST_PAYMENT','order',?,?,?)").bind(id("AUD"),auth.email,orderId,JSON.stringify({paymentId,previousAmount:Number(first?.amount||0),amount:money(amountCents),orderId,createdPayment:createdPayment&&amountCents>0,previousOpenInstallments:open.results.map(item=>({id:item.id,amount_cents:item.amount_cents})),rebalancedInstallments:open.results.length}),now));
  await db.batch(statements);
  return Response.json({ok:true,paid:money(newPaidCents),remaining:money(cents(order.total)-newPaidCents)});
 }
 if(["separate_legacy_seat_fee","set_legacy_seat_fee"].includes(action)){
  if(!can(auth,"finance.total.edit")||!can(auth,"finance.payments.record"))return Response.json({error:"ليس لديك صلاحية فصل رسوم المقعد"},{status:403});
  // This tool moves a fee out of an old contract total; fees recorded at registration were never inside it.
  if(await db.prepare("SELECT 1 FROM seat_reservations WHERE order_id=? AND reservation_kind IN ('حجز مع تسجيل','حجز مقعد فقط') AND fee_amount>0").bind(orderId).first())return Response.json({error:"رسوم المقعد مسجلة من نموذج التسجيل ومنفصلة عن قيمة البرنامج، فلا تُعدّل من هنا"},{status:409});
  const feeCents=cents(body.seatFee);
  if(feeCents<1)return Response.json({error:"قيمة رسوم المقعد مطلوبة"},{status:400});
  const details=await db.prepare("SELECT o.id,o.customer_id,o.program_id,o.total,o.seat_reservation,(SELECT COALESCE(MAX(r.fee_amount),0) FROM seat_reservations r WHERE r.order_id=o.id AND r.reservation_kind IN ('حجز مقعد','إشراف')) seat_fee FROM orders o WHERE o.id=?").bind(orderId).first<{id:string;customer_id:string;program_id:string;total:number;seat_reservation:number;seat_fee:number}>();
  if(!details)return Response.json({error:"الطلب غير موجود"},{status:404});
  const first=await db.prepare("SELECT id,amount FROM payments WHERE order_id=? ORDER BY CASE WHEN flow_type='sale' THEN 0 ELSE 1 END,COALESCE(paid_at,created_at),created_at LIMIT 1").bind(orderId).first<{id:string;amount:number}>();
  if(!first)return Response.json({error:"لا توجد دفعة يمكن فصل رسوم المقعد منها"},{status:409});
  const previousFeeCents=cents(details.seat_fee),deltaCents=feeCents-previousFeeCents,totalCents=cents(details.total),firstCents=cents(first.amount);
  const existingReservation=await db.prepare("SELECT id FROM seat_reservations WHERE order_id=? AND reservation_kind IN ('حجز مقعد','إشراف') ORDER BY created_at LIMIT 1").bind(orderId).first<{id:string}>();
  const newTotalCents=totalCents-deltaCents,newFirstCents=firstCents-deltaCents,newPaidCents=paidCents-deltaCents;
  if(newFirstCents<0)return Response.json({error:"الفرق في رسوم المقعد لا يمكن أن يتجاوز أول دفعة مسجلة"},{status:400});
  if(newPaidCents<0||newTotalCents<1||newTotalCents<newPaidCents)return Response.json({error:"تعذر تعديل الرسوم لأن البيانات المالية الحالية غير متوازنة"},{status:409});
  const statements=[
   db.prepare("UPDATE payments SET amount=? WHERE id=?").bind(money(newFirstCents),first.id),
   db.prepare("UPDATE orders SET total=?,paid=?,seat_reservation=1,status=?,updated_at=? WHERE id=?").bind(money(newTotalCents),money(newPaidCents),newPaidCents===newTotalCents?"مدفوع":newPaidCents>0?"مدفوع جزئياً":"غير مدفوع",now,orderId),
   db.prepare("UPDATE payment_intents SET amount=MAX(amount-?,0),updated_at=? WHERE id=(SELECT id FROM payment_intents WHERE resulting_order_id=? ORDER BY created_at LIMIT 1)").bind(money(deltaCents),now,orderId),
   db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'SET_LEGACY_SEAT_FEE','order',?,?,?)").bind(id("AUD"),auth.email,orderId,JSON.stringify({previousSeatFee:money(previousFeeCents),seatFee:money(feeCents),difference:money(deltaCents),previousTotal:money(totalCents),newProgramTotal:money(newTotalCents),previousFirstPayment:money(firstCents),newFirstPayment:money(newFirstCents)}),now)
  ];
  if(existingReservation)statements.splice(3,0,db.prepare("UPDATE seat_reservations SET fee_amount=?,status='تم التحويل',confirmed_at=COALESCE(confirmed_at,?),updated_at=? WHERE id=?").bind(money(feeCents),now,now,existingReservation.id));
  else statements.splice(3,0,db.prepare("INSERT INTO seat_reservations(id,customer_id,program_id,order_id,fee_amount,status,reservation_kind,confirmed_at,created_at,updated_at) VALUES(?,?,?,?,?,'تم التحويل','حجز مقعد',?,?,?)").bind(id("RSV"),details.customer_id,details.program_id,orderId,money(feeCents),now,now,now));
  await db.batch(statements);
  return Response.json({ok:true,seatFee:money(feeCents),total:money(newTotalCents),paid:money(newPaidCents),remaining:money(newTotalCents-newPaidCents)});
 }
 if(action==="split_installment"){
  if(!can(auth,"finance.installments.manage"))return Response.json({error:"ليس لديك صلاحية تقسيم الأقساط"},{status:403});
  const installmentId=String(body.installmentId||"");
  const parts=Array.isArray(body.parts)?body.parts.map(part=>({
   id:id("INS"), amount:typeof part?.amount==="string"&&/^\d{1,10}(?:\.\d{1,2})?$/.test(part.amount)?cents(part.amount):0,
   date:String(part?.date||"")
  })):[];
  const validDate=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&
   Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
  if(parts.length<2||parts.length>24||parts.some(part=>part.amount<=0||!validDate(part.date)))
   return Response.json({error:"أدخل من جزأين إلى 24 جزءًا بمبالغ موجبة وتواريخ صحيحة"},{status:400});
  const originalAmount=parts.reduce((sum,part)=>sum+part.amount,0);
  const [updated]=await db.batch([
   db.prepare(`UPDATE installments SET amount_cents=?,due_date=?,updated_at=?
    WHERE id=? AND order_id=? AND amount_cents=? AND status NOT IN ('مدفوع','ملغي') AND paid_payment_id IS NULL
    AND NOT EXISTS(SELECT 1 FROM withdrawals WHERE order_id=?)`)
    .bind(parts[0].amount,parts[0].date,now,installmentId,orderId,originalAmount,orderId),
   db.prepare(`INSERT INTO installments(id,order_id,sequence,amount_cents,due_date,status,created_at,updated_at)
    SELECT json_extract(part.value,'$.id'),?,seq.last+CAST(part.key AS INTEGER)+1,
     json_extract(part.value,'$.amount'),json_extract(part.value,'$.date'),'قادم',?,?
    FROM json_each(?) part CROSS JOIN (SELECT COALESCE(MAX(sequence),0) last FROM installments WHERE order_id=?) seq
    WHERE changes()=1`).bind(orderId,now,now,JSON.stringify(parts.slice(1)),orderId),
   db.prepare(`INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at)
    SELECT ?,?,'SPLIT_INSTALLMENT','installment',?,?,? WHERE EXISTS(SELECT 1 FROM installments WHERE id=?)`)
    .bind(id("AUD"),auth.email,installmentId,JSON.stringify({orderId,originalAmount,parts}),now,parts[1].id),
  ]);
  if(!updated.meta.changes)return Response.json({error:"القسط غير متاح للتقسيم أو مجموع الأجزاء لا يطابق قيمته الحالية"},{status:409});
  return Response.json({ok:true});
 }
 if(action==="pay_installment"){
  if(!can(auth,"finance.payments.record"))return Response.json({error:"لا تملكين صلاحية تسجيل الدفعات والمراجع"},{status:403});
  const installmentId=String(body.installmentId||""),method=String(body.method||"").trim(),reference=String(body.reference||"").trim();
  const installment=await db.prepare("SELECT id,amount_cents,status,paid_payment_id,paid_at,reference FROM installments WHERE id=? AND order_id=?").bind(installmentId,orderId).first<{id:string,amount_cents:number,status:string;paid_payment_id:string|null;paid_at:string|null;reference:string|null}>();
  if(!installment||installment.status==="مدفوع")return Response.json({error:"القسط غير متاح للسداد"},{status:409});
  if(!method||!reference)return Response.json({error:"وسيلة الدفع والرقم المرجعي مطلوبان"},{status:400});
  const totalCents=cents(order.total);if(paidCents+installment.amount_cents>totalCents)return Response.json({error:"هذه الدفعة تتجاوز المتبقي على العميل"},{status:400});
  const paymentId=id("PAY"),newPaid=paidCents+installment.amount_cents;
  const paymentStatements=[db.prepare("INSERT INTO payments(id,order_id,amount,paid_at,status,method,reference,flow_type,classification_status,created_at) VALUES(?,?,CASE WHEN EXISTS(SELECT 1 FROM installments WHERE id=? AND order_id=? AND amount_cents=? AND status NOT IN ('مدفوع','ملغي') AND paid_payment_id IS NULL) THEN ? END,?,?,?,?,'collection','confirmed',?)").bind(paymentId,orderId,installmentId,orderId,installment.amount_cents,money(installment.amount_cents),riyadhPaidAt(),"مسجلة",method,reference,now),db.prepare("UPDATE installments SET status='مدفوع',paid_payment_id=?,paid_at=?,reference=?,updated_at=? WHERE id=?").bind(paymentId,riyadhPaidAt(),reference,now,installmentId),db.prepare("UPDATE orders SET paid=?,status=?,updated_at=? WHERE id=?").bind(money(newPaid),newPaid===totalCents?"مدفوع":"مدفوع جزئياً",now,orderId),db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'PAY_INSTALLMENT','installment',?,?,?)").bind(id("AUD"),auth.email,installmentId,JSON.stringify({orderId,paymentId,amount:money(installment.amount_cents),reference,previousStatus:installment.status,previousPaidPaymentId:installment.paid_payment_id,previousPaidAt:installment.paid_at,previousReference:installment.reference}),now)];
  const attention=await db.prepare("SELECT state FROM attention_followups WHERE order_id=?").bind(orderId).first<{state:string}>();
  if(installment.status==="تطبيق السياسة"||attention?.state==="waiting_finance")paymentStatements.push(db.prepare("INSERT INTO attention_followups(order_id,state,finance_action_by_email,finance_action_at,updated_at) VALUES(?,'finance_resolved',?,?,?) ON CONFLICT(order_id) DO UPDATE SET state='finance_resolved',finance_action_by_email=excluded.finance_action_by_email,finance_action_at=excluded.finance_action_at,updated_at=excluded.updated_at").bind(orderId,auth.email,now,now));
  await db.batch(paymentStatements);
  return Response.json({ok:true});
 }
 if(action==="remind_installment"){
  if(!can(auth,"finance.installments.manage"))return Response.json({error:"ليس لديك صلاحية متابعة الأقساط"},{status:403});
  const installmentId=String(body.installmentId||"");
  const installment=await db.prepare("SELECT id,status,reminder_count FROM installments WHERE id=? AND order_id=?").bind(installmentId,orderId).first<{id:string;status:string;reminder_count:number}>();
  if(!installment||installment.status==="مدفوع")return Response.json({error:"القسط غير متاح للتذكير"},{status:409});
  const nextCount=Math.min(Number(installment.reminder_count||0)+1,2);
  if(Number(installment.reminder_count||0)>=2)return Response.json({error:"تم تسجيل التذكيرين لهذا القسط مسبقاً"},{status:409});
  await db.batch([
   db.prepare("UPDATE installments SET reminder_count=?,first_reminder_at=CASE WHEN ?=1 THEN ? ELSE first_reminder_at END,second_reminder_at=CASE WHEN ?=2 THEN ? ELSE second_reminder_at END,last_reminded_by_email=?,status=?,updated_at=? WHERE id=? AND order_id=?").bind(nextCount,nextCount,now,nextCount,now,auth.email,nextCount===1?"تذكير أول":"تذكير ثانٍ",now,installmentId,orderId),
   db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'RECORD_INSTALLMENT_REMINDER','installment',?,?,?)").bind(id("AUD"),auth.email,installmentId,JSON.stringify({orderId,reminderNumber:nextCount}),now)
  ]);
  return Response.json({ok:true,reminderCount:nextCount});
 }
 if(action==="update_installment_due_date"){
  if(!can(auth,"finance.installments.manage"))return Response.json({error:"ليس لديك صلاحية تعديل تاريخ الاستحقاق"},{status:403});
  const installmentId=String(body.installmentId||""),dueDateValue=String(body.dueDate||"");
  if(!/^\d{4}-\d{2}-\d{2}$/.test(dueDateValue))return Response.json({error:"تاريخ الاستحقاق غير صالح"},{status:400});
  const installment=await db.prepare("SELECT id,due_date FROM installments WHERE id=? AND order_id=?").bind(installmentId,orderId).first<{id:string;due_date:string}>();
  if(!installment)return Response.json({error:"القسط غير موجود"},{status:404});
  if(installment.due_date===dueDateValue)return Response.json({ok:true,unchanged:true});
  await db.batch([
   db.prepare("UPDATE installments SET due_date=?,updated_at=? WHERE id=? AND order_id=?").bind(dueDateValue,now,installmentId,orderId),
   db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'UPDATE_INSTALLMENT_DUE_DATE','installment',?,?,?)").bind(id("AUD"),auth.email,installmentId,JSON.stringify({orderId,previousDueDate:installment.due_date,dueDate:dueDateValue}),now)
  ]);
  return Response.json({ok:true,dueDate:dueDateValue});
 }
 if(action==="update_payment_date"){
  if(!can(auth,"finance.payments.record"))return Response.json({error:"ليس لديك صلاحية تعديل تاريخ السداد الفعلي"},{status:403});
  const installmentId=String(body.installmentId||""),paymentDate=String(body.paymentDate||"");
  if(!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate))return Response.json({error:"تاريخ السداد الفعلي غير صالح"},{status:400});
  const installment=await db.prepare("SELECT id,paid_payment_id,paid_at,status FROM installments WHERE id=? AND order_id=?").bind(installmentId,orderId).first<{id:string;paid_payment_id:string|null;paid_at:string|null;status:string}>();
  if(!installment||installment.status!=="مدفوع"||!installment.paid_payment_id)return Response.json({error:"لا توجد دفعة مسجلة لهذا القسط"},{status:409});
  const payment=await db.prepare("SELECT paid_at FROM payments WHERE id=? AND order_id=?").bind(installment.paid_payment_id,orderId).first<{paid_at:string|null}>();
  if(!payment)return Response.json({error:"سجل الدفعة غير موجود"},{status:404});
  const paidAt=`${paymentDate}T12:00:00.000Z`;
  if(String(payment.paid_at||"").slice(0,10)===paymentDate&&String(installment.paid_at||"").slice(0,10)===paymentDate)return Response.json({ok:true,unchanged:true});
  await db.batch([
   db.prepare("UPDATE payments SET paid_at=? WHERE id=? AND order_id=?").bind(paidAt,installment.paid_payment_id,orderId),
   db.prepare("UPDATE installments SET paid_at=?,updated_at=? WHERE id=? AND order_id=?").bind(paidAt,now,installmentId,orderId),
   db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'UPDATE_PAYMENT_DATE','installment',?,?,?)").bind(id("AUD"),auth.email,installmentId,JSON.stringify({orderId,paymentId:installment.paid_payment_id,previousPaymentPaidAt:payment.paid_at,previousInstallmentPaidAt:installment.paid_at,paymentDate:paidAt}),now)
  ]);
  return Response.json({ok:true,paymentDate:paidAt});
 }
 if(action==="update_payment_record_date"){
  if(!can(auth,"finance.payments.record"))return Response.json({error:"ليس لديك صلاحية تعديل تاريخ السداد"},{status:403});
  const paymentId=String(body.paymentId||""),paymentDate=String(body.paymentDate||"");
  if(!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate))return Response.json({error:"تاريخ السداد غير صالح"},{status:400});
  const payment=await db.prepare("SELECT id,paid_at FROM payments WHERE id=? AND order_id=?").bind(paymentId,orderId).first<{id:string;paid_at:string|null}>();
  if(!payment)return Response.json({error:"سجل الدفعة غير موجود"},{status:404});
  const paidAt=`${paymentDate}T12:00:00.000Z`;
  if(String(payment.paid_at||"").slice(0,10)===paymentDate)return Response.json({ok:true,unchanged:true});
  await db.batch([
   db.prepare("UPDATE payments SET paid_at=? WHERE id=? AND order_id=?").bind(paidAt,paymentId,orderId),
   db.prepare("UPDATE installments SET paid_at=?,updated_at=? WHERE paid_payment_id=? AND order_id=?").bind(paidAt,now,paymentId,orderId),
   db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'UPDATE_PAYMENT_RECORD_DATE','payment',?,?,?)").bind(id("AUD"),auth.email,paymentId,JSON.stringify({orderId,previousPaidAt:payment.paid_at,paymentDate:paidAt}),now)
  ]);
  return Response.json({ok:true,paymentDate:paidAt});
 }
 if(action==="installment_status"){
  if(!can(auth,"finance.installments.manage"))return Response.json({error:"لا تملكين صلاحية متابعة الأقساط"},{status:403});
  const installmentId=String(body.installmentId||""),status=String(body.status||"");
  if(!["ملتزم","تذكير أول","تذكير ثاني","تذكير ثالث","تذكير نهائي","موافقة تمديد","تطبيق السياسة","متأخر"].includes(status))return Response.json({error:"حالة السداد غير صالحة"},{status:400});
  const installment=await db.prepare("SELECT status,reminder_count,first_reminder_at,second_reminder_at,last_reminded_by_email FROM installments WHERE id=? AND order_id=?").bind(installmentId,orderId).first<{status:string;reminder_count:number;first_reminder_at:string|null;second_reminder_at:string|null;last_reminded_by_email:string|null}>();
  if(!installment)return Response.json({error:"القسط غير موجود"},{status:404});
  const reminderCount=status==="تذكير أول"?1:status==="تذكير ثاني"?2:status==="تذكير ثالث"?3:status==="تذكير نهائي"?4:null;
  if(reminderCount)await db.prepare("UPDATE installments SET status=?,reminder_count=MAX(COALESCE(reminder_count,0),?),first_reminder_at=CASE WHEN first_reminder_at IS NULL THEN ? ELSE first_reminder_at END,second_reminder_at=CASE WHEN ?>=2 AND second_reminder_at IS NULL THEN ? ELSE second_reminder_at END,last_reminded_by_email=?,updated_at=? WHERE id=? AND order_id=? AND status!='مدفوع'").bind(status,reminderCount,now,reminderCount,now,auth.email,now,installmentId,orderId).run();
  else await db.prepare("UPDATE installments SET status=?,updated_at=? WHERE id=? AND order_id=? AND status!='مدفوع'").bind(status,now,installmentId,orderId).run();
  const followup=await db.prepare("SELECT state FROM attention_followups WHERE order_id=?").bind(orderId).first<{state:string}>();
  if(status==="تطبيق السياسة"&&installment.status!=="تطبيق السياسة"){
   await db.prepare("INSERT INTO attention_followups(order_id,state,updated_at) VALUES(?,'needs_operations',?) ON CONFLICT(order_id) DO UPDATE SET state='needs_operations',first_action_by_email=NULL,first_action_at=NULL,finance_action_by_email=NULL,finance_action_at=NULL,final_action_by_email=NULL,final_action_at=NULL,updated_at=excluded.updated_at").bind(orderId,now).run();
  }else if(status!=="تطبيق السياسة"&&(installment.status==="تطبيق السياسة"||followup?.state==="waiting_finance")){
   await db.prepare("INSERT INTO attention_followups(order_id,state,finance_action_by_email,finance_action_at,updated_at) VALUES(?,'finance_resolved',?,?,?) ON CONFLICT(order_id) DO UPDATE SET state='finance_resolved',finance_action_by_email=excluded.finance_action_by_email,finance_action_at=excluded.finance_action_at,updated_at=excluded.updated_at").bind(orderId,auth.email,now,now).run();
  }
  await db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'UPDATE_INSTALLMENT_STATUS','installment',?,?,?)").bind(id("AUD"),auth.email,installmentId,JSON.stringify({orderId,previousStatus:installment.status,status,previousReminderCount:Number(installment.reminder_count||0),previousFirstReminderAt:installment.first_reminder_at,previousSecondReminderAt:installment.second_reminder_at,previousLastRemindedByEmail:installment.last_reminded_by_email}),now).run();
  return Response.json({ok:true});
 }
 if(action==="note"){
  const note=String(body.note||"").trim();await db.prepare("INSERT INTO finance_notes(order_id,note,updated_by_email,updated_at) VALUES(?,?,?,?) ON CONFLICT(order_id) DO UPDATE SET note=excluded.note,updated_by_email=excluded.updated_by_email,updated_at=excluded.updated_at").bind(orderId,note,auth.email,now).run();return Response.json({ok:true});
 }
 return Response.json({error:"الإجراء المالي غير صالح"},{status:400});
}
