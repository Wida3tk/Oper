import { authorize, can, ensureFinanceClassificationSchema, ensureSalesSchema, id, operationalDb, salesTeam } from "../_lib/operations";
import { monthWeeks, salesProductOf, salesProducts, summarizeSales, type SalesEntry } from "../../sales-plan";

export const dynamic = "force-dynamic";

type Deal = SalesEntry & { orderNumber: string; customer: string; program: string; track: string; delivery: string; closedBy: string; deliveredBy: string };
type TargetRow = { staff_email: string; item_key: string; target_amount: number };
const validMonth = (month: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
// Team week targets share the table with the personal ones under this name.
const TEAM = "team";

const forbidden = () => Response.json({ error: "إدارة فريق المبيعات متاحة لمديري المبيعات فقط" }, { status: 403 });

async function monthDeals(db: ReturnType<typeof operationalDb>, month: string): Promise<Deal[]> {
  const columns = "o.id order_id,o.order_number,c.name customer,COALESCE(pr.name,o.program) program,o.track,o.delivery,o.closed_by_email,o.delivered_by_email";
  const joins = "JOIN customers c ON c.id=o.customer_id LEFT JOIN programs pr ON pr.id=o.program_id";
  const [payments, refunds] = await Promise.all([
    db.prepare(`SELECT ${columns},p.amount,p.classification_status state,date(COALESCE(p.paid_at,p.created_at),'+3 hours') day FROM payments p JOIN orders o ON o.id=p.order_id ${joins} WHERE c.deleted_at IS NULL AND p.flow_type='sale' AND p.classification_status IN ('confirmed','pending') AND p.amount>0 AND substr(date(COALESCE(p.paid_at,p.created_at),'+3 hours'),1,7)=? ORDER BY day DESC`).bind(month).all<Record<string, unknown>>(),
    db.prepare(`SELECT ${columns},-w.refund_amount amount,'confirmed' state,date(w.withdrawn_at,'+3 hours') day FROM withdrawals w JOIN orders o ON o.id=w.order_id ${joins} WHERE c.deleted_at IS NULL AND w.status='مكتمل' AND w.refund_source='sale' AND w.refund_amount>0 AND substr(date(w.withdrawn_at,'+3 hours'),1,7)=?`).bind(month).all<Record<string, unknown>>(),
  ]);
  return [...payments.results, ...refunds.results].map((row: Record<string, unknown>) => {
    const program = String(row.program || ""), track = String(row.track || ""), delivery = String(row.delivery || "");
    return { orderId: String(row.order_id), orderNumber: String(row.order_number || ""), customer: String(row.customer || ""), program, track, delivery, day: String(row.day), product: salesProductOf(program, track, delivery), amount: Number(row.amount || 0), pending: row.state === "pending", closedBy: String(row.closed_by_email || ""), deliveredBy: String(row.delivered_by_email || "") };
  });
}

export async function GET(req: Request) {
  const auth = await authorize(req, ["sales", "finance", "academy", "b2b", "viewer"]);
  if (!auth.ok) return auth.response;
  const manager = can(auth, "sales.team.manage"), url = new URL(req.url), db = operationalDb();
  await ensureSalesSchema(db);
  // The registration form opens for every role that may edit customers and only needs the names.
  if (url.searchParams.get("view") === "sellers") return Response.json({ sellers: await salesTeam(db), me: auth.email });
  if (!manager && !auth.roles.includes("sales")) return forbidden();
  await ensureFinanceClassificationSchema(db);
  const month = url.searchParams.get("month") || new Date(Date.now() + 3 * 36e5).toISOString().slice(0, 7);
  if (!validMonth(month)) return Response.json({ error: "الشهر غير صالح" }, { status: 400 });
  const [deals, targetRows]: [Deal[], { results: TargetRow[] }] = await Promise.all([monthDeals(db, month), db.prepare("SELECT staff_email,item_key,target_amount FROM sales_targets WHERE month_key=?").bind(month).all<TargetRow>()]);
  const targets = targetRows.results;
  const targetsOf = (email: string) => Object.fromEntries(targets.filter((row) => row.staff_email === email).map((row) => [row.item_key, Number(row.target_amount)]));
  const weekTargets = monthWeeks(month).map((_, index) => targetsOf(TEAM)[`week-${index + 1}`] || 0);
  const total = (values: Record<string, number>) => Object.values(values).reduce((sum, value) => sum + value, 0);

  if (url.searchParams.get("view") !== "team") {
    const mine = targetsOf(auth.email), target = total(mine), teamTarget = targets.filter((row) => row.staff_email !== TEAM).reduce((sum, row) => sum + Number(row.target_amount), 0);
    const own = deals.filter((deal) => deal.closedBy === auth.email);
    // Weeks are set for the team; a seller sees the share that matches their part of the month, never a colleague's numbers.
    return Response.json({ month, target, targets: mine, weekTargets: weekTargets.map((value) => (teamTarget ? Math.round((value * target) / teamTarget) : 0)), summary: summarizeSales(own, month), deals: own.map(({ orderId, orderNumber, customer, product, day, amount, pending }) => ({ orderId, orderNumber, customer, product, day, amount, pending })) });
  }

  if (!manager) return forbidden();
  const team = await salesTeam(db), emails = new Set([...targets.map((row) => row.staff_email), ...deals.map((deal) => deal.closedBy)].filter((email) => email && email !== TEAM));
  // A person who left the team keeps their month: their rows stay under their e-mail.
  const members = [...emails].map((email) => ({ email, name: team.find((member) => member.email === email)?.name || email, targets: targetsOf(email), summary: summarizeSales(deals.filter((deal) => deal.closedBy === email), month) })).sort((a, b) => total(b.targets) - total(a.targets) || a.name.localeCompare(b.name, "ar"));
  return Response.json({ month, team, members, weekTargets, summary: summarizeSales(deals.filter((deal) => deal.closedBy), month), unassigned: summarizeSales(deals.filter((deal) => !deal.closedBy), month), deals });
}

// Saves the whole month at once: personal product targets and the team's week targets.
export async function POST(req: Request) {
  const auth = await authorize(req, ["sales", "finance", "academy", "b2b", "viewer"]);
  if (!auth.ok) return auth.response;
  if (!can(auth, "sales.team.manage")) return forbidden();
  const body = await req.json() as { month?: unknown; members?: unknown; weeks?: unknown }, month = String(body.month || "");
  if (!validMonth(month) || !Array.isArray(body.members) || !Array.isArray(body.weeks)) return Response.json({ error: "بيانات الأهداف غير مكتملة" }, { status: 400 });
  const db = operationalDb();
  await ensureSalesSchema(db);
  const existing = (await db.prepare("SELECT staff_email,item_key,target_amount FROM sales_targets WHERE month_key=?").bind(month).all<TargetRow>()).results as TargetRow[];
  const known = new Set([...(await salesTeam(db)).map((member) => member.email), ...existing.map((row) => row.staff_email)]), products = new Set(salesProducts.map((product) => product.key)), weekCount = monthWeeks(month).length;
  known.delete(TEAM);
  const rows = new Map<string, [string, string, number]>();
  for (const member of body.members as { email?: unknown; targets?: Record<string, unknown> }[]) {
    const email = String(member?.email || "").trim().toLowerCase();
    if (!known.has(email)) return Response.json({ error: "أحد الموظفين ليس ضمن فريق المبيعات" }, { status: 400 });
    for (const [key, value] of Object.entries(member.targets || {})) {
      if (!products.has(key)) return Response.json({ error: "أحد بنود الخطة غير معروف" }, { status: 400 });
      rows.set(`${email}|${key}`, [email, key, Number(value || 0)]);
    }
  }
  if (body.weeks.length > weekCount) return Response.json({ error: "عدد الأسابيع أكبر من أسابيع الشهر" }, { status: 400 });
  body.weeks.forEach((value: unknown, index: number) => rows.set(`${TEAM}|${index}`, [TEAM, `week-${index + 1}`, Number(value || 0)]));
  if ([...rows.values()].some(([, , value]) => !Number.isFinite(value) || value < 0 || value > 10_000_000)) return Response.json({ error: "أحد مبالغ الأهداف غير صالح" }, { status: 400 });
  const now = new Date().toISOString(), kept = [...rows.values()].filter(([, , value]) => value > 0);
  await db.batch([
    db.prepare("DELETE FROM sales_targets WHERE month_key=?").bind(month),
    ...kept.map(([email, key, value]) => db.prepare("INSERT INTO sales_targets(month_key,staff_email,item_key,target_amount,updated_by_email,updated_at) VALUES(?,?,?,?,?,?)").bind(month, email, key, Math.round(value * 100) / 100, auth.email, now)),
    db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'UPDATE_SALES_TARGETS','sales_targets',?,?,?)").bind(id("AUD"), auth.email, month, JSON.stringify({ previous: existing, next: kept }), now),
  ]);
  return Response.json({ ok: true });
}

