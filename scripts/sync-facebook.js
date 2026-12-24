'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

const FEED_URL = process.env.FACEBOOK_RSS_FEED_URL ||
  'https://rss.app/feeds/VqdjR7ZcAGQML3lq.xml';
const OUTPUT_DIR = process.env.SITE_DATA_DIR || '/var/www/sanchuan/data';

function decodeXml(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)))
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&apos;/gi, "'");
}

function tag(xml, name) {
  const m = xml.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '\\s*>', 'i'));
  return m ? decodeXml(m[1]).trim() : '';
}

function attr(xml, name, key) {
  const m = xml.match(new RegExp('<' + name + '\\b([^>]*)>', 'i'));
  if (!m) return '';
  const a = m[1].match(new RegExp('(?:^|\\s)' + key + '\\s*=\\s*"([^"]+)"', 'i'));
  return a ? decodeXml(a[1]).trim() : '';
}

function link(block) {
  const m = block.match(/<link\b([^>]*)>([\s\S]*?)<\/link\s*>|<link\b([^>]*)\/\s*>/i);
  if (!m) return '';
  const attrs = m[1] || m[3] || '';
  const href = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i);
  if (href) return decodeXml(href[1]).trim();
  return decodeXml(m[2] || '').trim();
}

function textOnly(value) {
  return decodeXml(value)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/p\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

function validUrl(value) {
  try { return ['https:', 'http:'].includes(new URL(value).protocol); }
  catch { return false; }
}

function isReelPost(post) {
  try {
    const segments = new URL(post.permalink_url).pathname
      .split('/')
      .filter(Boolean)
      .map((segment) => segment.toLowerCase());
    return segments.includes('reel') || segments.includes('reels') ||
      (segments[0] === 'share' && (segments[1] === 'r' || segments[1] === 'v'));
  } catch {
    return false;
  }
}

function imageFrom(block, content) {
  for (const name of ['media:content', 'media:thumbnail', 'enclosure']) {
    const value = attr(block, name, 'url');
    const type = attr(block, name, 'type');
    if (value && validUrl(value) && (!type || type.startsWith('image/'))) return value;
  }
  for (const html of [content, decodeXml(block)]) {
    const m = html.match(/<img\b[^>]*(?:src|data-src)\s*=\s*["']([^"']+)["']/i);
    if (m && validUrl(m[1])) return m[1];
  }
  return null;
}

function parseFeed(xml) {
  const blocks = [...xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)];
  return blocks.map(m => {
    const b = m[2];
    const content = tag(b, 'content:encoded') || tag(b, 'content') ||
      tag(b, 'description') || tag(b, 'summary');
    const url = link(b) || tag(b, 'guid') || tag(b, 'id');
    const rawDate = tag(b, 'pubDate') || tag(b, 'dc:date') ||
      tag(b, 'published') || tag(b, 'updated') || tag(b, 'date');
    const date = new Date(rawDate);
    return {
      id: tag(b, 'guid') || tag(b, 'id') || url,
      message: textOnly(content || tag(b, 'title')),
      created_time: Number.isNaN(date.getTime()) ? null : date.toISOString(),
      permalink_url: url,
      full_picture: imageFrom(b, content)
    };
  }).filter(p => p.id && p.message && p.created_time &&
    p.permalink_url && validUrl(p.permalink_url) && !isReelPost(p))
    .sort((a, b) => Date.parse(b.created_time) - Date.parse(a.created_time))
    .slice(0, 5);
}

async function main() {
  if (!validUrl(FEED_URL)) throw new Error('RSS Feed URL 格式錯誤');
  const response = await fetch(FEED_URL, {
    headers: {
      Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
      'User-Agent': 'SanchuanWebsiteRSSSync/1.0'
    },
    signal: AbortSignal.timeout(30000),
    cache: 'no-store'
  });
  if (!response.ok) throw new Error('RSS Feed 讀取失敗，HTTP ' + response.status);
  const xml = await response.text();
  if (!/<(?:rss|feed)\b/i.test(xml)) throw new Error('來源沒有回傳有效 RSS / Atom XML');

  const posts = parseFeed(xml);
  if (!posts.length) throw new Error('RSS 沒有可用貼文；保留官網現有資料，不覆蓋空內容');

  const data = {
    page: { id: '907045902486911', name: '三川當舖' },
    updatedAt: new Date().toISOString(),
    posts
  };
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  const file = path.join(OUTPUT_DIR, 'facebook-posts.json');
  const tmp = file + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, file);
  console.log('RSS 同步成功：' + posts.length + ' 篇，圖片 ' +
    posts.filter(p => p.full_picture).length + ' 張');
}

if (require.main === module) {
  main().catch(err => {
    console.error('RSS 同步失敗：' + err.message);
    process.exitCode = 1;
  });
}
