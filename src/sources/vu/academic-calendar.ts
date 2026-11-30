import { createHash } from 'node:crypto';
import { localDateTimeToUtc } from '../../utils/time.js';
import type { AcademicEventCategory, AcademicEventInput } from '../../db/repos/academic-events.js';

export const VU_ACADEMIC_CALENDAR_URL = 'https://www.vu.edu.pk/StudentServices/AcademicCalendar';

export type VuPublicCalendarItem = Pick<AcademicEventInput,
  'externalId' | 'category' | 'title' | 'details' | 'sourceUrl' | 'effectiveAt' | 'dueAt' | 'verification'>;

function text(value: string): string {
  return value.replace(/<br\s*\/?\s*>/giu, ' ').replace(/<[^>]*>/gu, ' ')
    .replace(/&nbsp;/giu, ' ').replace(/&amp;/giu, '&').replace(/&quot;/giu, '"')
    .replace(/&#39;|&apos;/giu, "'").replace(/\s+/gu, ' ').trim();
}

function dateOnly(value: string): string | null {
  const input = value.replace(/\s+/gu, ' ').trim();
  const long = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),\s*(\d{4})\b/iu.exec(input);
  const short = /\b(\d{1,2})[-/](Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[-/](\d{2,4})\b/iu.exec(input);
  const months: Record<string, string> = { january: '01', february: '02', march: '03', april: '04', may: '05', june: '06', july: '07', august: '08', september: '09', october: '10', november: '11', december: '12' };
  const shortMonths: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
  let year: string; let month: string; let day: string;
  if (long) {
    month = long[1]!; day = long[2]!; year = long[3]!;
    month = months[month.toLowerCase()]!;
  } else if (short) {
    day = short[1]!; month = short[2]!; year = short[3]!;
    month = shortMonths[month.toLowerCase().slice(0, 3)]!;
    year = year.length === 2 ? `20${year}` : year;
  } else return null;
  const date = `${year}-${month}-${day.padStart(2, '0')}`;
  try { localDateTimeToUtc(date, '00:00'); return date; } catch { return null; }
}

function categoryFor(title: string): AcademicEventCategory | null {
  if (/scholarship/iu.test(title)) return 'scholarship';
  if (/\bresult\b/iu.test(title)) return 'result';
  if (/\bexam(?:ination)?\b/iu.test(title)) return 'exam';
  if (/course selection|add\s*\/\s*drop|registration/iu.test(title)) return 'registration';
  return null;
}

function deadline(title: string): boolean {
  return /\b(last date|deadline|due date|apply by|close[sd]?)\b/iu.test(title);
}

/** Parse only recognised, dated public calendar rows; unknown rows are intentionally ignored. */
export function parseVuAcademicCalendar(html: string): VuPublicCalendarItem[] {
  const result: VuPublicCalendarItem[] = [];
  const seen = new Set<string>();
  for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)) {
    const rowHtml = row[1] ?? '';
    const cells = [...rowHtml.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/giu)].map((cell) => text(cell[1] ?? ''));
    if (cells.length < 2 || cells.length > 6) continue;
    const title = cells.slice(0, -1).filter(Boolean).join(' — ');
    const rawDate = cells.at(-1) ?? '';
    const category = categoryFor(title); const date = dateOnly(rawDate);
    if (!category || !date || title.length > 500) continue;
    const identity = `${category}:${title.toLocaleLowerCase()}:${date}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    const externalId = createHash('sha256').update(identity).digest('hex').slice(0, 32);
    result.push({
      externalId, category, title, details: `Official VU Academic Calendar date: ${rawDate}`,
      sourceUrl: VU_ACADEMIC_CALENDAR_URL, effectiveAt: localDateTimeToUtc(date, '00:00'),
      dueAt: deadline(title) ? localDateTimeToUtc(date, '23:59') : null, verification: 'verified',
    });
  }
  return result;
}

export async function fetchVuAcademicCalendar(fetchPage: typeof fetch = fetch): Promise<VuPublicCalendarItem[]> {
  const response = await fetchPage(VU_ACADEMIC_CALENDAR_URL, { headers: { accept: 'text/html' }, redirect: 'error' });
  if (!response.ok) throw new Error(`VU Academic Calendar request failed with HTTP ${response.status}`);
  const contentType = response.headers.get('content-type') ?? '';
  if (!/text\/html/iu.test(contentType)) throw new Error('VU Academic Calendar returned a non-HTML response');
  const html = await response.text();
  if (html.length > 2_000_000) throw new Error('VU Academic Calendar response is too large');
  return parseVuAcademicCalendar(html);
}
