/* =========================================
   SaAnBeats MUSIC PLAYER  v1.1
   Local files + Online search (iTunes, Free To Use, YouTube)
========================================= */

const $ = (selector) => document.querySelector(selector);

const audio = $("#audioPlayer");
const audioUpload = $("#audioUpload");
const songList = $("#songList");

let songs = [];
let playlists = [];
let recentSongs = [];
let selectedSongs = new Set();

// Online state
let onlineSongs = [];
let onlineSource = localStorage.getItem("SaAnBeats_source") || "itunes"; // itunes | freetouse | youtube
let onlineSearchTimer = null;
let onlineSearchController = null;

const YT_KEY_STORAGE = "SaAnBeats_yt_key";

// Playback state
let currentSongId = null;
let currentSong = null;      // cached so the player keeps working even if search results change
let currentObjectUrl = null; // blob URL of the local file being played

let currentView = "home";
let currentPlaylistId = null;

let isShuffle = false;
let repeatMode = 0; // 0 = off, 1 = all, 2 = one
let isMuted = false;
let previousVolume = 0.8;
let sortDirection = 1;

let viewHistory = ["home"];
let historyIndex = 0;

// YouTube engine state
let ytPlayer = null;
let ytPromise = null;
let ytActive = false;
let ytState = -1;
let ytTimer = null;

const DB_NAME = "SaAnBeatsDB";
const DB_VERSION = 1;
const STORE_NAME = "audioFiles";

let db;

// =========================================
// INDEXED DB
// =========================================

function initDB() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = (event) => {
            const database = event.target.result;

            if (!database.objectStoreNames.contains(STORE_NAME)) {
                database.createObjectStore(STORE_NAME, { keyPath: "id" });
            }
        };

        request.onsuccess = (event) => {
            db = event.target.result;
            resolve(db);
        };

        request.onerror = () => reject(request.error);
    });
}

function saveAudio(id, file) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, "readwrite");

        transaction.objectStore(STORE_NAME).put({ id, file });

        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
    });
}

function getAudio(id) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, "readonly");
        const request = transaction.objectStore(STORE_NAME).get(id);

        request.onsuccess = () => resolve(request.result?.file || null);
        request.onerror = () => reject(request.error);
    });
}

function deleteAudio(id) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, "readwrite");

        transaction.objectStore(STORE_NAME).delete(id);

        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
    });
}

// =========================================
// LOCAL STORAGE
// =========================================

function saveLibrary() {
    localStorage.setItem("SaAnBeats_songs", JSON.stringify(songs));
    localStorage.setItem("SaAnBeats_playlists", JSON.stringify(playlists));
    localStorage.setItem("SaAnBeats_recent", JSON.stringify(recentSongs));
}

function loadLibrary() {
    songs = JSON.parse(localStorage.getItem("SaAnBeats_songs") || "[]");
    playlists = JSON.parse(localStorage.getItem("SaAnBeats_playlists") || "[]");
    recentSongs = JSON.parse(localStorage.getItem("SaAnBeats_recent") || "[]");
}

// =========================================
// UTILITIES
// =========================================

function generateId() {
    return "song_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
}

function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00";

    const minutes = Math.floor(seconds / 60);
    const remaining = Math.floor(seconds % 60);

    return `${minutes}:${String(remaining).padStart(2, "0")}`;
}

function escapeHTML(value = "") {
    return String(value).replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[char]);
}

function decodeEntities(value = "") {
    const textarea = document.createElement("textarea");
    textarea.innerHTML = value;
    return textarea.value;
}

function showToast(message) {
    const toast = $("#toast");
    $("#toastMessage").textContent = message;

    toast.classList.add("show");

    clearTimeout(showToast.timer);

    showToast.timer = setTimeout(() => {
        toast.classList.remove("show");
    }, 3000);
}

function userError(message) {
    const error = new Error(message);
    error.userMessage = message;
    return error;
}

function isLocal(song) {
    return !song.source || song.source === "local";
}

function getSong(id) {
    return songs.find(song => song.id === id) ||
           onlineSongs.find(song => song.id === id);
}

function getCurrentSong() {
    return getSong(currentSongId) || currentSong;
}

// =========================================
// AUDIO METADATA
// =========================================

function readDuration(file) {
    return new Promise(resolve => {
        const url = URL.createObjectURL(file);
        const tempAudio = new Audio();

        tempAudio.preload = "metadata";

        tempAudio.onloadedmetadata = () => {
            const duration = tempAudio.duration;

            URL.revokeObjectURL(url);
            resolve(Number.isFinite(duration) ? duration : 0);
        };

        tempAudio.onerror = () => {
            URL.revokeObjectURL(url);
            resolve(0);
        };

        tempAudio.src = url;
    });
}

// =========================================
// UPLOAD MUSIC (LOCAL FILES)
// =========================================

async function uploadMusic(files) {
    const audioFiles = Array.from(files).filter(file =>
        file.type.startsWith("audio/")
    );

    if (!audioFiles.length) {
        showToast("Please select valid audio files.");
        return;
    }

    let addedCount = 0;

    for (const file of audioFiles) {
        const id = generateId();

        try {
            await saveAudio(id, file);

            const duration = await readDuration(file);

            songs.push({
                id,
                title: file.name.replace(/\.[^/.]+$/, ""),
                artist: "Unknown Artist",
                album: "Local Collection",
                duration,
                favorite: false,
                source: "local",
                addedAt: Date.now()
            });

            addedCount++;

        } catch (error) {
            console.error("Upload failed:", error);
        }
    }

    saveLibrary();
    renderApp();

    showToast(`${addedCount} song(s) added successfully!`);

    if (addedCount > 0 && !currentSongId) {
        showView("all");
    }
}

