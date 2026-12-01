import "server-only";

import { bump } from "@/lib/gmail-claims";
import { createServiceSupabase } from "@/lib/supabase-service";

/**
 * "Gmail has refused this mailbox for its sending limit", shared by every server instance, so
 * that one refusal is enough: until the note expires the send button is off, the send route
 * answers without calling Gmail, and the scheduler waits. When it expires the next send finds
 * out whether Gmail accepts mail again, and notes it once more if not.
 *
 * Kept in gmail_claims (migration 0074). Best effort: if the note can't be written or read,
 * sending carries on and Gmail's own refusal is handled where it happens.
 */

/** How long one refusal keeps sending off. */
export const SEND_BLOCK_MS = 15 * 60_000;

const READ_TIMEOUT_MS = 800;

const blockKey = (mailbox: string) => `sendlimit:${mailbox}`;

export async function markSendBlocked(mailbox: string): Promise<void> {
  await bump(blockKey(mailbox), SEND_BLOCK_MS);
}

/** When the current block on this mailbox ends, or null if sending isn't blocked. */
export async function sendBlockedUntil(mailbox: string): Promise<Date | null> {
  try {
    const { data, error } = await createServiceSupabase()
      .from("gmail_claims")
      .select("expires_at")
      .eq("key", blockKey(mailbox))
      .gt("expires_at", new Date().toISOString())
      .abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS))
      .maybeSingle();
    if (error) throw error;
    return data ? new Date((data as { expires_at: string }).expires_at) : null;
  } catch (e) {
    console.warn("[gmail-send-block]", (e as { message?: string } | null)?.message ?? e);
    return null;
  }
}
