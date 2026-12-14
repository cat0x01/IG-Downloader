// Content script: injects a download button on every post / reel / video / image
// on instagram.com. Media URLs come from the data Instagram itself loads
// (captured by inject.js); GraphQL / API / page HTML are used as fallbacks.

(() => {
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const CODE_RE = /\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{5,})/;
  const STORY_RE = /^\/stories\/([^/]+)\/(\d+)/;
  const MIN_SIZE = 180; // ignore avatars, icons, tiny thumbnails

  const ICONS = {
    idle: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M5 21h14"/></svg>',
    busy: '<svg viewBox="0 0 24 24" width="20" height="20" class="igdl-spin" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M12 3a9 9 0 1 0 9 9"/></svg>',
    done: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>',
    error: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  };

  // ---------- ID helpers ----------

  function shortcodeToId(code) {
    // Private-account shortcodes are longer; the media id is encoded in the first 11 chars.
    let id = 0n;
    for (const ch of code.slice(0, 11)) {
      const v = ALPHABET.indexOf(ch);
      if (v < 0) throw new Error(`Bad shortcode: ${code}`);
      id = id * 64n + BigInt(v);
    }
    return id.toString();
  }

  function codeFromHref(href) {
    if (!href) return null;
    try {
      const m = new URL(href, location.origin).pathname.match(CODE_RE);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  }

  function storyFromLocation() {
    const m = location.pathname.match(STORY_RE);
    return m && m[1] !== 'highlights' ? { mediaId: m[2] } : null;
  }

  // Work out which post a given <video>/<img> belongs to.
  function resolveTarget(media) {
    const story = storyFromLocation();
    if (story) return story;

    // Grid tiles (profile, explore, "more posts") are links to the post.
    const link = media && media.closest('a[href]');
    const linkCode = link && codeFromHref(link.getAttribute('href'));
    if (linkCode) return { code: linkCode, expectVideo: /\/reels?\//.test(link.getAttribute('href')) };

    // Feed posts / post modal: the <article> contains the timestamp link.
    const article = media && media.closest('article');
    if (article) {
      for (const t of article.querySelectorAll('a[href] time')) {
        const c = codeFromHref(t.closest('a').getAttribute('href'));
        if (c) return { code: c };
      }
      for (const a of article.querySelectorAll('a[href]')) {
        const c = codeFromHref(a.getAttribute('href'));
        if (c) return { code: c };
      }
    }

    // Post page, reel page, reels feed: the URL tracks the visible item.
    const locCode = codeFromHref(location.href);
    if (locCode) return { code: locCode, expectVideo: /^\/reels?\//.test(location.pathname) };

    // Last resort: climb until exactly one post link is in scope.
    let el = media && media.parentElement;
    for (let i = 0; el && i < 15; i++, el = el.parentElement) {
      const codes = new Set();
      for (const a of el.querySelectorAll('a[href]')) {
        const c = codeFromHref(a.getAttribute('href'));
        if (c) codes.add(c);
      }
      if (codes.size === 1) return { code: [...codes][0] };
      if (codes.size > 1) break;
    }
    return null;
  }

  // ---------- Media cache (filled from Instagram's own responses) ----------

  // Does this item really contain the video file(s), not just the cover?
  function needsVideo(n) {
    return n.media_type === 2 || n.is_video === true || n.product_type === 'clips' || n.product_type === 'igtv';
  }
  function hasVideo(n) {
    return !!((n.video_versions && n.video_versions.length) || n.video_url);
  }
  function isComplete(item, expectVideo) {
    if (!item) return false;
    const kids =
      item.carousel_media && item.carousel_media.length ? item.carousel_media
      : item.edge_sidecar_to_children && item.edge_sidecar_to_children.edges && item.edge_sidecar_to_children.edges.length
        ? item.edge_sidecar_to_children.edges.map((e) => e.node) : null;
    if (kids) return kids.every((k) => !needsVideo(k) || hasVideo(k));
    if (item.media_type === 8 || item.product_type === 'carousel_container') return false; // slides missing
    if ((needsVideo(item) || expectVideo) && !hasVideo(item)) return false;
    return true;
  }

  const cacheByCode = new Map();
  const cacheByPk = new Map();

  function remember(item) {
    if (!item) return;
    const code = item.code || item.shortcode;
    const hasFiles =
      (item.video_versions && item.video_versions.length) ||
      (item.image_versions2 && item.image_versions2.candidates && item.image_versions2.candidates.length) ||
      (item.carousel_media && item.carousel_media.length) ||
      item.display_url || item.video_url;
    if (!hasFiles) return;
    // Never replace full data (with the video) by grid data (cover only).
    const prev = (code && cacheByCode.get(code)) || (item.pk && cacheByPk.get(String(item.pk)));
    if (prev && isComplete(prev) && !isComplete(item)) return;
    if (code) cacheByCode.set(code, item);
    if (item.pk) cacheByPk.set(String(item.pk), item);
    if (cacheByCode.size > 3000) cacheByCode.delete(cacheByCode.keys().next().value);
    if (cacheByPk.size > 3000) cacheByPk.delete(cacheByPk.keys().next().value);
  }

  // Messages from inject.js (page world).
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || !e.data || !e.data.__igdl_media__) return;
    for (const it of e.data.items || []) remember(it);
  });

  // Same media walker as inject.js, used for JSON embedded in the HTML.
  function isMedia(o) {
    return (
      o && typeof o === 'object' &&
      (typeof o.code === 'string' || typeof o.shortcode === 'string' || o.pk != null) &&
      (o.video_versions || o.image_versions2 || o.carousel_media || o.display_url || o.video_url) &&
      (o.user || o.owner)
    );
  }
  function walk(obj, out, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 40) return;
    if (Array.isArray(obj)) { for (const v of obj) walk(v, out, depth + 1); return; }
    if (isMedia(obj)) out.push(obj);
    for (const k in obj) if (obj[k] && typeof obj[k] === 'object') walk(obj[k], out, depth + 1);
  }
  function harvestScripts(root) {
    const found = [];
    for (const s of root.querySelectorAll('script[type="application/json"]')) {
      if (s.dataset && s.dataset.igdl) continue;
      if (s.dataset) s.dataset.igdl = '1';
      const t = s.textContent;
      if (!t || (t.indexOf('video_versions') < 0 && t.indexOf('image_versions2') < 0 && t.indexOf('display_url') < 0)) continue;
      try { walk(JSON.parse(t), found); } catch {}
    }
    found.forEach(remember);
    return found;
  }

  // ---------- Lookups done from the page itself (see inject.js) ----------

  let reqSeq = 0;
  const pending = new Map();

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || !d.__igdl_res__ || e.origin !== location.origin) return;
    const p = pending.get(d.id);
    if (!p) return;
    pending.delete(d.id);
    d.ok ? p.resolve(d.item) : p.reject(new Error(d.error));
  });

  function pageRequest(fields) {
    return new Promise((resolve, reject) => {
      const id = `igdl${Date.now()}_${++reqSeq}`;
      pending.set(id, { resolve, reject });
      window.postMessage(Object.assign({ __igdl_req__: true, id }, fields), location.origin);
      setTimeout(() => {
        if (pending.delete(id)) reject(new Error('page lookup timed out (reload the tab)'));
      }, 20000);
    });
  }

  async function viaHtml(code) {
    const res = await fetch(`https://www.instagram.com/p/${code}/`, { credentials: 'include' });
    if (!res.ok) throw new Error(`page ${res.status}`);
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    const found = harvestScripts(doc);
    const hit = found.find((m) => (m.code || m.shortcode) === code && isComplete(m));
    if (!hit) throw new Error('page: no media data');
    return hit;
  }

  function fromCache(target) {
    const hit = (target.code && cacheByCode.get(target.code)) || (target.mediaId && cacheByPk.get(target.mediaId));
    if (!hit) return null;
    if (needsVideo(hit) || hit.media_type === 8) target.expectVideoOrSlides = true;
    if (needsVideo(hit)) target.expectVideo = true;
    return isComplete(hit, target.expectVideo) ? hit : null; // cover-only grid data: fetch the full post
  }

  async function getItem(target) {
    if (target.code && !target.mediaId) {
      try { target.mediaId = shortcodeToId(target.code); } catch {}
    }
    let hit = fromCache(target);
    if (hit) return hit;
    harvestScripts(document);
    hit = fromCache(target);
    if (hit) return hit;

    const errors = [];
    try {
      return await pageRequest({ code: target.code, mediaId: target.mediaId, expectVideo: !!target.expectVideo });
    } catch (e) {
      errors.push(e.message);
    }
    if (target.code) {
      try { return await viaHtml(target.code); } catch (e) { errors.push(e.message); }
    }
    console.warn('[IG Downloader] lookup failed', target, errors, { cached: cacheByCode.size });
    throw new Error(`Could not get media for ${target.code || target.mediaId} (${errors.join(', ')})`);
  }

  function extFromUrl(url, fallback) {
    try {
      const m = new URL(url).pathname.match(/\.([a-z0-9]{2,5})$/i);
      return m ? m[1].toLowerCase() : fallback;
    } catch {
      return fallback;
    }
  }

  function bestImage(node) {
    const cands = (node.image_versions2 && node.image_versions2.candidates) || [];
    const best = cands.slice().sort((a, b) => b.width * b.height - a.width * a.height)[0];
    if (best) return best.url;
    const res = (node.display_resources || []).slice().sort((a, b) => b.config_width - a.config_width)[0];
    return (res && res.src) || node.display_url;
  }

  function nodeFile(n) {
    if (n.video_versions && n.video_versions.length) {
      const v = n.video_versions.slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0];
      return { url: v.url, ext: extFromUrl(v.url, 'mp4') };
    }
    if (n.video_url) return { url: n.video_url, ext: extFromUrl(n.video_url, 'mp4') };
    const img = bestImage(n);
    return img ? { url: img, ext: extFromUrl(img, 'jpg') } : null;
  }

  // Works for both the v1 API format and the GraphQL format.
  function itemToPayload(item) {
    let nodes = [item];
    if (item.carousel_media && item.carousel_media.length) nodes = item.carousel_media;
    else if (item.edge_sidecar_to_children && item.edge_sidecar_to_children.edges && item.edge_sidecar_to_children.edges.length) {
      nodes = item.edge_sidecar_to_children.edges.map((e) => e.node);
    }
    const files = nodes.map(nodeFile).filter(Boolean);
    const isVideo = item.media_type === 2 || item.is_video || !!(item.video_versions && item.video_versions.length);
    return {
      username: (item.user && item.user.username) || (item.owner && item.owner.username) || 'unknown',
      code: item.code || item.shortcode,
      mediaId: item.pk,
      takenAt: item.taken_at || item.taken_at_timestamp,
      kind: item.product_type || (nodes.length > 1 ? 'carousel' : isVideo ? 'video' : 'image'),
      files,
    };
  }

  // DOM fallback for plain images if everything else fails.
  function imageFallbackPayload(media, target) {
    if (!media || media.tagName !== 'IMG') return null;
    let url = media.currentSrc || media.src;
    if (media.srcset) {
      const best = media.srcset
        .split(',')
        .map((s) => s.trim().split(/\s+/))
        .map(([u, w]) => ({ u, w: parseInt(w, 10) || 0 }))
        .sort((a, b) => b.w - a.w)[0];
      if (best) url = best.u;
    }
    if (!url || url.startsWith('blob:')) return null;
    const userFromPath = location.pathname.split('/').filter(Boolean)[0];
    return {
      username: userFromPath && !['p', 'reel', 'reels', 'explore', 'stories'].includes(userFromPath) ? userFromPath : 'unknown',
      code: (target && target.code) || String(Date.now()),
      files: [{ url, ext: extFromUrl(url, 'jpg') }],
      kind: 'image',
    };
  }

  async function downloadFor(media) {
    const target = resolveTarget(media);
    if (!target) throw new Error("Couldn't identify this post");
    let payload;
    try {
      payload = itemToPayload(await getItem(target));
      if (!payload.files.length) throw new Error('No files in post data');
    } catch (err) {
      payload = target.expectVideo || target.expectVideoOrSlides ? null : imageFallbackPayload(media, target);
      if (!payload) throw err;
    }
    const res = await chrome.runtime.sendMessage({ type: 'igdl:download', payload });
    if (!res || !res.ok) throw new Error((res && res.error) || 'Download failed');
    return res;
  }

  // ---------- UI ----------

  function setState(btn, state, title) {
    btn.dataset.state = state;
    btn.innerHTML = ICONS[state];
    btn.title = title || 'Download';
    clearTimeout(btn._resetTimer);
    if (state === 'done' || state === 'error') {
      btn._resetTimer = setTimeout(() => setState(btn, 'idle', 'Download'), state === 'error' ? 5000 : 3000);
    }
  }

  function toast(text, isError) {
    let box = document.getElementById('igdl-toast');
    if (!box) {
      box = document.createElement('div');
      box.id = 'igdl-toast';
      document.body.appendChild(box);
    }
    box.textContent = text;
    box.className = isError ? 'igdl-show igdl-err' : 'igdl-show';
    clearTimeout(box._t);
    box._t = setTimeout(() => (box.className = ''), 3500);
  }

  const swallow = (e) => {
    e.stopPropagation();
    e.stopImmediatePropagation();
  };

  function makeButton(getMedia) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'igdl-btn';
    setState(btn, 'idle');
    // Stop Instagram from treating clicks as play/pause, double-tap like, or link navigation.
    for (const ev of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'dblclick']) {
      btn.addEventListener(ev, swallow, true);
    }
    btn.addEventListener(
      'click',
      async (e) => {
        e.preventDefault();
        swallow(e);
        if (btn.dataset.state === 'busy') return;
        setState(btn, 'busy', 'Downloading…');
        try {
          const res = await downloadFor(getMedia());
          setState(btn, 'done', `Saved ${res.count} file(s)`);
          if (res.warning) toast(res.warning, true);
          else toast(`Saved ${res.count} file(s) → Downloads/${res.folder}/`);
        } catch (err) {
          setState(btn, 'error', err.message);
          toast(`Download failed: ${err.message}`, true);
        }
      },
      true
    );
    return btn;
  }

  // Find the box that visually frames the media (walks through carousel lists).
  function findFrame(media) {
    const mr = media.getBoundingClientRect();
    let el = media.parentElement;
    while (el && el.parentElement && el.parentElement !== document.body) {
      const p = el.parentElement;
      if (p.tagName === 'UL' || p.tagName === 'LI') {
        el = p;
        continue;
      }
      const r = p.getBoundingClientRect();
      if (r.width <= mr.width + 4 && r.height <= mr.height + 4) {
        el = p;
        continue;
      }
      break;
    }
    return el;
  }

  function attach(media) {
    if (media.closest('a[data-igdl-tile]')) {
      media.dataset.igdl = '1';
      return;
    }
    const r = media.getBoundingClientRect();
    if (r.width < MIN_SIZE || r.height < MIN_SIZE) return; // not laid out yet / too small; retry later
    media.dataset.igdl = '1';

    const frame = findFrame(media);
    if (!frame || frame.querySelector(':scope > .igdl-btn')) return;
    if (getComputedStyle(frame).position === 'static') frame.style.position = 'relative';

    // Use the media currently visible in this frame (carousel slides change).
    const getMedia = () => {
      const fr = frame.getBoundingClientRect();
      const all = frame.querySelectorAll('video, img');
      for (const m of all) {
        const mr = m.getBoundingClientRect();
        if (mr.width >= MIN_SIZE && Math.abs(mr.left - fr.left) < 20) return m;
      }
      return media;
    };
    frame.appendChild(makeButton(getMedia));
  }

  // ---------- Grid thumbnails (profile, reels tab, explore) ----------

  function attachTiles() {
    for (const a of document.querySelectorAll('a[href]:not([data-igdl-tile])')) {
      const code = codeFromHref(a.getAttribute('href'));
      if (!code) continue;
      const r = a.getBoundingClientRect();
      if (r.width < 90 || r.height < 90) continue; // not a thumbnail (or not laid out yet)
      // Thumbnails contain an image or a background-image div; skip text links.
      if (!a.querySelector('img, video, div[style*="background-image"]')) continue;
      if (a.closest('article')) continue; // links inside a post (handled by the post's own button)
      a.dataset.igdlTile = '1';
      for (const m of a.querySelectorAll('img, video')) m.dataset.igdl = '1'; // avoid a second button
      if (getComputedStyle(a).position === 'static') a.style.position = 'relative';
      const btn = makeButton(() => a.querySelector('img, video') || a);
      btn.classList.add('igdl-tile-btn');
      a.appendChild(btn);
    }
  }

  // ---------- "Download all" on account pages ----------

  const RESERVED = new Set(['p', 'reel', 'reels', 'tv', 'explore', 'stories', 'direct', 'accounts', 'about',
    'legal', 'developer', 'web', 'challenge', 'emails', 'session', 'privacy', 'api', 'graphql', 'oauth',
    'locations', 'topics', 'nametag', 'archive', 'saved', 'your_activity', 'notifications', 'threads']);

  function profileUsername() {
    const seg = location.pathname.split('/').filter(Boolean);
    if (!seg.length || seg.length > 2) return null;
    if (RESERVED.has(seg[0].toLowerCase()) || !/^[A-Za-z0-9._]{1,30}$/.test(seg[0])) return null;
    if (seg[1] && !['reels', 'tagged', 'posts'].includes(seg[1])) return null;
    return seg[0];
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let bulk = null; // { user, stop, done, total }

  async function sendItem(item) {
    if (!isComplete(item)) item = await getItem({ code: item.code || item.shortcode, mediaId: item.pk });
    const payload = itemToPayload(item);
    if (!payload.files.length) return;
    const res = await chrome.runtime.sendMessage({ type: 'igdl:download', payload });
    if (!res || !res.ok) throw new Error((res && res.error) || 'Download failed');
  }

  // Preferred: page through the account with Instagram's API.
  async function bulkViaApi(job, update) {
    let maxId = null;
    do {
      const page = await pageRequest({ kind: 'userFeed', username: job.user, maxId });
      for (const item of page.items) {
        if (job.stop) return;
        await sendItem(item);
        job.done++;
        update();
        await sleep(600);
      }
      maxId = page.more ? page.nextMaxId : null;
      if (maxId) await sleep(1500);
    } while (maxId && !job.stop);
  }

  // Fallback: scroll the grid, collect every post link, download each one.
  async function bulkViaScroll(job, update) {
    const seen = new Set();
    let idle = 0;
    job.phase = 'Scanning';
    while (idle < 4 && !job.stop) {
      const before = seen.size;
      for (const a of document.querySelectorAll('main a[href]')) {
        const c = codeFromHref(a.getAttribute('href'));
        if (c) seen.add(c);
      }
      job.total = seen.size;
      update();
      idle = seen.size === before ? idle + 1 : 0;
      window.scrollTo(0, document.documentElement.scrollHeight);
      await sleep(1500);
    }
    job.phase = '';
    for (const code of seen) {
      if (job.stop) return;
      try {
        await sendItem(await getItem({ code }));
      } catch (e) {
        job.failed++;
        console.warn('[IG Downloader] skipped', code, e.message);
      }
      job.done++;
      update();
      await sleep(800);
    }
  }

  async function downloadAll(user, pill) {
    if (bulk) {
      bulk.stop = true;
      return;
    }
    if (!confirm(`Download ALL posts from @${user} into Downloads/…/${user}/?`)) return;
    const job = (bulk = { user, stop: false, done: 0, total: 0, failed: 0, phase: '' });
    const update = () => {
      pill.classList.add('igdl-running');
      pill.textContent = job.phase
        ? `${job.phase}… ${job.total} found · click to stop`
        : `⬇ ${job.done}${job.total ? '/' + job.total : ''} saved · click to stop`;
    };
    update();
    try {
      try {
        await bulkViaApi(job, update);
      } catch (e) {
        if (job.stop) throw e;
        console.warn('[IG Downloader] API listing failed, scrolling instead:', e.message);
        await bulkViaScroll(job, update);
      }
      toast(job.stop ? `Stopped: ${job.done} posts saved from @${user}` :
        `Done: ${job.done} posts from @${user}${job.failed ? ` (${job.failed} failed)` : ''}`);
    } catch (e) {
      toast(`Download all failed: ${e.message}`, true);
    } finally {
      bulk = null;
      pill.classList.remove('igdl-running');
      updateProfilePill(true);
    }
  }

  function updateProfilePill(force) {
    let pill = document.getElementById('igdl-all');
    const user = profileUsername();
    if (!user) {
      if (pill && !bulk) pill.remove();
      return;
    }
    if (!pill) {
      pill = document.createElement('button');
      pill.id = 'igdl-all';
      pill.type = 'button';
      pill.addEventListener('click', () => downloadAll(pill.dataset.user, pill));
      document.body.appendChild(pill);
    }
    if (!bulk && (force || pill.dataset.user !== user)) {
      pill.dataset.user = user;
      pill.textContent = `⬇ Download all @${user}`;
    }
  }

  function scan() {
    if (!document.body) return;
    attachTiles();
    for (const m of document.querySelectorAll('video:not([data-igdl]), img:not([data-igdl])')) {
      attach(m);
    }
    updateProfilePill();
  }

  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      scan();
    }, 400);
  }

  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  scan();
  setInterval(() => console.debug("[IG Downloader] cached posts:", cacheByCode.size), 30000);

  // Popup "Download current" button.
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === 'igdl:downloadCurrent') {
      const run = async () => {
        if (!storyFromLocation() && !codeFromHref(location.href)) {
          throw new Error('Open a post, reel or story first');
        }
        return downloadFor(null); // resolves from the page URL
      };
      run().then(
        (r) => sendResponse(r),
        (e) => sendResponse({ ok: false, error: e.message })
      );
      return true;
    }
    return false;
  });
})();
