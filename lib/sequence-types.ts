/** Shared DTOs for the Sequences feature — safe to import from client components. */

export const SEQUENCE_STATUSES = ["draft", "active", "paused", "archived"] as const;
export type SequenceStatus = (typeof SEQUENCE_STATUSES)[number];

export const ENROLLMENT_STATUSES = [
  "active",
  "paused",
  "completed",
  "replied",
  "bounced",
  "failed",
  "needs_attention",
  "removed",
] as const;
export type EnrollmentStatus = (typeof ENROLLMENT_STATUSES)[number];

export const SEND_STATUSES = ["sending", "sent", "failed", "skipped"] as const;
export type SendStatus = (typeof SEND_STATUSES)[number];

export type SequenceStepKind = "email" | "wait";

/** Private bucket for step files. The browser uploads to it with signed URLs. */
export const SEQUENCE_ATTACHMENT_BUCKET = "sequence-attachments";

export type SequenceStepAttachment = {
  id: string;
  stepId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  /**
   * Set when the file was over Gmail's 25 MB and lives on Google Drive instead;
   * it is sent as a link in the body, as compose does.
   */
  driveFileId: string | null;
  webViewLink: string | null;
};

export type SequenceStep = {
  id: string;
  stepOrder: number;
  kind: SequenceStepKind;
  subjectTemplate: string | null;
  bodyHtml: string | null;
  delayDays: number;
  delayHours: number;
  /** Testing aid — see the 0060 migration header. */
  delayMinutes: number;
  /** Wait steps: hold the next email until this instant (ISO) instead of for a duration. */
  sendAt: string | null;
  /** Files sent with this step. Absent on responses that don't join them. */
  attachments?: SequenceStepAttachment[];
};

/** A step as submitted by the editor — `id` is absent for newly added steps. */
export type SequenceStepInput = {
  id?: string;
  kind: SequenceStepKind;
  subjectTemplate?: string | null;
  bodyHtml?: string | null;
  delayDays?: number;
  delayHours?: number;
  delayMinutes?: number;
  sendAt?: string | null;
};

export type Sequence = {
  id: string;
  name: string;
  description: string | null;
  status: SequenceStatus;
  publishedAt: string | null;
  timezone: string;
  sendWindowStart: string;
  sendWindowEnd: string;
  businessDaysOnly: boolean;
  dailySendLimit: number;
  threadEmails: boolean;
  includeSignature: boolean;
  signatureHtml: string | null;
  trackOpens: boolean;
  exitOnReply: boolean;
  /** Merge key → value used for recipients who have none of their own. */
  variableFallbacks: Record<string, string>;
  /** Built in the sequence editor, or created from the composer's Scheduling toggle. */
  origin: "sequence" | "scheduled";
  /** Whether merge fields come from the contact book at send time or from the stored recipient fields. */
  mergeSource: "contacts" | "stored";
  /** Start time the user picked for a scheduled send; null when it started as soon as possible. */
  scheduledFor: string | null;
  createdAt: string;
  updatedAt: string;
};

export type EnrollmentCounts = Record<EnrollmentStatus, number>;

export type SequenceListItem = Pick<
  Sequence,
  "id" | "name" | "description" | "status" | "publishedAt" | "updatedAt" | "origin" | "scheduledFor"
> & {
  emailStepCount: number;
  recipientCount: number;
  counts: EnrollmentCounts;
  /** Earliest time the scheduler will next send for this flow; null when nothing is queued. */
  nextRunAt: string | null;
  /** Who scheduled it. Set only when the viewer sees more than their own (an admin, or a BYOM owner). */
  createdByName?: string | null;
  createdByMe?: boolean;
};

export type SequenceEnrollment = {
  id: string;
  email: string;
  displayName: string | null;
  status: EnrollmentStatus;
  currentStepOrder: number;
  nextRunAt: string | null;
  firstSentAt: string | null;
  lastSentAt: string | null;
  repliedAt: string | null;
  lastError: string | null;
  mergeFields: Record<string, string>;
  /** Comma-separated extra recipients cc'd on every step sent to this enrollment. */
  cc: string | null;
};

export type SequenceSend = {
  id: string;
  stepId: string | null;
  status: SendStatus;
  toEmail: string;
  subject: string | null;
  gmailThreadId: string | null;
  error: string | null;
  createdAt: string;
};

export function emptyEnrollmentCounts(): EnrollmentCounts {
  return {
    active: 0,
    paused: 0,
    completed: 0,
    replied: 0,
    bounced: 0,
    failed: 0,
    needs_attention: 0,
    removed: 0,
  };
}

/** Recipients in these states are done — they will never receive another step. */
export const TERMINAL_ENROLLMENT_STATUSES: EnrollmentStatus[] = [
  "completed",
  "replied",
  "bounced",
  "failed",
  "removed",
];

export const ENROLLMENT_STATUS_LABELS: Record<EnrollmentStatus, string> = {
  active: "Active",
  paused: "Paused",
  completed: "Completed",
  replied: "Replied",
  bounced: "Bounced",
  failed: "Failed",
  needs_attention: "Needs attention",
  removed: "Removed",
};

// A sequence reads as a single on/off switch to the user, so the stored
// "paused" status is labelled "Disabled" — the mirror of "Enabled". (Per
// recipient, ENROLLMENT_STATUS_LABELS keeps "Paused": one person can be held
// back while the sequence itself is still running.)
export const SEQUENCE_STATUS_LABELS: Record<SequenceStatus, string> = {
  draft: "Draft",
  active: "Enabled",
  paused: "Disabled",
  archived: "Archived",
};
