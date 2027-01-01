let currentEntry = null;
let upNext = [];
let playToken = 0;
let activeComments = null;
let commentsScrollPending = false;

function playerCard(entry, index, attribute) {
  const { video, channel } = entry;
  return `<button type="button" class="next-card" ${attribute}="${index}" aria-label="Play ${esc(
    video.title
  )}">
    <span class="next-thumb">
      ${
        video.thumb
          ? `<img src="${esc(video.thumb)}" loading="lazy" alt="">`
          : ""
      }
      ${video.duration ? `<span>${dur(video.duration)}</span>` : ""}
    </span>
    <span class="next-copy">
      <strong>${esc(video.title)}</strong>
      <small>${esc(channel.name)}${
    video.viewCount ? ` · ${fmtCount(video.viewCount)} views` : ""
  }</small>
    </span>
  </button>`;
}

function renderUpNext(loading = false) {
  $("#nextCount").textContent = upNext.length
    ? `${upNext.length} suggestions`
    : loading
    ? "Finding videos…"
    : "";
  $("#nextItems").innerHTML = upNext.length
    ? upNext
        .map((entry, index) => playerCard(entry, index, "data-next"))
        .join("")
    : `<p class="next-empty">${
        loading ? "Finding related videos…" : "No related videos yet."
      }</p>`;
  $("#nextItems")
    .querySelectorAll("[data-next]")
    .forEach((button) => {
      button.onclick = () => playVideo(upNext[Number(button.dataset.next)]);
    });
}

function renderComment(comment) {
  const likes = fmtCount(comment.likeCount);
  const timestamp = fmtCommentDate(comment.timestamp);
  return `<article class="comment"><div class="comment-head"><strong>${esc(
    comment.author || "Unknown"
  )}</strong><span>${timestamp ? `${timestamp} · ` : ""}${
    likes ? `♥ ${likes}` : ""
  }</span></div><div class="comment-text">${esc(
    comment.text || ""
  )}</div></article>`;
}

function emptyCommentsMessage(video) {
  return video.commentCount !== null && video.commentCount !== undefined
    ? "<p>Comment count is available, but comment text was not saved. Enable Fetch comments when available in Storage before downloading; existing files are not updated automatically, and YouTube may not provide comments.</p>"
    : "<p>No comment text saved. Enable Fetch comments when available in Storage before downloading; YouTube may not provide comments for every video.</p>";
}

function updateCommentPreview(state) {
  const preview = $("#commentsPreviewContent");
  if (!preview) return;
  const first = state.items.querySelector(".comment");
  preview.replaceChildren();
  if (!first) {
    preview.textContent = state.loading
      ? "Loading the first comment…"
      : "No comment text saved. Enable Fetch comments when available in Storage before downloading; YouTube may not provide comments for every video.";
    return;
  }
  const author = document.createElement("strong");
  author.textContent = first.querySelector(".comment-head strong").textContent;
  const text = document.createElement("span");
  text.textContent = first.querySelector(".comment-text").textContent;
  preview.append(author, text);
}

function setCommentsOpen(open) {
  const section = $("#videoComments");
  const preview = $("#commentsPreview");
  const body = $(".comments-body");
  if (!section || !preview || !body) return;
  section.classList.toggle("comments-open", open);
  preview.setAttribute("aria-expanded", String(open));
  if (open) {
    section.setAttribute("role", "dialog");
    section.setAttribute("aria-label", "Comments");
  } else {
    section.removeAttribute("role");
    section.removeAttribute("aria-label");
  }
  if (activeComments)
    activeComments.scrollRoot = open ? body : $(".player-layout");
  if (open) $("#closeComments").focus();
  else if (preview.getClientRects().length) preview.focus();
}

function loadCommentsNearViewport(root = $(".player-layout")) {
  const state = activeComments;
  if (
    !state ||
    state.loading ||
    (state.total !== null && state.offset >= state.total)
  )
    return;
  if (
    window.matchMedia("(max-width: 1000px)").matches &&
    !$("#videoComments")?.classList.contains("comments-open")
  )
    return;
  const rootBounds = root.getBoundingClientRect();
  const sentinel = state.sentinel.getBoundingClientRect();
  if (
    sentinel.top <= rootBounds.bottom + 250 &&
    sentinel.bottom >= rootBounds.top - 250
  ) {
    loadCommentPage(state);
  }
}

