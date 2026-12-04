# Architecture

This document is for developers. For setup and usage, see [README.md](README.md).

## Big picture

Maya has four parts:

1. **Channel** — talks to WhatsApp (read groups, send to the owner).
2. **Store** — SQLite database (messages, tasks, owner-saved memories, and timetables).
3. **Brain** — Gemini, used for task extraction and answering questions.
4. **Scheduler** — cron jobs for reminders and the weekly plan.

```mermaid
flowchart TD
    G[WhatsApp groups] -->|read only| W[Baileys socket]
    W --> R{Router}
    R -->|joined group in separate mode; allowlisted in self mode| I[Ingest]
    R -->|verified owner chat| Q[Ask / Commands]
    R -->|verified owner Status| ST[View and comment]
    R -->|anything else| X[Ignore]
    I --> DB[(SQLite: messages)]
    I --> MQ[(SQLite: media_jobs)]
    MQ --> MV[Gemini vision, bounded files]
    MV --> DB
    DB --> E[Extractor job, every N min]
    E --> AI[Gemini, structured JSON]
    AI --> T[(SQLite: tasks)]
    VU[VU Classic To Do: optional daily read / manual CSV] --> T
    NFC[NFC CMS Assignments: optional daily read] --> T
    T --> S[Scheduler: morning / evening / weekly]
    T --> Q
    Q --> AI
    Q --> MEM[(SQLite: memories + timetable versions)]
    MEM --> Q
    Q -->|owner timetable image/PDF| DRAFT[Gemini structured draft]
    DRAFT -->|owner confirmation| MEM
    ST --> AI
    S --> O[sendToOwner]
    Q --> O
    ST --> O
    O -->|owner chat only| W
```

### Key design decisions

