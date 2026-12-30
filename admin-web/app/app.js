(function () {
  "use strict";

  const ANILIBRIA_BASE = "https://anilibria.top";
  const ANILIST_URL = "https://graphql.anilist.co";
  const HISTORY_KEY = "akari_ios_history_v1";
  const FAV_KEY = "akari_ios_favs_v1";
  const STREAK_KEY = "akari_ios_streak_v1";
  const AUTOSKIP_KEY = "akari_ios_autoskip_v1";

  const state = {
    currentAnime: null,
    currentRelease: null,
    currentEpisode: null,
    currentQuality: "1080p",
    skipIntervals: { opening: null, ending: null },
    autoSkipped: null,
    hlsInstance: null,
    autoSkip: localStorage.getItem(AUTOSKIP_KEY) === "1",
    detailReqId: 0,
    playReqId: 0,
    searchReqId: 0,
    pendingMetaHandler: null,
  };

  const $ = (id) => document.getElementById(id);

  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => {
      el.hidden = true;
    }, 2600);
  }

  function stripAdsQuery(url) {
    if (!url || typeof url !== "string") return null;
    return url.split("?")[0];
  }

  function posterUrl(release) {
    const src =
      release?.poster?.optimized?.preview ||
      release?.poster?.preview ||
      release?.poster?.src ||
      "";
    if (!src) return "/avatars/icon-classic.png";
    return src.startsWith("http") ? src : `${ANILIBRIA_BASE}${src}`;
  }

  // --- Local History, Favorites & Streak ---
  function loadJson(key, fallback) {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || "null");
      return parsed ?? fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {}
  }

  function todayKey(offsetDays = 0) {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
      d.getDate()
    ).padStart(2, "0")}`;
  }

  function recordStreakDay() {
    const days = loadJson(STREAK_KEY, []);
    const key = todayKey(0);
    if (!days.includes(key)) {
      days.push(key);
      saveJson(STREAK_KEY, days.slice(-365));
      renderStreak();
    }
  }

  function computeStreak() {
    const days = new Set(loadJson(STREAK_KEY, []));
    let streak = 0;
    let offset = days.has(todayKey(0)) ? 0 : days.has(todayKey(-1)) ? -1 : null;
    while (offset !== null && days.has(todayKey(offset))) {
      streak += 1;
      offset -= 1;
    }
    const labels = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
    const week = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const k = todayKey(-i);
      week.push({ label: labels[d.getDay()], active: days.has(k) });
    }
    return { streak, week, watchedToday: days.has(todayKey(0)) };
  }

  function renderStreak() {
    const { streak, week, watchedToday } = computeStreak();
    const badge = $("streakBadge");
    if (streak > 0) {
      badge.hidden = false;
      $("streakCount").textContent = String(streak);
    } else {
      badge.hidden = true;
    }
    $("profileStreakTitle").textContent =
      streak > 0 ? `Серия: ${streak} дн. подряд` : "Серия дней: старт сегодня";
    $("profileStreakSub").textContent = watchedToday
      ? "Сегодняшний день уже засчитан!"
      : "Посмотри 1 серию, чтобы продлить серию дней";
    const strip = $("weekStrip");
    strip.innerHTML = "";
    week.forEach((d) => {
      const cell = document.createElement("div");
      cell.className = `day-cell${d.active ? " active" : ""}`;
      cell.textContent = `${d.label} ${d.active ? "✓" : "·"}`;
      strip.appendChild(cell);
    });
  }

  function saveContinueEntry(anime, episodeOrdinal, timeSec) {
    const list = loadJson(HISTORY_KEY, []).filter((x) => x.key !== anime.key);
    list.unshift({
      ...anime,
      episode: episodeOrdinal,
      timeSec: Math.floor(timeSec || 0),
      updatedAt: Date.now(),
    });
    saveJson(HISTORY_KEY, list.slice(0, 16));
    renderContinue();
  }

  function renderContinue() {
    const list = loadJson(HISTORY_KEY, []);
    const block = $("continueBlock");
    const row = $("continueRow");
    if (!list.length) {
      block.hidden = true;
      return;
    }
    block.hidden = false;
    row.innerHTML = "";
    list.forEach((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "continue-card";
      btn.innerHTML = `
        <img src="${item.poster}" alt="" loading="lazy" decoding="async" />
        <div>
          <div class="continue-card-title"></div>
          <div class="continue-card-meta">Серия ${item.episode}</div>
        </div>
      `;
      const img = btn.querySelector("img");
      img.addEventListener("error", () => { img.src = "/avatars/icon-classic.png"; }, { once: true });
      btn.querySelector(".continue-card-title").textContent = item.title;
      btn.addEventListener("click", () => openAnimeDetail(item, item.episode, item.timeSec));
      row.appendChild(btn);
    });
  }

  function isFav(key) {
    return loadJson(FAV_KEY, []).some((x) => x.key === key);
  }

  function toggleFav(anime) {
    const list = loadJson(FAV_KEY, []);
    const exists = list.some((x) => x.key === anime.key);
    const next = exists ? list.filter((x) => x.key !== anime.key) : [anime, ...list];
    saveJson(FAV_KEY, next.slice(0, 100));
    renderFavorites();
    updateFavButton();
    showToast(exists ? "Убрано из избранного" : "Добавлено в избранное");
  }

  function updateFavButton() {
    const btn = $("favToggleBtn");
    if (!state.currentAnime) return;
    const active = isFav(state.currentAnime.key);
    btn.classList.toggle("active", active);
    btn.textContent = active ? "★" : "☆";
  }

  function renderFavorites() {
    const list = loadJson(FAV_KEY, []);
    $("favCount").textContent = String(list.length);
    $("favEmpty").hidden = list.length > 0;
    renderCards($("favoritesGrid"), list);
  }

  // --- APIs ---
  async function anilibriaJson(path) {
    const resp = await fetch(`${ANILIBRIA_BASE}${path}`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.json();
  }

  async function anilistQuery(query, variables = {}) {
    const resp = await fetch(ANILIST_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    if (!resp.ok) throw new Error(`AniList HTTP ${resp.status}`);
    const json = await resp.json();
    return json.data;
  }

  function mapAniLibriaRelease(r) {
    return {
      key: `al_${r.id}`,
      anilibriaId: r.id,
      malId: r?.mal?.id || null,
      title: r?.name?.main || r?.name?.english || "Аниме",
      subtitle: r?.name?.english || "",
      poster: posterUrl(r),
      year: r.year || null,
      score: r?.rating?.average ? Number(r.rating.average).toFixed(1) : null,
      description: r.description || "",
      genres: Array.isArray(r.genres) ? r.genres.map((g) => g.name).filter(Boolean) : [],
    };
  }

  function mapAniListMedia(m) {
    return {
      key: `anilist_${m.id}`,
      anilibriaId: null,
      anilistId: m.id,
      malId: m.idMal || null,
      title: m.title?.english || m.title?.romaji || "Anime",
      subtitle: m.title?.romaji || "",
      poster: m.coverImage?.large || "/avatars/icon-classic.png",
      year: m.seasonYear || null,
      score: m.averageScore ? (m.averageScore / 10).toFixed(1) : null,
      description: (m.description || "").replace(/<[^>]+>/g, ""),
      genres: Array.isArray(m.genres) ? m.genres : [],
    };
  }

  function renderCards(container, items) {
    container.innerHTML = "";
    items.forEach((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "anime-card";
      btn.innerHTML = `
        <div class="anime-poster-wrap">
          <img src="${item.poster}" alt="" loading="lazy" decoding="async" />
          ${item.score ? `<span class="anime-badge">★ ${item.score}</span>` : ""}
        </div>
        <div class="anime-card-body">
          <div class="anime-card-title"></div>
          <div class="anime-card-sub"></div>
        </div>
      `;
      const img = btn.querySelector("img");
      img.addEventListener("error", () => { img.src = "/avatars/icon-classic.png"; }, { once: true });
      btn.querySelector(".anime-card-title").textContent = item.title;
      btn.querySelector(".anime-card-sub").textContent = item.year ? String(item.year) : "1080p";
      btn.addEventListener("click", () => openAnimeDetail(item));
      container.appendChild(btn);
    });
  }

  async function loadHome() {
    try {
      const latest = await anilibriaJson("/api/v1/anime/releases/latest?limit=12");
      const items = (Array.isArray(latest) ? latest : latest?.data || []).map(mapAniLibriaRelease);
      renderCards($("latestGrid"), items);
    } catch {
      $("latestGrid").innerHTML = '<p class="status-note">Не удалось загрузить новинки AniLibria.</p>';
    }

    try {
      const data = await anilistQuery(`
        query {
          Page(page: 1, perPage: 12) {
            media(type: ANIME, sort: TRENDING_DESC, isAdult: false) {
              id idMal seasonYear averageScore genres description
              title { romaji english }
              coverImage { large }
            }
          }
        }
      `);
      renderCards($("trendingGrid"), (data?.Page?.media || []).map(mapAniListMedia));
    } catch {
      $("trendingGrid").innerHTML = '<p class="status-note">Каталог AniList временно недоступен.</p>';
    }
  }

  async function loadSchedule() {
    const container = $("scheduleList");
    try {
      const now = Math.floor(Date.now() / 1000);
      const data = await anilistQuery(
        `
        query ($from: Int, $to: Int) {
          Page(page: 1, perPage: 30) {
            airingSchedules(airingAt_greater: $from, airingAt_lesser: $to, sort: TIME) {
              episode airingAt
              media {
                id idMal seasonYear averageScore genres description
                title { romaji english }
                coverImage { large }
              }
            }
          }
        }
      `,
        { from: now, to: now + 7 * 86400 }
      );
      const items = data?.Page?.airingSchedules || [];
      container.innerHTML = "";
      items.forEach((entry) => {
        const m = mapAniListMedia(entry.media);
        const dt = new Date(entry.airingAt * 1000);
        const timeStr = dt.toLocaleString("ru-RU", {
          weekday: "short",
          hour: "2-digit",
          minute: "2-digit",
        });
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "schedule-item";
        btn.innerHTML = `
          <img src="${m.poster}" alt="" loading="lazy" decoding="async" />
          <div>
            <div class="schedule-title"></div>
            <div class="schedule-meta">Серия ${entry.episode} · ${timeStr}</div>
          </div>
        `;
        const img = btn.querySelector("img");
        img.addEventListener("error", () => { img.src = "/avatars/icon-classic.png"; }, { once: true });
        btn.querySelector(".schedule-title").textContent = m.title;
        btn.addEventListener("click", () => openAnimeDetail(m));
        container.appendChild(btn);
      });
    } catch {
      initEvents._schedLoaded = false;
      container.innerHTML = '<p class="status-note">Не удалось загрузить расписание. Нажмите вкладку «Онгоинги» ещё раз.</p>';
    }
  }

  async function runSearch(query) {
    const q = query.trim();
    if (!q) return;
    const reqId = ++state.searchReqId;
    $("searchStatus").textContent = `Ищем «${q}»…`;
    $("searchGrid").innerHTML = "";
    try {
      const alRes = await anilibriaJson(`/api/v1/app/search/releases?query=${encodeURIComponent(q)}`);
      if (reqId !== state.searchReqId) return;
      const alItems = (Array.isArray(alRes) ? alRes : []).map(mapAniLibriaRelease);
      if (alItems.length > 0) {
        $("searchStatus").textContent = `Найдено в 1080p: ${alItems.length}`;
        renderCards($("searchGrid"), alItems);
        return;
      }
      const data = await anilistQuery(
        `
        query ($q: String) {
          Page(page: 1, perPage: 16) {
            media(type: ANIME, search: $q, isAdult: false) {
              id idMal seasonYear averageScore genres description
              title { romaji english }
              coverImage { large }
            }
          }
        }
      `,
        { q }
      );
      if (reqId !== state.searchReqId) return;
      const items = (data?.Page?.media || []).map(mapAniListMedia);
      $("searchStatus").textContent = items.length
        ? `Найдено: ${items.length}`
        : "Ничего не найдено — попробуйте другое название.";
      renderCards($("searchGrid"), items);
    } catch {
      if (reqId !== state.searchReqId) return;
      $("searchStatus").textContent = "Ошибка поиска. Проверьте интернет.";
    }
  }

  // --- Detail & Native iOS HLS Player + AniSkip ---
  async function findAniLibriaForAnime(anime) {
    if (anime.anilibriaId) {
      return anilibriaJson(`/api/v1/anime/releases/${anime.anilibriaId}`);
    }
    const queries = [anime.subtitle, anime.title].filter(Boolean);
    for (const q of queries) {
      try {
        const hits = await anilibriaJson(`/api/v1/app/search/releases?query=${encodeURIComponent(q)}`);
        if (!Array.isArray(hits) || !hits.length) continue;
        const best =
          (anime.malId && hits.find((h) => h?.mal?.id === anime.malId)) || hits[0];
        if (best?.id) {
          return anilibriaJson(`/api/v1/anime/releases/${best.id}`);
        }
      } catch {}
    }
    return null;
  }

  async function fetchAniSkip(malId, epOrdinal) {
    if (!malId || !epOrdinal) return { opening: null, ending: null };
    try {
      const resp = await fetch(
        `https://api.aniskip.com/v2/skip-times/${malId}/${Math.round(epOrdinal)}?types=op&types=ed&types=mixed-op&types=mixed-ed&episodeLength=0`
      );
      if (!resp.ok) return { opening: null, ending: null };
      const json = await resp.json();
      let opening = null;
      let ending = null;
      for (const item of json.results || []) {
        const s = item?.interval?.startTime;
        const e = item?.interval?.endTime;
        if (typeof s !== "number" || typeof e !== "number" || e - s < 10) continue;
        if ((item.skipType === "op" || item.skipType === "mixed-op") && !opening) {
          opening = { start: s, end: e };
        } else if ((item.skipType === "ed" || item.skipType === "mixed-ed") && !ending) {
          ending = { start: s, end: e };
        }
      }
      return { opening, ending };
    } catch {
      return { opening: null, ending: null };
    }
  }

  function destroyHls() {
    if (state.hlsInstance) {
      state.hlsInstance.destroy();
      state.hlsInstance = null;
    }
  }

  async function loadHlsFallback(video, url) {
    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = url;
      return;
    }
    if (!window.Hls) {
      await new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "https://cdn.jsdelivr.net/npm/hls.js@1.5.18/dist/hls.min.js";
        s.onload = resolve;
        s.onerror = reject;
        document.head.appendChild(s);
      }).catch(() => {});
    }
    if (window.Hls && window.Hls.isSupported()) {
      destroyHls();
      const hls = new window.Hls({ maxBufferLength: 20 });
      hls.loadSource(url);
      hls.attachMedia(video);
      state.hlsInstance = hls;
    } else {
      video.src = url;
    }
  }

  function clearPendingMetaHandler() {
    if (state.pendingMetaHandler) {
      $("iosVideo").removeEventListener("loadedmetadata", state.pendingMetaHandler);
      state.pendingMetaHandler = null;
    }
  }

  async function playEpisode(ep, resumeSec = 0) {
    const reqId = ++state.playReqId;
    clearPendingMetaHandler();
    state.currentEpisode = ep;
    state.autoSkipped = null;
    state.skipIntervals = { opening: null, ending: null };
    $("skipOpBtn").hidden = true;

    const urls = {
      "1080p": stripAdsQuery(ep.hls_1080),
      "720p": stripAdsQuery(ep.hls_720),
      "480p": stripAdsQuery(ep.hls_480),
    };
    const available = Object.keys(urls).filter((q) => Boolean(urls[q]));
    if (!available.length) {
      showToast("Поток для этой серии пока недоступен.");
      return;
    }
    const chosenQ = available.includes(state.currentQuality) ? state.currentQuality : available[0];
    state.currentQuality = chosenQ;

    const qGroup = $("qualityGroup");
    qGroup.innerHTML = "";
    available.forEach((q) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `q-btn${q === chosenQ ? " active" : ""}`;
      b.textContent = q;
      b.addEventListener("click", () => {
        const cur = $("iosVideo").currentTime || 0;
        state.currentQuality = q;
        playEpisode(ep, cur);
      });
      qGroup.appendChild(b);
    });

    // Highlight active episode button
    $("episodesGrid")
      .querySelectorAll(".ep-btn")
      .forEach((el) => {
        el.classList.toggle("active", Number(el.dataset.ep) === ep.ordinal);
      });

    $("playerWrap").hidden = false;
    $("playerMetaRow").hidden = false;
    const video = $("iosVideo");
    await loadHlsFallback(video, urls[chosenQ]);
    if (reqId !== state.playReqId) return;

    if (resumeSec > 3) {
      const onMeta = () => {
        clearPendingMetaHandler();
        if (reqId === state.playReqId) video.currentTime = resumeSec;
      };
      state.pendingMetaHandler = onMeta;
      video.addEventListener("loadedmetadata", onMeta);
    }
    video.play().catch(() => {});

    // Attach OP/ED from release or AniSkip
    const relOp =
      ep?.opening?.start != null && ep?.opening?.stop != null
        ? { start: ep.opening.start, end: ep.opening.stop }
        : null;
    const relEd =
      ep?.ending?.start != null && ep?.ending?.stop != null
        ? { start: ep.ending.start, end: ep.ending.stop }
        : null;
    state.skipIntervals = { opening: relOp, ending: relEd };

    const malId = state.currentRelease?.mal?.id || state.currentAnime?.malId;
    if ((!relOp || !relEd) && malId) {
      fetchAniSkip(malId, ep.ordinal).then((res) => {
        if (reqId !== state.playReqId || state.currentEpisode?.ordinal !== ep.ordinal) return;
        if (!state.skipIntervals.opening && res.opening) state.skipIntervals.opening = res.opening;
        if (!state.skipIntervals.ending && res.ending) state.skipIntervals.ending = res.ending;
      });
    }
  }

  async function openAnimeDetail(anime, autoEp = null, resumeSec = 0) {
    const reqId = ++state.detailReqId;
    state.playReqId += 1;
    clearPendingMetaHandler();
    state.currentAnime = anime;
    state.currentRelease = null;
    state.currentEpisode = null;
    destroyHls();
    const video = $("iosVideo");
    video.pause();
    video.removeAttribute("src");
    video.load();
    $("playerWrap").hidden = true;
    $("playerMetaRow").hidden = true;
    $("skipOpBtn").hidden = true;

    $("detailHeaderTitle").textContent = anime.title;
    $("detailTitle").textContent = anime.title;
    $("detailSub").textContent = anime.subtitle || "";
    const detailPoster = $("detailPoster");
    detailPoster.onerror = () => { detailPoster.src = "/avatars/icon-classic.png"; };
    detailPoster.src = anime.poster;
    $("detailDesc").textContent = anime.description || "Загружаем описание…";
    const meta = $("detailMeta");
    meta.innerHTML = "";
    [anime.year, anime.score ? `★ ${anime.score}` : null, ...(anime.genres || []).slice(0, 3)]
      .filter(Boolean)
      .forEach((txt) => {
        const span = document.createElement("span");
        span.className = "meta-chip";
        span.textContent = String(txt);
        meta.appendChild(span);
      });

    $("episodesGrid").innerHTML = "";
    $("epSourceNote").textContent = "Загружаем серии 1080p…";
    updateFavButton();
    $("detailModal").hidden = false;

    const release = await findAniLibriaForAnime(anime);
    if (reqId !== state.detailReqId) return;
    if (!release || !Array.isArray(release.episodes) || !release.episodes.length) {
      if (!anime.description) $("detailDesc").textContent = "Описание отсутствует.";
      $("epSourceNote").textContent = "Озвучка AniLibria не найдена для этого тайтла";
      return;
    }
    state.currentRelease = release;
    if (release.description) {
      if (!anime.description) $("detailDesc").textContent = release.description;
    } else if (!anime.description) {
      $("detailDesc").textContent = "Описание отсутствует.";
    }
    const eps = [...release.episodes].sort((a, b) => a.ordinal - b.ordinal);
    $("epSourceNote").textContent = `AniLibria · ${eps.length} сер. · Без рекламы`;

    const grid = $("episodesGrid");
    eps.forEach((ep) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ep-btn";
      b.dataset.ep = String(ep.ordinal);
      b.textContent = String(ep.ordinal);
      b.addEventListener("click", () => playEpisode(ep, 0));
      grid.appendChild(b);
    });

    if (autoEp) {
      const found = eps.find((e) => e.ordinal === autoEp) || eps[0];
      if (found) playEpisode(found, resumeSec);
    }
  }

  // --- Wire UI events ---
  function initEvents() {
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tab;
        document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".tab-view").forEach((v) => v.classList.remove("active"));
        $(`tab${tab}`).classList.add("active");
        if (tab === "Schedule" && !initEvents._schedLoaded) {
          initEvents._schedLoaded = true;
          loadSchedule();
        }
        if (tab === "Lists") {
          renderStreak();
          renderFavorites();
        }
      });
    });

    $("streakBadge").addEventListener("click", () => {
      document.querySelector('.tab-btn[data-tab="Lists"]').click();
    });

    $("searchForm").addEventListener("submit", (e) => {
      e.preventDefault();
      runSearch($("searchInput").value);
    });

    $("closeDetailBtn").addEventListener("click", () => {
      state.detailReqId += 1;
      state.playReqId += 1;
      clearPendingMetaHandler();
      destroyHls();
      const v = $("iosVideo");
      v.pause();
      v.removeAttribute("src");
      v.load();
      $("detailModal").hidden = true;
    });

    $("favToggleBtn").addEventListener("click", () => {
      if (state.currentAnime) toggleFav(state.currentAnime);
    });

    $("autoSkipCheck").checked = state.autoSkip;
    $("autoSkipCheck").addEventListener("change", (e) => {
      state.autoSkip = e.target.checked;
      localStorage.setItem(AUTOSKIP_KEY, state.autoSkip ? "1" : "0");
    });

    const video = $("iosVideo");
    const skipBtn = $("skipOpBtn");
    let lastSave = 0;

    video.addEventListener("timeupdate", () => {
      const cur = video.currentTime || 0;
      const { opening, ending } = state.skipIntervals;

      if (opening && cur >= opening.start && cur < opening.end) {
        if (state.autoSkip && state.autoSkipped !== "op") {
          state.autoSkipped = "op";
          video.currentTime = opening.end;
          skipBtn.hidden = true;
          showToast("Опенинг пропущен (AniSkip)");
        } else {
          skipBtn.hidden = false;
          skipBtn.textContent = "Пропустить опенинг (AniSkip)";
          skipBtn.dataset.target = String(opening.end);
        }
      } else if (ending && cur >= ending.start && cur < ending.end) {
        if (state.autoSkip && state.autoSkipped !== "ed") {
          state.autoSkipped = "ed";
          video.currentTime = ending.end;
          skipBtn.hidden = true;
          showToast("Эндинг пропущен (AniSkip)");
        } else {
          skipBtn.hidden = false;
          skipBtn.textContent = "Пропустить эндинг (AniSkip)";
          skipBtn.dataset.target = String(ending.end);
        }
      } else {
        skipBtn.hidden = true;
      }

      if (cur >= 30 && state.currentAnime && state.currentEpisode && Math.abs(cur - lastSave) >= 10) {
        lastSave = cur;
        recordStreakDay();
        saveContinueEntry(state.currentAnime, state.currentEpisode.ordinal, cur);
      }
    });

    skipBtn.addEventListener("click", () => {
      const target = Number(skipBtn.dataset.target || "0");
      if (target > 0) {
        video.currentTime = target;
        skipBtn.hidden = true;
        showToast("Пропущено (AniSkip)");
      }
    });

    // iOS standalone detection & Home Screen install prompt
    const isStandalone =
      window.navigator.standalone === true ||
      window.matchMedia("(display-mode: standalone)").matches;
    const dismissed = localStorage.getItem("akari_ios_banner_dismissed") === "1";
    if (!isStandalone) {
      $("installBtn").hidden = false;
      if (!dismissed) $("iosInstallBanner").hidden = false;
    }
    $("installBtn").addEventListener("click", () => {
      $("iosInstallBanner").hidden = false;
      document.querySelector('.tab-btn[data-tab="Home"]').click();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
    $("dismissInstallBanner").addEventListener("click", () => {
      $("iosInstallBanner").hidden = true;
      localStorage.setItem("akari_ios_banner_dismissed", "1");
    });

    // Register Service Worker
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/app/sw.js", { scope: "/app/" }).catch(() => {});
    }
  }

  initEvents();
  renderStreak();
  renderContinue();
  renderFavorites();
  loadHome();
})();