async function loadCommentPage(state) {
  if (state !== activeComments || state.loading) return;
  const offset = state.items.querySelectorAll(".comment").length;
  state.offset = offset;
  if (state.total !== null && offset >= state.total) return;

  state.loading = true;
  state.sentinel.classList.remove("hide");
  state.sentinel.textContent = "Loading comments…";
  try {
    const result = await api("/api/library/comments", {
      file: state.file,
      offset,
      limit: 20,
    });
    if (state !== activeComments || state.token !== playToken) return;
    if (!result.items.length && offset < result.total) {
      throw new Error(
        "The comments page was empty before the end of the saved comments."
      );
    }

    if (!result.offset && !result.items.length) {
      state.items.innerHTML = emptyCommentsMessage(state.video);
    } else {
      state.items.insertAdjacentHTML(
        "beforeend",
        result.items.map(renderComment).join("")
      );
    }
    updateCommentPreview(state);
    state.offset = offset + result.items.length;
    state.total = result.total;
    if (state.offset < state.total) {
      state.sentinel.textContent = `Loaded ${state.offset} of ${state.total} saved comments. Scroll for more.`;
    } else {
      state.sentinel.classList.add("hide");
      state.sentinel.textContent = "";
    }
  } catch (error) {
    if (state !== activeComments || state.token !== playToken) return;
    state.sentinel.innerHTML = `<span class="err">Could not load comments: ${esc(
      error.message
    )}</span> <button type="button" class="comment-retry">Retry</button>`;
    state.sentinel.querySelector(".comment-retry").onclick = () =>
      loadCommentPage(state);
    $("#commentsPreviewContent").textContent =
      "Could not load comments. Tap to retry.";
  } finally {
    if (state === activeComments) state.loading = false;
  }
}

