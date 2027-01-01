function registerPlaylistRoutes(app, dependencies) {
  const { wrap } = dependencies;
  const { getPlaylists, createPlaylist, addVideoToPlaylist, removeVideoFromPlaylist, deletePlaylist } = dependencies.playlist;

  app.get('/api/playlists', wrap(async (req, res) => {
    const playlists = await getPlaylists();
    res.json({ playlists });
  }));

  app.post('/api/playlists', wrap(async (req, res) => {
    const name = String(req.body.name || '').trim();
    if (!name) throw new Error('Playlist name is required');
    const newPlaylist = await createPlaylist(name);
    res.json({ ok: true, playlist: newPlaylist });
  }));

  app.post('/api/playlists/:name/videos', wrap(async (req, res) => {
    const name = req.params.name;
    const video = req.body;
    if (!video.id) throw new Error('Video ID is required');
    const updatedPlaylist = await addVideoToPlaylist(name, video);
    res.json({ ok: true, playlist: updatedPlaylist });
  }));

  app.post('/api/playlists/:name/videos/:id', wrap(async (req, res) => {
    const name = req.params.name;
    const id = req.params.id;
    const updatedPlaylist = await removeVideoFromPlaylist(name, id);
    res.json({ ok: true, playlist: updatedPlaylist });
  }));

  app.delete('/api/playlists/:name', wrap(async (req, res) => {
    const name = req.params.name;
    await deletePlaylist(name);
    res.json({ ok: true });
  }));
}

module.exports = { registerPlaylistRoutes };
