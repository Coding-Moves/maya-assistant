import cron from 'node-cron';
import { config } from '../config/env.js';
import { runDigest } from '../features/digests.js';
import { syncCalendarOnce } from '../features/calendar.js';
import { syncUpcomingCalendarEvents } from '../features/calendar-read.js';
import { remindImportantCalendarEvents } from '../features/calendar-reminders.js';
import { extractOnce } from '../features/extract.js';
import { processPendingMedia } from '../features/media.js';
import { runWeeklyPlan } from '../features/weeklyPlan.js';
import { enabledUniversityPlugins, stopInstalledUniversityPlugin, syncInstalledUniversityPlugin } from '../universities/builtins.js';
import type { UniversityPlugin, UniversitySyncResult } from '../universities/plugin.js';
import { sendToOwner } from '../channels/whatsapp/send.js';
import { logger } from '../utils/logger.js';
import { cleanupMemories } from '../db/repos/memories.js';
import { cleanupTimetableDrafts } from '../db/repos/timetables.js';
import { sendDueOwnerReminders } from '../features/owner-reminders.js';
import { expirePastDueTasks } from '../db/repos/tasks.js';
import { cleanupDialogue } from '../features/context.js';
import { pruneInactiveMediaJobs } from '../db/repos/media.js';
import { sendAcademicEventNotifications } from '../features/academic-events.js';

export type JobName = 'morning' | 'evening' | 'weekly';
export type JobResult = 'sent' | 'not-sent' | 'busy' | 'failed';

const runningJobs = new Set<JobName>();

interface JobDependencies {
  extract: typeof extractOnce;
  media: typeof processPendingMedia;
  calendar: typeof syncCalendarOnce;
  calendarRead: typeof syncUpcomingCalendarEvents;
  universitySync: (id: string) => Promise<UniversitySyncResult>;
  universityStop: (id: string) => Promise<void>;
  enabledUniversityPlugins: () => UniversityPlugin[];
  schedule: typeof cron.schedule;
  every: typeof setInterval;
  clear: typeof clearInterval;
  memoryCleanup: () => void;
}

export async function runJob(name: JobName): Promise<JobResult> {
  if (runningJobs.has(name)) return 'busy';
  runningJobs.add(name);
  try {
    const sent =
      name === 'weekly' ? await runWeeklyPlan() : await runDigest(name);
    const calendarSent = name === 'morning' ? await remindImportantCalendarEvents() : false;
    const academicSent = await sendAcademicEventNotifications();
    return sent || calendarSent || academicSent > 0 ? 'sent' : 'not-sent';
  } catch (error) {
    logger.error(
      { job: name, errorType: error instanceof Error ? error.name : 'unknown' },
      'Scheduled job failed',
    );
    logger.debug({ err: error }, 'Scheduled job failure details');
    return 'failed';
  } finally {
    runningJobs.delete(name);
  }
}