async function playVideo(entry) {
  if (!entry) return;

  const token = ++playToken;
  activeComments = null;
  if (
    !entry.video.fullDetails &&
    !entry.video.file.startsWith("/api/stream/")
  ) {
    try {
      entry = await api("/api/library/video", { file: entry.video.file });
    } catch (error) {
      if (token === playToken) toast(error.message);
      return;
    }
  }
  if (token !== playToken) return;

  if (playerReturnContext) {
    playerReturnContext = null;
    $("#searchBackToPlayer").classList.add("hide");
  }

  const { video, channel } = entry;
  const dialog = $("#player");

  $("#playerTitle").textContent = video.title;
  $(
    "#playerChannel"
  ).innerHTML = `<span class="player-channel-avatar">${avatarInner(
    channel
  )}</span><span class="pc-text"><span class="pc-name">${esc(
    channel.name
  )}</span>${
    channel.followers
      ? `<span class="pc-subs">${fmtCount(
          channel.followers
        )} subscribers</span>`
      : ""
  }</span>`;
  $("#playerChannel").setAttribute(
    "aria-label",
    `Show videos from ${channel.name}`
  );
  $("#delVideo").classList.toggle("hide", !(video.dir && channel.folder));
  $("#playerPlaybackStatus").textContent = video.file.startsWith("/api/stream/")
    ? "Streaming while saving this video to your library."
    : "";

  const stats = [
    video.viewCount !== null && fmtCount(video.viewCount)
      ? `◉ ${fmtCount(video.viewCount)} views`
      : "",
    video.likeCount !== null && fmtCount(video.likeCount)
      ? `♥ ${fmtCount(video.likeCount)} likes`
      : "",
    video.commentCount !== null && fmtCount(video.commentCount)
      ? `▱ ${fmtCount(video.commentCount)} comments`
      : "",
    fmtDate(video.uploadDate),
    video.duration ? dur(video.duration) : "",
  ].filter(Boolean);
  $("#videoStats").innerHTML = stats.length
    ? stats.map((stat) => `<span>${esc(stat)}</span>`).join("")
    : "<span>No extra metadata saved</span>";

  $(
    "#videoDetails"
  ).innerHTML = `<div class="video-desc" id="videoDesc" role="button" tabindex="0" aria-expanded="false"><div class="desc-text">${esc(
    video.description || "No description saved for this video."
  )}</div><span class="desc-more">…more</span></div><section class="video-comments" id="videoComments"><h3>${
    fmtCount(video.commentCount)
      ? `${fmtCount(video.commentCount)} Comments`
      : "Comments"
  }</h3><button type="button" class="comments-preview" id="commentsPreview" aria-haspopup="dialog" aria-expanded="false" aria-controls="commentsBody"><span class="comments-preview-content" id="commentsPreviewContent">Loading the first comment…</span><span class="comments-preview-action">View comments</span></button><button type="button" class="comments-close" id="closeComments" aria-label="Close comments">×</button><div class="comments-body" id="commentsBody"><div id="commentItems"></div><div id="commentsSentinel" class="comments-sentinel">Loading comments…</div></div></section>`;
  $("#commentsPreview").onclick = () => setCommentsOpen(true);
  $("#closeComments").onclick = () => setCommentsOpen(false);
  const desc = $("#videoDesc");
  const toggleDesc = () => {
    const open = desc.classList.toggle("open");
    desc.setAttribute("aria-expanded", String(open));
    desc.querySelector(".desc-more").textContent = open ? "Show less" : "…more";
  };
  desc.onclick = toggleDesc;
  desc.onkeydown = (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggleDesc();
    }
  };
  const commentContent = $("#commentItems");
  const commentSentinel = $("#commentsSentinel");
  if (video.file.startsWith("/api/stream/")) {
    commentContent.innerHTML =
      "<p>Saved comments are unavailable while this video is streaming.</p>";
    commentSentinel.classList.add("hide");
    $("#commentsPreviewContent").textContent =
      "Saved comments are unavailable while streaming.";
    $("#commentsPreview").disabled = true;
  } else {
    activeComments = {
      file: video.file,
      video,
      token,
      items: commentContent,
      sentinel: commentSentinel,
      offset: 0,
      total: null,
      loading: false,
      scrollRoot: $(".player-layout"),
    };
    const commentState = activeComments;
    $(".comments-body").addEventListener(
      "scroll",
      () => {
        if (activeComments !== commentState || commentsScrollPending) return;
        commentsScrollPending = true;
        setTimeout(() => {
          commentsScrollPending = false;
          if (activeComments === commentState)
            loadCommentsNearViewport(commentState.scrollRoot);
        }, 100);
      },
      { passive: true }
    );
    loadCommentPage(commentState);
  }

  $("#playerStage").innerHTML = video.audio
    ? `<audio controls autoplay preload="metadata" src="${esc(
        video.file
      )}">Your browser does not support audio playback.</audio>`
    : `<video controls autoplay playsinline preload="metadata" poster="${esc(
        video.thumb || ""
      )}" src="${esc(
        video.file
      )}">${(video.subtitles || [])
        .map((s) => `<track kind="subtitles" srclang="${esc(s.lang)}" label="${esc(s.lang)}" src="${esc(s.url)}">`)
        .join("")}Your browser does not support video playback.</video>`;

  upNext = [];
  renderUpNext(true);
  api("/api/related", { file: video.file, excludeIds: [...watchedVideos] })
    .then((result) => {
      if (token !== playToken) return;
      rememberEntries(result.items);
      upNext = result.items.filter(
        (candidate) =>
          !watchedVideos.has(candidate.video.id || candidate.video.file)
      );
      renderUpNext();
    })
    .catch(() => {
      if (token === playToken) renderUpNext();
    });

  const media = $("#playerStage").querySelector("video,audio");
  media.addEventListener("play", () => markWatched(video));
  media.addEventListener(
    "ended",
    () => {
      if (token !== playToken) return;
      pos[video.file] = 0;
      savePos();
      if ($("#autoplayNext").checked && upNext[0]) playVideo(upNext[0]);
    },
    { once: true }
  );
  media.addEventListener(
    "error",
    () => {
      const message = document.createElement("p");
      message.className = "player-error";
      message.textContent =
        "This browser could not play this file. It may be unavailable or use codecs this browser does not support.";
      $("#playerStage").append(message);
    },
    { once: true }
  );

  currentEntry = entry;
  $("#rate").value = ls("lt.rate", "1");
  media.addEventListener(
    "loadedmetadata",
    () => {
      const position = pos[video.file];
      if (position && position < media.duration - 10)
        media.currentTime = position;
      media.playbackRate = Number($("#rate").value);
      if (!video.audio && media.videoWidth === 0) {
        const message = document.createElement("p");
        message.className = "player-error";
        message.textContent =
          "Sound only: this browser cannot decode the video codec of this file (VP9/AV1). Re-download it (new downloads prefer H.264) or open it in VLC.";
        $("#playerStage").append(message);
      }
    },
    { once: true }
  );
  media.addEventListener("timeupdate", () => {
    if (!media.duration) return;
    const now = Date.now();
    if (now - (media._s || 0) <= 3000) return;
    media._s = now;
    pos[video.file] =
      media.currentTime > media.duration - 10 ? 0 : media.currentTime;
    savePos();
  });

  if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: video.title,
      artist: channel.name,
      artwork: video.thumb
        ? [{ src: video.thumb, sizes: "512x512", type: "image/jpeg" }]
        : [],
    });
    navigator.mediaSession.setActionHandler("nexttrack", () => {
      if (upNext[0]) playVideo(upNext[0]);
    });
  }

  if (!dialog.open) {
    document.documentElement.classList.add("player-open");
    dialog.showModal();
  }
}

function initializePlayer() {
  $("#autoplayNext").checked = ls("lt.autoplay", "1") === "1";
  $("#autoplayNext").onchange = () =>
    lsSet("lt.autoplay", $("#autoplayNext").checked ? "1" : "0");
  $(".player-layout").addEventListener(
    "scroll",
    () => {
      if (commentsScrollPending) return;
      commentsScrollPending = true;
      const state = activeComments;
      setTimeout(() => {
        commentsScrollPending = false;
        if (state !== activeComments) return;
        loadCommentsNearViewport(state.scrollRoot);
      }, 100);
    },
    { passive: true }
  );
  window.addEventListener("resize", () => {
    if (
      window.innerWidth > 1000 &&
      $("#videoComments")?.classList.contains("comments-open")
    ) {
      setCommentsOpen(false);
    }
  });
  document.addEventListener("keydown", (event) => {
    if (
      event.key === "Escape" &&
      $("#videoComments")?.classList.contains("comments-open")
    ) {
      event.preventDefault();
      event.stopPropagation();
      setCommentsOpen(false);
    }
  });
  $("#playerChannel").onclick = () => {
    if (currentEntry) openChannelVideos(currentEntry.channel);
  };
}
