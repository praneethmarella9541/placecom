"use client";

import { cn } from "@/lib/utils";

export const LIST_PAGE_SIZE = 10;

/** Rows for one page, with the page number clamped into range (a search can shrink the list). */
export function pageSlice<T>(rows: T[], page: number, pageSize = LIST_PAGE_SIZE): { rows: T[]; page: number; pages: number; start: number } {
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(Math.max(1, page), pages);
  const start = (current - 1) * pageSize;
  return { rows: rows.slice(start, start + pageSize), page: current, pages, start };
}

/** Page numbers to show: first, last and the current page's neighbours, with null marking a gap. */
function pageWindow(current: number, total: number): (number | null)[] {
  const pages = new Set([1, total, current - 1, current, current + 1]);
  const sorted = Array.from(pages).filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
  const out: (number | null)[] = [];
  sorted.forEach((n, i) => {
    if (i > 0 && n - sorted[i - 1] > 1) out.push(null);
    out.push(n);
  });
  return out;
}

/**
 * The list pager used on the Contacts directory: "1–10 of 42" with Previous / numbered pages / Next.
 * Renders nothing until the list is longer than one page.
 */
export function ListPager({
  total,
  page,
  pages,
  start,
  shown,
  onPage,
}: {
  total: number;
  page: number;
  pages: number;
  /** Zero-based index of the first row on this page, and how many rows it has. */
  start: number;
  shown: number;
  onPage: (page: number) => void;
}) {
  if (pages <= 1) return null;
  return (
    <div
      data-testid="list-pager"
      className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-2"
    >
      <span className="text-[12px] text-[var(--color-text-muted)]">
        {start + 1}–{start + shown} of {total.toLocaleString()}
      </span>
      <nav className="flex items-center gap-1" aria-label="Pages">
        <button
          type="button"
          data-testid="list-page-prev"
          disabled={page === 1}
          onClick={() => onPage(page - 1)}
          className="btn-secondary h-8 px-3 text-[12.5px] disabled:opacity-50"
        >
          Previous
        </button>
        {pageWindow(page, pages).map((n, i) =>
          n === null ? (
            <span key={`gap-${i}`} className="px-1 text-[12px] text-[var(--color-text-faint)]">
              …
            </span>
          ) : (
            <button
              key={n}
              type="button"
              data-testid={`list-page-${n}`}
              aria-current={n === page ? "page" : undefined}
              onClick={() => onPage(n)}
              className={cn(
                "h-8 min-w-8 rounded-lg px-2 text-[12.5px] font-semibold transition-colors",
                n === page
                  ? "bg-[var(--color-copper)] text-white"
                  : "text-[var(--color-text-muted)] hover:bg-[var(--color-surface-offset)]",
              )}
            >
              {n}
            </button>
          ),
        )}
        <button
          type="button"
          data-testid="list-page-next"
          disabled={page === pages}
          onClick={() => onPage(page + 1)}
          className="btn-secondary h-8 px-3 text-[12.5px] disabled:opacity-50"
        >
          Next
        </button>
      </nav>
    </div>
  );
}
