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

  const encoded = encodeURIComponent(permalink);
  const endpoints = [
    {
      kind: 'oembed-video',
      url: 'https://www.facebook.com/plugins/video/oembed.json/?url=' + encoded
    },
    {
      kind: 'oembed-post',
      url: 'https://www.facebook.com/plugins/post/oembed.json/?url=' + encoded
    },
    {
      kind: 'microlink',
      url: 'https://api.microlink.io/?url=' + encoded
    },
    {
      kind: 'video-plugin',
      url: 'https://www.facebook.com/plugins/video.php?href=' + encoded + '&show_text=0&width=500'
    },
    { kind: 'permalink', url: permalink },
    {
      kind: 'mobile-permalink',
      url: 'https://m.facebook.com' + new URL(permalink).pathname
    }
  ];

  function acceptImage(value) {
    if (!value || !validUrl(value)) return null;
    if (String(value).endsWith('_nc_')) return null;
    try {
      const host = new URL(value).hostname.toLowerCase();
      if (host === 'fbcdn.net' || host.endsWith('.fbcdn.net') ||
          host === 'fbsbx.com' || host.endsWith('.fbsbx.com') ||
          host === 'facebook.com' || host.endsWith('.facebook.com')) {
        return value;
      }
    } catch {
      return null;
    }
    return null;
  }

  function imageFromMeta(html) {
    const tags = html.match(/<meta\b[^>]*>/gi) || [];
    for (const meta of tags) {
      if (!/\b(?:property|name)\s*=\s*["'](?:og:image(?::url)?|twitter:image)["']/i.test(meta)) continue;
      const match = meta.match(/\bcontent\s*=\s*["']([^"']+)["']/i);
      if (!match) continue;
      const image = acceptImage(decodeHtmlAttribute(match[1]));
      if (image) return image;
    }

    const patterns = [
      /"(?:thumbnail_url|thumbnailUrl|og:image|image)"\s*:\s*"((?:https?:)?\\?\/\\?\/[^"]+)"/gi,
      /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi
    ];
    for (const pattern of patterns) {
      let match;
      while ((match = pattern.exec(html))) {
        const raw = match[1]
          .replace(/\\u0026/gi, '&')
          .replace(/\\u003d/gi, '=')
          .replace(/\\\//g, '/');
        const image = acceptImage(decodeHtmlAttribute(raw));
        if (image) return image;
      }
    }
    return null;
  }

  for (const endpoint of endpoints) {
    try {
      const response = await fetch(endpoint.url, {
        headers: {
          Accept: 'application/json,text/html,application/xhtml+xml',
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(15000),
        cache: 'no-store'
      });

      if (!response.ok) {
        console.log('Facebook 封面來源 ' + endpoint.kind + ' 回應 HTTP ' + response.status);
        continue;
      }

      const body = await response.text();
      const rawCandidates = (body.match(/https?[^"'\\s<>]*(?:fbcdn|scontent|lookaside|external)[^"'\\s<>]*/gi) || [])
        .map((value) => value.replaceAll('\\\\/', '/').replaceAll('\\\\u0026', '&').replaceAll('\\\\u003d', '='))
        .slice(0, 8);
      if (rawCandidates.length) {
        for (const candidate of rawCandidates) {
          const normalized = candidate.replaceAll('\\/', '/').replaceAll('\\u0026', '&').replaceAll('\\u003d', '=');
          const candidateImage = acceptImage(normalized);
          if (candidateImage) {
            console.log('從 Facebook ' + endpoint.kind + ' 內容找到圖片網址');
            return candidateImage;
          }
        }
      }
      let image = null;

      try {
        const json = JSON.parse(body);
        const microlinkData = json.data || {};
        const microlinkImage = microlinkData.image;
        const microlinkOpenGraph = microlinkData.openGraph || {};
        const microlinkImages = Array.isArray(microlinkOpenGraph.images)
          ? microlinkOpenGraph.images
          : [];
        image = acceptImage(
          (microlinkImage && (microlinkImage.url || microlinkImage.src || microlinkImage)) ||
          (microlinkImages[0] && (microlinkImages[0].url || microlinkImages[0].src || microlinkImages[0])) ||
          json.thumbnail_url ||
          json.thumbnailUrl ||
          json.picture ||
          (typeof json.image === 'string' ? json.image : null) ||
          null
        );
      } catch {
        image = imageFromMeta(body);
      }

      if (image) {
        console.log('成功從 Facebook ' + endpoint.kind + ' 取得影片封面');
        return image;
      }

      console.log('Facebook 封面來源 ' + endpoint.kind + ' 沒有提供可用 thumbnail');
    } catch (error) {
      console.log('Facebook 封面來源 ' + endpoint.kind + ' 讀取失敗：' + error.message);
    }
  }

  return null;
}

const CURATED_REEL_ASSETS = [
  { suffix: '/share/v/1chhk6nnvr', asset: '/assets/reels/reel-01.jpg' },
  { suffix: '/share/r/1cwr2qwosy', asset: '/assets/reels/reel-02.jpg' },
  { suffix: '/share/r/1ncb43su2v', asset: '/assets/reels/reel-03.avif' },
  { suffix: '/share/r/1expcwvhjk', asset: '/assets/reels/reel-04.avif' }
];

async function persistCuratedReelCovers(reels) {
  const siteRoot = path.resolve(OUTPUT_DIR, '..');
  const assetDirectory = path.join(siteRoot, 'assets', 'reels');
  await fs.mkdir(assetDirectory, { recursive: true });

  for (const reel of reels) {
    let pathname = '';
    try {
      pathname = new URL(reel.permalink_url).pathname.toLowerCase().replace(/\/+$/, '');
    } catch {
      continue;
    }

    const curated = CURATED_REEL_ASSETS.find((entry) => entry.suffix === pathname);
    if (!curated) continue;

    const destination = path.join(siteRoot, curated.asset.replace(/^\//, ''));
    try {
      await fs.access(destination);
      reel.full_picture = curated.asset;
      continue;
    } catch {
      // Only the newly supplied fourth Reel needs a local copy.
    }

    let sourceImage = reel.full_picture;
    if (!validUrl(sourceImage)) {
      sourceImage = await fetchFacebookOgImage(reel.permalink_url);
    }
    if (!validUrl(sourceImage)) {
      console.log('尚無可下載的 Reels 封面：' + reel.permalink_url);
      continue;
    }

    const response = await fetch(sourceImage, {
      headers: {
        Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(30000),
      cache: 'no-store'
    });

    if (!response.ok) {
      throw new Error('下載 Reels 封面失敗，HTTP ' + response.status);
    }

    const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!contentType.startsWith('image/')) {
      throw new Error('Reels 封面回傳的不是圖片：' + contentType);
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length < 5000 || buffer.length > 20 * 1024 * 1024) {
      throw new Error('Reels 封面檔案大小異常：' + buffer.length + ' bytes');
    }

    await fs.writeFile(destination, buffer);
    reel.full_picture = curated.asset;
    console.log('已將 Reels 封面保存至官網素材：' + curated.asset);
  }

  return reels;
}

async function hydrateMissingReelImages(reels) {
  for (const reel of reels) {
    const hasUsableImage = typeof reel.full_picture === 'string' && (
      (/^https:\/\/.+/i.test(reel.full_picture) && !reel.full_picture.endsWith('_nc_')) ||
      /^\/assets\/reels\/reel-0[1-4]\.(?:jpg|jpeg|png|webp|avif)$/i.test(reel.full_picture)
    );
    if (hasUsableImage || !isCuratedReel(reel)) continue;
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
  await persistCuratedReelCovers(reels);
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
