/**
 * Disney+ Continuous Fullscreen - Popup Script
 * Salva e restaura as preferências do usuário no chrome.storage
 */
document.addEventListener('DOMContentLoaded', () => {
  const defaults = {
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

  const masterToggle = document.getElementById('extensionEnabled');
  const masterCard = document.getElementById('masterCard');
  const masterDesc = document.getElementById('masterDesc');
  const headerSubtitle = document.getElementById('headerSubtitle');
  const optionsContainer = document.getElementById('optionsContainer');
  const statusIndicator = document.getElementById('statusIndicator');
  const statusText = document.getElementById('statusText');
  const btnDisableAll = document.getElementById('btnDisableAll');
  const btnEnableAll = document.getElementById('btnEnableAll');

  const featureInputs = {
    continuousFullscreen: document.getElementById('continuousFullscreen'),
    enableKeyF: document.getElementById('enableKeyF'),
    enableDblClick: document.getElementById('enableDblClick'),
    hideCursorOnIdle: document.getElementById('hideCursorOnIdle'),
    autoSkipIntro: document.getElementById('autoSkipIntro'),
    autoNextEpisode: document.getElementById('autoNextEpisode'),
    audioBoostEnabled: document.getElementById('audioBoostEnabled')
  };

  const audioBoostGain = document.getElementById('audioBoostGain');
  const audioBoostValue = document.getElementById('audioBoostValue');
  const audioBoostControl = document.getElementById('audioBoostControl');

  function updateAudioUI(enabled, gain) {
    if (audioBoostValue) {
      audioBoostValue.textContent = `${gain}%`;
    }
    if (audioBoostControl) {
      const isMasterEnabled = masterToggle ? masterToggle.checked : true;
      audioBoostControl.classList.toggle('disabled', !enabled || !isMasterEnabled);
    }
    if (audioBoostGain) {
      const isMasterEnabled = masterToggle ? masterToggle.checked : true;
      audioBoostGain.disabled = !isMasterEnabled;
    }
  }

  function notifyActiveTabAudio(enabled, gain) {
    if (!chrome.tabs || !chrome.tabs.query) return;
    const isMasterEnabled = masterToggle ? masterToggle.checked : true;
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs && tabs[0] && tabs[0].id !== undefined) {
        chrome.tabs.sendMessage(tabs[0].id, {
          type: 'DPLUS_SET_AUDIO_BOOST',
          enabled: Boolean(enabled && isMasterEnabled),
          gain: Number(gain)
        }).catch(() => {
          // Ignora se a aba ativa não for do Disney+
        });
      }
    });
  }

  function updateUI() {
    const isMasterEnabled = masterToggle ? masterToggle.checked : true;

    if (isMasterEnabled) {
      if (masterCard) masterCard.classList.remove('is-off');
      if (masterDesc) masterDesc.textContent = 'Desative para pausar todas as funções';
      if (headerSubtitle) {
        headerSubtitle.textContent = 'Modo Contínuo Ativo';
        headerSubtitle.classList.remove('is-disabled');
      }
      if (optionsContainer) optionsContainer.classList.remove('is-disabled');

      for (const input of Object.values(featureInputs)) {
        if (input) input.disabled = false;
      }

      // Conta quantas opções estão ativas
      let activeCount = 0;
      const totalCount = Object.keys(featureInputs).length;
      for (const input of Object.values(featureInputs)) {
        if (input && input.checked) activeCount++;
      }

      if (activeCount === 0) {
        if (statusIndicator) statusIndicator.className = 'status-indicator status-off';
        if (statusText) statusText.textContent = 'Todas as configurações desativadas';
      } else if (activeCount === totalCount) {
        if (statusIndicator) statusIndicator.className = 'status-indicator';
        if (statusText) statusText.textContent = 'Pronto para maratonar séries';
      } else {
        if (statusIndicator) statusIndicator.className = 'status-indicator status-partial';
        if (statusText) statusText.textContent = `${activeCount} de ${totalCount} recursos ativos`;
      }
    } else {
      if (masterCard) masterCard.classList.add('is-off');
      if (masterDesc) masterDesc.textContent = 'Todas as funções estão desativadas';
      if (headerSubtitle) {
        headerSubtitle.textContent = 'Extensão Pausada';
        headerSubtitle.classList.add('is-disabled');
      }
      if (optionsContainer) optionsContainer.classList.add('is-disabled');

      for (const input of Object.values(featureInputs)) {
        if (input) input.disabled = true;
      }

      if (statusIndicator) statusIndicator.className = 'status-indicator status-off';
      if (statusText) statusText.textContent = 'Extensão totalmente desativada';
    }

    if (audioBoostGain) {
      updateAudioUI(featureInputs.audioBoostEnabled?.checked, audioBoostGain.value);
    }
  }

  // Carrega opções salvas
  chrome.storage.sync.get(defaults, (items) => {
    const currentSettings = Object.assign({}, defaults, items);

    if (masterToggle) {
      masterToggle.checked = currentSettings.extensionEnabled !== false;
    }

    for (const [key, element] of Object.entries(featureInputs)) {
      if (element) {
        element.checked = currentSettings[key] !== false;
      }
    }

    const gain = currentSettings.audioBoostGain !== undefined ? currentSettings.audioBoostGain : defaults.audioBoostGain;
    if (audioBoostGain) {
      audioBoostGain.value = gain;
    }

    updateUI();
  });

  // Alteração do interruptor geral (Master Switch)
  if (masterToggle) {
    masterToggle.addEventListener('change', () => {
      chrome.storage.sync.set({ extensionEnabled: masterToggle.checked }, () => {
        updateUI();
        if (audioBoostGain) {
          notifyActiveTabAudio(featureInputs.audioBoostEnabled?.checked, audioBoostGain.value);
        }
      });
    });
  }

  // Registra alteração para cada checkbox individual
  for (const [key, element] of Object.entries(featureInputs)) {
    if (element) {
      element.addEventListener('change', () => {
        const update = {};
        update[key] = element.checked;
        chrome.storage.sync.set(update, () => {
          updateUI();
        });
        if (key === 'audioBoostEnabled' && audioBoostGain) {
          updateAudioUI(element.checked, audioBoostGain.value);
          notifyActiveTabAudio(element.checked, audioBoostGain.value);
        }
      });
    }
  }

  // Registra alteração do slider de amplificação de áudio
  if (audioBoostGain) {
    audioBoostGain.addEventListener('input', () => {
      const gain = Number(audioBoostGain.value);
      updateAudioUI(featureInputs.audioBoostEnabled?.checked, gain);
      notifyActiveTabAudio(featureInputs.audioBoostEnabled?.checked, gain);
    });

    audioBoostGain.addEventListener('change', () => {
      const gain = Number(audioBoostGain.value);
      chrome.storage.sync.set({ audioBoostGain: gain });
      notifyActiveTabAudio(featureInputs.audioBoostEnabled?.checked, gain);
    });
  }

  // Botão Desativar Todas as Configurações
  if (btnDisableAll) {
    btnDisableAll.addEventListener('click', () => {
      const update = {
        continuousFullscreen: false,
        enableKeyF: false,
        enableDblClick: false,
        hideCursorOnIdle: false,
        autoSkipIntro: false,
        autoNextEpisode: false,
        audioBoostEnabled: false
      };
      for (const element of Object.values(featureInputs)) {
        if (element) element.checked = false;
      }
      chrome.storage.sync.set(update, () => {
        updateUI();
        if (audioBoostGain) {
          notifyActiveTabAudio(false, audioBoostGain.value);
        }
      });
    });
  }

  // Botão Ativar Todas as Configurações
  if (btnEnableAll) {
    btnEnableAll.addEventListener('click', () => {
      const update = {
        extensionEnabled: true,
        continuousFullscreen: true,
        enableKeyF: true,
        enableDblClick: true,
        hideCursorOnIdle: true,
        autoSkipIntro: true,
        autoNextEpisode: true,
        audioBoostEnabled: true
      };
      if (masterToggle) masterToggle.checked = true;
      for (const element of Object.values(featureInputs)) {
        if (element) element.checked = true;
      }
      chrome.storage.sync.set(update, () => {
        updateUI();
        if (audioBoostGain) {
          notifyActiveTabAudio(true, audioBoostGain.value);
        }
      });
    });
  }
});
