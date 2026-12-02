# AI administration coverage

Baseline: staging `afb10ccabe755280358d2de65ad61db33f0a45aa`, including PRs 23 and 24. Coverage refers to the assistant, not to the underlying ERP UI. A registry entry alone does not grant access. The runtime entry must also have a typed schema and pass the existing permission check.

| Module | Baseline AI coverage | Coverage in this change | Current boundaries |
|---|---|---|---|
| Customer information | Profile by exact reference, paged list explained by model | Exact count of atelier customer profiles, name table, partial name/surname, bounded pages, existing profile | Contact and history still use the existing profile path. No dedicated financial ranking or active-profile status exists in the new result contract. |
| Customers | Update supported profile fields | New customer, normalized mobile, partial reference for edits, explicit preview, readback | New customer requires an unused mobile. Profile deletion remains in the ERP. |
| Customer tasks | Create via canonical customer task endpoint | Same flow | Other lifecycle actions remain in the ERP. |
| Contracts | List/read and edit notes/location; create, approve, cancel and delete were registry-only | Counts and list for core date presets and statuses, create draft against an existing customer using up to ten active catalog packages/services plus configured required fields, approve zero-deposit drafts and cancel signed contracts with stronger confirmation | No AI deletion, manual line items, discounts, deposits, payment schedules or installment schedules. |
| Reservations | List/read and edit title/notes | Counts and date lists, create with actual customer, revise date/time, strict same-start conflict check, actor-bound draft | No interval or shift/roster capacity assumptions. No allocation of equipment or managers in chat. |
| Personnel | List/profile, limited edits, wage payment | Grounded total/list and active filter, personnel record creation without login account, existing edits/payment | Employee provisioning and allocation that grants employee project access remain in the ERP. |
| Equipment | List/profile and limited edits | Grounded total/list and maintenance filter, basic catalog equipment creation and existing edits | Equipment assignment is available for approved contract items; unrestricted availability-window search remains outside the assistant. |
| Planning, calendar, daily visits | Existing read handlers; assignments, rental and visit creation were registry-only | Existing reads, simple configured visit with invoice, and standalone calendar event creation | New equipment and independent-personnel allocations for approved contract items; no reassignment, rental fulfillment, complex visit options or receipt capture as part of the visit draft. |
| Finance | Existing read/summary service, receipt, expense and wage mutations | Canonical period totals for receipts, payments, posted costs, contract revenue, permitted estimated profit, net cash flow; current invoice debtors | Debtors are contract invoice balances. Specialized periods, all aging categories, advisory forecasts and rankings are not complete. |
| Reports and settings | Generic read, identity settings edit | Grounded financial reporting plus existing reads/identity edit | No credential, backup, deployment or privilege operations. |

## New mutation contracts

| Operation | Canonical path | Inputs and validation | Preview, confirmation and verification |
|---|---|---|---|
| Customer creation | `createStudioCustomer`, transaction-locked mobile check | Name and normalized Iranian mobile; duplicate rejected | Name and mobile; persisted record read back; normal AI audit |
| Reservation creation | Reservation POST and `saveReservation` | Existing customer and identity revision, title, Tehran instant, optional notes; server checks exact-start conflicts before preview and again during write | Customer, title, local date/time; canonical pending reservation read back; normal AI audit |
| Draft contract creation | Contract POST and `createPendingContract` | Existing customer, active contract type, Tehran date/time configured required fields and up to ten active catalog items; catalog snapshot checked again under transaction lock | Canonical pricing, customer, date, and draft/no-receipt status shown; saved draft with no invoice read back; actual contract number returned |
| Contract approval | Resource-scoped `approveContract` | Existing draft and exact revision, zero deposit; drafts with deposits stay in ERP workflow | Status and invoice amount; deliberate phrase; verifies issued invoice and zero receipt |
| Personnel record creation | Personnel POST and `createStudioPersonnel` | Name, normalized Iranian mobile, role; no employee link | Identity, role, no login account; readback and normal AI audit |
| Equipment creation | Equipment POST and `createStudioEquipment` | Name and category; canonical sequence and default state | Equipment identifiers and initial state; readback and normal AI audit |
| Contract cancellation | Resource-scoped cancellation route and canonical refund workflow | Signed contract, reason and verified financial snapshot | Status, invoice balance and accounting reversal; deliberate phrase; verifies cancelled invoice and reversed state |
| Daily visit creation | Visit POST and canonical invoice | Existing customer and simple active visit item, canonical price checked again | Date, invoice amount and no receipt; deliberate phrase; verifies visit and invoice |
| Calendar event creation | Calendar POST and production management permission | Title, explicit start/end in Tehran, supported event type | Dates/type, one-time confirmation, database readback and normal AI audit |
| Contract-item allocations | Canonical planning assignment routes and scheduling locks | Approved contract/item, real availability, explicit dates, no existing assignment; independent personnel need an explicit wage | Actual resource and dates, wage obligation shown and separately confirmed, verifies allocation and its expense |

