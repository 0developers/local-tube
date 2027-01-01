# Local Tube

[Learn how the project works](./PROJECT_GUIDE.md) — a guided tour of the server, browser, download queue, and auto-download rules.

Local video library with a YouTube-inspired interface. Search topics and channels, pick videos, and download them
with title, description, thumbnail, full info JSON and channel info (name, profile picture, subscribers).
The Library opens by default; select a saved item to play it in the browser, streamed from the download folder without making another saved copy on the viewing device.
New downloads prefer H.264/AAC when available for broad browser playback compatibility.
Video descriptions and available view/like/comment counts are saved in yt-dlp's info JSON and shown in the player details. Comment text retrieval is off by default; enable **Fetch comments when available** in Storage before downloading to ask yt-dlp to save comments. Set **Maximum comments per video** there as well (default 100, maximum 5000; replies count toward the limit) to bound retrieval time. YouTube may not provide comments for every video. These settings apply to new downloads only; existing library items are not updated automatically. The player fetches comments separately in pages of up to 20, loading more as you scroll.
The existing default download folder remains named `TubeVault` so existing libraries stay available after the app rename.
Topic/channel searches and downloaded-library searches are handled by the server; library matches are filtered and sorted there. Search accepts up to 250 YouTube results per source; YouTube may return fewer than requested.
The download queue is saved atomically to `queue.json` beside `server.js`, with the previous valid version kept in `queue.json.bak`. If the main file is damaged, the server restores the backup; if neither file is valid, it logs an error and starts with an empty queue instead of failing to start. Partial files are resumed when possible. Each download gets up to three yt-dlp attempts; transient failures are moved to the end of the queue and retried after a short delay, so they don't block later videos. Authentication/bot-check errors are not retried automatically because waiting will not fix invalid or rejected cookies.
Optional **Click search results to stream while saving** adds the video to the normal queue and plays a single combined format as it is remuxed into a playable MP4; it waits for its queue turn and does not stop active downloads. Some videos have no compatible combined format, and their stream quality may be lower than a normal download.
Queue status and download progress are pushed to the browser with Socket.IO over WebSocket, rather than repeatedly polling the jobs endpoint. Install the project dependencies, including Socket.IO, before starting the server.
The player shows Up next recommendations and filters watched videos from future suggestions.
The server indexes the local video library once at startup and keeps that index for fast requests. Downloads, deletions, and download-folder changes invalidate it; the **Refresh recommendations** button reshuffles recommendations without rescanning the disk. The home feed loads 30 lightweight video cards at a time and automatically loads more as you scroll. Channel summaries are fetched only when you open Channels, 30 at a time; scrolling loads more channels. Search and channel-video lists also load more as you scroll, and full descriptions/comments are fetched only when a video is opened.
Server code is grouped by responsibility under `server/lib`, `server/routes`, and `server/services`. The page and stylesheet are in `public/index.html` and `public/styles.css`; browser behavior is split between `public/app.js` and `public/player.js`.
Use **Pause downloads** and **Resume downloads** in the Queue tab to pause and continue the queue. For slow connections, choose 480p or Audio to reduce transfer size.
The **GB to keep free** setting checks the download drive while jobs run. When free space reaches or drops below the limit, active jobs are interrupted and re-queued; they resume automatically when enough space is available. If free space cannot be measured, the queue shows an error and pauses when the limit is enabled.
If YouTube asks you to sign in to confirm you're not a bot, open **Storage** and either choose a signed-in browser or enter the path to a fresh exported Netscape-format `cookies.txt` on the Local Tube host. Export only `youtube.com` cookies: sign in from a private window, open `https://www.youtube.com/robots.txt` in that tab, export, then close the window. For manual export steps, see the [yt-dlp FAQ](https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp). Select only one cookie source, save settings, then use **Retry failed** in the Queue tab. YouTube may still deny access even with cookies.
If yt-dlp says `Requested format is not available`, check whether YouTube is returning video/audio formats with the selected cookie source. For public videos, try disabling cookies in Storage and retrying; a stale session can cause YouTube to return no downloadable formats.
Cookie files contain account session tokens. Keep them on the host PC, outside the project, and never commit, upload, or share them. Local Tube stores only the file path; yt-dlp reads the file locally. Since LAN access has no password, only enable sign-in cookies on a trusted network.

## Folder layout (inside your download folder)
```
<Channel Name>/
  channel.json          name, url, subscribers, description
  profile.jpg           channel avatar
  <Video Title> [id]/
    <Video Title>.mp4
    <Video Title>.description    video description
    <Video Title>.info.json      full metadata
    <Video Title>.jpg            thumbnail
archive.txt             prevents re-downloading the same video
```

## Desktop (Linux / macOS / Windows)
1. Install Node 18+, ffmpeg, and yt-dlp (`pip install -U yt-dlp`; on Windows use `py -m pip install -U yt-dlp`). On Windows, Local Tube runs yt-dlp via `py -m yt_dlp`, so its Scripts folder does not need to be on `PATH`.
2. From the project folder, run `npm install socket.io && npm start` -> http://localhost:8787
   Local Tube also listens on your network by default. Use one of the LAN URLs printed at startup on another device connected to the same Wi-Fi. On Windows, allow Node.js through Windows Defender Firewall on **Private networks** if prompted; if needed, allow inbound TCP port 8787 on the Private profile.
   LAN access has no password, so use it only on a trusted private network and do not forward the port to the internet. Set `HOST=127.0.0.1` to disable LAN access.

## Termux (Android)
```
pkg update && pkg install nodejs python ffmpeg git
pip install -U yt-dlp
termux-setup-storage            # grants access to phone storage (~/storage/shared)
npm install socket.io && npm start
```
Open http://localhost:8787 in your phone browser. The server listens on your network by default; use one of the LAN URLs printed at startup from other devices on the same Wi-Fi.
Keep it running with `termux-wake-lock` (or Termux:Boot) so downloads don't stop when the screen is off.

## External HDD / SD card
Open the **Storage** tab, browse to the drive's folder, press "Use this folder" then Save.
The app checks the folder is writable and shows free space.
- Format the drive **exFAT** or ext4/NTFS (FAT32 can't hold files over 4 GB). Filenames are already sanitized for exFAT/NTFS.
- Linux/desktop: drives are under `/media/<user>/<label>` or `/mnt/...`; Windows: use e.g. `D:\TubeVault`.
- Android: SD card is usually `/storage/XXXX-XXXX/Android/data/com.termux/files` (the only part of the card Termux can write to without root).
  USB-OTG drives are often not exposed to Termux on stock Android; if yours isn't, download to internal storage and move files with a file manager, or run Local Tube on a PC/Raspberry Pi/old phone with root and point it at the drive.

## Update yt-dlp often
YouTube changes frequently: `pip install -U yt-dlp` fixes most download errors.

## Notes
Only download content you have the right to (your own, Creative Commons, or for personal offline use where
allowed). Downloading may violate YouTube's Terms of Service; you are responsible for how you use this.
