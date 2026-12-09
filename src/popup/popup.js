/**
 * Disney+ Continuous Fullscreen - Popup Script
 * Salva e restaura as preferências do usuário no chrome.storage
 */
document.addEventListener('DOMContentLoaded', () => {
  const defaults = {
    continuousFullscreen: true,
    enableKeyF: true,
    enableDblClick: true,
    hideCursorOnIdle: true,
    autoSkipIntro: true,
    audioBoostEnabled: true,
    audioBoostGain: 200
  };

  const inputs = {
    continuousFullscreen: document.getElementById('continuousFullscreen'),
    enableKeyF: document.getElementById('enableKeyF'),
    enableDblClick: document.getElementById('enableDblClick'),
    hideCursorOnIdle: document.getElementById('hideCursorOnIdle'),
    autoSkipIntro: document.getElementById('autoSkipIntro'),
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
      audioBoostControl.classList.toggle('disabled', !enabled);
    }
  }

  // Carrega opções salvas
  chrome.storage.sync.get(defaults, (items) => {
    for (const [key, element] of Object.entries(inputs)) {
      if (element) {
        element.checked = items[key] !== undefined ? items[key] : defaults[key];
      }
    }
    const gain = items.audioBoostGain !== undefined ? items.audioBoostGain : defaults.audioBoostGain;
    if (audioBoostGain) {
      audioBoostGain.value = gain;
    }
    updateAudioUI(inputs.audioBoostEnabled?.checked, gain);
  });

  function notifyActiveTabAudio(enabled, gain) {
    if (!chrome.tabs || !chrome.tabs.query) return;
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs && tabs[0] && tabs[0].id !== undefined) {
        chrome.tabs.sendMessage(tabs[0].id, {
          type: 'DPLUS_SET_AUDIO_BOOST',
          enabled: Boolean(enabled),
          gain: Number(gain)
        }).catch(() => {
          // Ignora se a aba ativa não for do Disney+
        });
      }
    });
  }

  // Registra alteração para cada checkbox
  for (const [key, element] of Object.entries(inputs)) {
    if (element) {
      element.addEventListener('change', () => {
        const update = {};
        update[key] = element.checked;
        chrome.storage.sync.set(update);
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
      updateAudioUI(inputs.audioBoostEnabled?.checked, gain);
      notifyActiveTabAudio(inputs.audioBoostEnabled?.checked, gain);
    });

    audioBoostGain.addEventListener('change', () => {
      const gain = Number(audioBoostGain.value);
      chrome.storage.sync.set({ audioBoostGain: gain });
      notifyActiveTabAudio(inputs.audioBoostEnabled?.checked, gain);
    });
  }
});
