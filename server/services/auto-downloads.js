const fs = require('fs');
const path = require('path');
const { writeAtomically } = require('./queue-store').createQueueStore('');

function createAutoDownloads(dependencies) {
  const {
    app,
    projectDir,
    cfg,
    run,
    YTDLP,
    ytDlpArgs,
    normalizeChannel,
    downloadedIds: getDownloadedIds,
    rejectedStore,
    queue,
    wrap,
  } = dependencies;
  const rulesFile = path.join(projectDir, 'rules.json');

  let rules = [];
  let ruleSequence = 1;
  let scanChain = Promise.resolve();

  try {
    const saved = JSON.parse(fs.readFileSync(rulesFile, 'utf8'));
    rules = saved.rules || [];
    ruleSequence = saved.seq || 1;
  } catch {}

  rules.forEach(rule => {
    if (rule.status !== 'error') rule.status = 'idle';
  });

  function saveRules() {
    writeAtomically(rulesFile, JSON.stringify({ seq: ruleSequence, rules }, null, 2));
  }

  async function scanRule(rule) {
    rule.status = 'scanning';
    rule.error = '';
    saveRules();

    try {
      const channels = (rule.channels || []).map(normalizeChannel);
      const topic = rule.topic || '';
      const depth = rule.depth || 300;
      const sources = /^https?:\/\//i.test(topic)
        ? [{ src: topic }]
        : channels.length
          ? channels.map(channel => ({
            src: topic
              ? `${channel}/search?query=${encodeURIComponent(topic)}`
              : `${channel}/videos`,
            cap: topic ? depth : undefined,
          }))
          : [{ src: `ytsearch${depth}:${topic}` }];
      const downloadedIds = getDownloadedIds();
      const queuedIds = new Set(queue.jobs.map(job => job.videoId));
      let found = 0;
      let added = 0;
      let failed = 0;
      let lastError = '';

      for (const { src, cap } of sources) {
        try {
          const output = await run(YTDLP, ytDlpArgs([
            '-J',
            '--flat-playlist',
            ...(cap ? ['--playlist-end', String(cap)] : []),
            '--no-warnings',
            src,
          ]));
          const data = JSON.parse(output);
          const entries = data.entries || (data.id ? [data] : []);

          for (const entry of entries) {
            if (!entry || !/^[\w-]{11}$/.test(entry.id || '')) continue;
            found++;
            const duration = entry.duration;
            if (duration && (
              (rule.skipShorts && duration <= 60)
              || (rule.minMin && duration < rule.minMin * 60)
              || (rule.maxMin && duration > rule.maxMin * 60)
            )) continue;
            if (downloadedIds.has(entry.id) || rejectedStore.has(entry.id) || queuedIds.has(entry.id)) continue;

            queuedIds.add(entry.id);
            queue.createAutoJob({
              videoId: entry.id,
              title: entry.title || entry.id,
              channel: entry.channel || entry.uploader || data.channel || data.uploader || '',
              quality: rule.quality,
              auto: rule.id,
            });
            added++;
          }

          if (added) {
            queue.persistQueue();
            queue.pump();
          }
        } catch (error) {
          failed++;
          lastError = error.message;
        }
      }

      rule.lastScan = Date.now();
      rule.lastFound = found;
      rule.lastAdded = added;
      rule.totalAdded = (rule.totalAdded || 0) + added;
      rule.status = failed === sources.length ? 'error' : 'idle';
      rule.error = failed ? lastError : '';
    } catch (error) {
      rule.status = 'error';
      rule.error = error.message;
      rule.lastScan = Date.now();
    }

    saveRules();
  }

  function queueScan(rule) {
    if (['waiting', 'scanning'].includes(rule.status)) return;
    rule.status = 'waiting';
    saveRules();
    scanChain = scanChain.then(() => scanRule(rule)).catch(() => {});
  }

  function autoTick() {
    const now = Date.now();
    for (const rule of rules) {
      if (!rule.enabled || ['waiting', 'scanning'].includes(rule.status)) continue;
      if (!rule.lastScan || (rule.everyHours > 0 && now - rule.lastScan >= rule.everyHours * 3600e3)) {
        queueScan(rule);
      }
    }
  }

  function findRule(id) {
    const rule = rules.find(candidate => candidate.id === Number(id));
    if (!rule) throw new Error('Rule not found');
    return rule;
  }

  app.get('/api/rules', (req, res) => res.json(rules));

  app.post('/api/rules', wrap(async (req, res) => {
    const list = values => (values || []).map(value => String(value).trim()).filter(Boolean);
    const topics = list(req.body.topics);
    const channels = list(req.body.channels);
    if (!topics.length && !channels.length) throw new Error('Enter at least one topic or channel');

    const baseRule = {
      quality: queue.isValidQuality(req.body.quality) ? req.body.quality : '720',
      everyHours: Math.max(0, Math.min(168, Number(req.body.everyHours) || 0)),
      depth: Math.min(1000, Math.max(10, Number(req.body.depth) || 300)),
      skipShorts: req.body.skipShorts !== false,
      minMin: Number(req.body.minMin) || 0,
      maxMin: Number(req.body.maxMin) || 0,
      enabled: true,
      status: 'idle',
      lastScan: 0,
      lastFound: 0,
      lastAdded: 0,
      totalAdded: 0,
      error: '',
    };

    if (topics.length) {
      topics.forEach(topic => rules.push({ id: ruleSequence++, topic, channels, ...baseRule }));
    } else {
      channels.forEach(channel => rules.push({
        id: ruleSequence++,
        topic: '',
        channels: [channel],
        ...baseRule,
      }));
    }

    saveRules();
    autoTick();
    res.json({ ok: true });
  }));

  app.post('/api/rules/toggle', wrap(async (req, res) => {
    const rule = findRule(req.body.id);
    rule.enabled = !rule.enabled;
    saveRules();
    if (rule.enabled) autoTick();
    res.json({ ok: true });
  }));

  app.post('/api/rules/scan', wrap(async (req, res) => {
    queueScan(findRule(req.body.id));
    res.json({ ok: true });
  }));

  app.post('/api/rules/delete', wrap(async (req, res) => {
    const rule = findRule(req.body.id);
    rules.splice(rules.indexOf(rule), 1);
    saveRules();

    for (let index = queue.jobs.length - 1; index >= 0; index--) {
      const job = queue.jobs[index];
      if (job.auto === rule.id && job.status === 'queued') queue.jobs.splice(index, 1);
    }

    queue.persistQueue();
    res.json({ ok: true });
  }));

  function start() {
    autoTick();
    const timer = setInterval(autoTick, 60000);
    if (typeof timer.unref === 'function') timer.unref();
  }

  return { start };
}

module.exports = { createAutoDownloads };
