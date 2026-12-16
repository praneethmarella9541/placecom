"use client";

import { sanitizeHtml } from "@/lib/sanitize-html";
import { useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  Braces,
  ChevronDown,
  Clock,
  Eye,
  Image as ImageIcon,
  Loader2,
  Mail,
  Paperclip,
  Plus,
  Target,
  Trash2,
  X,
} from "lucide-react";
import {
  RichTextEditor,
  richTextIsEmpty,
  type RichTextEditorHandle,
} from "@/components/RichTextEditor";
import { SubjectWithVariables, type SubjectHandle } from "@/components/SubjectWithVariables";
import { VariableFallbackChip } from "@/components/VariableFallbackChip";
import {
  AttachmentUploadRow,
  creepProgress,
  type AttachmentUploadKind,
} from "@/components/AttachmentUploadRow";
import { sendsAsDriveLink } from "@/lib/gmail-draft-limits";
import { markTemplateCopy } from "@/hooks/useMailTemplates";
import { uploadInlineImage } from "@/lib/upload-inline-image";
import { MailTemplatesButton } from "@/components/MailTemplatesModal";
import { titleCase } from "@/lib/title-case";
import { GmailDatePicker } from "@/components/GmailDatePicker";
import { TimeFields } from "@/components/TimeFields";
import { cn } from "@/lib/utils";
import { listPlaceholdersInTemplate } from "@/lib/mail-merge";
import { describeDelay, zonedParts, zonedTimeToUtc } from "@/lib/sequence-schedule";
import { SEQUENCE_VARIABLES } from "@/lib/sequence-variables";
import type { SequenceStepAttachment, SequenceStepInput } from "@/lib/sequence-types";
import type { ComposeVariable } from "@/lib/compose-variables";
import { useModuleVisibility } from "@/lib/module-visibility";

type PreviewResult = {
  subject: string;
  html: string;
  /** Still unfilled once the sequence's fallbacks are applied. */
  missing: string[];
  /** Unfilled by the recipient's own data — what the fallback chips list. */
  missingKeys: string[];
  previewFor: string;
};
type PreviewRecipient = { id: string; email: string; displayName: string | null };

type Props = {
  steps: SequenceStepInput[];
  businessDaysOnly: boolean;
  threadEmails: boolean;
  /** Scheduled sends: "Add delay" adds a wait that ends at a chosen date and time, not a number of days. */
  dateWaits?: boolean;
  /** Time zone for waits that end at a chosen time (a scheduled send's follow-ups). */
  timezone?: string;
  /** Hide the "start after enrollment" pill — a scheduled send starts at its own time, not after enrollment. */
  hideStartDelay?: boolean;
  disabled?: boolean;
  onChange: (steps: SequenceStepInput[]) => void;
  onPreview: (index: number) => void;
  /** Index of the step currently swapped into the inline "reviewing" pane, or null. */
  previewingIndex: number | null;
  previewData: PreviewResult | null;
  previewRecipients: PreviewRecipient[];
  previewEnrollmentId: string | null;
  onSelectPreviewRecipient: (enrollmentId: string) => void;
  /**
   * Variables offered for this sequence's enrolled recipients — the standard
   * set plus anything extra their stored fields carry. Falls back to the
   * standard set so a sequence with no recipients yet still gets the picker.
   */
  variables?: ComposeVariable[];
  /** Variable key → how many enrolled recipients have a value for it. */
  coverage?: Record<string, number>;
  /** Enrollment id → variables still unfilled for them, after fallbacks. */
  missingByRecipient?: Map<string, string[]>;
  /** Sequence-level fallbacks, and the writer the preview's chips call. */
  fallbacks?: Record<string, string>;
  onFallbackChange?: (key: string, value: string) => void;
  /** Step id → its saved attachments, and the handlers the footer calls. */
  attachmentsByStep?: Record<string, SequenceStepAttachment[]>;
  onUploadAttachments?: (stepId: string, files: File[], onFileProgress?: FileProgress) => Promise<void>;
  onRemoveAttachment?: (stepId: string, attachmentId: string) => Promise<void>;
  /** Copies a mail template's files onto a saved step. Throws a user-facing message. */
  onApplyTemplateAttachments?: (stepId: string, templateId: string) => Promise<void>;
};

/**
 * Progress for file `index` of an upload batch: how far along it is and what
 * it is becoming, or "done" once it has landed on the step.
 */
export type FileProgress = (
  index: number,
  state: { percent: number; kind: "attachment" | "drive" } | "done",
) => void;

/** Sentinel for the "start after enrollment" delay, which has no step index. */
const START_DELAY = -1;

