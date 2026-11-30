import { db } from '../db/client.js';
import type { Task } from '../db/repos/tasks.js';
import { installedCapability } from '../universities/builtins.js';
import { formatInTimezone, localDateInTimezone } from '../utils/time.js';

export type AcademicPeriod = 'today' | 'tomorrow' | 'week' | 'upcoming';

type TaskWithSource = Task & { source: string | null };

function localDayAfter(day: string, offset: number): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, date! + offset)).toISOString().slice(0, 10);
}

function periodFor(question: string): AcademicPeriod | null {
  const input = question.normalize('NFKC').toLocaleLowerCase();
  if (/\b(?:today|aaj|aj)\b|آج/iu.test(input)) return 'today';
  if (/\b(?:tomorrow|kal)\b|کل/iu.test(input)) return 'tomorrow';
  if (/\b(?:this\s+week|iss?\s+haft(?:a|ay)|week)\b|اس\s*ہفت[ےہ]/iu.test(input)) return 'week';
  if (/\b(?:upcoming|coming\s+up|next|remaining|aagay|aage)\b|آنے\s*وال[ےا]/iu.test(input)) return 'upcoming';
  return null;
}

function asksForAcademicTasks(question: string): boolean {
  const input = question.normalize('NFKC').toLocaleLowerCase();
  return /\b(?:task|tasks|assignment|assignments|quiz|quizzes|exam|exams|deadline|deadlines|due|complete|focus|academic\s+work|work\s+to\s+do|kya\s+(?:kaam|task)|kaam\s+(?:hai|bacha)|quiz\s+hai|assignment\s+hai)\b|کام|کوئز|اسائنمنٹ|ڈیڈ\s*لائن/iu.test(input);
}

function asksForCompleted(question: string): boolean {
  return /\b(?:completed?|finished|done|complete)\b|مکمل|ہو\s*گیا/iu.test(question);
}

function sourceLabel(source: string | null): string {
  if (source === 'vu-classic-todo') return 'VU';
  if (source === 'nfc-cms' || source === 'nfc-public-news') return 'NFC-IET';
  if (source === 'owner-report') return 'you';
  if (source?.startsWith('academic-event:vu')) return 'VU';
  if (source?.startsWith('academic-event:nfc')) return 'NFC-IET';
  return 'WhatsApp';
}

function taskLine(task: TaskWithSource): string {
  const title = `${task.subject ? `${task.subject} — ` : ''}${task.title}`;
  const when = task.dueAt === null ? 'no deadline recorded'
    : task.duePrecision === 'date' ? `due ${formatInTimezone(new Date(task.dueAt), { dateStyle: 'medium' })}`
      : `due ${formatInTimezone(new Date(task.dueAt))}`;
  return `• *${title}* — ${when} (${sourceLabel(task.source)})`;
}

function cachedSourceNote(question: string): string {
  if (!/\bvu\b|virtual\s+university/iu.test(question)) return '';
  const state = installedCapability('vu', 'assignments');
  if (state.state === 'failed') return ' The last VU check failed, so this is only what is already saved.';
  if (state.state === 'disabled' || state.state === 'needs-configuration' || state.state === 'unauthenticated')
    return ' VU checking is not available right now, so this is only saved information.';
  return state.lastSuccessAt ? ` This is saved data from the last VU check (${formatInTimezone(new Date(state.lastSuccessAt))}), not a live portal check.` : '';
}

/**
 * Answers trusted date/task questions without asking Gemini to calculate dates.
 * Returns null for normal conversation, where the regular answer path remains best.
 */
export function answerAcademicQuestion(question: string, now = new Date()): { text: string; tasks: Task[] } | null {
  const period = periodFor(question);
  if (!period || !asksForAcademicTasks(question)) return null;
  const statuses = asksForCompleted(question) ? ['open', 'done', 'expired'] : ['open', 'expired'];
  const placeholders = statuses.map(() => '?').join(', ');
  const rows = db.prepare<[...string[]], TaskWithSource>(`SELECT t.id, t.source_msg_id AS sourceMsgId, t.last_msg_id AS lastMsgId,
    t.subject, t.type, t.title, t.details, t.due_at AS dueAt, t.due_precision AS duePrecision, t.status,
    t.reminded_evening AS remindedEvening, t.reminded_morning AS remindedMorning, t.created_at AS createdAt,
    t.updated_at AS updatedAt, s.source
    FROM tasks t LEFT JOIN source_tasks s ON s.task_id=t.id WHERE t.status IN (${placeholders})
    ORDER BY t.due_at IS NULL, t.due_at, t.id`).all(...statuses);
  const localToday = localDateInTimezone(now);
  const lastDay = period === 'today' ? localToday : period === 'tomorrow' ? localDayAfter(localToday, 1)
    : period === 'week' ? localDayAfter(localToday, 6) : null;
  const tasks = rows.filter((task) => {
    if (!task.dueAt) return false;
    const day = localDateInTimezone(new Date(task.dueAt));
    if (period === 'upcoming') return task.status === 'open' && day >= localToday;
    return day >= (period === 'tomorrow' ? localDayAfter(localToday, 1) : localToday) && day <= lastDay!;
  });
  const label = period === 'today' ? 'today' : period === 'tomorrow' ? 'tomorrow' : period === 'week' ? 'this week' : 'coming up';
  if (tasks.length === 0) {
    return { text: `I don’t see any ${asksForCompleted(question) ? '' : 'open '}academic tasks due ${label}.${cachedSourceNote(question)}`.trim(), tasks: [] };
  }
  const overdue = tasks.filter(({ status }) => status === 'expired');
  const completed = tasks.filter(({ status }) => status === 'done');
  const active = tasks.filter(({ status }) => status === 'open');
  const sections = [active.length ? `Here’s what you have ${label}:\n\n${active.map(taskLine).join('\n')}` : ''];
  if (completed.length) sections.push(`Completed:\n${completed.map(taskLine).join('\n')}`);
  if (overdue.length) sections.push(`Still marked *expired* — not completed:\n${overdue.map(taskLine).join('\n')}`);
  return { text: `${sections.filter(Boolean).join('\n\n')}${cachedSourceNote(question)}`, tasks };
}
