"use client";

import { sanitizeHtml } from "@/lib/sanitize-html";
import { createPortal } from "react-dom";
import { useRef, useState, useCallback, useEffect } from "react";
import { Minus, Maximize, Minimize, Maximize2, Eye, Mails, ExternalLink } from "lucide-react";
import { RecipientField, type RecipientSuggestion } from "@/components/RecipientField";
import {
  COMPOSE_MODAL_SIZE,
  COMPOSE_SCHEDULING_SIZE,
  COMPOSE_SIZE_CLASS,
  composeSizeVars,
} from "@/lib/compose-modal-size";
import { RichTextEditor, type RichTextEditorHandle } from "@/components/RichTextEditor";
import { ComposeDraftSaveIndicator } from "@/components/ComposeDraftSaveIndicator";
import { GmailComposeFooter } from "@/components/GmailComposeFooter";
import { GmailComposeErrorDialog } from "@/components/GmailComposeErrorDialog";
import { SendLimitNotice } from "@/components/SendLimitNotice";
import { useSendBlocked } from "@/hooks/useSendBlocked";
import { VariableFallbackChip } from "@/components/VariableFallbackChip";
import { SubjectWithVariables, type SubjectHandle } from "@/components/SubjectWithVariables";
import { GmailAvatar } from "@/components/GmailAvatar";
import { useMeMailbox } from "@/lib/use-me-mailbox";
import { IconX } from "@/components/Icons";
import { GMAIL_COMPOSE_DIALOG_BORDER, GMAIL_COMPOSE_HEADER } from "@/lib/gmail-theme";
import { pickRandomComposeProTip } from "@/lib/compose-pro-tips";
import type { ComposeDraftSaveStatus } from "@/lib/gmail-draft-autosave";
import type { ComposeVariable, UnknownPlaceholderMode } from "@/lib/compose-variables";
import { cn } from "@/lib/utils";
import { titleCase } from "@/lib/title-case";

