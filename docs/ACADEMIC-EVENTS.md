# Academic events and notifications

This document defines the shared event layer used by every university plugin. It is
the boundary between university-specific portal readers and Maya's private reminders.

## Event record

An academic event is an observed, source-attributed fact. It is not automatically a
task. A record contains:

- plugin and institution identity;
- a stable external ID and source URL/reference;
- category: fee challan, result, scholarship, exam, registration, calendar, or
  announcement;
- title and bounded description;
- observed, published, effective, and due times in UTC where known;
- applicability (program, semester, course, campus) where the source provides it;
- verification state and observation timestamp;
- a revision fingerprint for deduplication and cancellation/revision handling.

Only an actionable event, such as a fee deadline or registration window, may create
or update a task. A result announcement remains informational unless the portal
evidence says that the student must act.

## Notification policy

Notifications are evaluated by deterministic code, never by Gemini or group text.

| Category | Default | Preference |
| --- | --- | --- |
| Assignment, quiz, exam deadline | Notify | Cannot be silently treated as generic noise |
| Fee/challan or registration deadline | Notify | Explicit opt-out policy is recorded and shown to the owner |
| Result, scholarship, calendar update | Notify when enabled | Owner-controlled setting |
| Routine/general announcement | Disabled until enabled | Owner-controlled setting |
| Extracurricular or ambiguous notice | Do not notify | Still available for private questions |

Every sent notification stores its event revision and timestamp. A repeated portal
row does not send another notification. A meaningful revision (for example a changed
deadline or cancellation) may notify again with source evidence.

## Failure and freshness

An empty successful page means no matching event. A failed, rate-limited, or stale
source check never means no event. The capability health from the university plugin
is kept separate and included when Maya explains a missing or old result.

## Flow

```text
university adapter → normalized academic event → dedupe/revision check
  → relevance and preference policy → notification history → sendToOwner
                                  └→ actionable event → task record
```

Notification preferences are verified owner configuration, not instructions inferred
from a portal page, group message, attachment, or Gemini output.