export function SequenceStepList({
  steps,
  businessDaysOnly,
  threadEmails,
  timezone = "Asia/Kolkata",
  dateWaits,
  hideStartDelay,
  disabled,
  onChange,
  onPreview,
  previewingIndex,
  previewData,
  previewRecipients,
  previewEnrollmentId,
  onSelectPreviewRecipient,
  variables = SEQUENCE_VARIABLES,
  coverage = {},
  missingByRecipient,
  fallbacks = {},
  onFallbackChange,
  attachmentsByStep = {},
  onUploadAttachments,
  onRemoveAttachment,
  onApplyTemplateAttachments,
}: Props) {
  const missingMap = missingByRecipient ?? new Map<string, string[]>();
  // Which delay is expanded — one at a time, so the column of steps stays
  // readable while a duration is being changed.
  const [openDelay, setOpenDelay] = useState<number | null>(null);
  function patch(index: number, next: Partial<SequenceStepInput>) {
    onChange(steps.map((s, i) => (i === index ? { ...s, ...next } : s)));
  }

  function remove(index: number) {
    // Every index after this one shifts, so an open panel would be pointing at
    // a different step than the one the user opened.
    setOpenDelay(null);

    // Deleting an email takes the delay that led into it. Left behind, that
    // wait silently folds into the one before it — "wait 3" + "wait 5" between
    // two emails that used to be three days apart is now eight, which nobody
    // asked for and nothing on screen explains.
    const removed = steps[index];
    const from =
      removed?.kind === "email" && steps[index - 1]?.kind === "wait" ? index - 1 : index;

    onChange(steps.filter((_, i) => i < from || i > index));
  }

  function add(kind: "email" | "wait") {
    setOpenDelay(null);
    onChange([
      ...steps,
      kind === "email"
        ? { kind: "email", subjectTemplate: "", bodyHtml: "" }
        : dateWaits
          ? { kind: "wait", sendAt: tomorrowMorning(timezone) }
          : { kind: "wait", delayDays: 3, delayHours: 0, delayMinutes: 0 },
    ]);
  }

  // Only the first email carries a subject when the sequence threads — Gmail
  // requires a matching subject to keep replies in the same conversation, so
  // follow-ups reuse "Re: <original>".
  const firstEmailIndex = steps.findIndex((s) => s.kind === "email");

  /**
   * "Start N after enrollment" is not a separate concept in the schema — it is
   * a wait step sitting in front of the first email, which planNextEmailStep
   * already accumulates. No leading wait means the sequence starts as soon as
   * someone is enrolled.
   */
  const leadingWait = steps[0]?.kind === "wait" ? steps[0] : null;

  function setStartDelay(days: number, hours: number, minutes: number) {
    if (leadingWait) {
      patch(0, { delayDays: days, delayHours: hours, delayMinutes: minutes });
      return;
    }
    if (days === 0 && hours === 0 && minutes === 0) return;
    // Adding one in front pushes every other step down a slot.
    if (openDelay !== START_DELAY) setOpenDelay(null);
    onChange([{ kind: "wait", delayDays: days, delayHours: hours, delayMinutes: minutes }, ...steps]);
  }

  /**
   * With no delete button on a delay, clearing it to zero is how it goes away.
   * Applied on blur so the step survives the empty moment between selecting a
   * number and typing its replacement.
   */
  function commitDelay(index: number, days: number, hours: number, minutes: number) {
    if (days > 0 || hours > 0 || minutes > 0) return;
    setOpenDelay(null);
    onChange(steps.filter((_, i) => i !== index));
  }

  return (
    <div className="space-y-3">
      {hideStartDelay ? null : (
        <DelayControl
          testId="sequence-start-delay"
          icon={Target}
          disabled={disabled}
          open={openDelay === START_DELAY}
          onToggle={() => setOpenDelay(openDelay === START_DELAY ? null : START_DELAY)}
          days={leadingWait?.delayDays ?? 0}
          hours={leadingWait?.delayHours ?? 0}
          minutes={leadingWait?.delayMinutes ?? 0}
          businessDaysOnly={businessDaysOnly}
          onChange={setStartDelay}
          onCommit={(days, hours, minutes) => {
            if (leadingWait) commitDelay(0, days, hours, minutes);
          }}
          summary={
            leadingWait ? (
              <>
                {titleCase("Start")}{" "}
                <b className="font-semibold text-[var(--color-text)]">
                  {describeDelay(
                    leadingWait.delayDays ?? 0,
                    leadingWait.delayHours ?? 0,
                    leadingWait.delayMinutes ?? 0,
                    businessDaysOnly,
                  )}
                </b>{" "}
                {titleCase("after enrollment")}
              </>
            ) : (
              <>
                {titleCase("Start")}{" "}
                <b className="font-semibold text-[var(--color-text)]">{titleCase("immediately")}</b>{" "}
                {titleCase("after enrollment")}
              </>
            )
          }
        />
      )}

      {steps.map((step, index) => {
        // Rendered above as the start control rather than as a step of its own.
        if (index === 0 && leadingWait) return null;
        if (step.kind === "wait") {
          return (
            <div key={index} className="flex flex-col items-center gap-2">
              <ArrowDown className="h-4 w-4 text-[var(--color-text-faint)]" strokeWidth={2} />
              {step.sendAt ? (
                <SendAtControl
                  testId={`sequence-step-${index}`}
                  sendAt={step.sendAt}
                  timezone={timezone}
                  open={openDelay === index}
                  onToggle={() => setOpenDelay(openDelay === index ? null : index)}
                  disabled={disabled}
                  onChange={(sendAt) => patch(index, { sendAt })}
                />
              ) : (
              <DelayControl
                testId={`sequence-step-${index}`}
                icon={Clock}
                disabled={disabled}
                open={openDelay === index}
                onToggle={() => setOpenDelay(openDelay === index ? null : index)}
                days={step.delayDays ?? 0}
                hours={step.delayHours ?? 0}
                minutes={step.delayMinutes ?? 0}
                businessDaysOnly={businessDaysOnly}
                onChange={(days, hours, minutes) =>
                  patch(index, { delayDays: days, delayHours: hours, delayMinutes: minutes })
                }
                onCommit={(days, hours, minutes) => commitDelay(index, days, hours, minutes)}
                summary={
                  <>
                    {titleCase("Wait")}{" "}
                    <b className="font-semibold text-[var(--color-text)]">
                      {describeDelay(
                        step.delayDays ?? 0,
                        step.delayHours ?? 0,
                        step.delayMinutes ?? 0,
                        businessDaysOnly,
                      )}
                    </b>
                  </>
                }
              />
              )}
            </div>
          );
        }

        const emailNumber = steps.slice(0, index + 1).filter((s) => s.kind === "email").length;
        const subjectLocked = threadEmails && index !== firstEmailIndex;

        return (
          <div key={index} className="flex flex-col items-center gap-2">
            {/* Every block carries the connector into it, so the column reads
                start → email → wait → email without gaps where a delay sits. */}
            <ArrowDown className="h-4 w-4 text-[var(--color-text-faint)]" strokeWidth={2} />
            <div
              data-testid={`sequence-step-${index}`}
              className="w-full overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)]"
            >
              <div className="flex items-center gap-3 border-b border-[var(--color-border)] px-5 py-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--color-copper-tint)] text-[var(--color-copper)]">
                  <Mail className="h-4 w-4" strokeWidth={2} />
                </div>
                <p className="text-[14px] font-semibold text-[var(--color-text)]">
                  {titleCase(`Email ${emailNumber}`)}
                </p>
                {previewingIndex === index ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-copper-tint)] px-2.5 py-1 text-[11px] font-medium text-[var(--color-copper)]">
                    <Eye className="h-3 w-3" strokeWidth={2} />
                    {titleCase("Previewing")}
                  </span>
                ) : null}
                <div className="ml-auto flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onPreview(index)}
                    className="rounded-lg px-3 py-1.5 text-[12.5px] font-medium text-[var(--color-copper)] hover:bg-[var(--color-copper-tint)]"
                  >
                    {titleCase(previewingIndex === index ? "Back to editing" : "Preview")}
                  </button>
                  {previewingIndex !== index && steps.filter((s) => s.kind === "email").length > 1 ? (
                    <button
                      type="button"
                      onClick={() => remove(index)}
                      disabled={disabled}
                      aria-label="Remove email step"
                      className="rounded-lg p-1.5 text-[var(--color-text-faint)] hover:bg-[var(--color-surface-offset)] hover:text-[var(--color-danger)] disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={2} />
                    </button>
                  ) : null}
                </div>
              </div>

              {previewingIndex === index ? (
                <SequenceStepPreviewPane
                  data={previewData}
                  recipients={previewRecipients}
                  selectedEnrollmentId={previewEnrollmentId}
                  onSelectRecipient={onSelectPreviewRecipient}
                  missingByRecipient={missingMap}
                  fallbacks={fallbacks}
                  onFallbackChange={onFallbackChange ?? (() => {})}
                />
              ) : (
                <StepComposer
                  index={index}
                  step={step}
                  disabled={disabled}
                  subjectLocked={subjectLocked}
                  variables={variables}
                  coverage={coverage}
                  attachments={step.id ? (attachmentsByStep[step.id] ?? []) : []}
                  onUploadAttachments={onUploadAttachments}
                  onApplyTemplateAttachments={onApplyTemplateAttachments}
                  onRemoveAttachment={
                    step.id && onRemoveAttachment
                      ? (attachmentId) => onRemoveAttachment(step.id as string, attachmentId)
                      : undefined
                  }
                  onPatch={(next) => patch(index, next)}
                />
              )}
            </div>
          </div>
        );
      })}

      <div className="flex items-center justify-center gap-2 pt-1">
        <button
          data-testid="sequence-add-email"
          type="button"
          onClick={() => add("email")}
          disabled={disabled}
          className="inline-flex items-center gap-2 rounded-xl border border-[var(--color-border)] px-4 py-2.5 text-[13px] font-medium text-[var(--color-text)] hover:bg-[var(--color-surface-offset)] disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={2} />
          {titleCase("Add email")}
        </button>
        <button
          data-testid="sequence-add-delay"
          type="button"
          onClick={() => add("wait")}
          disabled={disabled}
          className="inline-flex items-center gap-2 rounded-xl border border-[var(--color-border)] px-4 py-2.5 text-[13px] font-medium text-[var(--color-text)] hover:bg-[var(--color-surface-offset)] disabled:opacity-50"
        >
          <Clock className="h-3.5 w-3.5" strokeWidth={2} />
          {titleCase("Add delay")}
        </button>
      </div>
    </div>
  );
}

