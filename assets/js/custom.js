const LANG_NAMES = {
  hi: "Hindi",
  en: "English",
  es: "Spanish",
  fr: "French",
  de: "German",
  ja: "Japanese",
  ar: "Arabic",
  bn: "Bengali",
  zh: "Chinese (Simplified)",
  "zh-TW": "Chinese (Traditional)",
  cs: "Czech",
  da: "Danish",
  nl: "Dutch",
  fi: "Finnish",
  el: "Greek",
  gu: "Gujarati",
  he: "Hebrew",
  hu: "Hungarian",
  id: "Indonesian",
  it: "Italian",
  kn: "Kannada",
  ko: "Korean",
  la: "Latin",
  ms: "Malay",
  ml: "Malayalam",
  mr: "Marathi",
  ne: "Nepali",
  no: "Norwegian",
  or: "Odia (Oriya)",
  fa: "Persian",
  pl: "Polish",
  pt: "Portuguese",
  pa: "Punjabi",
  ro: "Romanian",
  ru: "Russian",
  sa: "Sanskrit",
  sr: "Serbian",
  sd: "Sindhi",
  si: "Sinhala",
  sk: "Slovak",
  sv: "Swedish",
  ta: "Tamil",
  te: "Telugu",
  th: "Thai",
  tr: "Turkish",
  uk: "Ukrainian",
  ur: "Urdu",
  vi: "Vietnamese"
};

// Hybrid storage: uses chrome.storage.local inside Extension, localStorage when opened via index.html
const storage = {
  get(keys, callback) {
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      chrome.storage.local.get(keys, callback);
    } else {
      const result = {};
      keys.forEach((k) => {
        const raw = localStorage.getItem(k);
        if (raw !== null) {
          try {
            result[k] = JSON.parse(raw);
          } catch {
            result[k] = raw;
          }
        }
      });
      callback(result);
    }
  },
  set(obj) {
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set(obj);
    } else {
      Object.entries(obj).forEach(([k, v]) => {
        try {
          localStorage.setItem(k, JSON.stringify(v));
        } catch (e) {
          console.warn("Storage quota exceeded:", e);
        }
      });
    }
  }
};

let sentences = [];
let translationsCache = {}; // { "0": "translated text", ... }
let currentIndex = 0;
let splitters = [".", ",", "।", "!", "?", "\\n"];
let targetLang = "hi";
let searchSuffix = "Exact meaning";
let nightMode = false;
let recents = [];
let activeRecentId = null;
let activeSessionToken = 0;
let inputDebounceTimer = null;
let hideProgressTimer = null;

// DOM Elements
const inputText = document.getElementById("inputText");
const cacheProgressTrack = document.getElementById("cacheProgressTrack");
const cacheProgressFill = document.getElementById("cacheProgressFill");

const recentsSection = document.getElementById("recentsSection");
const recentsList = document.getElementById("recentsList");
const readerArea = document.getElementById("readerArea");
const navBar = document.getElementById("navBar");
const showRecentsBtn = document.getElementById("showRecentsBtn");

const originalEl = document.getElementById("originalSentence");
const translatedEl = document.getElementById("translatedSentence");
const sentenceInput = document.getElementById("sentenceInput");
const totalSentencesEl = document.getElementById("totalSentences");

const prevBtn = document.getElementById("prevBtn");
const nextBtn = document.getElementById("nextBtn");
const refreshBtn = document.getElementById("refreshBtn");

const settingsBtn = document.getElementById("settingsBtn");
const settingsPanel = document.getElementById("settingsPanel");
const nightModeToggle = document.getElementById("nightModeToggle");
const targetLangSelect = document.getElementById("targetLang");
const langBadge = document.getElementById("langBadge");
const searchSuffixInput = document.getElementById("searchSuffixInput");
const newSplitterInput = document.getElementById("newSplitterInput");
const addSplitterBtn = document.getElementById("addSplitterBtn");
const splitterChips = document.getElementById("splitterChips");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Populate Target Language Dropdown
targetLangSelect.innerHTML = Object.entries(LANG_NAMES)
  .map(([code, name]) => `<option value="${code}">${name}</option>`)
  .join("");

