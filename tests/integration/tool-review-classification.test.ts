import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LedgrDb } from "@/db";
import { bankConnections, households, merchants, transactions } from "@/db/schema";
import { updateMerchantDefaultCategoryScoped } from "@/actions/merchants";
import { applyClassificationDecision, CLASSIFICATION_PRIORITY } from "@/lib/categorization/decision-writer";
import { withHousehold } from "@/lib/household-context";
import { resolveMerchantIdentityInTransaction } from "@/lib/merchant-identity/resolver";
import * as categoryQueries from "@/queries/categories";
import * as evidenceQueries from "@/queries/classification-evidence";
import * as transactionQueries from "@/queries/transactions";
import {
  insertAccount,
  insertCategory,
  insertCategoryGroup,
  insertHousehold,
  insertMerchant,
  insertTransaction,
  insertTransactionSplit,
} from "./helpers";
import { createTestDb } from "./setup";

let db: LedgrDb;
vi.mock("@/db", () => ({ get db() { return db; } }));
vi.mock("@/lib/auth/session", () => ({ getHouseholdId: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const TOKEN = "test-machine-token-with-at-least-32-characters";
const reviewRoute = () => import("@/app/api/tools/review-queue/route");
const categoriesRoute = () => import("@/app/api/tools/categories/route");
const PROVIDER_MERCHANT = "private-provider-merchant-id";

function machineRequest(path: string) {
  return new Request(`http://localhost/api/tools/${path}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
}

describe("read-only classification tools", () => {
  let close: () => Promise<void>;
  let householdId: string;
  let otherHouseholdId: string;

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    ({ householdId: otherHouseholdId } = await insertHousehold(db, "Other household"));
  });

  beforeEach(async () => {
    ({ householdId } = await insertHousehold(db));
    vi.stubEnv("FINANCE_TOOL_API_ENABLED", "true");
    vi.stubEnv("FINANCE_TOOL_API_TOKEN", TOKEN);
    vi.stubEnv("FINANCE_TOOL_HOUSEHOLD_ID", householdId);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await close?.();
  });

  async function resolveMerchant(transactionId: string, owner = householdId) {
    const result = await withHousehold(owner, (tx) => resolveMerchantIdentityInTransaction(owner, {
      transactionId,
      provider: "plaid",
      displayName: "Example Market",
      aliasObservation: "EXAMPLE MARKET",
      identifiers: [{
        identifierType: "plaid_merchant_entity_id",
        value: PROVIDER_MERCHANT,
        source: "provider_merchant",
        role: "merchant",
        confidence: null,
      }],
    }, tx), db);
    if (result.status !== "assigned") throw new Error("Expected a verified merchant assignment");
    return result.merchantId;
  }

  it("matches the Review count and population across dates and classification states", async () => {
    const { GET } = await reviewRoute();
    const connectionId = "private-bank-connection";
    await db.insert(bankConnections).values({
      id: connectionId, householdId, provider: "plaid", credential: "private-credential",
    });
    const { accountId } = await insertAccount(db, householdId, { bankConnectionId: connectionId });
    const other = await insertAccount(db, otherHouseholdId);
    const { groupId } = await insertCategoryGroup(db, householdId);
    const { categoryId } = await insertCategory(db, householdId, groupId, { name: "Groceries" });
    const { groupId: foreignGroupId } = await insertCategoryGroup(db, otherHouseholdId);
    const { categoryId: foreignCategoryId } = await insertCategory(db, otherHouseholdId, foreignGroupId);
    const { merchantId: foreignMerchantId } = await insertMerchant(db, otherHouseholdId);
    await insertTransaction(db, otherHouseholdId, other.accountId, {
      merchantId: foreignMerchantId,
      categoryId: foreignCategoryId,
    });
    const { merchantId } = await insertMerchant(db, householdId, { name: "Market" });
    const insert = (values: Partial<typeof transactions.$inferInsert> = {}) =>
      insertTransaction(db, householdId, accountId, values);

    const oldDate = new Date(Date.now() - 200 * 86_400_000).toISOString().slice(0, 10);
    const candidate = await insert({ date: oldDate, name: "Market purchase", merchantId, normalizedAmount: -1250 });
    const assigned = await insert({ categoryId, categorySource: "rule" });
    const manualClear = await insert({ categoryId, reviewed: true });
    await applyClassificationDecision(householdId, {
      transactionId: manualClear.transactionId,
      categoryId: null,
      source: "manual",
      decisionPriority: CLASSIFICATION_PRIORITY.manual,
      evidence: { version: 1, kind: "manual", trigger: "single", category: null },
      reviewed: false,
    }, db);
    const pending = await insert({ pending: true });
    const transfer = await insert({ isTransfer: true, transferSource: "investment_account" });
    const suggested = await insert({ transferSource: "suggested" });
    const split = await insert();
    await insertTransactionSplit(db, split.transactionId, categoryId, 1000);
    const mismatched = await insert({ categoryId: foreignCategoryId });
    await insert({ reviewed: true });
    await insert({ isHidden: true });
    await insert({ deletedAt: new Date() });

    const filters = { reviewed: false };
    const expected = await withHousehold(householdId, async (tx) => ({
      summary: await transactionQueries.getTransactionSummary(householdId, filters, tx),
      page: await transactionQueries.getTransactions(householdId, filters, 50, null, tx),
    }), db);
    const response = await GET(machineRequest("review-queue"));
    expect(response.status).toBe(200);
    const page = await response.json();
    expect(page.totalUnreviewed).toBe(8);
    expect(page.totalUnreviewed).toBe(expected.summary.count);
    expect(page.transactions.map((row: { id: string }) => row.id)).toEqual(
      expected.page.rows.map((row) => row.id),
    );
    expect(page.nextCursor).toBeNull();
    expect(page.transactions).toEqual(expect.arrayContaining([
      {
        id: candidate.transactionId, date: oldDate, name: "Market purchase", amountCents: -1250,
        currency: "USD", merchantId, merchantName: "Market", categoryId: null, categoryName: null,
        categorySource: null, pending: false, isTransfer: false, transferSource: null,
        hasSplits: false, classificationEligible: true,
        classificationRevision: expect.stringMatching(/^[\da-f]{64}$/),
        classificationEvidence: {
          accountType: "checking", merchantIdentityStatus: "unverified", approvedMerchantDefault: null,
          historyMatch: null, history: [], historyTruncated: false,
        },
      },
      expect.objectContaining({ id: assigned.transactionId, categoryId, categoryName: "Groceries", categorySource: "rule", classificationEligible: false }),
      expect.objectContaining({ id: manualClear.transactionId, categoryId: null, categorySource: "manual", classificationEligible: false }),
      expect.objectContaining({ id: pending.transactionId, pending: true, classificationEligible: false }),
      expect.objectContaining({ id: transfer.transactionId, isTransfer: true, transferSource: "investment_account", classificationEligible: false }),
      expect.objectContaining({ id: suggested.transactionId, isTransfer: false, transferSource: "suggested", classificationEligible: false }),
      expect.objectContaining({ id: split.transactionId, hasSplits: true, classificationEligible: false }),
      expect.objectContaining({ id: mismatched.transactionId, categoryId: null, categoryName: null, merchantId: null, merchantName: null, classificationEligible: false }),
    ]));
    const serialized = JSON.stringify(page);
    for (const value of [householdId, connectionId, "private-credential", foreignCategoryId, foreignMerchantId]) {
      expect(serialized).not.toContain(value);
    }
    const [clear] = await db.select().from(transactions).where(eq(transactions.id, manualClear.transactionId));
    expect(clear).toMatchObject({ reviewed: false, categoryId: null, categorySource: "manual" });
    expect(page.transactions.filter((row: { classificationEligible: boolean }) => !row.classificationEligible)
      .every((row: object) => !("classificationEvidence" in row))).toBe(true);
  });

  it("keeps approved defaults and conflicting verified history with separate provenance", async () => {
    const { GET } = await reviewRoute();
    const { accountId } = await insertAccount(db, householdId, { type: "credit" });
    const { groupId } = await insertCategoryGroup(db, householdId);
    const groceries = (await insertCategory(db, householdId, groupId, { name: "Groceries" })).categoryId;
    const pharmacy = (await insertCategory(db, householdId, groupId, { name: "Pharmacy" })).categoryId;
    const candidate = await insertTransaction(db, householdId, accountId);
    const merchantId = await resolveMerchant(candidate.transactionId);
    await db.update(merchants).set({ categoryId: groceries }).where(eq(merchants.id, merchantId));
    const beforeApproval = await (await GET(machineRequest("review-queue"))).json();
    expect(beforeApproval.transactions[0].classificationEvidence).toMatchObject({
      merchantIdentityStatus: "verified", approvedMerchantDefault: null,
    });
    await updateMerchantDefaultCategoryScoped(householdId, merchantId, groceries, db);
    const first = await insertTransaction(db, householdId, accountId, { date: "2026-03-08" });
    await resolveMerchant(first.transactionId);
    await applyClassificationDecision(householdId, {
      transactionId: first.transactionId,
      categoryId: groceries,
      source: "manual",
      decisionPriority: CLASSIFICATION_PRIORITY.manual,
      evidence: { version: 1, kind: "manual", trigger: "single", category: { id: groceries, name: "Groceries" } },
    }, db);
    for (const [categoryId, categorySource, date, reviewed] of [
      [groceries, "manual", "2026-04-08", true],
      [pharmacy, "manual", "2026-04-07", true],
      [groceries, "rule", "2026-04-09", true],
      [pharmacy, "pfc", "2026-04-10", false],
      [pharmacy, "ai", "2026-04-11", true],
      [pharmacy, "ai_low_confidence", "2026-04-12", true],
    ] as const) {
      const history = await insertTransaction(db, householdId, accountId, { categoryId, categorySource, date, reviewed });
      await resolveMerchant(history.transactionId);
    }
    // A known merchant record does not verify a legacy transaction link.
    await insertTransaction(db, householdId, accountId, {
      merchantId, categoryId: pharmacy, categorySource: "manual", reviewed: true,
    });
    const queue = await (await GET(machineRequest("review-queue"))).json();
    const row = queue.transactions.find((row: { id: string }) => row.id === candidate.transactionId);
    expect(row.classificationEvidence).toEqual({
      accountType: "credit",
      merchantIdentityStatus: "verified",
      approvedMerchantDefault: { categoryId: groceries, categoryName: "Groceries" },
      historyMatch: "verified_merchant",
      history: [
        { categoryId: groceries, categoryName: "Groceries", source: "manual", count: 2, mostRecentDate: "2026-04-08" },
        { categoryId: pharmacy, categoryName: "Pharmacy", source: "manual", count: 1, mostRecentDate: "2026-04-07" },
        { categoryId: groceries, categoryName: "Groceries", source: "rule", count: 1, mostRecentDate: "2026-04-09" },
      ],
      historyTruncated: false,
    });
    expect(JSON.stringify(queue)).not.toContain(PROVIDER_MERCHANT);
  });

  it("uses exact original descriptions on the same account, currency, and direction without verifying the merchant", async () => {
    const { GET } = await reviewRoute();
    const { accountId } = await insertAccount(db, householdId);
    const { accountId: otherAccountId } = await insertAccount(db, householdId);
    const { groupId } = await insertCategoryGroup(db, householdId);
    const { categoryId } = await insertCategory(db, householdId, groupId, { name: "Dining" });
    const { merchantId } = await insertMerchant(db, householdId, {
      identityStatus: "provider_verified", categoryId, categoryDefaultApprovedAt: new Date(),
    });
    const originalName = "SHOP 1234";
    const candidate = await insertTransaction(db, householdId, accountId, { originalName, merchantId });
    const history = { originalName, merchantId, categoryId, categorySource: "manual", reviewed: true };
    await insertTransaction(db, householdId, accountId, { ...history, name: "Different Clean Name", date: "2026-04-06" });
    await insertTransaction(db, householdId, accountId, { ...history, originalName: "SHOP 1235" });
    await insertTransaction(db, householdId, accountId, { ...history, currency: "CAD" });
    await insertTransaction(db, householdId, accountId, { ...history, normalizedAmount: -1000 });
    await insertTransaction(db, householdId, accountId, { ...history, categorySource: "rule" });
    await insertTransaction(db, householdId, otherAccountId, history);

    const queue = await (await GET(machineRequest("review-queue"))).json();
    expect(queue.transactions[0]).toMatchObject({
      id: candidate.transactionId,
      classificationEvidence: {
        accountType: "checking", merchantIdentityStatus: "unverified", approvedMerchantDefault: null,
        historyMatch: "exact_description",
        history: [{ categoryId, categoryName: "Dining", source: "manual", count: 1, mostRecentDate: "2026-04-06" }],
        historyTruncated: false,
      },
    });
  });

  it("excludes other households and transactions outside ordinary classification", async () => {
    const { GET } = await reviewRoute();
    const { accountId } = await insertAccount(db, householdId);
    const { groupId } = await insertCategoryGroup(db, householdId);
    const { categoryId } = await insertCategory(db, householdId, groupId);
    const { accountId: foreignAccount } = await insertAccount(db, otherHouseholdId, { type: "loan" });
    const { groupId: foreignGroup } = await insertCategoryGroup(db, otherHouseholdId);
    const { categoryId: foreignCategory } = await insertCategory(db, otherHouseholdId, foreignGroup, { name: "Private category" });
    const candidate = await insertTransaction(db, householdId, accountId);
    await resolveMerchant(candidate.transactionId);
    const foreignCandidate = await insertTransaction(db, householdId, foreignAccount);
    const foreign = await insertTransaction(db, otherHouseholdId, foreignAccount, {
      categoryId: foreignCategory, categorySource: "manual", reviewed: true,
    });
    await resolveMerchant(foreign.transactionId, otherHouseholdId);
    const fallback = await insertTransaction(db, householdId, accountId, { originalName: "FALLBACK" });
    // A foreign row can reference an owned account and category at the FK level.
    await insertTransaction(db, otherHouseholdId, accountId, {
      originalName: "FALLBACK", categoryId, categorySource: "manual", reviewed: true,
    });
    for (const overrides of [
      { isHidden: true }, { deletedAt: new Date() }, { pending: true }, { isTransfer: true },
      { transferSource: "suggested" as const },
    ]) {
      const history = await insertTransaction(db, householdId, accountId, {
        ...overrides, categoryId, categorySource: "manual", reviewed: true,
      });
      await resolveMerchant(history.transactionId);
    }
    const split = await insertTransaction(db, householdId, accountId, {
      categoryId, categorySource: "manual", reviewed: true,
    });
    await resolveMerchant(split.transactionId);
    await insertTransactionSplit(db, split.transactionId, categoryId, 1000);
    const foreignAssignment = await insertTransaction(db, householdId, accountId, {
      categoryId: foreignCategory, categorySource: "manual", reviewed: true,
    });
    await resolveMerchant(foreignAssignment.transactionId);

    const response = await GET(machineRequest("review-queue"));
    expect(response.status).toBe(200);
    const queue = await response.json();
    expect(queue.transactions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: candidate.transactionId, classificationEvidence: {
        accountType: "checking", merchantIdentityStatus: "verified", approvedMerchantDefault: null,
        historyMatch: null, history: [], historyTruncated: false,
      } }),
      expect.objectContaining({ id: foreignCandidate.transactionId, classificationEvidence: expect.objectContaining({
        accountType: null, history: [],
      }) }),
      expect.objectContaining({ id: fallback.transactionId, classificationEvidence: expect.objectContaining({ history: [] }) }),
    ]));
    expect(JSON.stringify(queue)).not.toContain(foreignCategory);
  });

  it("caps history groups and signals when qualifying groups were omitted", async () => {
    const { GET } = await reviewRoute();
    const { accountId } = await insertAccount(db, householdId);
    const { groupId } = await insertCategoryGroup(db, householdId);
    await insertTransaction(db, householdId, accountId);
    for (let day = 1; day <= 21; day++) {
      const { categoryId } = await insertCategory(db, householdId, groupId, { name: `Category ${day}` });
      await insertTransaction(db, householdId, accountId, {
        categoryId, categorySource: "manual", reviewed: true, date: `2026-04-${String(day).padStart(2, "0")}`,
      });
    }

    const queue = await (await GET(machineRequest("review-queue"))).json();
    const { history, historyTruncated } = queue.transactions[0].classificationEvidence;
    expect(history).toHaveLength(20);
    expect(history[0]).toMatchObject({ mostRecentDate: "2026-04-21", count: 1 });
    expect(history[19]).toMatchObject({ mostRecentDate: "2026-04-02", count: 1 });
    expect(historyTruncated).toBe(true);
  });

  it("paginates deterministically across equal dates and returns the full count on each page", async () => {
    const { GET } = await reviewRoute();
    const { accountId } = await insertAccount(db, householdId);
    const ids = Array.from({ length: 51 }, (_, index) => `review-${String(index).padStart(2, "0")}`).reverse();
    await db.insert(transactions).values(ids.map((id) => ({
      id, householdId, accountId, date: "2026-05-01", name: id, originalName: id,
      amount: 100, normalizedAmount: -100,
    })));
    const { groupId } = await insertCategoryGroup(db, householdId);
    const { categoryId } = await insertCategory(db, householdId, groupId);
    await insertTransaction(db, householdId, accountId, {
      originalName: ids[25], normalizedAmount: -100, date: "2026-04-30",
      categoryId, categorySource: "manual", reviewed: true,
    });

    const first = await (await GET(machineRequest("review-queue"))).json();
    expect(first.totalUnreviewed).toBe(51);
    expect(first.transactions.map((row: { id: string }) => row.id)).toEqual(ids.slice(0, 25));
    expect(first.transactions[0].classificationEvidence).toMatchObject({ history: [], historyTruncated: false });
    expect(first.nextCursor).toEqual(expect.any(String));

    const params = new URLSearchParams({ cursor: first.nextCursor, limit: "50" });
    const second = await (await GET(machineRequest(`review-queue?${params}`))).json();
    expect(second.totalUnreviewed).toBe(51);
    expect(second.transactions.map((row: { id: string }) => row.id)).toEqual(ids.slice(25));
    expect(second.transactions[0].classificationEvidence).toMatchObject({
      historyMatch: "exact_description",
      history: [{ categoryId, source: "manual", count: 1, mostRecentDate: "2026-04-30" }],
    });
    expect(second.nextCursor).toBeNull();
  });

  it("scans the same queue with original descriptions and account names in the lightweight matching view", async () => {
    const { GET } = await reviewRoute();
    const { accountId } = await insertAccount(db, householdId, { name: "Payroll checking" });
    const { groupId } = await insertCategoryGroup(db, householdId);
    const { categoryId } = await insertCategory(db, householdId, groupId);
    const eligible = await insertTransaction(db, householdId, accountId, {
      date: "2026-05-02", name: "Cleaned deposit", originalName: "ACH HIG Manco 01",
      amount: -400000, normalizedAmount: 400000,
    });
    const protectedRow = await insertTransaction(db, householdId, accountId, {
      date: "2026-05-01", name: "Cleaned deposit", originalName: "ACH HIG Manco 02", categoryId,
    });

    const firstResponse = await GET(machineRequest("review-queue?view=match&limit=1"));
    expect(firstResponse.status).toBe(200);
    const first = await firstResponse.json();
    expect(first.totalUnreviewed).toBe(2);
    expect(first.transactions[0]).toMatchObject({
      id: eligible.transactionId, originalName: "ACH HIG Manco 01", name: "Cleaned deposit",
      accountId, accountName: "Payroll checking", hasCategory: false, amountCents: 400000,
      classificationEligible: true, classificationRevision: expect.stringMatching(/^[\da-f]{64}$/),
    });
    expect(first.transactions[0]).not.toHaveProperty("classificationEvidence");
    const params = new URLSearchParams({ view: "match", limit: "1", cursor: first.nextCursor });
    const second = await (await GET(machineRequest(`review-queue?${params}`))).json();
    expect(second.totalUnreviewed).toBe(2);
    expect(second.nextCursor).toBeNull();
    expect(second.transactions[0]).toMatchObject({
      id: protectedRow.transactionId, originalName: "ACH HIG Manco 02", hasCategory: true, classificationEligible: false,
    });
    expect(second.transactions[0]).not.toHaveProperty("classificationRevision");
  });

  it("returns only the household taxonomy and its classification semantics", async () => {
    const { GET } = await categoriesRoute();
    const { groupId } = await insertCategoryGroup(db, householdId, { name: "Income" });
    const category = {
      name: "Payroll", isIncome: true, isSystem: true,
      includeTransferInSpending: false, includeTransferInCashFlow: true,
    };
    const { categoryId } = await insertCategory(db, householdId, groupId, { ...category, icon: "Banknote" });
    const { groupId: otherGroup } = await insertCategoryGroup(db, otherHouseholdId);
    await insertCategory(db, otherHouseholdId, otherGroup);
    await insertCategory(db, otherHouseholdId, groupId, { name: "Foreign category in owned group" });

    const response = await GET(machineRequest("categories"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ groups: [{
      id: groupId, name: "Income", categories: [{ id: categoryId, ...category }],
    }] });
  });

  it.each(["review-queue", "categories"] as const)("enforces PostgreSQL read-only mode for %s", async (path) => {
    const { GET } = await (path === "review-queue" ? reviewRoute() : categoriesRoute());
    const id = `must-not-persist-${path}`;
    let writeError: unknown;
    async function attemptWrite(tx?: LedgrDb): Promise<never> {
      try {
        await tx!.insert(households).values({ id, name: "Must not persist" });
      } catch (error) {
        writeError = error;
        throw error;
      }
      throw new Error("PostgreSQL accepted the write");
    }
    if (path === "review-queue") {
      const { accountId } = await insertAccount(db, householdId);
      await insertTransaction(db, householdId, accountId);
      vi.spyOn(evidenceQueries, "getClassificationEvidence").mockImplementationOnce((...args) => attemptWrite(args[2]));
    } else {
      vi.spyOn(categoryQueries, "getCategories").mockImplementationOnce((...args) => attemptWrite(args[1]));
    }

    const response = await GET(machineRequest(path));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "internal_error", message: "Internal server error" });
    expect(writeError).toMatchObject({ cause: { code: "25006" } });
    expect(await db.select().from(households).where(eq(households.id, id))).toEqual([]);
  });
});