function openUpload() {
    audioUpload.click();
}

$("#uploadBtn").addEventListener("click", openUpload);
$("#sidebarUploadBtn").addEventListener("click", openUpload);
$("#emptyUploadBtn").addEventListener("click", openUpload);

audioUpload.addEventListener("change", async (event) => {
    await uploadMusic(event.target.files);
    event.target.value = "";
});

// =========================================
// ONLINE SEARCH — SOURCES
// =========================================

// ---------- 1) iTunes (30 second previews of popular songs) ----------

async function searchItunes(query, signal) {
    const params = new URLSearchParams({
        term: query,
        media: "music",
        entity: "song",
        country: "IN",
        limit: "30"
    });

    const response = await fetch(`https://itunes.apple.com/search?${params}`, { signal });

    if (!response.ok) throw userError("iTunes search failed.");

    const data = await response.json();

    return data.results
        .filter(track => track.previewUrl)
        .map(track => ({
            id: `itunes_${track.trackId}`,
            title: track.trackName,
            artist: track.artistName || "Unknown Artist",
            album: track.collectionName || "Unknown Album",
            duration: 30,
            audioUrl: track.previewUrl,
            artwork: (track.artworkUrl100 || "").replace("100x100", "300x300"),
            storeUrl: track.trackViewUrl,
            source: "itunes",
            favorite: false
        }));
}

// ---------- 2) Free To Use (royalty-free, FULL length songs) ----------

async function searchFreeToUse(query, signal) {
    const base = "https://api.freetouse.com/v3/music/tracks";
    const params = new URLSearchParams({ limit: "30" });
    let url;

    if (query) {
        params.set("query", query);
        params.set("order", "views");
        url = `${base}/search?${params}`;
    } else {
        // No query: show the most played tracks
        params.set("order", "plays");
        url = `${base}/all?${params}`;
    }

    const response = await fetch(url, { signal });

    if (!response.ok) throw userError("Free To Use search failed.");

    const json = await response.json();

    return (json.data || [])
        .filter(track => track.files && track.files.mp3)
        .map(track => ({
            id: `ftu_${track.id}`,
            title: track.title,
            artist: (track.artists || [])
                .map(entry => entry && entry[1] && entry[1].name)
                .filter(Boolean)
                .join(", ") || "Unknown Artist",
            album: track.genre || "Free To Use",
            duration: track.duration || 0,
            audioUrl: track.files.mp3,
            artwork: track.thumbnails ? (track.thumbnails.md || track.thumbnails.sm || "") : "",
            storeUrl: "",
            source: "freetouse",
            favorite: false
        }));
}

// ---------- 3) YouTube (search via Data API key, or paste a link) ----------

function extractYouTubeId(text) {
    const match = text.match(
        /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|music\.youtube\.com\/watch\?(?:.*&)?v=)([\w-]{11})/
    );
    return match ? match[1] : null;
}

function parseISODuration(iso = "") {
    const match = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
    if (!match) return 0;
    return (Number(match[1] || 0) * 3600) +
           (Number(match[2] || 0) * 60) +
           Number(match[3] || 0);
}

async function youtubeSongFromId(videoId, signal) {
    let title = "YouTube video";
    let artist = "YouTube";
    let artwork = `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;

    try {
        const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
        const response = await fetch(
            `https://noembed.com/embed?url=${encodeURIComponent(watchUrl)}`,
            { signal }
        );

        if (response.ok) {
            const info = await response.json();
            if (info.title) title = info.title;
            if (info.author_name) artist = info.author_name;
        }
    } catch (error) {
        if (error.name === "AbortError") throw error;
    }

    return {
        id: `yt_${videoId}`,
        videoId,
        title,
        artist,
        album: "YouTube",
        duration: 0,
        artwork,
        storeUrl: `https://www.youtube.com/watch?v=${videoId}`,
        source: "youtube",
        favorite: false
    };
}

async function searchYouTube(query, signal) {
    // A pasted YouTube link works without any API key
    const pastedId = extractYouTubeId(query);

    if (pastedId) {
        return [await youtubeSongFromId(pastedId, signal)];
    }

    const key = localStorage.getItem(YT_KEY_STORAGE);

    if (!key) {
        throw userError("Add a YouTube API key (API Key button) or paste a YouTube link.");
    }

    const params = new URLSearchParams({
        part: "snippet",
        type: "video",
        maxResults: "25",
        videoEmbeddable: "true",
        q: query,
        key
    });

    const response = await fetch(
        `https://www.googleapis.com/youtube/v3/search?${params}`,
        { signal }
    );

    if (!response.ok) {
        if (response.status === 403) throw userError("YouTube quota finished or API key not allowed.");
        if (response.status === 400) throw userError("YouTube API key looks invalid.");
        throw userError("YouTube search failed.");
    }

    const data = await response.json();
    const items = (data.items || []).filter(item => item.id && item.id.videoId);

    // Fetch durations (optional, costs 1 quota unit)
    const durations = {};

    if (items.length) {
        try {
            const detailParams = new URLSearchParams({
                part: "contentDetails",
                id: items.map(item => item.id.videoId).join(","),
                key
            });

            const detailResponse = await fetch(
                `https://www.googleapis.com/youtube/v3/videos?${detailParams}`,
                { signal }
            );

            if (detailResponse.ok) {
                const details = await detailResponse.json();

                (details.items || []).forEach(video => {
                    durations[video.id] = parseISODuration(
                        video.contentDetails && video.contentDetails.duration
                    );
                });
            }
        } catch (error) {
            if (error.name === "AbortError") throw error;
        }
    }

    return items.map(item => {
        const videoId = item.id.videoId;
        const thumbs = item.snippet.thumbnails || {};

        return {
            id: `yt_${videoId}`,
            videoId,
            title: decodeEntities(item.snippet.title),
            artist: decodeEntities(item.snippet.channelTitle),
            album: "YouTube",
            duration: durations[videoId] || 0,
            artwork: (thumbs.medium || thumbs.default || {}).url || "",
            storeUrl: `https://www.youtube.com/watch?v=${videoId}`,
            source: "youtube",
            favorite: false
        };
    });
}

