const $ = (id) => document.getElementById(id);
let activeTab = null;
let candidates = [];
let activeFilter = 'all';
let scanVersion = 0;
let includeCookies = false;

function setNotice(message, type = '') {
  const node = $('notice'); node.textContent = message; node.className = `notice visible ${type}`;
}
function setBridgeStatus(online) {
  $('status').innerHTML = online ? '<i></i> VANTA Connected' : '<i></i> VANTA Offline';
  $('status').className = `status ${online ? 'online' : 'offline'}`;
}
async function checkBridge() {
  try {
    const response = await fetch('http://127.0.0.1:47831/health', { method: 'GET' });
    setBridgeStatus(response.ok);
  } catch { setBridgeStatus(false); }
}

function getYouTubeId(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (url.hostname === 'youtu.be') return url.pathname.slice(1).split('/')[0] || null;
    if (!/(^|\.)youtube\.com$/i.test(url.hostname)) return null;
    if (url.pathname === '/watch') return url.searchParams.get('v');
    const match = url.pathname.match(/^\/(?:shorts|embed|live)\/([^/?]+)/);
    return match?.[1] || null;
  } catch { return null; }
}

async function scanPage() {
  const version = ++scanVersion;
  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    if (version !== scanVersion) return;
    candidates = [];
    setNotice('Could not access the current browser tab.', 'error');
    renderCandidates();
    return;
  }
  if (version !== scanVersion) return;
  activeTab = tab;
  $('page-title').textContent = tab?.title || 'Untitled page';
  $('page-url').textContent = tab?.url || '';
  $('send-page').disabled = !/^https?:/i.test(tab?.url || '');
  const cookieOption = $('include-cookies');
  cookieOption.disabled = !/^https?:/i.test(tab?.url || '');
  const saved = await chrome.storage.local.get('includeSiteCookies').catch(() => ({}));
  includeCookies = Boolean(saved.includeSiteCookies);
  cookieOption.checked = includeCookies;
  if (includeCookies && tab?.url) {
    const origin = new URL(tab.url).origin;
    const permitted = await chrome.permissions.contains({ permissions: ['cookies'], origins: [`${origin}/*`] }).catch(() => false);
    if (!permitted) {
      includeCookies = false;
      cookieOption.checked = false;
      await chrome.storage.local.set({ includeSiteCookies: false });
    }
  }
  $('candidates').innerHTML = '<div class="empty">Scanning current page…</div>';
  if (!tab?.id || !/^https?:/i.test(tab.url || '')) {
    candidates = []; renderCandidates(); return;
  }

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const found = new Map();
        const add = (raw, label, kind, thumbnail = '', sourceType = 'media') => {
          if (!raw) return;
          try {
            const parsed = new URL(raw, location.href);
            if (!['http:', 'https:'].includes(parsed.protocol)) return;
            parsed.hash = '';
            parsed.hostname = parsed.hostname.toLowerCase();
            parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
            for (const key of [...parsed.searchParams.keys()]) {
              if (/^(utm_|fbclid$|gclid$|dclid$|msclkid$|yclid$|si$|feature$|pp$|ref$|ref_src$|spm$|igshid$|mc_cid$|mc_eid$)/i.test(key)) parsed.searchParams.delete(key);
            }
            parsed.searchParams.sort();
            const youtubeId = (() => {
              if (parsed.hostname === 'youtu.be') return parsed.pathname.slice(1).split('/')[0] || null;
              if (/(^|\.)youtube\.com$/i.test(parsed.hostname)) {
                return parsed.pathname === '/watch' ? parsed.searchParams.get('v')
                  : parsed.pathname.match(/^\/(?:shorts|embed|live)\/([^/?]+)/)?.[1] || null;
              }
              return null;
            })();
            const key = youtubeId ? 'youtube:' + youtubeId : parsed.href;
            if (found.has(key)) return;
            const canonicalUrl = youtubeId ? 'https://www.youtube.com/watch?v=' + youtubeId : parsed.href;
            found.set(key, {
              url: canonicalUrl,
              label: label || parsed.pathname.split('/').pop() || 'Media resource',
              kind,
              thumbnail: thumbnail && /^https?:/i.test(thumbnail) ? thumbnail : '',
              host: youtubeId ? 'YouTube' : parsed.hostname,
              sourceType
            });
          } catch {}
        };
        const ogTitle = document.querySelector('meta[property="og:title"]')?.content || document.title;
        const ogImage = document.querySelector('meta[property="og:image"]')?.content || '';
        // Traverse open shadow roots used by media feeds and video-card components.
        const roots = [document];
        for (let index = 0; index < roots.length; index += 1) {
          roots[index].querySelectorAll('*').forEach((node) => { if (node.shadowRoot) roots.push(node.shadowRoot); });
        }
        const queryAll = (selector) => roots.flatMap((root) => Array.from(root.querySelectorAll(selector)));
        queryAll('video,audio').forEach((el) => {
          const kind = el.tagName.toLowerCase();
          const poster = el.tagName === 'VIDEO' ? (el.poster || ogImage) : '';
          add(el.currentSrc || el.src, el.getAttribute('aria-label') || el.getAttribute('title') || ogTitle || kind, kind, poster);
          el.querySelectorAll('source').forEach((source) => add(source.src, source.type || kind + ' source', kind, poster));
        });
        queryAll('meta[property="og:video"],meta[property="og:audio"],meta[name="twitter:player:stream"]').forEach((meta) => {
          const kind = meta.getAttribute('property')?.includes('audio') ? 'audio' : 'video';
          add(meta.content, ogTitle || 'Page media', kind, ogImage);
        });
        // Scan YouTube cards first so links with empty text inherit the card title.
        queryAll('ytd-rich-item-renderer,ytd-video-renderer,ytd-compact-video-renderer,ytd-grid-video-renderer,ytd-playlist-video-renderer').forEach((card) => {
          const anchor = card.querySelector('a#thumbnail[href],a.yt-simple-endpoint[href],a[href*="watch?v="]');
          if (!anchor) return;
          const image = card.querySelector('img');
          const title = card.querySelector('#video-title,[title]')?.getAttribute('title') || card.querySelector('#video-title')?.textContent?.trim() || anchor.getAttribute('aria-label') || document.title;
          add(anchor.href, title, 'video', image?.currentSrc || image?.src || ogImage);
        });
        queryAll('a[href]').forEach((anchor) => {
          const href = anchor.href;
          const isYouTubeVideo = /youtube\.com|youtu\.be/i.test(href)
            && /(?:[?&]v=|\/(?:shorts|embed|live)\/)/i.test(href);
          const isDirectMedia = /\.(mp4|m4v|webm|mov|mp3|m4a|aac|flac|wav|ogg|opus)(?:$|[?#])/i.test(href);
          if (!isYouTubeVideo && !isDirectMedia) return;
          const isAudio = isDirectMedia && /\.(mp3|m4a|aac|flac|wav|ogg|opus)(?:$|[?#])/i.test(href);
          const image = anchor.querySelector('img');
          const cardTitle = anchor.closest('ytd-rich-item-renderer,ytd-video-renderer,ytd-compact-video-renderer,ytd-grid-video-renderer,ytd-playlist-video-renderer')
            ?.querySelector('#video-title,[title]')?.getAttribute('title');
          const label = anchor.textContent.trim() || anchor.getAttribute('aria-label') || anchor.getAttribute('title') || image?.alt || cardTitle;
          const youtubeId = (() => {
            try {
              const parsed = new URL(href);
              if (parsed.hostname === 'youtu.be') return parsed.pathname.slice(1).split('/')[0];
              return parsed.searchParams.get('v') || parsed.pathname.match(/^\/(?:shorts|embed|live)\/([^/?]+)/)?.[1] || '';
            } catch { return ''; }
          })();
          const currentId = (() => {
            try {
              const current = new URL(location.href);
              return current.searchParams.get('v') || current.pathname.match(/^\/(?:shorts|embed|live)\/([^/?]+)/)?.[1] || '';
            } catch { return ''; }
          })();
          // The current video is already represented by the page header card.
          if (youtubeId && youtubeId === currentId) return;
          add(href, label || (youtubeId ? `YouTube video (${youtubeId})` : 'Media resource'), isAudio ? 'audio' : 'video', image?.currentSrc || image?.src || ogImage, isDirectMedia ? 'direct' : 'media');
        });
        if (!found.size && queryAll('video').length) {
          const video = queryAll('video')[0];
          add(location.href, ogTitle || 'Video page', 'video', video.poster || ogImage);
        }
        return Array.from(found.values()).slice(0, 30);
      }
    });
    if (version !== scanVersion) return;
    candidates = results?.[0]?.result || [];
    const currentYouTubeId = getYouTubeId(tab.url);
    if (currentYouTubeId) {
      const canonicalUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(currentYouTubeId)}`;
      candidates = [
        {
          url: canonicalUrl,
          label: tab.title || 'Current YouTube video',
          kind: 'video',
          thumbnail: `https://i.ytimg.com/vi/${encodeURIComponent(currentYouTubeId)}/hqdefault.jpg`,
          host: 'YouTube',
          sourceType: 'media',
        },
        ...candidates.filter((item) => item.url !== canonicalUrl),
      ];
    }
  } catch {
    if (version !== scanVersion) return;
    candidates = [];
    setNotice('This page does not allow inspection, or the browser restricted access.', 'error');
  }
  renderCandidates();
}

