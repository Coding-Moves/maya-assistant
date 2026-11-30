import type { WAMessageKey, WASocket } from 'baileys';
import { config } from '../../config/env.js';
import { logger } from '../../utils/logger.js';
import { getConnectedSocket } from './connection.js';
import { getOwnerChatJid, isOwnerChat } from './identity.js';
import { recordOwnerReplyRef } from '../../features/context.js';
import { db } from '../../db/client.js';

const sentAt: { at: number }[] = [];
const oneHourMs = 60 * 60 * 1000;
const presenceTimeoutMs = 1500;
let activeAiReplies = 0;
let typingTimer: NodeJS.Timeout | null = null;
let presenceQueue = Promise.resolve();
type OwnerPresence = (type: 'composing' | 'paused') => Promise<void>;
const ownerReactionEmojis = new Set(['👍', '❤️']);

function ownerPresence(type: 'composing' | 'paused'): Promise<void> {
  presenceQueue = presenceQueue.then(async () => {
    const sock = getConnectedSocket();
    const ownerJid = getOwnerChatJid();
    if (!sock || !ownerJid) return;
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        sock.sendPresenceUpdate(type, ownerJid),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => reject(new Error('Presence update timed out')), presenceTimeoutMs);
          timer.unref();
          timeout = timer;
        }),
      ]);
    } catch (error) {
      logger.warn(
        { errorType: error instanceof Error ? error.name : 'unknown' },
        'Could not update owner typing presence',
      );
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }).catch((error: unknown) => {
    logger.warn(
      { errorType: error instanceof Error ? error.name : 'unknown' },
      'Could not update owner typing presence',
    );
  });
  return presenceQueue;
}

export async function withOwnerTyping<T>(
  work: () => Promise<T>,
  presence: OwnerPresence = ownerPresence,
): Promise<T> {
  if (config.BOT_MODE !== 'separate') return work();
  const announce = (type: 'composing' | 'paused') => {
    void presence(type).catch((error: unknown) => {
      logger.warn(
        { errorType: error instanceof Error ? error.name : 'unknown' },
        'Could not update owner typing presence',
      );
    });
  };

  activeAiReplies += 1;
  try {
    if (activeAiReplies === 1) {
      announce('composing');
      typingTimer = setInterval(() => announce('composing'), 8_000);
    }
    return await work();
  } finally {
    activeAiReplies -= 1;
    if (activeAiReplies === 0) {
      if (typingTimer) clearInterval(typingTimer);
      typingTimer = null;
      announce('paused');
    }
  }
}

export async function markOwnerMessageRead(key: WAMessageKey): Promise<void> {
  if (
    config.BOT_MODE !== 'separate' ||
    key.fromMe !== false ||
    !key.id ||
    !key.remoteJid ||
    !isOwnerChat(key.remoteJid, key.remoteJidAlt)
  ) return;

  const sock = getConnectedSocket();
  if (!sock) return;
  try {
    await sock.readMessages([key]);
  } catch (error) {
    logger.warn(
      { errorType: error instanceof Error ? error.name : 'unknown' },
      'Could not mark owner message as read',
    );
  }
}

export async function markOwnerStatusRead(key: WAMessageKey): Promise<void> {
  if (
    config.BOT_MODE !== 'separate' ||
    key.fromMe !== false ||
    key.remoteJid !== 'status@broadcast' ||
    !key.id ||
    !key.participant ||
    !isOwnerChat(key.participant)
  ) return;

  const sock = getConnectedSocket();
  if (!sock) return;
  try {
    await sock.readMessages([key]);
  } catch (error) {
    logger.warn({ errorType: error instanceof Error ? error.name : 'unknown' }, 'Could not mark owner Status as viewed');
  }
}

/**
 * A small acknowledgement for an already-handled incoming owner message.
 * The message-id claim is persistent, so WhatsApp redelivery cannot add a
 * second reaction. The claim is deliberately retained after an uncertain send
 * failure: WhatsApp may have accepted it while the response was lost, and a
 * duplicate acknowledgement is worse than skipping a retry.
 */
export async function reactToOwnerMessage(
  key: WAMessageKey,
  emoji: '👍' | '❤️' = '👍',
  dependencies: { socket?: Pick<WASocket, 'sendMessage'> | null } = {},
): Promise<boolean> {
  if (config.BOT_MODE !== 'separate' || key.fromMe !== false || !key.id || !key.remoteJid ||
    !isOwnerChat(key.remoteJid, key.remoteJidAlt) || !ownerReactionEmojis.has(emoji)) return false;
  if (db.prepare('INSERT OR IGNORE INTO owner_message_reactions (message_id, emoji, reacted_at) VALUES (?, ?, ?)')
    .run(key.id, emoji, new Date().toISOString()).changes !== 1) return false;
  const sock = 'socket' in dependencies ? dependencies.socket : getConnectedSocket();
  if (!sock) {
    db.prepare('DELETE FROM owner_message_reactions WHERE message_id = ?').run(key.id);
    return false;
  }
  try {
    await sock.sendMessage(key.remoteJid, { react: { text: emoji, key } });
    return true;
  } catch (error) {
    logger.warn({ errorType: error instanceof Error ? error.name : 'unknown' }, 'Could not react to owner message');
    logger.debug({ err: error }, 'Owner reaction failure details');
    return false;
  }
}

export async function sendToOwner(
  text: string,
  kind: 'reply' | 'progress' = 'reply',
): Promise<boolean> {
  const sock = getConnectedSocket();
  const ownerJid = getOwnerChatJid();
  if (!sock || !ownerJid) {
    logger.warn(
      'Owner message skipped: connection or owner identity unavailable',
    );
    return false;
  }

  const now = Date.now();
  while (sentAt.length > 0 && sentAt[0]!.at <= now - oneHourMs) sentAt.shift();
  const slotsNeeded = kind === 'progress' ? 2 : 1;
  if (sentAt.length + slotsNeeded > config.MAX_REPLIES_PER_HOUR) {
    logger.warn('Owner message dropped: hourly rate limit reached');
    return false;
  }

  const reservation = { at: now };
  sentAt.push(reservation);
  try {
    const outgoing = await sock.sendMessage(ownerJid, {
      text:
        config.BOT_MODE === 'self'
          ? `🤖 ${config.BOT_NAME}: ${text}`
          : text,
    });
    recordOwnerReplyRef(text, outgoing?.key?.id);
    return true;
  } catch (error) {
    const index = sentAt.indexOf(reservation);
    if (index >= 0) sentAt.splice(index, 1);
    logger.error(
      { errorType: error instanceof Error ? error.name : 'unknown' },
      'Could not send owner message',
    );
    logger.debug({ err: error }, 'Owner send failure details');
    return false;
  }
}