// =========================================
// ONLINE SEARCH — CONTROLLER
// =========================================

function setSectionTitle(text) {
    $("#sectionTitle").textContent = text;
}

async function runOnlineSearch() {
    if (currentView !== "online") return;

    clearTimeout(onlineSearchTimer);

    const query = $("#searchInput").value.trim();
    const needsQuery = onlineSource !== "freetouse";

    if (onlineSearchController) onlineSearchController.abort();

    if (needsQuery && query.length < 2) {
        onlineSongs = [];
        setSectionTitle("Discover Music");
        renderSongs();
        return;
    }

    onlineSearchController = new AbortController();
    const { signal } = onlineSearchController;

    setSectionTitle("Searching...");

    try {
        let results;

        if (onlineSource === "itunes") {
            results = await searchItunes(query, signal);
        } else if (onlineSource === "freetouse") {
            results = await searchFreeToUse(query, signal);
        } else {
            results = await searchYouTube(query, signal);
        }

        if (currentView !== "online") return;

        onlineSongs = results;
        setSectionTitle(`Results (${results.length})`);
        renderSongs();

        if (!results.length) showToast("No songs found.");

    } catch (error) {
        if (error.name === "AbortError") return;

        console.error(error);

        onlineSongs = [];
        setSectionTitle("Discover Music");
        renderSongs();

        showToast(error.userMessage || "Unable to search online music.");
    }
}

function renderSourceTabs() {
    document.querySelectorAll(".source-tab").forEach(tab => {
        tab.classList.toggle("active", tab.dataset.source === onlineSource);
    });

    $("#ytKeyBtn").hidden = onlineSource !== "youtube";
}

document.querySelectorAll(".source-tab").forEach(tab => {
    tab.addEventListener("click", () => {
        onlineSource = tab.dataset.source;
        localStorage.setItem("SaAnBeats_source", onlineSource);

        onlineSongs = [];
        renderSourceTabs();
        renderSongs();
        runOnlineSearch();
    });
});

$("#ytKeyBtn").addEventListener("click", () => {
    const current = localStorage.getItem(YT_KEY_STORAGE) || "";

    const key = prompt(
        "Paste your YouTube Data API v3 key.\n\n" +
        "Free key: Google Cloud Console > create project > enable " +
        "'YouTube Data API v3' > Credentials > API key.\n" +
        "(Leave empty to remove the key. You can always paste a YouTube link instead.)",
        current
    );

    if (key === null) return;

    if (key.trim()) {
        localStorage.setItem(YT_KEY_STORAGE, key.trim());
        showToast("YouTube API key saved.");
        runOnlineSearch();
    } else {
        localStorage.removeItem(YT_KEY_STORAGE);
        showToast("YouTube API key removed.");
    }
});

// Search input

$("#searchInput").addEventListener("input", () => {
    if (currentView === "online") {
        clearTimeout(onlineSearchTimer);
        onlineSearchTimer = setTimeout(runOnlineSearch, 450);
    } else {
        renderSongs();
    }
});

$("#searchInput").addEventListener("keydown", event => {
    if (event.key === "Enter" && currentView === "online") {
        runOnlineSearch();
    }
});

// =========================================
// RENDER SONGS
// =========================================

function getVisibleSongs() {
    let result = [...songs];

    if (currentView === "online") {
        return [...onlineSongs]; // keep the order given by the API
    }

    if (currentView === "favorites") {
        result = songs.filter(song => song.favorite);
    }

    if (currentView === "recent") {
        result = recentSongs
            .map(id => getSong(id))
            .filter(Boolean);
    }

    if (currentView === "playlist" && currentPlaylistId) {
        const playlist = playlists.find(p => p.id === currentPlaylistId);

        result = playlist
            ? playlist.songIds.map(id => getSong(id)).filter(Boolean)
            : [];
    }

    const query = $("#searchInput").value.trim().toLowerCase();

    if (query) {
        result = result.filter(song =>
            song.title.toLowerCase().includes(query) ||
            song.artist.toLowerCase().includes(query) ||
            song.album.toLowerCase().includes(query)
        );
    }

    const sort = $("#sortSelect").value;

    // "Recently Played" keeps play order unless the user picks another sort
    if (currentView === "recent" && sort === "recent") {
        return sortDirection === 1 ? result : result.reverse();
    }

    result.sort((a, b) => {
        let comparison = 0;

        if (sort === "name") {
            comparison = a.title.localeCompare(b.title);
        } else if (sort === "artist") {
            comparison = a.artist.localeCompare(b.artist);
        } else {
            comparison = (b.addedAt || 0) - (a.addedAt || 0); // newest first
        }

        return comparison * sortDirection;
    });

    return result;
}

function durationLabel(song) {
    if (song.source === "itunes") return "30s preview";
    if (song.source === "youtube") return song.duration ? formatTime(song.duration) : "YouTube";
    return formatTime(song.duration);
}

