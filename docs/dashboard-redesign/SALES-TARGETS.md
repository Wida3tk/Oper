# Sales targets per person

Branch: `feature/sales-targets`. Approved by the user on 2026-12-03, based on the team's monthly sales plan sheet.

This repository is public, so the plan's amounts, the people's names and screenshots with them are not kept here.

## What it adds

| Where | What |
|---|---|
| تسليم العميل, step 2 | Two required fields: **من أتمم الصفقة** (the deal counts for them) and **من سلّم العميل** (follow-up only). Default: the signed-in person, if they are in the sales team. Not asked for a trial |
| Trial → subscription | The same two fields, before the decision is sent |
| Recorded short courses | A list instead of free text, so each course lands on its plan line. «دورة أخرى» still allows typing |
| Home, `sales` role | **أهدافي**: month target, achieved, remaining, waiting for finance, per product, per week, and the deals behind the numbers. Hidden until the person has a target or a deal in the current month |
| فريق المبيعات (new page) | For holders of the new permission `sales.team.manage` and admins: targets per product and person, team week targets, copy last month, and who closed or delivered each deal |
| Customer file | «أتمم الصفقة» and «سلّم العميل» beside «سجّل الطلب» |

## Rules (`app/sales-plan.ts`, shared by the API and the screens)

- **Amounts are before VAT.** The system stores VAT-inclusive amounts; each total is divided by 1.15 once.
- **Achieved** = confirmed payments with `flow_type = 'sale'` (first and full payments), by Riyadh payment day, minus
  completed refunds charged to sales, by withdrawal day. This is the home page's rule.
- **Not counted:** instalment collections, supervision (recorded as a collection) and seat fees.
- **Waiting for finance** is shown apart and counts once approved.
- **One deal, one person:** `orders.closed_by_email`. `orders.owner` is still the account that typed the order in.
- **Plan lines:** programme + track group + recorded/live (`salesProductOf`). Books are not sold through the form, so
  they have no line. An order that fits no line shows as «غير مصنّف» and still counts in the total.
- **Weeks run Sunday to Saturday**, and week 1 starts on day 1. The home page's weekly challenge now uses the same
  split (it was Saturday to Friday).
- **Week targets are the team's.** A seller sees a share in proportion to their month target, never a colleague's
  numbers.

## API and data

- `GET /api/sales-targets?month=` own board; `?view=team` managers only; `?view=sellers` names for the forms.
- `POST` replaces the month's targets and `PATCH` changes who closed or delivered a deal. Both need
  `sales.team.manage` and write an audit row (`UPDATE_SALES_TARGETS`, `ASSIGN_SALE`).
- New nullable columns `orders.closed_by_email` and `orders.delivered_by_email`, and the table `sales_targets`.
  `ensureSalesSchema` adds them on first use. No existing row changes.
- The sales team is every active account with the `sales` role or `sales.team.manage`.
- A changed staff e-mail carries its deals and targets along. The sales backup includes the targets.

## Checked (local copy, synthetic data)

- 36 API checks, all passing: required names, roles, pending → approved, refund, trial conversion, assigning an older
  order, changed e-mail, backup. Team + unassigned equals the home page's net sales ÷ 1.15.
- Screens in a real browser: register through the form, seller board, edit / save / copy targets, reassign a deal,
  trial decision. No console errors, no text under 12px, no page-level horizontal scroll at 1440 and 375px.
- With the December and November features merged in, 24 more API checks pass: a custom discount counts at its
  discounted amount, a changed contract total keeps split parts, instalment collections don't count for the seller,
  finance edits prices only.
- `npm test` 110 / 110 (the week split is tested over 36 months). Lint 59 and type errors 97, both unchanged.

## After the release

1. Give the managers `sales.team.manage` in the users screen.
2. Enter the month's targets in «فريق المبيعات».
3. Assign this month's earlier orders from «دون صاحب صفقة». Orders before the release have no seller.
4. Check the home page's weekly targets: they are stored by week number and the ranges moved by one day.
5. Anyone with the registration form open during the release must refresh it, or saving is refused.

## Known limits

- A competency assessment sold as an add-on to ABAT is part of that order's amount, so it counts under ABAT.
- A trial that subscribes starts with track «غير محدد»: an ABA one counts as recorded ABA and an OBM one as
  «غير مصنّف».
- The sheet counts seat fees as sales; the system doesn't (finance audit #3b, still open).