export type GmailComposeDialogProps = {
  open: boolean;
  minimized: boolean;
  fullscreen: boolean;
  windowTitle: string;
  showSubject?: boolean;
  to: string;
  onToChange: (v: string) => void;
  cc: string;
  onCcChange: (v: string) => void;
  bcc: string;
  onBccChange: (v: string) => void;
  subject: string;
  onSubjectChange: (v: string) => void;
  body: string;
  onBodyChange: (v: string) => void;
  ccBccOpen: boolean;
  onCcBccOpenChange: (open: boolean) => void;
  suggestions: RecipientSuggestion[];
  contactsHint?: string | null;
  sendDisabled?: boolean;
  onMinimize: () => void;
  onToggleFullscreen: () => void;
  onClose: () => void;
  onSend: () => void;
  onDiscard: () => void;
  fileInputRef: React.RefObject<HTMLInputElement>;
  onAttachClick: () => void;
  onFileChange: (files: FileList | null) => void;
  attachmentChips?: React.ReactNode;
  draftSaveStatus?: ComposeDraftSaveStatus;
  /** Gmail-style recipient validation error — blocks send until dismissed. */
  composeError?: string | null;
  /** Heading for that error; omit for the generic one. */
  composeErrorTitle?: string | null;
  onDismissComposeError?: () => void;

  /**
   * "docked" keeps the Gmail bottom-right window. "centered" is the standalone
   * Compose modal. "inline" renders inside the conversation, under the message
   * being replied to (Gmail's in-thread reply) — into `inlineContainer`; while
   * that element isn't there yet, or once minimized / full screen, it falls
   * back to the docked window.
   */
  placement?: "docked" | "centered" | "inline";
  /** Where an inline compose renders (a slot in the open conversation). */
  inlineContainer?: HTMLElement | null;
  /** Inline only: move the reply out of the conversation into the floating window. */
  onPopOut?: () => void;
  /** Merge variables offered by the body editor's `{` picker. */
  variables?: ComposeVariable[];
  /** How subject/body placeholders outside `variables` are drawn. */
  unknownPlaceholders?: UnknownPlaceholderMode;
  /**
   * Called when the variable button is used on a draft that has no variables
   * to offer. Supplying it keeps the button visible outside mass sending, so
   * the answer is an explanation and an offer to convert rather than a
   * control that silently isn't there.
   */
  onVariableBlocked?: () => void;
  /**
   * Locks the To field to a read-only mirror of the side panel's selection.
   * Used for mass sending, where the audience is owned by the rail and typing
   * an address on the left would silently escape the merge/preview flow.
   */
  recipientsLocked?: boolean;
  /**
   * Size of the locked audience. The To field shows this as a count rather
   * than the address list: a campaign can carry dozens of recipients, and a
   * truncated run-on of addresses says less than "3 recipients" does.
   */
  lockedRecipientCount?: number;
  /** Right-hand rail, rendered inside the dialog next to the editor. */
  sidePanel?: React.ReactNode;
  /**
   * Templates button for the footer. A node rather than a callback because the
   * modal belongs to the caller: only it knows whether a chosen template should
   * replace this draft, and whether the subject is even editable here. Hidden
   * on the review screen along with the rest of the icon row.
   */
  templatesButton?: React.ReactNode;
  /** Label picker for this mail; its labels are applied when it is sent. */
  labelsButton?: React.ReactNode;
  /**
   * Uploads a photo for the body and resolves to its URL. When given, "Insert
   * photo" puts photos into the body at the caret, as Gmail does; without it
   * the photo button attaches them like the paperclip. Shows its own progress
   * and errors — a rejection here only means "nothing was inserted".
   */
  uploadInlineImage?: (file: File) => Promise<string>;
  /** Small notice strip above the footer (outbox delivery hint). */
  footerNotice?: React.ReactNode;

  massSending?: boolean;
  onMassSendingChange?: (on: boolean) => void;
  massToggleDisabled?: boolean;
  /** Scheduling switch, shown next to Mass sending once that is on. Omit to hide it. */
  schedulingEnabled?: boolean;
  onSchedulingChange?: (on: boolean) => void;
  /** Strip above the subject while Scheduling is on: the email chain and its options. */
  scheduleBar?: React.ReactNode;
  /**
   * While a follow-up is selected, replaces the subject and body editor with that follow-up's own
   * editor. The footer's Variables button is pointed at it through `insertVariableOverride`.
   */
  scheduleStepEditor?: React.ReactNode;
  /** Under the editor while Scheduling is on: the rest of the flow's timeline. */
  scheduleAfter?: React.ReactNode;
  /** Draw the editor as the open card of the scheduled timeline (header above, tail below). */
  scheduleCard?: boolean;
  insertVariableOverride?: () => void;
  sendLabel?: string;
  sending?: boolean;

  /**
   * Review screen — a read-only render of the draft with merge variables
   * resolved for one recipient. Recipient switching lives in the side panel.
   */
  review?: {
    toLabel: string;
    subject: string;
    bodyHtml: string;
    /** Variables that resolve to nothing for this recipient before fallbacks. */
    missingKeys?: string[];
    /** No directory card matched — explains why several variables are blank at once. */
    noContactCard?: boolean;
    /**
     * Placeholders matching none of an imported list's columns. Every
     * recipient is missing these, so they get their own line in the banner.
     */
    unknownKeys?: string[];
    /** Name of the imported file, for that line's wording. */
    unknownSource?: string;
    /** Campaign-wide default per variable key, editable from the warning banner. */
    fallbacks?: Record<string, string>;
    onFallbackChange?: (key: string, value: string) => void;
    /**
     * A scheduled flow's emails, so each can be previewed: "Email 1", "Follow-up 1", … Omitted when
     * there is only the one email.
     */
    steps?: { labels: string[]; active: number; onSelect: (index: number) => void };
  } | null;
  onBackToEditor?: () => void;
  /** Opens the review screen; omit to hide the button. */
  onReview?: () => void;
  reviewDisabled?: boolean;
};

/**
 * Gmail-style floating compose window (bottom-right dock).
 */