export function startJobs(
  dependencies: Partial<JobDependencies> = {},
): () => Promise<void> {
  const extract = dependencies.extract ?? extractOnce;
  const media = dependencies.media ?? processPendingMedia;
  const calendar = dependencies.calendar ?? syncCalendarOnce;
  const calendarRead = dependencies.calendarRead ?? syncUpcomingCalendarEvents;
  const universitySync = dependencies.universitySync ?? syncInstalledUniversityPlugin;
  const universityStop = dependencies.universityStop ?? stopInstalledUniversityPlugin;
  const enabledPlugins = dependencies.enabledUniversityPlugins ?? enabledUniversityPlugins;
  const schedule = dependencies.schedule ?? cron.schedule;
  const every = dependencies.every ?? setInterval;
  const clear = dependencies.clear ?? clearInterval;
  const memoryCleanup = dependencies.memoryCleanup ?? (() => {
    cleanupMemories();
    cleanupTimetableDrafts();
  });
  let extractionRunning = false;
  let mediaRunning = false;
  const runningUniversityPlugins = new Set<string>();
  let stopping = false;
  let stopWork: Promise<void> | null = null;
  const pending = new Set<Promise<unknown>>();
  const track = (work: Promise<unknown>) => {
    pending.add(work);
    void work.then(
      () => pending.delete(work),
      () => pending.delete(work),
    );
  };
  const runMedia = async () => {
    if (stopping || mediaRunning) return;
    mediaRunning = true;
    try {
      await media();
    } catch (error) {
      logger.error(
        { errorType: error instanceof Error ? error.name : 'unknown' },
        'Media run failed',
      );
      logger.debug({ err: error }, 'Media run failure details');
    } finally {
      mediaRunning = false;
    }
  };
  const runExtraction = async () => {
    if (stopping || extractionRunning) return;
    extractionRunning = true;
    try {
      if (config.BOT_MODE === 'separate') expirePastDueTasks();
    } catch (error) {
      logger.error({ errorType: error instanceof Error ? error.name : 'unknown' }, 'Task expiry run failed');
    }
    await runMedia();
    try {
      await extract();
    } catch (error) {
      logger.error(
        { errorType: error instanceof Error ? error.name : 'unknown' },
        'Extraction run failed',
      );
      logger.debug({ err: error }, 'Extraction run failure details');
    } finally {
      try {
        await calendar();
      } catch (error) {
        logger.error({ errorType: error instanceof Error ? error.name : 'unknown' }, 'Calendar run failed');
        logger.debug({ err: error }, 'Calendar run failure details');
      }
      try {
        await calendarRead();
        await remindImportantCalendarEvents();
      } catch (error) {
        logger.error({ errorType: error instanceof Error ? error.name : 'unknown' }, 'Calendar read run failed');
        logger.debug({ err: error }, 'Calendar read failure details');
      }
      extractionRunning = false;
    }
  };
  const runScheduledJob = (name: JobName) => {
    if (!stopping) track(runJob(name));
  };
  const runUniversityPlugin = async (plugin: UniversityPlugin) => {
    if (stopping || runningUniversityPlugins.has(plugin.id)) return;
    runningUniversityPlugins.add(plugin.id);
    try {
      const counts = await universitySync(plugin.id);
      logger.info({ plugin: plugin.id, ...counts }, 'University plugin sync completed');
      const notice = plugin.syncNotice(counts);
      if (notice) await sendToOwner(notice);
    } catch (error) {
      logger.error({ plugin: plugin.id, errorType: error instanceof Error ? error.name : 'unknown' }, 'University plugin sync failed');
      await sendToOwner(plugin.syncFailureNotice);
    } finally {
      runningUniversityPlugins.delete(plugin.id);
    }
  };

  const jobs = [
    schedule(config.MORNING_DIGEST_CRON, () => runScheduledJob('morning'), {
      timezone: config.TIMEZONE,
      noOverlap: true,
      name: 'maya-morning',
    }),
    schedule(config.EVENING_DIGEST_CRON, () => runScheduledJob('evening'), {
      timezone: config.TIMEZONE,
      noOverlap: true,
      name: 'maya-evening',
    }),
    schedule(config.WEEKLY_PLAN_CRON, () => runScheduledJob('weekly'), {
      timezone: config.TIMEZONE,
      noOverlap: true,
      name: 'maya-weekly',
    }),
    schedule('0 3 * * *', () => {
      if (!stopping) track(Promise.resolve().then(() => {
        memoryCleanup();
        cleanupDialogue();
        if (config.BOT_MODE === 'separate') pruneInactiveMediaJobs();
        if (config.BOT_MODE === 'separate') expirePastDueTasks();
      }).catch((error: unknown) => {
        logger.error({ errorType: error instanceof Error ? error.name : 'unknown' }, 'Memory cleanup failed');
      }));
    }, {
      timezone: config.TIMEZONE,
      noOverlap: true,
      name: 'maya-memory-cleanup',
    }),
    ...(config.BOT_MODE === 'separate' ? [schedule('* * * * *', () => {
      if (!stopping) track(sendDueOwnerReminders().catch((error: unknown) => {
        logger.error({ errorType: error instanceof Error ? error.name : 'unknown' }, 'Owner reminder run failed');
      }));
    }, {
      timezone: config.TIMEZONE,
      noOverlap: true,
      name: 'maya-owner-reminders',
    })] : []),
  ];
  const scheduledUniversityPlugins = enabledPlugins();
  for (const plugin of scheduledUniversityPlugins) {
    jobs.push(schedule(plugin.schedule.cron, () => {
      if (!stopping) track(runUniversityPlugin(plugin));
    }, {
      timezone: config.TIMEZONE,
      noOverlap: true,
      name: plugin.schedule.jobName,
    }));
  }
  const extractionTimer = every(
    () => {
      if (!stopping) track(runExtraction());
    },
    config.EXTRACT_INTERVAL_MIN * 60_000,
  );
  // Retry-due media must not wait for the extraction interval: the durable
  // queue uses 1/5/30-minute backoff. The shared guard keeps this from racing
  // the media pass that precedes extraction.
  const mediaTimer = every(
    () => {
      if (!stopping) track(runMedia());
    },
    60_000,
  );

  return () => {
    if (stopWork) return stopWork;
    stopping = true;
    stopWork = (async () => {
      clear(extractionTimer);
      clear(mediaTimer);
      await Promise.all(jobs.map((job) => job.stop()));
      await Promise.allSettled(pending);
      await Promise.all(scheduledUniversityPlugins.map(async (plugin) => {
        try {
          await universityStop(plugin.id);
        } catch (error) {
          logger.error({ plugin: plugin.id, errorType: error instanceof Error ? error.name : 'unknown' }, 'University plugin shutdown failed');
        }
      }));
    })();
    return stopWork;
  };
}
