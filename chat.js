(function () {
  'use strict';

  const extensionMark = 'data-wa-combined';
  const maximumTextLength = 6000;
  const directionSelector = '.message-in, .message-out, [data-testid="incoming-message"], [data-testid="outgoing-message"]';
  const rowSelector = directionSelector + ', [data-testid="msg-container"], div[data-id^="false_"], div[data-id^="true_"]';
  const sourceSelector = '.selectable-text.copyable-text, .selectable-text, [data-testid="selectable-text"]';
  const replyLanguages = ['en', 'fr', 'pt', 'ar', 'ru', 'es', 'sw', 'hi', 'tr', 'id', 'de', 'ja', 'ko'];
  const languageNames = new Intl.DisplayNames(['zh-CN'], { type: 'language' });
  const cache = new Map();
  let enabled = false;
  let active = null;
  let observer = null;
  let scheduled = 0;
  let poll = 0;
  let inProgress = 0;
  let settingUpdates = 0;

  function element(tag, text, className) {
    const result = document.createElement(tag);
    if (text) result.textContent = text;
    if (className) result.className = className;
    return result;
  }

  function own(node, name) {
    node.setAttribute(extensionMark, name);
    return node;
  }

  function displayLanguage(code) {
    try { return languageNames.of(code) || code; }
    catch (_) { return code; }
  }

  function getRow(node) {
    return node.closest(directionSelector) || node.querySelector(directionSelector) || node.closest('[data-id]') || node;
  }

  function messageIdentity(row) {
    const identityNode = row.closest('[data-id]');
    const raw = identityNode && identityNode.getAttribute('data-id');
    const match = raw && /^(true|false)_([^_\s]+@[^_\s]+)_.+$/i.exec(raw);
    if (match) return { id: raw, chat: match[2], outgoing: match[1].toLowerCase() === 'true' };
    return { id: '', chat: '', outgoing: row.matches('.message-out, [data-testid="outgoing-message"]'), directionKnown: row.matches(directionSelector) };
  }

  function readSource(row) {
    const source = Array.from(row.querySelectorAll(sourceSelector)).find(node => !node.closest(
      '[data-testid="quoted-message"], [data-testid="msg-quote"], .quoted-mention, [data-wa-combined]'));
    if (!source) return null;
    const clone = source.cloneNode(true);
    for (const node of clone.querySelectorAll('[data-testid="msg-time"], [data-testid="quoted-message"], [data-wa-combined]')) node.remove();
    for (const lineBreak of clone.querySelectorAll('br')) lineBreak.replaceWith(document.createTextNode('\n'));
    for (const picture of clone.querySelectorAll('img[alt]')) picture.replaceWith(document.createTextNode(picture.alt));
    const text = clone.textContent.trim();
    if (!text || !/\p{L}/u.test(text)) return null;
    return { text };
  }

  function identifyHeading(main) {
    const title = main.querySelector('header [data-testid="conversation-info-header-chat-title"]') || main.querySelector('header span[title]');
    return title ? (title.getAttribute('title') || title.textContent).trim() : '';
  }

  function readView() {
    const main = document.getElementById('main');
    if (!main) return null;
    const footer = main.querySelector('footer');
    const editor = footer && footer.querySelector('[contenteditable="true"][role="textbox"], [contenteditable="true"][data-tab], [contenteditable="true"]');
    if (!editor || !editor.isContentEditable) return null;
    const panel = main.querySelector('[data-testid="conversation-panel-messages"]') || main.querySelector('[data-testid="msg-page"]') || main;
    const ids = new Set();
    const rows = [];
    for (const row of new Set(Array.from(panel.querySelectorAll(rowSelector), getRow))) {
      const identity = messageIdentity(row);
      if (identity.id && ids.has(identity.id)) continue;
      if (identity.id) ids.add(identity.id);
      rows.push({ row, identity });
    }
    const latestKnown = rows.slice().reverse().find(entry => entry.identity.chat);
    return { main, panel, footer, editor, rows, chat: latestKnown ? latestKnown.identity.chat : '', heading: identifyHeading(main) };
  }

  function clearPage() {
    for (const node of document.querySelectorAll('[data-wa-combined="translation"], [data-wa-combined="composer"]')) node.remove();
    active = null;
  }

  function currentView(view) {
    if (!view) { if (active) clearPage(); return null; }
    const changedHeading = active && view.heading && active.heading && view.heading !== active.heading;
    const changedChat = active && view.chat && active.chat && view.chat !== active.chat;
    if (!active || view.main !== active.main || changedHeading || changedChat ||
        ((!view.chat || !active.chat) && view.panel !== active.panel)) {
      const oldChat = changedHeading && !changedChat && active.chat ? active.chat : '';
      clearPage();
      active = { main: view.main, chat: view.chat, heading: view.heading, panel: view.panel, footer: null,
        bar: null, newest: null, results: new Map(), manualTarget: 'auto', preview: null, waitForChat: oldChat };
    }
    if (active.waitForChat) {
      // WhatsApp can replace the heading before replacing the previous chat's message rows.
      if (view.chat === active.waitForChat && view.panel === active.panel && view.rows.length) return null;
      active.waitForChat = '';
    }
    if (view.chat) active.chat = view.chat;
    if (view.heading) active.heading = view.heading;
    active.panel = view.panel;
    active.identityReliable = Boolean(view.chat || (view.heading && view.rows.length));
    return active;
  }

  function scrollViewport(entry, panel) {
    let node = entry ? entry.row.parentElement : panel;
    while (node) {
      const overflow = getComputedStyle(node).overflowY;
      if ((overflow === 'scroll' || overflow === 'auto') && node.clientHeight > 0) return node;
      if (node === panel || node.id === 'main') break;
      node = node.parentElement;
    }
    return panel;
  }

  function inViewport(row, viewport) {
    const visible = viewport.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    return bounds.height > 0 && bounds.bottom > Math.max(0, visible.top) &&
      bounds.top < Math.min(innerHeight, visible.bottom);
  }

  function noTranslationNeeded(text) {
    const letters = text.match(/\p{L}/gu) || [];
    const han = text.match(/\p{Script=Han}/gu) || [];
    return letters.length > 0 && han.length / letters.length > 0.85 && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
  }

  function renderTranslation(row, translation) {
    let output = Array.from(row.children).find(item => item.getAttribute(extensionMark) === 'translation');
    if (!output) {
      output = own(element('div', '', 'wac-translation'), 'translation');
      output.lang = 'zh-CN';
      row.append(output);
    }
    if (output.textContent !== translation) output.textContent = translation;
  }

  function requestTranslation(text, source, target) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ kind: 'translate', text, source, target }, (response) => {
        if (chrome.runtime.lastError) { reject(new Error('扩展连接已断开，请刷新 WhatsApp 网页。')); return; }
        if (!response || !response.ok) {
          const error = new Error(response && response.error || '翻译服务暂不可用。');
          if (Number.isFinite(response?.retryAfter)) error.retryAfter = response.retryAfter;
          reject(error);
          return;
        }
        if (typeof response.text !== 'string' || !response.text.trim()) { reject(new Error('翻译服务返回了空结果。')); return; }
        resolve(response);
      });
    });
  }

  function remember(text, result) {
    cache.delete(text);
    cache.set(text, result);
    if (cache.size > 300) cache.delete(cache.keys().next().value);
  }

  function targetFor(context) {
    if (context.manualTarget !== 'auto') return context.manualTarget;
    const detected = context.identityReliable && context.newest && context.newest.result && context.newest.result.detected;
    const code = typeof detected === 'string' ? detected.toLowerCase() : '';
    return /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(code) && code !== 'und' ? code : '';
  }

  function updateLanguage(context) {
    if (!context.bar) return;
    const code = targetFor(context);
    if (context.manualTarget !== 'auto') context.bar.target.textContent = '固定回复语种 · ' + displayLanguage(code);
    else if (context.newest && context.newest.error && Date.now() < context.newest.retryAfter)
      context.bar.target.textContent = context.newest.error;
    else if (!code) context.bar.target.textContent = '等待识别来信，也可手动选语种';
    else context.bar.target.textContent = '回复语种 · ' + displayLanguage(code);
  }

  function startIncoming(context, entry, record) {
    inProgress++;
    record.pending = true;
    const before = settingUpdates;
    requestTranslation(record.text, 'auto', 'zh-CN').then(result => {
      if (before !== settingUpdates || !sameContext(context)) return;
      record.result = result;
      remember(record.text, result);
      if (entry.row.isConnected && readSource(entry.row)?.text === record.text && result.text.trim() !== record.text)
        renderTranslation(entry.row, result.text);
      updateLanguage(context);
    }).catch(error => {
      if (!sameContext(context)) return;
      record.error = error.message;
      record.retryAfter = Math.max(Date.now() + 18000, error.retryAfter || 0);
      if (context.newest === record) updateLanguage(context);
    }).finally(() => {
      record.pending = false;
      inProgress--;
      schedule();
    });
  }

  function scanIncoming(context, view) {
    const viewport = scrollViewport(view.rows[view.rows.length - 1], view.panel);
    const currentRows = [];
    for (const entry of view.rows) {
      if (entry.identity.outgoing || (!entry.identity.id && !entry.identity.directionKnown)) continue;
      if (context.chat && entry.identity.chat && entry.identity.chat !== context.chat) continue;
      const source = readSource(entry.row);
      if (!source) continue;
      const key = entry.identity.id || entry.row;
      let record = context.results.get(key);
      if (!record || record.text !== source.text) {
        if (record) Array.from(entry.row.children).filter(node => node.getAttribute(extensionMark) === 'translation').forEach(node => node.remove());
        record = { text: source.text, result: noTranslationNeeded(source.text) ? { text: source.text, detected: 'zh-CN' } : cache.get(source.text) };
        if (source.text.length > maximumTextLength && !record.result) {
          record.error = '该条来信过长，无法自动翻译。';
          record.retryAfter = Infinity;
        }
        context.results.set(key, record);
      }
      currentRows.push({ entry, record });
    }
    const remaining = viewport.scrollHeight - viewport.clientHeight - Math.max(0, viewport.scrollTop);
    if (!context.identityReliable) context.newest = null;
    else if ((!context.newest || remaining < 100) && currentRows.length) context.newest = currentRows[currentRows.length - 1].record;
    if (context.results.size > 500) {
      const previous = context.newest;
      context.results = new Map(currentRows.map(({ entry, record }) => [entry.identity.id || entry.row, record]));
      if (previous && !Array.from(context.results.values()).includes(previous)) context.newest = null;
    }
    updateLanguage(context);
    for (const { entry, record } of currentRows.reverse()) {
      if (record.result && record.result.text.trim() !== record.text) renderTranslation(entry.row, record.result.text);
      else if (!record.result && !record.pending && Date.now() >= (record.retryAfter || 0) && inProgress < 2 &&
          inViewport(entry.row, viewport)) startIncoming(context, entry, record);
    }
  }

  function readDraft(editor) { return editor.innerText.replace(/\u00a0/g, ' ').trim(); }

  function button(text, onClick, primary) {
    const control = element('button', text, primary ? 'wac-primary' : '');
    control.type = 'button';
    control.addEventListener('click', onClick);
    return control;
  }

  function sameContext(context) { return enabled && !document.hidden && currentView(readView()) === context; }

  async function translateDraft(context) {
    if (!sameContext(context) || !context.bar || context.bar.translate.disabled) return;
    const view = readView();
    if (!view || view.footer !== context.footer) return;
    const text = readDraft(view.editor);
    const bar = context.bar;
    const target = targetFor(context);
    context.preview = null;
    bar.preview.hidden = true;
    bar.error.textContent = '';
    if (!text) { bar.error.textContent = '请先在 WhatsApp 输入框写中文。'; view.editor.focus(); return; }
    if (text.length > maximumTextLength) { bar.error.textContent = '草稿过长，请分段翻译。'; return; }
    if (!target) { bar.error.textContent = '还未识别到来信语种，请稍候或手动选择。'; return; }
    if (target === 'zh' || target === 'zh-cn') {
      bar.error.textContent = '对方使用中文，可直接核对并发送原草稿。';
      return;
    }
    bar.translate.disabled = true;
    bar.error.textContent = '正在译为' + displayLanguage(target) + '…';
    try {
      const result = await requestTranslation(text, 'zh', target);
      if (!sameContext(context)) return;
      const latest = readView();
      if (!latest || readDraft(latest.editor) !== text || targetFor(context) !== target) {
        bar.error.textContent = '草稿或目标语言已更新，请重新翻译。';
        return;
      }
      context.preview = { text, target, editor: latest.editor };
      bar.editor.value = result.text;
      bar.preview.hidden = false;
      bar.error.textContent = '';
    } catch (error) { if (sameContext(context)) bar.error.textContent = error.message; }
    finally { bar.translate.disabled = false; }
  }

  function fillDraft(context) {
    if (!sameContext(context) || !context.preview) return;
    const view = readView();
    const bar = context.bar;
    const preview = context.preview;
    const translation = bar.editor.value.trim();
    if (!translation) { bar.error.textContent = '译文为空。'; return; }
    if (!view || view.editor !== preview.editor || readDraft(view.editor) !== preview.text || targetFor(context) !== preview.target) {
      bar.error.textContent = '草稿、会话或目标语言已更新，请重新翻译。';
      return;
    }
    const editor = view.editor;
    editor.focus();
    const selection = window.getSelection();
    if (!selection) { bar.error.textContent = '找不到当前输入位置，请使用「复制译文」。'; return; }
    const range = document.createRange();
    range.selectNodeContents(editor);
    selection.removeAllRanges();
    selection.addRange(range);
    const success = document.execCommand('insertText', false, translation);
    if (success && readDraft(editor) === translation) {
      context.preview = null;
      bar.preview.hidden = true;
      bar.error.textContent = '译文已填入，请核对后发送。';
    } else bar.error.textContent = '无法核实译文已填入，可复制后手动粘贴。';
  }

  function installComposer(context, footer) {
    if (context.bar && context.bar.root.isConnected && context.footer === footer) return;
    if (context.bar) context.bar.root.remove();
    context.preview = null;
    const structure = own(element('section', '', 'wac-composer'), 'composer');
    structure.setAttribute('aria-label', 'WhatsApp 回复翻译');
    const row = element('div', '', 'wac-tools');
    const translate = button('翻译草稿', () => translateDraft(context), true);
    translate.title = 'Alt+T';
    const language = element('select');
    language.setAttribute('aria-label', '回复目标语言');
    for (const code of ['auto', ...replyLanguages]) {
      const option = element('option', code === 'auto' ? '跟随来信' : displayLanguage(code));
      option.value = code;
      language.append(option);
    }
    language.value = context.manualTarget;
    language.addEventListener('change', () => {
      context.manualTarget = language.value;
      context.preview = null;
      context.bar.preview.hidden = true;
      updateLanguage(context);
    });
    const target = element('span', '', 'wac-target');
    const error = element('span', '', 'wac-feedback');
    error.setAttribute('role', 'status');
    row.append(translate, language, target, error);
    const preview = element('div', '', 'wac-preview');
    preview.hidden = true;
    const editor = element('textarea');
    editor.setAttribute('aria-label', '发送前译文，可修改');
    preview.append(editor, button('填入 WhatsApp', () => fillDraft(context), true), button('复制译文', async () => {
      if (!sameContext(context) || !context.preview || !editor.value.trim()) return;
      try { await navigator.clipboard.writeText(editor.value); error.textContent = '译文已复制。'; }
      catch (_) { error.textContent = '无法使用剪贴板，可以选中译文后手动复制。'; }
    }));
    structure.append(row, preview);
    footer.before(structure);
    context.footer = footer;
    context.bar = { root: structure, translate, target, error, preview, editor };
    updateLanguage(context);
  }

  function onKeyboard(event) {
    if (!enabled || !event.altKey || event.ctrlKey || event.shiftKey || event.metaKey || event.isComposing || event.repeat ||
        event.key.toLowerCase() !== 't' || !active || !active.footer || !active.footer.contains(event.target) ||
        !event.target.closest('[contenteditable="true"]')) return;
    event.preventDefault();
    translateDraft(active);
  }

  function scan() {
    if (!enabled || document.hidden) return;
    const view = readView();
    const context = currentView(view);
    if (!context) return;
    installComposer(context, view.footer);
    scanIncoming(context, view);
  }

  function schedule() {
    if (!enabled || scheduled) return;
    scheduled = window.setTimeout(() => { scheduled = 0; scan(); }, 140);
  }

  function externalMutation(record) {
    const target = record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement;
    if (target && target.closest('[data-wa-combined]')) return false;
    if (record.type !== 'childList') return true;
    return [...record.addedNodes, ...record.removedNodes].some(node =>
      node.nodeType !== Node.ELEMENT_NODE || !node.hasAttribute(extensionMark));
  }

  function configure(value) {
    if (enabled === value) return;
    enabled = value;
    settingUpdates++;
    if (enabled) {
      observer = new MutationObserver(records => { if (records.some(externalMutation)) schedule(); });
      observer.observe(document.body, { childList: true, characterData: true, subtree: true, attributes: true,
        attributeFilter: ['data-id', 'data-testid', 'title'] });
      document.addEventListener('scroll', schedule, true);
      document.addEventListener('keydown', onKeyboard, true);
      document.addEventListener('visibilitychange', schedule);
      poll = window.setInterval(schedule, 2000);
      schedule();
    } else {
      observer.disconnect();
      observer = null;
      window.clearInterval(poll);
      window.clearTimeout(scheduled);
      scheduled = 0;
      document.removeEventListener('scroll', schedule, true);
      document.removeEventListener('keydown', onKeyboard, true);
      document.removeEventListener('visibilitychange', schedule);
      clearPage();
      cache.clear();
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.enabled) configure(changes.enabled.newValue === true);
  });
  const initial = settingUpdates;
  chrome.storage.local.get({ enabled: false }, settings => {
    if (initial === settingUpdates && !chrome.runtime.lastError) configure(settings.enabled === true);
  });
}());
