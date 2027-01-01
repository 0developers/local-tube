const $ = (s) => document.querySelector(s),
  esc = (s) =>
    String(s ?? "").replace(
      /[&<>"]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])
    );
const api = (u, b, options = {}) =>
  fetch(u, {
    ...(b
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(b),
        }
      : {}),
    ...options,
  }).then(async (r) => {
    const t = await r.text();
    let j;
    try {
      j = JSON.parse(t);
    } catch {
      throw new Error(
        `Server replied "${t.slice(0, 60)}" (HTTP ${
          r.status
        }). Another program may be using this port - open http://127.0.0.1:8787 or restart with PORT=9090 npm start`
      );
    }
    if (!r.ok) throw new Error(j.error || "Error");
    return j;
  });
let items = [],
  sel = new Set(),
  cur = "",
  libraryChannels = [],
  visibleVideos = [],
  playbackQueue = [],
  shufflePlayback = false,
  selectedChannel = "all",
  queuePaused = false,
  streamAndSaveEnabled = false;
const drawer = $("#drawer");
function closeDrawer() {
  document.body.classList.remove("drawer-open");
  drawer.setAttribute("aria-hidden", "true");
  drawer.inert = true;
  $("#menuToggle").setAttribute("aria-expanded", "false");
  if (drawer.contains(document.activeElement)) $("#menuToggle").focus();
}
function openDrawer() {
  document.body.classList.add("drawer-open");
  drawer.setAttribute("aria-hidden", "false");
  drawer.inert = false;
  $("#menuToggle").setAttribute("aria-expanded", "true");
  drawer.querySelector(".drawer-link").focus();
}
function setTab(tabId) {
  document
    .querySelectorAll(".tab")
    .forEach((tab) => tab.classList.toggle("hide", tab.id !== tabId));
  document
    .querySelectorAll(".drawer-link")
    .forEach((button) =>
      button.classList.toggle("on", button.dataset.t === tabId)
    );
  $("#headerSearch").classList.toggle("hide", tabId !== "library");
  $("#refreshLib").classList.toggle("hide", tabId !== "library");
  closeDrawer();
  document
    .querySelectorAll(".bn")
    .forEach((b) =>
      b.classList.toggle(
        "on",
        b.dataset.t === tabId || b.dataset.also === tabId
      )
    );
  document
    .querySelectorAll(".seg button")
    .forEach((b) => b.classList.toggle("on", b.dataset.t === tabId));
  window.scrollTo(0, 0);
  if (tabId === "channels" && (!libraryChannelsLoaded || channelListError))
    loadLib().catch(() => {});
  if (tabId === "settings") loadSettings();
  if (tabId === "auto") loadRules();
}
drawer.inert = true;
document
  .querySelectorAll(".drawer-link")
  .forEach((button) => (button.onclick = () => setTab(button.dataset.t)));
$("#menuToggle").onclick = () =>
  document.body.classList.contains("drawer-open")
    ? closeDrawer()
    : openDrawer();
$("#drawerClose").onclick = closeDrawer;
$("#drawerBackdrop").onclick = closeDrawer;
document.querySelectorAll(".brand-lockup").forEach(
  (link) =>
    (link.onclick = (e) => {
      e.preventDefault();
      setTab("library");
    })
);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && document.body.classList.contains("drawer-open"))
    closeDrawer();
});
const dur = (s) =>
  s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "";
const fmtCount = (value) =>
  value === null || value === undefined || !Number.isFinite(Number(value))
    ? ""
    : new Intl.NumberFormat(undefined, {
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(Number(value));
const fmtDate = (value) =>
  /^\d{8}$/.test(String(value || ""))
    ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
    : "";
const fmtCommentDate = (value) =>
  Number.isFinite(Number(value)) && Number(value) > 0
    ? new Date(Number(value) * 1000).toLocaleDateString()
    : "";
const ls = (k, d) => {
    try {
      return localStorage.getItem(k) ?? d;
    } catch {
      return d;
    }
  },
  lsSet = (k, v) => {
    try {
      localStorage.setItem(k, v);
    } catch {}
  };
let queuedIds = new Set(),
  sortBy = ls("lt.sort", "added"),
  pos = {},
  watchedVideos = new Set();
try {
  pos = JSON.parse(ls("lt.pos", "{}"));
} catch {}
try {
  const savedWatched = JSON.parse(ls("lt.watched", "[]"));
  if (Array.isArray(savedWatched))
    watchedVideos = new Set(
      savedWatched.filter((id) => typeof id === "string")
    );
} catch {}
// Resume position is opt-in, and chosen separately in each browser.
const resumeOn = () => ls("lt.resume", "0") === "1";
const savePos = () => {
  if (!resumeOn()) for (const key in pos) delete pos[key];
  lsSet("lt.pos", JSON.stringify(pos));
};
savePos();
const resumeToggle = document.querySelector("#resumeEnabled");
resumeToggle.checked = resumeOn();
resumeToggle.onchange = () => {
  lsSet("lt.resume", resumeToggle.checked ? "1" : "0");
  savePos();
};
function markWatched(video) {
  const key = video.id || video.file;
  if (watchedVideos.has(key)) return;
  watchedVideos.add(key);
  while (watchedVideos.size > 6000)
    watchedVideos.delete(watchedVideos.values().next().value);
  lsSet("lt.watched", JSON.stringify([...watchedVideos]));
}
const toast = (m) => {
  const t = $("#toast");
  t.textContent = m;
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), 2600);
};
const ago = (d) => {
  if (!/^\d{8}$/.test(d || "")) return "";
  const n = Math.floor(
    (Date.now() -
      new Date(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8))) /
      864e5
  );
  return n < 1
    ? "today"
    : n < 31
    ? `${n}d ago`
    : n < 365
    ? `${Math.floor(n / 30)}mo ago`
    : `${Math.floor(n / 365)}y ago`;
};
const vmeta = (v) =>
  [
    v.audio ? "Audio" : "",
    fmtCount(v.viewCount) && fmtCount(v.viewCount) + " views",
    ago(v.uploadDate),
  ]
    .filter(Boolean)
    .join(" · ") || "Video";
