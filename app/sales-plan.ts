// Sales plan rules shared by the API and the screens: plan lines, week split and the achieved amounts.

// The lines of «خطة ديسمبر 26». Books are left out: they are not sold through the registration form.
export const salesProducts: { key: string; label: string }[] = [
  { key: "aba-live", label: "ABA مباشر" },
  { key: "aba-rec", label: "ABA مسجل" },
  { key: "abat", label: "ABAT" },
  { key: "obm-p-live", label: "OBM-P مباشر" },
  { key: "obm-p-rec", label: "OBM-P مسجل" },
  { key: "obm-ec-live", label: "OBM-E&C مباشر" },
  { key: "obm-ec-rec", label: "OBM-E&C مسجل" },
  { key: "competency", label: "تقييم الكفاءة" },
  { key: "act", label: "ACT" },
  { key: "be", label: "الاقتصاد السلوكي" },
  { key: "food", label: "انتقائية الطعام" },
  { key: "pecs", label: "دورة بيكس" },
  { key: "ablls", label: "دورة أيبلز" },
  { key: "toilet", label: "دورة التدريب على الحمام" },
  { key: "fct", label: "دورة التواصل الوظيفي" },
  { key: "ceu", label: "دورات قصيرة أخرى" },
  { key: "other", label: "غير مصنّف" },
];

// Recorded short courses offered in the registration form; each one lands on its own plan line.
export const recordedCourses = ["بيكس", "أيبلز", "التدريب على الحمام", "التواصل الوظيفي", "ACT", "الاقتصاد السلوكي", "انتقائية الطعام"];

export function salesProductOf(program: string, track: string, delivery: string) {
  const live = delivery === "مباشر", code = track.trim().toUpperCase();
  if (program.includes("تحليل السلوك")) return code === "ABAT" ? "abat" : live ? "aba-live" : "aba-rec";
  if (program.includes("إدارة السلوك")) return code === "P" ? (live ? "obm-p-live" : "obm-p-rec") : code === "E" || code === "C" ? (live ? "obm-ec-live" : "obm-ec-rec") : "other";
  if (program.includes("تقييم الكفاءة")) return "competency";
  // Older course names were typed by hand, so match on the part that identifies the course.
  const course = `${program} ${track}`;
  if (/\bACT\b/i.test(course)) return "act";
  if (course.includes("الاقتصاد السلوكي")) return "be";
  if (course.includes("انتقائية الطعام")) return "food";
  if (/بيكس|PECS/i.test(course)) return "pecs";
  if (/أيبلز|ايبلز|ABLLS/i.test(course)) return "ablls";
  if (/الحمام|المرحاض/.test(course)) return "toilet";
  if (/التواصل الوظيفي|\bFCT\b/i.test(course)) return "fct";
  return program.includes("التعليم المستمر") ? "ceu" : "other";
}

// Weeks run Sunday to Saturday, as in the sales plan. Week 1 starts on day 1 and ends on the first Saturday, so every day is in exactly one week.
export function monthWeeks(month: string) {
  const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const weeks = [{ start: 1, end: 7 - new Date(`${month}-01T12:00:00Z`).getUTCDay() }];
  while (weeks[weeks.length - 1].end < days) { const start = weeks[weeks.length - 1].end + 1; weeks.push({ start, end: Math.min(start + 6, days) }); }
  return weeks;
}

export type SalesEntry = { orderId: string; day: string; product: string; amount: number; pending: boolean };
export type SalesSummary = { achieved: number; pending: number; deals: number; products: Record<string, number>; weeks: number[] };

// Stored amounts include 15% VAT and the plan is before VAT. Sums run in halalas and the tax comes off each total once.
export const beforeTax = (halalas: number) => Math.round(halalas / 1.15) / 100;

// Confirmed first and full payments minus refunds (negative entries). Payments under finance review stay apart.
export function summarizeSales(entries: SalesEntry[], month: string): SalesSummary {
  const weeks = monthWeeks(month), weekSums = weeks.map(() => 0), products: Record<string, number> = {}, orders: Record<string, number> = {};
  let achieved = 0, pending = 0;
  for (const entry of entries) {
    const halalas = Math.round(entry.amount * 100);
    if (entry.pending) { pending += halalas; continue; }
    const day = Number(entry.day.slice(8, 10));
    achieved += halalas;
    products[entry.product] = (products[entry.product] || 0) + halalas;
    weekSums[weeks.findIndex((week) => day >= week.start && day <= week.end)] += halalas;
    orders[entry.orderId] = (orders[entry.orderId] || 0) + halalas;
  }
  // A fully refunded order is no longer a deal.
  return { achieved: beforeTax(achieved), pending: beforeTax(pending), deals: Object.values(orders).filter((value) => value > 0).length, products: Object.fromEntries(Object.entries(products).map(([key, value]) => [key, beforeTax(value)])), weeks: weekSums.map(beforeTax) };
}
