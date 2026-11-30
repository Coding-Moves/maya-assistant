import { sendToOwner } from '../channels/whatsapp/send.js';
import { config } from '../config/env.js';
import { joinedGroups } from '../db/repos/groups.js';
import { completableTask, markDone, openTasks } from '../db/repos/tasks.js';
import { recordTaskObservation } from '../db/repos/task-observations.js';
import { runJob } from '../scheduler/jobs.js';
import { formatTaskDue } from '../utils/time.js';
import { ask } from './ask.js';
import { answerDiscussedTaskReference, clearCompletionContext, handleNaturalDoneResult, noteDiscussedTasks } from './natural-done.js';
import { answerAcademicQuestion } from './academic-answers.js';
import { handleMemoryShortcut } from './memory.js';
import { handleNaturalMemory } from './memory-intent.js';
import { getOwnerChatJid } from '../channels/whatsapp/identity.js';
import { handleOwnerControlConfirmation, runOwnerAgent, type OwnerMessageIdentity } from './owner-agent.js';
import { isOwnerControlRequest } from './owner-tools.js';
import { handleOwnerTaskUpdateConfirmation, stageOwnerTaskUpdate } from './owner-task-updates.js';
import { pendingOwnerProposals } from '../db/repos/owner-actions.js';
import type { QuotedMessageReference } from '../channels/whatsapp/parse.js';

export type OwnerProcessingOutcome = 'handled' | 'clarification' | 'failed' | 'ignored';

async function sentOutcome(send: typeof sendToOwner, text: string, outcome: OwnerProcessingOutcome = 'handled'): Promise<OwnerProcessingOutcome> {
  return await send(text) ? outcome : 'failed';
}

function friendlyTaskDue(task: ReturnType<typeof openTasks>[number]): string {
  if (!task.dueAt) return 'No deadline recorded';
  if (task.duePrecision === 'date') return `Due ${formatTaskDue(task).replace(' (time not specified)', '')}`;
  return `Due ${formatTaskDue(task)}`;
}

function friendlyTaskList(tasks: ReturnType<typeof openTasks>): string {
  if (tasks.length === 0) return "You're all caught up. No open tasks right now 🌿";
  return `Here’s what’s on your list:\n${tasks.map((task) =>
    `• *${task.subject ? `${task.subject} — ` : ''}${task.title}*\n  ${friendlyTaskDue(task)}`).join('\n')}`;
}

