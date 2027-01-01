function registerSearchRoutes(app, dependencies) {
  const { cfg, run, YTDLP, ytDlpArgs, normalizeChannel, downloadedIds, queue, wrap } = dependencies;

  app.post('/api/status', wrap(async (req, res) => {
    const downloaded = downloadedIds();
    const queued = new Set(queue.jobs.filter(job => !['error', 'done'].includes(job.status)).map(job => job.videoId));
    const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).slice(0, 2000);
    res.json({ downloaded: ids.filter(id => downloaded.has(id)), queued: ids.filter(id => queued.has(id)) });
  }));

  app.post('/api/search', wrap(async (req, res) => {
    const topic = String(req.body.topic || '').trim();
    const limit = Math.min(250, Math.max(1, +req.body.limit || 10));
    const channels = (req.body.channels || [])
      .map(String)
      .filter(channel => channel.trim())
      .map(normalizeChannel);

    if (!topic && !channels.length) throw new Error('Enter a topic and/or at least one channel');

    const isUrl = /^https?:\/\//i.test(topic);
    const sources = isUrl
      ? [topic]
      : channels.length
        ? channels.map(channel => (
          topic ? `${channel}/search?query=${encodeURIComponent(topic)}` : `${channel}/videos`
        ))
        : [`ytsearch${limit}:${topic}`];

    const results = await Promise.allSettled(sources.map(async source => {
      const output = await run(YTDLP, ytDlpArgs([
        '-J',
        '--flat-playlist',
        '--playlist-end',
        String(limit),
        '--no-warnings',
        source,
      ]), { timeoutMs: 180_000 });
      const data = JSON.parse(output);
      const entries = data.entries || (data.id ? [data] : []);
      return entries
        .filter(entry => entry && entry.id && /^[\w-]{11}$/.test(entry.id))
        .map(entry => ({
          id: entry.id,
          title: entry.title,
          duration: entry.duration,
          views: entry.view_count ?? null,
          channel: entry.channel || entry.uploader || data.channel || data.uploader || 'Unknown',
          channelId: entry.channel_id || data.channel_id || null,
          channelUrl: entry.channel_url || data.channel_url || entry.uploader_url || data.uploader_url || null,
          thumb: `https://i.ytimg.com/vi/${entry.id}/mqdefault.jpg`,
        }));
    }));

    const seen = new Set();
    const items = [];
    const errors = [];
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        for (const item of result.value) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          items.push(item);
        }
      } else {
        errors.push(`${sources[index]}: ${result.reason.message}`);
      }
    });

    const downloaded = downloadedIds();
    const queued = new Set(queue.jobs.filter(job => job.status !== 'error').map(job => job.videoId));
    items.forEach(item => {
      item.downloaded = downloaded.has(item.id);
      item.queued = queued.has(item.id);
    });
    res.json({ items, errors, streamAndSaveEnabled: cfg.streamAndSaveEnabled });
  }));
}

module.exports = { registerSearchRoutes };