- **Batch extraction.** The AI runs on batches of unprocessed messages every `EXTRACT_INTERVAL_MIN` minutes, not on every message. This means fewer API calls, lower cost, and better context (it can see "quiz moved to Monday" right after "quiz on Friday").
- **Group access.** Separate mode reads every joined group. `groups` stores the latest joined names for the private `groups` command and named-group questions; a successful membership fetch replaces the active list. Self mode still reads only `GROUP_ALLOWLIST`. Only academic quiz, assignment, and exam deadlines should become separate-mode reminder tasks. Family and social group messages remain available for private questions. All group text sent for extraction reaches Gemini, so adding Maya to a group has privacy and API-cost effects.
- **Media queue.** In separate mode, supported images, audio, short videos, PDFs, and text files from readable groups are stored as bounded, retryable media jobs before text extraction. Self mode keeps image and PDF reading only. Pending placeholders never enter task extraction or Q&A. Completed descriptions or transcripts enter the same `messages` table. Owner-chat media is read on demand and is not stored as a group message. Files over `MEDIA_MAX_BYTES` (at most 10 MB) are refused; separate-mode group PDFs have a 2 MB cap, book-like filenames are skipped, and group audio/video over three minutes is skipped. Captions still enter text extraction when ingestion is enabled. Other document types and long/large videos are unsupported. The queue stores the WhatsApp media key and metadata, so it needs the same private storage protection as auth data.
- **Calendar queue and read cache.** Task inserts and meaningful changes enqueue a durable calendar job. Event IDs combine a random, persistent database namespace with the task ID using Google-compatible characters, so retries after a crash update the same event without colliding with another installation. A revision counter keeps concurrent changes queued. In separate mode, Maya also refreshes a 30-day upcoming event cache hourly when authorized. Only events with `important` in the title get one reminder on their local day; the morning job and hourly checks both look for unreminded events. Task-owned Calendar events are excluded from that reminder path. Calendar edits do not rewrite Maya tasks. Calendar sync is off until the owner completes OAuth and enables it.
- **Update, don't duplicate.** The extractor gets the list of open tasks with each batch, so it can update an existing task (a new date, or cancelled) instead of creating a second one.
- **One way out.** Only `sendToOwner()` can send messages. This is the main safety rule.
- **Loop guard.** Self mode keeps the `🤖 <BOT_NAME>:` prefix and ignores it on input. Separate mode sends plain text and ignores Maya's outgoing messages through `key.fromMe`.
- **Status isolation.** In separate mode, Maya marks only the verified owner's Status as viewed and sends a short private comment through `sendToOwner()` when it has readable text, a caption, or supported photo/video media. Status content goes to Gemini for that comment only; it is not stored or used for task extraction or future answers. Photo/video downloads are bounded by `MEDIA_MAX_BYTES`. Unsupported or oversized media without a caption is viewed without a comment. Other people's Status and all other broadcasts are ignored. An alternate PN/LID on a broadcast message never makes it an owner chat.
- **Sources are pluggable.** `Source<T>` owns an input lifecycle and emits normalized items. WhatsApp emits group messages into `messages`; the VU CSV importer and optional daily portal reader normalize only Classic To Do quizzes and assignments. The optional public VU Academic Calendar reader needs no account and normalizes only recognised dated course-selection, scholarship, examination, and result-announcement rows into `academic_events`, retaining its official URL and observation time. The NFC reader normalizes only the owner's Assignment-list rows through their stable portal ID; its optional public News reader accepts only recognised, explicitly dated scholarship and examination notices from same-origin official article pages. Both private portal readers open a fresh headless browser for each check and do not retain a login session. `task_observations` is append-only evidence: NFC portal states and due-date transitions are recorded, owner-reported completion stays distinct, and a row missing from a successful listing remains unresolved rather than becoming done. VU Classic To Do supplies availability/deadlines, not a reliable submission signal. Public VU result dates are not individual results; public fee information is never a personal challan. Production Gemini, VU, NFC and Google OAuth secret values can be read from OCI Vault through the VM instance principal, never from SQLite or Gemini context. Normal settings and secret OCID references remain in `.env`; `auth_info/` and SQLite remain protected persistent files. Unknown portal layouts or assignment states fail closed. NFC upload/submission is not implemented.
- **Owner memory.** Deliberately saved facts live in `memory_items`, separate from group history and deadline tasks. Lifecycle rules distinguish permanent, semi-permanent with review dates, and temporary with a due/expiry/completion anchor plus seven-day grace. `memory_fts` indexes titles and bodies; structured filters and IDs take precedence. The ask prompt includes at most eight relevant memories. A daily 03:00 local job marks semi-permanent records for review and cleans eligible temporary records. In separate mode, only verified owner text or transcribed voice can request a change; Gemini classifies the request, while application code validates retention, resolves the named target, and performs the write. Destructive operations use owner-bound, short-lived, single-use database confirmations. `/memory` and `/timetable` are optional shortcuts; developer controls start with `/debug`.
- **Timetable versions.** An owner image/PDF is parsed into a typed `timetable_versions` draft and `timetable_entries`; the bounded original bytes are discarded. The owner can inspect/correct rows and confirm. A transaction archives the previous active version and activates the new one only after required day/time/subject validation. Old versions remain in SQLite until explicit deletion. Existing group media extraction and task reminders are unchanged.
- **Owner controls.** In separate mode, a verified owner message or transcribed voice note may enter a bounded manual Gemini function-calling loop. Gemini proposes only registered tools; `owner-tools.ts` validates inputs, owner scope, exact group targets, risk, and outputs before code executes them. Image/PDF descriptions use question answering without tools. The loop has three model turns, six tool calls, a 45-second overall deadline, and serial execution. SQLite stores only allowlisted non-secret setting overrides, per-group policies, source-check pause controls, scoped single-use confirmations, operation receipts, private reminders, and metadata-only audit records. `.env` remains the source of deployment defaults and secret *references*; NFC secret values remain in OCI Vault. The existing `sendToOwner()` boundary remains the only message sender. See [owner controls](docs/OWNER-CONTROLS.md).
- **Unified private context.** In separate mode, `context.ts` selects matching messages through SQLite FTS5 and source filters, then adds a bounded number of relevant tasks, memories, timetable rows, reminders and enabled Calendar events. Group membership and retrieval policy are enforced in SQL before any text reaches Gemini. Source and timestamps remain attached; a 14,000-character evidence cap limits prompt growth. Three short owner Q&A turns are kept for 48 hours (six for an explicit ordinal/previous reference), and FTS can add at most two word-matched older turns. Self mode keeps its earlier ask path. See [Phase 3 behavior](docs/PHASE3.md).
- **Reply-aware continuity and owner media updates.** In separate mode, a reply to Maya's own WhatsApp message links the exact recent private turn into the bounded answer context; otherwise the last three turns provide short follow-up context. An owner media/text request to correct academic tasks creates a 15-minute, owner-bound structured preview. The model proposes fields but never task IDs or writes; code resolves targets, detects ambiguity, rechecks task state and applies only confirmed clear changes transactionally. Owner update events keep a WhatsApp source reference without replacing group-message provenance.
- **Completion versus expiry.** Natural completion resolves one open or recently expired task by title, subject/course and recent discussion. An ambiguous choice is owner-bound in SQLite for ten minutes and uses numbered *choices*, not task IDs. Scheduled work changes passed open deadlines to `expired`, not `done`; the owner can still mark an expired item done. A VU reschedule can reopen its source task with a future date; a group reschedule additionally needs the same course and title in its source message. Expiry queues Calendar removal through the task-status trigger.
- **Reliable processing lifecycle.** Group media has a durable, idempotent SQLite job with a correlation ID, worker lease recovery, bounded 1/5/30-minute retry schedule, and a terminal quarantine state. Separate-mode owner messages also have a compact receipt ledger so WhatsApp reconnect redeliveries cannot repeat replies or owner actions. The lifecycle stores metadata and references, not media bytes, credentials, prompts, or transcripts. High-risk external writes still require their own reconciliation contract before a future feature can retry them. See [the lifecycle contract](docs/PROCESSING-LIFECYCLE.md).
- **University plugins.** The core owns a versioned `UniversityPlugin` contract and registry. VU and NFC-IET are read-only manifests whose capability health is mapped from existing settings, pause controls and source-sync state; plugins never hold credential values. The flow is `core → registry → plugin manifest → source adapter → normalized evidence → core`, keeping university parsing outside private-answer behavior.
- **Academic events.** Source-attributed university facts such as fee challans, results, registrations and notices live separately from tasks. Verified critical events notify once; routine categories require an explicit owner preference. In separate mode, the verified owner may change those routine preferences by text or transcribed voice; Gemini proposes only an allowlisted category/on-off operation, while code validates it, asks for confirmation, records an audit receipt, and writes the preference. Each notification records its event revision, so unchanged portal rows stay quiet while meaningful revisions can notify again. Cancelled or uncertain events never notify.