function updateEmptyState() {
    const icon = $(".empty-icon i");
    const title = $(".empty-state h3");
    const text = $(".empty-state p");
    const button = $("#emptyUploadBtn");

    let config = {
        icon: "fa-headphones-simple",
        title: "Your music library is empty",
        text: "Upload your favorite songs and create your own music collection.",
        button: true
    };

    const hasQuery = $("#searchInput").value.trim().length > 0;

    if (currentView === "online") {
        const hints = {
            itunes: "Type a song or artist name in the search bar. Popular songs play as 30 second previews.",
            freetouse: "Free royalty-free songs that play in full. Type to search by title, artist or mood.",
            youtube: "Type a song name (needs a YouTube API key) or paste any YouTube link in the search bar."
        };

        config = {
            icon: "fa-globe",
            title: hasQuery ? "No results found" : "Search music online",
            text: hints[onlineSource],
            button: false
        };
    } else if (hasQuery && songs.length) {
        config = {
            icon: "fa-magnifying-glass",
            title: "No songs match your search",
            text: "Try a different title, artist or album.",
            button: false
        };
    } else if (currentView === "favorites") {
        config = {
            icon: "fa-heart",
            title: "No favorites yet",
            text: "Tap the heart icon on any uploaded song to add it here.",
            button: false
        };
    } else if (currentView === "recent") {
        config = {
            icon: "fa-clock-rotate-left",
            title: "Nothing played yet",
            text: "Songs you play from your library will show up here.",
            button: false
        };
    } else if (currentView === "playlist") {
        config = {
            icon: "fa-list",
            title: "This playlist is empty",
            text: "Use the + button on a song in All Songs to add it here.",
            button: false
        };
    }

    icon.className = `fa-solid ${config.icon}`;
    title.textContent = config.title;
    text.textContent = config.text;
    button.hidden = !config.button;
}

function updateAttribution() {
    const el = $("#musicAttribution");

    if (currentView !== "online") {
        el.hidden = true;
        return;
    }

    const notes = {
        itunes: `Music previews provided courtesy of iTunes.
                 <a href="https://www.apple.com/apple-music/" target="_blank" rel="noopener noreferrer">Explore Apple Music</a>`,
        freetouse: `Music provided by Free To Use and licensed under the
                 <a href="https://freetouse.com/license" target="_blank" rel="noopener noreferrer">Free To Use License</a>
                 (credit the artist; commercial use needs a paid license).`,
        youtube: `Videos are played with the official YouTube embedded player.
                 <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer">YouTube Terms</a>`
    };

    el.innerHTML = notes[onlineSource];
    el.hidden = false;
}

function renderSongs() {
    const visibleSongs = getVisibleSongs();

    songList.innerHTML = "";

    updateEmptyState();
    updateAttribution();

    $("#emptyState").hidden = visibleSongs.length > 0;
    $(".song-table-wrapper").hidden = visibleSongs.length === 0;

    const playingNow = isPlaying();

    visibleSongs.forEach((song, index) => {
        const row = document.createElement("tr");

        if (song.id === currentSongId) {
            row.classList.add("active");
        }

        const local = isLocal(song);

        const art = song.artwork
            ? `<img class="song-art" src="${escapeHTML(song.artwork)}" alt="" loading="lazy"
                    onerror="this.style.display='none'">`
            : `<div class="song-art placeholder"><i class="fa-solid fa-music"></i></div>`;

        const checkbox = local
            ? `<input type="checkbox" class="song-checkbox"
                      data-id="${escapeHTML(song.id)}"
                      ${selectedSongs.has(song.id) ? "checked" : ""}>`
            : "";

        const actions = local
            ? `
                <button class="favorite-song-btn" data-id="${escapeHTML(song.id)}" title="Favorite">
                    <i class="${song.favorite ? "fa-solid" : "fa-regular"} fa-heart"></i>
                </button>

                <button class="add-to-playlist-btn" data-id="${escapeHTML(song.id)}" title="Add to playlist">
                    <i class="fa-solid fa-circle-plus"></i>
                </button>

                <button class="delete-song-btn" data-id="${escapeHTML(song.id)}" title="Delete">
                    <i class="fa-solid fa-trash"></i>
                </button>
              `
            : (song.storeUrl
                ? `<a class="song-link" href="${escapeHTML(song.storeUrl)}"
                      target="_blank" rel="noopener noreferrer" title="Open original page">
                      <i class="fa-solid fa-arrow-up-right-from-square"></i>
                   </a>`
                : "");

        row.innerHTML = `
            <td>${checkbox} ${index + 1}</td>

            <td>
                <div class="song-cell">
                    ${art}
                    <div class="song-text">
                        <strong>${escapeHTML(song.title)}</strong>
                        <small>${escapeHTML(song.artist)}</small>
                    </div>
                </div>
            </td>

            <td>${escapeHTML(song.album)}</td>

            <td>${escapeHTML(durationLabel(song))}</td>

            <td>
                <button class="song-play-btn" data-id="${escapeHTML(song.id)}" title="Play">
                    <i class="fa-solid ${
                        song.id === currentSongId && playingNow ? "fa-pause" : "fa-play"
                    }"></i>
                </button>
                ${actions}
            </td>
        `;

        songList.appendChild(row);
    });

    $("#selectedCount").textContent = `${selectedSongs.size} selected`;
    $("#bulkActions").hidden = selectedSongs.size === 0;
}

// =========================================
// RENDER STATISTICS
// =========================================

function renderStats() {
    $("#totalSongs").textContent = songs.length;

    $("#favoriteSongs").textContent =
        songs.filter(song => song.favorite).length;

    $("#totalPlaylists").textContent = playlists.length;
}

// =========================================
// RENDER PLAYLIST NAVIGATION
// =========================================

