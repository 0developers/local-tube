# How Local Tube works

This guide is a map for learning the project, not a reference you have to memorize. You do not need to understand every file at once. Pick one feature, follow one piece of data through the project, and come back to this guide when a new word or file is unfamiliar.

The most useful question to ask while reading is: **What comes in, what does this function do with it, and what comes out?**

## The short version

Local Tube is a Node.js server with a browser interface:

1. The browser asks the server to search, manage downloads, or read the local library.
2. Express routes validate the request and call the service that owns that work.
3. Services use files on disk and external programs such as `yt-dlp` and `ffmpeg`.
4. The server sends results back as JSON. For live queue changes, it pushes updates over Socket.IO.

```text
public/index.html + public/styles.css + public/*.js
          │ HTTP JSON requests / Socket.IO
          ▼
server.js ── sets up Express, config, routes, and services
   ├── routes/       search and settings endpoints
   ├── services/     library, download queue, worker, auto-download rules
   └── lib/          config, shared helpers, rejected-video store
          │
          ├── JSON files beside server.js
          ├── video folders in the configured download directory
          └── yt-dlp / ffmpeg child processes
```

## A few words in plain English

- **Browser / client:** The page you open. It displays buttons and sends requests, but it does not directly manage files on the server's disk.
- **Server:** The Node.js program running on the computer that stores the videos. It receives requests, reads and writes files, and runs tools such as yt-dlp.
- **Request and response:** A request asks the server to do something. A response is the server's answer. For example, the page asks `POST /api/search` to search; the server responds with a list of results.
- **GET and POST:** Common request types. `GET` usually asks to read something; `POST` usually sends data or asks the server to make a change.
- **Route:** A named doorway into the server, such as `POST /api/search` or `GET /api/library`. A route reads the request, calls the right code, and sends a response. In Express, submitted JSON is usually available as `req.body`.
- **Service:** A module responsible for one feature. The queue service owns download jobs; the library service owns scanning the saved video folders.
- **Dependency:** Something a module needs in order to do its job. For example, auto-downloads needs access to the queue so it can add jobs. `server.js` passes this access in when it creates the service.
- **Promise / `async` / `await`:** A way to wait for slow work without freezing the whole server. Searching YouTube or downloading a video can take seconds or minutes.
- **Child process:** A separate program Node.js starts. Here, Node starts yt-dlp to search/download and ffmpeg to prepare a stream.
- **JSON:** A text format for structured data. The browser and server use JSON to exchange video details, settings, and queue status; the app also saves some JSON files to disk.
- **`try` / `catch`:** JavaScript's way to handle an operation that might fail. For example, a network request or yt-dlp command may fail, so the code catches the error and can show a useful message.

When you see a term you do not know, do not stop reading the whole project. Find the function that uses it and see what value goes in and what value comes out.

## What happens when the app starts?

The entry point is [`server.js`](./server.js). Read it from top to bottom:

1. **Load libraries and project modules.** `express` creates the web server; `socket.io` handles live queue updates. The other `require(...)` lines load this project's code.
2. **Load settings.** `createConfig(projectDir)` reads `config.json` and returns settings and helpers such as `ytDlpArgs`.
3. **Create the web app.** `express()` creates the app. Middleware parses JSON request bodies and serves `public/`; a route serves `public/index.html` at `/`.
4. **Create services.** The library, queue, and auto-download services are constructed. `server.js` passes each service the helpers it needs.
5. **Register routes.** Search and settings routes are attached to the Express app. Some services also register their own routes when they are created.
6. **Create the HTTP server.** `app.listen(...)` starts listening and returns the server object.
7. **Attach Socket.IO.** Socket.IO is attached to that same server. The queue service gets the Socket.IO server so it can send live updates.
8. **Start background work.** When the server's listening callback runs, the queue checks disk space and starts eligible jobs; after that, auto-download rules start checking.

Think of `server.js` as a **wiring diagram**. It connects the pieces; most of the feature logic lives in `server/services` and `server/routes`.

## Where to look

