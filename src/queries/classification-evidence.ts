import { and, asc, eq, inArray, isNotNull, isNull, lte, ne, notExists, or, sql } from "drizzle-orm";
import type { LedgrDb } from "@/db";
import {
  accounts, categories, merchants, transactions, transactionSplits,
  transactionClassificationDecisions as classification,
  transactionMerchantIdentityDecisions as identity,
  type AccountType,
} from "@/db/schema";
import { countRows } from "@/lib/query-helpers";
import { scopedQuery } from "@/lib/scoped-query";
import { buildTransactionConditions } from "./transactions";

const HISTORY_LIMIT = 20;
const REVIEWED_AUTOMATIC_SOURCES = ["rule", "merchant_default", "pfc"] as const;
type HistorySource = "manual" | (typeof REVIEWED_AUTOMATIC_SOURCES)[number];

interface ClassificationEvidence {
  accountType: AccountType | null;
  merchantIdentityStatus: "verified" | "unverified" | "unresolved";
  approvedMerchantDefault: { categoryId: string; categoryName: string } | null;
  historyMatch: "verified_merchant" | "exact_description" | null;
  history: Array<{
    categoryId: string;
    categoryName: string;
    source: HistorySource;
    count: number;
    mostRecentDate: string;
  }>;
  historyTruncated: boolean;
}