function renderPlaylists() {
    const container = $("#playlistNav");
    container.innerHTML = "";

    playlists.forEach(playlist => {
        const button = document.createElement("button");

        button.innerHTML = `
            <i class="fa-solid fa-list"></i>
            ${escapeHTML(playlist.name)}
        `;

        button.title = "Open playlist";

        if (currentView === "playlist" && currentPlaylistId === playlist.id) {
            button.style.color = "var(--primary-light)";
            button.style.background = "var(--bg-hover)";
        }

        button.addEventListener("click", () => {
            currentPlaylistId = playlist.id;
            showView("playlist");
        });

        container.appendChild(button);
    });
}

// =========================================
// MAIN RENDER
// =========================================

function renderApp() {
    renderSongs();
    renderStats();
    renderPlaylists();
    updatePlayer();
}

// =========================================
// NAVIGATION
// =========================================

const viewTitles = {
    home: "Good evening.",
    all: "All Songs",
    recent: "Recently Played",
    favorites: "Your Favorites",
    playlist: "Your Playlist",
    online: "Discover Music"
};

function showView(view, remember = true) {
    currentView = view;

    if (remember) {
        viewHistory = viewHistory.slice(0, historyIndex + 1);
        viewHistory.push(view);
        historyIndex = viewHistory.length - 1;
    }

    if (view !== "playlist") {
        currentPlaylistId = null;
    }

    const playlist = playlists.find(p => p.id === currentPlaylistId);

    $("#pageTitle").textContent =
        view === "playlist"
            ? playlist?.name || "Your Playlist"
            : viewTitles[view] || "SaAnBeats";

    setSectionTitle(
        view === "home"
            ? "All Songs"
            : view === "playlist"
                ? playlist?.name || "Your Playlist"
                : viewTitles[view]
    );

    document.querySelectorAll(".nav-item").forEach(button => {
        button.classList.toggle("active", button.dataset.view === view);
    });

    $("#sourceTabs").hidden = view !== "online";
    renderSourceTabs();

    renderApp();

    if (view === "online") {
        runOnlineSearch();
    }
}

document.querySelectorAll(".nav-item").forEach(button => {
    button.addEventListener("click", () => {
        showView(button.dataset.view);
        $("#sidebar").classList.remove("open");
    });
});

$("#menuBtn").addEventListener("click", () => {
    $("#sidebar").classList.toggle("open");
});

$("#backBtn").addEventListener("click", () => {
    if (historyIndex > 0) {
        historyIndex--;
        showView(viewHistory[historyIndex], false);
    }
});

$("#forwardBtn").addEventListener("click", () => {
    if (historyIndex < viewHistory.length - 1) {
        historyIndex++;
        showView(viewHistory[historyIndex], false);
    }
});

document.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        $("#searchInput").focus();
    }

    if (event.key === "Escape") {
        $("#searchInput").blur();
        $("#sidebar").classList.remove("open");
    }
});

// =========================================
// SORTING
// =========================================

$("#sortSelect").addEventListener("change", renderSongs);

$("#sortDirectionBtn").addEventListener("click", () => {
    sortDirection *= -1;
    renderSongs();
});

// =========================================
// YOUTUBE ENGINE
// =========================================

function ensureYouTubeAPI() {
    if (ytPromise) return ytPromise;

    ytPromise = new Promise((resolve, reject) => {
        if (window.YT && window.YT.Player) {
            resolve();
            return;
        }

        const previous = window.onYouTubeIframeAPIReady;

        window.onYouTubeIframeAPIReady = () => {
            if (typeof previous === "function") previous();
            resolve();
        };

        const script = document.createElement("script");
        script.src = "https://www.youtube.com/iframe_api";
        script.onerror = () => {
            ytPromise = null;
            reject(new Error("YouTube API failed to load"));
        };

        document.head.appendChild(script);
    });

    return ytPromise;
}

async function getYouTubePlayer() {
    await ensureYouTubeAPI();

    if (ytPlayer) return ytPlayer;

    return new Promise(resolve => {
        ytPlayer = new YT.Player("ytPlayer", {
            width: "100%",
            height: "100%",
            playerVars: {
                playsinline: 1,
                rel: 0,
                modestbranding: 1
            },
            events: {
                onReady: () => {
                    ytPlayer.setVolume(Math.round(audio.volume * 100));
                    resolve(ytPlayer);
                },
                onStateChange: onYouTubeState,
                onError: onYouTubeError
            }
        });
    });
}

function startYouTubeTimer() {
    stopYouTubeTimer();

    ytTimer = setInterval(() => {
        if (!ytActive || !ytPlayer || !ytPlayer.getCurrentTime) return;

        updateProgress(ytPlayer.getCurrentTime(), ytPlayer.getDuration());
    }, 500);
}

function stopYouTubeTimer() {
    clearInterval(ytTimer);
    ytTimer = null;
}

function onYouTubeState(event) {
    if (!ytActive) return;

    ytState = event.data;

    if (ytState === 1) {
        startYouTubeTimer();
    }

    if (ytState === 0) { // ended
        stopYouTubeTimer();
        handleEnded();
        return;
    }

    updatePlayer();
}

function onYouTubeError(event) {
    const code = event.data;

    if (code === 101 || code === 150) {
        showToast("The video owner does not allow playing it here.");
    } else if (code === 153) {
        showToast("Open this app through http://localhost (Live Server), not by double-clicking the file.");
    } else {
        showToast("YouTube could not play this video.");
    }
}

function stopYouTube() {
    stopYouTubeTimer();

    if (ytActive && ytPlayer && ytPlayer.stopVideo) {
        try { ytPlayer.stopVideo(); } catch (error) { /* ignore */ }
    }

    ytActive = false;
    ytState = -1;
    $("#ytMini").hidden = true;
}

