# NFC-IET source inventory

Research date: 2026-11-30. This inventory separates public institute notices from
private student CMS data. Maya must fail closed when a layout changes and must never
bypass an access control, CAPTCHA, MFA, or anti-automation measure.

| Capability | Official source | Access | Status | Maya boundary |
| --- | --- | --- | --- | --- |
| Assignment deadlines and portal status | [NFC CMS assignments](https://www.cms.nfciet.com/student/assignments) | Student sign-in | Implemented | Read-only sync. A submitted/graded portal state is evidence; a missing item is never assumed complete. |
| Scholarship deadlines | [NFC-IET News](https://nfciet.edu.pk/news/) | Public | Implemented | Opt-in reader accepts only recognised scholarship articles with an explicit deadline in the article. It cannot apply for a scholarship. |
| Examination dates | [NFC-IET News](https://nfciet.edu.pk/news/) | Public | Implemented | Opt-in reader accepts only recognised examination articles with an explicit commencement/start date. It is not a personal date sheet. |
| General fee/admission information | [NFC-IET admission information](https://nfciet.edu.pk/admission/undergraduate/fee-structure/) | Public | Informational only | Never represent a public fee page as the owner's individual challan, balance, or payment deadline. |
| Individual fee challan, payment state, marks, and result card | NFC CMS | Student sign-in | Manual-only | No verified reader exists; Maya must not claim access. |
| Assignment upload/submission | NFC CMS | Student sign-in | Unavailable | Separate high-risk workflow research and final owner confirmation are required before any upload is considered. |

## Implemented public-News reader

Set `NFC_PUBLIC_NEWS_SYNC=true` to add official News to Maya's existing NFC schedule.
It does not use an NFC CMS account or an OCI Vault secret. Maya first reads the official
index, only follows same-origin `/news/.../` pages, and keeps only dated scholarship or
examination articles. Every stored event keeps the official article URL and observation
time. Past effective dates remain evidence but do not create late notifications.

Routine campus news, culture events, admissions marketing, fee pages, and anything with
an unfamiliar layout or an unclear date are ignored. This conservative boundary reduces
noise and avoids guessing about a student's private academic state.

## Private CMS and upload boundary

The existing CMS adapter checks assignment rows in a fresh authenticated browser session.
It does not retain a session, inspect unrelated pages, read a fee challan/result card, or
submit a file. Assignment upload remains issue #17: before any implementation, the real
CMS workflow must be documented for target selection, accepted file types and size,
replacement behaviour, a final owner confirmation, receipt/status evidence, session
expiry, and automation restrictions.