function applyNightMode(enabled) {
  nightMode = Boolean(enabled);
  document.body.classList.toggle("night-mode", nightMode);
  nightModeToggle.checked = nightMode;
}

// Update Green Cache Progress Bar (auto-hides once 100% cached)
function updateCacheProgress() {
  clearTimeout(hideProgressTimer);
  const total = sentences.length;
  if (total === 0) {
    cacheProgressTrack.classList.add("hidden");
    cacheProgressFill.style.width = "0%";
    cacheProgressTrack.title = "0 / 0 cached";
    return;
  }

  const cachedCount = Object.keys(translationsCache).filter(
    (k) => typeof translationsCache[k] === "string" && translationsCache[k].trim() !== ""
  ).length;
  const pct = Math.min(100, Math.round((cachedCount / total) * 100));

  cacheProgressTrack.classList.remove("hidden");
  cacheProgressFill.style.width = `${pct}%`;
  cacheProgressTrack.title = `${cachedCount} / ${total} sentences cached (${pct}%)`;

  if (cachedCount >= total) {
    hideProgressTimer = setTimeout(() => {
      cacheProgressTrack.classList.add("hidden");
    }, 450);
  }
}

// View Switchers: Home (Input + Recents) vs Reader (Input + Sentences)
function showRecentsView() {
  if (inputText.value.trim() && sentences.length > 0) {
    saveToRecents();
  }

  activeSessionToken++;
  sentences = [];
  translationsCache = {};
  currentIndex = 0;
  activeRecentId = null;
  inputText.value = "";
  updateCacheProgress();

  recentsSection.classList.remove("hidden");
  readerArea.classList.add("hidden");
  navBar.classList.add("hidden");
  showRecentsBtn.classList.add("hidden");
  renderRecents();
}

function showReaderView() {
  recentsSection.classList.add("hidden");
  readerArea.classList.remove("hidden");
  navBar.classList.remove("hidden");
  showRecentsBtn.classList.remove("hidden");
  updateCacheProgress();
}

showRecentsBtn.addEventListener("click", showRecentsView);

// Save exact sentence position whenever the side panel / tab is closed or hidden
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden" && inputText.value.trim() && sentences.length > 0) {
    saveToRecents();
  }
});

window.addEventListener("pagehide", () => {
  if (inputText.value.trim() && sentences.length > 0) {
    saveToRecents();
  }
});

// Ask for permission before refreshing / leaving the page when text is active
window.addEventListener("beforeunload", (e) => {
  if (inputText.value.trim().length > 0) {
    if (sentences.length > 0) saveToRecents();
    e.preventDefault();
    e.returnValue = "";
  }
});

// Automatically finish caching any missing sentences when internet reconnects
window.addEventListener("online", () => {
  if (sentences.length > 0 && Object.keys(translationsCache).length < sentences.length) {
    pretranslateAllSentences();
  }
});

// Initialize from hybrid storage
storage.get(
  ["targetLang", "splitters", "searchSuffix", "recents", "nightMode"],
  (data) => {
    if (data.targetLang && LANG_NAMES[data.targetLang]) targetLang = data.targetLang;
    if (Array.isArray(data.splitters) && data.splitters.length) splitters = data.splitters;
    if (typeof data.searchSuffix === "string") searchSuffix = data.searchSuffix;
    if (typeof data.nightMode === "boolean") applyNightMode(data.nightMode);
    if (Array.isArray(data.recents)) recents = data.recents;

    targetLangSelect.value = targetLang;
    langBadge.textContent = LANG_NAMES[targetLang] || targetLang;
    searchSuffixInput.value = searchSuffix;
    renderSplitterChips();
    showRecentsView();
  }
);