| File or folder | Responsibility |
| --- | --- |
| [`server.js`](./server.js) | Application entry point: creates Express, serves the UI, builds services, starts the HTTP and Socket.IO servers. |
| [`server/lib/config.js`](./server/lib/config.js) | Loads and validates `config.json`, sets yt-dlp arguments, and provides configuration helpers. |
| [`server/lib/helpers.js`](./server/lib/helpers.js) | Shared helpers, including running child processes, normalizing channel URLs, and wrapping async routes. |
| [`server/lib/rejected-store.js`](./server/lib/rejected-store.js) | Remembers video IDs the user removed so auto-download rules do not add them again. |
| [`server/routes/search.js`](./server/routes/search.js) | Server-side YouTube search endpoint. |
| [`server/routes/settings.js`](./server/routes/settings.js) | Settings, download-folder browsing, and schedule configuration endpoints. |
| [`server/services/library.js`](./server/services/library.js) | Scans downloaded folders, serves library/feed/search/recommendations, and deletes saved videos. |
| [`server/services/download-queue.js`](./server/services/download-queue.js) | Owns queue jobs, pause/resume, concurrency, retries, persistence calls, and queue broadcasts. |
| [`server/services/download-worker.js`](./server/services/download-worker.js) | Runs individual yt-dlp downloads and the ffmpeg stream-and-save pipeline. |
| [`server/services/queue-store.js`](./server/services/queue-store.js) | Saves and recovers queue JSON using temporary files and a backup. |
| [`server/services/auto-downloads.js`](./server/services/auto-downloads.js) | Creates and scans rules that find videos and add eligible ones to the normal queue. |
| [`public/app.js`](./public/app.js) | Browser-side search, library, queue display, settings, and auto-download controls. |
| [`public/player.js`](./public/player.js) | Player behavior, playback history, recommendations, and channel navigation. |
| [`public/index.html`](./public/index.html) | Page markup. It loads `styles.css`, Socket.IO, then `player.js` and `app.js`. |
| [`public/styles.css`](./public/styles.css) | Page styles, including responsive layout and player styling. |

The browser files are regular scripts, not JavaScript modules. They share the page's global scope: `app.js` defines helpers such as `api()` and `$()`, which `player.js` uses. `player.js` is loaded first so it can define `playVideo()` and `initializePlayer()`; `app.js` calls `initializePlayer()` after its own setup is ready.

## Follow a search from click to results

This is a good first feature to trace. Start at the browser and keep following the same request:

1. In `public/app.js`, the search form handler sends `POST /api/search` with the topic, result limit, and optional channel list.
2. `server/routes/search.js` validates the input and turns it into one or more yt-dlp search sources.
3. The route calls `run(...)` from `server/lib/helpers.js`. `run` starts yt-dlp as a child process and returns its output.
4. The route parses yt-dlp's JSON, removes invalid/duplicate video IDs, and marks results that are already downloaded or queued.
5. The route responds with JSON; the browser renders the result cards.

The browser does not talk directly to YouTube for search. The server does that work, so it can also compare search results against the local download archive and queue.

The request is an object shaped roughly like this:

```js
{
  topic: 'ambient music',
  limit: '20',
  channels: ['@some-channel']
}
```

The browser sends that object as JSON. The `api()` helper at the top of `public/app.js` uses `fetch()` to send it, reads the server's response, parses JSON, and throws an error if the response is not successful. The server's response is an object containing `items`, any `errors`, and whether stream-and-save is enabled. Keeping the request and response shape in mind makes it easier to follow the feature between the two files.

The route also compares each result against two local sources:

- `archive.txt` is yt-dlp's record of videos already downloaded.
- `queue.jobs` is the current download queue.

That is how a result can be shown as **Downloaded** or **In queue** before the user adds it again.

### A reusable way to trace a UI feature

For almost any button or screen, follow these four places in order:

1. **Markup:** Find the control in `public/index.html`, often by its `id`, such as `autoAdd`.
2. **Browser handler:** Search for that ID in `public/app.js` and find the `onclick`, `onsubmit`, or other event handler.
3. **Request:** Find the `api('/api/...')` call inside the handler. Note the URL and the data it sends.
4. **Server behavior:** Search for that URL in `server/routes` or `server/services`. Follow the function that changes or returns data.

Then trace the response back to the browser. The browser may show it as text, update a list, or display an error.

## Follow a normal download

```text
Click Download
  → public/app.js sends POST /api/download
  → download-queue.js creates queued jobs and persists them
  → pump() chooses jobs while respecting pause, disk space, schedule, and concurrency
  → download-worker.js starts yt-dlp
  → yt-dlp writes media and metadata into the library folders
  → worker updates job progress/status and invalidates the library cache
  → queue service broadcasts a fresh queue snapshot over Socket.IO
  → app.js redraws the queue
```

The queue and worker have different jobs:

- **Queue service:** Decides *which* job can run and *when*. It manages job state, retries, and concurrency.
- **Worker:** Does the actual work for *one* job and reports progress or completion.

Keeping those responsibilities separate makes it easier to change queue policy without rewriting download commands.

### What does a queue job do?