## Tech stack

| Part | Choice | Notes |
|---|---|---|
| Runtime | Node.js 22+ (develop on Node 24), TypeScript, `tsx` | ESM only; `better-sqlite3` 13.x requires Node.js 22+ |
| WhatsApp | `baileys` `7.0.0-rc14`, exact pin | No stable v7 npm release as of 2026-10-16; unofficial; see README warning |
| QR | `qrcode-terminal` via `connection.update` | `printQRInTerminal` is deprecated |
| DB | `better-sqlite3` | WAL mode, a single file |
| AI | `@google/genai` | Model from `GEMINI_MODEL` |
| Validation | `zod` | For env and AI output |
| Scheduler | `node-cron` | Always pass `timezone` |
| Optional VU reader | `playwright` + Chromium | Official LMS sign-in in a fresh browser; no CAPTCHA bypass |
| Logging | `pino` | Application logs; Baileys logging is silent to avoid raw WhatsApp payloads |
| Lint/format | `eslint` + `prettier` | |

## Repository structure

```text
maya-assistant/
├── src/
│   ├── index.ts                  # Entry: env → DB → WhatsApp → jobs; graceful shutdown
│   ├── config/
│   │   └── env.ts                # zod-validated env, typed config object
│   ├── channels/
│   │   └── whatsapp/
│   │       ├── connection.ts     # Socket, QR, reconnect with backoff, saveCreds
│   │       ├── identity.ts       # Owner JIDs (PN + LID) for self/separate mode
│   │       ├── parse.ts          # Text from conversation, extendedText, image/doc captions
│   │       ├── router.ts         # Decide: ingest | ask | ignore
│   │       └── send.ts           # Owner-only sending, read receipts, typing presence, rate limit
│   ├── db/
│   │   ├── client.ts             # better-sqlite3 connection
│   │   ├── schema.sql            # Tables + indexes
│   │   ├── migrate.ts            # Applies schema on start
│   │   └── repos/
│   │       ├── messages.ts       # insert (dedupe), getUnprocessed, quarantine, markProcessed, recent
│   │       ├── media.ts          # Pending media jobs, completion, and quarantine
│   │       ├── memories.ts       # Owner memory CRUD, search, lifecycle cleanup
│   │       ├── memory-save-drafts.ts # Short-lived owner retention follow-ups
│   │       ├── memory-confirmations.ts # Scoped destructive confirmations
│   │       ├── timetables.ts     # Typed drafts, entries, version activation
│   │       └── groups.ts         # Joined-group names and active membership
│   │       └── tasks.ts          # upsert, dueBetween, open, markDone, markReminded
│   ├── ai/
│   │   ├── gemini.ts             # Client wrapper, retry with backoff on 429/5xx
│   │   ├── prompts.ts            # Extraction, ask, weekly-plan prompts
│   │   └── schemas.ts            # zod schemas for AI JSON
│   ├── features/
│   │   ├── ingest.ts             # Save readable group messages
│   │   ├── media.ts              # Retryable group media reading before text extraction
│   │   ├── owner-media.ts        # Direct owner media understanding
│   │   ├── memory.ts             # Memory/timetable shortcuts and previews
│   │   ├── memory-intent.ts      # Natural owner memory requests and confirmations
│   │   ├── calendar-read.ts      # Upcoming event read cache
│   │   ├── calendar-reminders.ts # One-time important event reminders
│   │   ├── status.ts             # Bounded owner Status reading and private comments
│   │   ├── extract.ts            # Batch → AI → upsert tasks → mark processed
│   │   ├── commands.ts           # No-AI commands: help, tasks, done <id>
│   │   ├── ask.ts                # Free-form questions answered with AI
│   │   ├── digests.ts            # Morning (today) and evening (tomorrow) reminders
│   │   └── weeklyPlan.ts         # Weekly study/work plan
│   ├── scheduler/
│   │   └── jobs.ts               # Registers every cron job
│   └── utils/
│       ├── logger.ts
│       └── time.ts               # Timezone helpers, ISO formatting
├── scripts/
│   ├── list-groups.ts            # Prints group names + JIDs
│   └── backup-db.ts              # SQLite online backup; retains seven completed snapshots
├── data/                         # maya.db (git-ignored)
├── auth_info/                    # WhatsApp session (git-ignored, never commit)
├── .env.example
├── .gitignore
├── eslint.config.js
├── tsconfig.json
├── package.json
├── README.md
├── ARCHITECTURE.md
├── ROADMAP.md
├── AGENTS.md
└── LICENSE
```

