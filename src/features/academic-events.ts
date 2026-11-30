import { sendToOwner } from '../channels/whatsapp/send.js';
import { formatInTimezone } from '../utils/time.js';
import { markAcademicEventNotified, notificationCandidates } from '../db/repos/academic-events.js';

export async function sendAcademicEventNotifications(send: (text: string) => Promise<boolean> = sendToOwner): Promise<number> {
  let sent = 0;
  for (const event of notificationCandidates()) {
    const due = event.dueAt ? ` Deadline: ${formatInTimezone(new Date(event.dueAt))}.` : '';
    const text = `${event.category === 'fee' ? 'Fee update' : 'Academic update'}: ${event.title}.${due}`;
    if (!await send(text)) break;
    if (markAcademicEventNotified(event)) sent++;
  }
  return sent;
}
