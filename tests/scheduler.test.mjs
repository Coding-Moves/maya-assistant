import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.GEMINI_API_KEY = 'test';
process.env.BOT_MODE = 'separate';
process.env.OWNER_JID = '123@s.whatsapp.net';
process.env.EXTRACT_INTERVAL_MIN = '7';
process.env.TIMEZONE = 'Asia/Karachi';

const { startJobs } = await import('../src/scheduler/jobs.ts');

test('scheduler applies timezone to every cron job and prevents overlapping extraction', async () => {
  const registrations = [];
  const intervals = [];
  let clearCount = 0;
  let stopCount = 0;
  let extractionCount = 0;
  let finishExtraction;

  const stop = startJobs({
    extract: async () => {
      extractionCount += 1;
      await new Promise((resolve) => {
        finishExtraction = resolve;
      });
    },
    schedule: (expression, callback, options) => {
      registrations.push({ expression, callback, options });
      return {
        stop: () => {
          stopCount += 1;
        },
      };
    },
    every: (callback, ms) => {
      intervals.push({ callback, ms });
      return intervals.length;
    },
    clear: () => {
      clearCount += 1;
    },
  });

  assert.equal(registrations.length, 5);
  for (const { options } of registrations) {
    assert.equal(options.timezone, 'Asia/Karachi');
    assert.equal(options.noOverlap, true);
  }
  const extractionInterval = intervals.find(({ ms }) => ms === 7 * 60_000);
  const mediaInterval = intervals.find(({ ms }) => ms === 60_000);
  assert.ok(extractionInterval);
  assert.ok(mediaInterval);

  extractionInterval.callback();
  extractionInterval.callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(extractionCount, 1);
  finishExtraction();
  await new Promise((resolve) => setImmediate(resolve));
  extractionInterval.callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(extractionCount, 2);
  finishExtraction();
  await stop();
  assert.equal(clearCount, 2);
  assert.equal(stopCount, 5);
});

test('shutdown waits for active extraction and rejects new ticks', async () => {
  const intervals = [];
  let finishExtraction;
  let extractionCount = 0;
  const stop = startJobs({
    extract: async () => {
      extractionCount += 1;
      await new Promise((resolve) => {
        finishExtraction = resolve;
      });
    },
    schedule: () => ({ stop: () => undefined }),
    every: (callback, ms) => {
      intervals.push({ callback, ms });
      return intervals.length;
    },
    clear: () => undefined,
  });

  const extractionInterval = intervals.find(({ ms }) => ms !== 60_000);
  assert.ok(extractionInterval);
  extractionInterval.callback();
  let stopped = false;
  const stopping = stop().then(() => {
    stopped = true;
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(stopped, false);
  extractionInterval.callback();
  assert.equal(extractionCount, 1);
  finishExtraction();
  await stopping;
  assert.equal(stopped, true);
});

test('media text is ready before the extraction run starts', async () => {
  const intervals = [];
  let finishMedia;
  const order = [];
  const stop = startJobs({
    media: async () => {
      order.push('media start');
      await new Promise((resolve) => { finishMedia = resolve; });
      order.push('media done');
    },
    extract: async () => { order.push('extract'); },
    schedule: () => ({ stop: () => undefined }),
    every: (callback, ms) => { intervals.push({ callback, ms }); return intervals.length; },
    clear: () => undefined,
  });
  const extractionInterval = intervals.find(({ ms }) => ms !== 60_000);
  assert.ok(extractionInterval);
  extractionInterval.callback();
  assert.deepEqual(order, ['media start']);
  finishMedia();
  await stop();
  assert.deepEqual(order, ['media start', 'media done', 'extract']);
});

test('media retries run each minute without overlapping the extraction media pass', async () => {
  const intervals = [];
  let finishMedia;
  let calls = 0;
  const stop = startJobs({
    media: async () => {
      calls += 1;
      await new Promise((resolve) => { finishMedia = resolve; });
    },
    extract: async () => undefined,
    schedule: () => ({ stop: () => undefined }),
    every: (callback, ms) => { intervals.push({ callback, ms }); return intervals.length; },
    clear: () => undefined,
  });
  const mediaInterval = intervals.find(({ ms }) => ms === 60_000);
  const extractionInterval = intervals.find(({ ms }) => ms !== 60_000);
  assert.ok(mediaInterval);
  assert.ok(extractionInterval);
  mediaInterval.callback();
  extractionInterval.callback();
  await Promise.resolve();
  assert.equal(calls, 1);
  finishMedia();
  await stop();
});
