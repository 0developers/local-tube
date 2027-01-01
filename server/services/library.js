const fs = require('fs');
const path = require('path');
const { archivedIds } = require('../lib/helpers');

function createLibraryService(app, dependencies) {
  const { cfg, run, YTDLP, ytDlpArgs, addRejected, wrap } = dependencies;
  let cache = { data: null, index: [] };

  async function saveChannelInfo(directory, channelUrl) {
    const metadataFile = path.join(directory, 'channel.json');
    if (fs.existsSync(metadataFile) || !channelUrl || channelUrl === 'NA') return;

    const output = await run(YTDLP, ytDlpArgs([
      '-J',
      '--flat-playlist',
      '--playlist-end',
      '1',
      '--no-warnings',
      channelUrl,
    ]));
    const channel = JSON.parse(output);
    const thumbnails = channel.thumbnails || [];
    const avatar = (
      thumbnails.find(thumbnail => thumbnail.id === 'avatar_uncropped')
      || thumbnails.filter(thumbnail => thumbnail.height === thumbnail.width).pop()
      || thumbnails[thumbnails.length - 1]
      || {}
    ).url;

    if (avatar) {
      const response = await fetch(avatar);
      if (response.ok) {
        fs.writeFileSync(path.join(directory, 'profile.jpg'), Buffer.from(await response.arrayBuffer()));
      }
    }

    fs.writeFileSync(metadataFile, JSON.stringify({
      name: channel.channel || channel.uploader,
      id: channel.channel_id,
      url: channel.channel_url || channelUrl,
      description: channel.description,
      followers: channel.channel_follower_count,
      avatar,
    }, null, 2));
  }

  function scanLibrary() {
    const root = cfg.downloadDir;
    const mediaUrl = (...segments) => `/media/${segments.map(encodeURIComponent).join('/')}`;
    if (!fs.existsSync(root)) return [];

    const channels = [];
    for (const channelEntry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!channelEntry.isDirectory()) continue;

      const channelDir = path.join(root, channelEntry.name);
      let channelInfo = {};
      try {
        channelInfo = JSON.parse(fs.readFileSync(path.join(channelDir, 'channel.json'), 'utf8'));
      } catch {}

      const videos = [];
      for (const videoEntry of fs.readdirSync(channelDir, { withFileTypes: true })) {
        if (!videoEntry.isDirectory()) continue;

        const videoDir = path.join(channelDir, videoEntry.name);
        const files = fs.readdirSync(videoDir);
        const mediaFile = files.find(file => /\.(mp4|mkv|webm|m4a|mp3)$/i.test(file)
          && !/\.(f\d+(-\w+)*|temp)\.\w+$/i.test(file));
        if (!mediaFile) continue;

        const thumbnail = files.find(file => /\.jpg$/i.test(file));
        const infoFile = files.find(file => /\.info\.json$/i.test(file));
        const descriptionFile = files.find(file => /\.description$/i.test(file));
        let metadata = {};
        if (infoFile) {
          try {
            metadata = JSON.parse(fs.readFileSync(path.join(videoDir, infoFile), 'utf8'));
          } catch {}
        }

        const subtitles = files.filter(file => /\.vtt$/i.test(file)).map(file => ({
          lang: (file.match(/\.([\w-]+)\.vtt$/i) || [])[1] || 'und',
          url: mediaUrl(channelEntry.name, videoEntry.name, file),
        }));

        videos.push({
          subtitles,
          title: metadata.title || videoEntry.name,
          dir: videoEntry.name,
          id: (videoEntry.name.match(/\[([\w-]{11})\]$/) || [])[1] || null,
          added: fs.statSync(videoDir).mtimeMs,
          file: mediaUrl(channelEntry.name, videoEntry.name, mediaFile),
          thumb: thumbnail && mediaUrl(channelEntry.name, videoEntry.name, thumbnail),
          audio: /\.(m4a|mp3)$/i.test(mediaFile),
          likeCount: metadata.like_count ?? null,
          commentCount: metadata.comment_count ?? null,
          viewCount: metadata.view_count ?? null,
          uploadDate: metadata.upload_date || null,
          duration: metadata.duration ?? null,
          tags: (Array.isArray(metadata.tags) ? metadata.tags : []).slice(0, 12),
          categories: Array.isArray(metadata.categories) ? metadata.categories : [],
          infoFilePath: infoFile ? path.join(videoDir, infoFile) : null,
          descriptionFilePath: descriptionFile ? path.join(videoDir, descriptionFile) : null,
        });
      }

      channels.push({
        folder: channelEntry.name,
        name: channelInfo.name || channelEntry.name,
        id: channelInfo.id || null,
        followers: channelInfo.followers,
        url: channelInfo.url,
        description: channelInfo.description,
        avatar: fs.existsSync(path.join(channelDir, 'profile.jpg'))
          ? mediaUrl(channelEntry.name, 'profile.jpg')
          : null,
        videos,
      });
    }
    return channels;
  }

  function readVideoMetadata(video) {
    if (!video.infoFilePath || !fs.existsSync(video.infoFilePath)) return {};
    try {
      return JSON.parse(fs.readFileSync(video.infoFilePath, 'utf8'));
    } catch (error) {
      throw new Error(`Could not read metadata for "${video.title}": ${error.message}`);
    }
  }

  function readVideoDescription(video, metadata) {
    if (typeof metadata.description === 'string') return metadata.description;
    if (!video.descriptionFilePath || !fs.existsSync(video.descriptionFilePath)) return '';
    try {
      return fs.readFileSync(video.descriptionFilePath, 'utf8');
    } catch (error) {
      throw new Error(`Could not read the description for "${video.title}": ${error.message}`);
    }
  }

  function commentSummary(comment) {
    return {
      author: comment.author || comment.author_id || 'Unknown',
      text: typeof comment.text === 'string' ? comment.text : '',
      likeCount: comment.like_count ?? null,
      timestamp: comment.timestamp ?? null,
    };
  }

  function invalidateLibrary() {
    cache = { data: null, index: [] };
  }

  function downloadedIds() {
    const ids = archivedIds(cfg.downloadDir);
    try {
      for (const video of getLibrary().index) if (video.id) ids.add(video.id);
    } catch (error) {
      console.error(`Could not scan the library: ${error.message}`);
    }
    return ids;
  }

  function channelSummary(channel, includeDescription = true) {
    return {
      folder: channel.folder,
      name: channel.name,
      id: channel.id,
      followers: channel.followers,
      url: channel.url,
      ...(includeDescription ? { description: channel.description } : {}),
      avatar: channel.avatar,
      videoCount: channel.videos.length,
    };
  }

  function videoSummary(video) {
    return {
      title: video.title,
      dir: video.dir,
      id: video.id,
      added: video.added,
      file: video.file,
      thumb: video.thumb,
      audio: video.audio,
      likeCount: video.likeCount,
      commentCount: video.commentCount,
      viewCount: video.viewCount,
      uploadDate: video.uploadDate,
      duration: video.duration,
    };
  }

  function publicEntry(entry, channels) {
    return {
      video: videoSummary(entry.video),
      channel: channelSummary(channels[entry.channelIndex], false),
      ci: entry.channelIndex,
    };
  }

  function pageOptions(query, defaultLimit = 24, maxLimit = 35) {
    return {
      offset: Math.max(0, Math.floor(Number(query.offset) || 0)),
      limit: Math.min(maxLimit, Math.max(1, Math.floor(Number(query.limit) || defaultLimit))),
    };
  }

  const stopWords = new Set(
    'the and for with this that from your you are was how what why when who not but all can has have its our out about into over more most just than then them they their will would could should video videos official full new best top part episode live ft feat lyrics audio hd 4k'.split(' '),
  );

  function getLibrary() {
    if (cache.data) return cache;

    const data = scanLibrary();
    const index = [];
    const tokenize = text => new Set(
      String(text).toLowerCase().split(/[^\p{L}\p{N}]+/u)
        .filter(word => word.length > 2 && !stopWords.has(word)),
    );

    data.forEach((channel, channelIndex) => {
      channel.videos.forEach(video => {
        index.push({
          file: video.file,
          id: video.id,
          title: video.title,
          channel: channel.name,
          added: video.added,
          channelIndex,
          video,
          tokens: tokenize(`${video.title} ${(video.tags || []).join(' ')}`),
          categories: new Set(video.categories || []),
        });
      });
    });

    cache = { data, index };
    return cache;
  }

  const playlistFile = path.join(__dirname, '..', '..', 'playlists.json');
  const { writeAtomically } = require('./queue-store').createQueueStore('');
  // A damaged file throws here, so it is never overwritten with an empty list.
  const readPlaylists = () => fs.existsSync(playlistFile) ? JSON.parse(fs.readFileSync(playlistFile, 'utf8')) : [];

  app.get('/api/playlists', wrap(async (req, res) => {
    const { data, index } = getLibrary();
    const byKey = new Map(index.map(entry => [entry.video.id || entry.video.file, entry]));
    res.json(readPlaylists().map(list => ({
      id: list.id,
      name: list.name,
      items: [...new Set(list.keys)].filter(key => byKey.has(key)).map(key => ({ ...publicEntry(byKey.get(key), data), key })),
    })));
  }));

  app.post('/api/playlists', wrap(async (req, res) => {
    const { action, id, key, file } = req.body;
    const name = String(req.body.name || '').trim().slice(0, 100);
    const lists = readPlaylists();
    let list = lists.find(item => item.id === id);
    if (action === 'create' || action === 'rename') {
      if (!name) throw new Error('Enter a playlist name');
      if (lists.some(item => item !== list && item.name.toLowerCase() === name.toLowerCase())) {
        throw new Error('A playlist with that name already exists');
      }
    }
    if (action === 'create') lists.push(list = { id: Date.now().toString(36), name, keys: [] });
    if (!list) throw new Error('Playlist not found');
    if (action === 'rename') list.name = name;
    if (action === 'delete') lists.splice(lists.indexOf(list), 1);
    if (action === 'remove') list.keys = list.keys.filter(item => item !== key);
    let duplicate = false;
    if (action === 'add' || (action === 'create' && (key || file))) {
      const found = getLibrary().index.find(entry => entry.video.file === file || (entry.video.id || entry.video.file) === key);
      if (!found) throw new Error('Only videos saved in your library can be added');
      const added = found.video.id || found.video.file;
      duplicate = list.keys.includes(added);
      if (!duplicate) list.keys.push(added);
    }
    writeAtomically(playlistFile, JSON.stringify(lists, null, 2));
    res.json({ ok: true, id: list.id, duplicate });
  }));

  app.get('/api/library/search', wrap(async (req, res) => {
    const query = String(req.query.q || '').trim().toLowerCase();
    if (!query) return res.json({ total: 0, items: [] });

    const { data, index } = getLibrary();
    const matches = index
      .filter(video => `${video.channel} ${video.title}`.toLowerCase().includes(query))
      .sort((a, b) => b.added - a.added);
    const { offset, limit } = pageOptions(req.query);
    res.json({
      total: matches.length,
      items: matches.slice(offset, offset + limit).map(entry => publicEntry(entry, data)),
    });
  }));

  app.get('/api/library', wrap(async (req, res) => {
    if (req.query.fresh) invalidateLibrary();
    const channels = getLibrary().data;
    const { offset, limit } = pageOptions(req.query, 30, 30);
    res.json({
      total: channels.length,
      items: channels.slice(offset, offset + limit).map(channel => channelSummary(channel)),
    });
  }));

  app.get('/api/library/channel', wrap(async (req, res) => {
    const { data, index } = getLibrary();
    const folder = String(req.query.folder || '');
    const channelIndex = data.findIndex(channel => channel.folder === folder);
    if (channelIndex < 0) throw new Error('Channel not found');

    const sorters = {
      added: (a, b) => b.video.added - a.video.added,
      upload: (a, b) => (b.video.uploadDate || '').localeCompare(a.video.uploadDate || ''),
      views: (a, b) => (b.video.viewCount || 0) - (a.video.viewCount || 0),
      title: (a, b) => a.video.title.localeCompare(b.video.title),
    };
    const sort = sorters[String(req.query.sort)] || sorters.added;
    const videos = index.filter(entry => entry.channelIndex === channelIndex).sort(sort);
    const { offset, limit } = pageOptions(req.query);
    res.json({
      total: videos.length,
      items: videos.slice(offset, offset + limit).map(entry => publicEntry(entry, data)),
    });
  }));

  app.post('/api/library/video', wrap(async (req, res) => {
    const file = String(req.body.file || '');
    const { data, index } = getLibrary();
    const entry = index.find(video => video.file === file);
    if (!entry) throw new Error('Video not found in the library');
    const metadata = readVideoMetadata(entry.video);
    const video = { ...entry.video };
    delete video.infoFilePath;
    delete video.descriptionFilePath;
    res.json({
      video: {
        ...video,
        description: readVideoDescription(entry.video, metadata),
        fullDetails: true,
      },
      channel: channelSummary(data[entry.channelIndex]),
      ci: entry.channelIndex,
    });
  }));

  app.post('/api/library/comments', wrap(async (req, res) => {
    const file = String(req.body.file || '');
    const { index } = getLibrary();
    const entry = index.find(video => video.file === file);
    if (!entry) throw new Error('Video not found in the library');
    const { offset, limit } = pageOptions(req.body, 20, 20);
    const metadata = readVideoMetadata(entry.video);
    const comments = Array.isArray(metadata.comments) ? metadata.comments : [];
    const total = Math.min(comments.length, 100);
    res.json({
      total,
      offset,
      limit,
      items: comments.slice(offset, Math.min(offset + limit, total)).map(commentSummary),
    });
  }));

  function seededRandom(seed) {
    let value = 0;
    for (const character of String(seed)) value = (value * 31 + character.charCodeAt(0)) >>> 0;
    return () => {
      value = (value + 0x6D2B79F5) | 0;
      let result = Math.imul(value ^ (value >>> 15), 1 | value);
      result = (result + Math.imul(result ^ (result >>> 7), 61 | result)) ^ result;
      return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
    };
  }

  app.get('/api/feed', wrap(async (req, res) => {
    if (req.query.fresh) invalidateLibrary();
    const { data, index } = getLibrary();
    const random = seededRandom(req.query.seed || Date.now());
    const ordered = [...index];

    for (let i = ordered.length - 1; i > 0; i--) {
      const target = Math.floor(random() * (i + 1));
      [ordered[i], ordered[target]] = [ordered[target], ordered[i]];
    }
    for (let i = 1; i < ordered.length; i++) {
      if (ordered[i].channelIndex !== ordered[i - 1].channelIndex) continue;
      for (let j = i + 1; j < Math.min(ordered.length, i + 30); j++) {
        if (ordered[j].channelIndex === ordered[i - 1].channelIndex) continue;
        const [otherChannelVideo] = ordered.splice(j, 1);
        ordered.splice(i, 0, otherChannelVideo);
        break;
      }
    }

    const { offset, limit } = pageOptions(req.query);
    res.json({
      total: ordered.length,
      items: ordered.slice(offset, offset + limit).map(entry => publicEntry(entry, data)),
    });
  }));

  app.post('/api/related', wrap(async (req, res) => {
    const { data, index } = getLibrary();
    const file = String(req.body.file || '');
    const current = index.find(video => video.file === file);
    if (!current) return res.json({ items: [] });

    const excluded = new Set(
      (Array.isArray(req.body.excludeIds) ? req.body.excludeIds : [])
        .filter(id => typeof id === 'string')
        .slice(-6000),
    );
    const score = candidate => {
      let matches = 0;
      for (const token of candidate.tokens) if (current.tokens.has(token)) matches++;
      let categoryScore = 0;
      for (const category of candidate.categories) {
        if (current.categories.has(category)) categoryScore = 0.15;
      }
      return matches / (Math.sqrt(candidate.tokens.size * current.tokens.size) || 1)
        + categoryScore
        + Math.random() * 0.12;
    };
    const rank = candidates => candidates
      .filter(video => video.file !== current.file && !excluded.has(video.id || video.file))
      .map(video => ({ video, score: score(video) }))
      .sort((a, b) => b.score - a.score)
      .map(result => result.video);

    let related = rank(index.filter(video => video.channelIndex !== current.channelIndex)).slice(0, 20);
    if (related.length < 12) {
      related = related.concat(
        rank(index.filter(video => video.channelIndex === current.channelIndex)).slice(0, 20 - related.length),
      );
    }
    res.json({ items: related.map(entry => publicEntry(entry, data)) });
  }));

  app.post('/api/library/delete', wrap(async (req, res) => {
    const root = path.resolve(cfg.downloadDir);
    const directory = path.resolve(root, String(req.body.channel || ''), String(req.body.video || ''));
    if (!directory.startsWith(root + path.sep) || path.dirname(path.dirname(directory)) !== root) {
      throw new Error('Invalid path');
    }

    const videoId = (path.basename(directory).match(/\[([\w-]{11})\]$/) || [])[1];
    fs.rmSync(directory, { recursive: true, force: true });
    invalidateLibrary();
    if (videoId) addRejected(videoId);
    if (videoId) {
      const archiveFile = path.join(root, 'archive.txt');
      try {
        const lines = fs.readFileSync(archiveFile, 'utf8').split(/\r?\n/);
        fs.writeFileSync(archiveFile, `${lines.filter(line => line.trim() && !line.trim().endsWith(` ${videoId}`)).join('\n')}\n`);
      } catch {}
    }
    res.json({ ok: true });
  }));

  return { saveChannelInfo, invalidateLibrary, getLibrary, downloadedIds };
}

module.exports = { createLibraryService };
