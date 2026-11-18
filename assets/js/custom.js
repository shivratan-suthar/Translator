document.addEventListener('DOMContentLoaded', () => {
  const inputText = document.getElementById('inputText');
  const targetLang = document.getElementById('targetLang');
  const langBadge = document.getElementById('langBadge');
  const settingsBtn = document.getElementById('settingsBtn');
  const settingsPanel = document.getElementById('settingsPanel');
  const searchSuffixInput = document.getElementById('searchSuffixInput');
  const newSplitterInput = document.getElementById('newSplitterInput');
  const addSplitterBtn = document.getElementById('addSplitterBtn');
  const splitterChipsEl = document.getElementById('splitterChips');
  const originalSentenceEl = document.getElementById('originalSentence');
  const translatedSentenceEl = document.getElementById('translatedSentence');
  const prevBtn = document.getElementById('prevBtn');
  const nextBtn = document.getElementById('nextBtn');
  const counterEl = document.getElementById('counter');

  let splitters = ['.',',',';','?'];
  let sentences = [];
  let translations = [];
  let currentIndex = 0;
  let debounceTimer = null;
  let sessionId = 0;

  function updateLangBadge() {
    const selectedOption = targetLang.options[targetLang.selectedIndex];
    if (selectedOption && langBadge) {
      langBadge.textContent = selectedOption.textContent;
    }
  }

  function saveSplitters() {
    if (chrome?.storage?.local) {
      chrome.storage.local.set({ savedSplitters: splitters });
    }
  }

  function renderChips() {
    splitterChipsEl.innerHTML = '';
    splitters.forEach((sp, index) => {
      const chip = document.createElement('span');
      chip.className = 'chip';

      const label = document.createElement('span');
      label.textContent = sp === '\n' ? '\\n' : sp;

      const removeBtn = document.createElement('button');
      removeBtn.textContent = '×';
      removeBtn.title = 'Remove';
      removeBtn.addEventListener('click', () => {
        splitters.splice(index, 1);
        if (splitters.length === 0) splitters = ['.'];
        saveSplitters();
        renderChips();
        startSession();
      });

      chip.appendChild(label);
      chip.appendChild(removeBtn);
      splitterChipsEl.appendChild(chip);
    });
  }

  function addSplitter() {
    let val = newSplitterInput.value;
    if (!val) return;
    if (val === '\\n') val = '\n';

    if (!splitters.includes(val)) {
      splitters.push(val);
      saveSplitters();
      renderChips();
      startSession();
    }
    newSplitterInput.value = '';
    newSplitterInput.focus();
  }

  if (chrome?.storage?.local) {
    chrome.storage.local.get(['savedLang', 'savedSplitters', 'savedSearchSuffix'], (res) => {
      if (res.savedLang) targetLang.value = res.savedLang;
      updateLangBadge();
      if (typeof res.savedSearchSuffix === 'string') {
        searchSuffixInput.value = res.savedSearchSuffix;
      }
      if (Array.isArray(res.savedSplitters) && res.savedSplitters.length > 0) {
        splitters = res.savedSplitters;
      }
      renderChips();
    });
  } else {
    updateLangBadge();
    renderChips();
  }

  settingsBtn.addEventListener('click', () => {
    const isHidden = settingsPanel.classList.toggle('hidden');
    settingsBtn.classList.toggle('active', !isHidden);
  });

  searchSuffixInput.addEventListener('input', () => {
    if (chrome?.storage?.local) {
      chrome.storage.local.set({ savedSearchSuffix: searchSuffixInput.value });
    }
  });

  addSplitterBtn.addEventListener('click', addSplitter);
  newSplitterInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addSplitter();
    }
  });

  targetLang.addEventListener('change', () => {
    updateLangBadge();
    if (chrome?.storage?.local) chrome.storage.local.set({ savedLang: targetLang.value });
    if (sentences.length > 0) startSession();
  });

  inputText.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(startSession, 350);
  });

  function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function splitIntoSentences(text) {
    const cleaned = text.trim();
    if (!cleaned) return [];
    if (splitters.length === 0) return [cleaned];

    const pattern = splitters
      .slice()
      .sort((a, b) => b.length - a.length)
      .map(escapeRegExp)
      .join('|');

    const regex = new RegExp(`(${pattern})`, 'g');
    const tokens = cleaned.split(regex);
    const result = [];

    for (let i = 0; i < tokens.length; i += 2) {
      const segment = (tokens[i] || '').trim();
      const delim = tokens[i + 1] || '';
      if (!segment) continue;

      const attachedDelim = delim === '\n' ? '' : delim;
      result.push(`${segment}${attachedDelim}`);
    }

    return result;
  }

  async function translateLine(text, lang) {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(lang)}&dt=t&q=${encodeURIComponent(text)}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data) || !Array.isArray(data[0])) throw new Error('Invalid response');
    return data[0].map((chunk) => chunk[0] || '').join('');
  }

  function renderCurrent() {
    if (sentences.length === 0) return;

    originalSentenceEl.classList.remove('placeholder-text');
    translatedSentenceEl.classList.remove('placeholder-text');

    originalSentenceEl.textContent = sentences[currentIndex];
    translatedSentenceEl.textContent = translations[currentIndex] ?? '...';
    counterEl.textContent = `${currentIndex + 1} / ${sentences.length}`;

    prevBtn.disabled = currentIndex === 0;
    nextBtn.disabled = currentIndex === sentences.length - 1;
  }

  async function startSession() {
    const currentSession = ++sessionId;
    sentences = splitIntoSentences(inputText.value);
    translations = new Array(sentences.length).fill(null);
    currentIndex = 0;

    if (sentences.length === 0) {
      originalSentenceEl.classList.add('placeholder-text');
      translatedSentenceEl.classList.add('placeholder-text');
      originalSentenceEl.textContent = 'Waiting for text...';
      translatedSentenceEl.textContent = '—';
      counterEl.textContent = '0 / 0';
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      return;
    }

    renderCurrent();

    const lang = targetLang.value;
    await Promise.all(
      sentences.map(async (sentence, idx) => {
        try {
          const translated = await translateLine(sentence, lang);
          if (currentSession !== sessionId) return;
          translations[idx] = translated;
          if (currentIndex === idx) renderCurrent();
        } catch (err) {
          if (currentSession !== sessionId) return;
          translations[idx] = `Error: ${err.message}`;
          if (currentIndex === idx) renderCurrent();
        }
      })
    );
  }

  // Double-click word/selection in reader to search on Google with optional suffix
  function handleReaderDoubleClick(e) {
    if (sentences.length === 0) return;

    const selected = window.getSelection().toString().trim();
    const baseText = selected || e.currentTarget.textContent.trim();
    if (!baseText || baseText === '—' || baseText === '...') return;

    const suffix = searchSuffixInput.value.trim();
    const fullQuery = suffix ? `${baseText} ${suffix}` : baseText;

    const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(fullQuery)}`;
    if (chrome?.tabs?.create) {
      chrome.tabs.create({ url: searchUrl });
    } else {
      window.open(searchUrl, '_blank', 'noopener,noreferrer');
    }
  }

  originalSentenceEl.addEventListener('dblclick', handleReaderDoubleClick);
  translatedSentenceEl.addEventListener('dblclick', handleReaderDoubleClick);

  prevBtn.addEventListener('click', () => {
    if (currentIndex > 0) {
      currentIndex--;
      renderCurrent();
    }
  });

  nextBtn.addEventListener('click', () => {
    if (currentIndex < sentences.length - 1) {
      currentIndex++;
      renderCurrent();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    const activeTag = document.activeElement?.tagName;
    if (activeTag === 'TEXTAREA' || activeTag === 'INPUT' || sentences.length === 0) return;

    if (e.key === 'ArrowRight' && currentIndex < sentences.length - 1) {
      currentIndex++;
      renderCurrent();
    } else if (e.key === 'ArrowLeft' && currentIndex > 0) {
      currentIndex--;
      renderCurrent();
    }
  });
});