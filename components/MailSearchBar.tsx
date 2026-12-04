"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconSearch, IconX } from "@/components/Icons";
import { GmailAvatar } from "@/components/GmailAvatar";
import { extractEmailAddress } from "@/lib/email-parse";
import { titleCase } from "@/lib/title-case";
import { isScopeOnly, stripScope } from "@/lib/mail-search-scope";
import { cn } from "@/lib/utils";
import { Loader2, Mail, Paperclip, SlidersHorizontal } from "lucide-react";
import type { RecipientSuggestion } from "@/components/RecipientField";

export type SearchSuggestContact = {
  email: string;
  displayName?: string;
  photoUrl?: string;
};

export type SearchSuggestThread = {
  id: string;
  subject: string;
  from: string;
  participants: string;
  date: string;
  hasAttachments?: boolean;
};

const QUICK_FILTERS = [
  { label: "Has attachment", modifier: "has:attachment" },
  { label: "Last 7 days", modifier: "newer_than:7d" },
  { label: "From me", modifier: "from:me" },
] as const;

type Props = {
  inputValue: string;
  onInputChange: (value: string) => void;
  onSearch: (query: string) => void;
  onReset: () => void;
  filterOpen: boolean;
  onFilterOpenChange: (open: boolean) => void;
  localContacts: RecipientSuggestion[];
  onOpenThread: (threadId: string) => void;
  /** True while the suggest dropdown is open — parent can defer live list search until Enter. */
  onSuggestingChange?: (suggesting: boolean) => void;
  /** The current folder's search operator (`in:sent`, …), prefilled into the box on focus like Gmail does. */
  scope?: string | null;
};

function suggestDateLabel(iso: string): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) {
      return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(d);
    }
    return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(d);
  } catch {
    return "";
  }
}

function contactShowsName(c: SearchSuggestContact): boolean {
  return Boolean(
    c.displayName && c.displayName.trim().toLowerCase() !== c.email.trim().toLowerCase(),
  );
}

function pickLocalCompletion(
  contacts: SearchSuggestContact[],
  query: string,
): string | undefined {
  const ql = query.trim().toLowerCase();
  if (!ql) return undefined;
  for (const c of contacts) {
    const em = c.email.toLowerCase();
    if (em.startsWith(ql) && em.length > ql.length) return c.email;
  }
  return undefined;
}

function HighlightMatch({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q || !text) return <>{text}</>;
  const lower = text.toLowerCase();
  const qi = lower.indexOf(q.toLowerCase());
  if (qi < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, qi)}
      <span className="font-semibold text-[var(--color-text)]">{text.slice(qi, qi + q.length)}</span>
      {text.slice(qi + q.length)}
    </>
  );
}