// Corrects who closed or delivered a deal. Only managers: it moves money between targets.
export async function PATCH(req: Request) {
  const auth = await authorize(req, ["sales", "finance", "academy", "b2b", "viewer"]);
  if (!auth.ok) return auth.response;
  if (!can(auth, "sales.team.manage")) return forbidden();
  const body = await req.json() as Record<string, unknown>, orderId = String(body.orderId || "");
  const db = operationalDb();
  await ensureSalesSchema(db);
  const order = await db.prepare("SELECT closed_by_email,delivered_by_email FROM orders WHERE id=?").bind(orderId).first<{ closed_by_email: string | null; delivered_by_email: string | null }>();
  if (!order) return Response.json({ error: "الطلب غير موجود" }, { status: 404 });
  const closedBy = String(body.closedBy || "").trim().toLowerCase(), deliveredBy = String(body.deliveredBy || "").trim().toLowerCase(), team = new Set((await salesTeam(db)).map((member) => member.email));
  // An unchanged value passes even if that person has since left the team.
  if (!closedBy || (closedBy !== order.closed_by_email && !team.has(closedBy)) || (deliveredBy && deliveredBy !== order.delivered_by_email && !team.has(deliveredBy))) return Response.json({ error: "اختر موظفًا من فريق المبيعات" }, { status: 400 });
  const now = new Date().toISOString();
  await db.batch([
    db.prepare("UPDATE orders SET closed_by_email=?,delivered_by_email=?,updated_at=? WHERE id=?").bind(closedBy, deliveredBy || null, now, orderId),
    db.prepare("INSERT INTO audit_log(id,actor_email,action,entity_type,entity_id,details,created_at) VALUES(?,?,'ASSIGN_SALE','order',?,?,?)").bind(id("AUD"), auth.email, orderId, JSON.stringify({ previous: order, next: { closed_by_email: closedBy, delivered_by_email: deliveredBy || null } }), now),
  ]);
  return Response.json({ ok: true });
}
