/**
 * A privacy-safe product demonstration that runs Maya's real owner-message
 * routing against an in-memory database. It never connects to WhatsApp,
 * Gemini, a university portal, or a user's files.
 */
process.env.GEMINI_API_KEY = 'demo-key';
process.env.BOT_MODE = 'separate';
process.env.OWNER_JID = '923000000000@s.whatsapp.net';
process.env.TIMEZONE = 'Asia/Karachi';
process.env.DATABASE_PATH = ':memory:';

const { db } = await import('../src/db/client.js');
const { migrate } = await import('../src/db/migrate.js');
const { createTask } = await import('../src/db/repos/tasks.js');
const { handleOwnerText } = await import('../src/features/commands.js');

migrate();
const taskId = createTask({
  type: 'quiz', subject: 'CS401', title: 'Quiz 2', dueAt: new Date().toISOString(),
});

const reply = async (text: string): Promise<boolean> => {
  console.log(`Maya: ${text}`);
  return true;
};
const neverAsk = async (): Promise<boolean> => {
  throw new Error('This demonstration uses deterministic saved-task answers only.');
};

console.log('You: Any deadline for today?');
await handleOwnerText('Any deadline for today?', reply, neverAsk);
console.log(`\nYou: done ${taskId}`);
await handleOwnerText(`done ${taskId}`, reply, neverAsk);
console.log('\nYou: tasks');
await handleOwnerText('tasks', reply, neverAsk);

db.close();