// Settings Drawer Toggle
settingsBtn.addEventListener("click", () => {
  settingsPanel.classList.toggle("hidden");
  settingsBtn.classList.toggle("active");
});

// Night Mode Toggle Handler
nightModeToggle.addEventListener("change", () => {
  applyNightMode(nightModeToggle.checked);
  storage.set({ nightMode });
});

// Settings Handlers
targetLangSelect.addEventListener("change", () => {
  targetLang = targetLangSelect.value;
  langBadge.textContent = LANG_NAMES[targetLang] || targetLang;
  storage.set({ targetLang });
  translationsCache = {};
  updateCacheProgress();
  if (sentences.length > 0) {
    renderCurrentSentence();
    saveToRecents();
    pretranslateAllSentences();
  }
});

searchSuffixInput.addEventListener("input", () => {
  searchSuffix = searchSuffixInput.value;
  storage.set({ searchSuffix });
});

function renderSplitterChips() {
  splitterChips.innerHTML = "";
  splitters.forEach((sp, idx) => {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.innerHTML = `<span>${escapeHtml(sp)}</span><button title="Remove">×</button>`;
    chip.querySelector("button").addEventListener("click", () => {
      splitters.splice(idx, 1);
      storage.set({ splitters });
      renderSplitterChips();
      if (inputText.value.trim()) processNewText(inputText.value);
    });
    splitterChips.appendChild(chip);
  });
}

addSplitterBtn.addEventListener("click", () => {
  const val = newSplitterInput.value.trim();
  if (val && !splitters.includes(val)) {
    splitters.push(val);
    storage.set({ splitters });
    renderSplitterChips();
    if (inputText.value.trim()) processNewText(inputText.value);
  }
  newSplitterInput.value = "";
});

// Split Text into Sentences (ignores commas/periods between digits like 1,000 or 1, 000 or 3.14)
function splitText(text) {
  if (!text.trim()) return [];
  if (!splitters.length) return [text.trim()];

  const escaped = splitters.map((s) => {
    if (s === "\\n") return "\\n+";
    if (s === ",") return "(?<!\\d),(?!\\s*\\d)";
    if (s === ".") return "(?<!\\d)\\.(?!\\d)";
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  });

  const regex = new RegExp(`(${escaped.join("|")})`, "g");
  const parts = text.split(regex);

  const result = [];
  let buffer = "";
  for (const part of parts) {
    if (!part) continue;
    if (splitters.some((s) => (s === "\\n" ? /^\n+$/.test(part) : part === s))) {
      if (part.trim()) buffer += part;
      if (buffer.trim()) result.push(buffer.trim());
      buffer = "";
    } else {
      buffer += part;
    }
  }
  if (buffer.trim()) result.push(buffer.trim());
  return result;
}

// Translates up to 30 clauses in ONE API call using [[i]] markers so Google never misaligns clauses
async function fetchChunkTranslation(sentenceSlice, lang, maxRetries = 3) {
  if (sentenceSlice.length === 1) {
    const query = encodeURIComponent(sentenceSlice[0].trim());
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${lang}&dt=t&q=${query}`;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const single = data[0].map((item) => item[0]).join("").trim();
        if (!single) throw new Error("Empty translation");
        return [single];
      } catch (err) {
        if (attempt === maxRetries || !navigator.onLine) throw err;
        await sleep(400 * Math.pow(2, attempt));
      }
    }
  }

  const joined = sentenceSlice
    .map((s, i) => `[[${i}]] ${s.replace(/\s*\n+\s*/g, " ").trim()}`)
    .join("\n");
  const query = encodeURIComponent(joined);
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${lang}&dt=t&q=${query}`;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const fullTranslated = data[0].map((item) => item[0]).join("");

      const results = [];
      let allMatched = true;
      for (let i = 0; i < sentenceSlice.length; i++) {
        const regex = new RegExp(`\\[\\[\\s*${i}\\s*\\]\\]\\s*([\\s\\S]*?)(?=\\[\\[\\s*${i + 1}\\s*\\]\\]|$)`);
        const match = fullTranslated.match(regex);
        if (match && match[1].trim()) {
          results.push(match[1].trim());
        } else {
          allMatched = false;
          break;
        }
      }

      if (allMatched && results.length === sentenceSlice.length) {
        return results;
      }

      throw new Error("Marker mismatch");
    } catch (err) {
      if (err.message === "Marker mismatch" || attempt === maxRetries || !navigator.onLine) {
        throw err;
      }
      await sleep(400 * Math.pow(2, attempt));
    }
  }
}