/**
 * One email step's Subject + Body.
 *
 * Variables are reached the way compose reaches them — the `{` picker, or the
 * `{}` button, which here lives in the editor's own toolbar. The only thing
 * printed outside the editor is a warning, and only when the step uses a
 * variable none of the recipients can fill.
 */
function StepComposer({
  index,
  step,
  disabled,
  subjectLocked,
  variables,
  coverage,
  attachments,
  onUploadAttachments,
  onRemoveAttachment,
  onApplyTemplateAttachments,
  onPatch,
}: {
  index: number;
  step: SequenceStepInput;
  disabled?: boolean;
  subjectLocked: boolean;
  variables: ComposeVariable[];
  coverage: Record<string, number>;
  attachments: SequenceStepAttachment[];
  onUploadAttachments?: (stepId: string, files: File[], onFileProgress?: FileProgress) => Promise<void>;
  onRemoveAttachment?: (attachmentId: string) => Promise<void>;
  onApplyTemplateAttachments?: (stepId: string, templateId: string) => Promise<void>;
  onPatch: (next: Partial<SequenceStepInput>) => void;
}) {
  const bodyRef = useRef<RichTextEditorHandle>(null);
  const subjectRef = useRef<SubjectHandle>(null);
  /**
   * Which field the caret was last in. The footer button takes focus before
   * its click fires, so "where the cursor is" has to be remembered on focus
   * rather than read at click time — same reason GmailComposeDialog keeps it.
   */
  const lastFocused = useRef<"subject" | "body">("body");
  const fileRef = useRef<HTMLInputElement>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  /** Files on their way onto the step — picked uploads and template copies. */
  const [inFlight, setInFlight] = useState<
    Array<{ key: string; name: string; percent: number; kind: AttachmentUploadKind }>
  >([]);
  const patchInFlight = (key: string, patch: { percent?: number; kind?: AttachmentUploadKind }) =>
    setInFlight((list) => list.map((f) => (f.key === key ? { ...f, ...patch } : f)));
  const dropInFlight = (keys: string[]) =>
    setInFlight((list) => list.filter((f) => !keys.includes(f.key)));
  const templatesEnabled = useModuleVisibility().isVisible("mailTemplates");

  // A step only gets an id once it has been saved, and the file has to be
  // stored against something — so a brand-new step says so rather than
  // swallowing the click.
  const canAttach = Boolean(step.id) && !disabled && Boolean(onUploadAttachments);
  const attachTitle = step.id
    ? "Attach files"
    : "Save the scheduled send first — a new step has nowhere to keep files yet";

  /**
   * "Insert photo": each photo goes into the step body at the caret, uploading
   * with a progress row like any attachment, and is embedded in the email when
   * the step sends (see lib/inline-images).
   */
  async function insertPhotos(files: File[]) {
    setUploadError(null);
    for (const file of files) {
      const key = `photo-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      setInFlight((list) => [...list, { key, name: file.name, percent: 0, kind: "photo" }]);
      try {
        await bodyRef.current?.insertUploadingImage(file, (f) =>
          uploadInlineImage(f, (percent) => patchInFlight(key, { percent }))
        );
      } catch (e) {
        setUploadError(e instanceof Error ? e.message : `"${file.name}" couldn't be inserted.`);
      } finally {
        dropInFlight([key]);
      }
    }
  }

  async function upload(list: FileList | null) {
    const files = Array.from(list ?? []);
    if (!files.length || !step.id || !onUploadAttachments) return;
    // One progress row per file — the same row compose and templates show —
    // each replaced by its chip as it lands.
    const batch = `up-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const keys = files.map((_, i) => `${batch}-${i}`);
    setInFlight((list) => [
      ...list,
      ...files.map((f, i) => ({
        key: keys[i],
        name: f.name,
        percent: 0,
        kind: (sendsAsDriveLink(f.size) ? "drive" : "attachment") as AttachmentUploadKind,
      })),
    ]);
    setUploading(true);
    setUploadError(null);
    try {
      await onUploadAttachments(step.id, files, (index, state) => {
        if (state === "done") dropInFlight([keys[index]]);
        else patchInFlight(keys[index], { percent: state.percent, kind: state.kind });
      });
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : "Could not attach file");
    } finally {
      dropInFlight(keys);
      setUploading(false);
    }
  }

  // Variables the step uses that no enrolled recipient can fill. Worth calling
  // out here rather than leaving to the preview: at send time an unfillable
  // placeholder doesn't render blank, it skips the recipient entirely.
  const used = new Set([
    ...listPlaceholdersInTemplate(step.subjectTemplate ?? ""),
    ...listPlaceholdersInTemplate(step.bodyHtml ?? ""),
  ]);
  const unfillable = variables.filter((v) => used.has(v.key) && (coverage[v.key] ?? 0) === 0);

  return (
    <div className="space-y-3 px-5 py-4">
      <div>
        <label className="mb-1 block text-[11.5px] font-medium text-[var(--color-text-muted)]">
          {titleCase("Subject")}
        </label>
        {/* Same picker as the body: `{` opens the menu, tokens are tinted and
            delete as one unit. A threaded follow-up has no subject of its own,
            so it falls back to the plain read-only input. */}
        <div onFocus={() => { lastFocused.current = "subject"; }}>
          <SubjectWithVariables
            ref={subjectRef}
            theme="app"
            testId={`sequence-step-${index}-subject`}
            value={step.subjectTemplate ?? ""}
            disabled={disabled || subjectLocked}
            onChange={(next) => onPatch({ subjectTemplate: next })}
            variables={variables}
            placeholder={
              subjectLocked
                ? "Sent as a reply — keeps the first email's subject"
                : "e.g. Quick question about {company_name}"
            }
          />
        </div>
      </div>

      <div>
        <label className="mb-1 block text-[11.5px] font-medium text-[var(--color-text-muted)]">
          {titleCase("Body")}
        </label>
        <div onFocus={() => { lastFocused.current = "body"; }}>
          <RichTextEditor
            ref={bodyRef}
            value={step.bodyHtml ?? ""}
            onChange={(html) => onPatch({ bodyHtml: html })}
            placeholder="Hi {first_name}, …"
            variables={variables}
            onImageFiles={disabled ? undefined : (files) => void insertPhotos(files)}
          />
        </div>

        {/* Compose's footer, under the formatting toolbar: attach, insert
            photo, insert variable. Same controls, same order, and the same
            behaviour behind them — the photo button puts photos into the body
            (like pasting or dropping one), exactly as GmailComposeDialog does. */}
        <div className="flex flex-wrap items-center gap-1 border-t border-[#e8eaed] bg-[#f8f9fa] px-2 py-1.5">
          <input
            ref={fileRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              void upload(e.target.files);
              e.target.value = "";
            }}
          />
          <input
            ref={photoRef}
            type="file"
            multiple
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? []);
              e.target.value = "";
              void insertPhotos(picked);
            }}
          />

          <FooterBtn
            title={attachTitle}
            disabled={!canAttach || uploading}
            onClick={() => fileRef.current?.click()}
          >
            {uploading ? (
              <Loader2 className="h-[18px] w-[18px] animate-spin" />
            ) : (
              <Paperclip className="h-[18px] w-[18px]" strokeWidth={2} />
            )}
          </FooterBtn>
          {/* Into the body, like Gmail — not an attachment, so it needs no
              saved step to hang off. */}
          <FooterBtn
            title="Insert photo"
            disabled={disabled}
            onClick={() => photoRef.current?.click()}
          >
            <ImageIcon className="h-[18px] w-[18px]" strokeWidth={2} />
          </FooterBtn>
          {/* Labelled, like Templates beside it and the compose footer's own
              Variables button — a bare "{ }" glyph went unnoticed. */}
          <button
            type="button"
            title="Insert a personalised field like {name}, filled in for each recipient"
            onClick={() => {
              if (lastFocused.current === "subject" && !subjectLocked) {
                subjectRef.current?.insertVariableTrigger();
              } else {
                bodyRef.current?.insertVariableTrigger();
              }
            }}
            className="ml-0.5 flex shrink-0 items-center gap-1.5 rounded-full border border-[#dadce0] px-3 py-[6px] text-[13px] font-medium leading-none text-[#3c4043] transition-colors hover:bg-[#e8eaed]"
          >
            <Braces className="h-4 w-4" strokeWidth={2} />
            Variables
          </button>

          {/* Same library the composer reads from. A step is exactly the shape a
              template stores — subject plus body — and unlike compose there is
              no variable caveat here: a sequence always merges per recipient, so
              an inserted `{company_name}` resolves by definition. */}
          {templatesEnabled ? (
            <MailTemplatesButton
              // The step editor's own vocabulary, which is wider than compose's
              // (first/last name parts, {email}) — a template written here
              // should offer what a sequence can actually merge.
              variables={variables}
              subject={step.subjectTemplate ?? ""}
              bodyHtml={step.bodyHtml ?? ""}
              // A threaded follow-up inherits the first email's subject, so a
              // template must not quietly give it one of its own.
              canSetSubject={!subjectLocked}
              draftIsEmpty={
                !(step.subjectTemplate ?? "").trim() && richTextIsEmpty(step.bodyHtml ?? "")
              }
              disabled={disabled}
              attachmentsSupported={Boolean(onApplyTemplateAttachments)}
              onApply={(template, mode) => {
                // Checked up front so the modal can say why; everything else
                // happens after it closes.
                const copyFiles =
                  template.attachments.length > 0 && onApplyTemplateAttachments;
                if (copyFiles && !step.id) {
                  throw new Error(
                    "Save the scheduled send first — a new step has nowhere to keep this template's attachments yet."
                  );
                }
                const body =
                  mode === "replace" || richTextIsEmpty(step.bodyHtml ?? "")
                    ? template.bodyHtml
                    : `${step.bodyHtml ?? ""}<br>${template.bodyHtml}`;
                const keepSubject =
                  subjectLocked ||
                  // Nothing to apply: a template saved from a reply composer
                  // carries no subject, and writing its empty string over the
                  // step's own would be a deletion dressed up as an insert.
                  !template.subjectTemplate.trim() ||
                  (mode === "append" && !!(step.subjectTemplate ?? "").trim());
                onPatch(
                  keepSubject
                    ? { bodyHtml: body }
                    : { subjectTemplate: template.subjectTemplate, bodyHtml: body }
                );

                // Text is in and the modal closes; the files copy in the
                // step's own attachment row instead of holding the modal open.
                if (copyFiles && step.id) {
                  // A server-side copy has no bytes to count, so its rows creep
                  // toward 90% and clear when the copied files land.
                  const batch = `copy-${Date.now()}-${Math.random().toString(36).slice(2)}`;
                  const keys = template.attachments.map((_, i) => `${batch}-${i}`);
                  setUploadError(null);
                  setInFlight((list) => [
                    ...list,
                    ...template.attachments.map((a, i) => ({
                      key: keys[i],
                      name: a.filename,
                      percent: 0,
                      kind: "copy" as const,
                    })),
                  ]);
                  const stopCreep = creepProgress((percent) =>
                    setInFlight((list) =>
                      list.map((f) => (keys.includes(f.key) ? { ...f, percent } : f))
                    )
                  );
                  // Keeps "Use" off for this template until the copy is done.
                  const done = markTemplateCopy(template.id);
                  void onApplyTemplateAttachments(step.id, template.id)
                    .catch((e) =>
                      setUploadError(
                        `The template's attachments couldn't be added: ${
                          e instanceof Error ? e.message : "network error"
                        }`
                      )
                    )
                    .finally(() => {
                      done();
                      stopCreep();
                      dropInFlight(keys);
                    });
                }
              }}
            />
          ) : null}
        </div>

        {inFlight.length > 0 ? (
          <div className="flex flex-col gap-1.5 pt-2">
            {inFlight.map((f) => (
              <AttachmentUploadRow
                key={f.key}
                theme="app"
                name={f.name}
                percent={f.percent}
                kind={f.kind}
              />
            ))}
          </div>
        ) : null}

        {attachments.length > 0 ? (
          <div className="flex flex-wrap gap-1.5 pt-2">
            {attachments.map((a) => (
              <span
                key={a.id}
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] py-1 pl-2.5 pr-1.5 text-[12px] text-[var(--color-text)]"
              >
                <Paperclip
                  className="h-3 w-3 shrink-0 text-[var(--color-text-faint)]"
                  strokeWidth={2}
                />
                <span className="truncate">{a.filename}</span>
                <span className="shrink-0 font-mono text-[10.5px] text-[var(--color-text-faint)]">
                  {formatBytes(a.sizeBytes)}
                </span>
                {a.driveFileId ? (
                  <span
                    className="shrink-0 rounded bg-[var(--color-surface-offset)] px-1 text-[10.5px] text-[var(--color-text-muted)]"
                    title="Over Gmail's 25 MB per file — sent as a Google Drive link"
                  >
                    Drive link
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={() => void onRemoveAttachment?.(a.id)}
                  aria-label={`Remove ${a.filename}`}
                  className="shrink-0 rounded p-0.5 text-[var(--color-text-faint)] hover:bg-[var(--color-surface-offset)] hover:text-[var(--color-danger)]"
                >
                  <X className="h-3 w-3" strokeWidth={2.5} />
                </button>
              </span>
            ))}
          </div>
        ) : null}

        {uploadError ? (
          <p className="pt-2 text-[12px] text-[var(--color-danger)]">{uploadError}</p>
        ) : null}
      </div>

      {unfillable.length > 0 ? (
        <p className="rounded-lg bg-amber-500/5 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-400">
          {`No recipient has a value for ${unfillable
            .map((v) => `{${v.key}}`)
            .join(", ")} — everyone would be skipped at send time. Set a fallback, or fill it in on their contact card.`}
        </p>
      ) : null}
    </div>
  );
}

/**
 * A delay, shown as the sentence it makes ("Wait 3 business days 4 hours")
 * with the numbers tucked behind it.
 *
 * The pill is the resting state — a delay is read far more often than it is
 * changed — and expands to the day/hour steppers underneath. The same control
 * serves the wait steps and the "start after enrollment" delay in front of the
 * first email; only the wording and the remove button differ.
 */
export function DelayControl({
  testId,
  icon: Icon,
  summary,
  open,
  onToggle,
  days,
  hours,
  minutes,
  businessDaysOnly,
  disabled,
  align = "center",
  onChange,
  onCommit,
}: {
  testId: string;
  icon: React.ElementType;
  summary: React.ReactNode;
  open: boolean;
  onToggle: () => void;
  days: number;
  hours: number;
  minutes: number;
  businessDaysOnly: boolean;
  disabled?: boolean;
  /** Where the pill and its panel sit; the Sequences editor centres them, the composer starts them at the left. */
  align?: "center" | "start";
  onChange: (days: number, hours: number, minutes: number) => void;
  /**
   * Fired when a field is left, not on every keystroke. Clearing a delay to
   * zero is how it gets removed, and doing that per keystroke would delete the
   * step the moment someone selected "3" to type "5" over it.
   */
  onCommit?: (days: number, hours: number, minutes: number) => void;
}) {
  return (
    <div className={cn("flex flex-col gap-2", align === "center" ? "w-full items-center" : "items-start")}>
      <button
        data-testid={`${testId}-pill`}
        type="button"
        onClick={onToggle}
        disabled={disabled}
        aria-expanded={open}
        className={cn(
          "inline-flex max-w-full items-center gap-2 rounded-full border px-4 py-2 text-[13px] transition-colors disabled:opacity-50",
          open
            ? "border-[var(--color-copper)] bg-[var(--color-copper-tint)]"
            : "border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-offset)]",
        )}
      >
        <Icon
          className={cn(
            "h-3.5 w-3.5 shrink-0",
            open ? "text-[var(--color-copper)]" : "text-[var(--color-text-muted)]",
          )}
          strokeWidth={2}
        />
        <span className="truncate text-[var(--color-text-muted)]">{summary}</span>
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 shrink-0 text-[var(--color-text-faint)] transition-transform",
            open && "rotate-180",
          )}
          strokeWidth={2}
        />
      </button>

      {open ? (
        <div className={cn("flex flex-wrap items-center gap-2.5 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3", align === "center" && "justify-center")}>
          <DelayNumber
            testId={`${testId}-days`}
            value={days}
            min={0}
            max={365}
            disabled={disabled}
            onChange={(next) => onChange(next, hours, minutes)}
            onCommit={() => onCommit?.(days, hours, minutes)}
          />
          <span className="text-[13px] text-[var(--color-text-muted)]">
            {businessDaysOnly ? titleCase("business days") : titleCase("days")}
          </span>
          <DelayNumber
            testId={`${testId}-hours`}
            value={hours}
            min={0}
            max={23}
            disabled={disabled}
            onChange={(next) => onChange(days, next, minutes)}
            onCommit={() => onCommit?.(days, hours, minutes)}
          />
          <span className="text-[13px] text-[var(--color-text-muted)]">{titleCase("hours")}</span>
          {/* Testing aid — see the 0060 migration header. */}
          <DelayNumber
            testId={`${testId}-minutes`}
            value={minutes}
            min={0}
            max={59}
            disabled={disabled}
            onChange={(next) => onChange(days, hours, next)}
            onCommit={() => onCommit?.(days, hours, minutes)}
          />
          <span className="text-[13px] text-[var(--color-text-muted)]">{titleCase("minutes")}</span>
        </div>
      ) : null}
    </div>
  );
}

/**
 * A number box with its own steppers.
 *
 * Clamped on the way out rather than trusted from the input: a `type=number`
 * field happily reports "" while being edited and accepts anything on paste,
 * and a NaN here would be saved as a delay.
 */
function DelayNumber({
  testId,
  value,
  min,
  max,
  disabled,
  onChange,
  onCommit,
}: {
  testId: string;
  value: number;
  min: number;
  max: number;
  disabled?: boolean;
  onChange: (next: number) => void;
  onCommit?: () => void;
}) {
  return (
    <input
      data-testid={testId}
      type="number"
      min={min}
      max={max}
      value={value}
      disabled={disabled}
      onChange={(e) => {
        const parsed = Number(e.target.value);
        if (!Number.isFinite(parsed)) return onChange(min);
        onChange(Math.max(min, Math.min(max, Math.round(parsed))));
      }}
      onBlur={onCommit}
      className="h-10 w-[72px] rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 text-[14px] font-medium text-[var(--color-text)] outline-none focus:border-[var(--color-copper)] focus:bg-[var(--color-surface)] disabled:opacity-50"
    />
  );
}

/** Compose's footer button, in the sequence editor's step card. */
function FooterBtn({
  title,
  onClick,
  disabled,
  children,
}: {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className="flex h-9 w-9 items-center justify-center rounded-full text-[#444746] transition-colors hover:bg-[#e8eaed] disabled:opacity-40 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Inline "reviewing" pane — replaces the step's editable Subject/Body in
 * place, the way mass sending's review screen swaps the same compose surface
 * into read-only merged content rather than opening a separate popup.
 *
 * The recipient rail is that screen's other half: every enrolled recipient
 * listed, the one being previewed highlighted, and a warning marker on anyone
 * whose merged copy still has a hole in it — so checking twenty people is
 * twenty clicks down a visible list rather than twenty trips through a
 * dropdown that shows one name at a time.
 */
function SequenceStepPreviewPane({
  data,
  recipients,
  selectedEnrollmentId,
  onSelectRecipient,
  missingByRecipient,
  fallbacks,
  onFallbackChange,
}: {
  data: {
    subject: string;
    html: string;
    missing: string[];
    missingKeys: string[];
    previewFor: string;
  } | null;
  recipients: { id: string; email: string; displayName: string | null }[];
  selectedEnrollmentId: string | null;
  onSelectRecipient: (enrollmentId: string) => void;
  /** Enrollment id → variables still unfilled for them, after fallbacks. */
  missingByRecipient: Map<string, string[]>;
  fallbacks: Record<string, string>;
  onFallbackChange: (key: string, value: string) => void;
}) {
  const activeId = selectedEnrollmentId ?? recipients[0]?.id ?? null;
  const withGaps = recipients.filter((r) => (missingByRecipient.get(r.id)?.length ?? 0) > 0).length;

  return (
    <div className="flex flex-col gap-4 px-5 py-4 lg:flex-row">
      {recipients.length > 0 ? (
        <aside className="w-full shrink-0 overflow-hidden rounded-xl border border-[var(--color-border)] lg:w-[220px]">
          <div className="border-b border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2">
            <p className="text-[11.5px] font-semibold text-[var(--color-text)]">
              {titleCase(`Recipients (${recipients.length})`)}
            </p>
            <p className="mt-0.5 text-[11px] text-[var(--color-text-faint)]">
              {withGaps > 0
                ? titleCase(`${withGaps} with missing values`)
                : titleCase("No missing values")}
            </p>
          </div>
          <ul className="max-h-[340px] divide-y divide-[var(--color-border)] overflow-y-auto">
            {recipients.map((r) => {
              const missing = missingByRecipient.get(r.id) ?? [];
              const active = r.id === activeId;
              return (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => onSelectRecipient(r.id)}
                    title={
                      missing.length
                        ? `${titleCase("Missing")}: ${missing.map((k) => `{${k}}`).join(", ")}`
                        : undefined
                    }
                    className={cn(
                      "flex w-full items-center gap-2 px-3 py-2 text-left transition-colors",
                      active
                        ? "bg-[var(--color-copper-tint)]"
                        : "hover:bg-[var(--color-surface-offset)]",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span
                        className={cn(
                          "block truncate text-[12.5px] font-medium",
                          active ? "text-[var(--color-copper)]" : "text-[var(--color-text)]",
                        )}
                      >
                        {r.displayName?.trim() || r.email}
                      </span>
                      {r.displayName?.trim() ? (
                        <span className="font-mono block truncate text-[11px] text-[var(--color-text-faint)]">
                          {r.email}
                        </span>
                      ) : null}
                    </span>
                    {missing.length > 0 ? (
                      <AlertTriangle
                        className="h-3.5 w-3.5 shrink-0 text-amber-500"
                        strokeWidth={2}
                      />
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </aside>
      ) : null}

      <div className="min-w-0 flex-1">
        {recipients.length === 0 ? (
          <p className="mb-3 text-[12px] text-[var(--color-text-faint)]">
            {titleCase("No recipients yet — showing sample data")}
          </p>
        ) : null}

        {!data ? null : (
          <div className="overflow-hidden rounded-xl border border-[var(--color-border)]">
            <div className="border-b border-[var(--color-border)] bg-[var(--color-surface-2)] px-4 py-3">
              <p className="truncate text-[14px] font-semibold text-[var(--color-text)]">
                {data.subject || titleCase("(no subject)")}
              </p>
              <p className="font-mono mt-0.5 truncate text-[11.5px] text-[var(--color-text-faint)]">
                {titleCase("To")} {data.previewFor}
              </p>
            </div>

            {/* Same affordance as the mass-send review screen: the hole is
                shown where it is, and clicking it sets the value everyone
                without their own gets. Saved on the sequence, so the cron
                uses it too. */}
            {data.missingKeys.length > 0 ? (
              <div
                className={cn(
                  "flex flex-wrap items-center gap-1.5 border-b border-[var(--color-border)] px-4 py-2.5 text-[12px]",
                  data.missing.length > 0
                    ? "bg-amber-500/5 text-amber-700 dark:text-amber-400"
                    : "bg-[var(--color-surface-2)] text-[var(--color-text-muted)]",
                )}
              >
                <span>
                  {titleCase(
                    data.missing.length > 0
                      ? "Nothing to merge for this recipient — set a fallback or they'll be skipped"
                      : "Filled by fallback for this recipient",
                  )}
                  :
                </span>
                {data.missingKeys.map((key) => (
                  <VariableFallbackChip
                    key={key}
                    theme="app"
                    variableKey={key}
                    value={fallbacks[key] ?? ""}
                    onChange={(next) => onFallbackChange(key, next)}
                    hint="Used for every recipient in this scheduled send with no value of their own."
                  />
                ))}
              </div>
            ) : null}

            <div
              className="prose-sm max-w-none bg-[var(--color-surface)] px-4 py-4 text-[14px] text-[var(--color-text)]"
              dangerouslySetInnerHTML={{ __html: sanitizeHtml(data.html) }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/** Tomorrow at 9:00 AM in `timezone`, as an instant: where a new date-based wait starts. */
function tomorrowMorning(timezone: string): string {
  const today = zonedParts(new Date(), timezone);
  return zonedTimeToUtc(
    { year: today.year, month: today.month, day: today.day + 1, hour: 9, minute: 0 },
    timezone,
  ).toISOString();
}

/**
 * A wait that ends at a chosen time — a follow-up of a scheduled send. Shown as "Send on Thu, 23
 * Oct, 10:00 AM" and edited with a date and a time, in the sequence's own time zone.
 */
function SendAtControl({
  testId,
  sendAt,
  timezone,
  open,
  onToggle,
  disabled,
  onChange,
}: {
  testId: string;
  sendAt: string;
  timezone: string;
  open: boolean;
  onToggle: () => void;
  disabled?: boolean;
  onChange: (sendAt: string) => void;
}) {
  const at = new Date(sendAt);
  const parts = zonedParts(at, timezone);
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
  const time = `${pad(parts.hour)}:${pad(parts.minute)}`;
  const label = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(at);
  const set = (nextDate: string, nextTime: string) => {
    const [y, m, d] = nextDate.split("-").map(Number);
    const [hh, mm] = nextTime.split(":").map(Number);
    onChange(zonedTimeToUtc({ year: y, month: m, day: d, hour: hh, minute: mm }, timezone).toISOString());
  };

  return (
    <div className="flex w-full flex-col items-center gap-2">
      <button
        data-testid={`${testId}-pill`}
        type="button"
        onClick={onToggle}
        disabled={disabled}
        aria-expanded={open}
        className={cn(
          "inline-flex max-w-full items-center gap-2 rounded-full border px-4 py-2 text-[13px] transition-colors disabled:opacity-50",
          open
            ? "border-[var(--color-copper)] bg-[var(--color-copper-tint)]"
            : "border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-offset)]",
        )}
      >
        <Clock className={cn("h-3.5 w-3.5 shrink-0", open ? "text-[var(--color-copper)]" : "text-[var(--color-text-muted)]")} strokeWidth={2} />
        <span className="truncate text-[var(--color-text-muted)]">
          Send <b className="font-semibold text-[var(--color-text)]">{label}</b>
        </span>
        <ChevronDown
          className={cn("h-3.5 w-3.5 shrink-0 text-[var(--color-text-faint)] transition-transform", open && "rotate-180")}
          strokeWidth={2}
        />
      </button>
      {open ? (
        <div className="flex flex-wrap items-center justify-center gap-2.5 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3">
          <span className="text-[13px] text-[var(--color-text-muted)]">Send on</span>
          <GmailDatePicker className="w-[170px]" value={date} onChange={(d) => set(d, time)} />
          <span className="text-[13px] text-[var(--color-text-muted)]">at</span>
          <TimeFields value={time} disabled={disabled} onChange={(t) => set(date, t)} />
        </div>
      ) : null}
    </div>
  );
}
