const fs = require('fs');
const path = require('path');

function createQueueStore(queueFile) {
  const backupFile = `${queueFile}.bak`;
  let tempSequence = 0;

  function writeAtomically(file, contents) {
    const temporaryFile = `${file}.${process.pid}.${Date.now()}.${tempSequence++}.tmp`;
    let fileDescriptor;

    try {
      fileDescriptor = fs.openSync(temporaryFile, 'wx');
      fs.writeFileSync(fileDescriptor, contents, 'utf8');
      fs.fsyncSync(fileDescriptor);
      fs.closeSync(fileDescriptor);
      fileDescriptor = undefined;
      // Windows antivirus and indexers can briefly lock the target file.
      for (let attempt = 0; ; attempt++) {
        try { fs.renameSync(temporaryFile, file); break; } catch (error) {
          if (attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1));
        }
      }

      if (process.platform !== 'win32') {
        const directoryDescriptor = fs.openSync(path.dirname(file), 'r');
        try {
          fs.fsyncSync(directoryDescriptor);
        } finally {
          fs.closeSync(directoryDescriptor);
        }
      }
    } catch (error) {
      if (fileDescriptor !== undefined) {
        try {
          fs.closeSync(fileDescriptor);
        } catch {}
      }
      try {
        fs.unlinkSync(temporaryFile);
      } catch {}
      throw error;
    }
  }

  function read(file) {
    const contents = fs.readFileSync(file, 'utf8');
    let saved;
    try {
      saved = JSON.parse(contents);
    } catch (error) {
      const invalid = new Error(`Invalid JSON: ${error.message}`);
      invalid.code = 'INVALID_QUEUE';
      throw invalid;
    }

    if (!saved || !Array.isArray(saved.jobs)) {
      const invalid = new Error('Queue data must contain a jobs array');
      invalid.code = 'INVALID_QUEUE';
      throw invalid;
    }
    return { contents, saved };
  }

  function preserveCorruptFile() {
    const corruptFile = `${queueFile}.corrupt-${Date.now()}`;
    fs.renameSync(queueFile, corruptFile);
    return corruptFile;
  }

  function load() {
    try {
      return read(queueFile).saved;
    } catch (primaryError) {
      if (primaryError.code !== 'ENOENT' && primaryError.code !== 'INVALID_QUEUE') throw primaryError;

      let backup;
      try {
        backup = read(backupFile);
      } catch (backupError) {
        if (backupError.code !== 'ENOENT' && backupError.code !== 'INVALID_QUEUE') throw backupError;
        if (primaryError.code === 'ENOENT' && backupError.code === 'ENOENT') return null;

        if (primaryError.code === 'INVALID_QUEUE') {
          try {
            const corruptFile = preserveCorruptFile();
            console.error(`Queue file was corrupt and no valid backup was found; preserved it as ${corruptFile}.`);
          } catch (error) {
            console.error(`Queue file was corrupt and could not be preserved: ${error.message}`);
          }
        }
        console.error(`No valid queue file or backup was found; starting with an empty queue. ${primaryError.message}; ${backupError.message}`);
        return null;
      }

      if (primaryError.code === 'INVALID_QUEUE') {
        try {
          const corruptFile = preserveCorruptFile();
          console.warn(`Queue file was corrupt; preserved it as ${corruptFile}.`);
        } catch (error) {
          console.error(`Queue file was corrupt and could not be preserved: ${error.message}`);
        }
      }

      try {
        writeAtomically(queueFile, backup.contents);
        console.warn(`Recovered the queue from ${backupFile}.`);
      } catch (error) {
        console.error(`Could not restore ${queueFile}; using the valid backup in memory. ${error.message}`);
      }
      return backup.saved;
    }
  }

  function save(saved) {
    const contents = JSON.stringify(saved, null, 2);
    try {
      const previous = read(queueFile);
      writeAtomically(backupFile, previous.contents);
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'INVALID_QUEUE') throw error;
      if (error.code === 'INVALID_QUEUE') {
        console.warn(`The current ${queueFile} is invalid; preserving the existing backup while replacing it.`);
      }
    }
    writeAtomically(queueFile, contents);
  }

  return { load, save, writeAtomically };
}

module.exports = { createQueueStore };