A job is a JavaScript object describing one video and where it is in the download process. Some of its fields are:

| Field | Meaning |
| --- | --- |
| `videoId` | The video's YouTube ID. |
| `title`, `channel` | Labels shown in the queue and used when saving files. |
| `quality` | The requested format or quality, such as `720` or `audio`. |
| `status` | Usually `queued`, `downloading`, `paused`, `done`, or `error`. |
| `progress` | Download progress, from 0 to 100. |
| `attempts`, `retryAfter` | How many tries have happened and when a retry may run. |

The queue's `pump()` function is like a dispatcher. It looks for a job with `status === 'queued'`, then checks whether the queue is paused, disk space is low, the schedule allows downloads, and a concurrency slot is free. If all checks pass, it changes the job to `downloading` and gives it to the worker.

When a download finishes, the worker changes the job to `done`. If it fails, the queue decides whether to retry it later or mark it `error`. This is why a download error is handled in the queue service even though the worker ran the command: the worker reports what happened, and the queue decides what to do next.

The free-space setting is checked when the server starts, periodically while it runs, and during download progress. If free space reaches or drops below the limit, the queue sends an interrupt to active download processes. Those jobs go back to `queued` so they can resume when enough space is free; a manual pause still leaves jobs paused. Free space is measured on the configured download drive. If that measurement fails while the limit is enabled, downloads pause and the error is shown instead of silently assuming the drive has space.

### Why is the queue stored twice?

`download-queue.js` owns the in-memory job list. It asks `queue-store.js` to save a snapshot to `queue.json`. The store writes through a temporary file and keeps the previous valid snapshot in `queue.json.bak`, so a power loss during a write is less likely to leave only a partial JSON file.

On startup, a job that was marked `downloading` is restored as `queued`; the queue can try it again, and yt-dlp can resume partial downloads when possible. If the main queue file is invalid, the store tries the backup and preserves a corrupt file for diagnosis.

## A closer look: how `auto-downloads.js` works

Open [`server/services/auto-downloads.js`](./server/services/auto-downloads.js) beside this section. This file can look intimidating because it talks to Express, yt-dlp, saved JSON, and the queue. The central idea is simple:

> **Auto-download searches for videos that match a saved rule. It hands eligible videos to the normal download queue. It does not download the videos itself.**

### First, what is a rule?

A rule is a saved instruction. It can say, for example: “Search for ambient music, in these channels, skip Shorts, and add videos up to 100 results.” A rule has settings and also keeps a little history about its scans.

An illustrative rule object looks like this:

```js
{
  id: 8,
  topic: 'ambient music',
  channels: ['@some-channel'],
  quality: '720',
  everyHours: 24,
  depth: 100,
  skipShorts: true,
  minMin: 5,
  maxMin: 0,
  enabled: true,
  status: 'idle',
  lastScan: 0
}
```

This example is just to explain the shape; the UI and server fill in additional counters and error fields too. `rules.json` stores the rules between server restarts. When the service starts, it loads the rules into the `rules` array in memory.

### How does a rule turn into a queue job?

Follow these steps in `scanRule(rule)`:

1. **Mark the rule as busy.** The function sets `rule.status` to `scanning`, clears its previous error, and saves `rules.json`. The UI can now show that the scan is in progress.
2. **Choose what to search.** The code creates a list called `sources`. In plain words:

   | Rule has | Search source |
   | --- | --- |
   | Topic only | YouTube-wide search for that topic. |
   | Channel only | The channel's video list. |
   | Topic and channels | A search for that topic inside each channel. |
   | A URL in the topic field | That URL itself. |

   A channel name or handle is normalized into a URL first. For topic searches, `depth` controls how many results yt-dlp should inspect. A channel-only rule lists that channel's videos without applying this topic-search limit.
3. **Ask yt-dlp for a list.** For each source, `run(YTDLP, ...)` starts yt-dlp with `-J`, which asks it to return JSON. `--flat-playlist` asks for a list of entries without downloading each video's full details or media.
4. **Turn the response into entries.** A playlist usually has `data.entries`. A single-video result may instead be `data` itself, so the code handles both shapes.
5. **Check each entry.** It skips entries without an 11-character video ID. It counts valid IDs as `found`, then applies duration rules if a duration is available. `skipShorts` skips videos of 60 seconds or less; `minMin` and `maxMin` are minute limits.
6. **Avoid duplicates.** The video is skipped if its ID is already in the download archive, already marked as rejected, or already present in the queue. `queuedIds` is updated as new candidates are found, so duplicate results from two sources in the same scan are not added twice.
7. **Create a regular queue job.** `queue.createAutoJob(...)` gives the queue a new job containing the video ID, title, channel, quality, and the rule ID that created it.
8. **Save and start the queue.** If the scan added videos, it calls `queue.persistQueue()` and `queue.pump()`. From this point on, the queue controls when the download runs.
9. **Record the scan result.** The rule stores `lastScan`, `lastFound`, `lastAdded`, and `totalAdded`, then returns to `idle` unless all of its sources failed.

