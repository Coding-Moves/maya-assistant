# Virtual University source inventory

Research date: 2026-11-30. This inventory distinguishes official public facts from
private student data. Maya must fail closed when a page layout or access policy is
unknown, and must never bypass CAPTCHA, MFA, or another access control.

| Capability | Official source | Access | Initial status | Maya policy |
| --- | --- | --- | --- | --- |
| Assignment and quiz deadlines | VU LMS Classic To Do | Student sign-in; LMS verification | Implemented | Read-only scheduled import; it does not prove submission or grading. |
| Semester calendar, exams, result dates, course-selection and scholarship deadlines | [VU Academic Calendar](https://www.vu.edu.pk/StudentServices/AcademicCalendar) | Public | Implemented | Optional read-only import of recognised dated rows. Each event retains the official source URL and observed time; unknown rows are ignored. |
| Important public notices, date sheet, invoice-generation notices | [VU Campus news](https://campus.vu.edu.pk/) | Public | Candidate | Treat as announcements until a dated/actionable notice is verified and normalized. |
| General fee structure | [VU fee structure](https://www.vu.edu.pk/FeeStructure_Local) | Public | Informational only | Never treat published rates as the owner's payable challan or a due date. |
| Individual fee challan/invoice and payment status | VU Campus / Financial Calendar | Student sign-in | Manual-only | Do not claim access until the authenticated workflow, terms, and receipt fields are verified. |
| Individual semester results/marks | VU Campus / LMS | Student sign-in | Manual-only | Do not claim access or infer a student result from a public result announcement. |
| Scholarship rules | [VU scholarship policy](https://www.vu.edu.pk/pages/VUScholarships) | Public | Informational only | Public eligibility rules may be answered privately; an application deadline needs authoritative dated evidence. |
| Registration/course selection action | VU Campus | Student sign-in | Manual-only | A public calendar deadline can notify; Maya must not select courses or change registration without a separately authorized action workflow. |

## Verified public evidence

VU's Academic Calendar publishes semester dates such as course selection, scholarship
application deadlines, mid/final examinations, and result-announcement dates. VU's
Campus news publishes dated notices including invoice-generation and date-sheet
announcements. These sources are appropriate candidates for the shared academic-event
engine because they are official public pages; they are not proof of an individual
student's account state.

## Implemented public calendar boundary

Set `VU_PUBLIC_CALENDAR_SYNC=true` to include the public Academic Calendar in Maya's
scheduled VU check. It needs no LMS credentials. The fixture-backed parser accepts only
recognised, dated rows for course selection/registration, scholarships, examinations,
and result announcements. Deadline wording becomes a date-only task/reminder where the
event engine treats it as critical; an exam or result date is kept as evidence rather
than pretending it is the owner's private exam schedule or result.

The reader records the official source URL plus the time it observed each item. It does
not read private fees/results, submit a form, or bypass verification. A private fee
challan, individual marks, submission proof, or registration action remains unsupported
until there is a separately authorized and tested workflow.
