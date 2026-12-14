// Background worker: receives media lists from the content script and saves
// them into  <Downloads>/<baseFolder>/<username>/  via the downloads API.

const DEFAULTS = {
  baseFolder: 'Instagram',
  includeDate: true,
};

const HISTORY_LIMIT = 30;

// url -> "Instagram/<user>/<file>" for downloads we started.
const wantedNames = new Map();

// Chrome/Brave/Edge: force our folder path. Without this, Chrome drops the
// folder whenever another extension (download managers, etc.) or a browser
// setting decides the file name.
if (chrome.downloads.onDeterminingFilename) {
  chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
    const name = wantedNames.get(item.url) || wantedNames.get(item.finalUrl);
    if (!name) return; // not ours: leave it to the browser
    wantedNames.delete(item.url);
    wantedNames.delete(item.finalUrl);
    suggest({ filename: name, conflictAction: 'overwrite' });
  });
}

// Check where the browser actually put the file.
async function checkFolder(id, username) {
  if (id == null) return '';
  for (let i = 0; i < 10; i++) {
    const [item] = await chrome.downloads.search({ id });
    const path = item && item.filename;
    if (path) {
      const parts = path.split(/[\\/]/);
      return parts[parts.length - 2] === username
        ? ''
        : 'Your browser saved it without the account folder. Turn off "Ask where to save each file" and any download-manager extension.';
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return '';
}

function sanitize(name, fallback = 'unknown') {
  const clean = String(name || '')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 100);
  return clean || fallback;
}

function formatDate(unixSeconds) {
  if (!unixSeconds) return '';
  const d = new Date(unixSeconds * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

async function handleDownload(payload) {
  const settings = await chrome.storage.sync.get(DEFAULTS);
  const username = sanitize(payload.username);
  const base = String(settings.baseFolder || '')
    .split(/[\\/]+/)
    .map((p) => sanitize(p, ''))
    .filter(Boolean);
  const folder = [...base, username].join('/');

  const date = settings.includeDate ? formatDate(payload.takenAt) : '';
  const stem = [username, date, sanitize(payload.code || payload.mediaId, 'media')]
    .filter(Boolean)
    .join('_');

  const files = payload.files || [];
  if (!files.length) throw new Error('No media found in this post');

  for (const f of files) {
    let host = '';
    try { host = new URL(f.url).hostname; } catch {}
    if (!/(^|\.)(cdninstagram\.com|fbcdn\.net)$/.test(host) || !f.url.startsWith('https://')) {
      throw new Error('Unexpected media URL');
    }
  }

  const ids = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const suffix = files.length > 1 ? `_${i + 1}` : '';
    const ext = sanitize(f.ext, 'jpg').toLowerCase();
    const filename = `${folder}/${stem}${suffix}.${ext}`;
    wantedNames.set(f.url, filename); // enforced in onDeterminingFilename (Chrome)
    ids.push(
      await chrome.downloads.download({
        url: f.url,
        filename,
        conflictAction: 'overwrite', // re-downloading the same post won't create duplicates
        saveAs: false,
      })
    );
  }

  const warning = await checkFolder(ids[0], username);

  const { history = [] } = await chrome.storage.local.get('history');
  history.unshift({
    username,
    code: payload.code || payload.mediaId,
    count: files.length,
    kind: payload.kind,
    at: Date.now(),
  });
  await chrome.storage.local.set({ history: history.slice(0, HISTORY_LIMIT) });

  return { ok: true, count: files.length, folder, warning };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'igdl:download') {
    handleDownload(msg.payload).then(sendResponse, (err) =>
      sendResponse({ ok: false, error: String((err && err.message) || err) })
    );
    return true; // async response
  }
  return false;
});
