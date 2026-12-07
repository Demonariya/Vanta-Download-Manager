(() => {
  if (window.__vantaContentLoaded) return;
  window.__vantaContentLoaded = true;
  const MEDIA_SELECTOR = 'video,audio';
  const seen = new WeakSet();
  let enabled = true;

  const send = (url, title, source = 'hover-button') => chrome.runtime.sendMessage({ type: 'VANTA_SEND', url, title, source })
    .then((result) => {
      const toast = document.createElement('div');
      toast.textContent = result?.ok ? 'Sent to VANTA — review the download in the desktop app.' : (result?.error || 'VANTA is unavailable.');
      Object.assign(toast.style, {
        position: 'fixed', zIndex: '2147483647', right: '18px', bottom: '18px',
        maxWidth: '340px', padding: '12px 15px', borderRadius: '10px',
        background: '#15182a', color: '#f5f6ff', border: '1px solid #7560e8',
        boxShadow: '0 12px 40px #0008', font: '12px Segoe UI, sans-serif'
      });
      document.documentElement.append(toast);
      setTimeout(() => toast.remove(), 3200);
    }).catch(() => {});

  function decorate(media) {
    if (seen.has(media)) return;
    seen.add(media);
    media.addEventListener('mouseenter', () => {
      if (!enabled || media.dataset.vantaButton === '1') return;
      const url = media.currentSrc || media.src || media.querySelector('source')?.src;
      if (!url || !/^https?:/i.test(url)) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '↓ VANTA';
      button.dataset.vantaOverlay = '1';
      Object.assign(button.style, {
        position: 'absolute', zIndex: '2147483646', top: '12px', right: '12px',
        padding: '8px 12px', border: '1px solid #9c8bff', borderRadius: '8px',
        background: '#17152eeF', color: '#fff', font: '600 12px Segoe UI, sans-serif',
        cursor: 'pointer', boxShadow: '0 4px 18px #0008'
      });
      const parent = media.parentElement;
      if (!parent) return;
      const position = getComputedStyle(parent).position;
      if (parent.dataset.vantaOverlayCount === undefined) {
        parent.dataset.vantaPosition = position === 'static' ? parent.style.position : '';
        parent.dataset.vantaPositionChanged = position === 'static' ? '1' : '0';
        parent.dataset.vantaOverlayCount = '0';
      }
      parent.dataset.vantaOverlayCount = String(Number(parent.dataset.vantaOverlayCount) + 1);
      if (position === 'static') parent.style.position = 'relative';
      parent.append(button);
      media.dataset.vantaButton = '1';
      const cleanup = () => {
        button.remove();
        delete media.dataset.vantaButton;
        const remaining = Math.max(0, Number(parent.dataset.vantaOverlayCount || 1) - 1);
        if (remaining === 0) {
          if (parent.dataset.vantaPositionChanged === '1') parent.style.position = parent.dataset.vantaPosition || '';
          delete parent.dataset.vantaPosition;
          delete parent.dataset.vantaPositionChanged;
          delete parent.dataset.vantaOverlayCount;
        } else {
          parent.dataset.vantaOverlayCount = String(remaining);
        }
        media.removeEventListener('mouseleave', cleanup);
        parent.removeEventListener('mouseleave', parentMouseLeave);
        button.removeEventListener('mouseleave', cleanup);
      };
      const parentMouseLeave = () => cleanup();
      button.addEventListener('click', (event) => {
        event.preventDefault(); event.stopPropagation();
        send(url, media.getAttribute('title') || document.title);
        cleanup();
      });
      parent.addEventListener('mouseleave', parentMouseLeave);
      button.addEventListener('mouseleave', () => {
        requestAnimationFrame(() => {
          if (!media.matches(':hover') && !button.matches(':hover')) cleanup();
        });
      });
    });
  }

  function collectRoots(root = document) {
    const roots = [root];
    for (let index = 0; index < roots.length; index += 1) {
      roots[index].querySelectorAll?.('*').forEach((node) => {
        if (node.shadowRoot) roots.push(node.shadowRoot);
      });
    }
    return roots;
  }

  function queryAll(selector, root = document) {
    return collectRoots(root).flatMap((entry) => Array.from(entry.querySelectorAll?.(selector) || []));
  }

  function scan(root = document) {
    queryAll(MEDIA_SELECTOR, root).forEach(decorate);
  }
  scan();
  const observer = new MutationObserver((records) => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.matches?.(MEDIA_SELECTOR)) decorate(node);
        scan(node);
      }
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'VANTA_SCAN_AND_OPEN') {
      scan();
      const unique = new Map();
      const add = (raw, title) => {
        try {
          const url = new URL(raw, location.href);
          if (!['http:', 'https:'].includes(url.protocol)) return;
          url.hash = '';
          url.hostname = url.hostname.toLowerCase();
          url.pathname = url.pathname.replace(/\/+$/, '') || '/';
          for (const key of [...url.searchParams.keys()]) {
            if (/^(utm_|fbclid$|gclid$|dclid$|msclkid$|yclid$|si$|feature$|pp$|ref$|ref_src$|spm$|igshid$|mc_cid$|mc_eid$)/i.test(key)) url.searchParams.delete(key);
          }
          url.searchParams.sort();
          if (/youtube\.com$/i.test(url.hostname) || /youtu\.be$/i.test(url.hostname)) {
            const id = url.hostname === 'youtu.be'
              ? url.pathname.slice(1).split('/')[0]
              : url.searchParams.get('v') || url.pathname.match(/^\/(?:shorts|embed|live)\/([^/?]+)/)?.[1];
            if (id) unique.set('youtube:' + id, { url: 'https://www.youtube.com/watch?v=' + id, title });
            return;
          }
          unique.set(url.href, { url: url.href, title });
        } catch {}
      };
      queryAll('video,audio').forEach((el) => {
        add(el.currentSrc || el.src, el.getAttribute('title') || document.title);
        el.querySelectorAll('source').forEach((source) => add(source.src, document.title));
      });
      queryAll('a[href]').forEach((anchor) => {
        if (/youtube\.com|youtu\.be|\.(mp4|m4v|webm|mov|mp3|m4a|aac|flac|wav|ogg|opus)(?:$|[?#])/i.test(anchor.href)) {
          add(anchor.href, anchor.textContent.trim() || document.title);
        }
      });
      const items = [...unique.values()].slice(0, 30);
      if (items.length) chrome.runtime.sendMessage({ type: 'VANTA_SEND_MANY', items, source: 'context-menu-scan' });
    }
  });
})();
