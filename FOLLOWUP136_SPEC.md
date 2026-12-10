# FOLLOWUP136 — যেকোনো ফি খাত ডিলিট + কাঠামো ডিলিট স্পষ্ট করা + কাঠামো থেকে খাত বাদ দেওয়া

Director's instruction, 2026-12-10 (after FOLLOWUP135 closed):

> "খাতসমূহ থেকে কোনো খাত ইচ্ছা করলে ডিলিট করা যাবে। এমনিভাবে কাঠামো ডিলিট করার অপশন থাকা লাগবে কারণ যাতে ভুল হয়ে গেলে সেটা ডিলিট করা যায়। আর কাঠামো থেকে যখন কোনো নতুন কাঠামো তৈরি করা হয় তখন সমস্ত খাত অটোমেটিক পেয়ে যায়। তো এখান থেকে চাইলে ইউজার কোনো খাত রিমুভ করতে পারবে। সমস্ত খাত সমস্ত শ্রেণীতে থাকা বাধ্যতামূলক হবে না। এমনভাবে সেটআপ করা যায়।"

This supersedes the delete restrictions kept in FOLLOWUP135 A2/A3 (system templates undeletable, bill-referenced types undeletable). The director's decision now: **the user is in control — any fee type in their list can be deleted; structures can be deleted; a structure need not contain every fee type.**

## Director's clarification with screenshots (2026-12-10 12:27, AHM tenant)

Two screenshots from madrasa.qawmierp.shop pin the exact screens:

