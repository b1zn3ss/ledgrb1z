import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LedgrDb } from "@/db";
import { categories, transactionClassificationDecisions as decisions, transactions } from "@/db/schema";
import {
  applyClassificationDecision,
  applyClassificationDecisionInTransaction,
  CLASSIFICATION_PRIORITY,
} from "@/lib/categorization/decision-writer";
import { withHousehold } from "@/lib/household-context";
import { POST } from "@/app/api/tools/classification-apply/route";
import { GET } from "@/app/api/tools/review-queue/route";
import {
  insertAccount, insertCategory, insertCategoryGroup, insertHousehold, insertTransaction, insertTransactionSplit,
} from "./helpers";
import { createTestDb } from "./setup";

let db: LedgrDb;
vi.mock("@/db", () => ({ get db() { return db; } }));
vi.mock("@/lib/auth/session", () => ({ getHouseholdId: vi.fn() }));

const READ_TOKEN = "local-test-read-token";
const WRITE_TOKEN = "local-test-dedicated-write-token";
const APPLY_URL = "http://localhost/api/tools/classification-apply";
const QUEUE_URL = "http://localhost/api/tools/review-queue";
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

function apply(approvals: unknown, headers: HeadersInit = bearer(WRITE_TOKEN)) {
  return POST(new Request(APPLY_URL, {
    method: "POST", headers, body: JSON.stringify({ approvals }),
  }));
}

async function queue(token = READ_TOKEN) {
  const response = await GET(new Request(QUEUE_URL, { headers: bearer(token) }));
  expect(response.status).toBe(200);
  return await response.json() as {
    totalUnreviewed: number;
    transactions: Array<{ id: string; classificationEligible: boolean; classificationRevision?: string }>;
  };
}

async function expectConflict(response: Response, reason: string) {
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: "classification_conflict", reason });
}

const setTransaction = (id: string, overrides: Partial<typeof transactions.$inferInsert>) =>
  db.update(transactions).set(overrides).where(eq(transactions.id, id));
const readTransaction = async (id: string) =>
  (await db.select().from(transactions).where(eq(transactions.id, id)))[0];
const audit = (id: string) => db.select().from(decisions).where(eq(decisions.transactionId, id));

