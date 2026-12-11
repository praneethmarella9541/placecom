"use client";

import { useParams } from "next/navigation";
import { MemberAnalytics } from "@/components/analytics/MemberAnalytics";

export default function AdminUserAnalyticsPage() {
  const params = useParams<{ userId: string }>();
  return <MemberAnalytics userId={params?.userId} />;
}
