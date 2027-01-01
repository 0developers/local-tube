const express = require('express');
const { Server: SocketIOServer } = require('socket.io');
const os = require('os');
const path = require('path');

const { createConfig } = require('./server/lib/config');
const { archivedIds, freeSpace, normalizeChannel, run, wrap } = require('./server/lib/helpers');
const { createRejectedStore } = require('./server/lib/rejected-store');
const { registerSearchRoutes } = require('./server/routes/search');
const { registerSettingsRoutes } = require('./server/routes/settings');
const { createAutoDownloads } = require('./server/services/auto-downloads');
const { createDownloadQueue } = require('./server/services/download-queue');
const { createLibraryService } = require('./server/services/library');

const PORT = process.env.PORT || 8787;
const HOST = process.env.HOST || '0.0.0.0';
const projectDir = __dirname;
const {
  cfg,
  YTDLP,
  YTDLP_ARGS,
  saveCfg,
  ytDlpArgs,
  cookiesFileWarning,
  COOKIE_BROWSERS,
  MAX_COMMENT_LIMIT,
  isValidTime,
  nextScheduleWindow,
} = createConfig(projectDir);

process.on('unhandledRejection', error => console.error('Unhandled error:', error));

const app = express();
app.use(express.json());
app.use(express.static(path.join(projectDir, 'public'), { dotfiles: 'allow' }));
app.get('/', (req, res) => res.sendFile(path.join(projectDir, 'public', 'index.html')));
app.get('/api/ping', (req, res) => res.json({ ok: true, app: 'local-tube' }));
app.use('/media', (req, res, next) => express.static(cfg.downloadDir)(req, res, next));

const rejectedStore = createRejectedStore(path.join(projectDir, 'rejected.json'));
const library = createLibraryService(app, {
  cfg,
  run,
  YTDLP,
  ytDlpArgs,
  addRejected: rejectedStore.add,
  wrap,
});
const queue = createDownloadQueue({
  app,
  projectDir,
  cfg,
  YTDLP,
  YTDLP_ARGS,
  ytDlpArgs,
  run,
  freeSpace,
  archivedIds,
  downloadedIds: library.downloadedIds,
  addRejectedMany: rejectedStore.addMany,
  saveCfg,
  saveChannelInfo: library.saveChannelInfo,
  invalidateLibrary: library.invalidateLibrary,
  addRejected: rejectedStore.add,
  wrap,
});

registerSettingsRoutes(app, {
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
  invalidateLibrary: library.invalidateLibrary,
  freeSpace: directory => freeSpace(run, directory),
});
registerSearchRoutes(app, {
  cfg,
  run,
  YTDLP,
  ytDlpArgs,
  normalizeChannel,
  downloadedIds: library.downloadedIds,
  queue,
  wrap,
});

const autoDownloads = createAutoDownloads({
  app,
  cfg,
  projectDir,
  run,
  YTDLP,
  ytDlpArgs,
  normalizeChannel,
  downloadedIds: library.downloadedIds,
  rejectedStore,
  queue,
  wrap,
});

console.log('Indexing local video library...');
const indexingStartedAt = Date.now();
try {
  const startupLibrary = library.getLibrary();
  console.log(`Indexed ${startupLibrary.index.length} videos in ${Date.now() - indexingStartedAt} ms.`);
} catch (error) {
  console.error(`Initial library indexing failed: ${error.message}`);
}

let server;
server = app.listen(PORT, HOST, () => {
  console.log(`Local Tube running. Open: http://127.0.0.1:${PORT}   (saving to ${cfg.downloadDir})`);
  if (HOST === '0.0.0.0') {
    const addresses = Object.values(os.networkInterfaces())
      .flat()
      .filter(address => address.family === 'IPv4' && !address.internal)
      .map(address => `http://${address.address}:${PORT}`);
    console.log(`On another device, open: ${addresses.join('  ') || `http://<this PC's Wi-Fi IPv4 address>:${PORT}`}`);
    console.log('LAN access has no password; use only on a trusted network.');
  }
  console.log(`Serving UI from: ${path.join(projectDir, 'public', 'index.html')}`);
  queue.start()
    .then(() => autoDownloads.start())
    .catch(error => console.error(`Server initialization failed: ${error.message}`));
});

queue.attachServer(server);
const queueIo = new SocketIOServer(server, { transports: ['websocket'] });
queue.attachSocket(queueIo);

server.on('error', error => {
  console.error(error.code === 'EADDRINUSE'
    ? `Port ${PORT} is already in use. Try: PORT=9090 npm start`
    : error.message);
  process.exit(1);
});