function renderCandidates() {
  $('count').textContent = `${candidates.length} found`;
  $('send-all').disabled = candidates.length === 0;
  const visible = candidates.filter((item) => activeFilter === 'all' || item.kind === activeFilter || (activeFilter === 'links' && item.sourceType === 'direct'));
  const root = $('candidates'); root.replaceChildren();
  if (!visible.length) {
    const empty = document.createElement('div'); empty.className = 'empty';
    empty.textContent = candidates.length ? 'No media in this filter.' : 'No supported video or audio links found. Images are preview thumbnails only; DRM and protected streams are not extracted.';
    root.append(empty); return;
  }
  for (const item of visible) {
    const row = document.createElement('div'); row.className = 'candidate';
    if (item.thumbnail) {
      const thumb = document.createElement('img');
      thumb.className = 'candidate-thumb'; thumb.src = item.thumbnail; thumb.alt = ''; thumb.loading = 'lazy';
      thumb.onerror = () => thumb.remove();
      row.append(thumb);
    } else {
      const kind = document.createElement('div'); kind.className = 'kind';
      kind.textContent = item.kind === 'video' ? '▶' : '♫';
      row.append(kind);
    }
    const info = document.createElement('div'); info.className = 'candidate-info';
    const name = document.createElement('div'); name.className = 'candidate-name'; name.textContent = item.label;
    const source = document.createElement('div'); source.className = 'candidate-url'; source.textContent = item.host || new URL(item.url).hostname;
    info.append(name, source);
    const button = document.createElement('button'); button.textContent = 'Add';
    button.addEventListener('click', () => send(item.url, item.label));
    row.append(info, button); root.append(row);
  }
}
async function send(url, title) {
  try {
    const result = await chrome.runtime.sendMessage({ type: 'VANTA_SEND', url, title, includeCookies, source: 'extension-popup' });
    if (!result?.ok) throw new Error(result?.error || 'Could not reach VANTA.');
    setNotice('Sent to VANTA. Review Download File Info before starting.', 'success');
  } catch (error) { setNotice(error.message || 'VANTA is unavailable.', 'error'); }
}
$('include-cookies').addEventListener('change', async (event) => {
  const enabled = event.currentTarget.checked;
  if (!activeTab?.url) return;
  const origin = new URL(activeTab.url).origin;
  try {
    if (enabled) {
      const granted = await chrome.permissions.request({ permissions: ['cookies'], origins: [`${origin}/*`] });
      if (!granted) throw new Error('Cookie access was not granted.');
    } else {
      await chrome.permissions.remove({ permissions: ['cookies'], origins: [`${origin}/*`] });
    }
    includeCookies = enabled;
    await chrome.storage.local.set({ includeSiteCookies: enabled });
  } catch (error) {
    includeCookies = false;
    event.currentTarget.checked = false;
    setNotice(error.message || 'Could not update cookie access.', 'error');
  }
});
$('send-page').addEventListener('click', () => send(activeTab.url, activeTab.title));
$('send-all').addEventListener('click', async () => {
  const items = candidates.map(({ url, label }) => ({ url, title: label }));
  if (!items.length) return;
  $('send-all').disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: 'VANTA_SEND_MANY', items, source: 'extension-send-all' });
    if (!result?.ok) throw new Error(result?.errors?.[0] || 'VANTA is unavailable.');
    setNotice(`Sent ${result.sent} of ${result.total} media links to VANTA.`, result.sent === result.total ? 'success' : 'error');
  } catch (error) {
    setNotice(error.message || 'Could not send media links to VANTA.', 'error');
  } finally {
    $('send-all').disabled = false;
  }
});
$('rescan').addEventListener('click', scanPage);
document.querySelectorAll('.filter').forEach((button) => button.addEventListener('click', () => {
  activeFilter = button.dataset.filter;
  document.querySelectorAll('.filter').forEach((item) => item.classList.toggle('active', item === button));
  renderCandidates();
}));
checkBridge(); scanPage();