// Fast parallel-chunk caching (updates green progress bar & Recents as chunks finish)
async function pretranslateAllSentences() {
  const token = ++activeSessionToken;
  const langSnapshot = targetLang;
  const sentencesSnapshot = [...sentences];

  // 1. Translate the currently visible sentence immediately
  if (!translationsCache[currentIndex]) {
    try {
      const [first] = await fetchChunkTranslation([sentencesSnapshot[currentIndex]], langSnapshot);
      if (token !== activeSessionToken) return;
      translationsCache[currentIndex] = first;
      translatedEl.textContent = first;
      translatedEl.classList.remove("placeholder-text");
      updateCacheProgress();
      saveToRecents();
    } catch {
      if (token === activeSessionToken) {
        translatedEl.textContent = "Offline / Translation failed (click ↻ to retry)";
        translatedEl.classList.add("placeholder-text");
      }
    }
  }

  // 2. Group remaining uncached clauses into chunks (up to 2,500 chars / 30 segments)
  const remainingIndices = sentencesSnapshot
    .map((_, i) => i)
    .filter((i) => !translationsCache[i]);

  let chunkIndices = [];
  let chunkTexts = [];
  let charCount = 0;
  const chunks = [];

  for (const idx of remainingIndices) {
    const s = sentencesSnapshot[idx];
    if (chunkTexts.length > 0 && (charCount + s.length > 2500 || chunkTexts.length >= 30)) {
      chunks.push({ indices: chunkIndices, texts: chunkTexts });
      chunkIndices = [];
      chunkTexts = [];
      charCount = 0;
    }
    chunkIndices.push(idx);
    chunkTexts.push(s);
    charCount += s.length;
  }
  if (chunkTexts.length > 0) {
    chunks.push({ indices: chunkIndices, texts: chunkTexts });
  }

  // 3. Process 2 chunks concurrently
  const CONCURRENCY = 2;
  for (let c = 0; c < chunks.length; c += CONCURRENCY) {
    if (token !== activeSessionToken || !navigator.onLine) return;

    const batch = chunks.slice(c, c + CONCURRENCY);
    await Promise.all(
      batch.map(async (chunk) => {
        try {
          const translatedList = await fetchChunkTranslation(chunk.texts, langSnapshot);
          if (token !== activeSessionToken) return;

          chunk.indices.forEach((sentenceIdx, i) => {
            translationsCache[sentenceIdx] = translatedList[i];
            if (sentenceIdx === currentIndex) {
              translatedEl.textContent = translatedList[i];
              translatedEl.classList.remove("placeholder-text");
            }
          });
          updateCacheProgress();
        } catch {
          for (let i = 0; i < chunk.indices.length; i += 5) {
            if (token !== activeSessionToken || !navigator.onLine) return;
            const subIndices = chunk.indices.slice(i, i + 5);
            const subTexts = chunk.texts.slice(i, i + 5);
            try {
              const subRes = await fetchChunkTranslation(subTexts, langSnapshot, 2);
              if (token !== activeSessionToken) return;
              subIndices.forEach((sIdx, j) => {
                translationsCache[sIdx] = subRes[j];
                if (sIdx === currentIndex) {
                  translatedEl.textContent = subRes[j];
                  translatedEl.classList.remove("placeholder-text");
                }
              });
              updateCacheProgress();
            } catch {
              for (let k = 0; k < subIndices.length; k++) {
                if (token !== activeSessionToken || !navigator.onLine) return;
                const sIdx = subIndices[k];
                if (translationsCache[sIdx]) continue;
                try {
                  const [single] = await fetchChunkTranslation([subTexts[k]], langSnapshot, 2);
                  if (token !== activeSessionToken) return;
                  translationsCache[sIdx] = single;
                  if (sIdx === currentIndex) {
                    translatedEl.textContent = single;
                    translatedEl.classList.remove("placeholder-text");
                  }
                  updateCacheProgress();
                } catch {}
              }
            }
          }
        }
      })
    );

    if (token === activeSessionToken) {
      updateCacheProgress();
      saveToRecents();
    }
  }

  if (token === activeSessionToken) {
    updateCacheProgress();
    saveToRecents();
  }
}

