(() => {
  const BRIDGE = 'http://127.0.0.1:47831/download';
  const SUPPORTED = new Set(['track', 'album', 'playlist']);

  const asSpotifyUrl = (rawUri) => {
    const match = String(rawUri || '').match(/^spotify:(track|album|playlist):([A-Za-z0-9]+)$/);
    return match && SUPPORTED.has(match[1])
      ? `https://open.spotify.com/${match[1]}/${match[2]}`
      : null;
  };

  const sendToVanta = async (uris) => {
    const url = asSpotifyUrl(Array.isArray(uris) ? uris[0] : uris);
    if (!url) {
      Spicetify.showNotification('Select a Spotify track, album, or playlist first.', true);
      return;
    }
    try {
      const response = await fetch(BRIDGE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, source: 'spicetify-marketplace' }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.error || 'VANTA is not running.');
      Spicetify.showNotification('Sent to VANTA. Review the download before starting.');
    } catch (error) {
      Spicetify.showNotification(error.message || 'Could not connect to VANTA.', true);
    }
  };

  const waitForSpicetify = () => {
    if (!Spicetify?.ContextMenu?.Item || !Spicetify?.URI || !Spicetify?.showNotification) {
      setTimeout(waitForSpicetify, 300);
      return;
    }
    const item = new Spicetify.ContextMenu.Item(
      'Add to VANTA Download Manager',
      sendToVanta,
      (uris) => Array.isArray(uris) && uris.some((uri) => asSpotifyUrl(uri)),
      Spicetify.SVGIcons.download || Spicetify.SVGIcons.plus,
    );
    item.register();
  };

  waitForSpicetify();
})();
