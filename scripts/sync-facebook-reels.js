'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const FEED_URL = process.env.FACEBOOK_RSS_FEED_URL ||
  'https://rss.app/feeds/VqdjR7ZcAGQML3lq.xml';
const OUTPUT_DIR = process.env.SITE_DATA_DIR || path.join(process.cwd(), 'data');

const IGNORED_REEL_PATH_SUFFIXES = [
  // This RSS URL duplicates a Reel already curated manually on the website.
  '/reel/1726699715526953'
];

function isIgnoredDuplicate(item) {
  const permalink = String(item && item.permalink_url || '')
    .toLowerCase()
    .replace(/\/+$/, '');
  return IGNORED_REEL_PATH_SUFFIXES.some((suffix) => permalink.endsWith(suffix));
}

const MAX_REELS = 4;
const CURATED_REEL_PATHS = new Set([
  '/share/v/1chhk6nnvr',
  '/share/r/1cwr2qwosy',
  '/share/r/1ncb43su2v',
  '/share/r/1expcwvhjk'
]);

function isCuratedReel(item) {
  try {
    const path = new URL(item.permalink_url).pathname.toLowerCase().replace(/\/+$/, '');
    return CURATED_REEL_PATHS.has(path);
  } catch {
    return false;
  }
}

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

function getLink(block) {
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

function isReelUrl(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (!(host === 'facebook.com' || host.endsWith('.facebook.com') || host === 'fb.watch')) {
      return false;
    }
    const segments = url.pathname.split('/').filter(Boolean).map((part) => part.toLowerCase());
    return segments.includes('reel') || segments.includes('reels') ||
      (segments[0] === 'share' && (segments[1] === 'r' || segments[1] === 'v'));
  } catch {
    return false;
  }
}

function imageFrom(block, content) {
  for (const name of ['media:content', 'media:thumbnail', 'enclosure', 'itunes:image']) {
    const value = attr(block, name, 'url') || attr(block, name, 'href');
    const type = attr(block, name, 'type');
    if (value && validUrl(value) && (!type || type.startsWith('image/'))) return value;
  }
  for (const html of [content, decodeXml(block)]) {
    const m = html.match(/<img\b[^>]*(?:src|data-src)\s*=\s*["']([^"']+)["']/i);
    if (m && validUrl(m[1])) return m[1];
  }
  return null;
}

function parseReels(xml) {
  const blocks = [...xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)];
  return blocks.map((match) => {
    const block = match[2];
    const content = tag(block, 'content:encoded') || tag(block, 'content') ||
      tag(block, 'description') || tag(block, 'summary');
    const permalink = getLink(block) || tag(block, 'guid') || tag(block, 'id');
    const rawDate = tag(block, 'pubDate') || tag(block, 'dc:date') ||
      tag(block, 'published') || tag(block, 'updated') || tag(block, 'date');
    const parsedDate = rawDate ? new Date(rawDate) : null;
    const message = textOnly(content || tag(block, 'title')) || '三川當舖 Facebook Reels';

    return {
      id: tag(block, 'guid') || tag(block, 'id') || permalink,
      message,
      created_time: parsedDate && !Number.isNaN(parsedDate.getTime())
        ? parsedDate.toISOString()
        : null,
      permalink_url: permalink,
      full_picture: imageFrom(block, content)
    };
  }).filter((item) => item.id && item.permalink_url &&
    validUrl(item.permalink_url) && isReelUrl(item.permalink_url));
}

function mergeReels(existing, incoming) {
  const byUrl = new Map();

  function add(item) {
    if (!item || !validUrl(item.permalink_url) || isIgnoredDuplicate(item)) return;
    const key = item.permalink_url;
    const previous = byUrl.get(key) || {};
    byUrl.set(key, {
      ...previous,
      ...item,
      full_picture: isCuratedReel(item)
        ? (previous.full_picture || item.full_picture || null)
        : (item.full_picture || previous.full_picture || null)
    });
  }

  (Array.isArray(existing) ? existing : []).forEach(add);
  (Array.isArray(incoming) ? incoming : []).forEach(add);

  const merged = [...byUrl.values()];
  const curated = merged.filter(isCuratedReel);
  const automatic = merged
    .filter((item) => !isCuratedReel(item))
    .sort((a, b) => {
      const aTime = a.created_time ? Date.parse(a.created_time) : Number.NEGATIVE_INFINITY;
      const bTime = b.created_time ? Date.parse(b.created_time) : Number.NEGATIVE_INFINITY;
      return bTime - aTime;
    });

  // Keep hand-selected Reels in their existing left-to-right order.
  // RSS items fill any remaining slots without displacing the curated set.
  return [...curated, ...automatic].slice(0, MAX_REELS);
}


