"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { MemberAnalytics } from "@/components/analytics/MemberAnalytics";
import { useMeMailbox } from "@/lib/use-me-mailbox";

/** A member's own analytics. Admins have the whole team's under Team, so they are sent there. */
export default function MyAnalyticsPage() {
  const router = useRouter();
  const { me } = useMeMailbox();
  const isAdmin = me?.role === "admin";

  useEffect(() => {
    if (isAdmin) router.replace("/admin/analytics");
  }, [isAdmin, router]);

  if (!me || isAdmin) return null;
  return <MemberAnalytics self />;
}