export function GmailComposeDialog(props: GmailComposeDialogProps) {
  const {
    open,
    minimized,
    fullscreen,
    windowTitle,
    showSubject = true,
    to,
    onToChange,
    cc,
    onCcChange,
    bcc,
    onBccChange,
    subject,
    onSubjectChange,
    body,
    onBodyChange,
    ccBccOpen,
    onCcBccOpenChange,
    suggestions,
    contactsHint,
    sendDisabled,
    onMinimize,
    onToggleFullscreen,
    onClose,
    onSend,
    onDiscard,
    fileInputRef,
    onAttachClick,
    onFileChange,
    attachmentChips,
    draftSaveStatus = "idle",
    composeError,
    composeErrorTitle,
    onDismissComposeError,
    placement = "docked",
    inlineContainer,
    onPopOut,
    variables,
    unknownPlaceholders,
    onVariableBlocked,
    recipientsLocked,
    lockedRecipientCount = 0,
    sidePanel,
    templatesButton,
    labelsButton,
    uploadInlineImage,
    footerNotice,
    massSending,
    onMassSendingChange,
    massToggleDisabled,
    schedulingEnabled,
    onSchedulingChange,
    scheduleBar,
    scheduleStepEditor,
    scheduleAfter,
    scheduleCard,
    insertVariableOverride,
    sendLabel,
    sending,
    review,
    onBackToEditor,
    onReview,
    reviewDisabled,
  } = props;

  const centered = placement === "centered";
  const inline = placement === "inline" && !!inlineContainer && !minimized && !fullscreen;
  const reviewing = !!review;
  // Gmail's sending limit turns Send off. Scheduling stays available: that mail goes out later.
  const sendBlocked = useSendBlocked(open && !minimized, composeError);

  /**
   * Photos into the body at the caret, one after another in the order given —
   * from "Insert photo", or pasted / dropped into the editor.
   */
  function insertPhotos(files: File[]) {
    if (!uploadInlineImage) return;
    void (async () => {
      for (const file of files) {
        await editorRef.current?.insertUploadingImage(file, uploadInlineImage).catch(() => {});
      }
    })();
  }

  // The shared mailbox is what actually sends, so it is the only correct
  // From. Deliberately no fallback to sessionEmail (the signed-in user):
  // showing a personal address here would misrepresent where mail comes from.
  const { me } = useMeMailbox();
  const fromEmail = me?.mailboxEmail?.trim() || "";

  const editorRef = useRef<RichTextEditorHandle>(null);
  const subjectRef = useRef<SubjectHandle>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  /**
   * Which field the caret was last in. The toolbar button steals focus before
   * its click fires, so "where the cursor is" has to be remembered on focus
   * rather than read at click time.
   */
  const lastFocusedRef = useRef<"subject" | "body">("body");

  const [resizeW, setResizeW] = useState<number | null>(null);
  const [resizeH, setResizeH] = useState<number | null>(null);
  const resizeRef = useRef({ startX: 0, startY: 0, startW: 0, startH: 0, edge: "" });

  // Rotating body placeholder: a new "Pro tip:" is chosen each time the
  // dialog opens, so writers slowly notice templates, variables, mass
  // sending and paste shortcuts without an intrusive tour. Stays stable
  // while open so the hint doesn't shuffle under them mid-draft.
  const [bodyPlaceholder, setBodyPlaceholder] = useState<string>(() =>
    pickRandomComposeProTip()
  );
  useEffect(() => {
    if (open) setBodyPlaceholder(pickRandomComposeProTip());
  }, [open]);

  const startResize = useCallback((e: React.MouseEvent, edge: string) => {
    if (fullscreen) return;
    e.preventDefault();
    const el = (e.currentTarget as HTMLElement).closest("[data-compose-dialog]") as HTMLElement;
    resizeRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startW: el.offsetWidth,
      startH: el.offsetHeight,
      edge,
    };
    function onMove(mv: MouseEvent) {
      const { startX, startY, startW, startH, edge: eg } = resizeRef.current;
      if (eg.includes("w")) {
        const delta = startX - mv.clientX;
        setResizeW(Math.max(420, Math.min(900, startW + delta)));
      }
      if (eg.includes("n")) {
        const delta = startY - mv.clientY;
        setResizeH(Math.max(300, Math.min(window.innerHeight - 80, startH + delta)));
      }
    }
    function onUp() {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    }
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, [fullscreen]);

  useEffect(() => {
    if (fullscreen) { setResizeW(null); setResizeH(null); }
  }, [fullscreen]);

  if (!open || typeof document === "undefined") return null;
  // Inline, but its slot in the conversation hasn't mounted yet (the render right
  // after Reply was clicked): wait a frame rather than flash the floating window.
  if (placement === "inline" && !inlineContainer && !minimized && !fullscreen) return null;

  const fieldGroupClass =
    "[&_[role=group]]:min-h-[36px] [&_[role=group]]:rounded-none [&_[role=group]]:border-0 [&_[role=group]]:bg-transparent [&_[role=group]]:px-0 [&_[role=group]]:py-1 [&_[role=group]]:shadow-none [&_[role=group]]:focus-within:border-transparent [&_[role=group]]:focus-within:shadow-none [&_[role=group]]:focus-within:ring-0";

  return createPortal(
    <>
      {!minimized && !inline ? (
        <button
          type="button"
          className={cn(
            "fixed inset-0 z-[998]",
            // A centered modal needs a scrim at every width; the docked window
            // only dims on mobile, where it covers the screen anyway.
            centered ? "bg-black/40" : "bg-black/20 lg:hidden"
          )}
          aria-label={titleCase("Close compose")}
          onClick={onClose}
        />
      ) : null}

      {minimized ? (
        <div
          data-compose-dialog
          className={cn(
            "fixed bottom-0 left-0 right-0 z-[999] flex h-11 items-center gap-1 border border-[#404040] bg-[#404040] px-2 text-white lg:bottom-6 lg:left-auto lg:right-6 lg:h-10 lg:w-[280px] lg:rounded-t-lg",
            "shadow-[0_-4px_16px_rgba(60,64,67,0.25)] lg:shadow-lg"
          )}
          role="dialog"
          aria-label={windowTitle}
        >
          <button
            type="button"
            onClick={onMinimize}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white hover:bg-white/10"
            title={titleCase("Expand")}
          >
            <Maximize2 className="h-4 w-4" strokeWidth={2} />
          </button>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button
              type="button"
              onClick={onMinimize}
              className="min-w-0 flex-1 truncate text-left text-[13px] font-medium text-white"
            >
              {subject.trim() || windowTitle}
            </button>
            <ComposeDraftSaveIndicator status={draftSaveStatus} className="flex" />
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white hover:bg-white/10"
            aria-label={titleCase("Close")}
          >
            <IconX className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <div
          data-compose-dialog
          className={cn(
            "flex flex-col overflow-hidden bg-white text-[#202124] [color-scheme:light]",
            !inline && "fixed z-[999]",
            inline
              ? cn(
                  // In the conversation, in flow under the message it answers — Gmail's
                  // card with a soft shadow, as wide as the messages.
                  "relative w-full rounded-xl border",
                  GMAIL_COMPOSE_DIALOG_BORDER,
                  "shadow-[0_1px_2px_rgba(60,64,67,0.3),0_2px_6px_2px_rgba(60,64,67,0.15)]"
                )
              : fullscreen
              ? cn("left-[2.5%] right-[2.5%] top-[2.5%] bottom-[2.5%] rounded-lg border", GMAIL_COMPOSE_DIALOG_BORDER, "shadow-[0_24px_48px_rgba(60,64,67,0.3)]")
              : centered
              ? cn(
                  // Full-bleed sheet on mobile, centered modal from lg up.
                  "bottom-0 left-0 right-0 max-h-[92vh] rounded-t-2xl border-x border-t",
                  COMPOSE_SIZE_CLASS,
                  "lg:bottom-auto lg:left-1/2 lg:right-auto lg:top-1/2 lg:-translate-x-1/2 lg:-translate-y-1/2 lg:rounded-xl lg:border",
                  GMAIL_COMPOSE_DIALOG_BORDER,
                  "shadow-[0_-8px_24px_rgba(60,64,67,0.18)] lg:shadow-[0_24px_48px_rgba(0,0,0,0.32)]"
                )
              : cn(
                  "bottom-0 left-0 right-0 max-h-[90vh] rounded-t-2xl border-x border-t w-full h-[92dvh] lg:h-[var(--cm-h)] lg:max-h-[var(--cm-mh)] lg:w-[var(--cm-w)] lg:bottom-6 lg:left-auto lg:right-6 lg:rounded-t-lg lg:border",
                  GMAIL_COMPOSE_DIALOG_BORDER,
                  "shadow-[0_-8px_24px_rgba(60,64,67,0.18)] lg:shadow-[0_8px_10px_1px_rgba(60,64,67,0.12),0_3px_14px_2px_rgba(60,64,67,0.12)]"
                )
          )}
          style={
            !fullscreen && !inline
              ? centered
                ? // Always the mass-sending width, recipient rail or not, so switching mass
                  // sending on or off never resizes the window. Shared with the templates modal.
                  // Scheduling is the one exception: its timeline needs the larger window.
                  composeSizeVars({
                    width: resizeW ?? (schedulingEnabled ? COMPOSE_SCHEDULING_SIZE : COMPOSE_MODAL_SIZE).width,
                    maxWidth: COMPOSE_MODAL_SIZE.maxWidth,
                    height: resizeH ?? (schedulingEnabled ? COMPOSE_SCHEDULING_SIZE : COMPOSE_MODAL_SIZE).height,
                  })
                : {
                    "--cm-w": `${resizeW ?? 560}px`,
                    "--cm-h": resizeH ? `${resizeH}px` : "auto",
                    "--cm-mh": resizeH ? `${resizeH}px` : "min(640px, calc(100vh - 96px))",
                  } as React.CSSProperties
              : undefined
          }
          role={inline ? "region" : "dialog"}
          aria-modal={inline ? undefined : "true"}
          aria-label={windowTitle}
        >
          {/* Edge-drag resize is docked-only — a centered modal is positioned
              by transform, so dragging an edge would fight the centering. */}
          {!fullscreen && !centered && !inline && (
            <>
              <div
                className="absolute top-0 left-0 right-0 h-1 cursor-n-resize z-10 hidden lg:block"
                onMouseDown={(e) => startResize(e, "n")}
              />
              <div
                className="absolute top-0 left-0 bottom-0 w-1 cursor-w-resize z-10 hidden lg:block"
                onMouseDown={(e) => startResize(e, "w")}
              />
              <div
                className="absolute top-0 left-0 h-3 w-3 cursor-nw-resize z-20 hidden lg:block"
                onMouseDown={(e) => startResize(e, "nw")}
              />
            </>
          )}
          <div className={cn("flex shrink-0 items-center gap-1 border-b border-[#e0e0e0] px-2 py-1.5", GMAIL_COMPOSE_HEADER)}>
            <h2 className="shrink-0 truncate pl-2 text-[13px] font-medium text-[#202124]">
              {reviewing ? "Review email" : windowTitle}
            </h2>
            {reviewing && (
              <span className="ml-2 flex shrink-0 items-center gap-1 rounded-full bg-[#e8eaed] px-2 py-0.5 text-[11px] font-medium text-[#3c4043]">
                <Eye className="h-3 w-3" />
                Previewing
              </span>
            )}
            <div className="min-w-0 flex-1" />
            <ComposeDraftSaveIndicator status={draftSaveStatus} className="mr-1 flex" />
            {inline ? (
              onPopOut && (
                <button
                  type="button"
                  onClick={onPopOut}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#444746] hover:bg-[#f1f3f4]"
                  title={titleCase("Pop out reply")}
                  aria-label={titleCase("Pop out reply")}
                >
                  <ExternalLink className="h-4 w-4" strokeWidth={2} />
                </button>
              )
            ) : (
              <>
                <button
                  type="button"
                  onClick={onMinimize}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#444746] hover:bg-[#f1f3f4]"
                  title={titleCase("Minimize")}
                >
                  <Minus className="h-4 w-4" strokeWidth={2} />
                </button>
                <button
                  type="button"
                  onClick={onToggleFullscreen}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#444746] hover:bg-[#f1f3f4]"
                  title={fullscreen ? titleCase("Exit full screen") : titleCase("Full screen")}
                >
                  {fullscreen ? (
                    <Minimize className="h-4 w-4" strokeWidth={2} />
                  ) : (
                    <Maximize className="h-4 w-4" strokeWidth={2} />
                  )}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#444746] hover:bg-[#f1f3f4]"
              aria-label={titleCase("Close")}
            >
              <IconX className="h-4 w-4" />
            </button>
          </div>

          {/* Editor and recipients sit side by side on a wide screen and stack on a phone. */}
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-visible">
          {/* Attachments sit outside the scrolling area, pinned to the bottom of
              the column — on the review screen the whole mail scrolls above
              them, and they would otherwise ride along wherever it ends. */}
          <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col bg-white", inline ? "min-h-[260px]" : "max-lg:min-h-[380px]")}>
          <div className="scrollbar-thin flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">

            {/* Read-only sender identity. Sends always go from the connected
                mailbox, so this is information, not a choice. Compose only —
                the in-thread reply composer keeps its tighter header. */}
            {centered ? (
              <div className="flex items-center gap-2 border-b border-[#f1f3f4] px-3 py-2.5">
                <span className="w-7 shrink-0 text-[13px] text-[#444746]">From</span>
                {fromEmail ? (
                  <>
                    {/* No isMe — that would show the signed-in user's Google
                        photo on a shared mailbox's address. */}
                    <GmailAvatar seed={fromEmail} email={fromEmail} name={fromEmail} size={22} />
                    <span className="min-w-0 truncate text-[13px] text-[#202124]">{fromEmail}</span>
                  </>
                ) : (
                  <span className="truncate text-[13px] text-[#70757a]">
                    No shared mailbox connected
                  </span>
                )}
              </div>
            ) : null}

            <div className="flex items-center border-b border-[#f1f3f4] px-3">
              {reviewing ? (
                <div className="flex min-w-0 flex-1 items-center gap-2 py-2.5">
                  <span className="w-7 shrink-0 text-[13px] text-[#444746]">To</span>
                  <span className="truncate text-[13px] text-[#202124]">{review.toLabel}</span>
                </div>
              ) : recipientsLocked ? (
                <div className="flex min-w-0 flex-1 items-center gap-2 py-2.5">
                  <span className="w-7 shrink-0 text-[13px] text-[#444746]">To</span>
                  {lockedRecipientCount > 0 ? (
                    <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-[#dadce0] px-2.5 py-1 text-[13px] text-[#3c4043]">
                      <Mails className="h-3.5 w-3.5 shrink-0 text-[#5f6368]" strokeWidth={1.75} />
                      <span className="truncate">
                        Sending individual emails to {lockedRecipientCount} recipient
                        {lockedRecipientCount === 1 ? "" : "s"}
                      </span>
                    </span>
                  ) : (
                    <span className="truncate text-[13px] text-[#70757a]">
                      Add recipients from the panel on the right
                    </span>
                  )}
                </div>
              ) : (
              <div className={cn("min-w-0 flex-1 py-0.5", fieldGroupClass)}>
                <RecipientField
                  placeholder="Recipients"
                  value={to}
                  onChange={onToChange}
                  suggestions={suggestions}
                />
              </div>
              )}
              {!ccBccOpen && !reviewing && !recipientsLocked && (
                <div className="flex shrink-0 items-center gap-3 pl-2">
                  <button
                    type="button"
                    onClick={() => onCcBccOpenChange(true)}
                    className="text-[13px] font-medium text-[#444746] hover:text-[#0b57d0]"
                  >
                    Cc
                  </button>
                  <button
                    type="button"
                    onClick={() => onCcBccOpenChange(true)}
                    className="text-[13px] font-medium text-[#444746] hover:text-[#0b57d0]"
                  >
                    Bcc
                  </button>
                </div>
              )}
            </div>

            {ccBccOpen && !reviewing && (
              <>
                <div className="flex items-center border-b border-[#f1f3f4] px-3">
                  <span className="w-7 shrink-0 text-[13px] text-[#444746]">Cc</span>
                  <div className={cn("min-w-0 flex-1 py-0.5", fieldGroupClass)}>
                    <RecipientField placeholder="" value={cc} onChange={onCcChange} suggestions={suggestions} />
                  </div>
                </div>
                <div className="flex items-center border-b border-[#f1f3f4] px-3">
                  <span className="w-7 shrink-0 text-[13px] text-[#444746]">Bcc</span>
                  <div className={cn("min-w-0 flex-1 py-0.5", fieldGroupClass)}>
                    <RecipientField placeholder="" value={bcc} onChange={onBccChange} suggestions={suggestions} />
                  </div>
                </div>
              </>
            )}

            {contactsHint ? (
              <p className="border-b border-[#f1f3f4] bg-[#fef7e0] px-4 py-2 text-[12px] leading-snug text-[#b06000]">
                {contactsHint}
              </p>
            ) : null}

            {!reviewing && scheduleBar}

            {reviewing && review.steps ? (
              <div
                className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[#f1f3f4] bg-[#faf8f5] px-3 py-2"
                role="tablist"
                aria-label="Preview which email"
                data-testid="review-step-tabs"
              >
                <span className="mr-1 text-[12px] font-semibold text-[var(--color-copper)]">Preview</span>
                {review.steps.labels.map((label, i) => (
                  <button
                    key={label}
                    type="button"
                    role="tab"
                    aria-selected={review.steps!.active === i}
                    onClick={() => review.steps!.onSelect(i)}
                    className={cn(
                      "rounded-full px-3 py-1 text-[12px] font-medium transition-colors",
                      review.steps!.active === i
                        ? "bg-[var(--color-copper)] text-white"
                        : "border border-[#dadce0] bg-white text-[#3c4043] hover:bg-[#f1f3f4]",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            ) : null}

            {/* While Scheduling is on, the open email is a card of the timeline: the bar above draws its
                header, and these two wrappers give the editor the matching border and the cream
                backdrop. `contents` keeps the editor a direct child of the column otherwise. */}
            <div
              className={
                scheduleCard && !reviewing
                  ? "flex min-h-[340px] flex-1 flex-col bg-[#faf8f5] px-3"
                  : "contents"
              }
            >
            <div
              className={
                scheduleCard && !reviewing
                  ? "flex min-h-[340px] flex-1 flex-col overflow-hidden rounded-b-2xl border border-t-0 border-[var(--color-copper)] bg-white"
                  : "contents"
              }
            >
            {!reviewing && scheduleStepEditor ? (
              scheduleStepEditor
            ) : (
            <>
            {showSubject && !inline && (
              <div className="flex items-center gap-2 border-b border-[#f1f3f4] px-3 py-2.5">
                {reviewing ? (
                  <>
                    <span className="w-14 shrink-0 text-[13px] text-[#444746]">Subject</span>
                    <span className="truncate text-[15px] text-[#202124]">
                      {review.subject.trim() || "No subject"}
                    </span>
                  </>
                ) : (
                  <div
                    className="w-full"
                    onFocusCapture={() => { lastFocusedRef.current = "subject"; }}
                  >
                    <SubjectWithVariables
                      ref={subjectRef}
                      value={subject}
                      onChange={onSubjectChange}
                      placeholder="Subject"
                      variables={variables}
                      unknownPlaceholders={unknownPlaceholders}
                    />
                  </div>
                )}
              </div>
            )}

            {reviewing ? (
              <>
                {review.unknownKeys && review.unknownKeys.length > 0 && (
                  <div className="border-b border-[#f1f3f4] bg-[#fce8e6] px-4 py-2 text-[12px] leading-snug text-[#c5221f]">
                    <span>
                      {review.unknownSource ? `Not a column in ${review.unknownSource}` : "Not a column in the imported file"}
                      , so these would be sent as typed. Hover a field to set a value for every recipient:
                    </span>
                    <span className="ml-1 inline-flex flex-wrap items-center gap-1 align-middle">
                      {review.unknownKeys.map((k) => (
                        <VariableFallbackChip
                          key={k}
                          variableKey={k}
                          value={review.fallbacks?.[k] ?? ""}
                          onChange={(v) => review.onFallbackChange?.(k, v)}
                          hint="No column has this, so the same value goes to every recipient."
                        />
                      ))}
                    </span>
                  </div>
                )}
                {review.missingKeys && review.missingKeys.length > 0 && (
                  <div className="border-b border-[#f1f3f4] bg-[#fef7e0] px-4 py-2 text-[12px] leading-snug text-[#b06000]">
                    <span>
                      {review.noContactCard
                        ? "No contact card matched this recipient. "
                        : "This contact has no value for these fields. "}
                      Hover a field to set a fallback:
                    </span>
                    <span className="ml-1 inline-flex flex-wrap items-center gap-1 align-middle">
                      {review.missingKeys.map((k) => (
                        <VariableFallbackChip
                          key={k}
                          variableKey={k}
                          value={review.fallbacks?.[k] ?? ""}
                          onChange={(v) => review.onFallbackChange?.(k, v)}
                        />
                      ))}
                    </span>
                  </div>
                )}
                <div
                  className="min-h-[200px] flex-1 px-3 py-3 text-[13px] leading-relaxed text-[#202124] [overflow-wrap:anywhere] [&_a]:text-[#1a73e8] [&_a]:underline [&_blockquote]:border-l-4 [&_blockquote]:border-[#ccc] [&_blockquote]:pl-3 [&_ol]:list-decimal [&_ol]:pl-6 [&_ul]:list-disc [&_ul]:pl-6"
                  // Preview of the user's own draft with merge values substituted.
                  // Same HTML the send path will submit, rendered read-only.
                  dangerouslySetInnerHTML={{ __html: sanitizeHtml(review.bodyHtml) }}
                />
              </>
            ) : (
              <div
                className="flex min-h-0 flex-1 flex-col"
                onFocusCapture={() => { lastFocusedRef.current = "body"; }}
              >
                <RichTextEditor
                  ref={editorRef}
                  value={body}
                  onChange={onBodyChange}
                  placeholder={bodyPlaceholder}
                  autoFocus
                  variables={variables}
                  unknownPlaceholders={unknownPlaceholders}
                  onImageFiles={uploadInlineImage ? insertPhotos : undefined}
                />
              </div>
            )}
            </>
            )}
            </div>
            </div>

            {!reviewing && scheduleAfter}

          </div>
            {attachmentChips ? (
              <div className="scrollbar-thin max-h-[40%] shrink-0 overflow-y-auto">
                {attachmentChips}
              </div>
            ) : null}
          </div>
          {sidePanel}
          </div>

          {sendBlocked ? (
            <SendLimitNotice
              scheduling={!!schedulingEnabled}
              canSchedule={!!massSending && !!onSchedulingChange}
            />
          ) : null}
          {footerNotice}

          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => { onFileChange(e.target.files); e.target.value = ""; }}
          />
          <input
            ref={photoInputRef}
            type="file"
            multiple
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              if (!uploadInlineImage) {
                onFileChange(e.target.files);
                e.target.value = "";
                return;
              }
              const picked = Array.from(e.target.files ?? []);
              e.target.value = "";
              insertPhotos(picked);
            }}
          />
          <GmailComposeFooter
            onSend={onSend}
            onAttach={onAttachClick}
            onAttachPhoto={() => photoInputRef.current?.click()}
            onDiscard={onDiscard}
            sendDisabled={sendDisabled || (sendBlocked && !schedulingEnabled)}
            sending={sending}
            sendLabel={sendLabel}
            massSending={massSending}
            onMassSendingChange={onMassSendingChange}
            massToggleDisabled={massToggleDisabled}
            schedulingEnabled={schedulingEnabled}
            onSchedulingChange={onSchedulingChange}
            templatesButton={templatesButton}
            labelsButton={labelsButton}
            backLabel={reviewing ? "Back to editor" : undefined}
            onBack={reviewing ? onBackToEditor : undefined}
            onReview={reviewing ? undefined : onReview}
            reviewDisabled={reviewDisabled}
            // A draft that needs reviewing offers Review *instead of* Send —
            // there is no path to a merged send that skips looking at one.
            sendHidden={!!onReview && !reviewing}
            onInsertVariable={
              insertVariableOverride && !reviewing
                ? insertVariableOverride
                : variables?.length
                ? () => {
                    if (lastFocusedRef.current === "subject") subjectRef.current?.insertVariableTrigger();
                    else editorRef.current?.insertVariableTrigger();
                  }
                : onVariableBlocked
            }
          />
        </div>
      )}
      {composeError && onDismissComposeError ? (
        <GmailComposeErrorDialog
          title={composeErrorTitle ?? undefined}
          message={composeError}
          onDismiss={onDismissComposeError}
        />
      ) : null}
    </>,
    inline && inlineContainer ? inlineContainer : document.body
  );
}