export function MailSearchBar({
  inputValue,
  onInputChange,
  onSearch,
  onReset,
  filterOpen,
  onFilterOpenChange,
  localContacts,
  onOpenThread,
  onSuggestingChange,
  scope = null,
}: Props) {
  const [focused, setFocused] = useState(false);
  const [loading, setLoading] = useState(false);
  const [contacts, setContacts] = useState<SearchSuggestContact[]>([]);
  const [threads, setThreads] = useState<SearchSuggestThread[]>([]);
  const [completionEmail, setCompletionEmail] = useState<string | undefined>();
  /** -1 = nothing highlighted; Enter runs full search for typed text (Gmail default). */
  const [highlight, setHighlight] = useState(-1);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fetchRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  // What was actually typed — the prefilled folder operator doesn't count, so a
  // box holding only "in:sent" shows no suggestions and runs no search.
  const q = stripScope(inputValue, scope).trim();
  const withScope = useCallback((text: string) => (scope ? `${scope} ${text}` : text), [scope]);
  const showDropdown = focused && q.length >= 1 && !filterOpen;

  useEffect(() => {
    onSuggestingChange?.(showDropdown);
  }, [showDropdown, onSuggestingChange]);

  useEffect(() => {
    // Query text changed — drop the previous query's server results immediately
    // instead of leaving them on screen until the new fetch resolves. Without
    // this, backspacing/retyping shows contacts/threads that matched the old
    // text (e.g. still seeing "sai bharath" hits while the box reads "pr").
    setHighlight(-1);
    setContacts([]);
    setThreads([]);
    setCompletionEmail(undefined);
  }, [q, showDropdown]);

  const localHits = useMemo(() => {
    if (q.length < 1) return [];
    const ql = q.toLowerCase();
    return localContacts
      .filter((c) => {
        const em = c.email.toLowerCase();
        const name = (c.displayName || "").toLowerCase();
        return em.includes(ql) || name.includes(ql);
      })
      .slice(0, 4)
      .map((c) => ({ email: c.email, displayName: c.displayName }));
  }, [localContacts, q]);

  const mergedContacts = useMemo(() => {
    const seen = new Set<string>();
    const out: SearchSuggestContact[] = [];
    for (const c of [...contacts, ...localHits]) {
      const em = c.email.toLowerCase();
      if (seen.has(em)) continue;
      seen.add(em);
      out.push(c);
    }
    return out.slice(0, 6);
  }, [contacts, localHits]);

  const itemCount = mergedContacts.length + threads.length + 1;

  const effectiveCompletion = useMemo(
    () => completionEmail ?? pickLocalCompletion(mergedContacts, q),
    [completionEmail, mergedContacts, q],
  );

  const completionSuffix = useMemo(() => {
    if (!effectiveCompletion || !q) return "";
    const lower = effectiveCompletion.toLowerCase();
    const ql = q.toLowerCase();
    if (!lower.startsWith(ql) || lower === ql) return "";
    return effectiveCompletion.slice(q.length);
  }, [effectiveCompletion, q]);

  useEffect(() => {
    if (!showDropdown || q.length < 2) return;
    // Cancel any suggest request still in flight from a previous keystroke —
    // without this, stale requests pile up (browsers cap concurrent connections
    // per host), so each new keystroke queues behind earlier ones and typing
    // feels like it gets progressively slower.
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const id = ++fetchRef.current;
    setLoading(true);
    const t = setTimeout(() => {
      void (async () => {
        try {
          const res = await fetch(
            `/api/gmail/search/suggest?${new URLSearchParams(scope ? { q, scope } : { q }).toString()}`,
            { cache: "no-store", signal: controller.signal },
          );
          const data = (await res.json()) as {
            contacts?: SearchSuggestContact[];
            threads?: SearchSuggestThread[];
            completionEmail?: string;
          };
          if (fetchRef.current !== id) return;
          setContacts(data.contacts ?? []);
          setThreads(data.threads ?? []);
          setCompletionEmail(data.completionEmail);
        } catch (e) {
          if (e instanceof DOMException && e.name === "AbortError") return;
          if (fetchRef.current !== id) return;
          setContacts([]);
          setThreads([]);
        } finally {
          if (fetchRef.current === id) setLoading(false);
        }
      })();
    }, 250);
    return () => clearTimeout(t);
  }, [q, showDropdown, scope]);

  useEffect(() => {
    if (!showDropdown) return;
    function onDocDown(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setFocused(false);
      }
    }
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [showDropdown]);

  const submitSearch = useCallback(
    (query: string) => {
      const t = query.trim();
      if (!t || isScopeOnly(t, scope)) return;
      onSearch(t);
      setFocused(false);
    },
    [onSearch, scope],
  );

  const acceptCompletion = useCallback(() => {
    if (effectiveCompletion) {
      onInputChange(withScope(effectiveCompletion));
      inputRef.current?.focus();
    }
  }, [effectiveCompletion, onInputChange, withScope]);

  const applyQuickFilter = useCallback(
    (modifier: string) => {
      const base = inputValue.trim();
      const next = base ? `${base} ${modifier}` : modifier;
      onInputChange(next);
      submitSearch(next);
    },
    [inputValue, onInputChange, submitSearch],
  );

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Tab" && completionSuffix && !e.shiftKey) {
      e.preventDefault();
      acceptCompletion();
      return;
    }
    if (!showDropdown) {
      if (e.key === "Enter") {
        e.preventDefault();
        submitSearch(inputValue);
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      setFocused(false);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlight((h) => (h < 0 ? 0 : Math.min(h + 1, itemCount - 1)));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlight((h) => (h <= 0 ? -1 : h - 1));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (highlight < 0) {
        submitSearch(inputValue);
        return;
      }
      if (highlight < mergedContacts.length) {
        const c = mergedContacts[highlight];
        if (c) {
          onInputChange(withScope(c.email));
          submitSearch(withScope(c.email));
        }
        return;
      }
      const ti = highlight - mergedContacts.length;
      if (ti < threads.length) {
        const th = threads[ti];
        if (th) {
          submitSearch(inputValue);
          onOpenThread(th.id);
        }
        return;
      }
      submitSearch(inputValue);
    }
  }

  let rowIndex = 0;

  return (
    <div ref={rootRef} className="relative">
      <div className="relative">
        <IconSearch className="pointer-events-none absolute left-3 top-1/2 z-20 h-4 w-4 -translate-y-1/2 text-[var(--color-text-faint)]" />
        {completionSuffix && focused ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 z-10 flex items-center overflow-hidden rounded-full pl-10 pr-[4.5rem] text-[16px] md:text-[14px]"
          >
            <span className="invisible whitespace-pre">{inputValue}</span>
            <span className="whitespace-pre text-[var(--color-text-faint)]">{completionSuffix}</span>
            <span className="ml-2 rounded border border-[var(--color-border)] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-[var(--color-text-faint)]">
              tab
            </span>
          </div>
        ) : null}
        <input
          data-testid="inbox-search-input"
          ref={inputRef}
          type="text"
          role="searchbox"
          value={inputValue}
          onChange={(e) => onInputChange(e.target.value)}
          onFocus={() => {
            setFocused(true);
            // Like Gmail: an empty box in Sent/Drafts/… starts with that folder's operator.
            if (scope && !inputValue.trim()) onInputChange(`${scope} `);
          }}
          onBlur={() => {
            // Nothing typed after the prefilled operator — put the box back to empty.
            if (isScopeOnly(inputValue, scope)) onInputChange("");
          }}
          onKeyDown={onKeyDown}
          placeholder={titleCase("Search mail")}
          className={cn(
            "relative z-[11] w-full pl-10 text-[16px] text-[var(--color-text)] outline-none transition md:text-[14px]",
            filterOpen
              ? // The top of one card with the options panel below it (Gmail): same height
                // and width as the closed bar, rounded only on top, divided from the panel.
                "h-[46px] rounded-b-none rounded-t-[23px] border border-b-[var(--color-border)] border-[var(--color-border)] bg-[var(--color-surface)] shadow-none focus:bg-[var(--color-surface)] focus:shadow-none"
              : "h-[46px] rounded-full border border-transparent bg-[var(--color-surface-2)] focus:border-[var(--color-copper)] focus:bg-[var(--color-surface)] focus:shadow-[0_1px_3px_rgba(20, 18, 14, 0.3)]",
            inputValue.trim() ? "pr-[4.5rem]" : "pr-10",
          )}
          autoComplete="off"
        />
        {inputValue.trim() ? (
          <button
            type="button"
            onClick={onReset}
            className="absolute right-10 top-1/2 z-20 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-[var(--color-text-faint)] hover:bg-[var(--color-surface-offset)]"
            aria-label={titleCase("Clear search")}
          >
            <IconX className="h-4 w-4" strokeWidth={2} />
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => {
            const next = !filterOpen;
            if (next) {
              setFocused(false);
              inputRef.current?.blur();
            }
            onFilterOpenChange(next);
          }}
          className="absolute right-2 top-1/2 z-20 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-[var(--color-text-muted)] hover:bg-[var(--color-border)] hover:text-[var(--color-text)]"
          aria-label={titleCase("Show search options")}
        >
          <SlidersHorizontal className="h-4 w-4" strokeWidth={2} />
        </button>
      </div>

      {showDropdown ? (
        <div
          className="absolute left-0 right-0 top-full z-30 mt-0.5 overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] shadow-[0_4px_16px_rgba(20, 18, 14,0.28)]"
          role="listbox"
        >
          <div className="flex flex-wrap gap-2 border-b border-[var(--color-border)] px-3 py-2">
            {QUICK_FILTERS.map(({ label, modifier }) => (
              <button
                key={modifier}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => applyQuickFilter(modifier)}
                className="rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1 text-[13px] text-[var(--color-text-muted)] transition hover:bg-[var(--color-surface-offset)]"
              >
                {label}
              </button>
            ))}
          </div>
          {loading && mergedContacts.length === 0 && threads.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-6 text-[13px] text-[var(--color-text-faint)]">
              <Loader2 className="h-4 w-4 animate-spin" />
              {titleCase("Searching…")}
            </div>
          ) : null}

          {mergedContacts.map((c, i) => {
            const idx = rowIndex++;
            const active = highlight === idx;
            const named = contactShowsName(c);
            return (
              <button
                key={c.email}
                type="button"
                role="option"
                aria-selected={active && highlight >= 0}
                className={cn(
                  "flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors",
                  i > 0 && "border-t border-[var(--color-border)]",
                  active ? "bg-[var(--color-copper-tint)]" : "hover:bg-[var(--color-surface-offset)]",
                )}
                onMouseEnter={() => setHighlight(idx)}
                onClick={() => {
                  onInputChange(withScope(c.email));
                  submitSearch(withScope(c.email));
                }}
              >
                <GmailAvatar
                  seed={c.email}
                  name={c.displayName || c.email}
                  email={c.email}
                  photoUrl={c.photoUrl}
                  size={36}
                />
                <div className="min-w-0 flex-1">
                  {named ? (
                    <>
                      <p className="truncate text-[14px] font-medium text-[var(--color-text)]">
                        <HighlightMatch text={c.displayName!} query={q} />
                      </p>
                      <p className="truncate text-[12px] text-[var(--color-text-faint)]">
                        <HighlightMatch text={c.email} query={q} />
                      </p>
                    </>
                  ) : (
                    <p className="truncate text-[14px] text-[var(--color-text)]">
                      <HighlightMatch text={c.email} query={q} />
                    </p>
                  )}
                </div>
              </button>
            );
          })}

          {threads.length > 0 && mergedContacts.length > 0 ? (
            <div className="border-t border-[var(--color-border)]" aria-hidden />
          ) : null}

          {threads.map((t) => {
            const idx = rowIndex++;
            const active = highlight === idx;
            const people = t.participants || extractEmailAddress(t.from) || "";
            return (
              <button
                key={t.id}
                type="button"
                role="option"
                aria-selected={active && highlight >= 0}
                className={cn(
                  "flex w-full items-start gap-3 px-4 py-2.5 text-left transition-colors",
                  active ? "bg-[var(--color-copper-tint)]" : "hover:bg-[var(--color-surface-offset)]",
                )}
                onMouseEnter={() => setHighlight(idx)}
                onClick={() => {
                  submitSearch(inputValue);
                  onOpenThread(t.id);
                }}
              >
                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--color-surface-offset)] text-[var(--color-text-faint)]">
                  <Mail className="h-4 w-4" strokeWidth={2} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <p className="min-w-0 flex-1 truncate text-[14px] font-medium text-[var(--color-text)]">
                      {t.subject || "(no subject)"}
                    </p>
                    <span className="flex shrink-0 items-center gap-1 text-[11px] text-[var(--color-text-faint)]">
                      {t.hasAttachments ? (
                        <Paperclip className="h-3.5 w-3.5" strokeWidth={2} aria-label="Has attachment" />
                      ) : null}
                      {suggestDateLabel(t.date)}
                    </span>
                  </div>
                  {people ? (
                    <p className="truncate text-[12px] text-[var(--color-text-faint)]">
                      <HighlightMatch text={people} query={q} />
                    </p>
                  ) : null}
                </div>
              </button>
            );
          })}

          <button
            type="button"
            role="option"
            aria-selected={highlight === itemCount - 1}
            className={cn(
              "flex w-full items-center justify-between gap-2 border-t border-[var(--color-border)] px-4 py-3 text-left text-[13px] transition-colors",
              highlight === itemCount - 1 ? "bg-[var(--color-copper-tint)]" : "hover:bg-[var(--color-surface-offset)]",
            )}
            onMouseEnter={() => setHighlight(itemCount - 1)}
            onClick={() => submitSearch(inputValue)}
          >
            <span className="flex items-center gap-2 text-[var(--color-text)]">
              <IconSearch className="h-4 w-4 text-[var(--color-text-faint)]" />
              {`All search results for "${q}"`}
            </span>
            <span className="text-[11px] font-medium uppercase tracking-wide text-[var(--color-text-faint)]">
              Press Enter
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
