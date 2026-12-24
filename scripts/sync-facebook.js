'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const PAGE_ID = (process.env.FB_PAGE_ID || '').trim();
const ACCESS_TOKEN = (process.env.FB_PAGE_ACCESS_TOKEN || '').trim();
const API_VERSION = (process.env.GRAPH_API_VERSION || 'v27.0').trim();
const OUTPUT_DIR =
  process.env.SITE_DATA_DIR || '/var/www/sanchuan/data';

async function main() {
  if (!/^\d+$/.test(PAGE_ID)) {
    throw new Error('FB_PAGE_ID 未設定或格式錯誤');
  }

  if (!ACCESS_TOKEN) {
    throw new Error('FB_PAGE_ACCESS_TOKEN 未設定');
  }

  if (!/^v\d+\.\d+$/.test(API_VERSION)) {
    throw new Error('GRAPH_API_VERSION 格式錯誤');
  }

  const url = new URL(
    `https://graph.facebook.com/${API_VERSION}/${PAGE_ID}/posts`
  );

  url.searchParams.set(
    'fields',
    'id,message,created_time,permalink_url,full_picture'
  );
  url.searchParams.set('limit', '10');

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${ACCESS_TOKEN}`,
      Accept: 'application/json'
    },
    signal: AbortSignal.timeout(20000)
  });

  let result;

  try {
    result = await response.json();
  } catch {
    throw new Error(`Meta API 回傳非預期資料，HTTP ${response.status}`);
  }

  if (!response.ok || result.error) {
    const apiError = result.error || {};
    const message = apiError.message || `HTTP ${response.status}`;
    const code = apiError.code ? `，錯誤碼 ${apiError.code}` : '';

    throw new Error(`Meta API 讀取失敗：${message}${code}`);
  }

  const posts = (Array.isArray(result.data) ? result.data : [])
    .map((post) => ({
      id: typeof post.id === 'string' ? post.id : '',
      message: typeof post.message === 'string' ? post.message : '',
      created_time:
        typeof post.created_time === 'string'
          ? post.created_time
          : null,
      permalink_url:
        typeof post.permalink_url === 'string'
          ? post.permalink_url
          : null,
      full_picture:
        typeof post.full_picture === 'string'
          ? post.full_picture
          : null
    }))
    .filter((post) => post.id && post.created_time && post.permalink_url)
    .sort((a, b) => Date.parse(b.created_time) - Date.parse(a.created_time))
    .slice(0, 5);

  // Keep the existing site feed intact if Meta returns no usable posts.
  if (posts.length === 0) {
    throw new Error('Meta API 沒有回傳可用貼文；為避免清空官網最新動態，本次不更新資料檔');
  }

  const data = {
    page: {
      id: PAGE_ID,
      name: '三川當舖'
    },
    updatedAt: new Date().toISOString(),
    posts
  };

  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  const outputFile = path.join(
    OUTPUT_DIR,
    'facebook-posts.json'
  );
  const tempFile = `${outputFile}.tmp`;

  await fs.writeFile(
    tempFile,
    JSON.stringify(data, null, 2) + '\n',
    { encoding: 'utf8', mode: 0o640 }
  );

  await fs.rename(tempFile, outputFile);

  console.log(
    `同步成功：取得 ${posts.length} 篇貼文；更新時間 ${data.updatedAt}`
  );
}

main().catch((error) => {
  console.error(`同步失敗：${error.message}`);
  process.exitCode = 1;
});
