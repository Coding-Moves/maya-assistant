import { isJidBroadcast, isJidGroup, isJidStatusBroadcast, jidNormalizedUser, type BaileysEventMap, type GroupMetadata, type WAMessage, type WAMessageKey, type WASocket } from 'baileys';
import { config } from '../../config/env.js';
import { deactivateGroup, rememberGroup as storeGroup, replaceJoinedGroups } from '../../db/repos/groups.js';
import { claimIncomingReceipt, completeIncomingReceipt, retryIncomingReceipt } from '../../db/repos/incoming-receipts.js';
import { ingestGroupMessage } from '../../features/ingest.js';
import { enqueueGroupMedia } from '../../features/media.js';
import { handleOwnerMedia } from '../../features/owner-media.js';
import { handleOwnerText } from '../../features/commands.js';
import { commentOnOwnerStatus } from '../../features/status.js';
import { logger } from '../../utils/logger.js';
import { isOwnerChat, verifyOwnerLid } from './identity.js';
import { parseMessageText, quotedMessageReference, unwrapMessageContent } from './parse.js';
import {
  markOwnerMessageRead,
  markOwnerStatusRead,
  reactToOwnerMessage,
  sendToOwner,
  type OwnerReactionEmoji,
} from './send.js';
import { ownerInput } from './trigger.js';
import type { OwnerProcessingOutcome } from '../../features/commands.js';

const allowedGroups = new Set(config.GROUP_ALLOWLIST);
const botPrefix = `🤖 ${config.BOT_NAME}:`;
const pendingOwnerReplies = new Set<Promise<void>>();
const RECENT_OWNER_APPEND_MS = 15 * 60_000;

export async function waitForOwnerReplies(): Promise<void> {
  await Promise.allSettled(pendingOwnerReplies);
}

export type GroupTextHandler = (message: WAMessage, text: string, chatName: string | null) => void;

/**
 * A reaction is an optional acknowledgement of the owner's words, not a
 * receipt for every successful request. This stays deterministic so a model
 * cannot add reactions to ordinary questions, group content, or replies.
 */