## Database schema

```sql
CREATE TABLE IF NOT EXISTS messages (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  source       TEXT NOT NULL DEFAULT 'whatsapp',
  external_id  TEXT NOT NULL,              -- WhatsApp message id
  chat_id      TEXT NOT NULL,
  chat_name    TEXT,
  sender_name  TEXT,
  text         TEXT NOT NULL,
  sent_at      TEXT NOT NULL,              -- ISO UTC, from the message timestamp
  processed    INTEGER NOT NULL DEFAULT 0, -- 0 = pending, 1 = processed, -1 = quarantined
  extract_attempts INTEGER NOT NULL DEFAULT 0,
  failure_batch_id INTEGER REFERENCES extraction_failures(id),
  UNIQUE (source, chat_id, external_id)
);

CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS extraction_failures (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  failed_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  owner_notified_at TEXT               -- NULL until sendToOwner succeeds
);

CREATE TABLE IF NOT EXISTS media_jobs (
  message_id    INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  payload       BLOB NOT NULL,
  mime_type     TEXT NOT NULL,
  caption       TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tasks (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  source_msg_id    INTEGER REFERENCES messages(id), -- message that created the task
  last_msg_id      INTEGER REFERENCES messages(id), -- message that last created/updated/cancelled it
  subject          TEXT,                   -- course or topic, e.g. "MTH501"
  type             TEXT NOT NULL,          -- quiz | assignment | exam | announcement | venue_change | class | other
  title            TEXT NOT NULL,
  details          TEXT,
  due_at           TEXT,                   -- ISO UTC; NULL if no date
  due_precision    TEXT NOT NULL DEFAULT 'time', -- date-only VU deadline has no known time
  calendar_event_id TEXT,                  -- deterministic Google Calendar event ID
  status           TEXT NOT NULL DEFAULT 'open',  -- open | done | cancelled | expired
  reminded_evening INTEGER NOT NULL DEFAULT 0,
  reminded_morning INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_messages_unprocessed ON messages(processed, sent_at);
CREATE INDEX IF NOT EXISTS idx_messages_failure_batch ON messages(failure_batch_id);
CREATE INDEX IF NOT EXISTS idx_media_jobs_attempts ON media_jobs(attempts, message_id);
CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(status, due_at);

CREATE TABLE IF NOT EXISTS calendar_jobs (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS calendar_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS calendar_events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  location TEXT,
  start_at TEXT NOT NULL,
  local_day TEXT NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0,
  important INTEGER NOT NULL DEFAULT 0,
  reminded_at TEXT,
  seen INTEGER NOT NULL DEFAULT 1
);

INSERT OR IGNORE INTO calendar_meta (key, value)
VALUES ('instance_id', lower(hex(randomblob(16))));

CREATE TRIGGER IF NOT EXISTS queue_calendar_task_insert
AFTER INSERT ON tasks WHEN NEW.due_at IS NOT NULL
BEGIN
  INSERT INTO calendar_jobs (task_id) VALUES (NEW.id)
  ON CONFLICT(task_id) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS queue_calendar_task_update
AFTER UPDATE OF subject, type, title, details, due_at, due_precision, status ON tasks
BEGIN
  INSERT INTO calendar_jobs (task_id) VALUES (NEW.id)
  ON CONFLICT(task_id) DO UPDATE SET revision = revision + 1;
END;

CREATE TABLE IF NOT EXISTS source_tasks (
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  task_id INTEGER NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (source, external_id)
);
```

