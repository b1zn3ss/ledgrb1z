import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { reviewChatAccess } from "@/lib/ai/chat/review-server";
import { isAiConfigured } from "@/lib/ai/config";
import { DashboardShell } from "@/components/organisms/dashboard-shell";
import { ChatPanelLoader } from "@/components/organisms/chat-panel-loader";
import { seedDemoHousehold } from "@/db/seed/demo";

seedDemoHousehold().catch((e) => console.error("[demo] seed failed:", e));

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();
  if (!session) {
    redirect("/login");
  }

  const cookieStore = await cookies();
  const hasReviewChat = Boolean(await reviewChatAccess());
  const hasAiConfigured = isAiConfigured() || hasReviewChat;
  const sidebarDefaultOpen = cookieStore.get("sidebar_state")?.value !== "false";

  return (
    <>
      <DashboardShell
        userName={session.user?.name ?? "User"}
        userEmail={session.user?.email ?? ""}
        defaultOpen={sidebarDefaultOpen}
      >
        {children}
      </DashboardShell>
      <ChatPanelLoader hasAiConfigured={hasAiConfigured} hasReviewChat={hasReviewChat} />
    </>
  );
}