export function selectOwnerReaction(
  input: string,
  outcome: OwnerProcessingOutcome,
  finalReplyDelivered: boolean,
  messageId = input,
): OwnerReactionEmoji | null {
  if (outcome !== 'handled' || !finalReplyDelivered || /[?؟]/u.test(input)) return null;

  const message = input.trim().toLocaleLowerCase();
  if (!message) return null;

  if (/\b(?:thank(?:s| you)?|shukriya|jazak(?:allah)?)\b|شکریہ|جزاک/iu.test(message)) return '❤️';
  if (/\b(?:congrat(?:ulations)?|congrats|yay|woohoo|mubarak)\b|\bi(?:'ve| have)? passed\b|مبارک/iu.test(message)) return chooseReaction(['🎉', '🥳', '🏆', '🌟', '🎊'], messageId);
  if (/\b(?:haha|hehe|lol|lmao|funny)\b|😂/iu.test(message)) return chooseReaction(['😂', '🤣', '😄', '😹'], messageId);
  if (/\b(?:wow|really|unbelievable|no way)\b|😮/iu.test(message)) return chooseReaction(['😮', '🤯', '🫢'], messageId);
  if (/\b(?:sorry|sad|upset|miss(?:ing)?|condolence)\b|😢|افسوس|اداس/iu.test(message)) return chooseReaction(['😢', '🫂', '💙'], messageId);
  if (/\b(?:dua|pray(?:er)?|inshallah|good luck|allah hafiz)\b|دعا|ان شاء اللہ|اللہ حافظ/iu.test(message)) return chooseReaction(['🙏', '🤲', '🌙'], messageId);
  if (/\b(?:love you|beautiful|so sweet|miss you)\b|پیار|خوبصورت/iu.test(message)) return chooseReaction(['🫶', '💝', '🌷', '💐'], messageId);
  if (/\b(?:nervous|worried|wish me luck|i can do this)\b|پریشان/iu.test(message)) return chooseReaction(['💪', '🌱', '🍀', '🪄'], messageId);
  if (/^(?:i(?:'ve| have)? )?(?:done|completed|submitted|uploaded|finished)\b|\b(?:ho gaya|ho gai|complete ho gaya)\b/iu.test(message)) return chooseReaction(['👍', '✅', '🙌'], messageId);
  return null;
}

function chooseReaction(choices: readonly OwnerReactionEmoji[], stableKey: string): OwnerReactionEmoji {
  let value = 0;
  for (const character of stableKey) value = (value * 31 + character.codePointAt(0)!) >>> 0;
  return choices[value % choices.length]!;
}

function isRecentOwnerAppend(message: WAMessage): boolean {
  const timestamp = Number(message.messageTimestamp ?? 0);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return false;
  const age = Date.now() - timestamp * 1_000;
  // A small future allowance tolerates device clock skew. Older history should
  // stay silent even though Baileys labels it as an append during a sync.
  return age >= -60_000 && age <= RECENT_OWNER_APPEND_MS;
}

export function attachWhatsAppRouter(
  sock: WASocket,
  onGroupText: GroupTextHandler = ingestGroupMessage,
  viewOwnerStatus: (key: WAMessageKey) => Promise<void> = markOwnerStatusRead,
  replyToOwnerStatus: (message: WAMessage, sock: WASocket) => Promise<void> = commentOnOwnerStatus,
): () => void {
  let active = true;
  let ownerChain: Promise<void> = Promise.resolve();
  let queuedOwnerMessages = 0;
  const handledStatusIds = new Set<string>();
  const groupNames = new Map<string, string>();
  const rememberGroup = (group: Partial<GroupMetadata>) => {
    if (group.id && (config.BOT_MODE === 'separate' || allowedGroups.has(group.id))) {
      if (group.subject) groupNames.set(group.id, group.subject);
      if (config.BOT_MODE === 'separate') storeGroup(group.id, group.subject ?? null);
    }
  };

  const onGroupsUpsert = (groups: GroupMetadata[]) =>
    groups.forEach(rememberGroup);
  const onGroupsUpdate = (groups: Partial<GroupMetadata>[]) =>
    groups.forEach(rememberGroup);
  const onParticipantsUpdate = ({ id, action, participants }: BaileysEventMap['group-participants.update']) => {
    if (config.BOT_MODE !== 'separate' || (action !== 'add' && action !== 'remove')) return;
    const ownJids = new Set([sock.user?.id, sock.user?.lid, sock.user?.phoneNumber]
      .filter((jid): jid is string => Boolean(jid)).map(jidNormalizedUser));
    if (!participants.some((participant) => [participant.id, participant.lid, participant.phoneNumber]
      .some((jid) => jid && ownJids.has(jidNormalizedUser(jid))))) return;
    if (action === 'remove') {
      groupNames.delete(id);
      deactivateGroup(id);
    } else {
      void sock.groupMetadata(id).then((group) => {
        if (active) rememberGroup(group);
      }).catch((error: unknown) => {
        logger.warn({ errorType: error instanceof Error ? error.name : 'unknown' }, 'Could not refresh newly joined group');
      });
    }
  };
  const onConnectionUpdate = ({
    connection,
  }: BaileysEventMap['connection.update']) => {
    if (connection !== 'open') return;
    void sock
      .groupFetchAllParticipating()
      .then((groups) => {
        if (!active) return;
        Object.values(groups).forEach(rememberGroup);
        if (config.BOT_MODE === 'separate') replaceJoinedGroups(Object.values(groups).map((group) => ({ id: group.id, name: group.subject ?? null })));
      })
      .catch((error: unknown) => {
        logger.warn(
          { errorType: error instanceof Error ? error.name : 'unknown' },
          'Could not load group names',
        );
      });
  };
  const handleOwnerMessage = (message: BaileysEventMap['messages.upsert']['messages'][number], text: string | null) => {
    const content = unwrapMessageContent(message.message);
    const hasMedia = config.BOT_MODE === 'separate' && Boolean(
      content?.imageMessage || content?.audioMessage || content?.videoMessage || content?.documentMessage || content?.stickerMessage,
    );
    const input = text ? ownerInput(text, message.key.fromMe) : null;
    if (!input && !hasMedia) return;
    if (config.BOT_MODE === 'separate' && queuedOwnerMessages >= 4) {
      void sendToOwner('I have a few messages to finish first. Could you send that again in a moment?')
        .catch(() => logger.warn('Could not send owner queue notice'));
      return;
    }
    const work = async () => {
      const receiptKey = config.BOT_MODE === 'separate' && message.key.id && message.key.remoteJid
        ? `whatsapp:${message.key.remoteJid}:${message.key.id}`
        : null;
      if (receiptKey && claimIncomingReceipt(receiptKey) !== 'claimed') return;
      void markOwnerMessageRead(message.key);
      const quoted = quotedMessageReference(message.message);
      let finalReplyDelivered = false;
      const sendReply = async (reply: string, kind?: 'reply' | 'progress') => {
        const sent = await sendToOwner(reply, kind);
        if (kind !== 'progress') finalReplyDelivered ||= sent;
        return sent;
      };
      try {
        let outcome: OwnerProcessingOutcome = 'ignored';
        if (hasMedia) {
          outcome = await handleOwnerMedia(message, sock, undefined, handleOwnerText, undefined, undefined, sendReply);
        } else if (input) {
          outcome = await handleOwnerText(input, sendReply, undefined, undefined, message.key.id ?? null,
            'owner_text', { jid: message.key.remoteJid, alternateJid: message.key.remoteJidAlt }, quoted?.id ?? null, quoted);
          const emoji = selectOwnerReaction(input, outcome, finalReplyDelivered, message.key.id ?? input);
          if (emoji) void reactToOwnerMessage(message.key, emoji);
        }
        if (receiptKey) {
          if (outcome === 'failed' && !finalReplyDelivered) retryIncomingReceipt(receiptKey, 'unknown');
          else completeIncomingReceipt(receiptKey);
        }
      } catch (error) {
        if (receiptKey) retryIncomingReceipt(receiptKey, 'unknown');
        throw error;
      }
    };
    if (config.BOT_MODE === 'separate') queuedOwnerMessages += 1;
    const reply = (config.BOT_MODE === 'separate' ? ownerChain.then(work) : work()).catch((error: unknown) => {
      logger.error(
        { errorType: error instanceof Error ? error.name : 'unknown' },
        'Could not handle owner message',
      );
      logger.debug({ err: error }, 'Owner command failure details');
    }).finally(() => {
      if (config.BOT_MODE === 'separate') queuedOwnerMessages -= 1;
    });
    if (config.BOT_MODE === 'separate') ownerChain = reply;
    pendingOwnerReplies.add(reply);
    void reply.finally(() => pendingOwnerReplies.delete(reply));
  };
  const handleStatus = (message: WAMessage) => {
    const key = message.key;
    if (!key.id || !key.participant) return;
    const statusId = `${key.participant}:${key.id}`;
    if (handledStatusIds.has(statusId)) return;
    handledStatusIds.add(statusId);
    if (handledStatusIds.size > 1_000) handledStatusIds.delete(handledStatusIds.values().next().value!);
    const reply = (async () => {
      await viewOwnerStatus(key);
      if (active) await replyToOwnerStatus(message, sock);
    })().catch((error: unknown) => {
      logger.warn({ errorType: error instanceof Error ? error.name : 'unknown' }, 'Could not handle owner Status');
      logger.debug({ err: error }, 'Owner Status failure details');
    });
    pendingOwnerReplies.add(reply);
    void reply.finally(() => pendingOwnerReplies.delete(reply));
  };
  const onMessages = ({
    messages,
    type,
  }: BaileysEventMap['messages.upsert']) => {
    // WhatsApp uses `append` to catch a companion device up after a brief
    // reconnect. In separate mode, accept that only for the verified owner's
    // private chat. Group history must stay `notify`-only so reconnecting
    // never re-ingests older group content or re-runs extraction.
    const acceptsOwnerAppend = config.BOT_MODE === 'separate' && type === 'append';
    if (type !== 'notify' && !acceptsOwnerAppend) return;
    for (const message of messages) {
      const chatId = message.key.remoteJid;
      if (!chatId) continue;
      if (isJidStatusBroadcast(chatId)) {
        if (type !== 'notify') continue;
        const author = message.key.participant;
        if (config.BOT_MODE === 'separate' && message.key.fromMe === false && author) {
          if (isOwnerChat(author)) {
            handleStatus(message);
          } else {
            void verifyOwnerLid(sock, author).then((verified) => {
              if (active && verified) handleStatus(message);
            }).catch((error: unknown) => {
              logger.warn({ errorType: error instanceof Error ? error.name : 'unknown' }, 'Could not verify Status author');
            });
          }
        }
        continue;
      }
      // Other broadcasts and Status-shaped messages are never direct chats.
      if (message.broadcast === true || isJidBroadcast(chatId)) continue;
      const text = parseMessageText(message.message);
      if (config.BOT_MODE === 'separate' && message.key.fromMe === true)
        continue;
      if (config.BOT_MODE === 'self' && text?.startsWith(botPrefix)) continue;

      if (isJidGroup(chatId) && (config.BOT_MODE === 'separate' || allowedGroups.has(chatId))) {
        if (type !== 'notify') continue;
        try {
          if (enqueueGroupMedia(message, groupNames.get(chatId) ?? null)) continue;
          if (!text) continue;
          onGroupText(
            message,
            text,
            groupNames.get(chatId) ?? null,
          );
          logger.debug({ chatId, messageId: message.key.id }, 'Received group message');
        } catch (error) {
          logger.error(
            {
              chatId,
              messageId: message.key.id,
              errorType: error instanceof Error ? error.name : 'unknown',
            },
            'Could not store group message',
          );
          logger.debug({ err: error }, 'Group message ingest failure details');
        }
      } else if (isOwnerChat(chatId, message.key.remoteJidAlt)) {
        if (type === 'append' && !isRecentOwnerAppend(message)) continue;
        handleOwnerMessage(message, text);
      } else if (config.BOT_MODE === 'separate' && message.key.fromMe === false) {
        if (type === 'append' && !isRecentOwnerAppend(message)) continue;
        void verifyOwnerLid(sock, chatId).then((verified) => {
          if (active && verified) handleOwnerMessage(message, text);
        }).catch((error: unknown) => {
          logger.warn(
            { errorType: error instanceof Error ? error.name : 'unknown' },
            'Could not verify incoming owner chat',
          );
        });
      }
    }
  };

  sock.ev.on('groups.upsert', onGroupsUpsert);
  sock.ev.on('groups.update', onGroupsUpdate);
  sock.ev.on('group-participants.update', onParticipantsUpdate);
  sock.ev.on('connection.update', onConnectionUpdate);
  sock.ev.on('messages.upsert', onMessages);

  return () => {
    active = false;
    sock.ev.off('groups.upsert', onGroupsUpsert);
    sock.ev.off('groups.update', onGroupsUpdate);
    sock.ev.off('group-participants.update', onParticipantsUpdate);
    sock.ev.off('connection.update', onConnectionUpdate);
    sock.ev.off('messages.upsert', onMessages);
  };
}