The important distinction is `found` versus `added`: a scan can find 100 videos but add only 3 because the rest are already downloaded, queued, rejected, or outside the duration limits.

### How are scans started and kept orderly?

- `queueScan(rule)` is the doorway for starting a scan. If the rule is already `waiting` or `scanning`, it does nothing. Otherwise it marks it `waiting` and adds the work to `scanChain`.
- `scanChain` starts as `Promise.resolve()`. Each new scan is chained after the one before it. This means two rule scans do not launch yt-dlp searches at the same time. It does **not** mean video downloads run one at a time; the download queue has its own concurrency setting.
- `autoTick()` checks all rules. It queues a scan if the rule is enabled and either has never been scanned or its `everyHours` interval has passed. An interval of `0` means “do the initial scan once,” not “scan every minute.” Re-enabling an already-scanned one-time rule does not automatically repeat that scan; use **Scan now**.
- `start()` calls `autoTick()` immediately and then once per minute. It is called by `server.js` after the queue has started.

### Which UI actions reach this service?

The auto-download UI in `public/app.js` uses these routes:

| Action | Request | What the server does |
| --- | --- | --- |
| Load the rules list | `GET /api/rules` | Returns the current rules. |
| Add a rule | `POST /api/rules` | Validates and creates rules, saves them, then starts eligible scans. |
| Pause or resume a rule | `POST /api/rules/toggle` | Flips the `enabled` value. Enabling it triggers a scan check. |
| Scan now | `POST /api/rules/scan` | Puts that rule into the scan chain. |
| Remove a rule | `POST /api/rules/delete` | Deletes the rule and removes its still-queued auto-download jobs. |

The route names `/toggle`, `/scan`, and `/delete` are appended to `/api/rules`.

### How does an error get back to the screen?

Each source search has a `try`/`catch`. If one source fails, the scan remembers the error and can still try the next source. At the end, the rule is marked `error` only if every source failed; a partial failure leaves it idle but keeps an error message. The UI periodically calls `GET /api/rules` and displays the saved status and message.

This is why the route can answer “the rule was added” before its first search finishes: creating a rule and scanning videos are separate pieces of work. The UI can show the rule immediately, then update its status on a later refresh.

### Why pass the queue into auto-downloads?

`createAutoDownloads(...)` receives a `queue` object from `server.js`. That object exposes only the queue operations this service needs, such as `createAutoJob`, `persistQueue`, `pump`, and `isValidQuality`.

This is called **dependency injection**: auto-downloads is given a queue to use rather than creating a second queue or reaching into another file's private variables. This keeps one source of truth for downloads.

## Queue updates use Socket.IO

Think of HTTP as asking a question and getting one answer. That is a good fit for “add this video” or “show me settings.” Queue progress changes many times, so repeatedly asking the server “what changed?” would be wasteful. Instead, the browser keeps a Socket.IO connection open, like a phone line the server can use to send a new queue snapshot:

1. `server.js` attaches Socket.IO to the HTTP server and gives it to the queue service.
2. When a browser connects, the queue service immediately sends a `queue` snapshot.
3. As jobs change, the service batches quick progress changes for about 200 ms and then sends the latest snapshot. This avoids sending a separate message for every tiny progress event.
4. `public/app.js` listens for the `queue` event and renders the latest snapshot.
5. The Socket.IO client automatically reconnects after a connection loss; the UI displays connecting, connected, and error/reconnecting states.

Ordinary actions such as adding a download still use HTTP requests. Socket.IO is used to receive live queue state.

## The library and recommendations

The library service walks the configured download directory when the server starts, before it begins accepting requests. It expects channel folders, video folders, and media files, with optional JSON metadata and thumbnails. It converts those files into browser-friendly objects and keeps the index in memory rather than periodically rescanning the disk. Successful downloads, deletions, download-folder changes, and explicit `fresh=1` requests invalidate the cache so the next library request rebuilds it. The Refresh recommendations button only changes the feed seed and reuses the current in-memory index.