1. **Fee Types tab** (ফি'র খাতসমূহ, /dashboard/accounting/structure): each row shows only "ফান্ড পরিবর্তন" and "নিষ্ক্রিয় করুন" — there is **no delete button**, and one must be there. → Part A.
2. **New-structure modal** (নতুন ফি কাঠামো তৈরি): all fee types arrive pre-filled as items. His example: for শিশু শ্রেণি / প্রথম শ্রেণি he will not include the **বোর্ডিং ও খাবার ফি** item, because those classes have no boarding — he must be able to **remove that item from this structure**. → Part C.

Two distinct operations, do not conflate them:
- **Delete a fee type** (Part A): removes it from this madrasa's fee-type list entirely.
- **Remove an item from a structure** (Part C): the fee type stays in the list; it is simply not part of that one class's structure. Other structures keep it.

## Current state (code-verified at eab4b3e, 2026-12-10)

1. **Fee-type delete button renders only for `!isSystem` rows** (StructureClient fee-type table). The 11 system templates on grandfathered tenants (AHM, nomuna, test) show no delete button at all. `evaluateDeleteFeeTypeGuard` (lib/fee-management.ts) blocks system types and bill-referenced types; `finance_fee_config` raises for both on both storage paths.
2. **Structure delete already exists** (`deleteFeeStructure` in app/actions/fee-management.ts; button in StructureClient) but its confirmation is a native `confirm()` — the same pattern that silently no-ops in some browsers and is easy to miss. It needs to be clearly visible and use the in-page confirmation dialog (the pattern FOLLOWUP135's fee-type delete already uses).
3. **Structure editor items have no remove control.** The modal (StructureClient, "Items in structure") renders one row per item (name + frequency + amount) with no way to drop a type. New structures auto-fill ALL active types (line ~206: `items: activeTypes.map(...)`). The DB validation in `finance_fee_config` already accepts any non-empty subset (no duplicates; totals must equal the subset's sums) — the gap is UI + app-side assumptions, not the DB totals rule.

## Part A — Any fee type can be deleted

A1. Render the delete (মুছে ফেলুন) button on **every** fee-type row in StructureClient and GenerateClient, including system templates. Keep the in-page confirmation dialog (no native `confirm()`).

A2. Deletion semantics per storage kind:
   - **Tenant-owned rows** (custom types, preset-loaded copies): delete the row as today.
   - **Virtual system templates on grandfathered tenants**: record a per-tenant tombstone in the FOLLOWUP135 override store (`meta.fee_type_overrides[id]` with a deleted marker, e.g. `is_deleted: true`). Read-merge treats a tombstoned template as absent from the tenant's list. Other tenants are unaffected. Historical name resolution (FOLLOWUP135 B4) must still resolve the template's name for old bills/receipts.
   - **Metadata-path tenants**: same tombstone/override approach against their stored list + templates fallback.

A3. **Bill/structure-referenced types are deletable.** The confirmation dialog must state, before confirming: how many student bills and how many fee structures currently use the type, and that past bills and receipts keep their printed names. On confirm:
   - the type leaves the tenant's active list (per A2);
   - the type's item is removed from every fee structure of the tenant, and each structure's totals are recomputed from its remaining items (structures left with zero items are deleted too — or blocked with a clear message if that is simpler; choose one and cover it with a test);
   - existing student bills are NOT deleted or altered.

A4. Update `evaluateDeleteFeeTypeGuard` and the `finance_fee_config` delete branch so neither blocks system or referenced types any more. Keep: tenant isolation (a tenant can only affect its own list), the foreign-type guard ("অন্য প্রতিষ্ঠানের খাত" for genuinely foreign custom ids), and Step-Up behaviour exactly as today. If DB changes are needed, ship `supabase_followup136_*.sql` (repo root), written against the current repo definitions, deploy-safe fail-soft before the SQL runs; the commit body must name the exact file for the director to run.

## Part B — Structure delete, clearly available

B1. Every fee structure card/row in StructureClient gets a clearly visible delete control (labelled, not icon-only-hidden).

B2. Replace the native `confirm()` in the structure-delete handler with the in-page confirmation dialog used for fee-type deletion. The dialog text must state that already-generated student bills are NOT deleted — only the structure template is removed.

B3. `deleteFeeStructure` behaviour otherwise unchanged (Step-Up stays as today).

## Part C — Remove fee types from a structure

C1. In the structure create/edit modal, each item row gets a remove control (বাদ দিন / ✕). Removing updates the form state and the displayed totals immediately.

C2. An "খাত যোগ করুন" control lists the tenant's active fee types not currently in the structure and adds the chosen one back (default amount = the type's default amount, editable).

C3. Totals (মাসিক মোট / এককালীন মোট) are computed from the remaining items only. Saving must succeed with any non-empty subset — including a structure with no MONTHLY item and a structure with a single item. An empty item list is blocked with a clear Bengali message ("অন্তত একটি ফি খাত রাখুন").

C4. Audit the bill-generation path (GenerateClient, lib/finance/monthly-charges.ts, and anything reading structure items) for assumptions that every type is present; generation from a subset structure must bill only the included types. Do not change the FOLLOWUP133 totals contract (monthly total = MONTHLY items sum; onetime total = non-MONTHLY items sum — over the included items).

C5. Editing an existing structure starts from its stored items (not from all types) — already the case; keep it.

## Tests (all required; do not weaken or delete existing tests)

- Delete a system template on a grandfathered relational tenant → gone from that tenant's list, still present for another tenant; historical bill name still resolves.
- Delete a bill-referenced type → confirm data reports the counts; after delete, structures no longer contain the item and their totals match the remaining items; student bills unchanged.
- Delete a preset-loaded copy and a custom type → still works (F135 behaviour preserved).
- Structure create with a subset (e.g. only MONTHLY + ADMISSION) → saves; totals equal subset sums; bill generation bills only those types.
- Remove-then-re-add an item in the editor state → totals track correctly.
- Structure delete → structure gone, generated student bills remain.
- Full suite: tsc clean, all unit tests pass, `npm run build` passes.

## Live verification (after deploy + director-run SQL, by Muse)

1. AHM: delete one system template fee type (e.g. সনদ ও প্রশংসাপত্র ফি) → disappears from AHM's list; nomuna's list unchanged. (Restore not required — AHM is live data; Muse will instead verify the delete on the throwaway f135check tenant and on the test tenant, and only demonstrate on AHM if the director asks.)
2. f135check tenant: delete a preset type that is used in no bill; create a structure with only 3 of the types, save, generate-view shows only those; delete the structure; confirm in-page dialogs appear (no native confirm).
3. Nomuna: existing 3 structures and totals unchanged; test tenant baselines unchanged.