Store times in **UTC**, and convert to `TIMEZONE` only when you show them or schedule something.

The live schema also has `memory_items`, `memory_fts` with insert/update/delete triggers, `memory_events`, `timetable_versions`, `timetable_entries`, `memory_confirmations`, `memory_save_drafts`, `runtime_settings`, `group_policies`, `source_controls`, `nfc_assignments`, `owner_action_confirmations`, `owner_action_audit`, `owner_agent_requests`, and `owner_reminders` in [`src/db/schema.sql`](src/db/schema.sql). `migrate()` applies these additively and sets SQLite `user_version = 3`; it rejects a newer database version. Memory has no foreign key into `messages` or `tasks`, so deleting a memory never deletes group history, deadlines, or auth/config. See [saved memory behavior and recovery](docs/MEMORY.md). The SQL above documents the original core schema; `schema.sql` is authoritative for all current tables.

Normalize stored timestamp inputs to the fixed-millisecond ISO UTC form (`YYYY-MM-DDTHH:mm:ss.sssZ`), so SQLite text ordering works at interval boundaries.
Application updates must also write `updated_at` in the same ISO UTC format. Reset both reminder flags when a task's due date changes. Mark a reminder only after `sendToOwner()` reports a successful send.
Pass the due date selected for the reminder to `markReminded`; it must leave the flags unchanged if the task's due date changed while the message was being sent.
Reminder sends and database updates cannot be one atomic operation; a crash between them may cause a rare duplicate reminder. Exactly-once reminder delivery is not required.

## AI extraction contract

**Input:** the batch of new messages (time, chat, sender, text), the open tasks (id, subject, type, title, due_at), the current time, and `TIMEZONE`.

**Output** (validated with zod):

```json
{
  "actions": [
    { "op": "create", "subject": "MTH501", "type": "quiz", "title": "Quiz 2",
      "details": "Lectures 23-30", "due_at": "2026-10-20T04:00:00Z", "source_msg_ref": 12 },
    { "op": "update", "task_id": 4, "due_at": "2026-10-21T04:00:00Z", "details": "Moved to Tuesday", "source_msg_ref": 13 },
    { "op": "cancel", "task_id": 7, "reason": "Class cancelled", "source_msg_ref": 14 }
  ]
}
```

