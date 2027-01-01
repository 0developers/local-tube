const fs = require('fs');
const path = require('path');
const { wrap } = require('../lib/helpers');

function createPlaylistService(projectDir, dependencies) {
  const { cfg, run, ytDlpArgs, invalidateLibrary } = dependencies;
  const playlistFile = path.join(projectDir, 'playlists.json');

  function loadPlaylists() {
    try {
      if (!fs.existsSync(playlistFile)) return [];
      const contents = fs.readFileSync(playlistFile, 'utf8');
      return JSON.parse(contents);
    } catch (error) {
      console.error(`Could not read playlists: ${error.message}`);
      return [];
    }
  }

  function savePlaylists(playlists) {
    try {
      fs.writeFileSync(playlistFile, JSON.stringify(playlists, null, 2));
    } catch (error) {
      console.error(`Could not save playlists: ${error.message}`);
    }
  }

  return {
    getPlaylists: async () => {
      return loadPlaylists();
    },

    getPlaylistByName: async (name) => {
      const playlists = loadPlaylists();
      return playlists.find(p => p.name === name);
    },

    createPlaylist: async (name) => {
      const playlists = loadPlaylists();
      if (playlists.some(p => p.name === name)) {
        throw new Error(`Playlist with name "${name}" already exists`);
      }
      const newPlaylist = {
        name,
        videos: [], // Array of video objects { id, title, channel, quality, etc. }
      };
      playlists.push(newPlaylist);
      savePlaylists(playlists);
      return newPlaylist;
    },

    addVideoToPlaylist: async (playlistName, video) => {
      const playlists = loadPlaylists();
      const playlist = playlists.find(p => p.name === playlistName);
      if (!playlist) {
        throw new Error(`Playlist "${playlistName}" not found`);
      }
      
      // Check if video already exists in playlist
      if (playlist.videos.some(v => v.id === video.id)) {
        throw new Error(`Video with ID ${video.id} is already in playlist "${playlistName}"`);
      }

      playlist.videos.push(video);
      savePlaylists(playlists);
      return playlist;
    },

    removeVideoFromPlaylist: async (playlistName, videoId) => {
      const playlists = loadPlaylists();
      const playlist = playlists.find(p => p.name === playlistName);
      if (!playlist) {
        throw new Error(`Playlist "${playlistName}" not found`);
      }

      const initialLength = playlist.videos.length;
      playlist.videos = playlist.videos.filter(v => v.id !== videoId);
      
      if (playlist.videos.length === initialLength) {
        throw new Error(`Video with ID ${videoId} not found in playlist "${playlistName}"`);
      }

      savePlaylists(playlists);
      return playlist;
    },

    deletePlaylist: async (name) => {
      const playlists = loadPlaylists();
      const index = playlists.findIndex(p => p.name === name);
      if (index === -1) {
        throw new Error(`Playlist "${name}" not found`);
      }
      playlists.splice(index, 1);
      savePlaylists(playlists);
      return true;
    }
  };
}

module.exports = { createPlaylistService };
