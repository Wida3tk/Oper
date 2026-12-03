import { authorize, cleanContact, ensureCustomerNotesTable, ensureDirectProgramSchema, ensureFinanceClassificationSchema, findExistingCustomers, id, nextOrderNumber, operationalDb, readSellers } from "../_lib/operations";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = await authorize(req, ["sales", "finance"]);
  if (!auth.ok) return auth.response;
  const db = operationalDb();
  await ensureFinanceClassificationSchema(db);
  await ensureDirectProgramSchema(db);
  const { results } = await db.prepare("SELECT p.*,pr.name program_name,pi.id payment_intent_id,pi.amount,pi.method,pi.status payment_status FROM prospects p LEFT JOIN programs pr ON pr.id=p.intended_program_id LEFT JOIN payment_intents pi ON pi.prospect_id=p.id ORDER BY p.created_at DESC LIMIT 100").all();
  return Response.json({ prospects: results });
}

export async function POST(req: Request) {
  const auth = await authorize(req, ["sales"]);
  if (!auth.ok) return auth.response;
  const body = await req.json() as Record<string, unknown>;
  const salesNote = String(body.salesNote ?? "").trim();
  if (salesNote.length > 2000) return Response.json({ error: "ملاحظة المبيعات تتجاوز 2000 حرف" }, { status: 400 });
  const mode = String(body.mode || "payment");
  const { name, phone, email } = cleanContact(body);
  const programId = String(body.programId || "");
  if (!name || !phone || !email || !programId) return Response.json({ error: "الاسم والجوال والبريد والبرنامج مطلوبة" }, { status: 400 });
  if(!/^00[1-9]\d{8,14}$/.test(phone))return Response.json({error:"رقم الجوال يجب أن يبدأ بمفتاح الدولة، مثال: 009665xxxxxxxx"},{status:400});
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return Response.json({error:"صيغة البريد الإلكتروني غير صحيحة"},{status:400});
  const journey=String(body.journey||"اشتراك");
  const track=String(body.track||"").trim(),requestedDelivery=String(body.delivery||"").trim(),requestedLanguage=String(body.language||"").trim();
  let cohort=String(body.cohort||"").trim(),startDate=String(body.startDate||"").trim(),assignmentDate=String(body.assignmentDate||"").trim();
  const db = operationalDb();
  await ensureFinanceClassificationSchema(db);
  await ensureDirectProgramSchema(db);
  await db.prepare("CREATE TABLE IF NOT EXISTS intake_submissions(submission_key TEXT PRIMARY KEY,actor_email TEXT NOT NULL,resulting_customer_id TEXT,resulting_order_id TEXT,status TEXT NOT NULL DEFAULT 'processing',created_at TEXT NOT NULL,updated_at TEXT NOT NULL)").run();
  const submissionKey=String(body.submissionKey||"").trim();
  if(!submissionKey||submissionKey.length>100)return Response.json({error:"تعذر التحقق من عملية التسجيل. حدّث الصفحة وأعد المحاولة"},{status:400});
  const previous=await db.prepare("SELECT resulting_customer_id customer_id,resulting_order_id order_id,status FROM intake_submissions WHERE submission_key=?").bind(submissionKey).first<{customer_id:string;order_id:string;status:string}>();
  if(previous)return Response.json({ok:true,duplicatePrevented:true,customerId:previous.customer_id,orderId:previous.order_id,status:"تم تسجيل الطلب مسبقًا"},{status:200});
  const program = await db.prepare("SELECT id,name,program_kind kind,default_trial_days trial_days FROM programs WHERE id=? AND active=1").bind(programId).first<{ id: string; name: string; kind:string; trial_days: number }>();
  if (!program) return Response.json({ error: "البرنامج غير متاح" }, { status: 404 });
  const isSupervision=program.name.includes("الإشراف"),isCompetencyService=program.name.includes("تقييم الكفاءة"),isStandaloneService=isSupervision||isCompetencyService;
  // Supervision has no cohort or schedule: it goes straight to onboarding.
  if(isSupervision){cohort="";startDate="";assignmentDate=""}
  const delivery=isSupervision?"مباشر":isCompetencyService?"خدمة":requestedDelivery,language=isStandaloneService?"":requestedLanguage;
  if(!isStandaloneService&&!delivery)return Response.json({error:"نمط البرنامج مطلوب"},{status:400});
  if(isStandaloneService&&mode==="trial")return Response.json({error:"الخدمات المستقلة لا تدعم نوع التجربة"},{status:400});
  if(!isStandaloneService&&!["اشتراك","تجربة"].includes(journey))return Response.json({error:"نوع الاشتراك غير صالح"},{status:400});
  const isObm=program.name.includes("إدارة السلوك التنظيمي");
  if(isObm&&!isSupervision&&!language)return Response.json({error:"اللغة مطلوبة لبرنامج إدارة السلوك التنظيمي"},{status:400});
  const orderLanguage=isObm?language:"";
  const isAbat=program.name.includes("تحليل السلوك التطبيقي")&&track.toUpperCase()==="ABAT";
  const competencyAssessment=body.competencyAssessment===true;
  if(competencyAssessment&&!isAbat)return Response.json({error:"إضافة تقييم الكفاءة متاحة فقط لمسار ABAT"},{status:400});
  const source = String(body.source || "عصارة"),isAsara=source==="عصارة";
  const isDirectProgram=isSupervision||(!isCompetencyService&&delivery==="مباشر");
  const seatReservationEligible=isSupervision||(delivery==="مباشر"&&["تحليل السلوك التطبيقي","إدارة السلوك التنظيمي"].some(name=>program.name.includes(name)));
  const hasSeatReservation=body.seatReserved===true&&seatReservationEligible;
  const seatBookingType=hasSeatReservation?(isSupervision?"حجز مع تسجيل":String(body.seatBookingType||"حجز مع تسجيل")):"";
  const seatOnly=hasSeatReservation&&seatBookingType==="حجز مقعد فقط";
  const autoAsara=isAsara&&!isSupervision&&!hasSeatReservation;
  if(hasSeatReservation&&!seatReservationEligible)return Response.json({error:"حجز المقعد متاح فقط للبرامج المؤهلة بالنمط المباشر"},{status:400});
  // Live programmes with a cohort and assignment date; supervision has neither.
  const isScheduled=!isSupervision&&((!isAsara&&isDirectProgram)||hasSeatReservation);
  if(isScheduled){
   if(!cohort||!/^\d{4}-\d{2}-\d{2}$/.test(startDate)||!/^\d{4}-\d{2}-\d{2}$/.test(assignmentDate))return Response.json({error:"اسم الدفعة وتاريخ البدء وتاريخ الإسناد مطلوبة للبرنامج المباشر"},{status:400});
   if(assignmentDate>startDate)return Response.json({error:"تاريخ الإسناد يجب أن يكون في تاريخ بدء البرنامج أو قبله"},{status:400});
  }
  const now = new Date().toISOString();
  const prospectId = id("PRO");
  const noteStatement = (customerId: string) => db.prepare(
    "INSERT INTO customer_notes(id,customer_id,note,created_by_email,created_at) VALUES(?,?,?,?,?)",
  ).bind(id("NOT"), customerId, salesNote, auth.email, now);
  if (salesNote) await ensureCustomerNotesTable(db);

  if (mode === "trial") {
    if (program.trial_days < 1) return Response.json({ error: "يجب تحديد مدة تجربة لهذا البرنامج أولاً" }, { status: 409 });
    const existing = (await findExistingCustomers(db, phone, email))[0];
    const customerId = existing?.id || id("CUS");
    if(existing){const recentTrial=await db.prepare("SELECT id FROM program_trials WHERE customer_id=? AND program_id=? AND created_at>=datetime('now','-10 minutes') ORDER BY created_at DESC LIMIT 1").bind(customerId,programId).first<{id:string}>();if(recentTrial)return Response.json({error:"تم تسجيل تجربة لهذا العميل في البرنامج قبل قليل"},{status:409})}
    const trialId = id("TRY");
    const endsAt = new Date(Date.now() + program.trial_days * 86400000).toISOString();
    const statements = [
      db.prepare("INSERT INTO intake_submissions(submission_key,actor_email,resulting_customer_id,status,created_at,updated_at) VALUES(?,?,?,'completed',?,?)").bind(submissionKey,auth.email,customerId,now,now),
      db.prepare("INSERT INTO prospects(id,name,phone,email,intended_program_id,status,created_by_email,converted_customer_id,created_at,updated_at) VALUES(?,?,?,?,?,'تحول إلى تجربة',?,?,?,?)").bind(prospectId,name,phone,email,programId,auth.email,customerId,now,now),
      db.prepare("INSERT INTO program_trials(id,customer_id,program_id,status,starts_at,ends_at,granted_by_sales_email,created_at,updated_at) VALUES(?,?,?,'فعالة',?,?,?,?,?)").bind(trialId,customerId,programId,now,endsAt,auth.email,now,now),
      db.prepare("INSERT INTO workflow_tasks(id,entity_type,entity_id,department,title,status,priority,assignee_email,due_at,created_by_email,created_at) VALUES(?,'trial',?,'المبيعات','متابعة التجربة قبل انتهائها','مفتوحة','عالية',?,?,?,?)").bind(id("TSK"),trialId,auth.email,endsAt,auth.email,now),
      db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'GRANT_TRIAL','trial',?,?,?)").bind(id("AUD"),auth.email,trialId,JSON.stringify({programId,days:program.trial_days}),now),
    ];
    if (!existing) statements.splice(1,0,db.prepare("INSERT INTO customers(id,name,phone,email,customer_type,admitted_via,admission_source_id,created_at,updated_at) VALUES(?,?,?,?,?,'تجربة',?,?,?)").bind(customerId,name,phone,email,"تجربة",trialId,now,now));
    if (salesNote) statements.push(noteStatement(customerId));
    await db.batch(statements);
    return Response.json({ ok: true, prospectId, customerId, trialId, endsAt }, { status: 201 });
  }

  const sellers = await readSellers(db, body);
  if (!sellers.ok) return sellers.response;
  const paymentPlan = String(body.payment || "دفع كامل");
  const purchaseDate = String(body.purchaseDate || "").trim();
  if(!/^\d{4}-\d{2}-\d{2}$/.test(purchaseDate))return Response.json({error:"تاريخ شراء العميل مطلوب"},{status:400});
  const paidAt = `${purchaseDate}T12:00:00.000Z`;
  const baseTotal = seatOnly?0:Math.round(Number(body.baseTotal || 0) * 100) / 100;
  const discountPercent = Number(body.discountPercent || 0);
  if(!Number.isFinite(discountPercent)||discountPercent<0||discountPercent>=100)return Response.json({error:"نسبة الخصم يجب أن تكون من 0 إلى أقل من 100"},{status:400});
  const discountedProgramTotal = Math.round(baseTotal*(1-discountPercent/100)*100)/100;
  const seatFee = hasSeatReservation ? (isSupervision?50:Math.round(Number(body.seatFee || 0)*100)/100) : 0;
  if(hasSeatReservation&&!(seatFee>0))return Response.json({error:"مبلغ حجز المقعد مطلوب"},{status:400});
  // Seat reservation fees are paid and reported separately; they never enter
  // the program contract, discount, remaining balance, or installment schedule.
  const contractTotal = discountedProgramTotal;
  const amount = seatOnly?seatFee:paymentPlan === "أقساط"
    ? Math.round(Number(body.amount || 0)*100)/100
    : contractTotal;
  if(!["عصارة","سلة","دفع مباشر"].includes(source))return Response.json({error:"مصدر الدفع غير صالح"},{status:400});
  const method = source === "دفع مباشر"
    ? String(body.method || "تحويل بنكي")
    : source;
  if(source==="دفع مباشر"&&!["تحويل بنكي","تمارا","Paytabs"].includes(method))return Response.json({error:"وسيلة الدفع المباشر غير صالحة"},{status:400});
  const reference=String(body.reference||"").trim();
  if(reference.length>300)return Response.json({error:"مرجع السداد أطول من المسموح"},{status:400});
  if(source==="دفع مباشر"&&method==="Paytabs"&&!/^https?:\/\/\S+$/i.test(reference))return Response.json({error:"رابط مرجع السداد من Paytabs مطلوب"},{status:400});
  const proofAssetKey = String(body.proofAssetKey || "");
  if (source==="دفع مباشر"&&method === "تحويل بنكي") {
    if (!proofAssetKey.startsWith("data:image/")) return Response.json({error:"صورة التحويل البنكي مطلوبة"},{status:400});
    if (proofAssetKey.length > 1_500_000) return Response.json({error:"حجم صورة التحويل يتجاوز الحد المسموح"},{status:413});
  }
  const purchaseType = String(body.purchaseType || "برنامج");
  const isReservation=purchaseType==="حجز مقعد";
  if(!isAsara&&isReservation&&(!/^\d{4}-\d{2}-\d{2}$/.test(startDate)||!/^\d{4}-\d{2}-\d{2}$/.test(assignmentDate)))return Response.json({error:"تاريخ بدء البرنامج وتاريخ الإسناد مطلوبان لحجز المقعد"},{status:400});
  if(!isAsara&&isReservation&&assignmentDate>startDate)return Response.json({error:"تاريخ الإسناد يجب أن يكون في تاريخ بدء البرنامج أو قبله"},{status:400});
  if(hasSeatReservation&&!isSupervision&&(!cohort||!/^\d{4}-\d{2}-\d{2}$/.test(startDate)||!/^\d{4}-\d{2}-\d{2}$/.test(assignmentDate)))return Response.json({error:"اسم الدفعة وتاريخ البدء وتاريخ الإسناد مطلوبة لحجز المقعد"},{status:400});
  if(hasSeatReservation&&assignmentDate>startDate)return Response.json({error:"تاريخ الإسناد يجب أن يكون في تاريخ بدء البرنامج أو قبله"},{status:400});
  if (!seatOnly&&(!(baseTotal > 0) || !(contractTotal > 0))) return Response.json({ error: "المبلغ الأساسي مطلوب" }, { status: 400 });
  if (!(amount > 0)) return Response.json({ error: "المبلغ المدفوع مطلوب" }, { status: 400 });
  if (!seatOnly&&paymentPlan === "أقساط" && (!(contractTotal > amount))) return Response.json({ error: "إجمالي قيمة العقد يجب أن يكون أكبر من الدفعة الأولى عند اختيار الأقساط" }, { status: 400 });
  const needsFinanceReview =
    isSupervision || (!seatOnly&&paymentPlan === "أقساط") ||
    (source === "دفع مباشر" && ["تحويل بنكي", "Paytabs", "تمارا"].includes(method));
  const financeReviewStatus = needsFinanceReview ? "pending" : "approved";
  const classificationStatus = needsFinanceReview ? "pending" : "confirmed";
  const paymentIntentStatus = needsFinanceReview ? "بانتظار مراجعة المالية" : "مكتملة";
  const intentId = id("PAYI");
  const existing = (await findExistingCustomers(db,phone,email))[0];
  // Scheduled live programmes wait as a reservation until the assignment date (Riyadh day); promoteDueReservations moves them into onboarding then.
  const riyadhToday=new Date(Date.now()+3*36e5).toISOString().slice(0,10);
  const heldUntilAssignment=isScheduled&&assignmentDate>riyadhToday;
  const customerId=existing?.id||id("CUS"),orderId=id("ORD"),orderNumber=await nextOrderNumber(db,program.name),paymentId=id("PAY"),reservationId=hasSeatReservation||heldUntilAssignment?id("RSV"):null,enrollmentId=seatOnly||heldUntilAssignment?null:id("ENR");
  if(existing){const recent=await db.prepare("SELECT id,order_number FROM orders WHERE customer_id=? AND program_id=? AND created_at>=datetime('now','-10 minutes') ORDER BY created_at DESC LIMIT 1").bind(customerId,programId).first<{id:string;order_number:string}>();if(recent)return Response.json({error:`تم تسجيل هذا العميل في البرنامج قبل قليل (${recent.order_number||recent.id})`},{status:409})}
  const statements=[];
  statements.push(db.prepare("INSERT INTO intake_submissions(submission_key,actor_email,resulting_customer_id,resulting_order_id,status,created_at,updated_at) VALUES(?,?,?,?,'completed',?,?)").bind(submissionKey,auth.email,customerId,orderId,now,now));
  statements.push(db.prepare("INSERT INTO prospects(id,name,phone,email,intended_program_id,status,created_by_email,converted_customer_id,created_at,updated_at) VALUES(?,?,?,?,?,'تحول إلى عميل',?,?,?,?)").bind(prospectId,name,phone,email,programId,auth.email,customerId,now,now));
  if(!existing)statements.push(db.prepare("INSERT INTO customers(id,name,phone,email,customer_type,admitted_via,admission_source_id,created_at,updated_at) VALUES(?,?,?,?,?,'دفعة مسجلة',?,?,?)").bind(customerId,name,phone,email,seatOnly?"حجز مقعد فقط":isSupervision?"إشراف":autoAsara&&!isCompetencyService?"مكتمل":isDirectProgram?"برنامج مباشر":"مسجل",intentId,now,now));
  statements.push(
    db.prepare("INSERT INTO orders(id,order_number,customer_id,order_type,program_id,program,track,delivery,language,purchase_source,payment_plan,base_total,discount_percent,total,paid,status,academy_status,finance_review_status,seat_reservation,competency_assessment,owner,closed_by_email,delivered_by_email,cohort_label,scheduled_start_date,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(orderId,orderNumber,customerId,purchaseType,programId,program.name,track||"غير محدد",isAbat?"مسجل":delivery,orderLanguage,source,seatOnly?"رسوم مقعد":paymentPlan,baseTotal,seatOnly?0:discountPercent,contractTotal,seatOnly?0:amount,seatOnly?"حجز فقط":paymentPlan==="أقساط"?"مدفوع جزئياً":"مدفوع",autoAsara&&!isCompetencyService?"مكتمل":heldUntilAssignment?"بانتظار الإسناد":seatOnly?"غير مطبق":"تم التواصل",financeReviewStatus,hasSeatReservation?1:0,competencyAssessment?1:0,auth.email,sellers.closedBy,sellers.deliveredBy,cohort||null,startDate||null,now,now),
    db.prepare("INSERT INTO payments(id,order_id,amount,paid_at,status,method,reference,proof_asset_key,flow_type,classification_status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(paymentId,orderId,amount,paidAt,"مسجلة",method,reference,proofAssetKey,seatOnly?"seat_fee":isSupervision?"collection":"sale",classificationStatus,now),
    db.prepare("INSERT INTO payment_intents(id,prospect_id,program_id,purchase_type,amount,method,reference,proof_asset_key,status,resulting_customer_id,resulting_order_id,created_by_email,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(intentId,prospectId,programId,purchaseType,amount,method,reference,proofAssetKey,paymentIntentStatus,customerId,orderId,auth.email,now,now)
  );
  if(needsFinanceReview)statements.push(db.prepare("INSERT INTO workflow_tasks(id,entity_type,entity_id,department,title,status,priority,created_by_email,created_at) VALUES(?,'payment',?,'المالية',?,'مفتوحة','عالية',?,?)").bind(id("TSK"),paymentId,isSupervision?"اعتماد طلب الإشراف للتحصيل":paymentPlan==="أقساط"?"اعتماد وتنظيم طلب أقساط":method==="Paytabs"?"مراجعة رابط مرجع Paytabs":method==="تمارا"?"مراجعة عملية تمارا":"مراجعة واعتماد التحويل البنكي",auth.email,now));
  if(reservationId)statements.push(db.prepare("INSERT INTO seat_reservations(id,customer_id,program_id,order_id,fee_amount,reservation_kind,status,cohort_label,start_date,assignment_date,converted_enrollment_id,confirmed_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(reservationId,customerId,programId,orderId,seatFee,seatOnly?"حجز مقعد فقط":hasSeatReservation?"حجز مع تسجيل":"برنامج مباشر",seatOnly?"حجز فقط":heldUntilAssignment?"بانتظار الإسناد":"مسجل",cohort||null,startDate||null,assignmentDate||null,enrollmentId,now,now,now));
  if(seatOnly)statements.push(db.prepare("INSERT INTO workflow_tasks(id,entity_type,entity_id,department,title,status,priority,due_at,created_by_email,created_at) VALUES(?,'reservation',?,'المبيعات','متابعة حجز المقعد فقط','مفتوحة','عادية',?,?,?)").bind(id("TSK"),reservationId,assignmentDate,auth.email,now));
  else if(autoAsara&&!isCompetencyService)statements.push(db.prepare("INSERT INTO enrollments(id,customer_id,program_id,order_id,status,completed_at,created_at,updated_at) VALUES(?,?,?,?,'مكتمل',?,?,?)").bind(enrollmentId,customerId,programId,orderId,now,now,now));
  else if(!heldUntilAssignment)statements.push(db.prepare("INSERT INTO enrollments(id,customer_id,program_id,order_id,source_reservation_id,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)").bind(enrollmentId,customerId,programId,orderId,reservationId,"تم التواصل",now,now),db.prepare("INSERT INTO workflow_tasks(id,entity_type,entity_id,department,title,status,priority,created_by_email,created_at) VALUES(?,'enrollment',?,'التشغيلية','تهيئة العميل واستكمال بياناته','مفتوحة','عالية',?,?)").bind(id("TSK"),enrollmentId,auth.email,now));
  statements.push(db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'RECORD_PAYMENT_AND_ADMIT','payment',?,?,?)").bind(id("AUD"),auth.email,paymentId,JSON.stringify({programId,purchaseType,source,baseTotal,discountPercent,discountedProgramTotal,seatFee,hasSeatReservation,competencyAssessment,contractTotal,amount,method,purchaseDate,needsFinanceReview,customerId,orderId,assignmentDate:assignmentDate||null,heldUntilAssignment}),now));
  if (salesNote) statements.push(noteStatement(customerId));
  await db.batch(statements);
  return Response.json({ok:true,prospectId,paymentIntentId:intentId,customerId,orderId,reservationId,enrollmentId,status:"تم إنشاء العميل"},{status:201});
}
