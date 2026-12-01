import assert from 'node:assert/strict';
import { after, test } from 'node:test';

process.env.GEMINI_API_KEY = 'test';
process.env.BOT_MODE = 'separate';
process.env.OWNER_JID = '123@s.whatsapp.net';
process.env.DATABASE_PATH = ':memory:';

const { db } = await import('../src/db/client.ts');
const { migrate } = await import('../src/db/migrate.ts');
const { setOwnerIdentity } = await import('../src/channels/whatsapp/identity.ts');
const { reactToOwnerMessage } = await import('../src/channels/whatsapp/send.ts');
const { selectOwnerReaction } = await import('../src/channels/whatsapp/router.ts');
migrate();
setOwnerIdentity({ chatJid: '123@s.whatsapp.net', knownJids: new Set(['123@s.whatsapp.net']) });
after(() => db.close());

test('a verified owner message receives one allowlisted reaction despite redelivery', async () => {
  const sent = [];
  const socket = { sendMessage: async (...args) => { sent.push(args); return {}; } };
  const key = { id: 'reaction-owner-1', remoteJid: '123@s.whatsapp.net', fromMe: false };
  assert.equal(await reactToOwnerMessage(key, '👍', { socket }), true);
  assert.equal(await reactToOwnerMessage(key, '👍', { socket }), false);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0][1], { react: { text: '👍', key } });
});

test('group, non-owner, outgoing, invalid emoji, and failures never create a successful reaction', async () => {
  const socket = { sendMessage: async () => { throw new Error('offline'); } };
  assert.equal(await reactToOwnerMessage({ id: 'reaction-group', remoteJid: 'x@g.us', fromMe: false }, '👍', { socket }), false);
  assert.equal(await reactToOwnerMessage({ id: 'reaction-other', remoteJid: '999@s.whatsapp.net', fromMe: false }, '👍', { socket }), false);
  assert.equal(await reactToOwnerMessage({ id: 'reaction-out', remoteJid: '123@s.whatsapp.net', fromMe: true }, '👍', { socket }), false);
  assert.equal(await reactToOwnerMessage({ id: 'reaction-bad', remoteJid: '123@s.whatsapp.net', fromMe: false }, '💥', { socket }), false);
  assert.equal(await reactToOwnerMessage({ id: 'reaction-fail', remoteJid: '123@s.whatsapp.net', fromMe: false }, '❤️', { socket }), false);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM owner_message_reactions WHERE message_id='reaction-fail'").get().n, 1);
  assert.equal(await reactToOwnerMessage({ id: 'reaction-fail', remoteJid: '123@s.whatsapp.net', fromMe: false }, '❤️', { socket }), false);
});

test('an interrupted pending reaction becomes unknown and is never replayed', async () => {
  const now = new Date('2026-12-01T00:10:00.000Z');
  db.prepare("INSERT INTO owner_message_reactions (message_id, emoji, state, reacted_at, updated_at) VALUES (?, ?, ?, ?, ?)")
    .run('reaction-crash', '👍', 'pending', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
  const sent = [];
  const socket = { sendMessage: async (...args) => { sent.push(args); return {}; } };
  assert.equal(await reactToOwnerMessage({ id: 'reaction-crash', remoteJid: '123@s.whatsapp.net', fromMe: false }, '👍', { socket, now }), false);
  assert.equal(sent.length, 0);
  assert.equal(db.prepare("SELECT state FROM owner_message_reactions WHERE message_id='reaction-crash'").get().state, 'unknown');
});

test('selects a reaction only for an intentional acknowledgement', () => {
  assert.equal(selectOwnerReaction('Thank you very much', 'handled', true), '❤️');
  assert.equal(selectOwnerReaction('Mubarak, I passed!', 'handled', true), '🎉');
  assert.equal(selectOwnerReaction('The assignment deadline passed yesterday', 'handled', true), null);
  assert.equal(selectOwnerReaction('haha that was funny', 'handled', true), '😂');
  assert.equal(selectOwnerReaction('Wow, really?', 'handled', true), null);
  assert.equal(selectOwnerReaction('I am sad about that', 'handled', true), '😢');
  assert.equal(selectOwnerReaction('Please pray for me', 'handled', true), '🙏');
  assert.equal(selectOwnerReaction('I have submitted it', 'handled', true), '👍');
});

test('does not react to greetings, normal questions, failed work, or unfinished replies', () => {
  assert.equal(selectOwnerReaction('hy', 'handled', true), null);
  assert.equal(selectOwnerReaction('any deadline for today?', 'handled', true), null);
  assert.equal(selectOwnerReaction('thank you', 'failed', true), null);
  assert.equal(selectOwnerReaction('thank you', 'handled', false), null);
  assert.equal(selectOwnerReaction('done?', 'handled', true), null);
});