function decodeHtmlAttribute(value) {
  return String(value || '')
    .replace(/&amp;/gi, '&')
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)))
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

async function fetchFacebookOgImage(permalink) {
  if (!validUrl(permalink)) return null;

  try {
    const response = await fetch(permalink, {
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'User-Agent': 'Mozilla/5.0 (compatible; SanchuanReelsPreview/1.0)'
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
      cache: 'no-store'
    });

    if (!response.ok) return null;
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('text/html')) return null;

    const html = await response.text();
    const tags = html.match(/<meta\\b[^>]*>/gi) || [];

    for (const meta of tags) {
      const property = meta.match(/\\b(?:property|name)\\s*=\\s*["'](?:og:image|og:image:url|twitter:image)["']/i);
      if (!property) continue;

      const content = meta.match(/\\bcontent\\s*=\\s*["']([^"']+)["']/i);
      if (!content) continue;

      const imageUrl = decodeHtmlAttribute(content[1]);
      if (!validUrl(imageUrl)) continue;

      try {
        const host = new URL(imageUrl).hostname.toLowerCase();
        if (host === 'facebook.com' || host.endsWith('.facebook.com') ||
            host === 'fbcdn.net' || host.endsWith('.fbcdn.net')) {
          return imageUrl;
        }
      } catch {
        // Ignore malformed metadata URLs.
      }
    }
  } catch (error) {
    console.log('Facebook 封面讀取未成功：' + permalink + '（' + error.message + '）');
  }

  return null;
}

async function hydrateMissingReelImages(reels) {
  for (const reel of reels) {
    if (reel.full_picture || !isCuratedReel(reel)) continue;
    const image = await fetchFacebookOgImage(reel.permalink_url);
    if (image) {
      reel.full_picture = image;
      console.log('已取得 Reels 封面：' + reel.permalink_url);
    } else {
      console.log('Facebook 未提供可讀取的公開封面：' + reel.permalink_url);
    }
  }
  return reels;
}

async function main() {
  if (!validUrl(FEED_URL)) throw new Error('RSS Feed URL 格式錯誤');

  const response = await fetch(FEED_URL, {
    headers: {
      Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
      'User-Agent': 'SanchuanWebsiteReelsSync/1.0'
    },
    signal: AbortSignal.timeout(30000),
    cache: 'no-store'
  });

  if (!response.ok) throw new Error('RSS Feed 讀取失敗，HTTP ' + response.status);
  const xml = await response.text();
  if (!/<(?:rss|feed)\b/i.test(xml)) {
    throw new Error('來源沒有回傳有效 RSS / Atom XML');
  }

  const freshReels = parseReels(xml);
  console.log('RSS Reels diagnostics: ' + JSON.stringify(freshReels.map((item) => ({
    id: item.id,
    permalink_url: item.permalink_url,
    hasThumbnail: Boolean(item.full_picture),
    thumbnailUrl: item.full_picture
  }))));
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  const file = path.join(OUTPUT_DIR, 'reels.json');

  let previous = { reels: [] };
  try {
    previous = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const reels = mergeReels(previous.reels, freshReels);
  await hydrateMissingReelImages(reels);
  if (!reels.length) {
    throw new Error('RSS 尚未提供可辨識的 Reels；保留官網既有資料');
  }

  const data = {
    page: { id: '907045902486911', name: '三川當舖' },
    updatedAt: new Date().toISOString(),
    source: 'RSS.app',
    reels
  };

  const temporaryFile = file + '.tmp';
  await fs.writeFile(temporaryFile, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await fs.rename(temporaryFile, file);

  console.log('Reels 同步檢查完成：本次找到 ' + freshReels.length +
    ' 支，官網保留最新 ' + reels.length + ' 支');
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Reels 同步失敗：' + error.message);
    process.exitCode = 1;
  });
}

module.exports = { isReelUrl, parseReels, mergeReels };
