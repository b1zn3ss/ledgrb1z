import { eq, inArray, sql } from "drizzle-orm";
import { DatabaseError } from "pg";
import { z } from "zod";
import {
  categories,
  transactionClassificationDecisions as decisions,
  transactionSplits,
  transactions,
} from "@/db/schema";
import { classificationRevision, isEligibleForClassificationApproval } from "@/lib/categorization/approval-state";
import {
  applyClassificationDecisionInTransaction,
  CLASSIFICATION_PRIORITY,
} from "@/lib/categorization/decision-writer";
import { classificationApprovalRefSchema, classificationRevisionSchema } from "@/lib/categorization/evidence";
import { withHousehold } from "@/lib/household-context";
import { scopedQuery } from "@/lib/scoped-query";

const idSchema = z.string().min(1).max(256).regex(/^[^\s\p{Cc}\p{Cs}]+$/u);
export const classificationApplySchema = z.strictObject({
  approvals: z.array(z.strictObject({
    transactionId: idSchema,
    categoryId: idSchema,
    approvalRef: classificationApprovalRefSchema,
    expectedRevision: classificationRevisionSchema,
  })).min(1).max(25),
}).refine(({ approvals }) =>
  new Set(approvals.map(({ transactionId }) => transactionId)).size === approvals.length
  && new Set(approvals.map(({ approvalRef }) => approvalRef)).size === approvals.length,
);

type Approval = z.infer<typeof classificationApplySchema>["approvals"][number];
type ConflictReason = "transaction_unavailable" | "ineligible_transaction" | "stale_revision"
  | "category_unavailable" | "category_incompatible" | "approval_ref_conflict" | "concurrent_change";

export class ClassificationConflict extends Error {
  constructor(readonly reason: ConflictReason, readonly approval?: Approval) {
    super(reason);
  }
}

export async function applyApprovedClassifications(householdId: string, approvals: Approval[]) {
  try {
    return await withHousehold(householdId, async (tx) => {
      const scoped = scopedQuery(householdId, tx);
      const ids = approvals.map(({ transactionId }) => transactionId);
      const locked = await tx.select({
        id: transactions.id,
        categoryId: transactions.categoryId,
        categorySource: transactions.categorySource,
        pending: transactions.pending,
        reviewed: transactions.reviewed,
        isHidden: transactions.isHidden,
        deletedAt: transactions.deletedAt,
        isTransfer: transactions.isTransfer,
        transferSource: transactions.transferSource,
        transferPairId: transactions.transferPairId,
        normalizedAmount: transactions.normalizedAmount,
        revision: classificationRevision,
      }).from(transactions)
        .where(scoped.where(transactions, inArray(transactions.id, ids)))
        .orderBy(transactions.id)
        .for("update");
      const byId = new Map(locked.map((row) => [row.id, row]));

      // The parent lock also serializes split creation. Read split state after any lock wait.
      const splits = await tx.selectDistinct({ id: transactionSplits.transactionId })
        .from(transactionSplits)
        .where(inArray(transactionSplits.transactionId, locked.map(({ id }) => id)));
      const splitIds = new Set(splits.map(({ id }) => id));
      const approvalRef = sql<string>`${decisions.evidence}->>'approvalRef'`;
      const history = await tx.select({
        id: decisions.id,
        transactionId: decisions.transactionId,
        categoryId: decisions.categoryId,
        approvalRef,
        expectedRevision: sql<string>`${decisions.evidence}->>'expectedRevision'`,
      }).from(decisions).where(scoped.where(decisions,
        sql`${decisions.evidence}->>'trigger' = 'assistant_approved'`,
        inArray(approvalRef, approvals.map((approval) => approval.approvalRef)),
      ));
      const byRef = new Map(history.map((row) => [row.approvalRef, row]));

      const results = [];
      for (const approval of approvals) {
        const { transactionId, categoryId, approvalRef, expectedRevision } = approval;
        const row = byId.get(transactionId);
        if (!row) throw new ClassificationConflict("transaction_unavailable", approval);

        const previous = byRef.get(approvalRef);
        if (previous) {
          if (previous.transactionId !== transactionId || previous.categoryId !== categoryId
            || previous.expectedRevision !== expectedRevision) {
            throw new ClassificationConflict("approval_ref_conflict", approval);
          }
          results.push({ transactionId, categoryId, approvalRef, decisionId: previous.id, status: "already_applied" });
          continue;
        }

        if (row.deletedAt || !isEligibleForClassificationApproval(row, splitIds.has(transactionId))) {
          throw new ClassificationConflict("ineligible_transaction", approval);
        }
        if (row.revision !== expectedRevision) throw new ClassificationConflict("stale_revision", approval);

        const [category] = await tx.select({ id: categories.id, name: categories.name, isIncome: categories.isIncome })
          .from(categories)
          .where(scoped.where(categories, eq(categories.id, categoryId)))
          .for("share");
        if (!category) throw new ClassificationConflict("category_unavailable", approval);
        if (category.isIncome && row.normalizedAmount <= 0) {
          throw new ClassificationConflict("category_incompatible", approval);
        }

        const decision = await applyClassificationDecisionInTransaction(householdId, {
          transactionId,
          categoryId,
          source: "manual",
          decisionPriority: CLASSIFICATION_PRIORITY.manual,
          reviewed: true,
          onlyIfUncategorized: true,
          evidence: {
            version: 1,
            kind: "manual",
            trigger: "assistant_approved",
            category: { id: category.id, name: category.name },
            approvalRef,
            expectedRevision,
          },
        }, tx);
        if (!decision.applied) throw new ClassificationConflict("ineligible_transaction", approval);
        results.push({ transactionId, categoryId, approvalRef, decisionId: decision.decisionId, status: "applied" });
      }
      return results;
    });
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof DatabaseError ? error.cause : error;
    if (cause instanceof DatabaseError) {
      if (cause.code === "23505" && cause.constraint === "uq_classification_assistant_approval_ref") {
        throw new ClassificationConflict("approval_ref_conflict");
      }
      if (cause.code === "40P01" || cause.code === "40001") {
        throw new ClassificationConflict("concurrent_change");
      }
    }
    throw error;
  }
}