$("#ytMiniClose").addEventListener("click", () => {
    if (ytActive) {
        clearCurrent();
        renderApp();
    }
});

// =========================================
// PLAYBACK ENGINE HELPERS
// =========================================

function isPlaying() {
    if (ytActive) return ytState === 1 || ytState === 3;
    return !audio.paused;
}

function getCurrentTime() {
    if (ytActive) {
        return ytPlayer && ytPlayer.getCurrentTime ? ytPlayer.getCurrentTime() : 0;
    }
    return audio.currentTime;
}

function getDuration() {
    if (ytActive) {
        return ytPlayer && ytPlayer.getDuration ? ytPlayer.getDuration() : 0;
    }
    return audio.duration || 0;
}

function seekToSeconds(seconds) {
    if (ytActive) {
        if (ytPlayer && ytPlayer.seekTo) ytPlayer.seekTo(seconds, true);
    } else {
        audio.currentTime = seconds;
    }
}

function restartCurrent() {
    seekToSeconds(0);

    if (ytActive) {
        ytPlayer.playVideo();
    } else {
        audio.play().catch(() => {});
    }
}

function pauseAndReset() {
    seekToSeconds(0);

    if (ytActive) {
        ytPlayer.pauseVideo();
    } else {
        audio.pause();
    }

    updatePlayer();
}

function applyVolume(value) {
    audio.volume = value;

    if (ytPlayer && ytPlayer.setVolume) {
        ytPlayer.setVolume(Math.round(value * 100));
    }
}

function revokeCurrentObjectUrl() {
    if (currentObjectUrl) {
        URL.revokeObjectURL(currentObjectUrl);
        currentObjectUrl = null;
    }
}

function clearCurrent() {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();

    stopYouTube();
    revokeCurrentObjectUrl();

    currentSongId = null;
    currentSong = null;
}

function updateProgress(current, duration) {
    $("#currentTime").textContent = formatTime(current);
    $("#duration").textContent = formatTime(duration);

    $("#progressBar").value =
        duration ? (current / duration) * 100 : 0;
}

// =========================================
// PLAY MUSIC
// =========================================

async function playAudioSong(song) {
    stopYouTube();

    let source;
    let newObjectUrl = null;

    if (isLocal(song)) {
        const file = await getAudio(song.id);

        if (!file) {
            showToast("Audio file not found.");
            return false;
        }

        newObjectUrl = URL.createObjectURL(file);
        source = newObjectUrl;
    } else {
        source = song.audioUrl;
    }

    audio.src = source;

    revokeCurrentObjectUrl();
    currentObjectUrl = newObjectUrl;

    currentSongId = song.id;
    currentSong = song;

    await audio.play();
    return true;
}

async function playYouTubeSong(song) {
    audio.pause();

    ytActive = true;
    ytState = 3;

    $("#ytMini").hidden = false;
    $("#ytMiniTitle").textContent = song.title;

    const player = await getYouTubePlayer();

    revokeCurrentObjectUrl();

    currentSongId = song.id;
    currentSong = song;

    player.loadVideoById(song.videoId);
    ytState = 3;

    return true;
}

async function playSong(id) {
    const song = getSong(id);

    if (!song) return;

    if (currentSongId === id) {
        togglePlayback();
        return;
    }

    try {
        const ok = song.source === "youtube"
            ? await playYouTubeSong(song)
            : await playAudioSong(song);

        if (!ok) return;

        if (isLocal(song)) {
            recentSongs = [
                id,
                ...recentSongs.filter(item => item !== id)
            ].slice(0, 50);

            saveLibrary();
        }

        renderApp();

    } catch (error) {
        if (error.name === "AbortError") return; // switched songs quickly

        console.error("Playback error:", error);

        if (song.source === "youtube") {
            stopYouTube();
        }

        showToast("Unable to play this song.");
    }
}

function togglePlayback() {
    if (ytActive && ytPlayer) {
        if (ytState === 1 || ytState === 3) {
            ytPlayer.pauseVideo();
        } else {
            ytPlayer.playVideo();
        }
        return;
    }

    if (audio.paused) {
        audio.play().catch(() => showToast("Unable to play this song."));
    } else {
        audio.pause();
    }
}

function togglePlayPause() {
    if (!currentSongId) {
        const firstSong = getVisibleSongs()[0] || songs[0];

        if (firstSong) playSong(firstSong.id);
        else showToast("Upload some music or search online first.");

        return;
    }

    togglePlayback();
}

$("#playPauseBtn").addEventListener("click", togglePlayPause);
$("#featuredPlayBtn").addEventListener("click", togglePlayPause);

songList.addEventListener("click", event => {
    const playButton = event.target.closest(".song-play-btn");

    if (playButton) {
        playSong(playButton.dataset.id);
    }
});

// =========================================
// NEXT / PREVIOUS
// =========================================

function getPlaybackQueue() {
    const visible = getVisibleSongs();
    return visible.length ? visible : [...songs];
}

function nextSong(fromEnded = false) {
    const queue = getPlaybackQueue();

    if (!queue.length) return;

    if (repeatMode === 2 && fromEnded && currentSongId) {
        restartCurrent();
        return;
    }

    let nextIndex;

    if (isShuffle && queue.length > 1) {
        const available = queue.filter(song => song.id !== currentSongId);

        const randomSong =
            available[Math.floor(Math.random() * available.length)];

        nextIndex = queue.findIndex(song => song.id === randomSong.id);

    } else {
        const currentIndex = queue.findIndex(
            song => song.id === currentSongId
        );

        nextIndex = currentIndex + 1;

        if (nextIndex >= queue.length) {
            if (repeatMode === 1) {
                nextIndex = 0;
            } else {
                pauseAndReset();
                return;
            }
        }
    }

    playSong(queue[nextIndex].id);
}

