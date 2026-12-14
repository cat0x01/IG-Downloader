const DEFAULTS = { baseFolder: 'Instagram', includeDate: true };
const $ = (id) => document.getElementById(id);

function updatePreview() {
  const base = $('baseFolder').value.trim() || '(Downloads root)';
  $('preview').textContent = `Files go to: Downloads/${base === '(Downloads root)' ? '' : base + '/'}<username>/`;
}

async function load() {
  const s = await chrome.storage.sync.get(DEFAULTS);
  $('baseFolder').value = s.baseFolder;
  $('includeDate').checked = s.includeDate;
  updatePreview();

  const { history = [] } = await chrome.storage.local.get('history');
  if (history.length) {
    $('history').innerHTML = '';
    for (const h of history) {
      const li = document.createElement('li');
      const a = document.createElement('span');
      const b = document.createElement('span');
      a.textContent = `@${h.username}`;
      b.textContent = `${h.count} file${h.count > 1 ? 's' : ''} · ${new Date(h.at).toLocaleDateString()}`;
      li.append(a, b);
      $('history').appendChild(li);
    }
  }
}

$('baseFolder').addEventListener('input', () => {
  updatePreview();
  chrome.storage.sync.set({ baseFolder: $('baseFolder').value.trim() });
});
$('includeDate').addEventListener('change', () => {
  chrome.storage.sync.set({ includeDate: $('includeDate').checked });
});

$('dlCurrent').addEventListener('click', async () => {
  const status = $('status');
  status.className = '';
  status.textContent = 'Working…';
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !/^https:\/\/www\.instagram\.com\//.test(tab.url || '')) {
      throw new Error('Open instagram.com in this tab first');
    }
    const res = await chrome.tabs.sendMessage(tab.id, { type: 'igdl:downloadCurrent' });
    if (!res || !res.ok) throw new Error((res && res.error) || 'Download failed');
    status.className = res.warning ? 'err' : 'ok';
    status.textContent = res.warning || `Saved ${res.count} file(s) → Downloads/${res.folder}/`;
    load();
  } catch (e) {
    status.className = 'err';
    status.textContent = e.message.includes('Receiving end')
      ? 'Reload the Instagram tab and try again'
      : e.message;
  }
});

load();