const sorters = {
  added: (a, b) => b.video.added - a.video.added,
  upload: (a, b) =>
    (b.video.uploadDate || "").localeCompare(a.video.uploadDate || ""),
  views: (a, b) => (b.video.viewCount || 0) - (a.video.viewCount || 0),
  title: (a, b) => a.video.title.localeCompare(b.video.title),
};
document
  .querySelectorAll(".bn")
  .forEach((b) => (b.onclick = () => setTab(b.dataset.t)));
$("#sortBy").value = sortBy;
$("#sortBy").onchange = () => {
  sortBy = $("#sortBy").value;
  lsSet("lt.sort", sortBy);
  if (openChannel !== null) loadChannelVideos(true);
  else renderLib();
};

$("#searchForm").onsubmit = async (e) => {
  e.preventDefault();
  $("#serr").textContent = "";
  const b = $("#go");
  b.disabled = true;
  b.textContent = "…";
  $("#grid").innerHTML = Array(6)
    .fill(
      '<div class="res-card skel"><span class="res-thumb"></span><span class="res-info"><span class="media-title">&nbsp;</span></span></div>'
    )
    .join("");
  $("#res").classList.remove("hide");
  try {
    const r = await api("/api/search", {
      topic: $("#topic").value,
      limit: $("#limit").value,
      channels: $("#channels").value.split("\n"),
    });
    items = r.items;
    streamAndSaveEnabled = r.streamAndSaveEnabled === true;
    sel = new Set(
      items
        .filter((i) => !i.downloaded && !i.queued && !queuedIds.has(i.id))
        .map((i) => i.id)
    );
    renderResults();
    const msg = r.errors.join(" | ");
    $("#serr").textContent = msg || (items.length ? "" : "No videos found.");
  } catch (err) {
    items = [];
    renderResults();
    $("#serr").textContent = err.message;
  }
  b.disabled = false;
  b.textContent = "Search";
};
function renderResults() {
  $("#streamHint").textContent = streamAndSaveEnabled
    ? "Stream & save is enabled: click a video that is not already in your library to play it while it downloads."
    : "";
  $("#res").classList.toggle("hide", !items.length);
  $("#actionbar").classList.toggle("hide", !items.length);
  $("#grid").innerHTML = items
    .map((i) => {
      const st = i.downloaded
        ? "Downloaded"
        : i.queued || queuedIds.has(i.id)
        ? "In queue"
        : "";
      return `<button type="button" class="res-card${
        sel.has(i.id) ? " sel" : ""
      }${st ? " done" : ""}" data-id="${
        i.id
      }"><span class="res-thumb"><img src="${
        i.thumb
      }" loading="lazy" alt=""><span class="tick">✓</span>${
        i.duration ? `<span class="dur">${dur(i.duration)}</span>` : ""
      }</span><span class="res-info"><span class="media-title">${esc(
        i.title
      )}</span><span class="media-channel">${esc(i.channel)}${
        i.views ? " · " + fmtCount(i.views) + " views" : ""
      }</span>${st ? `<span class="pill">${st}</span>` : ""}</span></button>`;
    })
    .join("");
  $("#grid")
    .querySelectorAll(".res-card")
    .forEach(
      (c) =>
        (c.onclick = (e) => {
          const id = c.dataset.id,
            item = items.find((video) => video.id === id);
          if (item.downloaded || item.queued || queuedIds.has(id)) {
            toast(item.downloaded ? "Already in your library." : "Already in the queue.");
            return;
          }
          const toggleSelection = () => {
            sel.has(id) ? sel.delete(id) : sel.add(id);
            c.classList.toggle("sel", sel.has(id));
            updateBar();
          };
          if (e.target.closest(".tick")) {
            toggleSelection();
            return;
          }
          if (streamAndSaveEnabled && item && !item.downloaded) {
            if (item.queued || queuedIds.has(id)) {
              toast("This video is already in the queue.");
              return;
            }
            sel.delete(id);
            c.classList.remove("sel");
            updateBar();
            startStreamAndSave(item);
            return;
          }
          toggleSelection();
        })
    );
  updateBar();
}
async function startStreamAndSave(item) {
  try {
    const r = await api("/api/stream", {
      videoId: item.id,
      title: item.title,
      channel: item.channel,
      quality: $("#quality").value,
    });
    queuedIds.add(item.id);
    item.queued = true;
    renderResults();
    const channelIndex = findLibraryChannel({
      id: item.channelId,
      url: item.channelUrl,
      name: item.channel,
    });
    playVideo({
      video: {
        ...item,
        file: `/api/stream/${r.jobId}`,
        audio: $("#quality").value === "audio",
      },
      channel:
        channelIndex >= 0
          ? libraryChannels[channelIndex]
          : { id: item.channelId, url: item.channelUrl, name: item.channel },
      ci: channelIndex,
    });
    toast(
      queuePaused
        ? "Queued to stream and save; resume the queue to start."
        : "Streaming and saving through the download queue."
    );
  } catch (e) {
    toast(e.message);
  }
}
const selectable = () =>
  items.filter((i) => !i.downloaded && !i.queued && !queuedIds.has(i.id));
async function refreshStatuses() {
  if (!items.length) return;
  try {
    const r = await api("/api/status", { ids: items.map((i) => i.id) });
    queuedIds = new Set(r.queued);
    for (const i of items) {
      i.downloaded = r.downloaded.includes(i.id);
      i.queued = queuedIds.has(i.id);
      if (i.downloaded || i.queued) sel.delete(i.id);
    }
    renderResults();
  } catch {}
}
function updateBar() {
  $("#selCount").textContent = `${sel.size} selected`;
  $("#dl").disabled = !sel.size;
  $("#all").textContent =
    sel.size && sel.size === selectable().length ? "Clear" : "Select all";
}
$("#all").onclick = () => {
  const open = selectable();
  sel = sel.size === open.length ? new Set() : new Set(open.map((i) => i.id));
  renderResults();
};
$("#dl").onclick = async () => {
  const chosen = items.filter((i) => sel.has(i.id));
  if (!chosen.length) return;
  try {
    const r = await api("/api/download", { items: chosen, quality: $("#quality").value });
    chosen.forEach((i) => queuedIds.add(i.id));
    sel = new Set();
    toast(
      `Added ${r.added} to queue` + (r.skipped ? `, skipped ${r.skipped} you already have` : "")
    );
    renderResults();
  } catch (e) {
    toast(e.message);
  }
};

