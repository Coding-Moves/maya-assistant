import { db } from '../db/client.js';
import type { Task } from '../db/repos/tasks.js';
import { installedCapability } from '../universities/builtins.js';
import { formatInTimezone, localDateInTimezone } from '../utils/time.js';

export type AcademicPeriod = 'today' | 'tomorrow' | 'week' | 'upcoming';
type TaskIntent = 'pending' | 'completed' | 'expired' | 'summary';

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
  const explicit = /\b(?:task|tasks|assignment|assignments|quiz|quizzes|exam|exams|deadline|deadlines|due|overdue|complete(?:d)?|focus|academic\s+work|work\s+to\s+do|scheduled|schedule|kaam|task|quiz|assignment)\b|کام|کوئز|اسائنمنٹ|ڈیڈ\s*لائن|شیڈول/iu;
  const agenda = /\b(?:anything\s+(?:important|scheduled)|what(?:'s| is)\s+on\s+my\s+plate|what\s+should\s+i\s+do|what(?:'s| is)\s+happening\s+academically|work\s+remaining|anything\s+left|kya\s+(?:zaroori|kaam)|aaj\s+(?:kya|kaam)|kaam\s+(?:baqi|bacha)|kya\s+schedule)\b|آج\s*(?:کیا|کون\s*سا)\s*(?:کام|ضروری)|باقی\s*کام|شیڈول/iu;
  return explicit.test(input) || agenda.test(input);
}

function taskIntent(question: string): TaskIntent {
  const input = question.normalize('NFKC').toLocaleLowerCase();
  // "need to complete" is pending work; only a completed-result phrase asks
  // about finished work.
  if (/\b(?:need|needs|to\s+do|left|remaining|pending|still\s+due|have\s+to)\s+(?:to\s+)?complete\b|\bwhat\s+(?:do\s+i|should\s+i)\s+complete\b|باقی|کرنا\s*ہے/iu.test(input)) return 'pending';
  if (/\b(?:what\s+(?:did|have)\s+i\s+(?:complete|finish|do)|(?:completed|finished|done)\s+(?:tasks?|work)|i\s+(?:completed|finished))\b|مکمل\s*(?:ہوا|کیا)|ہو\s*گیا/iu.test(input)) return 'completed';
  if (/\b(?:overdue|expired|missed|past\s+due|late)\b|میعاد\s*گزر|لیٹ/iu.test(input)) return 'expired';
  if (/\b(?:summary|all\s+(?:tasks?|work)|overview)\b|خلاصہ/iu.test(input)) return 'summary';
  return 'pending';
}

function taskLine(task: TaskWithSource): string {
  const title = `${task.subject ? `${task.subject} — ` : ''}${task.title}`;
  const when = task.dueAt === null ? 'no deadline recorded'
    : task.duePrecision === 'date' ? `due ${formatInTimezone(new Date(task.dueAt), { dateStyle: 'medium' })}`
      : `due ${formatInTimezone(new Date(task.dueAt))}`;
  return `• *${title}*\n  ${when[0]!.toLocaleUpperCase()}${when.slice(1)}`;
}

function cachedSourceNote(question: string): string {
  const source = /\bvu\b|virtual\s+university/iu.test(question) ? { id: 'vu' as const, label: 'VU' }
    : /\bnfc\b|nfc[-\s]?iet|cms/iu.test(question) ? { id: 'nfc-iet' as const, label: 'NFC CMS' }
      : null;
  if (!source) return '';
  const state = installedCapability(source.id, 'assignments');
  if (state.state === 'failed') return ` The last ${source.label} check failed, so this is only what is already saved.`;
  if (state.state === 'disabled' || state.state === 'needs-configuration' || state.state === 'unauthenticated')
    return ` ${source.label} checking is not available right now, so this is only saved information.`;
  if (state.state === 'paused') return ` ${source.label} checking is paused, so this is only saved information.`;
  if (state.state === 'stale') return ` ${source.label} has not completed a successful check yet, so this is only saved information.`;
  return state.lastSuccessAt ? ` This is saved data from the last ${source.label} check (${formatInTimezone(new Date(state.lastSuccessAt))}), not a live portal check.` : '';
}

/**
 * Answers trusted date/task questions without asking Gemini to calculate dates.
 * Returns null for normal conversation, where the regular answer path remains best.
 */
export function answerAcademicQuestion(question: string, now = new Date()): { text: string; tasks: Task[] } | null {
  const intent = taskIntent(question);
  const inferredPeriod = periodFor(question);
  const period = inferredPeriod ?? (intent === 'expired' || intent === 'summary' ? 'upcoming' : null);
  if (!period || !asksForAcademicTasks(question)) return null;
  const statuses = intent === 'completed' ? ['done'] : intent === 'expired' ? ['expired']
    : intent === 'summary' ? ['open', 'done', 'expired'] : ['open'];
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
    if (intent === 'expired') return true;
    if (period === 'upcoming') return intent === 'summary' ? true : task.status === 'open' && day >= localToday;
    return day >= (period === 'tomorrow' ? localDayAfter(localToday, 1) : localToday) && day <= lastDay!;
  });
  const label = period === 'today' ? 'today' : period === 'tomorrow' ? 'tomorrow' : period === 'week' ? 'this week' : 'coming up';
  if (tasks.length === 0) {
    const qualifier = intent === 'completed' ? 'completed ' : intent === 'expired' ? 'overdue ' : intent === 'summary' ? '' : 'open ';
    return { text: `I don’t see any ${qualifier}academic tasks due ${label}.${cachedSourceNote(question)}`.trim(), tasks: [] };
  }
  const overdue = tasks.filter(({ status }) => status === 'expired');
  const completed = tasks.filter(({ status }) => status === 'done');
  const active = tasks.filter(({ status }) => status === 'open');
  const sections = [active.length ? `For ${label}:\n${active.map(taskLine).join('\n')}` : ''];
  if (completed.length) sections.push(`Completed:\n${completed.map(taskLine).join('\n')}`);
  if (overdue.length) sections.push(`Still marked *expired* — not completed:\n${overdue.map(taskLine).join('\n')}`);
  return { text: `${sections.filter(Boolean).join('\n\n')}${cachedSourceNote(question)}`, tasks };
}
