/** Session-persisted Inbox unread count so tab switches don't reset to stale Gmail API values. */
const KEY = "placecom-inbox-unread";

export function readSessionInboxUnread(): number | null {
  if (typeof window === "undefined") return null;
  const n = parseInt(sessionStorage.getItem(KEY) ?? "", 10);
  return Number.isNaN(n) ? null : Math.max(0, n);
}

export function writeSessionInboxUnread(unread: number) {
  if (typeof window === "undefined") return;
  sessionStorage.setItem(KEY, String(Math.max(0, unread)));
}

/**
 * Merge server INBOX unread with the session value: the server wins. (This used
 * to keep whichever was lower, to paper over the old search-estimate count that
 * sat at 201 — but that also meant the badge could never rise when new mail
 * came in. The server count is now Gmail's own label count, and the caller
 * already favours the optimistic count for a few seconds after the user's own
 * read/unread changes.) The session value only fills in before the first fetch.
 */
export function mergeInboxUnread(serverUnread: number, sessionUnread: number | null): number {
  void sessionUnread;
  return serverUnread;
}