describe("approved classification writes", () => {
  let close: () => Promise<void>;
  let householdId: string;
  let accountId: string;
  let categoryId: string;
  let incomeId: string;
  let foreign: { householdId: string; accountId: string; categoryId: string };

  async function setupHousehold() {
    const { householdId } = await insertHousehold(db);
    const { accountId } = await insertAccount(db, householdId);
    const { groupId } = await insertCategoryGroup(db, householdId);
    const { categoryId } = await insertCategory(db, householdId, groupId, { name: "Groceries" });
    const { categoryId: incomeId } = await insertCategory(db, householdId, groupId, { isIncome: true });
    return { householdId, accountId, categoryId, incomeId };
  }

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    foreign = await setupHousehold();
  });

  beforeEach(async () => {
    ({ householdId, accountId, categoryId, incomeId } = await setupHousehold());
    vi.stubEnv("FINANCE_TOOL_API_ENABLED", "true");
    vi.stubEnv("FINANCE_TOOL_API_TOKEN", READ_TOKEN);
    vi.stubEnv("FINANCE_TOOL_HOUSEHOLD_ID", householdId);
    vi.stubEnv("FINANCE_CLASSIFICATION_WRITE_ENABLED", "true");
    vi.stubEnv("FINANCE_CLASSIFICATION_WRITE_TOKEN", WRITE_TOKEN);
  });

  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => { await close?.(); });

  async function candidate(overrides: Partial<typeof transactions.$inferInsert> = {}) {
    const { transactionId } = await insertTransaction(db, householdId, accountId, overrides);
    const row = (await queue()).transactions.find(({ id }) => id === transactionId);
    expect(row?.classificationEligible).toBe(true);
    const expectedRevision = row?.classificationRevision;
    if (!expectedRevision) throw new Error("Eligible transaction has no revision");
    return { transactionId, categoryId, approvalRef: `approval:${transactionId}`, expectedRevision };
  }

  const clear = (transactionId: string) => ({
    transactionId, categoryId: null, source: "manual" as const, reviewed: false,
    decisionPriority: CLASSIFICATION_PRIORITY.manual,
    evidence: { version: 1, kind: "manual", trigger: "single", category: null } as const,
  });

  it("requires the dedicated machine credential and exact POST route", async () => {
    const approval = await candidate();
    for (const headers of [
      {},
      bearer(READ_TOKEN),
      bearer("unrecognized"),
      { Authorization: `Basic ${WRITE_TOKEN}` },
      { ...bearer(WRITE_TOKEN), Origin: "http://localhost" },
      { ...bearer(WRITE_TOKEN), Origin: "null" },
      { ...bearer(WRITE_TOKEN), "Sec-Fetch-Site": "same-origin" },
      { ...bearer(WRITE_TOKEN), Cookie: "better-auth.session_token=test" },
    ]) {
      const response = await apply([approval], headers);
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    }
    expect((await POST(new Request(APPLY_URL, { headers: bearer(WRITE_TOKEN) }))).status).toBe(401);
    expect((await POST(new Request(`${APPLY_URL}/other`, {
      method: "POST", headers: bearer(WRITE_TOKEN),
    }))).status).toBe(401);
    expect((await GET(new Request(QUEUE_URL, { headers: bearer(WRITE_TOKEN) }))).status).toBe(401);
    expect(await audit(approval.transactionId)).toHaveLength(0);
  });

  it("fails closed by default and for invalid write configuration", async () => {
    const approval = await candidate();
    vi.stubEnv("FINANCE_CLASSIFICATION_WRITE_ENABLED", undefined);
    expect((await apply([approval])).status).toBe(401);
    expect((await queue()).totalUnreviewed).toBe(1);
    vi.stubEnv("FINANCE_CLASSIFICATION_WRITE_ENABLED", "false");
    expect((await apply([approval])).status).toBe(401);
    vi.stubEnv("FINANCE_CLASSIFICATION_WRITE_ENABLED", "true");
    vi.stubEnv("FINANCE_CLASSIFICATION_WRITE_TOKEN", undefined);
    expect((await apply([approval])).status).toBe(401);
    vi.stubEnv("FINANCE_CLASSIFICATION_WRITE_TOKEN", READ_TOKEN);
    expect((await apply([approval], bearer(READ_TOKEN))).status).toBe(401);
    vi.stubEnv("FINANCE_CLASSIFICATION_WRITE_TOKEN", WRITE_TOKEN);
    vi.stubEnv("FINANCE_TOOL_HOUSEHOLD_ID", "");
    expect((await apply([approval])).status).toBe(401);
    expect(await audit(approval.transactionId)).toHaveLength(0);
  });

  it("validates the body before any mutation", async () => {
    const approval = await candidate();
    for (const approvals of [
      [],
      Array.from({ length: 26 }, (_, index) => ({
        ...approval, transactionId: `id-${index}`, approvalRef: `ref-${index}`,
      })),
      [approval, { ...approval, approvalRef: "another-ref" }],
      [approval, { ...approval, transactionId: "another-id" }],
      [{ ...approval, approvalRef: undefined }],
      [{ ...approval, categoryId: null }],
      [{ ...approval, expectedRevision: "invalid" }],
      [{ ...approval, merchantId: "extra-field" }],
    ]) {
      expect((await apply(approvals)).status).toBe(400);
    }
    for (const body of ["{", JSON.stringify({ approvals: [approval], householdId: foreign.householdId })]) {
      expect((await POST(new Request(APPLY_URL, { method: "POST", headers: bearer(WRITE_TOKEN), body }))).status).toBe(400);
    }
    expect(await audit(approval.transactionId)).toHaveLength(0);
  });

  it("scopes transaction, category and approval history to the configured household", async () => {
    const approval = await candidate();
    const { transactionId } = await insertTransaction(db, foreign.householdId, foreign.accountId);
    vi.stubEnv("FINANCE_TOOL_HOUSEHOLD_ID", foreign.householdId);
    const foreignRevision = (await queue()).transactions.find(({ id }) => id === transactionId)?.classificationRevision;
    const foreignApproval = {
      ...approval, transactionId, categoryId: foreign.categoryId, expectedRevision: foreignRevision,
    };
    expect((await apply([foreignApproval])).status).toBe(200);
    vi.stubEnv("FINANCE_TOOL_HOUSEHOLD_ID", householdId);

    await expectConflict(await apply([foreignApproval]), "transaction_unavailable");
    await expectConflict(await apply([{ ...approval, categoryId: foreign.categoryId }]), "category_unavailable");
    expect((await apply([approval])).status).toBe(200);
    expect(await audit(transactionId)).toHaveLength(1);
    expect(await audit(approval.transactionId)).toHaveLength(1);
  });

  it("detects edits even when updatedAt did not change", async () => {
    const approval = await candidate();
    const before = await readTransaction(approval.transactionId);
    await setTransaction(approval.transactionId, { name: "Edited description" });
    const after = await readTransaction(approval.transactionId);
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect((await queue()).transactions[0].classificationRevision).not.toBe(approval.expectedRevision);
    await expectConflict(await apply([approval]), "stale_revision");
    expect(await audit(approval.transactionId)).toHaveLength(0);
  });

  it("protects assigned, manual-cleared, reviewed, pending, hidden, deleted, split and transfer rows", async () => {
    const patches = [
      { categoryId, categorySource: "pfc" },
      { reviewed: true },
      { pending: true },
      { isHidden: true },
      { deletedAt: new Date() },
      { isTransfer: true, transferSource: "manual" },
      { transferSource: "suggested" },
      { transferPairId: "paired-transaction" },
    ] as const;
    for (const patch of patches) {
      const approval = await candidate();
      await setTransaction(approval.transactionId, patch);
      await expectConflict(await apply([approval]), "ineligible_transaction");
      expect(await audit(approval.transactionId)).toHaveLength(0);
    }
    const split = await candidate();
    await insertTransactionSplit(db, split.transactionId, categoryId, 500);
    await expectConflict(await apply([split]), "ineligible_transaction");
    const manual = await candidate();
    await applyClassificationDecision(householdId, clear(manual.transactionId), db);
    await expectConflict(await apply([manual]), "ineligible_transaction");
    expect(await audit(manual.transactionId)).toHaveLength(1);
    for (const row of (await queue()).transactions) {
      expect(row.classificationEligible).toBe(false);
      expect(row).not.toHaveProperty("classificationRevision");
    }
  });

  it("rechecks the transaction after waiting for a concurrent manual clear", async () => {
    const approval = await candidate();
    const pending = await withHousehold(householdId, async (tx) => {
      await applyClassificationDecisionInTransaction(householdId, clear(approval.transactionId), tx);
      const response = apply([approval]);
      await vi.waitFor(async () => {
        const { rows } = await db.execute(sql`select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock' and query like '%for update%'`);
        expect(rows).toHaveLength(1);
      });
      return { response };
    }, db);
    await expectConflict(await pending.response, "ineligible_transaction");
    expect(await readTransaction(approval.transactionId)).toMatchObject({
      categoryId: null, categorySource: "manual", reviewed: false,
    });
    expect(await audit(approval.transactionId)).toHaveLength(1);
  });

  it("serializes duplicate requests and recognizes a replay after a later edit", async () => {
    const approval = await candidate();
    const responses = await Promise.all([apply([approval]), apply([approval])]);
    expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    const payloads = await Promise.all(responses.map((response) => response.json()));
    const [decision] = await audit(approval.transactionId);
    expect(await audit(approval.transactionId)).toHaveLength(1);
    expect(payloads.map(({ results }) => results[0].status).sort()).toEqual(["already_applied", "applied"]);
    expect(payloads.map(({ results }) => results[0].decisionId)).toEqual([decision.id, decision.id]);

    await applyClassificationDecision(householdId, clear(approval.transactionId), db);
    const replay = await apply([approval]);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ results: [{
      transactionId: approval.transactionId, categoryId, approvalRef: approval.approvalRef,
      decisionId: decision.id, status: "already_applied",
    }] });
    expect(await readTransaction(approval.transactionId)).toMatchObject({ categoryId: null, reviewed: false });
    expect(await audit(approval.transactionId)).toHaveLength(2);
    await expectConflict(await apply([{ ...approval, categoryId: incomeId }]), "approval_ref_conflict");
    await expectConflict(await apply([{ ...approval, expectedRevision: "0".repeat(64) }]), "approval_ref_conflict");
  });

  it("allows only one concurrent use of an approval reference for different transactions", async () => {
    const first = await candidate();
    const second = await candidate();
    const responses = await Promise.all([apply([first]), apply([{ ...second, approvalRef: first.approvalRef }])]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    await expectConflict(responses.find(({ status }) => status === 409)!, "approval_ref_conflict");
    expect([...(await audit(first.transactionId)), ...(await audit(second.transactionId))]).toHaveLength(1);
  });

  it("rolls back the whole batch when a later item conflicts", async () => {
    const first = await candidate();
    const second = await candidate();
    await setTransaction(second.transactionId, { name: "Changed" });
    await expectConflict(await apply([first, second]), "stale_revision");
    expect(await readTransaction(first.transactionId)).toMatchObject({ categoryId: null, reviewed: false });
    expect(await audit(first.transactionId)).toHaveLength(0);
    expect((await queue()).totalUnreviewed).toBe(2);
    expect((await apply([first])).status).toBe(200);
  });

  it("validates current category semantics and records only successful approved assignments", async () => {
    const debit = await candidate({ amount: 500, normalizedAmount: -500 });
    const zero = await candidate({ amount: 0, normalizedAmount: 0 });
    const refund = await candidate({ amount: -500, normalizedAmount: 500 });
    const deposit = await candidate({ amount: -800, normalizedAmount: 800 });

    await db.update(categories).set({ isIncome: true }).where(eq(categories.id, categoryId));
    await expectConflict(await apply([debit]), "category_incompatible");
    await expectConflict(await apply([zero]), "category_incompatible");
    await db.update(categories).set({ isIncome: false, name: "Approved groceries" }).where(eq(categories.id, categoryId));

    const response = await apply([debit, refund, { ...deposit, categoryId: incomeId }]);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const { results } = await response.json();
    expect(results.map(({ status }: { status: string }) => status)).toEqual(["applied", "applied", "applied"]);
    expect(results.map(({ transactionId }: { transactionId: string }) => transactionId))
      .toEqual([debit.transactionId, refund.transactionId, deposit.transactionId]);
    expect(await readTransaction(debit.transactionId)).toMatchObject({
      categoryId, categorySource: "manual", reviewed: true, classificationDecisionId: results[0].decisionId,
    });
    expect(await readTransaction(refund.transactionId)).toMatchObject({ categoryId, reviewed: true, normalizedAmount: 500 });
    expect(await readTransaction(deposit.transactionId)).toMatchObject({ categoryId: incomeId, reviewed: true });
    expect(await audit(debit.transactionId)).toEqual([expect.objectContaining({
      id: results[0].decisionId, source: "manual", categoryId, subjectType: "transaction", outcome: "applied",
      decisionPriority: CLASSIFICATION_PRIORITY.manual,
      evidence: {
        version: 1, kind: "manual", trigger: "assistant_approved",
        category: { id: categoryId, name: "Approved groceries" },
        approvalRef: debit.approvalRef, expectedRevision: debit.expectedRevision,
      },
    })]);
    expect(await queue()).toMatchObject({ totalUnreviewed: 1, transactions: [{ id: zero.transactionId }] });
  });
});
