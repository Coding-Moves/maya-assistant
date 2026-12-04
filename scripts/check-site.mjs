import { readFileSync } from 'node:fs';
import { log } from 'node:console';
import { resolve } from 'node:path';
import process from 'node:process';

const root = process.cwd();
const pages = [
  ['site/index.html', 'https://maya.codingmoves.com/'],
  ['site/about/index.html', 'https://maya.codingmoves.com/about/'],
  ['site/privacy/index.html', 'https://maya.codingmoves.com/privacy/'],
  ['site/terms/index.html', 'https://maya.codingmoves.com/terms/'],
];

function attribute(source, selector) {
  return new RegExp(selector, 'i').exec(source)?.[1] ?? null;
}

for (const [file, expectedUrl] of pages) {
  const source = readFileSync(resolve(root, file), 'utf8');
  const title = attribute(source, '<title>([^<]+)</title>');
  const description = attribute(source, '<meta\\s+name="description"\\s+content="([^"]+)"');
  const canonical = attribute(source, '<link\\s+rel="canonical"\\s+href="([^"]+)"');
  const ogUrl = attribute(source, '<meta\\s+property="og:url"\\s+content="([^"]+)"');
  if (!title || !description || canonical !== expectedUrl || ogUrl !== expectedUrl) {
    throw new Error(`${file} is missing consistent title, description, canonical URL, or Open Graph URL`);
  }
  if (source.includes('codingmoves.com/lab/contact/')) {
    throw new Error(`${file} still points at the old Lab contact route`);
  }
}

const home = readFileSync(resolve(root, 'site/index.html'), 'utf8');
if (!home.includes('https://codingmoves.com/services/contact/?topic=university-plugin')) {
  throw new Error('The university-integration call to action does not prefill the Services enquiry topic');
}

const sitemap = readFileSync(resolve(root, 'site/sitemap.xml'), 'utf8');
const robots = readFileSync(resolve(root, 'site/robots.txt'), 'utf8');
for (const [, expectedUrl] of pages) {
  if (!sitemap.includes(expectedUrl)) throw new Error(`Sitemap is missing ${expectedUrl}`);
}
if (!robots.includes('https://maya.codingmoves.com/sitemap.xml')) {
  throw new Error('robots.txt does not point crawlers to the canonical sitemap');
}

log(`Checked ${pages.length} Maya site pages, sitemap, and robots policy.`);
