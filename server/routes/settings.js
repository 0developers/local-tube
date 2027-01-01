const fs = require('fs');
const os = require('os');
const path = require('path');

function registerSettingsRoutes(app, dependencies) {
  const {
    cfg,
    projectDir,
    run,
    YTDLP,
    YTDLP_ARGS,
    wrap,
    cookiesFileWarning,
    COOKIE_BROWSERS,
    MAX_COMMENT_LIMIT,
    isValidTime,
    nextScheduleWindow,
    saveCfg,
    queue,
    invalidateLibrary,
    freeSpace,
  } = dependencies;

  app.get('/api/settings', wrap(async (req, res) => {
    let version = null;
    let space = null;
    let spaceError = '';
    try {
      version = (await run(YTDLP, [...YTDLP_ARGS, '--version'])).trim();
    } catch (error) {
      version = `MISSING: ${error.message}`;
    }
    try {
      space = await freeSpace(fs.existsSync(cfg.downloadDir) ? cfg.downloadDir : os.homedir());
    } catch (error) {
      spaceError = error.message;
    }

    res.json({
      ...cfg,
      cookiesFileWarning: cookiesFileWarning(cfg.cookiesFile),
      version,
      space,
      spaceError,
    });
  }));

  app.post('/api/settings', wrap(async (req, res) => {
    const cookiesBrowser = String(req.body.cookiesBrowser ?? cfg.cookiesBrowser);
    if (!COOKIE_BROWSERS.has(cookiesBrowser)) throw new Error('Choose a supported browser for YouTube cookies');

    const commentLimit = Number(req.body.commentLimit ?? cfg.commentLimit);
    if (!Number.isInteger(commentLimit) || commentLimit < 1 || commentLimit > MAX_COMMENT_LIMIT) {
      throw new Error(`Comment limit must be an integer from 1 to ${MAX_COMMENT_LIMIT}`);
    }

    const scheduleEnabled = req.body.scheduleEnabled === undefined
      ? cfg.scheduleEnabled
      : req.body.scheduleEnabled === true;
    const scheduleStartTime = String(req.body.scheduleStartTime ?? cfg.scheduleStartTime);
    const scheduleStopTime = String(req.body.scheduleStopTime ?? cfg.scheduleStopTime);
    let scheduleStartAt = cfg.scheduleStartAt;
    let scheduleStopAt = cfg.scheduleStopAt;
    let scheduleStatus = cfg.scheduleStatus;
    const scheduleChanged = !cfg.scheduleEnabled
      || cfg.scheduleStatus === 'completed'
      || scheduleStartTime !== cfg.scheduleStartTime
      || scheduleStopTime !== cfg.scheduleStopTime;

    if (scheduleEnabled) {
      if (!isValidTime(scheduleStartTime) || !isValidTime(scheduleStopTime) || scheduleStartTime === scheduleStopTime) {
        throw new Error('Choose different valid start and stop times (24-hour clock)');
      }
      if (scheduleChanged) {
        ({ startAt: scheduleStartAt, stopAt: scheduleStopAt } = nextScheduleWindow(scheduleStartTime, scheduleStopTime));
        scheduleStatus = 'pending';
      }
    } else if (cfg.scheduleEnabled || cfg.scheduleStatus !== 'completed') {
      scheduleStatus = 'disabled';
      scheduleStartAt = '';
      scheduleStopAt = '';
    }

    const releaseSchedulePause = cfg.scheduleEnabled && !scheduleEnabled && queue.schedulePaused;
    const cookiesFileInput = String(req.body.cookiesFile ?? cfg.cookiesFile).trim();
    if (cookiesBrowser && cookiesFileInput) throw new Error('Choose either a browser or a cookies.txt file, not both');

    let cookiesFile = '';
    if (cookiesFileInput) {
      cookiesFile = path.resolve(projectDir, cookiesFileInput);
      const stat = fs.statSync(cookiesFile);
      if (!stat.isFile()) throw new Error('The cookies path must point to a cookies.txt file');
      fs.accessSync(cookiesFile, fs.constants.R_OK);
    }

    const downloadDir = path.resolve(String(req.body.downloadDir || ''));
    const downloadDirChanged = downloadDir !== cfg.downloadDir;
    fs.mkdirSync(downloadDir, { recursive: true });
    const writeTest = path.join(downloadDir, '.write-test');
    fs.writeFileSync(writeTest, 'ok');
    fs.unlinkSync(writeTest);

    const audioLang = String(req.body.audioLang ?? cfg.audioLang);
    const captionLang = String(req.body.captionLang ?? cfg.captionLang);
    if (!/^([a-z]{2,3})?$/.test(audioLang) || !/^([a-z]{2,3}|orig)?$/.test(captionLang)) {
      throw new Error('Choose a supported audio and caption language');
    }

    Object.assign(cfg, {
      audioLang,
      captionLang,
      downloadDir,
      cookiesBrowser,
      cookiesFile,
      fetchComments: req.body.fetchComments === true,
      commentLimit,
      streamAndSaveEnabled: req.body.streamAndSaveEnabled === undefined
        ? cfg.streamAndSaveEnabled
        : req.body.streamAndSaveEnabled === true,
      scheduleEnabled,
      scheduleStartTime,
      scheduleStopTime,
      scheduleStartAt,
      scheduleStopAt,
      scheduleStatus,
    });
    if (downloadDirChanged) invalidateLibrary();

    if (req.body.concurrency) cfg.concurrency = Math.min(4, Math.max(1, +req.body.concurrency));
    if (req.body.minFreeGB !== undefined) cfg.minFreeGB = Math.max(0, Number(req.body.minFreeGB) || 0);

    await queue.checkDisk();
    saveCfg();
    if (scheduleEnabled) queue.scheduleTick();
    else if (releaseSchedulePause) queue.releaseSchedulePause();

    let space = null;
    let spaceError = '';
    try {
      space = await freeSpace(downloadDir);
    } catch (error) {
      spaceError = error.message;
    }

    res.json({
      ok: true,
      downloadDir,
      cookiesBrowser,
      cookiesFile,
      cookiesFileSet: Boolean(cookiesFile),
      commentLimit,
      scheduleEnabled,
      scheduleStartTime,
      scheduleStopTime,
      scheduleStartAt,
      scheduleStopAt,
      scheduleStatus,
      streamAndSaveEnabled: cfg.streamAndSaveEnabled,
      cookiesFileWarning: cookiesFileWarning(cookiesFile),
      space,
      spaceError,
    });
  }));

  app.get('/api/fs', wrap(async (req, res) => {
    const directory = path.resolve(String(req.query.path || os.homedir()));
    const dirs = fs.readdirSync(directory, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
      .map(entry => entry.name)
      .sort();
    res.json({ path: directory, parent: path.dirname(directory), dirs });
  }));
}

module.exports = { registerSettingsRoutes };
