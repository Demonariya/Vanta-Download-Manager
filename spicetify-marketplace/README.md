# VANTA Download Manager for Spotify

Send Spotify tracks, albums, and playlists to VANTA from Spotify's right-click menu.

## Requirements

- Spotify desktop with [Spicetify](https://spicetify.app/)
- VANTA Download Manager running on the same computer
- VANTA's browser bridge listening on `127.0.0.1:47831`

## Install from Marketplace

Open Spicetify Marketplace, search for **VantaDownload**, then install and restart Spotify if prompted. Right-click a track, album, or playlist and choose **Add to VANTA Download Manager**.

## Manual install

Copy `VantaDownload.js` to `%appdata%\spicetify\Extensions\`, then run:

```powershell
spicetify config extensions VantaDownload.js
spicetify apply
```

The extension sends only the selected Spotify URL to VANTA's local bridge. It does not read Spotify cookies, credentials, or playback data.
