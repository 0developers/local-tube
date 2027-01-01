const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Readable } = require('stream');

function createDownloadWorker(dependencies) {
  const {
    cfg, YTDLP, YTDLP_ARGS, ytDlpArgs, FORMATS, childProcesses, pausing,
    streamState, jobs, saveChannelInfo, invalidateLibrary, persistQueue,
    scheduleQueueBroadcast, archivedIds, checkDisk, isQueuePaused, getServer,
  } = dependencies;

  function requestDiskCheck() {
    const pending = checkDisk(false);
    if (pending) pending.catch(error => console.error(`Disk-space check failed: ${error.message}`));
  }

  // Preferred dub first, then the normal (original audio) selector as fallback.
  function formatArgs(job) {
    const args = [...FORMATS[job.quality]];
    const lang = job.audioLang;
    if (!lang) return args;
    if (job.quality === 'audio') return ['-f', `ba[language^=${lang}]/b[language^=${lang}]/ba/b`, ...args];
    const h = /^\d+$/.test(job.quality) ? `[height<=${job.quality}]` : '';
    const l = `[language^=${lang}]`;
    args[1] = `bv*${h}[vcodec^=avc1]+ba${l}[acodec^=mp4a]/bv*${h}+ba${l}/b${h}${l}/${args[1]}`;
    return args;
  }

  // Separate pass, so a caption error (YouTube often rate-limits them) never fails the video.
  async function fetchCaptions(job, mediaFile) {
    const lang = job.captionLang;
    if (!lang || !mediaFile) return '';
    job.message = 'Fetching captions';
    scheduleQueueBroadcast();
    const langs = lang === 'orig' ? '.*-orig' : [lang, `${lang}-orig`, `${lang}-US`, `${lang}-GB`].join(',');
    const base = path.basename(mediaFile, path.extname(mediaFile)).replace(/%/g, '%%');
    try {
      await runJobCommand(job, [
        '--skip-download', '--write-subs', '--write-auto-subs', '--sub-langs', langs,
        '--sub-format', 'vtt/best', '--convert-subs', 'vtt', '--no-playlist', '--socket-timeout', '30',
        '-P', path.dirname(mediaFile), '-o', `${base}.%(ext)s`,
        `https://www.youtube.com/watch?v=${job.videoId}`,
      ], 3 * 60_000);
      return '';
    } catch (error) {
      return `Saved, but captions failed: ${error.message}`;
    } finally {
      pausing.delete(job.id);
    }
  }

  function downloadJob(job) {
    if (job.streamAndSave) return streamDownloadJob(job);
    return new Promise((resolve, reject) => {
      fs.mkdirSync(cfg.downloadDir, { recursive: true });
      const args = [
        ...formatArgs(job),
        '--write-info-json', '--write-description',
        ...(cfg.fetchComments ? ['--write-comments', '--extractor-args', `youtube:max_comments=${cfg.commentLimit}`] : ['--no-write-comments']),
        '--write-thumbnail', '--convert-thumbnails', 'jpg',
        '--embed-metadata', '--windows-filenames', '--trim-filenames', '150', // safe for exFAT/NTFS/FAT drives
        '--download-archive', path.join(cfg.downloadDir, 'archive.txt'),
        '--continue', '--retries', '3', '--fragment-retries', '3', '--extractor-retries', '3',
        '--retry-sleep', 'http:exp=1:60', '--retry-sleep', 'fragment:exp=1:60', '--socket-timeout', '60',
        '--newline', '--progress', '--no-playlist',
        '--progress-template', 'download:PROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(info.requested_formats.0.filesize,info.requested_formats.0.filesize_approx)s|%(info.requested_formats.0.filesize,info.requested_formats.0.filesize_approx)s|%(info.requested_formats.1.filesize,info.requested_formats.1.filesize_approx)s|%(info.requested_formats.1.filesize,info.requested_formats.1.filesize_approx)s|%(progress.filename)s',
        '--print', 'after_move:DONE|%(channel)s|%(channel_url)s|%(filepath)s',
        '-P', cfg.downloadDir,
        '-o', '%(channel)s/%(title).150B [%(id)s]/%(title).150B.%(ext)s',
        `https://www.youtube.com/watch?v=${job.videoId}`,
      ];
      const p = spawn(YTDLP, ytDlpArgs(args));
      p.stdout.setEncoding('utf8');
      p.stderr.setEncoding('utf8');
      childProcesses.set(job.id, p);
      let buf = '', errBuf = '', errLineBuf = '', doneInfo = null;
      const onLine = line => {
        if (line.startsWith('PROG|')) {
          const f = line.split('|'), [, pct, speed, eta] = f, num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
          const dl = num(f[4]), curTotal = num(f[5]) || num(f[6]), fname = f.slice(11).join('|');
          const st = streamState.get(job.id) || { base: 0, last: 0, fn: '' };
          if (st.fn && fname !== st.fn) st.base += st.last; // a new stream started (audio after video)
          st.fn = fname; st.last = dl; streamState.set(job.id, st);
          const p1 = num(f[7]) || num(f[8]), p2 = num(f[9]) || num(f[10]);
          const total = p1 && p2 ? p1 + p2 : p1 && !st.base && !curTotal ? p1 : st.base + (curTotal || dl);
          job.sizeDone = st.base + dl; job.sizeTotal = Math.max(total, job.sizeDone);
          job.progress = job.sizeTotal ? Math.min(100, (job.sizeDone / job.sizeTotal) * 100) : (parseFloat(pct) || job.progress);
          job.speed = speed.trim(); job.eta = eta.trim();
          job.error = ''; job.message = 'Downloading media';
          scheduleQueueBroadcast();
          requestDiskCheck();
        } else if (line.startsWith('DONE|')) {
          const [, channel, url, file] = line.split('|');
          doneInfo = { channel, url, file }; job.message = 'Saving channel information';
        }
      };
      p.stdout.on('data', d => { buf += d; const ls = buf.split('\n'); buf = ls.pop(); ls.forEach(onLine); });
      p.stderr.on('data', d => {
        errBuf = (errBuf + d.toString()).slice(-20000);
        errLineBuf += d.toString();
        const ls = errLineBuf.split('\n');
        errLineBuf = ls.pop();
        for (const line of ls) {
          const detail = line.trim();
          if (!detail) continue;
          if (/retrying|got error|unable to download/i.test(detail)) job.error = detail;
          if (/extract|downloading|fetch|comment|retry|metadata|api json/i.test(detail)) job.message = detail.slice(0, 240);
        }
      });
      p.on('error', e => reject(new Error(e.code === 'ENOENT'
        ? `${YTDLP} not found${YTDLP_ARGS.length ? ' (needed to run yt-dlp)' : ''}`
        : e.message)));
      p.on('close', async code => {
        childProcesses.delete(job.id);
        if (pausing.delete(job.id) && code !== 0) {
          job.status = isQueuePaused() ? 'paused' : 'queued'; job.speed = ''; job.eta = ''; job.error = '';
          persistQueue();
          return resolve();
        }
        if (code !== 0) return reject(new Error(errBuf.trim().split('\n').pop() || 'download failed'));
        if (!doneInfo && !archivedIds(cfg.downloadDir).has(job.videoId)) {
          return reject(new Error(errBuf.trim().split('\n').pop() || 'yt-dlp finished without saving this video'));
        }
        if (!doneInfo) {
          job.status = 'done'; job.progress = 100; job.error = ''; job.message = 'Already downloaded';
          persistQueue();
          return resolve();
        }
        try { await saveChannelInfo(path.dirname(path.dirname(doneInfo.file)), doneInfo.url); } catch {}
        const note = await fetchCaptions(job, doneInfo.file);
        if (job.cancelled) return resolve();
        job.message = note;
        job.status = 'done'; job.progress = 100; job.speed = ''; job.eta = ''; job.error = ''; streamState.delete(job.id); invalidateLibrary();
        if (job.sizeTotal) job.sizeDone = job.sizeTotal;
        persistQueue();
        resolve();
      });
    });
  }

  function runJobCommand(job, args, timeoutMs = 5 * 60_000) {
    return new Promise((resolve, reject) => {
      const child = spawn(YTDLP, ytDlpArgs(args));
      childProcesses.set(job.id, child);
      const timer = setTimeout(() => child.kill(), timeoutMs);
      child.stdout.setEncoding('utf8');
      child.on('close', () => clearTimeout(timer));
      let stdout = '', stderr = '', settled = false;
      child.stdout.on('data', data => { stdout += data.toString(); });
      child.stderr.on('data', data => { stderr = (stderr + data.toString()).slice(-20000); });
      child.on('error', error => {
        childProcesses.delete(job.id);
        if (settled) return;
        settled = true;
        reject(new Error(error.code === 'ENOENT'
          ? `${YTDLP} not found${YTDLP_ARGS.length ? ' (needed to run yt-dlp)' : ''}`
          : error.message));
      });
      child.on('close', code => {
        childProcesses.delete(job.id);
        if (settled) return;
        settled = true;
        if (code === 0) resolve(stdout);
        else reject(new Error(stderr.trim().split('\n').pop() || 'yt-dlp failed'));
      });
    });
  }

  function streamFormatSelector(quality, audioLang) {
    const l = audioLang ? `[language^=${audioLang}]` : '';
    if (quality === 'audio') return `${l ? `bestaudio${l}/` : ''}bestaudio[ext=m4a]/bestaudio`;
    const maxHeight = /^\d+$/.test(quality) ? `[height<=${quality}]` : '';
    return `${l ? `b[ext=mp4]${l}${maxHeight}/` : ''}b[ext=mp4][vcodec^=avc1][acodec^=mp4a]${maxHeight}/b[ext=mp4]${maxHeight}`;
  }

  function safeMediaName(value) {
    let name = String(value || 'Unknown').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').trim().slice(0, 150);
    if (!name || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) name = `_${name || 'Unknown'}`;
    return name;
  }

  async function streamDownloadJob(job) {
    const videoUrl = `https://www.youtube.com/watch?v=${job.videoId}`;
    job.message = 'Preparing stream format';
    const output = await runJobCommand(job, [
      '-J', '--no-warnings', '--no-playlist', '-f', streamFormatSelector(job.quality, job.audioLang), videoUrl,
    ]);
    if (job.cancelled) throw new Error('Stream job was cancelled');
    const info = JSON.parse(output);
    const selected = Array.isArray(info.requested_formats) && info.requested_formats.length
      ? info.requested_formats : Array.isArray(info.requested_downloads) && info.requested_downloads.length
        ? info.requested_downloads : [info];
    if (selected.length !== 1) {
      throw new Error('Stream-and-save requires a single combined media format; use normal Download for this video.');
    }
    const format = selected[0];
    const sourceUrl = format.url || info.url;
    if (!sourceUrl) throw new Error('yt-dlp did not return a stream URL');

    const title = String(info.title || job.title || job.videoId);
    const channel = String(info.channel || info.uploader || job.channel || 'Unknown');
    const titlePart = safeMediaName(title);
    const channelDir = path.join(cfg.downloadDir, safeMediaName(channel));
    const videoDir = path.join(channelDir, `${titlePart} [${job.videoId}]`);
    const extension = job.quality === 'audio' ? 'm4a' : 'mp4';
    const filePath = path.join(videoDir, `${titlePart}.${extension}`);
    const tempPath = `${filePath}.streaming.part`;
    fs.mkdirSync(videoDir, { recursive: true });
    if (fs.existsSync(filePath)) throw new Error('A file for this video already exists in the download folder');

    job.title = title;
    job.channel = channel;
    job.streamFilePath = filePath;
    job.streamTempPath = tempPath;
    job.streamSourceUrl = sourceUrl;
    job.streamSourceHeaders = format.http_headers || info.http_headers || {};
    job.streamGeneration = (job.streamGeneration || 0) + 1;
    job.sizeDone = 0;
    job.sizeTotal = Number(format.filesize || info.filesize || format.filesize_approx || info.filesize_approx) || 0;
    job.progress = 0;
    job.message = 'Streaming and saving';

    const metadata = {
      id: job.videoId, title, channel, channel_id: info.channel_id || null,
      channel_url: info.channel_url || info.uploader_url || null,
      webpage_url: info.webpage_url || videoUrl, description: info.description || '',
      upload_date: info.upload_date || null, duration: info.duration ?? null,
      view_count: info.view_count ?? null, like_count: info.like_count ?? null,
      comment_count: info.comment_count ?? null, tags: Array.isArray(info.tags) ? info.tags : [],
      categories: Array.isArray(info.categories) ? info.categories : [],
    };
    fs.writeFileSync(path.join(videoDir, `${titlePart}.info.json`), JSON.stringify(metadata, null, 2));
    fs.writeFileSync(path.join(videoDir, `${titlePart}.description`), metadata.description);

    const server = getServer();
    const address = server && server.address();
    if (!address) throw new Error('The server is not ready to start a stream');
    const sourceProxy = `http://127.0.0.1:${address.port}/api/stream-source/${job.id}`;
    const ffmpeg = spawn('ffmpeg', [
      '-hide_banner', '-loglevel', 'warning', '-rw_timeout', '60000000',
      '-i', sourceProxy,
      ...(job.quality === 'audio' ? ['-map', '0:a:0?'] : ['-map', '0:v:0?', '-map', '0:a:0?']),
      '-c', 'copy', '-movflags', '+frag_keyframe+empty_moov+default_base_moof',
      '-frag_duration', '1000000', '-flush_packets', '1', '-f', 'mp4', 'pipe:1',
    ], { windowsHide: true });
    childProcesses.set(job.id, ffmpeg);
    const fileOutput = fs.createWriteStream(tempPath, { flags: 'w' });
    let stderr = '', settled = false;

    await new Promise((resolve, reject) => {
      const fail = error => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      ffmpeg.stdout.on('data', chunk => {
        job.sizeDone += chunk.length;
        if (job.sizeTotal) job.progress = Math.min(99, job.sizeDone / job.sizeTotal * 100);
        job.speed = '';
        scheduleQueueBroadcast();
        requestDiskCheck();
      });
      ffmpeg.stderr.on('data', data => { stderr = (stderr + data.toString()).slice(-20000); });
      fileOutput.on('error', error => { ffmpeg.kill(); fail(error); });
      ffmpeg.on('error', error => {
        childProcesses.delete(job.id);
        fileOutput.destroy();
        fail(new Error(error.code === 'ENOENT' ? 'ffmpeg not found - install it first' : error.message));
      });
      ffmpeg.stdout.pipe(fileOutput);
      ffmpeg.on('close', code => {
        childProcesses.delete(job.id);
        const finish = async () => {
          if (settled) return;
          if (job.cancelled) {
            try { fs.unlinkSync(tempPath); } catch {}
            return fail(new Error('Stream job was cancelled'));
          }
          if (code !== 0 || pausing.has(job.id)) return fail(new Error(stderr.trim().split('\n').pop() || 'ffmpeg stream failed'));
          if (!job.sizeDone) return fail(new Error('The stream returned no media data'));
          try {
            fs.renameSync(tempPath, filePath);
            const archivePath = path.join(cfg.downloadDir, 'archive.txt');
            const archive = fs.existsSync(archivePath) ? fs.readFileSync(archivePath, 'utf8') : '';
            if (!archivedIds(cfg.downloadDir).has(job.videoId)) {
              fs.appendFileSync(archivePath, `${archive && !archive.endsWith('\n') ? '\n' : ''}youtube ${job.videoId}\n`);
            }
            try { await saveChannelInfo(channelDir, metadata.channel_url); } catch {}
            const note = await fetchCaptions(job, filePath);
            job.status = 'done';
            job.progress = 100;
            job.speed = '';
            job.eta = '';
            job.error = '';
            job.message = note || 'Stream saved to library';
            invalidateLibrary();
            persistQueue();
            settled = true;
            resolve();
          } catch (error) {
            fail(error);
          }
        };
        if (fileOutput.writableFinished) finish();
        else {
          fileOutput.once('finish', finish);
          if (!fileOutput.writableEnded) fileOutput.end();
        }
      });
    });
  }

  function streamGrowingFile(job, req, res) {
    let position = 0, timer = null, reader = null, generation = job.streamGeneration || 0;
    const cleanup = () => { clearTimeout(timer); if (reader) reader.destroy(); };
    res.on('close', cleanup);
    res.setHeader('Content-Type', job.quality === 'audio' ? 'audio/mp4' : 'video/mp4');
    res.setHeader('Cache-Control', 'no-store');
    const pump = () => {
      if (res.destroyed) return;
      if (generation !== (job.streamGeneration || 0)) {
        if (position) return res.end();
        generation = job.streamGeneration || 0;
      }
      const file = job.streamTempPath && fs.existsSync(job.streamTempPath)
        ? job.streamTempPath : job.streamFilePath && fs.existsSync(job.streamFilePath) ? job.streamFilePath : null;
      if (file) {
        const size = fs.statSync(file).size;
        if (size > position) {
          reader = fs.createReadStream(file, { start: position, end: size - 1 });
          reader.on('data', chunk => { position += chunk.length; });
          reader.on('error', error => { if (!res.destroyed) res.destroy(error); });
          reader.on('end', () => { reader = null; pump(); });
          reader.pipe(res, { end: false });
          return;
        }
      }
      if (job.status === 'done') return res.end();
      if (job.status === 'paused' || job.status === 'error' || job.cancelled) {
        if (position) return res.end();
        return res.status(job.status === 'error' ? 502 : 409).json({ error: job.error || 'Stream is not running' });
      }
      timer = setTimeout(pump, 100);
    };
    pump();
  }

  async function proxyStreamSource(req, res) {
    const address = req.socket.remoteAddress || '';
    if (address !== '127.0.0.1' && address !== '::1' && !address.startsWith('::ffff:127.')) {
      return res.status(403).end('Local stream proxy only');
    }
    const job = jobs.find(candidate => candidate.id === Number(req.params.id) && candidate.streamAndSave);
    if (!job || !job.streamSourceUrl) return res.status(404).end('Stream source unavailable');
    const headers = {};
    for (const [name, value] of Object.entries(job.streamSourceHeaders || {})) {
      if (/^(accept|accept-language|user-agent|referer|origin|cookie|authorization)$/i.test(name) && typeof value === 'string') {
        headers[name] = value;
      }
    }
    headers['Accept-Encoding'] = 'identity';
    if (req.headers.range) headers.Range = req.headers.range;
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    try {
      const upstream = await fetch(job.streamSourceUrl, { method: req.method, headers, signal: controller.signal });
      res.status(upstream.status);
      for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
        const value = upstream.headers.get(name);
        if (value) res.setHeader(name, value);
      }
      if (req.method === 'HEAD' || !upstream.body) return res.end();
      const body = Readable.fromWeb(upstream.body);
      body.on('error', error => { if (!res.destroyed) res.destroy(error); });
      body.pipe(res);
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy(error);
      res.status(502).end(`Upstream stream failed: ${error.message}`);
    }
  }

  // ---------- disk guard ----------

  return { downloadJob, streamGrowingFile, proxyStreamSource };
}

module.exports = { createDownloadWorker };
