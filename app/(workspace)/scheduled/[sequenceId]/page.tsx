"use client";

import { Suspense } from "react";
import { useParams } from "next/navigation";
import { ScheduledDetailSkeleton } from "@/components/ScheduledDetailSkeleton";
import { SequenceEditor } from "@/components/SequenceEditor";

function SequencePageInner() {
  const params = useParams();
  const sequenceId = typeof params.sequenceId === "string" ? params.sequenceId : "";
  if (!sequenceId) return null;
  return <SequenceEditor sequenceId={sequenceId} />;
}

export default function SequenceDetailPage() {
  // SequenceEditor reads ?tab= via useSearchParams, which requires a Suspense boundary.
  return (
    <Suspense
      fallback={<ScheduledDetailSkeleton />}
    >
      <SequencePageInner />
    </Suspense>
  );
}