const errText = (x) =>
  /requested format is not available/i.test(x.error)
    ? `YouTube returned no downloadable formats. For public videos, disable cookies in Settings and use Retry failed. ${x.error}`
    : /sign in to confirm|not a bot/i.test(x.error) &&
      !x.error.includes("valid signed-in session")
    ? `YouTube rejected the current session cookies. Re-export cookies while signed in, save, then Retry failed. ${x.error}`
    : x.error;
const fmtN = (n) => Number(n || 0).toLocaleString();
let queueSignature = "";
function renderQueue(state) {
  const signature = `${state.total}:${state.counts?.done}`;
  if (signature !== queueSignature) {
    queueSignature = signature;
    refreshStatuses();
  }
  const j = state.jobs,
    c = state.counts || {};
  queuePaused = state.paused;
  const open = (c.queued || 0) + (c.downloading || 0) + (c.paused || 0);
  $("#qBadge").textContent = open > 99 ? "99+" : open;
  $("#qBadge").classList.toggle("hide", !open);
  $("#pauseQueue").textContent = queuePaused
    ? "Resume downloads"
    : "Pause downloads";
  const failed = c.error || 0;
  $("#retryFailed").textContent = `Retry failed${
    failed ? ` (${fmtN(failed)})` : ""
  }`;
  $("#retryFailed").disabled = !failed;
  const parts = [
    c.downloading && `${fmtN(c.downloading)} downloading`,
    c.queued && `${fmtN(c.queued)} waiting`,
    c.done && `${fmtN(c.done)} done`,
    failed && `${fmtN(failed)} failed`,
  ].filter(Boolean);
  const diskMessage = state.diskError
    ? `${
        state.lowDisk
          ? "⚠ Downloads paused because the free-space check failed: "
          : "⚠ Free-space check failed: "
      }${state.diskError} `
    : state.lowDisk
    ? "⚠ Paused: free disk space is below your limit (see Settings). "
    : "";
  $("#queueState").textContent =
    diskMessage +
    (queuePaused ? "Paused. " : "") +
    parts.join(" · ") +
    (state.total > j.length
      ? ` · showing ${j.length} of ${fmtN(state.total)}`
      : "");
  $("#jobs").innerHTML = j.length
    ? j
        .map((x) => {
          const e = errText(x);
          return `<div class="job-card"><img class="job-thumb" src="https://i.ytimg.com/vi/${
            x.videoId
          }/mqdefault.jpg" loading="lazy" alt="">
  <div class="job-body"><span class="media-title">${esc(
    x.title
  )}</span><span class="mut">${esc(x.channel || "")} · <span class="pill ${
            x.status
          }">${x.status}</span>${x.streamAndSave ? " · stream & save" : ""}${
            x.attempts ? ` · try ${x.attempts}/3` : ""
          }${
            x.status === "done" && x.sizeTotal
              ? ` · ${fmtBytes(x.sizeTotal)}`
              : ""
          } ${x.speed || ""} ${x.eta ? "ETA " + x.eta : ""}</span>
  ${
    x.status === "downloading" || x.status === "paused"
      ? `<div class="bar"><i style="width:${x.progress}%"></i></div>${
          x.sizeTotal || x.sizeDone
            ? `<span class="mut">${fmtBytes(x.sizeDone)} of ${fmtBytes(
                x.sizeTotal
              )} · ${Math.round(x.progress)}%</span><br>`
            : ""
        }`
      : ""
  }${
            x.message && x.status === "downloading"
              ? `<span class="mut">${esc(x.message)}</span>`
              : ""
          }${
            e
              ? `<br><span class="${
                  x.status === "error" ? "err" : "mut"
                }">${esc(e)}</span>`
              : ""
          }</div>
  <button class="icon-button" data-rm="${
    x.id
  }" aria-label="Remove from queue">×</button></div>`;
        })
        .join("")
    : '<div class="empty-state">Nothing queued.<br>Use Auto-download or Search to add videos.</div>';
}
function setQueueConnectionState(state, detail = "") {
  const messages = {
    connecting: "Connecting to queue updates…",
    connected: "Connected",
    reconnecting: "Connection lost. Reconnecting …",
    error: `Socket connection error: ${
      detail || "Unknown error"
    }. Retrying automatically…`,
  };
  for (const selector of ["#queueSocketStatus", "#settingsSocketStatus"]) {
    const el = $(selector);
    el.textContent = messages[state];
    el.classList.toggle("err", state === "error");
    el.classList.toggle("mut", state !== "error");
  }
}
const queueSocket = io({
  transports: ["websocket"],
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 10000,
  timeout: 10000,
});
setQueueConnectionState("connecting");
queueSocket.on("queue", renderQueue);
queueSocket.on("connect", () => setQueueConnectionState("connected"));
queueSocket.on("disconnect", (reason) => {
  setQueueConnectionState("reconnecting", reason);
  if (reason === "io server disconnect") queueSocket.connect();
});
queueSocket.on("connect_error", (e) =>
  setQueueConnectionState("error", e.message)
);
queueSocket.io.on("reconnect_attempt", () =>
  setQueueConnectionState("connecting")
);
$("#jobs").onclick = async (e) => {
  const b = e.target.closest("[data-rm]");
  if (!b) return;
  try {
    await api("/api/jobs/remove", { id: Number(b.dataset.rm) });
  } catch (err) {
    toast(err.message);
  }
};
$("#pauseQueue").onclick = async () => {
  try {
    await api(queuePaused ? "/api/jobs/resume" : "/api/jobs/pause", {});
  } catch (e) {
    $("#queueState").textContent = e.message;
  }
};
$("#retryFailed").onclick = async () => {
  try {
    await api("/api/jobs/retry-failed", {});
  } catch (e) {
    $("#queueState").textContent = e.message;
  }
};
$("#dedupe").onclick = async () => {
  try {
    const r = await api("/api/jobs/dedupe", {});
    toast(r.removed ? `Removed ${r.removed} duplicates` : "No duplicates found");
  } catch (e) {
    toast(e.message);
  }
};
$("#clearAll").onclick = async () => {
  if (
    !confirm(
      "Clear the whole queue and stop current downloads? Saved videos are kept. Auto-download will not add the cleared videos again."
    )
  )
    return;
  try {
    const r = await api("/api/jobs/clear-all", {});
    toast(`Cleared ${r.removed} from the queue`);
  } catch (e) {
    toast(e.message);
  }
};
$("#clr").onclick = () =>
  api("/api/jobs/clear", {}).catch((e) => toast(e.message));
