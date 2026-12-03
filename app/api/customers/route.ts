import { authorize, can, ensureOrderNumberSchema, ensureSalesSchema, id, operationalDb } from "../_lib/operations";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = await authorize(req, ["sales", "finance", "academy", "viewer"]);
  if (!auth.ok) return auth.response;
  await ensureOrderNumberSchema(operationalDb());
  await ensureSalesSchema(operationalDb());

  const { results } = await operationalDb().prepare(`
    SELECT c.id,c.name,c.phone,c.email,c.customer_type,c.admitted_via,
           COALESCE(o.created_at,c.created_at) created_at,
           o.id order_id,o.order_number,o.program,o.track,o.delivery,o.purchase_source source,COALESCE(NULLIF(sa.display_name,''),o.owner) owner,
           (SELECT COALESCE(NULLIF(s.display_name,''),s.email) FROM staff_accounts s WHERE s.email=o.closed_by_email) closed_by,
           (SELECT COALESCE(NULLIF(s.display_name,''),s.email) FROM staff_accounts s WHERE s.email=o.delivered_by_email) delivered_by,
           o.academy_status state,o.status order_status,o.paid,o.total,o.cohort_label,o.scheduled_start_date,
           (SELECT MIN(r.assignment_date) FROM seat_reservations r WHERE r.order_id=o.id AND r.converted_enrollment_id IS NULL AND r.status IN ('بانتظار الإسناد','حجز فقط')) assignment_date,
           CASE WHEN o.seat_reservation=1 THEN COALESCE((SELECT MAX(r.fee_amount) FROM seat_reservations r WHERE r.order_id=o.id AND r.reservation_kind IN ('حجز مقعد','إشراف','حجز مع تسجيل','حجز مقعد فقط')),0) ELSE 0 END seat_fee,
           p.name program_name
    FROM customers c
    -- The directory is customer-based: reservations, renewals and later
    -- purchases remain inside the same file instead of duplicating its row.
    -- Prefer the latest real program order over a seat-only reservation.
    LEFT JOIN orders o ON o.id=(
      SELECT latest.id
      FROM orders latest
      WHERE latest.customer_id=c.id AND latest.status!='محذوف'
      ORDER BY
        CASE WHEN latest.status='حجز فقط' OR latest.payment_plan='رسوم مقعد' THEN 1 ELSE 0 END,
        latest.created_at DESC,
        latest.id DESC
      LIMIT 1
    )
    LEFT JOIN programs p ON p.id=o.program_id
    LEFT JOIN staff_accounts sa ON sa.email=o.owner
    WHERE c.deleted_at IS NULL
    ORDER BY COALESCE(o.created_at,c.created_at) DESC
    LIMIT 500
  `).all<Record<string, unknown>>();

  const viewerOnly = auth.roles.includes("viewer") && !auth.roles.some((role) => ["admin", "sales", "finance", "academy"].includes(role));
  const customers = results.map((row) => viewerOnly ? { ...row, phone: null, email: null } : row);
  return Response.json({ customers });
}

export async function DELETE(req: Request) {
  const auth = await authorize(req, ["sales", "finance", "academy", "viewer"]);
  if (!auth.ok) return auth.response;
  if (!auth.roles.includes("admin")) {
    return Response.json({ error: "حذف العملاء متاح لحساب الإدارة فقط" }, { status: 403 });
  }

  const body = await req.json() as Record<string, unknown>;
  const customerId = String(body.customerId || "").trim();
  if (!customerId) return Response.json({ error: "معرّف العميل مطلوب" }, { status: 400 });

  const db = operationalDb();
  const customer = await db.prepare("SELECT id,name,deleted_at FROM customers WHERE id=?").bind(customerId).first<{id:string;name:string;deleted_at:string|null}>();
  if (!customer || customer.deleted_at) return Response.json({ error: "العميل غير موجود أو محذوف مسبقًا" }, { status: 404 });

  const now = new Date().toISOString();
  await db.prepare(`CREATE TABLE IF NOT EXISTS trainee_progress(
    enrollment_id TEXT PRIMARY KEY,stage TEXT NOT NULL DEFAULT 'الممارس',stage_status TEXT NOT NULL DEFAULT 'لم يبدأ',note TEXT,
    stage_started_at TEXT,stage_completed_at TEXT,updated_by_email TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL
  )`).run();
  await db.batch([
    db.prepare(`UPDATE workflow_tasks SET status='مكتملة',completed_at=? WHERE status!='مكتملة' AND (
      (entity_type='enrollment' AND entity_id IN (SELECT id FROM enrollments WHERE customer_id=?))
      OR (entity_type='reservation' AND entity_id IN (SELECT id FROM seat_reservations WHERE customer_id=?))
      OR (entity_type='payment' AND entity_id IN (SELECT p.id FROM payments p JOIN orders o ON o.id=p.order_id WHERE o.customer_id=?))
      OR (entity_type='reservation_transfer' AND entity_id IN (
        SELECT rt.id FROM reservation_transfers rt JOIN seat_reservations r ON r.id=rt.from_reservation_id WHERE r.customer_id=?
      ))
    )`).bind(now, customerId, customerId, customerId, customerId),
    db.prepare("DELETE FROM payment_reviews WHERE payment_id IN (SELECT p.id FROM payments p JOIN orders o ON o.id=p.order_id WHERE o.customer_id=?)").bind(customerId),
    db.prepare("DELETE FROM installments WHERE order_id IN (SELECT id FROM orders WHERE customer_id=?)").bind(customerId),
    db.prepare("DELETE FROM finance_notes WHERE order_id IN (SELECT id FROM orders WHERE customer_id=?)").bind(customerId),
    db.prepare("DELETE FROM attention_followups WHERE order_id IN (SELECT id FROM orders WHERE customer_id=?)").bind(customerId),
    db.prepare("DELETE FROM trainee_progress WHERE enrollment_id IN (SELECT id FROM enrollments WHERE customer_id=?)").bind(customerId),
    db.prepare("DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE customer_id=?)").bind(customerId),
    db.prepare("DELETE FROM payment_intents WHERE resulting_customer_id=? OR resulting_order_id IN (SELECT id FROM orders WHERE customer_id=?)").bind(customerId, customerId),
    db.prepare("UPDATE seat_reservations SET fee_amount=0,status='ملغي',updated_at=? WHERE customer_id=?").bind(now, customerId),
    db.prepare("UPDATE orders SET total=0,paid=0,status='محذوف',finance_review_status='not_required',updated_at=? WHERE customer_id=?").bind(now, customerId),
    db.prepare("UPDATE customers SET deleted_at=?,updated_at=? WHERE id=? AND deleted_at IS NULL").bind(now, now, customerId),
    db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'DELETE_CUSTOMER','customer',?,?,?)")
      .bind(id("AUD"), auth.email, customerId, JSON.stringify({ name: customer.name, mode: "soft-delete-with-financial-purge" }), now),
  ]);

  return Response.json({ ok: true });
}

