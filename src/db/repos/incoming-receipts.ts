import { randomUUID } from 'node:crypto';
import { db } from '../client.js';

export type ReceiptClaim = 'claimed' | 'duplicate' | 'completed';

function timestamp(now: Date): string {
  if (Number.isNaN(now.getTime())) throw new RangeError('Invalid receipt time');
  return now.toISOString();
}

/**
 * Claims one owner-originated WhatsApp message. A stale lease is reclaimable
 * after a process crash; a completed message is never allowed to reply twice.
 */
export function claimIncomingReceipt(key: string, now = new Date(), leaseMs = 5 * 60_000): ReceiptClaim {
  if (!key) throw new RangeError('Incoming receipt key is required');
  if (!Number.isSafeInteger(leaseMs) || leaseMs <= 0) throw new RangeError('Invalid receipt lease');
  const at = timestamp(now);
  const leaseUntil = timestamp(new Date(now.getTime() + leaseMs));
  return db.transaction(() => {
    const existing = db.prepare<[string], { state: string; lease_until: string | null }>(
      'SELECT state, lease_until FROM incoming_message_receipts WHERE idempotency_key = ?',
    ).get(key);
    if (!existing) {
      db.prepare(`INSERT INTO incoming_message_receipts
        (idempotency_key, correlation_id, state, lease_until, created_at, updated_at)
        VALUES (?, ?, 'processing', ?, ?, ?)`).run(key, randomUUID(), leaseUntil, at, at);
      return 'claimed' as const;
    }
    if (existing.state === 'completed') return 'completed' as const;
    if (existing.lease_until && existing.lease_until > at) return 'duplicate' as const;
    db.prepare(`UPDATE incoming_message_receipts
      SET state = 'processing', lease_until = ?, error_category = NULL, updated_at = ?
      WHERE idempotency_key = ?`).run(leaseUntil, at, key);
    return 'claimed' as const;
  })();
}

export function completeIncomingReceipt(key: string, now = new Date()): void {
  const at = timestamp(now);
  const changed = db.prepare(`UPDATE incoming_message_receipts
    SET state = 'completed', lease_until = NULL, completed_at = ?, updated_at = ?
    WHERE idempotency_key = ? AND state = 'processing'`).run(at, at, key).changes;
  if (changed !== 1) throw new Error('Incoming message receipt cannot be completed');
}

export function retryIncomingReceipt(key: string, category: 'timeout' | 'rate_limit' | 'malformed' | 'unknown', now = new Date()): void {
  const at = timestamp(now);
  const changed = db.prepare(`UPDATE incoming_message_receipts
    SET state = 'retrying', lease_until = NULL, error_category = ?, updated_at = ?
    WHERE idempotency_key = ? AND state = 'processing'`).run(category, at, key).changes;
  if (changed !== 1) throw new Error('Incoming message receipt cannot be retried');
}