let fileMap = new Map(),
  feedSeed = String(Date.now()),
  feedList = [],
  feedTotal = 0,
  feedLoading = false,
  feedError = "",
  feedRequest = 0,
  openChannel = null,
  playerReturnContext = null;
let libraryChannelsLoaded = false,
  libraryChannelsTotal = 0,
  channelListLoading = false,
  channelListError = "",
  channelListRequest = 0,
  channelListPromise = null;
let channelVideos = [],
  channelVideosTotal = 0,
  channelVideosLoading = false,
  channelVideosError = "",
  channelVideoRequest = 0;
let librarySearchQuery = "",
  librarySearchItems = [],
  librarySearchTotal = 0,
  librarySearchLoading = false,
  librarySearchError = "",
  librarySearchSequence = 0,
  librarySearchTimer = null,
  librarySearchController = null;
const FEED_PAGE = 30,
  CHANNEL_PAGE = 30,
  entryOf = (f) => fileMap.get(f);
function rememberEntries(entries) {
  for (const entry of entries) fileMap.set(entry.video.file, entry);
}
const avatarInner = (c) =>
  c.avatar
    ? `<img src="${esc(c.avatar)}" alt="">`
    : esc((c.name || "?").slice(0, 1).toUpperCase());
const fmtBytes = (n) => {
  n = Number(n) || 0;
  if (n < 1024) return n + " B";
  const u = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do {
    n /= 1024;
    i++;
  } while (n >= 1024 && i < 3);
  return n.toFixed(n < 10 ? 2 : 1) + " " + u[i];
};
const cardHtml = ({
  video,
  channel,
}) => `<button type="button" class="media-card" data-file="${esc(
  video.file
)}" aria-label="Play ${esc(video.title)}">
 <span class="media-thumb">${
   video.thumb ? `<img src="${esc(video.thumb)}" loading="lazy" alt="">` : ""
 }${video.duration ? `<span class="dur">${dur(video.duration)}</span>` : ""}${
  pos[video.file] && video.duration
    ? `<span class="thumb-prog"><i style="width:${Math.min(
        100,
        (pos[video.file] / video.duration) * 100
      )}%"></i></span>`
    : ""
}</span>
 <span class="media-details"><span class="channel-mini">${avatarInner(
   channel
 )}</span><span class="media-copy"><span class="media-title">${esc(
  video.title
)}</span><span class="media-channel">${esc(
  channel.name
)}</span><span class="media-meta">${vmeta(
  video
)}</span></span></span></button>`;
const bindCards = (box) =>
  box
    .querySelectorAll("[data-file]")
    .forEach((b) => (b.onclick = () => playVideo(fileMap.get(b.dataset.file))));
function loadLib(fresh = false) {
  if (channelListLoading) return channelListPromise || Promise.resolve();
  const reset = fresh || !libraryChannelsLoaded;
  if (!reset && libraryChannels.length >= libraryChannelsTotal)
    return Promise.resolve();
  const offset = reset ? 0 : libraryChannels.length,
    request = ++channelListRequest;
  const selectedFolder =
    openChannel === null ? null : libraryChannels[openChannel]?.folder;
  channelListLoading = true;
  channelListError = "";
  renderChannels();
  const promise = (async () => {
    try {
      const result = await api(
        `/api/library?offset=${offset}&limit=${CHANNEL_PAGE}${
          fresh ? "&fresh=1" : ""
        }`
      );
      if (request !== channelListRequest) return;
      libraryChannels = reset
        ? result.items
        : libraryChannels.concat(result.items);
      libraryChannelsTotal = result.total;
      libraryChannelsLoaded = true;
      if (reset) {
        channelVideos = [];
        channelVideosTotal = 0;
        channelVideosError = "";
        channelVideoRequest++;
        openChannel = selectedFolder
          ? libraryChannels.findIndex(
              (channel) => channel.folder === selectedFolder
            )
          : null;
        if (openChannel < 0) openChannel = null;
      }
    } catch (error) {
      if (request === channelListRequest) channelListError = error.message;
      throw error;
    } finally {
      if (request === channelListRequest) {
        channelListLoading = false;
        channelListPromise = null;
        renderChannels();
      }
    }
  })();
  channelListPromise = promise;
  return promise;
}
async function loadFeed(reset, fresh = false) {
  if (feedLoading && !reset) return;
  const request = ++feedRequest;
  if (reset) {
    feedList = [];
    feedTotal = 0;
    feedError = "";
  }
  feedLoading = true;
  renderHome();
  try {
    const r = await api(
      `/api/feed?seed=${encodeURIComponent(feedSeed)}&offset=${
        feedList.length
      }&limit=${FEED_PAGE}${fresh ? "&fresh=1" : ""}`
    );
    if (request !== feedRequest) return;
    feedTotal = r.total;
    rememberEntries(r.items);
    feedList.push(...r.items);
  } catch (error) {
    if (request === feedRequest) feedError = error.message;
    throw error;
  } finally {
    if (request === feedRequest) {
      feedLoading = false;
      renderHome();
    }
  }
}
async function loadMoreLibrary() {
  if (librarySearchQuery) {
    if (!librarySearchLoading && !librarySearchError)
      await runLibrarySearch(librarySearchQuery, true);
  } else if (!feedError) await loadFeed(false);
}
const scrollLoader =
  "IntersectionObserver" in window
    ? new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            if (entry.target.id === "feedSentinel")
              loadMoreLibrary().catch(() => {});
            else if (entry.target.id === "channelSentinel")
              loadLib().catch(() => {});
            else if (entry.target.id === "channelVideoSentinel")
              loadChannelVideos(false);
          }
        },
        { rootMargin: "600px 0px" }
      )
    : null;
function refreshScrollTargets() {
  if (!scrollLoader) return;
  for (const id of [
    "feedSentinel",
    "channelSentinel",
    "channelVideoSentinel",
  ]) {
    const target = $("#" + id);
    scrollLoader.unobserve(target);
    if (!target.classList.contains("hide")) scrollLoader.observe(target);
  }
}
let scrollCheckPending = false;
window.addEventListener("scroll", () => {
  if (scrollCheckPending) return;
  scrollCheckPending = true;
  requestAnimationFrame(() => {
    scrollCheckPending = false;
    if (
      window.innerHeight + window.scrollY <
      document.documentElement.scrollHeight - 650
    )
      return;
    if (!$("#library").classList.contains("hide")) {
      if (
        librarySearchQuery
          ? !librarySearchLoading && !librarySearchError
          : !feedLoading && !feedError
      )
        loadMoreLibrary().catch(() => {});
    } else if (!$(".tab#channels").classList.contains("hide")) {
      if (openChannel !== null) {
        if (!channelVideosLoading && !channelVideosError)
          loadChannelVideos(false);
      } else if (
        !channelListLoading &&
        !channelListError &&
        libraryChannels.length < libraryChannelsTotal
      )
        loadLib().catch(() => {});
    }
  });
});
async function runLibrarySearch(query, append = false) {
  if (librarySearchLoading) return;
  const sequence = ++librarySearchSequence,
    controller = new AbortController();
  librarySearchController = controller;
  const offset = append ? librarySearchItems.length : 0;
  librarySearchLoading = true;
  renderHome();
  try {
    const r = await api(
      `/api/library/search?q=${encodeURIComponent(
        query
      )}&offset=${offset}&limit=${FEED_PAGE}`,
      null,
      { signal: controller.signal }
    );
    if (sequence === librarySearchSequence) {
      rememberEntries(r.items);
      librarySearchItems = append
        ? librarySearchItems.concat(r.items)
        : r.items;
      librarySearchTotal = r.total;
    }
  } catch (e) {
    if (e.name !== "AbortError" && sequence === librarySearchSequence)
      librarySearchError = e.message;
  } finally {
    if (sequence === librarySearchSequence) {
      librarySearchController = null;
      librarySearchLoading = false;
      renderHome();
    }
  }
}
function updateLibrarySearch() {
  librarySearchQuery = $("#libFilter").value.trim();
  clearTimeout(librarySearchTimer);
  librarySearchTimer = null;
  librarySearchSequence++;
  if (librarySearchController) {
    librarySearchController.abort();
    librarySearchController = null;
  }
  librarySearchError = "";
  librarySearchItems = [];
  librarySearchTotal = 0;
  librarySearchLoading = false;
  if (!librarySearchQuery) {
    renderHome();
    return;
  }
  renderHome();
  librarySearchTimer = setTimeout(
    () => runLibrarySearch(librarySearchQuery),
    250
  );
}
function renderHome() {
  const searching = Boolean(librarySearchQuery);
  const list = searching ? librarySearchItems : feedList;
  $("#libHeading").textContent = searching ? "Search results" : "Recommended";
  $("#libStatus").textContent =
    searching && librarySearchError
      ? `Could not search your library: ${librarySearchError}`
      : searching && librarySearchLoading && !list.length
      ? "Searching your library…"
      : !searching && feedError
      ? `Could not load recommendations: ${feedError}`
      : !searching && feedLoading && !list.length
      ? "Loading recommendations…"
      : list.length
      ? searching
        ? `${list.length} of ${librarySearchTotal} matching videos`
        : `${feedTotal} videos stored locally`
      : searching
      ? "No videos match your search."
      : feedTotal
      ? "No recommendations available."
      : "Your library is empty. Download videos from Add and they’ll show up here.";
  $("#lib").innerHTML = list.map(cardHtml).join("");
  const hasMore = searching
    ? librarySearchItems.length < librarySearchTotal && !librarySearchError
    : feedList.length < feedTotal && !feedError;
  const moreLoading = searching ? librarySearchLoading : feedLoading;
  $("#feedSentinel").classList.toggle("hide", !hasMore && !moreLoading);
  $("#feedSentinel").textContent = moreLoading ? "Loading more videos…" : "";
  bindCards($("#lib"));
  refreshScrollTargets();
}
function renderChannels() {
  $("#chanList").classList.toggle("hide", openChannel !== null);
  $("#chanPage").classList.toggle("hide", openChannel === null);
  $("#chanBack").textContent = playerReturnContext
    ? "← Back to video"
    : "← All channels";
  $("#channelListStatus").textContent = channelListError
    ? `Could not load channels: ${channelListError}`
    : channelListLoading
    ? "Loading channels…"
    : libraryChannelsLoaded
    ? `${libraryChannels.length} of ${libraryChannelsTotal} channels`
    : "";
  if (openChannel === null) {
    $("#chanList").innerHTML = libraryChannels.length
      ? libraryChannels
          .map(
            (c, i) =>
              `<button type="button" class="chan-card" data-ci="${i}"><span class="chan-av">${avatarInner(
                c
              )}</span><b>${esc(c.name)}</b><span class="mut">${
                c.followers ? fmtCount(c.followers) + " subscribers · " : ""
              }${c.videoCount} ${
                c.videoCount === 1 ? "video" : "videos"
              }</span></button>`
          )
          .join("")
      : '<div class="empty-state">No channels yet.<br>Download some videos and their channels will appear here.</div>';
    $("#chanList")
      .querySelectorAll("[data-ci]")
      .forEach(
        (b) =>
          (b.onclick = () => {
            openChannel = Number(b.dataset.ci);
            channelVideos = [];
            channelVideosTotal = 0;
            channelVideosError = "";
            renderChannels();
            loadChannelVideos(true);
            window.scrollTo(0, 0);
          })
      );
    const hasMore =
      libraryChannels.length < libraryChannelsTotal && !channelListError;
    $("#channelSentinel").classList.toggle(
      "hide",
      !hasMore && !channelListLoading
    );
    $("#channelSentinel").textContent = channelListLoading
      ? "Loading more channels…"
      : "";
    $("#channelVideoSentinel").classList.add("hide");
    refreshScrollTargets();
    return;
  }
  $("#channelSentinel").classList.add("hide");
  const c = libraryChannels[openChannel];
  if (!c) {
    openChannel = null;
    return renderChannels();
  }
  const vids = channelVideos.slice().sort(sorters[sortBy] || sorters.added);
  $("#chanHead").innerHTML = `<span class="chan-av">${avatarInner(
    c
  )}</span><div><h2>${esc(c.name)}</h2><p class="mut">${
    c.followers ? fmtCount(c.followers) + " subscribers · " : ""
  }${c.videoCount} ${c.videoCount === 1 ? "video" : "videos"}${
    c.url
      ? ` · <a href="${esc(
          c.url
        )}" target="_blank" rel="noopener">YouTube ↗</a>`
      : ""
  }</p>${
    c.description ? `<p class="chan-desc">${esc(c.description)}</p>` : ""
  }</div>`;
  $("#chanStatus").textContent = channelVideosError
    ? `Could not load videos: ${channelVideosError}`
    : channelVideosLoading
    ? "Loading videos…"
    : `${vids.length} of ${channelVideosTotal} videos`;
  $("#chanVideos").innerHTML = vids.map(cardHtml).join("");
  bindCards($("#chanVideos"));
  const hasMore = vids.length < channelVideosTotal && !channelVideosError;
  $("#channelVideoSentinel").classList.toggle(
    "hide",
    !hasMore && !channelVideosLoading
  );
  $("#channelVideoSentinel").textContent = channelVideosLoading
    ? "Loading more videos…"
    : "";
  refreshScrollTargets();
}
async function loadChannelVideos(reset) {
  const channel = libraryChannels[openChannel];
  if (!channel) return;
  if (reset) {
    channelVideos = [];
    channelVideosTotal = 0;
    channelVideosError = "";
  }
  if (channelVideosLoading && !reset) return;
  const request = ++channelVideoRequest,
    indexAtRequest = openChannel,
    offset = channelVideos.length;
  channelVideosLoading = true;
  renderChannels();
  try {
    const result = await api(
      `/api/library/channel?folder=${encodeURIComponent(
        channel.folder
      )}&offset=${offset}&limit=${FEED_PAGE}&sort=${encodeURIComponent(sortBy)}`
    );
    if (request !== channelVideoRequest || openChannel !== indexAtRequest)
      return;
    rememberEntries(result.items);
    channelVideos.push(...result.items);
    channelVideosTotal = result.total;
  } catch (error) {
    if (request === channelVideoRequest) {
      channelVideosError = error.message;
      toast(error.message);
    }
  } finally {
    if (request === channelVideoRequest) {
      channelVideosLoading = false;
      renderChannels();
    }
  }
}
const renderLib = () => {
  renderHome();
  renderChannels();
};
function findLibraryChannel(channel) {
  const normalize = (value) =>
    String(value || "")
      .trim()
      .toLowerCase()
      .replace(/\/+$/, "");
  return libraryChannels.findIndex(
    (candidate) =>
      (channel.id && candidate.id === channel.id) ||
      (channel.url &&
        candidate.url &&
        normalize(candidate.url) === normalize(channel.url)) ||
      (channel.name && normalize(candidate.name) === normalize(channel.name))
  );
}
async function ensureLibraryChannel(channel) {
  if (!libraryChannelsLoaded) await loadLib();
  let index = findLibraryChannel(channel);
  while (index < 0 && libraryChannels.length < libraryChannelsTotal) {
    const previousLength = libraryChannels.length;
    await loadLib();
    if (libraryChannels.length === previousLength) break;
    index = findLibraryChannel(channel);
  }
  return index;
}
async function openChannelVideos(channel) {
  playerReturnContext = pausePlayerForNavigation();
  let index;
  try {
    index = await ensureLibraryChannel(channel);
  } catch (error) {
    returnToPlayer();
    toast(error.message);
    return;
  }
  if (index >= 0) {
    $("#searchBackToPlayer").classList.add("hide");
    setTab("channels");
    openChannel = index;
    channelVideos = [];
    channelVideosTotal = 0;
    channelVideosError = "";
    renderChannels();
    await loadChannelVideos(true);
    window.scrollTo(0, 0);
    return;
  }
  if (channel.url) {
    $("#searchBackToPlayer").classList.remove("hide");
    $("#topic").value = "";
    $("#channels").value = channel.url;
    setTab("search");
    $("#searchForm").requestSubmit();
    return;
  }
  returnToPlayer();
  toast(`No videos found for ${channel.name}.`);
}
function pausePlayerForNavigation() {
  const media = $("#playerStage").querySelector("video,audio");
  const context = {
    tab: document.querySelector(".tab:not(.hide)")?.id || "library",
    openChannel,
    media,
    wasPlaying: Boolean(media && !media.paused && !media.ended),
    topic: $("#topic").value,
    channels: $("#channels").value,
    items,
    sel: new Set(sel),
  };
  if (media) {
    if (currentEntry && Number.isFinite(media.currentTime)) {
      pos[currentEntry.video.file] = media.currentTime;
      savePos();
    }
    media.pause();
    media.autoplay = false;
    media.remove();
  }
  $("#player").close();
  return context;
}
function returnToPlayer() {
  if (!playerReturnContext) return;
  const context = playerReturnContext;
  playerReturnContext = null;
  $("#searchBackToPlayer").classList.add("hide");
  openChannel = context.openChannel;
  $("#topic").value = context.topic;
  $("#channels").value = context.channels;
  items = context.items;
  sel = context.sel;
  renderResults();
  setTab(context.tab);
  if (context.tab === "channels") renderChannels();
  if (context.media) $("#playerStage").replaceChildren(context.media);
  if (!$("#player").open) {
    document.documentElement.classList.add("player-open");
    $("#player").showModal();
  }
  if (context.wasPlaying)
    context.media.play().catch(() => toast("Press play to resume the video."));
}
$("#chanBack").onclick = () => {
  if (playerReturnContext) return returnToPlayer();
  openChannel = null;
  renderChannels();
};
$("#searchBackToPlayer").onclick = returnToPlayer;
document
  .querySelectorAll(".seg button")
  .forEach((b) => (b.onclick = () => setTab(b.dataset.t)));
const ago2 = (t) => {
  if (!t) return "never";
  const m = Math.floor((Date.now() - t) / 6e4);
  return m < 1
    ? "just now"
    : m < 60
    ? `${m}m ago`
    : m < 1440
    ? `${Math.floor(m / 60)}h ago`
    : `${Math.floor(m / 1440)}d ago`;
};
const QL = {
  best: "Best",
  1080: "1080p",
  720: "720p",
  480: "480p",
  audio: "Audio",
};
async function loadRules() {
  try {
    const r = await api("/api/rules");
    $("#rules").innerHTML = r.length
      ? r
          .map((x) => {
            const busy = x.status === "scanning" || x.status === "waiting";
            const label = busy
              ? x.status === "scanning"
                ? "Scanning…"
                : "Waiting"
              : x.status === "error"
              ? "Error"
              : x.enabled
              ? "Active"
              : "Paused";
            const scope = x.topic
              ? x.channels.length
                ? `in ${x.channels.length} channel${
                    x.channels.length > 1 ? "s" : ""
                  }`
                : "YouTube-wide"
              : "whole channel";
            return `<div class="card rule"><div class="rule-top"><span class="media-title">${esc(
              x.topic || x.channels[0]
            )}</span><span class="pill ${
              busy
                ? "downloading"
                : x.status === "error"
                ? "error"
                : x.enabled
                ? "done"
                : ""
            }">${label}</span></div>
  <p class="mut">${scope} · ${QL[x.quality] || x.quality} · ${
              x.everyHours ? `re-checks every ${x.everyHours}h` : "one-time"
            }</p>
  <p class="mut">${fmtN(x.totalAdded)} queued so far · last scan ${ago2(
              x.lastScan
            )}${
              x.lastScan
                ? ` (${fmtN(x.lastFound)} found, ${fmtN(x.lastAdded)} new)`
                : ""
            }</p>${x.error ? `<p class="err">${esc(x.error)}</p>` : ""}
  <div class="row"><button data-act="scan" data-id="${x.id}" ${
              busy ? "disabled" : ""
            }>Scan now</button><button data-act="toggle" data-id="${x.id}">${
              x.enabled ? "Pause" : "Resume"
            }</button><button data-act="delete" data-id="${
              x.id
            }">Remove</button></div></div>`;
          })
          .join("")
      : '<div class="empty-state">No auto-download rules yet.<br>Add topics or channels above.</div>';
  } catch (e) {
    $("#rules").innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
}
$("#rules").onclick = async (e) => {
  const b = e.target.closest("[data-act]");
  if (!b || b.disabled) return;
  if (
    b.dataset.act === "delete" &&
    !confirm(
      "Remove this rule and its waiting downloads? Already downloaded videos are kept."
    )
  )
    return;
  try {
    await api("/api/rules/" + b.dataset.act, { id: Number(b.dataset.id) });
    loadRules();
    if (b.dataset.act === "scan") toast("Scan started");
  } catch (err) {
    toast(err.message);
  }
};
$("#autoAdd").onclick = async () => {
  $("#autoErr").textContent = "";
  const b = $("#autoAdd");
  b.disabled = true;
  try {
    await api("/api/rules", {
      topics: $("#autoTopics").value.split("\n"),
      channels: $("#autoChannels").value.split("\n"),
      quality: $("#autoQuality").value,
      everyHours: $("#autoEvery").value,
      depth: $("#autoDepth").value,
      skipShorts: $("#autoShorts").checked,
      minMin: $("#autoMin").value,
      maxMin: $("#autoMax").value,
    });
    $("#autoTopics").value = "";
    $("#autoChannels").value = "";
    toast("Auto-download started – scanning now");
    loadRules();
  } catch (e) {
    $("#autoErr").textContent = e.message;
  }
  b.disabled = false;
};
setInterval(() => {
  if (!$("#auto").classList.contains("hide")) loadRules();
}, 4000);
$("#libFilter").oninput = () => {
  if ($("#library").classList.contains("hide")) setTab("library");
  updateLibrarySearch();
};
$("#clearFilter").onclick = () => {
  $("#libFilter").value = "";
  updateLibrarySearch();
  $("#libFilter").focus();
};
$("#refreshLib").onclick = () => {
  if (librarySearchQuery) {
    updateLibrarySearch();
    return;
  }
  feedSeed = Date.now() + "-" + Math.random().toString(36).slice(2);
  loadFeed(true).catch((error) => toast(error.message));
};
$("#rate").onchange = () => {
  const m = $("#playerStage").querySelector("video,audio");
  if (m) m.playbackRate = +$("#rate").value;
  lsSet("lt.rate", $("#rate").value);
};
$("#delVideo").onclick = async () => {
  if (!currentEntry || !confirm("Delete this video and its files from disk?"))
    return;
  const { video, channel } = currentEntry;
  try {
    await api("/api/library/delete", {
      channel: channel.folder,
      video: video.dir,
    });
    libraryChannels = libraryChannels.map((item) =>
      item.folder === channel.folder
        ? { ...item, videoCount: Math.max(0, item.videoCount - 1) }
        : item
    );
    channelVideos = channelVideos.filter(
      (entry) => entry.video.file !== video.file
    );
    if (openChannel !== null)
      channelVideosTotal = Math.max(
        channelVideos.length,
        channelVideosTotal - 1
      );
    renderChannels();
    $("#player").close();
    toast("Video deleted");
    feedSeed = Date.now() + "-" + Math.random().toString(36).slice(2);
    loadFeed(true, true).catch((error) => toast(error.message));
    if (librarySearchQuery) updateLibrarySearch();
  } catch (e) {
    alert(e.message);
  }
};
$("#player").addEventListener("close", () =>
  document.documentElement.classList.remove("player-open")
);
$("#closePlayer").onclick = () => $("#player").close();
$("#player").addEventListener("close", () => {
  $("#playerStage").innerHTML = "";
});
initializePlayer();
loadFeed(true).catch(() => {});
function renderScheduleState(s) {
  const message = s.scheduleEnabled
    ? s.scheduleStatus === "running"
      ? `Window is active; downloads stop at ${s.scheduleStopTime} (host local time).`
      : `One-time window starts at ${s.scheduleStartTime} and stops at ${s.scheduleStopTime} (host local time).`
    : s.scheduleStatus === "completed"
    ? "Window completed. The queue is paused; resume it manually when ready."
    : "No scheduled download window.";
  $("#scheduleState").textContent = message;
}
async function loadSettings() {
  const s = await api("/api/settings");
  $("#ver").textContent = s.version;
  $("#dir").value = s.downloadDir;
  $("#conc").value = s.concurrency;
  $("#minFree").value = s.minFreeGB ?? 2;
  $("#cookiesBrowser").value = s.cookiesBrowser || "";
  $("#cookiesFile").value = s.cookiesFile || "";
  $("#fetchComments").checked = s.fetchComments === true;
  $("#commentLimit").value = s.commentLimit ?? 100;
  $("#commentLimit").disabled = !$("#fetchComments").checked;
  $("#scheduleEnabled").checked = s.scheduleEnabled === true;
  $("#scheduleStartTime").value = s.scheduleStartTime || "";
  $("#scheduleStopTime").value = s.scheduleStopTime || "";
  $("#streamAndSaveEnabled").checked = s.streamAndSaveEnabled === true;
  $("#audioLang").value = s.audioLang || "";
  $("#captionLang").value = s.captionLang || "";
  streamAndSaveEnabled = $("#streamAndSaveEnabled").checked;
  renderScheduleState(s);
  $("#cookiesStatus").textContent = s.cookiesFile
    ? "Saved cookies.txt path. Keep that file private."
    : s.cookiesBrowser
    ? `Saved browser: ${$("#cookiesBrowser").selectedOptions[0].textContent}`
    : "No YouTube cookies saved.";
  $("#cookiesWarning").textContent = s.cookiesFileWarning || "";
  $("#space").textContent = s.space
    ? `${s.space.freeGB.toFixed(1)} GB free of ${s.space.totalGB.toFixed(1)} GB`
    : s.spaceError
    ? `Could not check free disk space: ${s.spaceError}`
    : "";
  browse(s.downloadDir);
}
async function browse(p) {
  try {
    const r = await api("/api/fs?path=" + encodeURIComponent(p));
    cur = r.path;
    $("#cur").textContent = r.path;
    window.parentDir = r.parent;
    $("#dirs").innerHTML = r.dirs.map((d) => `<li>📁 ${esc(d)}</li>`).join("");
    [...$("#dirs").children].forEach(
      (li, i) =>
        (li.onclick = () => browse(r.path.replace(/\/$/, "") + "/" + r.dirs[i]))
    );
  } catch (e) {
    $("#serr2").textContent = e.message;
  }
}
$("#up").onclick = () => browse(window.parentDir || "/");
$("#use").onclick = () => {
  $("#dir").value = cur;
};
$("#cookiesBrowser").onchange = () => {
  if ($("#cookiesBrowser").value) $("#cookiesFile").value = "";
};
$("#cookiesFile").oninput = () => {
  if ($("#cookiesFile").value.trim()) $("#cookiesBrowser").value = "";
};
$("#fetchComments").onchange = () => {
  $("#commentLimit").disabled = !$("#fetchComments").checked;
};
$("#save").onclick = async () => {
  $("#serr2").textContent = "";
  try {
    const r = await api("/api/settings", {
      downloadDir: $("#dir").value,
      audioLang: $("#audioLang").value,
      captionLang: $("#captionLang").value,
      concurrency: $("#conc").value,
      minFreeGB: $("#minFree").value,
      cookiesBrowser: $("#cookiesBrowser").value,
      cookiesFile: $("#cookiesFile").value.trim(),
      fetchComments: $("#fetchComments").checked,
      commentLimit: Number($("#commentLimit").value),
      scheduleEnabled: $("#scheduleEnabled").checked,
      scheduleStartTime: $("#scheduleStartTime").value,
      scheduleStopTime: $("#scheduleStopTime").value,
      streamAndSaveEnabled: $("#streamAndSaveEnabled").checked,
    });
    if (
      $("#cookiesBrowser").value &&
      r.cookiesBrowser !== $("#cookiesBrowser").value
    )
      throw new Error(
        "The running server did not apply the browser setting. Restart Local Tube with the updated server, then save again."
      );
    if (Boolean($("#cookiesFile").value.trim()) !== r.cookiesFileSet)
      throw new Error(
        "The running server did not apply the cookies.txt setting. Restart Local Tube with the updated server, then save again."
      );
    if (Number(r.commentLimit) !== Number($("#commentLimit").value))
      throw new Error(
        "The running server did not apply the comment limit. Restart Local Tube with the updated server, then save again."
      );
    if (
      r.scheduleEnabled !== $("#scheduleEnabled").checked ||
      r.scheduleStartTime !== $("#scheduleStartTime").value ||
      r.scheduleStopTime !== $("#scheduleStopTime").value
    )
      throw new Error(
        "The running server did not apply the download schedule. Restart Local Tube with the updated server, then save again."
      );
    if (r.streamAndSaveEnabled !== $("#streamAndSaveEnabled").checked)
      throw new Error(
        "The running server did not apply stream-and-save. Restart Local Tube with the updated server, then save again."
      );
    streamAndSaveEnabled = r.streamAndSaveEnabled;
    renderResults();
    renderScheduleState(r);
    $("#cookiesStatus").textContent = r.cookiesFile
      ? "Saved cookies.txt path. Keep that file private."
      : r.cookiesBrowser
      ? `Saved browser: ${$("#cookiesBrowser").selectedOptions[0].textContent}`
      : "No YouTube cookies saved.";
    $("#cookiesWarning").textContent = r.cookiesFileWarning || "";
    $("#space").textContent = r.space
      ? `Saved ✓  ${r.space.freeGB.toFixed(
          1
        )} GB free of ${r.space.totalGB.toFixed(1)} GB`
      : r.spaceError
      ? `Saved, but could not check free disk space: ${r.spaceError}`
      : "Saved ✓";
    toast("Settings saved");
  } catch (e) {
    $("#serr2").textContent = e.message;
  }
};

document.addEventListener("keydown", (e) => {
  const player = document.getElementById("player");
  if (player && player.open) {
    const media = player.querySelector("video, audio");
    if (!media) return;

    switch (e.code) {
      case "Space":
        e.preventDefault();
        media.paused ? media.play() : media.pause();
        break;
      case "ArrowLeft":
        e.preventDefault();
        media.currentTime = Math.max(0, media.currentTime - 10);
        break;
      case "ArrowRight":
      case "KeyD":
        e.preventDefault();
        media.currentTime = Number.isFinite(media.duration)
          ? Math.min(media.duration, media.currentTime + 10)
          : media.currentTime + 10;
        break;
      case "ArrowUp":
      case "KeyW":
        e.preventDefault();
        media.volume = Math.min(1, media.volume + 0.05);
        break;
      case "ArrowDown":
      case "KeyS":
        e.preventDefault();
        media.volume = Math.max(0, media.volume - 0.05);
        break;
    }
  }
});