## PR 25 continuation

This section supersedes the earlier snapshot where they differ. Every advertised mutation uses an actor-bound pending action, an explicit confirmation, canonical ERP validation, and verified readback. The confirmation handler consumes the stored input and does not request another model response.

| Module | Implemented in the continuation | Current boundary |
|---|---|---|
| Customer profiles and follow-ups | Structured contact details, history, linked contracts, receipts and service schedule. Update a uniquely resolved manual follow-up's title, notes, due date or supported status. | Keep automated follow-ups and profile deletion in the ERP. |
| Contract preparation | Active catalog items and an explicitly named/priced manual item. Required contract-type fields, fixed or percentage discount, expected deposit, and administrator-supplied installment dates. | A saved draft has no receipt or invoice. Changes to items on signed contracts remain subject to the canonical contract rules. |
| Contract approval and installments | Separate approvals for invoice issuance and for an explicitly requested deposit with an account and method. The schedule covers the unpaid amount and reconciles exactly to the invoice. Installment payment uses the existing receipt and allocation workflow. | Legacy drafts with a stored nonzero deposit continue through the existing contract approval form. |
| Reservations | Interval overlap, transaction-level serialization, personnel calendar and planning conflicts, equipment reservations and authorized managers, verified alternatives, and reschedule checks. | Dates without duration retain their existing point-in-time semantics. System-wide working hours and staffed capacity are not represented in current settings. |
| Structured reads | Project and contract records and items, customer history, reservation details, calendar events, visits, personnel wages, equipment assignments, planning, settings, and reports are projected into tables or metrics. | Some canonical endpoints bound their source lists. Pagination, filters and record navigation depend on the result source. |
| Financial analysis | Jalali month comparison, contractual revenue and cash reported separately, canonically attributed project profit, aging of invoice balances, accounts, transaction history, unpaid expenses and upcoming cash flow estimates. Management tables cover repeat contract customers, equipment bookings and maintenance state, staffing allocations and recorded wages, and calendar workload against configured thresholds. | Project costs have no per-service allocation. A profit value for an individual service cannot be derived from current records. |
| Other supported actions | Existing receipts, expenses, wage payments, new calendar events, simple daily visits, and approved contract-item assignments remain available. | Reassignments, rental lifecycle, changing calendar events, and complex or prepaid visits still use the corresponding ERP forms. |

Migration 016 adds optional reservation end times and equipment-to-reservation links. Existing reservations remain valid. Native archive compatibility includes earlier version 014 and 015 snapshots.

The browser suite uses synthetic users and records in a disposable loopback PostgreSQL database. The live provider mode requires the configured Gemini secret and an actual structured provider response. Fixture transport covers malformed responses and retry behavior independently. The PostgreSQL matrix runs in UTC and Asia/Tehran. Native archive tests are run in the separate restore-drill job with native PostgreSQL tooling. The embedded-database backup test applies only in its driver-specific environment.
