(() => {
  const page = $("#playlists");
  const box = document.createElement("dialog");
  box.className = "pl-dialog";
  document.body.append(box);

  let lists = [];
  let editing = null; // id of the playlist being edited
  let adding = null; // video file waiting to be put in a playlist
  let playing = null; // { name, items, index }
  let found = [];

  const load = async () => (lists = await api("/api/playlists"));
  const send = (body) => api("/api/playlists", body);
  const guard = (fn) => async (...args) => {
    try {
      await fn(...args);
    } catch (error) {
      toast(error.message);
    }
  };
  const button = (label, act, i = "", extra = "") =>
    `<button type="button" data-act="${act}" data-i="${i}" ${extra}>${label}</button>`;
  const thumb = (e) =>
    `<span class="pl-thumb">${e.video.thumb ? `<img src="${esc(e.video.thumb)}" loading="lazy" alt="">` : ""}</span>`;
  const row = (e, actions) =>
    `<div class="pl-row">${thumb(e)}<span class="pl-grow">${esc(e.video.title)}<br><small class="mut">${esc(e.channel.name)}</small></span>${actions}</div>`;
  const has = (list, file) => list.items.some((e) => e.video.file === file);
  const createRow = `<div class="pl-bar"><input class="pl-grow" id="plName" maxlength="100" placeholder="New playlist name">${button("Create", "create")}</div>`;

  function renderPage() {
    const list = lists.find((l) => l.id === editing);
    if (!list) {
      page.innerHTML = `<div class="pl-bar"><h2>Playlists</h2></div>${adding ? "" : createRow}<div class="pl-grid">${lists
        .map((l, i) => {
          const cover = l.items[0]?.video.thumb;
          return `<div><button type="button" class="pl-cover" data-act="open" data-i="${i}" aria-label="Play ${esc(l.name)}">${cover ? `<img src="${esc(cover)}" alt="">` : ""}<span>${l.items.length} videos</span></button><div class="pl-bar"><strong class="pl-grow">${esc(l.name)}</strong>${button("Edit", "edit", i)}</div></div>`;
        })
        .join("")}</div>${lists.length ? "" : `<p class="mut">No playlists yet. Name one above to start.</p>`}`;
      return;
    }
    page.innerHTML = `<div class="pl-bar">${button("← Back", "back")}<h2>${esc(list.name)}</h2></div>
      <div class="pl-bar">${button("▶ Play all", "play", 0)}${button("Rename", "rename")}${button("Delete playlist", "delete", "", 'class="danger"')}</div>
      <div class="pl-bar"><input class="pl-grow" id="plFind" placeholder="Search your library to add videos">${button("Search", "find")}</div><div id="plFound"></div>
      ${list.items.map((e, i) => row(e, button("▶", "play", i, 'aria-label="Play"') + button("Remove", "remove", i))).join("") || `<p class="mut">No videos yet.</p>`}`;
    renderFound();
  }

  function renderFound() {
    const list = lists.find((l) => l.id === editing);
    const target = $("#plFound");
    if (!list || !target) return;
    target.innerHTML = found
      .map((e, i) =>
        row(e, has(list, e.video.file) ? button("✓ Added", "", "", "disabled") : button("Add", "addFound", i))
      )
      .join("");
  }

  function renderPicker() {
    box.innerHTML = `<div class="pl-bar"><h3 class="pl-grow">Add to playlist</h3>${button("Close", "close")}</div>${createRow}${lists
      .map(
        (l, i) =>
          `<div class="pl-row"><span class="pl-grow">${esc(l.name)}</span>${has(l, adding) ? button("✓ Added", "", "", "disabled") : button("Add", "pick", i)}</div>`
      )
      .join("")}`;
  }

  // Playlist mode: the Up next panel shows the whole list, and "next" follows it.
  const originalUpNext = renderUpNext;
  renderUpNext = (loading) => {
    const heading = $(".next-head h3");
    heading.textContent = playing ? playing.name : "Up next";
    if (!playing) return originalUpNext(loading);
    upNext = playing.items.slice(playing.index + 1);
    $("#nextCount").textContent = `${playing.index + 1} / ${playing.items.length}`;
    $("#nextItems").innerHTML = playing.items
      .map((e, i) => {
        const card = playerCard(e, i, "data-pl");
        return i === playing.index ? card.replace('class="next-card"', 'class="next-card pl-current" aria-current="true"') : card;
      })
      .join("");
    const items = playing.items;
    const name = playing.name;
    $("#nextItems")
      .querySelectorAll("[data-pl]")
      .forEach((b) => (b.onclick = () => playList(name, items, Number(b.dataset.pl))));
  };

  // Previous / next: media keys, Shift+P / Shift+N, and buttons on the video.
  let history = [];
  let goingBack = false;
  const previousEntry = () =>
    playing ? playing.items[playing.index - 1] : history[history.length - 1];
  function previousVideo() {
    const entry = previousEntry();
    if (!entry) return;
    if (!playing) history.pop();
    goingBack = true;
    playVideo(entry);
    goingBack = false;
  }
  const nextVideo = () => upNext[0] && playVideo(upNext[0]);

  function addControls() {
    const stage = $("#playerStage");
    stage.querySelector(".stage-nav")?.remove();
    const bar = document.createElement("div");
    bar.className = "stage-nav";
    bar.innerHTML = `<button type="button" aria-label="Previous video" ${previousEntry() ? "" : "disabled"}>⏮</button><button type="button" aria-label="Next video">⏭</button>`;
    const [back, forward] = bar.querySelectorAll("button");
    if (back) back.onclick = previousVideo;
    if (forward) forward.onclick = nextVideo;
    stage.append(bar);
    wake();
  }
  // Visibility is set inline: a focused button or a stale stylesheet cannot keep them up.
  let sleep;
  function show(visible) {
    const stage = $("#playerStage");
    const bar = stage.querySelector(".stage-nav");
    if (!bar) return;
    const on = visible || Boolean(stage.querySelector("audio"));
    bar.style.opacity = on ? "1" : "0";
    bar.style.visibility = on ? "visible" : "hidden";
  }
  function wake() {
    clearTimeout(sleep);
    show(true);
    sleep = setTimeout(() => show(false), 2500);
  }
  for (const type of ["pointerdown", "pointermove"]) $("#playerStage").addEventListener(type, wake);
  $("#playerStage").addEventListener("pointerleave", (event) => {
    if (event.pointerType === "mouse") show(false);
  });

  const originalPlay = playVideo;
  playVideo = async (entry) => {
    const before = $("#player").open ? currentEntry : null;
    if (playing) {
      const index = playing.items.findIndex((e) => e.video.file === entry?.video.file);
      if (index < 0) playing = null;
      else playing.index = index;
    }
    if (!goingBack && before && before.video.file !== entry?.video.file) history.push(before);
    await originalPlay(entry);
    addControls();
    if ("mediaSession" in navigator) {
      navigator.mediaSession.setActionHandler("previoustrack", previousVideo);
      navigator.mediaSession.setActionHandler("nexttrack", nextVideo);
    }
  };
  document.addEventListener("keydown", (event) => {
    if (!$("#player").open || !event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
    const key = event.key.toLowerCase();
    if (key !== "p" && key !== "n") return;
    event.preventDefault();
    (key === "p" ? previousVideo : nextVideo)();
  });
  function playList(name, items, index) {
    if (!items[index]) return toast("This playlist is empty. Press Edit to add videos.");
    playing = { name, items, index };
    playVideo(items[index]);
  }
  $("#player").addEventListener("close", () => {
    playing = null;
    history = [];
  });

  const onClick = guard(async (event) => {
    const target = event.target.closest("[data-act]");
    if (!target) return;
    const { act } = target.dataset;
    const i = Number(target.dataset.i);
    const list = lists.find((l) => l.id === editing);
    const inPicker = box.contains(target);
    if (act === "close") return box.close();
    if (act === "open") return playList(lists[i].name, lists[i].items, 0);
    if (act === "play") return playList(list.name, list.items, i);
    if (act === "edit") {
      editing = lists[i].id;
      found = [];
    }
    if (act === "back") editing = null;
    if (act === "find") {
      const q = $("#plFind").value.trim();
      if (!q) return;
      found = (await api(`/api/library/search?q=${encodeURIComponent(q)}`)).items;
      if (!found.length) toast("Nothing found");
      return renderFound();
    }
    if (act === "create") {
      const name = (inPicker ? box : page).querySelector("#plName").value;
      await send({ action: "create", name, file: inPicker ? adding : undefined });
      if (inPicker) {
        box.close();
        toast("Added to new playlist");
      }
    }
    if (act === "pick") {
      const r = await send({ action: "add", id: lists[i].id, file: adding });
      toast(r.duplicate ? "Already in that playlist" : `Added to ${lists[i].name}`);
      box.close();
    }
    if (act === "rename") {
      const name = prompt("New name", list.name);
      if (!name) return;
      await send({ action: "rename", id: editing, name });
    }
    if (act === "delete") {
      if (!confirm(`Delete "${list.name}"? The videos stay in your library.`)) return;
      await send({ action: "delete", id: editing });
      editing = null;
    }
    if (act === "remove") await send({ action: "remove", id: editing, key: list.items[i].key });
    if (act === "addFound") {
      const r = await send({ action: "add", id: editing, file: found[i].video.file });
      toast(r.duplicate ? "Already in this playlist" : "Added");
    }
    await load();
    renderPage();
  });
  for (const root of [page, box]) {
    root.addEventListener("click", onClick);
    root.addEventListener("keydown", (event) => {
      const id = event.target.id;
      if (event.key !== "Enter" || !id) return;
      event.preventDefault();
      root.querySelector(`[data-act="${id === "plName" ? "create" : "find"}"]`)?.click();
    });
  }

  const originalTab = setTab;
  setTab = (tabId) => {
    originalTab(tabId);
    if (tabId !== "playlists") return;
    adding = null;
    guard(async () => {
      await load();
      renderPage();
    })();
  };
  $("#addToList").onclick = guard(async () => {
    const file = currentEntry?.video.file;
    if (!file || file.startsWith("/api/stream/")) return toast("Wait until the video is saved.");
    await load();
    adding = file;
    renderPicker();
    box.showModal();
  });
})();
