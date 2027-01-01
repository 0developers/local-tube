const fs = require('fs');
const { writeAtomically } = require('../services/queue-store').createQueueStore('');

function createRejectedStore(file) {
  let rejected = new Set();
  try {
    rejected = new Set(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {}

  function addMany(videoIds) {
    const fresh = videoIds.filter(id => id && !rejected.has(id));
    if (!fresh.length) return;
    fresh.forEach(id => rejected.add(id));
    writeAtomically(file, JSON.stringify([...rejected]));
  }

  return {
    has: videoId => rejected.has(videoId),
    add: videoId => addMany([videoId]),
    addMany,
  };
}

module.exports = { createRejectedStore };