function previousSong() {
    if (getCurrentTime() > 3) {
        seekToSeconds(0);
        return;
    }

    const queue = getPlaybackQueue();

    if (!queue.length) return;

    const index = queue.findIndex(song => song.id === currentSongId);

    const previousIndex =
        index <= 0 ? queue.length - 1 : index - 1;

    playSong(queue[previousIndex].id);
}

function handleEnded() {
    nextSong(true);
}

$("#nextBtn").addEventListener("click", () => nextSong(false));
$("#previousBtn").addEventListener("click", previousSong);

// =========================================
// AUDIO EVENTS
// =========================================

audio.addEventListener("play", updatePlayer);
audio.addEventListener("pause", updatePlayer);

audio.addEventListener("ended", () => {
    if (!ytActive) handleEnded();
});

audio.addEventListener("error", () => {
    if (ytActive || !audio.getAttribute("src")) return;
    showToast("This audio could not be loaded.");
});

audio.addEventListener("timeupdate", () => {
    if (ytActive) return;
    updateProgress(audio.currentTime, audio.duration || 0);
});

audio.addEventListener("loadedmetadata", () => {
    if (ytActive) return;
    $("#duration").textContent = formatTime(audio.duration);
});

$("#progressBar").addEventListener("input", event => {
    const duration = getDuration();

    if (duration) {
        seekToSeconds((event.target.value / 100) * duration);
    }
});

// =========================================
// SHUFFLE AND REPEAT
// =========================================

$("#shuffleBtn").addEventListener("click", () => {
    isShuffle = !isShuffle;

    $("#shuffleBtn").classList.toggle("active", isShuffle);

    showToast(isShuffle ? "Shuffle enabled" : "Shuffle disabled");
});

$("#repeatBtn").addEventListener("click", () => {
    repeatMode = (repeatMode + 1) % 3;

    $("#repeatBtn").classList.toggle("active", repeatMode !== 0);
    $("#repeatBtn").title = [
        "Repeat Off",
        "Repeat All",
        "Repeat One"
    ][repeatMode];

    showToast($("#repeatBtn").title);
});

// =========================================
// VOLUME CONTROL
// =========================================

audio.volume = 0.8;
$("#volumeBar").value = 0.8;

$("#volumeBar").addEventListener("input", event => {
    applyVolume(Number(event.target.value));
    isMuted = audio.volume === 0;

    updateVolumeIcon();
});

$("#volumeBtn").addEventListener("click", () => {
    if (audio.volume > 0) {
        previousVolume = audio.volume;
        applyVolume(0);
        $("#volumeBar").value = 0;
        isMuted = true;
    } else {
        applyVolume(previousVolume || 0.8);
        $("#volumeBar").value = audio.volume;
        isMuted = false;
    }

    updateVolumeIcon();
});

function updateVolumeIcon() {
    const icon = $("#volumeBtn").querySelector("i");

    icon.className = audio.volume === 0
        ? "fa-solid fa-volume-xmark"
        : audio.volume < 0.5
            ? "fa-solid fa-volume-low"
            : "fa-solid fa-volume-high";
}

// =========================================
// UPDATE PLAYER UI
// =========================================

function setArtwork(element, song, fallbackIcon) {
    const art = song && song.artwork ? song.artwork : "";

    if (element.dataset.art === art && element.dataset.set) return;

    element.dataset.art = art;
    element.dataset.set = "1";

    element.innerHTML = art
        ? `<img src="${escapeHTML(art)}" alt="">`
        : `<i class="${fallbackIcon}"></i>`;
}

function updatePlayer() {
    const song = getCurrentSong();

    if (!song) {
        $("#playerTitle").textContent = "No song selected";
        $("#playerArtist").textContent = "Choose a track";

        $("#featuredTitle").textContent = "Nothing playing";
        $("#featuredArtist").textContent = "Select a song to get started";

        setArtwork($("#playerArtwork"), null, "fa-solid fa-music");
        setArtwork($("#featuredArtwork"), null, "fa-solid fa-compact-disc");

        $("#playPauseBtn").innerHTML =
            '<i class="fa-solid fa-play"></i>';

        $("#featuredPlayBtn").innerHTML =
            '<i class="fa-solid fa-play"></i> Play Music';

        updateProgress(0, 0);

        return;
    }

    $("#playerTitle").textContent = song.title;
    $("#playerArtist").textContent = song.artist;

    $("#featuredTitle").textContent = song.title;
    $("#featuredArtist").textContent = song.artist;

    setArtwork($("#playerArtwork"), song, "fa-solid fa-music");
    setArtwork($("#featuredArtwork"), song, "fa-solid fa-compact-disc");

    const playing = isPlaying();

    $("#playPauseBtn").innerHTML = playing
        ? '<i class="fa-solid fa-pause"></i>'
        : '<i class="fa-solid fa-play"></i>';

    $("#featuredPlayBtn").innerHTML = playing
        ? '<i class="fa-solid fa-pause"></i> Pause Music'
        : '<i class="fa-solid fa-play"></i> Play Music';

    updateFavoritePlayerButton();

    renderSongs();
}

function updateFavoritePlayerButton() {
    const song = getCurrentSong();
    const button = $("#playerFavoriteBtn");

    if (!song) return;

    // Favorites are only for songs saved in your library
    button.hidden = !isLocal(song);

    button.innerHTML = `
        <i class="${song.favorite ? "fa-solid" : "fa-regular"} fa-heart"
           style="color:${song.favorite ? "#e879f9" : "inherit"}"></i>
    `;

    button.title = song.favorite
        ? "Remove from favorites"
        : "Add to favorites";
}

