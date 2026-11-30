# Virtual University source inventory

Research date: 2026-11-30. This inventory distinguishes official public facts from
private student data. Maya must fail closed when a page layout or access policy is
unknown, and must never bypass CAPTCHA, MFA, or another access control.

| Capability | Official source | Access | Initial status | Maya policy |
| --- | --- | --- | --- | --- |
| Assignment and quiz deadlines | VU LMS Classic To Do | Student sign-in; LMS verification | Implemented | Read-only scheduled import; it does not prove submission or grading. |
| Semester calendar, exams, result dates, course-selection and scholarship deadlines | [VU Academic Calendar](https://www.vu.edu.pk/StudentServices/AcademicCalendar) | Public | Candidate | Parse only stable, dated rows with source evidence; layout changes fail closed. |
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

## Implementation boundary

The next implementation unit should add a fixture-backed, read-only parser for one
stable public source, normalize only dated items, and record source URL plus observed
time. It must not read private fees/results, submit a form, or bypass verification.
