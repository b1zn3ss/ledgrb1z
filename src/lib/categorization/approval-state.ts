import { sql } from "drizzle-orm";
import { transactions } from "@/db/schema";

// xmin changes on row edits even when a writer leaves updated_at untouched.
export const classificationRevision = sql<string>`encode(sha256(convert_to(
  jsonb_build_array(${transactions.id}, ${transactions}.xmin::text,
    extract(epoch from ${transactions.updatedAt}))::text, 'UTF8')), 'hex')`;

type ApprovalState = Pick<typeof transactions.$inferSelect,
  "categoryId" | "categorySource" | "pending" | "reviewed" | "isHidden"
  | "isTransfer" | "transferPairId"> & { transferSource: string | null };

export function isEligibleForClassificationApproval(row: ApprovalState, hasSplits: boolean): boolean {
  return row.categoryId === null && row.categorySource !== "manual"
    && row.reviewed === false && row.isHidden === false && !row.pending
    && !hasSplits && !row.isTransfer && row.transferPairId === null && row.transferSource !== "suggested";
}