export async function getClassificationEvidence(
  householdId: string,
  candidateIds: string[],
  db: LedgrDb,
): Promise<Map<string, ClassificationEvidence>> {
  const result = new Map<string, ClassificationEvidence>();
  if (candidateIds.length === 0) return result;

  const scoped = scopedQuery(householdId, db);
  const verifiedLink = scoped.where(identity,
    eq(identity.id, transactions.merchantIdentityDecisionId),
    eq(identity.transactionId, transactions.id),
    eq(identity.merchantId, transactions.merchantId),
    or(
      and(eq(identity.outcome, "assigned"), inArray(identity.source, [
        "manual", "provider_merchant", "provider_counterparty", "approved_alias", "verified_canonical_name",
      ])),
      and(eq(identity.outcome, "inherited"), eq(identity.source, "manual")),
    ),
  );
  const candidates = db.$with("classification_candidates").as(
    db.select({
      id: transactions.id,
      originalName: transactions.originalName,
      currency: transactions.currency,
      direction: sql<number>`sign(${transactions.normalizedAmount})`.as("candidate_direction"),
      accountId: sql<string | null>`${accounts.id}`.as("owned_account_id"),
      accountType: accounts.type,
      hasMerchant: sql<boolean>`${merchants.id} is not null`.as("has_owned_merchant"),
      verifiedMerchantId: sql<string | null>`${identity.merchantId}`.as("verified_merchant_id"),
      defaultCategoryId: sql<string | null>`${categories.id}`.as("default_category_id"),
      defaultCategoryName: sql<string | null>`${categories.name}`.as("default_category_name"),
    }).from(transactions)
      .leftJoin(accounts, scoped.where(accounts, eq(accounts.id, transactions.accountId)))
      .leftJoin(merchants, scoped.where(merchants, eq(merchants.id, transactions.merchantId)))
      .leftJoin(identity, and(verifiedLink, sql`${merchants.identityStatus} <> 'retired'`))
      .leftJoin(categories, scoped.where(categories,
        eq(categories.id, merchants.categoryId),
        isNotNull(merchants.categoryDefaultApprovedAt),
        isNotNull(identity.id),
      ))
      .where(scoped.where(transactions, inArray(transactions.id, candidateIds))),
  );

  // Legacy rows can retain a source without a pointer. A present pointer must agree with the current assignment.
  const source = sql<HistorySource>`case when ${transactions.classificationDecisionId} is null
    then ${transactions.categorySource} else ${classification.source} end`;
  const recentDate = sql<string>`max(${transactions.date})`;
  const history = db.$with("classification_history").as(
    db.select({
      candidateId: sql<string>`${candidates.id}`.as("history_candidate_id"),
      categoryId: sql<string>`${categories.id}`.as("history_category_id"),
      categoryName: categories.name,
      source: source.as("history_source"),
      count: countRows().as("history_count"),
      mostRecentDate: recentDate.as("most_recent_date"),
      rank: sql<number>`row_number() over (partition by ${candidates.id}
        order by (${source} = 'manual') desc, ${recentDate} desc, ${categories.id}, ${source})`.as("history_rank"),
    }).from(transactions)
      .innerJoin(categories, scoped.where(categories, eq(categories.id, transactions.categoryId)))
      .leftJoin(identity, verifiedLink)
      .leftJoin(classification, scoped.where(classification,
        eq(classification.id, transactions.classificationDecisionId),
        eq(classification.transactionId, transactions.id),
        eq(classification.subjectType, "transaction"),
        eq(classification.categoryId, transactions.categoryId),
        eq(classification.source, transactions.categorySource),
        sql`${classification.outcome} <> 'inheritance_limited'`,
      ))
      .innerJoin(candidates, or(
        and(eq(transactions.merchantId, candidates.verifiedMerchantId), isNotNull(identity.id)),
        and(
          isNull(candidates.verifiedMerchantId),
          eq(transactions.accountId, candidates.accountId),
          eq(transactions.currency, candidates.currency),
          eq(transactions.originalName, candidates.originalName),
          sql`${candidates.originalName} ~ '[^[:space:]]' and ${candidates.direction} <> 0
            and sign(${transactions.normalizedAmount}) = ${candidates.direction}`,
          eq(source, "manual"),
        ),
      ))
      .where(scoped.where(transactions,
        ...buildTransactionConditions({}),
        ne(transactions.id, candidates.id),
        sql`${transactions.pending} is not true and ${transactions.isTransfer} is not true`,
        sql`${transactions.transferSource} is distinct from 'suggested'`,
        notExists(db.select({ id: transactionSplits.id }).from(transactionSplits)
          .where(eq(transactionSplits.transactionId, transactions.id))),
        or(eq(source, "manual"), and(eq(transactions.reviewed, true), inArray(source, REVIEWED_AUTOMATIC_SOURCES))),
      ))
      .groupBy(candidates.id, categories.id, categories.name, source),
  );

  const rows = await db.with(candidates, history).select({
    id: candidates.id,
    accountType: candidates.accountType,
    hasMerchant: candidates.hasMerchant,
    verifiedMerchantId: candidates.verifiedMerchantId,
    defaultCategoryId: candidates.defaultCategoryId,
    defaultCategoryName: candidates.defaultCategoryName,
    categoryId: history.categoryId,
    categoryName: history.categoryName,
    source: history.source,
    count: history.count,
    mostRecentDate: history.mostRecentDate,
  }).from(candidates)
    .leftJoin(history, and(eq(history.candidateId, candidates.id), lte(history.rank, HISTORY_LIMIT + 1)))
    .orderBy(asc(candidates.id), asc(history.rank));

  for (const row of rows) {
    const verified = row.verifiedMerchantId !== null;
    const evidence: ClassificationEvidence = result.get(row.id) ?? {
      accountType: row.accountType,
      merchantIdentityStatus: verified ? "verified" : row.hasMerchant ? "unverified" : "unresolved",
      approvedMerchantDefault: row.defaultCategoryId !== null && row.defaultCategoryName !== null
        ? { categoryId: row.defaultCategoryId, categoryName: row.defaultCategoryName }
        : null,
      historyMatch: null,
      history: [],
      historyTruncated: false,
    };
    result.set(row.id, evidence);

    if (row.categoryId === null || row.categoryName === null) continue;
    if (evidence.history.length === HISTORY_LIMIT) {
      evidence.historyTruncated = true;
      continue;
    }
    evidence.historyMatch = verified ? "verified_merchant" : "exact_description";
    evidence.history.push({
      categoryId: row.categoryId, categoryName: row.categoryName,
      source: row.source, count: row.count, mostRecentDate: row.mostRecentDate,
    });
  }
  return result;
}
