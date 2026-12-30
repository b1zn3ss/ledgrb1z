import { NextResponse } from "next/server";
import {
  applyApprovedClassifications,
  classificationApplySchema,
  ClassificationConflict,
} from "@/lib/tools/classification-apply";
import {
  invalidFinanceToolRequest,
  NO_STORE_HEADERS,
  resolveClassificationWriteCaller,
} from "@/lib/tools/finance-tool-auth";

export async function POST(request: Request) {
  const resolved = resolveClassificationWriteCaller(request);
  if (!resolved.success) return resolved.response;

  const parsed = classificationApplySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return invalidFinanceToolRequest("Expected 1–25 approvals with unique transaction IDs and approval references.");
  }

  try {
    const results = await applyApprovedClassifications(resolved.caller.householdId, parsed.data.approvals);
    return NextResponse.json({ results }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof ClassificationConflict) {
      return NextResponse.json({
        error: "classification_conflict",
        reason: error.reason,
        transactionId: error.approval?.transactionId,
        approvalRef: error.approval?.approvalRef,
      }, { status: 409, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json(
      { error: "internal_error", message: "Internal server error" },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