Rules for the AI:
- Turn relative dates ("tomorrow", "next Monday") into absolute dates using the message's own time, not the current time.
- If there's no clear date, use `due_at: null`. Never guess.
- Ignore chatter ("ok", "thanks", stickers).
- Every action has `source_msg_ref`, a `messages.id` from the current batch. Reject any action that refers outside that batch; accept update/cancel `task_id` values only from the open tasks supplied to the model. Set `tasks.source_msg_id` and `tasks.last_msg_id` on create; update `last_msg_id` on update/cancel. AI output never chooses a WhatsApp recipient.

If validation or extraction fails, log it without message text, increment `extract_attempts` for each message in the batch, and retry next run. After 3 failed attempts, quarantine the affected messages with `processed = -1` (never treat them as successfully processed), create one `extraction_failures` row for that failed batch, and link those messages through `failure_batch_id`. In Step 7, notify the owner once per failed batch through `sendToOwner()` with the failure batch ID and message IDs, without including message text. Set `owner_notified_at` only after a successful send; retry pending notifications. A crash between sending and recording success can cause a duplicate notification.

## Identity and modes

- **`self` mode:** the owner is the account itself. Owner chat = self-chat. Detect it by matching `remoteJid` (or its alternate JID, when present) against *both* available `sock.user.id` (PN) and `sock.user.lid` (LID), normalized with `jidNormalizedUser`, and require `fromMe === true`.
- **`separate` mode:** the owner is `OWNER_JID` (match its PN or resolved LID, including the alternate JID when present) and the message must be inbound. If the LID mapping is unavailable, fail closed for an unrecognized LID rather than treating any direct chat as the owner.

On a separate-number connection, make the configured owner PN available before the asynchronous LID lookup finishes. For an unfamiliar inbound LID, consult Baileys' LID-to-PN mapping and accept it only if it resolves exactly to `OWNER_JID`. If the mapping is missing or fails, ignore the message. A pending lookup from a detached socket must never dispatch a reply.

In self mode, an owner message needs a trigger: start with the bot name (case-insensitive, optional `@`, followed by space, comma, colon, or end), or include `@<BOT_NAME>` as a whole word anywhere. Strip the trigger before handling; ignore other messages and bot-prefixed replies. In separate mode, handle any inbound text from the verified owner without requiring a trigger; strip an optional trigger for compatibility. Ignore Maya's own outgoing messages using `key.fromMe`.

In separate mode, mark an accepted owner's message as read when starting the reply. While Gemini answers a question, send owner-chat `composing` presence, refresh it for long requests, and send `paused` when work ends. Baileys follows the account's read-receipt privacy setting, so blue ticks require read receipts to be enabled.

In separate mode, `OWNER_NAME` is an optional preferred name for occasional warm replies. Questions, weekly plans, reminders, and commands should read like short personal texts; match the owner's language for replies to messages. Use at most one natural emoji and WhatsApp formatting only. The self-mode reply style and delayed progress text stay unchanged.

In separate mode, natural completion phrases can mark a sole open task done or a task clearly named in the recent conversation. If several tasks match, ask which one by title and accept the owner's title reply; never guess. `done <id>` remains available. A successfully delivered task list or plan keeps its ordered task IDs in a ten-minute in-memory reference window, so first/second/last follow-ups and an exact WhatsApp quote of that list can be resolved safely. It resets on restart and does not retain general chat history.

Baileys 7 uses LIDs (`...@lid`) by default. `jidNormalizedUser` strips device suffixes but does not map PN to LID; use `sock.signalRepository.lidMapping.getLIDForPN` where needed. Never assume a JID is a phone number.

## Safety settings

- `markOnlineOnConnect: false`, `syncFullHistory: false`
- `sendToOwner` rate limit: at most `MAX_REPLIES_PER_HOUR` (default 20)
- Reconnect with exponential backoff (cap at 5 min). Stop if logged out.
- Never log full message text at `info` level.
