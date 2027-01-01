const fs = require('fs');
const path = require('path');
const os = require('os');
const { createQueueStore } = require('./queue-store');
const { createDownloadWorker } = require('./download-worker');

function createDownloadQueue(dependencies) {
  const {
    app, projectDir, cfg, YTDLP, YTDLP_ARGS, ytDlpArgs, run, freeSpace,
    archivedIds, downloadedIds, addRejectedMany, saveCfg, saveChannelInfo, invalidateLibrary, addRejected, wrap,
  } = dependencies;
  let queueServer = null;

  // ---------- download queue ----------
  const jobs = [];
  const QUEUE_FILE = path.join(projectDir, 'queue.json');
  const queueStore = createQueueStore(QUEUE_FILE);
  const childProcesses = new Map();
  const pausing = new Set();
  let queueIo = null, queueBroadcastTimer = null;
  const MAX_JOB_ATTEMPTS = 3;
  const RETRY_DELAY_MS = 60_000;
  let nextId = 1, active = 0, queuePaused = false, pumpTimer = null, schedulePaused = false;
  const streamState = new Map(); // per-job bookkeeping so video+audio streams add up to one total
  const FORMATS = {
    best: ['-f', 'bv*[vcodec^=avc1]+ba[acodec^=mp4a]/b[ext=mp4]/bv*+ba/b', '--merge-output-format', 'mp4'],
    1080: ['-f', 'bv*[height<=1080][vcodec^=avc1]+ba[acodec^=mp4a]/b[height<=1080][ext=mp4]/bv*[height<=1080]+ba/b[height<=1080]', '--merge-output-format', 'mp4'],
    720: ['-f', 'bv*[height<=720][vcodec^=avc1]+ba[acodec^=mp4a]/b[height<=720][ext=mp4]/bv*[height<=720]+ba/b[height<=720]', '--merge-output-format', 'mp4'],
    480: ['-f', 'bv*[height<=480][vcodec^=avc1]+ba[acodec^=mp4a]/b[height<=480][ext=mp4]/bv*[height<=480]+ba/b[height<=480]', '--merge-output-format', 'mp4'],
    audio: ['-x', '--audio-format', 'm4a'],
  };

  function persistQueue() {
    const saved = {
      paused: queuePaused,
      nextId,
      jobs: jobs.map(job => ({
        id: job.id,
        videoId: job.videoId,
        title: job.title,
        channel: job.channel,
        quality: job.quality,
        status: job.status,
        progress: job.progress,
        speed: job.speed,
        eta: job.eta,
        error: job.error,
        message: job.message,
        attempts: job.attempts,
        retryAfter: job.retryAfter,
        streamAndSave: job.streamAndSave,
        auto: job.auto,
        audioLang: job.audioLang,
        captionLang: job.captionLang,
      })),
    };
    try {
      queueStore.save(saved);
    } catch (error) {
      console.error(`Could not save the queue: ${error.message}`);
    }
    scheduleQueueBroadcast();
  }

  const downloadWorker = createDownloadWorker({
    cfg,
    YTDLP,
    YTDLP_ARGS,
    ytDlpArgs,
    FORMATS,
    childProcesses,
    pausing,
    streamState,
    jobs,
    saveChannelInfo,
    invalidateLibrary,
    persistQueue,
    scheduleQueueBroadcast,
    archivedIds,
    checkDisk,
    isQueuePaused: () => queuePaused,
    getServer: () => queueServer,
  });

  function queueSnapshot() {
    const counts = { queued: 0, downloading: 0, paused: 0, done: 0, error: 0 };
    for (const job of jobs) counts[job.status] = (counts[job.status] || 0) + 1;
    const rank = { downloading: 0, error: 1, paused: 2, queued: 3, done: 4 };
    const list = jobs.length <= 150 ? jobs : [...jobs].sort((a, b) => rank[a.status] - rank[b.status]).slice(0, 150);
    const publicJobs = list.map(({ id, videoId, title, channel, quality, status, progress, speed, eta, error, message,
      attempts, sizeDone, sizeTotal, streamAndSave }) => ({
      id, videoId, title, channel, quality, status, progress, speed, eta, error, message, attempts,
      sizeDone, sizeTotal, streamAndSave,
    }));
    return { paused: queuePaused, lowDisk, diskError, counts, total: jobs.length, jobs: publicJobs };
  }

  function broadcastQueue() {
    if (!queueIo || queueIo.engine.clientsCount === 0) return;
    queueIo.emit('queue', queueSnapshot());
  }

  function scheduleQueueBroadcast() {
    if (!queueIo || queueIo.engine.clientsCount === 0 || queueBroadcastTimer) return;
    queueBroadcastTimer = setTimeout(() => {
      queueBroadcastTimer = null;
      broadcastQueue();
    }, 200);
  }

  function loadQueue() {
    const saved = queueStore.load();
    if (!saved) return;
    queuePaused = saved.paused === true;
    const statuses = new Set(['queued', 'downloading', 'paused', 'done', 'error']);
    for (const job of saved.jobs) {
      if (!Number.isInteger(job.id) || !/^[\w-]{11}$/.test(String(job.videoId || ''))) continue;
      jobs.push({
        id: job.id,
        videoId: job.videoId,
        title: String(job.title || job.videoId),
        channel: String(job.channel || ''),
        quality: FORMATS[job.quality] ? job.quality : '720',
        status: job.status === 'downloading' ? 'queued' : statuses.has(job.status) ? job.status : 'queued',
        progress: Math.max(0, Math.min(100, Number(job.progress) || 0)),
        speed: String(job.speed || ''),
        eta: String(job.eta || ''),
        error: String(job.error || ''),
        message: String(job.message || ''),
        attempts: Math.max(0, Math.floor(Number(job.attempts) || 0)),
        retryAfter: Math.max(0, Number(job.retryAfter) || 0),
        streamAndSave: job.streamAndSave === true,
        auto: job.auto,
        audioLang: String(job.audioLang || ''),
        captionLang: String(job.captionLang || ''),
      });
    }
    nextId = Math.max(Number(saved.nextId) || 1, ...jobs.map(job => job.id + 1));
  }

  const KEEP_ORDER = { downloading: 0, paused: 1, queued: 2, error: 3, done: 4 };
  function cancelJobs(doomed) {
    for (const job of doomed) {
      job.cancelled = true;
      jobs.splice(jobs.indexOf(job), 1);
      const child = childProcesses.get(job.id);
      if (child) child.kill('SIGINT');
    }
  }
  function removeDuplicates() {
    const kept = new Set();
    const doomed = [];
    for (const job of [...jobs].sort((a, b) => KEEP_ORDER[a.status] - KEEP_ORDER[b.status])) {
      if (kept.has(job.videoId)) doomed.push(job);
      else kept.add(job.videoId);
    }
    // Also drop waiting or failed jobs for videos that are already saved.
    const have = downloadedIds();
    for (const job of jobs) {
      if (['queued', 'error'].includes(job.status) && !job.progress && have.has(job.videoId) && !doomed.includes(job)) doomed.push(job);
    }
    cancelJobs(doomed);
    return doomed.length;
  }

  loadQueue();

  app.post('/api/jobs/dedupe', wrap(async (req, res) => {
    const removed = removeDuplicates();
    if (removed) persistQueue();
    res.json({ ok: true, removed });
  }));
  app.post('/api/jobs/clear-all', wrap(async (req, res) => {
    const doomed = [...jobs];
    // Same rule as removing one item: auto-download must not re-add it.
    addRejectedMany(doomed.filter(job => job.status !== 'done').map(job => job.videoId));
    cancelJobs(doomed);
    persistQueue();
    res.json({ ok: true, removed: doomed.length });
  }));

  app.post('/api/download', wrap(async (req, res) => {
    const q = FORMATS[req.body.quality] ? req.body.quality : '720';
    const have = downloadedIds();
    let added = 0, skipped = 0;
    for (const it of req.body.items || []) {
      if (!/^[\w-]{11}$/.test(it.id)) continue;
      if (have.has(it.id) || jobs.some(j => j.videoId === it.id && ['queued', 'downloading', 'paused'].includes(j.status))) {
        skipped++;
        continue;
      }
      // Replace old failed/finished entries instead of stacking a second copy.
      cancelJobs(jobs.filter(j => j.videoId === it.id));
      jobs.push({ id: nextId++, videoId: it.id, title: it.title || it.id, channel: it.channel, quality: q,
        audioLang: cfg.audioLang, captionLang: cfg.captionLang,
        status: 'queued', progress: 0, speed: '', eta: '', error: '', message: '', attempts: 0, retryAfter: 0 });
      added++;
    }
    persistQueue();
    pump();
    res.json({ ok: true, added, skipped });
  }));

  app.post('/api/stream', wrap(async (req, res) => {
    if (!cfg.streamAndSaveEnabled) throw new Error('Enable stream-and-save in Settings first');
    const videoId = String(req.body.videoId || '');
    if (!/^[\w-]{11}$/.test(videoId)) throw new Error('Invalid video ID');
    const existing = jobs.find(job => job.videoId === videoId && ['queued', 'downloading', 'paused'].includes(job.status));
    if (existing) {
      if (existing.streamAndSave) return res.json({ jobId: existing.id });
      throw new Error('This video is already in the download queue');
    }
    if (downloadedIds().has(videoId)) throw new Error('This video is already in your library');
    const quality = FORMATS[req.body.quality] ? req.body.quality : '720';
    const job = {
      id: nextId++, videoId, title: String(req.body.title || videoId).slice(0, 500),
      channel: String(req.body.channel || '').slice(0, 200), quality,
      status: 'queued', progress: 0, speed: '', eta: '', error: '', message: 'Waiting in download queue',
      attempts: 0, retryAfter: 0, streamAndSave: true,
      audioLang: cfg.audioLang, captionLang: cfg.captionLang,
    };
    cancelJobs(jobs.filter(j => j.videoId === videoId));
    jobs.push(job);
    persistQueue();
    pump();
    res.json({ jobId: job.id });
  }));
  app.get('/api/stream/:id', (req, res) => {
    const job = jobs.find(candidate => candidate.id === Number(req.params.id) && candidate.streamAndSave);
    if (!job) return res.status(404).json({ error: 'Stream job not found' });
    if (job.status === 'done' && job.streamFilePath && fs.existsSync(job.streamFilePath)) {
      return res.sendFile(job.streamFilePath);
    }
    downloadWorker.streamGrowingFile(job, req, res);
  });
  app.get('/api/stream-source/:id', downloadWorker.proxyStreamSource);
  app.head('/api/stream-source/:id', downloadWorker.proxyStreamSource);

  app.post('/api/jobs/clear', (req, res) => {
    for (let i = jobs.length - 1; i >= 0; i--) if (['done', 'error'].includes(jobs[i].status)) jobs.splice(i, 1);
    persistQueue();
    res.json({ ok: true });
  });
  app.post('/api/jobs/retry-failed', (req, res) => {
    let retried = 0;
    for (const job of jobs) {
      if (job.status !== 'error') continue;
      job.status = 'queued';
      job.error = '';
      job.speed = '';
      job.eta = '';
      job.message = '';
      job.attempts = 0;
      job.retryAfter = 0;
      retried++;
    }
    if (retried) {
      persistQueue();
      pump();
    }
    res.json({ ok: true, retried });
  });
  app.post('/api/jobs/remove', wrap(async (req, res) => {
    const i = jobs.findIndex(j => j.id === Number(req.body.id));
    if (i < 0) throw new Error('Job not found');
    const [job] = jobs.splice(i, 1);
    job.cancelled = true;
    addRejected(job.videoId); // auto-download must not re-add something you removed
    const child = childProcesses.get(job.id);
    if (child) child.kill('SIGINT');
    persistQueue();
    res.json({ ok: true });
  }));

  function pauseQueueNow() {
    queuePaused = true;
    for (const job of jobs) {
      if (job.status !== 'downloading') continue;
      const child = childProcesses.get(job.id);
      if (!child) {
        job.status = 'paused';
        continue;
      }
      if (child.kill('SIGINT')) pausing.add(job.id);
    }
    persistQueue();
  }

  function resumeQueueNow() {
    queuePaused = false;
    for (const job of jobs) if (job.status === 'paused') job.status = 'queued';
    persistQueue();
    pump();
  }

  app.post('/api/jobs/pause', wrap(async (req, res) => {
    pauseQueueNow();
    res.json({ ok: true, paused: queuePaused });
  }));
  app.post('/api/jobs/resume', wrap(async (req, res) => {
    resumeQueueNow();
    res.json({ ok: true, paused: queuePaused });
  }));

  function scheduleTick() {
    if (!cfg.scheduleEnabled) return;
    const now = Date.now();
    const startAt = Date.parse(cfg.scheduleStartAt);
    const stopAt = Date.parse(cfg.scheduleStopAt);
    if (cfg.scheduleStatus === 'pending') {
      if (now >= stopAt) {
        cfg.scheduleEnabled = false;
        cfg.scheduleStatus = 'completed';
        schedulePaused = false;
        saveCfg();
        pauseQueueNow();
        return;
      }
      if (now >= startAt) {
        cfg.scheduleStatus = 'running';
        schedulePaused = false;
        saveCfg();
        if (queuePaused) resumeQueueNow();
        else pump();
        return;
      }
      if (!queuePaused) pauseQueueNow();
      schedulePaused = true;
      return;
    }
    if (cfg.scheduleStatus === 'running' && now >= stopAt) {
      cfg.scheduleEnabled = false;
      cfg.scheduleStatus = 'completed';
      schedulePaused = false;
      saveCfg();
      pauseQueueNow();
    }
  }

  function pump() {
    if (queuePaused || lowDisk || active >= cfg.concurrency
      || (cfg.scheduleEnabled && (cfg.scheduleStatus !== 'running' || Date.now() >= Date.parse(cfg.scheduleStopAt)))) return;
    if (pumpTimer) {
      clearTimeout(pumpTimer);
      pumpTimer = null;
    }
    while (active < cfg.concurrency) {
      const now = Date.now();
      const job = jobs.find(j => j.status === 'queued' && j.retryAfter <= now);
      if (!job) {
        const nextRetry = jobs
          .filter(j => j.status === 'queued' && j.retryAfter > now)
          .reduce((earliest, j) => Math.min(earliest, j.retryAfter), Infinity);
        if (Number.isFinite(nextRetry)) {
          pumpTimer = setTimeout(() => { pumpTimer = null; pump(); }, Math.max(1, nextRetry - now));
          if (typeof pumpTimer.unref === 'function') pumpTimer.unref();
        }
        return;
      }
      if (!job.streamAndSave && !job.attempts && !job.progress && downloadedIds().has(job.videoId)) {
        Object.assign(job, { status: 'done', progress: 100, error: '', message: 'Already in your library' });
        persistQueue();
        continue;
      }
      active++;
      job.status = 'downloading';
      job.error = '';
      job.message = 'Starting yt-dlp…';
      job.attempts++;
      job.retryAfter = 0;
      persistQueue();
      downloadWorker.downloadJob(job).catch(e => {
        if (job.cancelled) { persistQueue(); return; }
        if (pausing.delete(job.id)) {
          job.status = queuePaused ? 'paused' : 'queued';
          job.error = '';
          job.speed = '';
          job.eta = '';
        } else {
          const message = e.message;
          const needsCookies = /sign in to confirm|not a bot|--cookies-from-browser|--cookies for the authentication/i.test(message);
          const noFormats = /requested format is not available/i.test(message);
          // Carrying on after a bot check only fails the rest and makes the block worse.
          const botBlocked = /not a bot/i.test(message);
          if (botBlocked) queuePaused = true;
          job.error = needsCookies
            ? `YouTube requires a valid signed-in session. Check Storage, refresh/export cookies from a browser signed in to YouTube, save the cookie setting, then use Retry failed.${botBlocked ? ' The queue is paused: press Resume afterwards.' : ''} ${message}`
            : noFormats
              ? `YouTube returned no downloadable video/audio formats. If cookies are configured, try disabling them in Storage for public videos, then use Retry failed. ${message}`
              : message;
          if (!needsCookies && job.attempts < MAX_JOB_ATTEMPTS) {
            job.status = 'queued';
            job.retryAfter = Date.now() + RETRY_DELAY_MS;
            job.speed = '';
            job.eta = '';
            jobs.splice(jobs.indexOf(job), 1);
            jobs.push(job);
            job.error = `Attempt ${job.attempts}/${MAX_JOB_ATTEMPTS} failed; retrying after the rest of the queue. ${message}`;
          } else {
            job.status = 'error';
            job.retryAfter = 0;
          }
        }
        persistQueue();
      }).finally(() => { active--; pump(); });
    }
  }

  let lowDisk = false;
  let diskError = '';
  let lastDiskCheck = 0;
  let diskCheckInFlight = null;
  function stopDownloadsForDiskLimit() {
    let interrupted = false;
    for (const job of jobs) {
      if (job.status !== 'downloading') continue;
      const child = childProcesses.get(job.id);
      if (child && child.kill('SIGINT')) {
        pausing.add(job.id);
        interrupted = true;
      }
    }
    if (interrupted) persistQueue();
  }

  async function checkDisk(force = true) {
    if (diskCheckInFlight) return diskCheckInFlight;
    const now = Date.now();
    if (!force && now - lastDiskCheck < 1000) return;
    lastDiskCheck = now;
    diskCheckInFlight = (async () => {
      const wasLowDisk = lowDisk;
      const previousError = diskError;
      try {
        const directory = fs.existsSync(cfg.downloadDir) ? cfg.downloadDir : os.homedir();
        const space = await freeSpace(run, directory);
        diskError = '';
        lowDisk = cfg.minFreeGB > 0 && space.freeGB <= cfg.minFreeGB;
      } catch (error) {
        diskError = error.message;
        lowDisk = cfg.minFreeGB > 0;
      }

      if (!wasLowDisk && lowDisk) {
        try {
          stopDownloadsForDiskLimit();
        } catch (error) {
          console.error(`Could not persist the queue after reaching the free-space limit: ${error.message}`);
          scheduleQueueBroadcast();
        }
      }
      if (wasLowDisk && !lowDisk) pump();
      if (wasLowDisk !== lowDisk || previousError !== diskError) scheduleQueueBroadcast();
      return { lowDisk, diskError };
    })();

    try {
      return await diskCheckInFlight;
    } finally {
      diskCheckInFlight = null;
    }
  }

  function createAutoJob(job) {
    const queuedJob = {
      id: nextId++,
      status: 'queued',
      progress: 0,
      speed: '',
      eta: '',
      error: '',
      message: '',
      attempts: 0,
      retryAfter: 0,
      audioLang: cfg.audioLang,
      captionLang: cfg.captionLang,
      ...job,
    };
    jobs.push(queuedJob);
    return queuedJob;
  }

  function attachSocket(io) {
    queueIo = io;
    io.on('connection', socket => socket.emit('queue', queueSnapshot()));
  }

  function start() {
    const scheduleTimer = setInterval(scheduleTick, 1000);
    if (typeof scheduleTimer.unref === 'function') scheduleTimer.unref();
    const diskTimer = setInterval(checkDisk, 3000);
    if (typeof diskTimer.unref === 'function') diskTimer.unref();
    scheduleTick();
    return checkDisk().then(() => pump());
  }

  return {
    jobs,
    get schedulePaused() { return schedulePaused; },
    createAutoJob,
    isValidQuality: quality => Boolean(FORMATS[quality]),
    persistQueue,
    pump,
    checkDisk,
    scheduleTick,
    resumeQueueNow,
    releaseSchedulePause() {
      schedulePaused = false;
      resumeQueueNow();
    },
    attachServer(server) { queueServer = server; },
    attachSocket,
    start,
  };
}

module.exports = { createDownloadQueue };
