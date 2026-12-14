// Runs in the PAGE's context (MAIN world).
// 1) Watches the JSON responses Instagram itself loads (feed, reels, profile grid,
//    posts, stories) and forwards every media item it finds to content.js.
// 2) Performs lookup requests on behalf of content.js from the page itself, so
//    they look exactly like Instagram's own requests (same origin, cookies, tokens).
(() => {
  if (window.__igdlHooked) return;
  window.__igdlHooked = true;

  const IG_APP_ID = '936619743392459';
  const POST_DOC_ID = '8845758582119845'; // PolarisPostActionLoadPostQueryQuery
  const origFetch = window.fetch;

  // ---------- media extraction ----------

  function pickNode(n) {
    return {
      code: n.code || n.shortcode,
      pk: n.pk != null ? String(n.pk) : n.id != null ? String(n.id).split('_')[0] : undefined,
      user: n.user && { username: n.user.username },
      owner: n.owner && { username: n.owner.username },
      taken_at: n.taken_at || n.taken_at_timestamp,
      media_type: n.media_type,
      product_type: n.product_type,
      video_versions: n.video_versions,
      image_versions2: n.image_versions2,
      video_url: n.video_url,
      display_url: n.display_url,
      display_resources: n.display_resources,
      is_video: n.is_video,
      carousel_media: Array.isArray(n.carousel_media) ? n.carousel_media.map(pickNode) : undefined,
      edge_sidecar_to_children: n.edge_sidecar_to_children && {
        edges: (n.edge_sidecar_to_children.edges || []).map((e) => ({ node: pickNode(e.node || {}) })),
      },
    };
  }

  function isMedia(o) {
    return (
      o &&
      typeof o === 'object' &&
      (typeof o.code === 'string' || typeof o.shortcode === 'string' || o.pk != null) &&
      (o.video_versions || o.image_versions2 || o.carousel_media || o.display_url || o.video_url) &&
      (o.user || o.owner)
    );
  }

  function walk(obj, out, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 60) return;
    if (Array.isArray(obj)) {
      for (const v of obj) walk(v, out, depth + 1);
      return;
    }
    if (isMedia(obj)) out.push(pickNode(obj));
    for (const k in obj) {
      const v = obj[k];
      if (v && typeof v === 'object') walk(v, out, depth + 1);
    }
  }

  function parseAll(text) {
    if (!text || text.length < 20) return [];
    text = text.replace(/^for \(;;\);/, '');
    try {
      return [JSON.parse(text)];
    } catch {
      const out = []; // streamed responses: one JSON document per line
      for (const line of text.split('\n')) {
        const t = line.trim();
        if (t.startsWith('{')) {
          try { out.push(JSON.parse(t)); } catch {}
        }
      }
      return out;
    }
  }

  function extract(text) {
    const found = [];
    for (const j of parseAll(text)) walk(j, found);
    return found;
  }

  function publish(items) {
    if (items.length) window.postMessage({ __igdl_media__: true, items }, location.origin);
  }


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

  // ---------- passive capture ----------

  const interesting = (url) => /\/(graphql|api)\b/.test(String(url || ''));

  window.fetch = function (...args) {
    const p = origFetch.apply(this, args);
    try {
      const a0 = args[0];
      const url = a0 && (a0.url || a0);
      if (interesting(url)) {
        p.then((res) => res.clone().text().then((t) => publish(extract(t)))).catch(() => {});
      }
    } catch {}
    return p;
  };

  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__igdlUrl = url;
    return origOpen.call(this, method, url, ...rest);
  };
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    if (interesting(this.__igdlUrl)) {
      this.addEventListener('load', () => {
        try {
          if (this.responseType === '' || this.responseType === 'text') publish(extract(this.responseText));
          else if (this.responseType === 'json' && this.response) publish(extract(JSON.stringify(this.response)));
        } catch {}
      });
    }
    return origSend.apply(this, args);
  };

  // ---------- active lookups (requested by content.js) ----------

  function cookie(name) {
    const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : '';
  }

  function pageToken(re) {
    for (const s of document.querySelectorAll('script')) {
      const m = (s.textContent || '').match(re);
      if (m) return m[1];
    }
    return '';
  }

  function headers(extra) {
    let claim = '0';
    try { claim = sessionStorage.getItem('www-claim-v2') || '0'; } catch {}
    return Object.assign(
      {
        'X-IG-App-ID': IG_APP_ID,
        'X-ASBD-ID': '129477',
        'X-IG-WWW-Claim': claim,
        'X-CSRFToken': cookie('csrftoken'),
        'X-Requested-With': 'XMLHttpRequest',
        Accept: '*/*',
      },
      extra || {}
    );
  }

  async function readJsonItems(res, label, wantCode, wantPk, expectVideo) {
    const text = await res.text();
    if (!res.ok) {
      let msg = '';
      try { msg = JSON.parse(text).message || ''; } catch {}
      throw new Error(`${label} ${res.status}${msg ? ' ' + msg : ''}`);
    }
    if (/^\s*</.test(text)) throw new Error(`${label}: got HTML (login page / redirect)`);
    const items = extract(text);
    publish(items);
    const hit =
      items.find((i) => (wantCode && i.code === wantCode) || (wantPk && i.pk === wantPk)) || items[0];
    if (!hit) throw new Error(`${label}: no media in response`);
    if (!isComplete(hit, expectVideo)) throw new Error(`${label}: no video URL in response`);
    return hit;
  }

  async function viaApi(mediaId, code, ev) {
    const res = await origFetch(`/api/v1/media/${mediaId}/info/`, { credentials: 'include', headers: headers() });
    return readJsonItems(res, 'api', code, mediaId, ev);
  }

  async function viaA1(code, ev) {
    const res = await origFetch(`/p/${code}/?__a=1&__d=dis`, { credentials: 'include', headers: headers() });
    return readJsonItems(res, '__a=1', code, null, ev);
  }

  async function viaGraphQL(code, ev) {
    const fb_dtsg =
      pageToken(/"DTSGInitialData",\[\],\{"token":"([^"]+)"/) || pageToken(/"dtsg":\{"token":"([^"]+)"/);
    const lsd = pageToken(/"LSD",\[\],\{"token":"([^"]+)"/) || pageToken(/"lsd":"([^"]+)"/);
    const body = new URLSearchParams({
      av: cookie('ds_user_id') || '0',
      __d: 'www',
      __user: '0',
      __a: '1',
      __comet_req: '7',
      fb_dtsg,
      lsd,
      jazoest: fb_dtsg ? '2' + [...fb_dtsg].reduce((s, c) => s + c.charCodeAt(0), 0) : '',
      fb_api_caller_class: 'RelayModern',
      fb_api_req_friendly_name: 'PolarisPostActionLoadPostQueryQuery',
      variables: JSON.stringify({
        shortcode: code,
        fetch_tagged_user_count: null,
        hoisted_comment_id: null,
        hoisted_reply_id: null,
      }),
      server_timestamps: 'true',
      doc_id: POST_DOC_ID,
    });
    const res = await origFetch('/graphql/query', {
      method: 'POST',
      credentials: 'include',
      headers: headers({
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-FB-Friendly-Name': 'PolarisPostActionLoadPostQueryQuery',
        'X-FB-LSD': lsd,
      }),
      body,
    });
    return readJsonItems(res, 'graphql', code, null, ev);
  }

  async function lookup({ code, mediaId, expectVideo }) {
    const errors = [];
    const tries = [];
    if (mediaId) tries.push(() => viaApi(mediaId, code, expectVideo));
    if (code) tries.push(() => viaGraphQL(code, expectVideo), () => viaA1(code, expectVideo));
    for (const t of tries) {
      try {
        return await t();
      } catch (e) {
        errors.push(e.message);
      }
    }
    throw new Error(errors.join(', '));
  }

  // One page of an account's posts (used by "Download all").
  const userIds = new Map();
  async function userFeed({ username, maxId }) {
    let uid = userIds.get(username);
    if (!uid) {
      const r = await origFetch(`/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`, {
        credentials: 'include',
        headers: headers(),
      });
      if (!r.ok) throw new Error(`profile ${r.status}`);
      const j = await r.json();
      uid = j && j.data && j.data.user && j.data.user.id;
      if (!uid) throw new Error('profile: user not found');
      userIds.set(username, uid);
    }
    const q = new URLSearchParams({ count: '33' });
    if (maxId) q.set('max_id', maxId);
    const r = await origFetch(`/api/v1/feed/user/${uid}/?${q}`, { credentials: 'include', headers: headers() });
    if (!r.ok) throw new Error(`feed ${r.status}`);
    const j = await r.json();
    const items = (j.items || []).map(pickNode);
    publish(items);
    return { items, nextMaxId: j.next_max_id || null, more: !!j.more_available && !!j.next_max_id };
  }

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || !d.__igdl_req__) return;
    const job = d.kind === 'userFeed' ? userFeed(d) : lookup(d);
    job.then(
      (item) => window.postMessage({ __igdl_res__: true, id: d.id, ok: true, item }, location.origin),
      (err) => window.postMessage({ __igdl_res__: true, id: d.id, ok: false, error: err.message }, location.origin)
    );
  });
})();
