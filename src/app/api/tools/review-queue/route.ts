import {
  invalidFinanceToolRequest,
  resolveFinanceToolCaller,
  runFinanceToolRead,
} from "@/lib/tools/finance-tool-auth";
import { parseToolReviewQueueParams } from "@/lib/tools/transaction-params";
import { getClassificationEvidence } from "@/queries/classification-evidence";
import { getTransactions, getTransactionSummary } from "@/queries/transactions";

export async function GET(request: Request) {
  const resolved = await resolveFinanceToolCaller(request);
  if (!resolved.success) return resolved.response;

  const parsed = parseToolReviewQueueParams(new URL(request.url).searchParams);
  if (!parsed.success) return invalidFinanceToolRequest(parsed.message);

  const { limit, cursor } = parsed.data;
  return runFinanceToolRead(resolved.caller, async (householdId, tx) => {
    const filters = { reviewed: false };
    const page = await getTransactions(householdId, filters, limit, cursor, tx);
    const { count } = await getTransactionSummary(householdId, filters, tx);

    const transactions = page.rows.map((row) => ({
      id: row.id,
      date: row.date,
      name: row.name,
      amountCents: row.normalizedAmount,
      currency: row.currency,
      // The scoped joins verify ownership of the referenced IDs.
      merchantId: row.merchantName === null ? null : row.merchantId,
      merchantName: row.merchantName,
      categoryId: row.categoryName === null ? null : row.categoryId,
      categoryName: row.categoryName,
      categorySource: row.categorySource,
      pending: row.pending,
      isTransfer: row.isTransfer,
      transferSource: row.transferSource,
      hasSplits: row.hasSplits,
      // A manual clear has no category but still represents a human decision.
      classificationEligible: row.categoryId === null && row.categorySource !== "manual"
        && !row.pending && !row.hasSplits && !row.isTransfer && row.transferSource !== "suggested",
    }));
    const eligibleIds = transactions.filter((row) => row.classificationEligible).map((row) => row.id);
    const evidence = await getClassificationEvidence(householdId, eligibleIds, tx);

    return {
      transactions: transactions.map((row) => ({ ...row, classificationEvidence: evidence.get(row.id) })),
      nextCursor: page.nextCursor,
      totalUnreviewed: count,
    };
  });
}
