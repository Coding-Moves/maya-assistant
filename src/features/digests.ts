import { sendToOwner } from '../channels/whatsapp/send.js';
import { config } from '../config/env.js';
import { markReminded, openTasks } from '../db/repos/tasks.js';
import { formatInTimezone, localDateInTimezone } from '../utils/time.js';

export type DigestPeriod = 'morning' | 'evening';
type SendDigest = (text: string) => Promise<boolean>;

function localDay(date: Date): string {
  return localDateInTimezone(date);
}

function nextDay(day: string): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, date! + 1))
    .toISOString()
    .slice(0, 10);
}

export async function runDigest(
  period: DigestPeriod,
  now = new Date(),
  send: SendDigest = sendToOwner,
): Promise<boolean> {
  const today = localDay(now);
  const target = period === 'morning' ? today : nextDay(today);
  const tasks = openTasks().filter(
    (task) =>
      task.dueAt !== null &&
      (config.BOT_MODE !== 'separate' || ['quiz', 'assignment', 'exam'].includes(task.type)) &&
      localDay(new Date(task.dueAt)) === target &&
      (period === 'morning' ? !task.remindedMorning : !task.remindedEvening),
  );
  if (tasks.length === 0) return false;

  const text = config.BOT_MODE === 'separate'
    ? warmDigest(period, tasks)
    : `Due ${period === 'morning' ? 'today' : 'tomorrow'}:\n${tasks.map(
      (task) => `#${task.id} ${task.subject ? `${task.subject} — ` : ''}${task.title} (${task.duePrecision === 'date' ? 'time not specified' : formatInTimezone(new Date(task.dueAt!), { timeStyle: 'short' })})`,
    ).join('\n')}`;
  const sent = await send(text);
  if (!sent) return false;

  for (const task of tasks) markReminded(task.id, period, task.dueAt!);
  return true;
}

function warmDigest(period: DigestPeriod, tasks: ReturnType<typeof openTasks>): string {
  const when = period === 'morning' ? 'today' : 'tomorrow';
  const greeting = period === 'morning'
    ? `Good morning${config.OWNER_NAME ? ` ${config.OWNER_NAME}` : ''} ☀️`
    : 'Good evening 🌙';
  const items = tasks.map((task) => {
    const title = `*${task.subject ? `${task.subject} — ` : ''}${task.title}*`;
    const time = task.duePrecision === 'date'
      ? `is due ${when}.`
      : `is due ${when} at ${formatInTimezone(new Date(task.dueAt!), { timeStyle: 'short' })}.`;
    return `• ${title} ${time}`;
  });
  return `${greeting}\n\nJust a gentle reminder for ${when}:\n\n${items.join('\n')}\n\nTake care, and handle it one step at a time.`;
}