The server scans and indexes all saved videos so it can search and recommend from the complete library. The in-memory index keeps card and recommendation metadata, but does not retain description text or comment bodies. Those are read from the selected video’s files only when its details or comments are requested. The server does **not** send every full video record to the browser. On opening the web app, the browser requests 30 recommendation-card summaries. Scrolling near the bottom automatically requests the next page. Channel summaries are fetched only after the user opens Channels; they are also requested 30 at a time as the user scrolls. Search results and a selected channel’s videos load in pages as well. A video’s full description is fetched when it opens; saved comment text is fetched separately in pages of up to 20 as the user scrolls.

Useful endpoints in `server/services/library.js`:

- `GET /api/library?offset=0&limit=30` returns one page of channel summaries and a total count, not the videos inside those channels.
- `GET /api/library/search` searches saved items on the server and returns one page of summaries.
- `GET /api/library/channel` returns one page of summaries for a selected channel.
- `GET /api/feed` returns a shuffled page of recommended videos.
- `POST /api/library/video` returns full metadata for one selected video, excluding comment text.
- `POST /api/library/comments` returns one page of up to 20 saved comments for one selected video.
- `POST /api/related` ranks other library videos using shared title/tag words and categories, then returns up to 20 summaries. The browser sends watched IDs to exclude.
- `POST /api/library/delete` removes one saved video and invalidates the cache.

`public/player.js` displays the current video and asks for related videos to fill the Up next list. Watched IDs are stored in browser local storage so recommendations can avoid videos watched earlier.

## Stream while saving

Stream-and-save is still a normal queue job, so it waits for its turn and respects pause/concurrency:

1. The browser sends `POST /api/stream`.
2. The queue service creates a job marked `streamAndSave`.
3. When that job runs, the worker asks yt-dlp for a compatible single media format.
4. The worker starts ffmpeg to copy the media into a growing MP4 file while saving it.
5. The browser reads the growing file from `GET /api/stream/:id`.
6. When the job completes, the file is finalized and the library cache is invalidated.

This feature can fail for videos that do not offer a compatible combined format; the normal download path supports more format combinations.

## Data that persists between restarts

| File | What it stores |
| --- | --- |
| `config.json` | Download folder, concurrency, cookie settings, comment settings, stream-and-save, and schedule settings. |
| `queue.json` | Download jobs and queue pause state. |
| `queue.json.bak` | Previous valid queue snapshot for recovery. |
| `rules.json` | Auto-download rules and their scan statistics. |
| `rejected.json` | Video IDs explicitly removed/rejected. |
| Download folder | Video/audio, thumbnails, descriptions, metadata, channel data, and `archive.txt`. |
| Browser local storage | Watched video IDs, playback positions, sort choice, and a few player preferences. |

The server-side JSON files and the browser's local storage are different stores. Clearing browser data does not delete the server's queue or downloaded videos.

## A practical way to learn the code

Try these small reading exercises:

1. Search for `/api/search` in both `public/app.js` and `server/routes/search.js`. Identify the request body and response shape.
2. Search for `queue.createAutoJob` in `auto-downloads.js`. Follow it to `createAutoJob` and then `pump` in `download-queue.js`.
3. Find `scheduleQueueBroadcast` in the queue service and `queueSocket.on('queue', ...)` in `public/app.js`. Trace one progress update to the UI.
4. Find `saveChannelInfo` in `library.js` and note where the queue worker calls it after a successful download.
5. Pick one UI button in `public/index.html`, find its `id` in `public/app.js`, then follow its request to the server route.

To check a JavaScript file's syntax without starting a download:

```sh
node --check server.js
node --check server/services/auto-downloads.js
node --check public/app.js
```

Start the app with `npm start` after installing the dependencies listed in `package.json`. Download features also require yt-dlp and ffmpeg to be installed on the host. There is currently no test script in `package.json`, so syntax checks and careful feature smoke tests are useful first checks.

## If something goes wrong

- **A button seems to do nothing:** Check the browser console, then find the button's event handler in `public/app.js`.
- **An API request fails:** Use the browser Network panel to inspect the URL, request body, status, and response. Find that URL in `server/routes` or `server/services`.
- **A download is stuck or failed:** Look at the queue card and server console. Follow `pump()` in `download-queue.js`, then the corresponding operation in `download-worker.js`.
- **The library does not reflect a completed download:** Check that the worker calls `invalidateLibrary()` and that the expected files exist in the configured folder.
- **Queue data looks damaged:** The loader and recovery behavior are in `server/services/queue-store.js`; avoid manually editing queue JSON while the server is running.

The main learning habit is to follow one value at a time: where it is created, which function receives it, where it is saved or transformed, and how the result gets back to the screen.
