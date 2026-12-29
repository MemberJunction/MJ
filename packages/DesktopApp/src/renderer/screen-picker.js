/**
 * Standalone screen-share picker document.
 * Builds the source list with DOM APIs only. Thumbnail URLs are re-checked as
 * data:image base64 before they are assigned to img.src. Share requires a button click.
 */
(function () {
  var DATA_IMAGE_PATTERN = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
  var SOURCE_ID_PATTERN = /^(screen|window):/i;

  var bridge = window.mjScreenPicker;
  var screensEl = document.getElementById('screens');
  var windowsEl = document.getElementById('windows');
  var audioRow = document.getElementById('audio-row');
  var audioBox = document.getElementById('share-audio');
  var controlBox = document.getElementById('allow-control');
  var shareBtn = document.getElementById('share-btn');
  var cancelBtn = document.getElementById('cancel-btn');

  if (!bridge || !screensEl || !windowsEl || !audioRow || !shareBtn || !cancelBtn) {
    return;
  }

  var activeRequestId = '';
  var selectedSourceId = '';
  var settled = false;

  function sanitizeImageUrl(value) {
    if (typeof value !== 'string') {
      return '';
    }
    var trimmed = value.trim();
    return DATA_IMAGE_PATTERN.test(trimmed) ? trimmed : '';
  }

  function clearChildren(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function markSelected(sourceId) {
    var cards = document.querySelectorAll('.source-card');
    for (var i = 0; i < cards.length; i += 1) {
      var card = cards[i];
      var matches = card.getAttribute('data-source-id') === sourceId;
      card.setAttribute('aria-selected', matches ? 'true' : 'false');
    }
  }

  function renderGroup(container, sources, emptyLabel) {
    clearChildren(container);
    if (sources.length === 0) {
      var empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = emptyLabel;
      container.appendChild(empty);
      return;
    }
    for (var i = 0; i < sources.length; i += 1) {
      var source = sources[i];
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'source-card';
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', 'false');
      button.setAttribute('data-source-id', source.Id);

      var imageUrl = sanitizeImageUrl(source.ThumbnailDataUrl);
      if (imageUrl) {
        var image = document.createElement('img');
        image.alt = typeof source.Name === 'string' ? source.Name : '';
        image.src = imageUrl;
        button.appendChild(image);
      }

      var label = document.createElement('span');
      label.className = 'source-name';
      label.textContent = typeof source.Name === 'string' ? source.Name : source.Id;
      button.appendChild(label);

      button.addEventListener('click', function (event) {
        var target = event.currentTarget;
        var nextId = target && target.getAttribute('data-source-id');
        if (typeof nextId !== 'string' || !SOURCE_ID_PATTERN.test(nextId)) {
          return;
        }
        selectedSourceId = nextId;
        markSelected(nextId);
        shareBtn.disabled = false;
      });
      container.appendChild(button);
    }
  }

  function readSources(payload) {
    var raw = payload && Array.isArray(payload.Sources) ? payload.Sources : [];
    var screens = [];
    var windows = [];
    for (var i = 0; i < raw.length; i += 1) {
      var source = raw[i];
      if (!source || typeof source !== 'object' || typeof source.Id !== 'string') {
        continue;
      }
      if (!SOURCE_ID_PATTERN.test(source.Id)) {
        continue;
      }
      if (source.Kind === 'screen') {
        screens.push(source);
      } else if (source.Kind === 'window') {
        windows.push(source);
      }
    }
    return { screens: screens, windows: windows };
  }

  function cancelActive() {
    if (settled || !activeRequestId) {
      return;
    }
    settled = true;
    shareBtn.disabled = true;
    bridge.Cancel(activeRequestId);
  }

  shareBtn.addEventListener('click', function () {
    if (settled || !activeRequestId || !SOURCE_ID_PATTERN.test(selectedSourceId)) {
      return;
    }
    settled = true;
    shareBtn.disabled = true;
    var includeAudio = !audioRow.hidden && audioBox instanceof HTMLInputElement && audioBox.checked === true;
    var allowControl = controlBox instanceof HTMLInputElement && controlBox.checked === true;
    bridge.Share(activeRequestId, selectedSourceId, includeAudio, allowControl);
  });

  cancelBtn.addEventListener('click', cancelActive);

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelActive();
    }
  });

  bridge.OnDisplayPickerRequested(function (payload) {
    settled = false;
    selectedSourceId = '';
    shareBtn.disabled = true;
    activeRequestId = payload && typeof payload.RequestId === 'string' ? payload.RequestId : '';
    var audioRequested = payload && payload.AudioRequested === true;
    audioRow.hidden = !audioRequested;
    if (audioBox instanceof HTMLInputElement) {
      audioBox.checked = false;
    }
    if (controlBox instanceof HTMLInputElement) {
      controlBox.checked = false;
    }
    var groups = readSources(payload);
    renderGroup(screensEl, groups.screens, 'No screens available');
    renderGroup(windowsEl, groups.windows, 'No windows available');
  });

  bridge.OnDisplayPickerDismissed(function () {
    settled = true;
    shareBtn.disabled = true;
  });
}());