export async function handleOwnerText(
  text: string,
  send: typeof sendToOwner = sendToOwner,
  answer: typeof ask = ask,
  runDebug: typeof runJob = runJob,
  sourceRef: string | null = null,
  inputKind: 'owner_text' | 'owner_voice' | 'media_description' = 'owner_text',
  identity: OwnerMessageIdentity = { jid: null },
  replyToRef: string | null = null,
  quotedMessage: QuotedMessageReference | null = null,
): Promise<OwnerProcessingOutcome> {
  const input = text.trim();
  if (!input) return 'ignored';
  const lower = input.toLowerCase();
  if (inputKind === 'media_description') {
    const actor = getOwnerChatJid();
    if (actor && !/^(?:done|complete)\s+[1-9]\d*$/iu.test(input)) {
      const updateReply = await stageOwnerTaskUpdate(input, actor, sourceRef);
      if (updateReply !== null) {
        return sentOutcome(send, updateReply, 'clarification');
      }
    }
    return await answer(input, undefined, send, undefined, undefined, replyToRef, quotedMessage) ? 'handled' : 'failed';
  }

  const memoryReply = handleMemoryShortcut(input);
  if (memoryReply !== null) {
    return sentOutcome(send, memoryReply);
  }

  if (config.BOT_MODE === 'separate') {
    const actor = getOwnerChatJid();
    if (actor && pendingOwnerProposals(actor).length === 0) {
      const taskUpdateConfirmation = handleOwnerTaskUpdateConfirmation(input, actor);
      if (taskUpdateConfirmation !== null) {
        return sentOutcome(send, taskUpdateConfirmation);
      }
    }
    const confirmation = identity.jid ? handleOwnerControlConfirmation(input, sourceRef, identity) : null;
    if (confirmation !== null) {
        return sentOutcome(send, confirmation);
    }
    if (identity.jid && isOwnerControlRequest(input) && !/^(?:groups?|tasks?|list|help|\?)$/iu.test(input)) {
      const controlReply = await runOwnerAgent(input, sourceRef, identity);
      if (controlReply !== null) {
        return sentOutcome(send, controlReply);
      }
    }
    const naturalMemoryReply = await handleNaturalMemory(input, getOwnerChatJid(), sourceRef);
    if (naturalMemoryReply !== null) {
        return sentOutcome(send, naturalMemoryReply, 'clarification');
    }
    const naturalReply = handleNaturalDoneResult(input, replyToRef);
    if (naturalReply !== null) {
      return sentOutcome(send, naturalReply.text, naturalReply.outcome);
    }
    const reference = answerDiscussedTaskReference(input, replyToRef);
    if (reference !== null) return sentOutcome(send, reference.text, reference.outcome);
    if (actor && !/^(?:done|complete)\s+[1-9]\d*$/iu.test(input)) {
      const updateReply = await stageOwnerTaskUpdate(input, actor, sourceRef);
      if (updateReply !== null) {
        return sentOutcome(send, updateReply, 'clarification');
      }
    }
    clearCompletionContext();
  }

  if (lower === 'help' || lower === '?') {
    return sentOutcome(send,
      config.BOT_MODE === 'separate'
        ? `I can keep an eye on every group I’m in, track quizzes and deadlines, and remind you what is coming up.${config.CALENDAR_SYNC ? ' I can also check your upcoming Google Calendar events.' : ''} Tell me naturally what to remember, or send me a voice note. Send a timetable image or PDF and ask me to save it. /memory and /timetable give quick summaries. You can still send groups, tasks, or done <number>.`
        : 'Commands: help or ?, task/tasks/list, done/complete <id>, /memory, /timetable. Ask me a question for anything else.',
    );
  }
  if (config.BOT_MODE === 'separate' && (lower === 'groups' || lower === 'group')) {
    const groups = joinedGroups();
    return sentOutcome(send, groups.length === 0
      ? "I can't see any joined groups yet. I'll refresh the list when WhatsApp reconnects."
      : `I'm in ${groups.length} group${groups.length === 1 ? '' : 's'}:\n${groups.map((group) => `• ${group.name ?? group.id}`).join('\n')}`);
  }
  if (lower === 'task' || lower === 'tasks' || lower === 'list') {
    const tasks = openTasks();
    const taskText =
      config.BOT_MODE === 'separate'
        ? friendlyTaskList(tasks)
        : tasks.length === 0
          ? 'No open tasks.'
          : tasks
            .map(
              (task) =>
                `#${task.id} ${task.subject ? `${task.subject} — ` : ''}${task.title} — ${formatTaskDue(task)}`,
            )
            .join('\n');
    const delivered = await send(taskText);
    if (config.BOT_MODE === 'separate' && delivered) noteDiscussedTasks(tasks, taskText);
    return delivered ? 'handled' : 'failed';
  }
  if (/^(?:done|complete)(?:\s|$)/i.test(input) &&
      (config.BOT_MODE === 'self' || /^(?:done|complete)\s+[1-9]\d*$/i.test(input))) {
    const match = /^(?:done|complete)\s+([1-9]\d*)$/i.exec(input);
    const id = match ? Number(match[1]) : NaN;
    if (!Number.isSafeInteger(id)) {
      return sentOutcome(send, config.BOT_MODE === 'separate'
        ? 'Tell me the task number, like done 1, and I’ll tick it off for you.'
        : 'Use: done <task ID> or complete <task ID>.');
    }
    const task = Number.isSafeInteger(id) ? completableTask(id) : undefined;
    const done = task ? markDone(id) : false;
    if (done && task && config.BOT_MODE === 'separate') {
      recordTaskObservation({ taskId: task.id, source: 'owner-report', status: 'reported_complete',
        dueAt: task.dueAt, observedAt: new Date().toISOString(), evidenceKind: 'owner_report' });
    }
    return sentOutcome(send, config.BOT_MODE === 'separate'
      ? done && task
        ? `Done! I've ticked off ${task.subject ? `${task.subject} — ` : ''}${task.title} for you 🌿`
        : `I couldn't find an unfinished task with number ${id}. Send tasks and I'll show you what's open.`
      : done ? `Task #${id} marked done.` : `Open task #${id} was not found.`);
  }

  if (/^\/debug(?:\s|$)/i.test(input)) {
    const match = /^\/debug\s+(morning|evening|weekly)$/i.exec(input);
    if (!match) {
      return sentOutcome(send, 'Use /debug morning, /debug evening, or /debug weekly.', 'clarification');
    }
    const name = match[1]!.toLowerCase() as 'morning' | 'evening' | 'weekly';
    const result = await runDebug(name);
    if (result !== 'sent') {
      const detail =
        result === 'busy'
          ? 'already running'
          : result === 'failed'
            ? 'failed; check logs'
            : 'completed with no message sent';
      return sentOutcome(send, `Debug ${name} run ${detail}.`, result === 'failed' ? 'failed' : 'handled');
    }
    return 'handled';
  }

  if (/^debug(?:\s|$)/i.test(input)) {
    return sentOutcome(send, 'Developer controls start with /. Try /debug morning.', 'clarification');
  }

  if (config.BOT_MODE === 'separate') {
    const academic = answerAcademicQuestion(input);
    if (academic !== null) {
      const delivered = await send(academic.text);
      if (delivered) noteDiscussedTasks(academic.tasks, academic.text);
      return delivered ? 'handled' : 'failed';
    }
    if (/\b(?:headline|headlines|news)\b/iu.test(input)) {
      return sentOutcome(send, 'Do you mean a short summary of your day or recent group updates? I don’t have live news access right now, but I can help with either of those.', 'clarification');
    }
  }

  return await answer(input, undefined, send, undefined, undefined, replyToRef, quotedMessage) ? 'handled' : 'failed';
}
