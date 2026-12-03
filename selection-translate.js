(function () {
  'use strict';

  const mark = 'data-wa-selection';
  const excluded = 'header, footer, form, input, select, textarea, button, [role="dialog"], [role="textbox"], ' +
    '[contenteditable]:not([contenteditable="false"]), [data-wa-combined], [data-wa-selection], .wac-voice';
  const maximumLength = 6000;
  const maximumGoogleUrlLength = 4000;
  const googleHome = 'https://translate.google.com/?sl=auto&tl=zh-CN&op=translate';
  const providerNames = { youdao: '有道翻译', google: 'Google 翻译' };
  const providerCopyLabels = { youdao: '复制有道译文', google: '复制 Google 译文' };

  let ui = null;
  let state = null;
  let dismissed = null;
  let enabled = false;
  let settingChanged = false;
  let selecting = false;
  let selectionFrame = 0;
  let geometryFrame = 0;
  const messageObserver = new MutationObserver(scheduleGeometry);

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function identify(node, value) { node.setAttribute(mark, value); return node; }

  function button(text, action, className) {
    const node = element('button', text, className);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  }

  function parentElement(node) { return node && (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement); }

  function normalText(text) { return text.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').trim(); }

  function sameSelection(first, second) {
    return !!first && !!second && first.root === second.root && first.start === second.start && first.end === second.end &&
      first.startOffset === second.startOffset && first.endOffset === second.endOffset && first.text === second.text;
  }

  function readSelection() {
    const root = document.getElementById('main');
    const selection = window.getSelection();
    if (!root || !selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
    const range = selection.getRangeAt(0);
    const start = range.startContainer;
    const end = range.endContainer;
    if (!root.contains(start) || !root.contains(end) || parentElement(start)?.closest(excluded) || parentElement(end)?.closest(excluded)) return null;
    const ancestor = parentElement(range.commonAncestorContainer);
    if (!ancestor || Array.from(ancestor.querySelectorAll(excluded)).some(node => range.intersectsNode(node))) return null;
    const text = normalText(selection.toString());
    if (!/\p{L}/u.test(text)) return null;
    return { root, start, end, startOffset: range.startOffset, endOffset: range.endOffset,
      text, rangeText: normalText(range.toString()), range: range.cloneRange() };
  }

  function currentAnchor(pick) {
    if (pick.messageNode) {
      if (!pick.messageNode.isConnected || pick.root !== document.getElementById('main') ||
          !pick.root.contains(pick.messageNode) || parentElement(pick.messageNode)?.closest(excluded)) return false;
      try { return pick.isCurrent() === true; }
      catch (_) { return false; }
    }
    const range = pick.range;
    return pick.root.isConnected && pick.root === document.getElementById('main') && pick.start.isConnected && pick.end.isConnected &&
      range.startContainer === pick.start && range.endContainer === pick.end && range.startOffset === pick.startOffset &&
      range.endOffset === pick.endOffset && normalText(range.toString()) === pick.rangeText;
  }

  function selectionStillIntended(pick) {
    if (pick.messageNode) return true;
    const selected = readSelection();
    if (selected) return sameSelection(selected, pick);
    return !!(ui?.root.contains(document.activeElement) || ui?.root.contains(window.getSelection()?.anchorNode));
  }

  function googleLink(text) {
    if (text.length >= maximumGoogleUrlLength) return '';
    const url = new URL(googleHome);
    url.searchParams.set('text', text);
    return url.href.length <= maximumGoogleUrlLength ? url.href : '';
  }

  function providerResults(response) {
    if (!Array.isArray(response?.variants)) return [];
    const results = new Map();
    for (const variant of response.variants) {
      const provider = variant?.provider;
      if (!Object.hasOwn(providerNames, provider)) continue;
      const text = response.ok && typeof variant.text === 'string' ? variant.text.trim() : '';
      const error = typeof variant.error === 'string' ? variant.error.trim() : '';
      if (text) results.set(provider, { provider, text });
      else if (error && !results.has(provider)) results.set(provider, { provider, error, unavailable: variant.unavailable === true });
    }
    const primary = response.ok && typeof response.text === 'string' ? response.text.trim() : '';
    if (primary && Object.hasOwn(providerNames, response.provider) && !results.get(response.provider)?.text) {
      results.set(response.provider, { provider: response.provider, text: primary });
    }
    if (primary && !Array.from(results.values()).some(variant => variant.text)) return [];
    return Object.keys(providerNames).map(provider => results.get(provider)).filter(Boolean);
  }

  function renderProviders(container, variants, primary) {
    const cards = [];
    for (const variant of variants) {
      const label = providerNames[variant.provider];
      const card = element('section', '', 'wac-selection-provider');
      card.setAttribute('data-wa-provider', variant.provider);
      card.setAttribute('aria-label', label);
      const header = element('div', '', 'wac-selection-provider-header');
      header.append(element('strong', label));
      card.append(header);
      if (variant.text) {
        const copy = button(providerCopyLabels[variant.provider], event => {
          if (event.isTrusted) copyText(false, variant);
        });
        header.append(copy);
        const kind = variant === primary ? 'result' : 'provider-result';
        const text = identify(element('div', variant.text, 'wac-selection-result'), kind);
        text.lang = 'zh-CN';
        card.append(text);
      } else {
        card.append(identify(element('p', variant.error, 'wac-selection-provider-error'), 'provider-error'));
      }
      cards.push(card);
    }
    container.replaceChildren(...cards);
    container.hidden = !cards.length;
  }

  function ensureUi() {
    if (ui?.root.isConnected) return ui;
    const root = identify(element('div', '', 'wac-selection'), 'popover');
    root.hidden = true;
    root.setAttribute('aria-label', '选中文字翻译');
    const offer = button('译成中文', event => { if (event.isTrusted) translate(event.detail === 0); }, 'wac-selection-offer');
    offer.setAttribute('aria-keyshortcuts', 'Alt+Shift+Y');
    offer.title = '译成中文（Alt+Shift+Y）';

    const card = element('section', '', 'wac-selection-card');
    card.hidden = true;
    const header = element('div', '', 'wac-selection-header');
    const close = button('×', () => clear(true), 'wac-selection-close');
    close.setAttribute('aria-label', '关闭选中文字翻译');
    header.append(element('strong', '简体中文'), close);
    const status = identify(element('p', '', 'wac-selection-status'), 'status');
    status.setAttribute('role', 'status');
    const result = identify(element('div', '', 'wac-selection-result'), 'result');
    result.lang = 'zh-CN';
    result.hidden = true;
    const providers = identify(element('div', '', 'wac-selection-providers'), 'providers');
    providers.hidden = true;
    const actions = element('div', '', 'wac-selection-actions');
    const copy = button('复制译文', event => { if (event.isTrusted) copyText(false); });
    const copyOriginal = button('复制原文', event => { if (event.isTrusted) copyText(true); });
    const retry = button('重试', event => { if (event.isTrusted) translate(event.detail === 0); });
    const google = element('a', '在 Google 翻译打开');
    google.href = googleHome;
    google.target = '_blank';
    google.rel = 'noopener noreferrer';
    google.addEventListener('click', event => {
      event.preventDefault();
      if (!event.isTrusted || !enabled || !state || state.stage !== 'error' ||
          !currentAnchor(state.pick) || !selectionStillIntended(state.pick)) return;
      window.open(googleLink(state.pick.text) || googleHome, '_blank', 'noopener,noreferrer');
    });
    actions.append(copy, retry, copyOriginal, google);
    card.append(header, status, result, providers, actions);
    root.append(offer, card);

    // Clicking a control must not replace the original native text selection.
    root.addEventListener('pointerdown', event => {
      if (event.button === 0 && parentElement(event.target)?.closest('button, a')) event.preventDefault();
    });
    document.body.append(root);
    ui = { root, offer, card, close, status, result, providers, copy, retry, copyOriginal, google };
    return ui;
  }

  function updateUi(focusClose) {
    const controls = ensureUi();
    const stage = state.stage;
    const variants = state.variants || [];
    const primary = variants.find(variant => variant.text && variant.provider === state.provider) ||
      variants.find(variant => variant.text);
    const useSingleResult = stage === 'done' && !primary;
    const canRetry = stage === 'error' || (stage === 'done' && variants.some(variant => variant.error && !variant.unavailable));
    controls.offer.hidden = stage !== 'offer';
    controls.card.hidden = stage === 'offer';
    controls.result.hidden = !useSingleResult;
    controls.copy.hidden = !useSingleResult;
    controls.retry.hidden = !canRetry || state.pick.text.length > maximumLength;
    controls.google.hidden = stage !== 'error';
    controls.copyOriginal.hidden = stage !== 'error' || !!googleLink(state.pick.text);
    controls.status.textContent = stage === 'pending'
      ? primary ? '正在重试未成功的翻译…' : '正在翻译…' : state.error || '';
    if (primary) controls.result.removeAttribute(mark);
    else identify(controls.result, 'result');
    controls.result.textContent = useSingleResult ? state.result : '';
    renderProviders(controls.providers, variants, primary);
    position();
    if (focusClose && !controls.root.hidden && stage !== 'offer') controls.close.focus({ preventScroll: true });
  }

  function visibleSelection(pick) {
    const viewport = window.visualViewport;
    const view = { left: viewport?.offsetLeft || 0, top: viewport?.offsetTop || 0,
      right: (viewport?.offsetLeft || 0) + (viewport?.width || innerWidth),
      bottom: (viewport?.offsetTop || 0) + (viewport?.height || innerHeight) };
    const bounds = { ...view };
    for (let node = parentElement(pick.range.commonAncestorContainer); node && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.contentVisibility === 'hidden') return null;
      if (style.display === 'contents') continue;
      const clipX = /^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowX);
      const clipY = /^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowY);
      if (!clipX && !clipY) continue;
      const rect = node.getBoundingClientRect();
      if (clipX) { bounds.left = Math.max(bounds.left, rect.left); bounds.right = Math.min(bounds.right, rect.right); }
      if (clipY) { bounds.top = Math.max(bounds.top, rect.top); bounds.bottom = Math.min(bounds.bottom, rect.bottom); }
    }
    const rects = Array.from(pick.range.getClientRects(), rect => ({ left: Math.max(bounds.left, rect.left),
      right: Math.min(bounds.right, rect.right), top: Math.max(bounds.top, rect.top), bottom: Math.min(bounds.bottom, rect.bottom) }))
      .filter(rect => rect.right > rect.left && rect.bottom > rect.top).sort((first, second) => first.top - second.top || first.left - second.left);
    if (!rects.length) return null;
    return { view, first: rects[0], bottom: rects.reduce((bottom, rect) => Math.max(bottom, rect.bottom), view.top) };
  }

  function position() {
    if (!state || !ui) return;
    if (!currentAnchor(state.pick)) { clear(false); return; }
    if (state.pick.messageNode) state.pick.range.selectNodeContents(state.pick.messageNode);
    const geometry = visibleSelection(state.pick);
    ui.root.hidden = !geometry;
    if (!geometry) return;
    const { view, first, bottom } = geometry;
    const padding = 8;
    ui.root.style.maxWidth = Math.max(0, view.right - view.left - 2 * padding) + 'px';
    ui.root.style.maxHeight = Math.max(0, view.bottom - view.top - 2 * padding) + 'px';
    const { width, height } = ui.root.getBoundingClientRect();
    const centered = (first.left + first.right - width) / 2;
    const left = Math.max(view.left + padding, Math.min(view.right - width - padding, centered));
    const above = first.top - height - padding;
    const below = bottom + padding;
    const top = above >= view.top + padding ? above : below + height <= view.bottom - padding ? below
      : Math.max(view.top + padding, Math.min(view.bottom - height - padding, first.top - padding));
    ui.root.style.left = Math.round(left) + 'px';
    ui.root.style.top = Math.round(top) + 'px';
  }

  function clear(remember) {
    if (remember && state) dismissed = state.pick.messageNode ? readSelection() : state.pick;
    state = null;
    messageObserver.disconnect();
    if (ui) {
      ui.root.hidden = true;
      ui.result.textContent = '';
      ui.providers.replaceChildren();
      ui.providers.hidden = true;
      ui.status.textContent = '';
    }
  }

  function refreshSelection() {
    selectionFrame = 0;
    if (!enabled || document.hidden || selecting) return;
    if (state?.pick.messageNode) { position(); return; }
    const selection = window.getSelection();
    if (state && ui && ui.root.contains(selection?.anchorNode)) return;
    const pick = readSelection();
    if (!pick) {
      if (!(state && ui && ui.root.contains(document.activeElement) && currentAnchor(state.pick))) clear(false);
      return;
    }
    if (sameSelection(pick, dismissed)) return;
    if (sameSelection(pick, state?.pick)) { position(); return; }
    dismissed = null;
    state = { pick, stage: 'offer', result: '', error: '' };
    updateUi(false);
  }

  function scheduleSelection() {
    if (enabled && !selectionFrame) selectionFrame = window.requestAnimationFrame(refreshSelection);
  }

  function scheduleGeometry() {
    if (!enabled || !state || geometryFrame) return;
    geometryFrame = window.requestAnimationFrame(() => { geometryFrame = 0; position(); });
  }

  function openMessage({ root, node, text, isCurrent, keyboard } = {}) {
    if (!enabled || document.hidden || !root || root !== document.getElementById('main') || !node || !root.contains(node) ||
        typeof text !== 'string' || typeof isCurrent !== 'function') return false;
    const source = normalText(text);
    if (!/\p{L}/u.test(source)) return false;
    const pick = { root, messageNode: node, text: source, isCurrent, range: document.createRange() };
    if (!currentAnchor(pick)) return false;
    pick.range.selectNodeContents(node);
    clear(false);
    state = { pick, stage: 'offer', result: '', error: '' };
    messageObserver.observe(root, { childList: true, characterData: true, attributes: true, subtree: true,
      attributeFilter: ['data-id', 'data-testid', 'aria-selected', 'title', 'class', 'style', 'hidden'] });
    for (let ancestor = root.parentElement; ancestor; ancestor = ancestor.parentElement)
      messageObserver.observe(ancestor, { childList: true });
    translate(keyboard === true);
    return true;
  }

  function failure(current, message, focusClose) {
    if (current.variants?.some(variant => variant.text)) {
      current.stage = 'done';
      current.error = message;
      updateUi(focusClose);
      return;
    }
    current.stage = 'error';
    const guidance = googleLink(current.pick.text) ? '' : ' 文字较长，可先复制原文，再打开 Google 翻译粘贴。';
    current.error = message + guidance;
    updateUi(focusClose);
  }

  function translate(focusClose) {
    const retryPartial = state?.stage === 'done' && state.variants?.some(variant => variant.error && !variant.unavailable);
    if (!enabled || !state || (state.stage !== 'offer' && state.stage !== 'error' && !retryPartial) ||
        !currentAnchor(state.pick) || !selectionStillIntended(state.pick)) return;
    const current = state;
    if (current.pick.text.length > maximumLength) {
      const message = current.pick.messageNode ? '该条消息过长，可选中一段后再翻译。' : '选中文字过长，请分段翻译。';
      failure(current, message, focusClose);
      return;
    }
    current.stage = 'pending';
    current.error = '';
    if (!retryPartial) current.variants = [];
    updateUi(focusClose);
    chrome.runtime.sendMessage({ kind: 'translate', text: current.pick.text, source: 'auto', target: 'zh-CN' }, response => {
      const disconnected = !!chrome.runtime.lastError;
      if (!enabled || state !== current) return;
      if (!currentAnchor(current.pick)) { clear(false); return; }
      if (!selectionStillIntended(current.pick)) { clear(false); return; }
      if (disconnected) { failure(current, '扩展连接已断开。', false); return; }
      const variants = providerResults(response);
      const result = typeof response?.text === 'string' && response.text.trim() ||
        variants.find(variant => variant.text)?.text;
      if (!response?.ok || !result) {
        if (!retryPartial) current.variants = variants;
        failure(current, response?.error || '暂未取得译文，请稍后重试。', false);
        return;
      }
      current.stage = 'done';
      current.variants = variants;
      current.result = result;
      current.provider = response.provider;
      updateUi(false);
    });
  }

  async function copyText(original, variant) {
    if (!enabled || !state || !currentAnchor(state.pick)) return;
    const current = state;
    if (variant && !current.variants?.includes(variant)) return;
    const text = original ? current.pick.text : variant?.text || current.result;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      if (state === current) {
        ui.status.textContent = original ? '原文已复制。' : variant
          ? `${providerNames[variant.provider]}的译文已复制。` : '译文已复制。';
        position();
      }
    } catch (_) {
      if (state === current) {
        ui.status.textContent = '无法访问剪贴板，请选中文字后手动复制。';
        position();
      }
    }
  }

  document.addEventListener('selectionchange', scheduleSelection);
  document.addEventListener('pointerdown', event => {
    if (!enabled || ui?.root.contains(event.target)) return;
    selecting = event.button === 0;
    dismissed = null;
    clear(false);
  }, true);
  function pointerDone() {
    if (!selecting) return;
    selecting = false;
    scheduleSelection();
  }
  window.addEventListener('pointerup', pointerDone, true);
  window.addEventListener('pointercancel', pointerDone, true);
  document.addEventListener('keydown', event => {
    if (!enabled || !state || !event.isTrusted || event.defaultPrevented || event.isComposing) return;
    if (event.key === 'Escape' && !ui?.root.hidden) {
      event.preventDefault();
      event.stopPropagation();
      clear(true);
      return;
    }
    if (event.key.toLowerCase() === 'y' && event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey &&
        state.stage === 'offer' && !ui?.root.hidden && sameSelection(readSelection(), state.pick)) {
      event.preventDefault();
      translate(true);
    }
  }, true);
  document.addEventListener('scroll', scheduleGeometry, { capture: true, passive: true });
  window.addEventListener('resize', scheduleGeometry);
  window.visualViewport?.addEventListener('scroll', scheduleGeometry);
  window.visualViewport?.addEventListener('resize', scheduleGeometry);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { selecting = false; clear(true); }
  });

  function setEnabled(value) {
    enabled = value === true;
    if (enabled) scheduleSelection();
    else { selecting = false; dismissed = null; clear(false); }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.enabled) return;
    settingChanged = true;
    setEnabled(changes.enabled.newValue);
  });
  chrome.storage.local.get({ enabled: false }, settings => {
    if (!settingChanged && !chrome.runtime.lastError) setEnabled(settings.enabled);
  });
  globalThis.WaMessageTranslation = Object.freeze({ open: openMessage });
}());