// Process New Pasted/Typed Text
function processNewText(text) {
  activeSessionToken++;
  const parsed = splitText(text);

  if (parsed.length === 0) {
    showRecentsView();
    return;
  }

  sentences = parsed;
  translationsCache = {};
  currentIndex = 0;
  activeRecentId = Date.now().toString();

  showReaderView();
  renderCurrentSentence();
  saveToRecents();
  pretranslateAllSentences();
}

// Instant trigger on paste; slight debounce while typing manually
inputText.addEventListener("paste", () => {
  clearTimeout(inputDebounceTimer);
  setTimeout(() => processNewText(inputText.value), 0);
});

inputText.addEventListener("input", (e) => {
  if (e.inputType === "insertFromPaste") return;
  clearTimeout(inputDebounceTimer);

  if (!inputText.value.trim()) {
    showRecentsView();
    return;
  }

  inputDebounceTimer = setTimeout(() => {
    processNewText(inputText.value);
  }, 350);
});

// Direct Sentence Navigation (Immediately saves current line index)
function goToIndex(newIndex) {
  if (sentences.length === 0) return;
  const clamped = Math.max(0, Math.min(sentences.length - 1, newIndex));
  currentIndex = clamped;
  renderCurrentSentence();
  saveToRecents();
}

sentenceInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    const targetNum = parseInt(sentenceInput.value, 10);
    if (!isNaN(targetNum)) {
      goToIndex(targetNum - 1);
    } else {
      sentenceInput.value = currentIndex + 1;
    }
    sentenceInput.blur();
  }
});

sentenceInput.addEventListener("blur", () => {
  const targetNum = parseInt(sentenceInput.value, 10);
  if (!isNaN(targetNum) && targetNum - 1 !== currentIndex) {
    goToIndex(targetNum - 1);
  } else {
    sentenceInput.value = sentences.length ? currentIndex + 1 : 0;
  }
});

// Prev, Next, and Refresh Buttons
prevBtn.addEventListener("click", () => goToIndex(currentIndex - 1));
nextBtn.addEventListener("click", () => goToIndex(currentIndex + 1));

refreshBtn.addEventListener("click", async () => {
  if (!sentences.length) return;
  delete translationsCache[currentIndex];
  updateCacheProgress();
  translatedEl.textContent = "Translating...";
  translatedEl.classList.add("placeholder-text");

  try {
    const [translated] = await fetchChunkTranslation([sentences[currentIndex]], targetLang);
    translationsCache[currentIndex] = translated;
    translatedEl.textContent = translated;
    translatedEl.classList.remove("placeholder-text");
    updateCacheProgress();
    saveToRecents();

    if (Object.keys(translationsCache).length < sentences.length) {
      pretranslateAllSentences();
    }
  } catch {
    translatedEl.textContent = "Offline / Translation failed (click ↻ to retry)";
    translatedEl.classList.add("placeholder-text");
  }
});