// =========================================
// FAVORITES
// =========================================

function toggleFavorite(id) {
    const song = songs.find(item => item.id === id);

    if (!song) return;

    song.favorite = !song.favorite;

    saveLibrary();
    renderApp();

    showToast(
        song.favorite
            ? "Added to favorites"
            : "Removed from favorites"
    );
}

songList.addEventListener("click", event => {
    const button = event.target.closest(".favorite-song-btn");

    if (button) {
        toggleFavorite(button.dataset.id);
    }
});

$("#playerFavoriteBtn").addEventListener("click", () => {
    if (currentSongId) {
        toggleFavorite(currentSongId);
    }
});

// =========================================
// DELETE SONG
// =========================================

async function deleteSong(id) {
    const song = songs.find(item => item.id === id);

    if (!song) return;

    if (!confirm(`Delete "${song.title}" from your library?`)) return;

    if (currentSongId === id) {
        clearCurrent();
    }

    await deleteAudio(id);

    songs = songs.filter(item => item.id !== id);
    recentSongs = recentSongs.filter(item => item !== id);

    playlists.forEach(playlist => {
        playlist.songIds = playlist.songIds.filter(item => item !== id);
    });

    selectedSongs.delete(id);

    saveLibrary();
    renderApp();

    showToast("Song deleted successfully.");
}

songList.addEventListener("click", event => {
    const button = event.target.closest(".delete-song-btn");

    if (button) {
        deleteSong(button.dataset.id);
    }
});

// =========================================
// PLAYLISTS
// =========================================

function openPlaylistModal() {
    $("#playlistModal").classList.add("show");
    $("#playlistName").value = "";
    $("#playlistName").focus();
}

function closePlaylistModal() {
    $("#playlistModal").classList.remove("show");
}

$("#createPlaylistBtn").addEventListener("click", openPlaylistModal);
$("#closePlaylistModal").addEventListener("click", closePlaylistModal);
$("#cancelPlaylist").addEventListener("click", closePlaylistModal);

$("#savePlaylist").addEventListener("click", () => {
    const name = $("#playlistName").value.trim();

    if (!name) {
        showToast("Please enter a playlist name.");
        return;
    }

    playlists.push({
        id: generateId(),
        name,
        songIds: []
    });

    saveLibrary();
    renderApp();
    closePlaylistModal();

    showToast("Playlist created successfully.");
});

$("#playlistName").addEventListener("keydown", event => {
    if (event.key === "Enter") {
        $("#savePlaylist").click();
    }
});

// Add a song to a playlist
function addSongToPlaylist(songId) {
    if (!playlists.length) {
        showToast("Create a playlist first.");
        return;
    }

    const options = playlists.map((playlist, index) =>
        `${index + 1}. ${playlist.name}`
    ).join("\n");

    const choice = prompt(
        `Choose a playlist by number:\n\n${options}`
    );

    if (choice === null) return;

    const index = Number(choice) - 1;
    const playlist = playlists[index];

    if (!playlist) {
        showToast("Invalid playlist selection.");
        return;
    }

    if (playlist.songIds.includes(songId)) {
        showToast("Song already exists in this playlist.");
        return;
    }

    playlist.songIds.push(songId);

    saveLibrary();
    renderApp();

    showToast("Song added to playlist.");
}

songList.addEventListener("click", event => {
    const button = event.target.closest(".add-to-playlist-btn");

    if (button) {
        addSongToPlaylist(button.dataset.id);
    }
});

// =========================================
// BULK SELECTION
// =========================================

songList.addEventListener("change", event => {
    const checkbox = event.target.closest(".song-checkbox");

    if (!checkbox) return;

    const id = checkbox.dataset.id;

    if (checkbox.checked) {
        selectedSongs.add(id);
    } else {
        selectedSongs.delete(id);
    }

    renderSongs();
});

$("#clearSelectionBtn").addEventListener("click", () => {
    selectedSongs.clear();
    renderSongs();
});

$("#bulkFavoriteBtn").addEventListener("click", () => {
    selectedSongs.forEach(id => {
        const song = songs.find(item => item.id === id);
        if (song) song.favorite = true;
    });

    selectedSongs.clear();

    saveLibrary();
    renderApp();

    showToast("Selected songs added to favorites.");
});

$("#bulkDeleteBtn").addEventListener("click", async () => {
    if (!selectedSongs.size) return;

    if (!confirm(`Delete ${selectedSongs.size} selected song(s)?`)) {
        return;
    }

    const ids = [...selectedSongs];

    for (const id of ids) {
        if (currentSongId === id) {
            clearCurrent();
        }

        await deleteAudio(id);
    }

    songs = songs.filter(song => !selectedSongs.has(song.id));

    recentSongs = recentSongs.filter(id => !selectedSongs.has(id));

    playlists.forEach(playlist => {
        playlist.songIds = playlist.songIds.filter(
            id => !selectedSongs.has(id)
        );
    });

    selectedSongs.clear();

    saveLibrary();
    renderApp();

    showToast("Selected songs deleted.");
});

// =========================================
// INITIALIZE APPLICATION
// =========================================

async function initApp() {
    try {
        await initDB();
        loadLibrary();

        renderApp();
        showView("home", false);

        applyVolume(0.8);
        updateVolumeIcon();

        console.log("SaAnBeats Music Player initialized!");

    } catch (error) {
        console.error("Initialization error:", error);
        showToast("Unable to initialize music library.");
    }
}

initApp();