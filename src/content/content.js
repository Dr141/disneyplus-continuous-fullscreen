/**
 * Disney+ Continuous Fullscreen - Content Script
 * 
 * Executado no contexto isolado da extensão para gerenciar:
 * 1. Sincronização de configurações com chrome.storage.
 * 2. Atalhos de conveniência (tecla 'F' e duplo clique no player).
 * 3. Monitoramento do DOM para o novo episódio e reprodução contínua.
 */
(function () {
  'use strict';

  // Validação estrita de domínio: garante execução exclusiva no Disney+
  function isDisneyPlusDomain() {
    const hostname = window.location.hostname.toLowerCase();
    return hostname === 'disneyplus.com' || hostname.endsWith('.disneyplus.com');
  }

  // Aborta imediatamente se não estiver no domínio oficial do Disney+
  if (!isDisneyPlusDomain()) {
    return;
  }

  // Configurações padrão
  let settings = {
    extensionEnabled: true,
    continuousFullscreen: true,
    enableKeyF: true,
    enableDblClick: true,
    hideCursorOnIdle: true,
    autoSkipIntro: true,
    autoNextEpisode: true,
    audioBoostEnabled: true,
    audioBoostGain: 200
  };

  // Aplica classe de escopo de estilos conforme o status da extensão
  function applyStylesState() {
    if (settings.extensionEnabled) {
      document.documentElement.classList.add('dplus-active');
    } else {
      document.documentElement.classList.remove('dplus-active');
      showCursor();
      clearTimeout(idleTimer);
    }
  }

  // Carrega configurações do chrome.storage
  function loadSettings() {
    chrome.storage.sync.get(settings, (items) => {
      if (items) {
        settings = Object.assign(settings, items);
        applyStylesState();
        notifyInjectScript();
        applyAudioBoostToAllVideos();
      }
    });
  }

  // Notifica o inject.js (no contexto MAIN) sobre as configurações
  function notifyInjectScript() {
    window.postMessage(
      {
        type: 'DPLUS_UPDATE_SETTINGS',
        settings: settings
      },
      '*'
    );
  }

  // Monitora alterações em tempo real das opções
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'sync') {
      for (const [key, change] of Object.entries(changes)) {
        settings[key] = change.newValue;
      }
      applyStylesState();
      if (!settings.hideCursorOnIdle) {
        showCursor();
        clearTimeout(idleTimer);
      }
      if ('extensionEnabled' in changes || 'audioBoostEnabled' in changes || 'audioBoostGain' in changes) {
        applyAudioBoostToAllVideos();
      }
      notifyInjectScript();
    }
  });

  loadSettings();

  // Utilitários para atravessar Shadow DOM (usado pelo disney-web-player)
  function getAllRoots(startRoot = document) {
    if (!startRoot) return [];
    const roots = [startRoot];
    const queue = [startRoot];

    while (queue.length > 0) {
      const current = queue.shift();
      if (current.shadowRoot && !roots.includes(current.shadowRoot)) {
        roots.push(current.shadowRoot);
        queue.push(current.shadowRoot);
      }
      if (!current.querySelectorAll) continue;
      const walker = document.createTreeWalker(current, NodeFilter.SHOW_ELEMENT);
      let node = walker.nextNode();
      while (node) {
        if (node.shadowRoot && !roots.includes(node.shadowRoot)) {
          roots.push(node.shadowRoot);
          queue.push(node.shadowRoot);
        }
        node = walker.nextNode();
      }
    }
    return roots;
  }

  function queryAcrossRoots(selector, roots) {
    const searchRoots = roots || getAllRoots(document);
    const results = [];
    const seen = new Set();

    for (const root of searchRoots) {
      if (root && root.nodeType === 1 && typeof root.matches === 'function') {
        try {
          if (root.matches(selector) && !seen.has(root)) {
            seen.add(root);
            results.push(root);
          }
        } catch (_) {}
      }
      if (!root || typeof root.querySelectorAll !== 'function') continue;
      try {
        const matches = root.querySelectorAll(selector);
        for (const el of matches) {
          if (!seen.has(el)) {
            seen.add(el);
            results.push(el);
          }
        }
      } catch (_) {}
    }
    return results;
  }

  function getParentAcrossShadow(node) {
    if (!node) return null;
    if (node.parentElement) return node.parentElement;
    const root = typeof node.getRootNode === 'function' ? node.getRootNode() : null;
    if (root && typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot && root.host) {
      return root.host;
    }
    return root && root.host ? root.host : null;
  }

  function closestAcrossShadow(node, selector) {
    let cur = node;
    const seen = new Set();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      if (cur.nodeType === 1 && typeof cur.matches === 'function') {
        try {
          if (cur.matches(selector)) return cur;
        } catch (_) {}
      }
      cur = getParentAcrossShadow(cur);
    }
    return null;
  }

  function normalizeText(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function isElementVisible(el, checkOpacity = false) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;

    let cur = el;
    const seen = new Set();
    while (cur && cur !== document.documentElement && !seen.has(cur)) {
      seen.add(cur);
      if (cur.nodeType === 1) {
        if (cur.hidden || cur.hasAttribute('hidden')) return false;
        const style = window.getComputedStyle(cur);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        if (checkOpacity && parseFloat(style.opacity) < 0.1) return false;
      }
      cur = getParentAcrossShadow(cur);
    }
    return true;
  }

  function isElementClickable(el) {
    if (!el || !isElementVisible(el, false)) return false;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    return true;
  }

  function triggerPlayerClick(btn) {
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const clientX = rect.left + rect.width / 2;
    const clientY = rect.top + rect.height / 2;
    const baseOpts = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX,
      clientY,
      button: 0
    };

    try {
      if (typeof PointerEvent === 'function') {
        const ptrDown = Object.assign({}, baseOpts, { buttons: 1, pointerId: 1, isPrimary: true, pointerType: 'mouse' });
        const ptrUp = Object.assign({}, baseOpts, { buttons: 0, pointerId: 1, isPrimary: true, pointerType: 'mouse' });
        btn.dispatchEvent(new PointerEvent('pointerdown', ptrDown));
        btn.dispatchEvent(new MouseEvent('mousedown', Object.assign({}, baseOpts, { buttons: 1 })));
        btn.dispatchEvent(new PointerEvent('pointerup', ptrUp));
        btn.dispatchEvent(new MouseEvent('mouseup', Object.assign({}, baseOpts, { buttons: 0 })));
      } else {
        btn.dispatchEvent(new MouseEvent('mousedown', Object.assign({}, baseOpts, { buttons: 1 })));
        btn.dispatchEvent(new MouseEvent('mouseup', Object.assign({}, baseOpts, { buttons: 0 })));
      }
    } catch (_) {}

    if (typeof btn.click === 'function') {
      btn.click();
    } else {
      btn.dispatchEvent(new MouseEvent('click', Object.assign({}, baseOpts, { buttons: 0 })));
    }
  }

  function getActiveVideo(roots) {
    const videos = queryAcrossRoots('video', roots);
    if (videos.length === 0) return null;
    return (
      videos.find((v) => window.getComputedStyle(v).display !== 'none' && (v.currentSrc || v.src || v.readyState > 0)) ||
      videos[0]
    );
  }

  // Verifica se o usuário está assistindo a um vídeo no Disney+
  function isPlaybackRoute() {
    if (!isDisneyPlusDomain() || !settings.extensionEnabled) return false;
    const path = window.location.pathname;
    const isPlayerPath =
      path.includes('/play/') ||
      path.includes('/video/') ||
      path.includes('/watch/') ||
      path.includes('/playback/');
    const hasDedicatedPlayer = !!document.querySelector(
      'disney-web-player, .btm-media-client, [data-testid="video-player"], [data-testid="playback-container"], [data-testid="disney-web-player-container"], .web-player'
    );
    return isPlayerPath || hasDedicatedPlayer;
  }

  // Alterna tela cheia
  function toggleFullscreen() {
    if (document.fullscreenElement) {
      if (document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
    } else {
      if (document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
      }
    }
  }

  // 1. Atalho Tecla 'F'
  window.addEventListener('keydown', (event) => {
    if (!settings.extensionEnabled || !settings.enableKeyF) return;

    // Ignora se estiver digitando em campo de texto
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
    const origin = path[0] || event.target;
    if (origin && (origin.tagName === 'INPUT' || origin.tagName === 'TEXTAREA' || origin.isContentEditable)) {
      return;
    }

    if (event.key.toLowerCase() === 'f' && isPlaybackRoute()) {
      event.preventDefault();
      toggleFullscreen();
    }
  });

  // 2. Duplo clique para alternar tela cheia
  document.addEventListener('dblclick', (event) => {
    if (!settings.extensionEnabled || !settings.enableDblClick || !isPlaybackRoute()) return;

    const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
    const inPlayer = path.some((node) => {
      if (!node || node.nodeType !== 1 || typeof node.matches !== 'function') return false;
      return node.matches('video, disney-web-player, .btm-media-client, [data-testid="video-player"], [data-testid="disney-web-player-container"]');
    });

    if (inPlayer) {
      // Ignora duplo clique em botões de controle ou inputs (mesmo dentro do Shadow DOM)
      const onInteractiveControl = path.some((node) => {
        if (!node || node.nodeType !== 1 || typeof node.matches !== 'function') return false;
        return node.matches('button, [role="button"], input');
      });
      if (onInteractiveControl) return;

      event.preventDefault();
      toggleFullscreen();
    }
  });

  // 3. Observer para monitorar novos vídeos (próximo episódio) e overlays
  let lastVideoElement = null;
  let observerThrottleTimer = null;

  function inspectPlayerState() {
    if (!settings.extensionEnabled || !isPlaybackRoute()) return;

    const roots = getAllRoots(document);

    if (settings.autoSkipIntro || settings.autoNextEpisode) {
      checkAndSkipIntro(roots);
    }
    if (settings.autoNextEpisode) {
      checkAndSkipNextEpisode(roots);
    }

    const video = getActiveVideo(roots);
    if (video && video !== lastVideoElement) {
      lastVideoElement = video;
      console.log('[Disney+ Continuous Fullscreen] Novo elemento de vídeo detectado (início do próximo episódio).');

      video.addEventListener('play', resumeAudioContext);
      applyAudioBoost(video);

      // Se a página já está em tela cheia, garante que o estilo e autoplay funcionem
      if (document.fullscreenElement) {
        if (video.paused && video.readyState >= 2) {
          video.play().catch(() => {
            // Autoplay pode aguardar buffer
          });
        }
      }
    }
  }

  const observer = new MutationObserver(() => {
    if (!settings.extensionEnabled || !isPlaybackRoute()) return;
    if (observerThrottleTimer) return;
    observerThrottleTimer = setTimeout(() => {
      observerThrottleTimer = null;
      inspectPlayerState();
    }, 150);
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['hidden', 'class', 'style']
  });

  // 4. Ocultação do cursor após 3 segundos de inatividade
  let idleTimer = null;
  const IDLE_TIMEOUT_MS = 3000;

  function showCursor() {
    document.documentElement.classList.remove('dplus-cursor-hidden');
  }

  function hideCursor() {
    if (settings.extensionEnabled && settings.hideCursorOnIdle && isPlaybackRoute()) {
      document.documentElement.classList.add('dplus-cursor-hidden');
    }
  }

  function onUserActivity() {
    showCursor();
    clearTimeout(idleTimer);

    if (settings.extensionEnabled && settings.hideCursorOnIdle && isPlaybackRoute()) {
      idleTimer = setTimeout(hideCursor, IDLE_TIMEOUT_MS);
    }
  }

  // Ouvintes de atividade do mouse e teclado
  window.addEventListener('mousemove', onUserActivity, { passive: true });
  window.addEventListener('pointermove', onUserActivity, { passive: true });
  window.addEventListener('mousedown', onUserActivity, { passive: true });
  window.addEventListener('keydown', onUserActivity, { passive: true });
  window.addEventListener('wheel', onUserActivity, { passive: true });

  // Restaura o cursor se sair de tela cheia ou mudar de rota
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) {
      showCursor();
      clearTimeout(idleTimer);
    }
  });

  window.addEventListener('popstate', () => {
    if (!isPlaybackRoute()) {
      showCursor();
      clearTimeout(idleTimer);
    }
  });

  // 5. Pular abertura/introdução e avançar automaticamente para o próximo vídeo
  let lastSkipIntroTime = 0;
  let lastNextEpisodeTime = 0;
  const SKIP_INTRO_COOLDOWN_MS = 1500;
  const NEXT_EPISODE_COOLDOWN_MS = 4000;

  const CONTROL_BAR_SELECTOR = [
    'main-app-controls-overlay',
    '.controls__wrapper',
    '.controls-container',
    '[data-testid="player-controls"]',
    '.bottom-controls',
    '.top-controls',
    '.experience-controls'
  ].join(', ');

  const CLOSE_BUTTON_SELECTOR = [
    '.end-card-header__close-container',
    '[data-testid*="close" i]',
    '[data-qa*="close" i]',
    '[class*="close-container" i]',
    '[class*="close-button" i]',
    '[class*="dismiss" i]'
  ].join(', ');

  function isInsideControlBar(el) {
    return !!closestAcrossShadow(el, CONTROL_BAR_SELECTOR);
  }

  function isCloseOrCancelButton(el) {
    if (!el) return true;
    if (closestAcrossShadow(el, CLOSE_BUTTON_SELECTOR)) return true;
    const text = normalizeText(el.textContent);
    const aria = normalizeText(el.getAttribute && el.getAttribute('aria-label'));
    const title = normalizeText(el.getAttribute && el.getAttribute('title'));
    const closePattern = /^(?:[x×✕✖]\s*)?(?:fechar|close|cerrar|fermer|schliessen|chiudi|cancelar|cancel|dismiss|voltar|back)\b/;
    return closePattern.test(text) || closePattern.test(aria) || closePattern.test(title);
  }

  function resolveClickableTarget(el) {
    if (!el) return null;
    if ((el.tagName || '').toUpperCase() === 'BUTTON') return el;
    if (el.shadowRoot) {
      const subRoots = getAllRoots(el.shadowRoot);
      const innerCandidates = queryAcrossRoots('button, [role="button"], [tabindex="0"]', subRoots);
      const innerBtn = innerCandidates.find((c) => !isCloseOrCancelButton(c) && isElementClickable(c));
      if (innerBtn) return innerBtn;
    }
    if (typeof el.querySelectorAll === 'function') {
      const childCandidates = el.querySelectorAll('button, [role="button"]');
      for (const child of childCandidates) {
        if (!isCloseOrCancelButton(child) && isElementClickable(child)) {
          return child;
        }
      }
    }
    return el;
  }

  function checkAndSkipIntro(existingRoots) {
    if (!isDisneyPlusDomain() || !settings.extensionEnabled || !isPlaybackRoute()) return false;
    if (!settings.autoSkipIntro && !settings.autoNextEpisode) return false;

    const now = Date.now();
    // Previne cliques repetidos em rajada dentro de 1.5s
    if (now - lastSkipIntroTime < SKIP_INTRO_COOLDOWN_MS) return false;

    const roots = existingRoots || getAllRoots(document);

    // 1. Web Component moderno do Disney+: <skip-overlay> -> #shadow-root -> <skip-button> -> #shadow-root -> <button>
    const skipOverlays = queryAcrossRoots('skip-overlay', roots);
    for (const overlay of skipOverlays) {
      if (overlay.hidden || overlay.hasAttribute('hidden')) continue;
      const overlayRoots = getAllRoots(overlay.shadowRoot || overlay);
      const candidates = queryAcrossRoots('button, [role="button"], [tabindex="0"]', overlayRoots);

      for (const btn of candidates) {
        if (!isElementClickable(btn) || isCloseOrCancelButton(btn)) continue;

        const label = normalizeText(
          [
            btn.textContent,
            btn.getAttribute('aria-label'),
            overlay.getAttribute('aria-label'),
            overlay.shadowRoot ? overlay.shadowRoot.textContent : ''
          ]
            .filter(Boolean)
            .join(' ')
        );

        const isCreditsSkip = /\b(creditos|credits|generique|abspann|titoli di coda)\b/.test(label);
        if (isCreditsSkip && !settings.autoNextEpisode) continue;
        if (!isCreditsSkip && !settings.autoSkipIntro) continue;

        lastSkipIntroTime = now;
        triggerPlayerClick(btn);
        console.log('[Disney+ Continuous Fullscreen] Abertura/Segmento pulado via skip-overlay:', label || 'skip-button');
        return true;
      }
    }

    if (!settings.autoSkipIntro) return false;

    // 2. Seletores diretos por data-qa, data-testid ou classes conhecidas no Disney+ (incluindo Shadow DOM)
    const selectors = [
      '[data-qa="skip-overlay.skipButton"]',
      '[data-testid="skip-button"]',
      'button[data-testid="player-skip-intro"]',
      'button[data-testid="player-skip-recap"]',
      'button[data-testid*="skip-intro" i]',
      'button[data-testid*="skip-recap" i]',
      'button[data-testid*="skipIntro" i]',
      'button[data-testid*="skipRecap" i]',
      '.skip__button',
      '.skip-intro-button',
      '.skip-intro',
      '.skip-recap',
      '.overlay_interstitials__promo_skip_button',
      '[aria-label*="pular abertura" i]',
      '[aria-label*="pular introdução" i]',
      '[aria-label*="pular introducao" i]',
      '[aria-label*="pular resumo" i]',
      '[aria-label*="pular recapitulação" i]',
      '[aria-label*="pular recapitulacao" i]',
      '[aria-label*="skip intro" i]',
      '[aria-label*="skip recap" i]'
    ];

    for (const selector of selectors) {
      const matches = queryAcrossRoots(selector, roots);
      for (const rawEl of matches) {
        const btn = resolveClickableTarget(rawEl);
        if (!btn || isInsideControlBar(btn) || isCloseOrCancelButton(btn) || !isElementClickable(btn)) {
          continue;
        }
        lastSkipIntroTime = now;
        triggerPlayerClick(btn);
        console.log('[Disney+ Continuous Fullscreen] Abertura/Introdução pulada via seletor:', selector);
        return true;
      }
    }

    // 3. Busca por texto nos botões do player (atravessando Shadow DOM)
    const candidateButtons = queryAcrossRoots('button, [role="button"]', roots);
    for (const btn of candidateButtons) {
      if (!isElementClickable(btn) || isInsideControlBar(btn) || isCloseOrCancelButton(btn)) continue;
      if (closestAcrossShadow(btn, 'end-card-overlay, up-next-lite-v1, pivot-tray-overlay')) continue;

      const text = normalizeText(btn.textContent);
      const aria = normalizeText(btn.getAttribute('aria-label'));
      if (text.length > 45 || aria.length > 60) continue;

      const combined = `${text} ${aria}`.trim();
      if (!combined) continue;

      // Evita controles de reprodução comuns ou de próximo episódio
      if (
        combined.includes('proximo') ||
        combined.includes('next episode') ||
        combined.includes('play') ||
        combined.includes('pause') ||
        combined.includes('episodio')
      ) {
        continue;
      }

      const isIntroOrRecap =
        combined.includes('pular abertura') ||
        combined.includes('pular introducao') ||
        combined.includes('pular intro') ||
        combined.includes('pular vinheta') ||
        combined.includes('pular resumo') ||
        combined.includes('pular recapitulacao') ||
        combined.includes('pular previa') ||
        combined.includes('saltar abertura') ||
        combined.includes('saltar introducao') ||
        combined.includes('saltar intro') ||
        combined.includes('saltar resumo') ||
        combined.includes('saltar recapitulacao') ||
        combined.includes('omitir intro') ||
        combined.includes('omitir apertura') ||
        combined.includes('omitir resumen') ||
        combined.includes('skip intro') ||
        combined.includes('skip opening') ||
        combined.includes('skip recap');

      if (isIntroOrRecap) {
        lastSkipIntroTime = now;
        triggerPlayerClick(btn);
        console.log('[Disney+ Continuous Fullscreen] Abertura/Introdução pulada via texto:', text || aria);
        return true;
      }
    }

    return false;
  }

  function isPlaybackEligibleForNextVideo(roots) {
    const video = getActiveVideo(roots);
    if (!video) return true;
    if (video.ended) return true;
    const duration = video.duration;
    const currentTime = video.currentTime;
    // Evita acionar overlay residual nos primeiros 15 segundos de um vídeo recém-iniciado
    if (Number.isFinite(currentTime) && currentTime < 15 && (!Number.isFinite(duration) || duration > 30)) {
      return false;
    }
    if (Number.isFinite(duration) && duration > 30 && Number.isFinite(currentTime)) {
      return currentTime / duration >= 0.5;
    }
    return true;
  }

  function checkAndSkipNextEpisode(existingRoots) {
    if (!isDisneyPlusDomain() || !settings.extensionEnabled || !settings.autoNextEpisode || !isPlaybackRoute()) {
      return false;
    }

    const now = Date.now();
    if (now - lastNextEpisodeTime < NEXT_EPISODE_COOLDOWN_MS) return false;

    const roots = existingRoots || getAllRoots(document);
    if (!isPlaybackEligibleForNextVideo(roots)) return false;

    // 1. Componente principal "A SEGUIR EM 5": <end-card-overlay> -> #shadow-root -> button.end-card-overlay__content-tile
    const endCards = queryAcrossRoots('end-card-overlay', roots);
    for (const host of endCards) {
      if (host.hidden || host.hasAttribute('hidden') || !isElementVisible(host, false)) continue;

      const subRoots = getAllRoots(host.shadowRoot || host);
      const primaryTiles = queryAcrossRoots(
        'button.end-card-overlay__content-tile, [data-qa="end-card-overlay.contentTile"], .end-card-overlay__content-tile',
        subRoots
      );
      const fallbackButtons =
        primaryTiles.length > 0
          ? []
          : queryAcrossRoots('button, [role="button"]', subRoots).filter((el) => !isCloseOrCancelButton(el));

      const candidates = primaryTiles.concat(fallbackButtons);
      const variant = (host.getAttribute('variant') || '').toUpperCase();
      const countdownNodes = queryAcrossRoots('.end-card-header__countdown-text, [class*="countdown" i]', subRoots);
      const countdownStr = normalizeText(countdownNodes.map((n) => n.textContent).join(' '));
      const hasProgressRing = queryAcrossRoots('.progress-ring__circle, [class*="progress-ring" i]', subRoots).length > 0;
      const cardText = normalizeText((host.shadowRoot || host).textContent || '');

      const isAutoNextCard =
        variant === 'EPISODIC' ||
        hasProgressRing ||
        /\d/.test(countdownStr) ||
        /\b(a seguir|up next|proximo|siguiente)\b/.test(countdownStr) ||
        /\b[ts]\d+\s*[:.-]?\s*e\d+\b/.test(cardText);

      if (!isAutoNextCard) continue;

      for (const candidate of candidates) {
        const btn = resolveClickableTarget(candidate);
        if (!btn || isCloseOrCancelButton(btn) || !isElementClickable(btn)) continue;

        lastNextEpisodeTime = now;
        triggerPlayerClick(btn);
        console.log('[Disney+ Continuous Fullscreen] Avançando imediatamente para o próximo vídeo (end-card-overlay).');
        return true;
      }
    }

    // 2. Variante <up-next-lite-v1>
    const upNextLiteHosts = queryAcrossRoots('up-next-lite-v1', roots);
    for (const host of upNextLiteHosts) {
      if (host.hidden || host.hasAttribute('hidden') || !isElementVisible(host, false)) continue;

      const subRoots = getAllRoots(host.shadowRoot || host);
      const candidates = queryAcrossRoots('.up-next-lite-v1-overlay__button, button, [role="button"]', subRoots);
      for (const candidate of candidates) {
        const btn = resolveClickableTarget(candidate);
        if (!btn || isCloseOrCancelButton(btn) || !isElementClickable(btn)) continue;

        lastNextEpisodeTime = now;
        triggerPlayerClick(btn);
        console.log('[Disney+ Continuous Fullscreen] Avançando imediatamente para o próximo vídeo (up-next-lite-v1).');
        return true;
      }
    }

    // 3. Variante <pivot-tray-overlay> (apenas quando em contagem regressiva ativa, nunca pausado no meio do episódio)
    const pivotTrays = queryAcrossRoots('pivot-tray-overlay', roots);
    for (const host of pivotTrays) {
      if (host.hidden || host.hasAttribute('hidden') || !isElementVisible(host, false)) continue;

      const video = getActiveVideo(roots);
      if (video && video.paused && !video.ended) continue;

      const subRoots = getAllRoots(host.shadowRoot || host);
      const countdownNodes = queryAcrossRoots('.countdown-text, [class*="countdown" i]', subRoots);
      const countdownStr = normalizeText(countdownNodes.map((n) => n.textContent).join(' '));
      const hasCountdown = /\d/.test(countdownStr) || Boolean(video && video.ended);
      if (!hasCountdown) continue;

      const trayText = normalizeText((host.shadowRoot || host).textContent || '');
      const hasEpisodeMeta =
        queryAcrossRoots('.episode-title', subRoots).length > 0 || /\b[ts]\d+\s*[:.-]?\s*e\d+\b/.test(trayText);
      if (!hasEpisodeMeta) continue;

      const tiles = queryAcrossRoots('.tile-container[role="button"], pivot-tray-tile button, pivot-tray-tile [role="button"]', subRoots);
      for (const candidate of tiles) {
        const btn = resolveClickableTarget(candidate);
        if (!btn || isCloseOrCancelButton(btn) || !isElementClickable(btn)) continue;

        lastNextEpisodeTime = now;
        triggerPlayerClick(btn);
        console.log('[Disney+ Continuous Fullscreen] Avançando imediatamente para o próximo vídeo (pivot-tray-overlay).');
        return true;
      }
    }

    // 4. Seletores clássicos / alternativos de "Próximo Episódio" (excluindo barra permanente de controles)
    const legacyNextSelectors = [
      'button[data-testid="up-next-play-button"]',
      '[data-testid="up-next-play-button"]',
      '[data-testid="player-ux-up-next-button"]',
      '[data-gv2elementkey="playNext"]',
      '.upnext__button',
      '[data-testid="up-next-overlay"] button',
      '.up-next-container button'
    ];

    for (const selector of legacyNextSelectors) {
      const matches = queryAcrossRoots(selector, roots);
      for (const rawEl of matches) {
        if (isInsideControlBar(rawEl) || isCloseOrCancelButton(rawEl)) continue;
        const btn = resolveClickableTarget(rawEl);
        if (!btn || isInsideControlBar(btn) || isCloseOrCancelButton(btn) || !isElementClickable(btn)) continue;

        lastNextEpisodeTime = now;
        triggerPlayerClick(btn);
        console.log('[Disney+ Continuous Fullscreen] Avançando imediatamente para o próximo vídeo via seletor:', selector);
        return true;
      }
    }

    return false;
  }

  // Intervalo rápido para verificação periódica no player (necessário para mutações internas do Shadow DOM)
  setInterval(() => {
    inspectPlayerState();
  }, 250);

  // 6. Amplificador de Áudio via Web Audio API
  let audioCtx = null;
  const videoAudioNodes = new WeakMap();

  function resumeAudioContext() {
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
  }

  function applyAudioBoostToAllVideos() {
    const videos = queryAcrossRoots('video');
    videos.forEach((video) => applyAudioBoost(video));
  }

  function applyAudioBoost(video) {
    if (!video) return;

    const gainPercent = Number(settings.audioBoostGain) || 100;
    const targetGain = (settings.extensionEnabled && settings.audioBoostEnabled) ? Math.max(1, gainPercent / 100) : 1;

    if (!videoAudioNodes.has(video)) {
      if (targetGain <= 1) return;

      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;

        if (!audioCtx) {
          audioCtx = new AudioCtx();
        }

        const source = audioCtx.createMediaElementSource(video);
        const gainNode = audioCtx.createGain();
        const compressor = audioCtx.createDynamicsCompressor();

        // Limitador apenas próximo ao teto (0 dB) para evitar clipping sem comprimir diálogos
        compressor.threshold.value = -2;
        compressor.knee.value = 6;
        compressor.ratio.value = 12;
        compressor.attack.value = 0.001;
        compressor.release.value = 0.1;

        source.connect(gainNode);
        gainNode.connect(compressor);
        compressor.connect(audioCtx.destination);

        videoAudioNodes.set(video, { source, gainNode, compressor });
        console.log('[Disney+ Continuous Fullscreen] Amplificador de áudio conectado ao vídeo. Ganho:', targetGain);
      } catch (err) {
        console.warn('[Disney+ Continuous Fullscreen] Não foi possível inicializar o amplificador de áudio:', err);
        return;
      }
    }

    const nodes = videoAudioNodes.get(video);
    if (nodes && audioCtx) {
      nodes.gainNode.gain.setTargetAtTime(targetGain, audioCtx.currentTime, 0.02);
      resumeAudioContext();
    }
  }

  // Captura eventos de play/playing em fase de captura para qualquer <video> na página (incluindo Shadow DOM)
  function extractVideoFromEvent(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
    const origin = path[0] || event.target;
    return origin && origin.tagName === 'VIDEO' ? origin : null;
  }

  document.addEventListener('play', (event) => {
    const video = extractVideoFromEvent(event);
    if (video) {
      resumeAudioContext();
      applyAudioBoost(video);
    }
  }, true);

  document.addEventListener('playing', (event) => {
    const video = extractVideoFromEvent(event);
    if (video) {
      resumeAudioContext();
      applyAudioBoost(video);
    }
  }, true);

  // Atualização instantânea vinda do popup sem depender da cota do storage.sync
  chrome.runtime.onMessage.addListener((message) => {
    if (message && message.type === 'DPLUS_SET_AUDIO_BOOST') {
      settings.audioBoostEnabled = Boolean(message.enabled);
      settings.audioBoostGain = Number(message.gain) || 100;
      applyAudioBoostToAllVideos();
    }
  });

  window.addEventListener('click', resumeAudioContext, { passive: true });
  window.addEventListener('keydown', resumeAudioContext, { passive: true });

})();