// Keyboard Left/Right Arrow Navigation
document.addEventListener("keydown", (e) => {
  const tag = document.activeElement.tagName;
  if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") return;
  if (e.key === "ArrowLeft") goToIndex(currentIndex - 1);
  if (e.key === "ArrowRight") goToIndex(currentIndex + 1);
});

// Render Current Sentence from Cache (Instant)
function renderCurrentSentence() {
  const total = sentences.length;
  originalEl.textContent = sentences[currentIndex];
  originalEl.classList.remove("placeholder-text");

  sentenceInput.disabled = false;
  sentenceInput.max = total;
  sentenceInput.value = currentIndex + 1;
  totalSentencesEl.textContent = total;

  prevBtn.disabled = currentIndex === 0;
  nextBtn.disabled = currentIndex === total - 1;
  refreshBtn.disabled = false;

  if (translationsCache[currentIndex]) {
    translatedEl.textContent = translationsCache[currentIndex];
    translatedEl.classList.remove("placeholder-text");
  } else {
    translatedEl.textContent = "Translating...";
    translatedEl.classList.add("placeholder-text");
  }
}

// Save Last 5 Translations & Exact Line State Offline
function saveToRecents() {
  const fullText = inputText.value.trim();
  if (!fullText || sentences.length === 0) return;

  const entry = {
    id: activeRecentId || Date.now().toString(),
    text: fullText,
    sentences: sentences,
    translations: translationsCache,
    lastIndex: currentIndex,
    lang: targetLang,
    updatedAt: Date.now()
  };

  recents = recents.filter((r) => r.id !== entry.id && r.text !== fullText);
  recents.unshift(entry);
  recents = recents.slice(0, 5);

  storage.set({ recents });
  renderRecents();
}

function renderRecents() {
  recentsList.innerHTML = "";
  if (recents.length === 0) {
    recentsList.innerHTML = `<div class="empty-recents">No recent translations yet.<br/>Paste text above to start and save offline.</div>`;
    return;
  }

  recents.forEach((item) => {
    const cachedCount = Object.keys(item.translations || {}).length;
    const totalCount = (item.sentences || []).length;
    const savedLine = Math.min((item.lastIndex || 0) + 1, totalCount);

    const div = document.createElement("div");
    div.className = "recent-item";
    div.innerHTML = `
      <div class="recent-preview">${escapeHtml(item.text)}</div>
      <div class="recent-meta">
        <span>${LANG_NAMES[item.lang] || item.lang} • Line ${savedLine}/${totalCount}</span>
        <span class="offline-pill">${cachedCount}/${totalCount} cached</span>
      </div>
    `;
    div.addEventListener("click", () => {
      loadRecentSession(item);
    });
    recentsList.appendChild(div);
  });
}

function loadRecentSession(item) {
  activeSessionToken++;
  activeRecentId = item.id;
  inputText.value = item.text;
  sentences = item.sentences || splitText(item.text);
  translationsCache = item.translations || {};
  currentIndex = Math.max(0, Math.min(item.lastIndex || 0, sentences.length - 1));

  if (item.lang) {
    targetLang = item.lang;
    targetLangSelect.value = targetLang;
    langBadge.textContent = LANG_NAMES[targetLang] || targetLang;
  }

  showReaderView();
  renderCurrentSentence();
  saveToRecents();

  // Finish caching any uncached sentences if online
  if (Object.keys(translationsCache).length < sentences.length) {
    pretranslateAllSentences();
  }
}

// Double-click word search
originalEl.addEventListener("dblclick", () => {
  const selected = window.getSelection().toString().trim();
  if (!selected) return;
  const q = encodeURIComponent(`${selected} ${searchSuffix}`.trim());
  window.open(`https://www.google.com/search?q=${q}`, "_blank");
});

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (m) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[m]));
}