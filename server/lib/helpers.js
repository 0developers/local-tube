const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const YTDLP = process.env.YTDLP || (process.platform === 'win32' ? 'py' : 'yt-dlp');
const YTDLP_ARGS = !process.env.YTDLP && process.platform === 'win32' ? ['-m', 'yt_dlp'] : [];

function run(command, args, { timeoutMs = 15 * 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args);
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${command} timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', error => reject(new Error(error.code === 'ENOENT'
      ? `${command} not found${command === YTDLP && YTDLP_ARGS.length ? ' (needed to run yt-dlp)' : ' - install it first'}`
      : error.message)));
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.trim().split('\n').pop() || `${command} failed`));
    });
  });
}

function normalizeChannel(value) {
  const channel = value.trim().replace(/\/+$/, '').replace(/\/(videos|streams|shorts|featured)$/, '');
  if (/^https?:\/\//.test(channel)) return channel;
  if (/^UC[\w-]{22}$/.test(channel)) return `https://www.youtube.com/channel/${channel}`;
  return `https://www.youtube.com/${channel.startsWith('@') ? channel : '@' + channel}`;
}

async function freeSpace(runCommand, directory) {
  const resolvedDirectory = path.resolve(directory);
  const gibibyte = 1024 ** 3;
  let nativeError;

  if (typeof fs.promises.statfs === 'function') {
    try {
      const stats = await fs.promises.statfs(resolvedDirectory);
      const blockSize = Number(stats.bsize);
      const availableBlocks = Number.isFinite(Number(stats.bavail))
        ? Number(stats.bavail)
        : Number(stats.bfree);
      const totalBytes = Number(stats.blocks) * blockSize;
      const freeBytes = availableBlocks * blockSize;
      if (Number.isFinite(totalBytes) && Number.isFinite(freeBytes) && blockSize > 0) {
        return { totalGB: totalBytes / gibibyte, freeGB: freeBytes / gibibyte };
      }
      nativeError = new Error('The filesystem returned invalid space information');
    } catch (error) {
      nativeError = error;
    }
  }

  try {
    if (process.platform === 'win32') {
      const escapedPath = resolvedDirectory.replace(/'/g, "''");
      const script = [
        `$target = '${escapedPath}'`,
        '$root = [System.IO.Path]::GetPathRoot($target)',
        '$drive = [System.IO.DriveInfo]::GetDrives() | Where-Object { $_.Name -eq $root } | Select-Object -First 1',
        'if ($null -eq $drive) { throw "Could not find the target drive" }',
        '[Console]::WriteLine(("{0} {1}" -f $drive.TotalSize, $drive.AvailableFreeSpace))',
      ].join('; ');
      const output = await runCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
      const [totalBytes, freeBytes] = output.trim().split(/\s+/).map(Number);
      if (!Number.isFinite(totalBytes) || !Number.isFinite(freeBytes)) {
        throw new Error('PowerShell returned invalid drive space information');
      }
      return { totalGB: totalBytes / gibibyte, freeGB: freeBytes / gibibyte };
    }

    const output = await runCommand('df', ['-Pk', resolvedDirectory]);
    const columns = output.trim().split('\n').pop().split(/\s+/);
    const totalGB = Number(columns[1]) / 1048576;
    const freeGB = Number(columns[3]) / 1048576;
    if (!Number.isFinite(totalGB) || !Number.isFinite(freeGB)) {
      throw new Error('df returned invalid filesystem space information');
    }
    return { totalGB, freeGB };
  } catch (error) {
    const reason = nativeError ? `${nativeError.message}; fallback failed: ${error.message}` : error.message;
    throw new Error(`Could not check free disk space for "${resolvedDirectory}": ${reason}`);
  }
}

function archivedIds(downloadDir) {
  try {
    const archive = fs.readFileSync(path.join(downloadDir, 'archive.txt'), 'utf8');
    return new Set(archive.split(/\r?\n/).map(line => line.trim().split(/\s+/)[1]).filter(Boolean));
  } catch {
    return new Set();
  }
}

function wrap(handler) {
  return (req, res) => handler(req, res).catch(error => res.status(400).json({ error: error.message }));
}

module.exports = { run, normalizeChannel, freeSpace, archivedIds, wrap };
