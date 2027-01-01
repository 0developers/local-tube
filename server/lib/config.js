const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeAtomically } = require('../services/queue-store').createQueueStore('');

const COOKIE_BROWSERS = new Set(['', 'brave', 'chrome', 'chromium', 'edge', 'firefox', 'opera', 'safari', 'vivaldi', 'whale']);
const DEFAULT_COMMENT_LIMIT = 100;
const MAX_COMMENT_LIMIT = 5000;
const SCHEDULE_STATES = new Set(['disabled', 'pending', 'running', 'completed']);

function isValidTime(value) {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function nextScheduleWindow(startTime, stopTime, now = new Date()) {
  const [startHour, startMinute] = startTime.split(':').map(Number);
  const [stopHour, stopMinute] = stopTime.split(':').map(Number);
  const start = new Date(now);
  start.setHours(startHour, startMinute, 0, 0);
  if (start <= now) start.setDate(start.getDate() + 1);
  const stop = new Date(start);
  stop.setHours(stopHour, stopMinute, 0, 0);
  if (stop <= start) stop.setDate(stop.getDate() + 1);
  return { startAt: start.toISOString(), stopAt: stop.toISOString() };
}

function cookiesFileWarning(file) {
  if (!file) return '';
  const contents = fs.readFileSync(file, 'utf8');
  const lines = contents.split(/\r?\n/);
  const hasHeader = /^# (?:Netscape HTTP Cookie File|HTTP Cookie File)$/.test(lines[0] || '');
  const rows = lines.map(line => line.split('\t'))
    .filter(fields => fields.length >= 7 && (!fields[0].startsWith('#') || fields[0].startsWith('#HttpOnly_')));
  const domains = new Set(rows.map(fields => fields[0].replace(/^#HttpOnly_/, '').replace(/^\./, '').toLowerCase()));
  const warnings = [];
  if (!hasHeader) warnings.push('The cookies file is missing the Netscape/HTTP Cookie File header.');
  if (!rows.length) warnings.push('The cookies file contains no Netscape-format cookie rows.');
  if (!Array.from(domains).some(domain => domain === 'youtube.com' || domain.endsWith('.youtube.com'))) {
    warnings.push('No YouTube-domain cookies were found.');
  }
  if (process.platform === 'win32' && /[^\r]\n/.test(contents)) {
    warnings.push('The file uses LF line endings; yt-dlp recommends CRLF line endings on Windows.');
  }
  return warnings.join(' ');
}

function createConfig(projectDir) {
  const file = path.join(projectDir, 'config.json');
  const YTDLP = process.env.YTDLP || (process.platform === 'win32' ? 'py' : 'yt-dlp');
  const YTDLP_ARGS = !process.env.YTDLP && process.platform === 'win32' ? ['-m', 'yt_dlp'] : [];
  const defaults = {
    downloadDir: path.join(os.homedir(), 'TubeVault'),
    concurrency: 2,
    cookiesBrowser: '',
    cookiesFile: '',
    fetchComments: false,
    commentLimit: DEFAULT_COMMENT_LIMIT,
    streamAndSaveEnabled: false,
    audioLang: '',
    captionLang: '',
    scheduleEnabled: false,
    scheduleStartTime: '',
    scheduleStopTime: '',
    scheduleStartAt: '',
    scheduleStopAt: '',
    scheduleStatus: 'disabled',
  };
  let cfg = defaults;
  try {
    cfg = { ...defaults, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch {}

  if (!COOKIE_BROWSERS.has(cfg.cookiesBrowser)) throw new Error(`Unsupported cookies browser in ${file}: ${cfg.cookiesBrowser}`);
  if (typeof cfg.cookiesFile !== 'string') throw new Error(`Invalid cookies file path in ${file}`);
  if (typeof cfg.streamAndSaveEnabled !== 'boolean') throw new Error(`Invalid stream-and-save setting in ${file}`);
  if (!Number.isInteger(cfg.commentLimit) || cfg.commentLimit < 1 || cfg.commentLimit > MAX_COMMENT_LIMIT) {
    throw new Error(`Comment limit in ${file} must be an integer from 1 to ${MAX_COMMENT_LIMIT}`);
  }
  if (typeof cfg.scheduleEnabled !== 'boolean'
    || typeof cfg.scheduleStartTime !== 'string'
    || typeof cfg.scheduleStopTime !== 'string'
    || !SCHEDULE_STATES.has(cfg.scheduleStatus)) {
    throw new Error(`Invalid download schedule in ${file}`);
  }
  if (cfg.scheduleEnabled && (!isValidTime(cfg.scheduleStartTime) || !isValidTime(cfg.scheduleStopTime)
    || cfg.scheduleStartTime === cfg.scheduleStopTime
    || !Number.isFinite(Date.parse(cfg.scheduleStartAt))
    || !Number.isFinite(Date.parse(cfg.scheduleStopAt))
    || Date.parse(cfg.scheduleStartAt) >= Date.parse(cfg.scheduleStopAt)
    || !['pending', 'running'].includes(cfg.scheduleStatus))) {
    throw new Error(`Invalid active download schedule in ${file}`);
  }
  if (typeof cfg.minFreeGB !== 'number') cfg.minFreeGB = 2;

  const saveCfg = () => writeAtomically(file, JSON.stringify(cfg, null, 2));
  const ytDlpArgs = args => [
    ...YTDLP_ARGS,
    ...(cfg.cookiesFile ? ['--cookies', cfg.cookiesFile]
      : cfg.cookiesBrowser ? ['--cookies-from-browser', cfg.cookiesBrowser] : []),
    ...args,
  ];

  return {
    cfg,
    file,
    YTDLP,
    YTDLP_ARGS,
    saveCfg,
    ytDlpArgs,
    cookiesFileWarning,
    COOKIE_BROWSERS,
    MAX_COMMENT_LIMIT,
    isValidTime,
    nextScheduleWindow,
  };
}

module.exports = { createConfig };