export async function PATCH(req: Request) {
  const auth = await authorize(req, ["sales", "finance", "academy", "viewer"]);
  if (!auth.ok) return auth.response;
  const body = await req.json() as Record<string, unknown>;
  // Finance edits from an order's file, so source and cohort go to that order instead of the customer's latest.
  const orderId = String(body.orderId || "").trim();
  if (!can(auth, "customers.manage") && !(orderId && auth.roles.includes("finance"))) return Response.json({ error: "ليس لديك صلاحية تعديل بيانات العملاء" }, { status: 403 });
  const customerId = String(body.customerId || "").trim();
  const name = String(body.name || "").trim();
  const phone = String(body.phone || "").replace(/\s/g, "").replace(/^\+/, "00");
  const email = String(body.email || "").trim().toLowerCase();
  const source = String(body.source || "").trim();
  const cohort = String(body.cohort || "").trim();
  if (!customerId || !name || !phone || !email) return Response.json({ error: "الاسم والجوال والبريد مطلوبة" }, { status: 400 });
  if (orderId && !source) return Response.json({ error: "مصدر الشراء مطلوب" }, { status: 400 });
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return Response.json({error:"صيغة البريد الإلكتروني غير صحيحة"},{status:400});
  if(!/^00[1-9]\d{8,14}$/.test(phone))return Response.json({error:"رقم الجوال يجب أن يبدأ بمفتاح الدولة، مثال: 009665xxxxxxxx"},{status:400});
  const db = operationalDb();
  const current = await db.prepare(`SELECT c.id,c.name,c.phone,c.email,o.id order_id,o.purchase_source source,o.cohort_label cohort
    FROM customers c LEFT JOIN orders o ON o.customer_id=c.id AND o.id=${orderId ? "?" : "(SELECT id FROM orders WHERE customer_id=c.id ORDER BY created_at DESC LIMIT 1)"}
    WHERE c.id=? AND c.deleted_at IS NULL`).bind(...(orderId ? [orderId, customerId] : [customerId])).first<Record<string, unknown>>();
  if (!current) return Response.json({ error: "العميل غير موجود" }, { status: 404 });
  if (orderId && !current.order_id) return Response.json({ error: "الطلب غير موجود لهذا العميل" }, { status: 404 });
  const taken = await db.prepare("SELECT phone FROM customers WHERE id!=? AND (phone=? OR email=?) LIMIT 1").bind(customerId, phone, email).first<{ phone: string }>();
  if (taken) return Response.json({ error: taken.phone === phone ? "رقم الجوال مسجل لعميل آخر" : "البريد الإلكتروني مسجل لعميل آخر" }, { status: 409 });
  const changes: Record<string, { from: string; to: string }> = {};
  for (const [field, from, to] of [["name", current.name, name], ["phone", current.phone, phone], ["email", current.email, email], ["source", current.source, source], ["cohort", current.cohort, cohort]] as const) {
    if (String(from || "") !== to) changes[field] = { from: String(from || ""), to };
  }
  if (!Object.keys(changes).length) return Response.json({ ok: true, unchanged: true });
  const now = new Date().toISOString();
  const statements = [
    orderId
      ? db.prepare("UPDATE customers SET name=?,phone=?,email=?,updated_at=? WHERE id=?").bind(name, phone, email, now, customerId)
      : db.prepare("UPDATE customers SET name=?,phone=?,email=?,admitted_via=?,updated_at=? WHERE id=?").bind(name, phone, email, source, now, customerId),
    db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'UPDATE_CUSTOMER_DATA','customer',?,?,?)").bind(id("AUD"), auth.email, customerId, JSON.stringify(orderId ? { changes, orderId } : { changes }), now),
  ];
  if (current.order_id) statements.splice(1, 0,
    db.prepare("UPDATE orders SET purchase_source=?,cohort_label=?,updated_at=? WHERE id=?").bind(source, cohort || null, now, current.order_id),
    db.prepare("UPDATE seat_reservations SET cohort_label=?,updated_at=? WHERE order_id=?").bind(cohort || null, now, current.order_id),
  );
  await db.batch(statements);
  return Response.json({ ok: true, customer: { id: customerId, name, phone, email, source, cohort }, changes });
}
