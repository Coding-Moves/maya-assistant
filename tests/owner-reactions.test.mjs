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
