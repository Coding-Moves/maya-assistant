import { createHash } from 'node:crypto';
import { localDateTimeToUtc } from '../../utils/time.js';
import type { AcademicEventCategory, AcademicEventInput } from '../../db/repos/academic-events.js';

export const NFC_NEWS_URL = 'https://nfciet.edu.pk/news/';
const NFC_ORIGIN = new URL(NFC_NEWS_URL).origin;
const MAX_ARTICLES = 12;

export type NfcPublicNewsItem = Pick<AcademicEventInput,
  'externalId' | 'category' | 'title' | 'details' | 'sourceUrl' | 'publishedAt' | 'effectiveAt' | 'dueAt' | 'verification'>;

export interface NfcNewsCard { url: string; title: string; publishedAt: string; category: AcademicEventCategory; }

function text(value: string): string {
  return value.replace(/<br\s*\/?\s*>/giu, ' ').replace(/<[^>]*>/gu, ' ')
    .replace(/&nbsp;/giu, ' ').replace(/&amp;/giu, '&').replace(/&quot;/giu, '"')
    .replace(/&#39;|&apos;/giu, "'").replace(/\s+/gu, ' ').trim();
}

function dateOnly(value: string): string | null {
  const monthFirst = /\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\s+(\d{1,2}),?\s*(\d{4})\b/iu.exec(value);
  const dayFirst = /\b(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec),?\s*(\d{4})\b/iu.exec(value);
  if (!monthFirst && !dayFirst) return null;
  const months: Record<string, string> = { january: '01', jan: '01', february: '02', feb: '02', march: '03', mar: '03', april: '04', apr: '04', may: '05', june: '06', jun: '06', july: '07', jul: '07', august: '08', aug: '08', september: '09', sept: '09', sep: '09', october: '10', oct: '10', november: '11', nov: '11', december: '12', dec: '12' };
  const month = monthFirst?.[1] ?? dayFirst?.[2] ?? '';
  const day = monthFirst?.[2] ?? dayFirst?.[1] ?? '';
  const year = monthFirst?.[3] ?? dayFirst?.[3] ?? '';
  const date = `${year}-${months[month.toLowerCase()]!}-${day.padStart(2, '0')}`;
  try { localDateTimeToUtc(date, '00:00'); return date; } catch { return null; }
}

function utcDate(date: string, time: '00:00' | '23:59'): string { return localDateTimeToUtc(date, time); }

function categoryFor(title: string): AcademicEventCategory | null {
  if (/scholarship/iu.test(title)) return 'scholarship';
  if (/\b(?:mid[-\s]?term|final[-\s]?term)?\s*exam(?:s|ination(?:s)?)?\b/iu.test(title)) return 'exam';
  return null;
}

function officialNewsUrl(value: string): string | null {
  try {
    const url = new URL(value, NFC_NEWS_URL);
    if (url.origin !== NFC_ORIGIN || !/^\/news\/[a-z0-9-]+\/$/iu.test(url.pathname) || url.search || url.hash) return null;
    return url.href;
  } catch { return null; }
}

/** Parse only current index cards with an official NFC-IET news URL and date. */
export function parseNfcNewsIndex(html: string): NfcNewsCard[] {
  const cards: NfcNewsCard[] = [];
  const seen = new Set<string>();
  const pattern = /<a\s+class="blog__thumb--image"\s+href="([^"]+)">[\s\S]*?<em\s+class="b_date">([\s\S]*?)<\/em>[\s\S]*?<h3\s+class="blog__card--title"><a[^>]*>([\s\S]*?)<\/a>/giu;
  for (const match of html.matchAll(pattern)) {
    const url = officialNewsUrl(match[1] ?? ''); const title = text(match[3] ?? '');
    const category = categoryFor(title); const publishedDate = dateOnly(text(match[2] ?? ''));
    if (!url || !category || !publishedDate || seen.has(url)) continue;
    seen.add(url);
    cards.push({ url, title: title.slice(0, 500), category, publishedAt: utcDate(publishedDate, '00:00') });
    if (cards.length === MAX_ARTICLES) break;
  }
  return cards;
}

function articleContent(html: string): string | null {
  const match = /<div\s+class="blog-content dynamic-content">([\s\S]*?)<div\s+class="react-sidebar\b/iu.exec(html);
  return match ? text(match[1] ?? '') : null;
}

export function parseNfcNewsArticle(card: NfcNewsCard, html: string): NfcPublicNewsItem | null {
  const body = articleContent(html);
  if (body === null) throw new Error('NFC-IET News article layout changed');
  if (body.length > 30_000) throw new Error('NFC-IET News article content is too large');
  const deadlineMatch = /(?:application\s+)?deadline\s*:?\s*([^.!?]{0,80})/iu.exec(body);
  const deadlineDate = deadlineMatch ? dateOnly(deadlineMatch[1] ?? '') : null;
  const effectiveMatch = /(?:commence|start(?:ing)?|from)\s+(?:on\s+)?([^.!?]{0,80})/iu.exec(body);
  const effectiveDate = effectiveMatch ? dateOnly(effectiveMatch[1] ?? '') : null;
  const date = deadlineDate ?? effectiveDate;
  if (!date) return null;
  // The official article URL identifies the notice. Its deadline can be corrected
  // later; keeping that ID stable lets the database revise one event (and any
  // linked task) rather than leaving an obsolete second deadline behind.
  const identity = `${card.category}:${card.url}`;
  return {
    externalId: createHash('sha256').update(identity).digest('hex').slice(0, 32), category: card.category,
    title: card.title, details: body.slice(0, 3_000), sourceUrl: card.url, publishedAt: card.publishedAt,
    effectiveAt: utcDate(date, '00:00'), dueAt: deadlineDate ? utcDate(date, '23:59') : null, verification: 'verified',
  };
}

export async function fetchNfcPublicNews(fetchPage: typeof fetch = fetch): Promise<NfcPublicNewsItem[]> {
  const request = async (url: string): Promise<string> => {
    const response = await fetchPage(url, { headers: { accept: 'text/html' }, redirect: 'error' });
    if (!response.ok) throw new Error(`NFC-IET News request failed with HTTP ${response.status}`);
    if (!/text\/html/iu.test(response.headers.get('content-type') ?? '')) throw new Error('NFC-IET News returned a non-HTML response');
    const html = await response.text();
    if (html.length > 2_000_000) throw new Error('NFC-IET News response is too large');
    return html;
  };
  const index = await request(NFC_NEWS_URL);
  if (!/class="blog__card\b/iu.test(index) || !/class="blog__thumb--image"/iu.test(index))
    throw new Error('NFC-IET News index layout changed');
  const cards = parseNfcNewsIndex(index);
  const items = await Promise.all(cards.map(async (card) => parseNfcNewsArticle(card, await request(card.url))));
  return items.filter((item): item is NfcPublicNewsItem => item !== null);
}
