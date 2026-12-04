# Maya product facts

This is the small, checked-in source of truth for public descriptions of Maya.
Update it before changing the README, the dedicated Maya site, or the Coding
Moves Lab project page. It keeps the two sites complementary rather than
competing copies of the same page.

## Identity and current status

- **Product:** Maya / Maya Assistant
- **One-line description:** A self-hosted WhatsApp study assistant that keeps
  academic tasks and useful group context available privately to one verified
  owner.
- **Status:** Experimental personal deployment. Maya is not a hosted public
  service or an officially endorsed university product.
- **Supported channel:** WhatsApp through an unofficial linked-device library.
  Use carries WhatsApp Terms-of-Service and account-risk considerations.
- **Canonical source repository:**
  <https://github.com/Coding-Moves/maya-assistant>
- **Dedicated product site:** <https://maya.codingmoves.com/>
- **Coding Moves Lab listing:** <https://codingmoves.com/lab/maya/>
- **Custom-integration enquiry:**
  <https://codingmoves.com/services/contact/?topic=university-plugin>

## What is available today

| Area | Available behaviour | Important boundary |
| --- | --- | --- |
| WhatsApp | Private owner answers, reminders, group catch-ups, owner memories and timetable drafts | Maya does not post in groups or answer non-owners. |
| Group media | Opt-in analysis of supported photos, voice notes, short videos, PDFs and text files within configured limits | Relevant content is sent to Gemini; it is not retained as the original group file. |
| Google Calendar | Maya tasks can create, update and remove Calendar events; Maya can answer privately about cached upcoming events | Calendar edits do not update Maya tasks. |
| Virtual University of Pakistan (VU) | Optional scheduled Classic To Do quiz/assignment import and public Academic Calendar import | Read-only; no bell notifications, personal results, challans, registration actions, grading proof or submission upload. |
| NFC Institute of Engineering & Technology, Multan (NFC-IET) | Optional scheduled, read-only Assignment-page import and selected public News notices | No personal fee challan, marks/result card, or assignment upload/submission. |

Other universities, multi-user accounts, and NFC assignment upload are planned.
They must never be presented as available features.

## Roles of the two public pages

| Page | Purpose | Source |
| --- | --- | --- |
| `maya.codingmoves.com` | Detailed, technical product explanation: privacy, limitations, setup, source code and live capability boundaries. | This repository's [`site/`](../site/) directory; deployed with Netlify. |
| `codingmoves.com/lab/maya/` | Short Coding Moves Lab discovery page that links to the dedicated site, repository and Services enquiry route. | [`Coding-Moves/website`](https://github.com/Coding-Moves/website). |

The dedicated site is the canonical long-form product page. The Lab page must
remain a concise summary; it should not duplicate setup or privacy documents.

## Update checklist

When a user-facing capability, limitation, channel, privacy/data flow or
release status changes:

1. Update this file with verified facts and the applicable source boundary.
2. Update the README and the dedicated site in this repository in the same PR.
3. Open a separate, linked PR in `Coding-Moves/website` only when the short Lab
   description, links or Services route need a change.
4. Check all public claims against the relevant source inventory and run the
   site link/metadata checks before publishing.
5. Do not say a university endorses Maya, do not publish student data, and do
   not claim a planned workflow is available.

## Discoverability and review baseline

Maya uses truthful descriptions of a self-hosted WhatsApp study assistant,
academic deadline reminders, university task tracking, and private group
catch-ups. It does not use keyword stuffing, testimonials, institutional
endorsements, or invented usage figures.

Baseline on **4 December 2026**: 1 GitHub star, 0 forks, and 6 open issues.
Clones and site traffic are not available to this repository. Netlify analytics
and Google Search Console are not enabled here, and must not be added without
an explicit privacy review. Revisit the same measurements after 7 days
(11 December 2026) and 30 days (3 January 2027).
