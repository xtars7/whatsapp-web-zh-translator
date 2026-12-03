(function () {
  'use strict';

  const extensionMark = 'data-wa-combined';
  const maximumTextLength = 6000;
  const incomingSelector = '.message-in, [data-testid="incoming-message"]';
  const outgoingSelector = '.message-out, [data-testid="outgoing-message"]';
  const directionSelector = incomingSelector + ', ' + outgoingSelector;
  const idSelector = '[data-id^="false_"], [data-id^="true_"]';
  const containerSelector = '[data-testid="msg-container"], [data-testid="message-container"]';
  const rowSelector = directionSelector + ', ' + containerSelector + ', ' + idSelector + ', [data-pre-plain-text]';
  const sourceSelector = '.selectable-text, [data-testid="selectable-text"], [data-testid="message-text"], [data-testid="msg-text"]';
  const plainTextSelector = '.copyable-text, [data-pre-plain-text]';
  const ignoredMessageSelector = '[data-wa-combined], .wac-voice, .quoted-mention, [data-testid="quoted-message"], ' +
    '[data-testid="msg-quote"], [data-testid="quoted-msg"], [data-testid="msg-time"], [data-testid="msg-meta"], ' +
    '[data-testid="message-status"], [data-testid="participant-name"], [data-testid="sender-name"], [data-testid="reactions"], ' +
    '[data-testid="reaction-pill"], [data-testid="link-preview"], [data-testid="file-name"], [aria-hidden="true"], ' +
    'header, footer, [role="dialog"], [contenteditable="true"], button, [role="button"], audio, video, svg';
  const mediaSelector = 'audio, video, [data-testid="audio-play"], [data-testid="image-thumb"], ' +
    '[data-testid="media-viewer"], [data-testid="document-thumb"], [data-testid="sticker"], [data-testid="location"]';
  const messageOutputSelector = '[data-wa-combined="translation"], [data-wa-combined="translation-status"]';
  const messageActionSelector = '[data-wa-combined="translate-message"]';
  const rateLimitLabel = '谷歌翻译暂时限流，稍后自动重试';
  const providerNames = { youdao: '有道', google: 'Google' };
  const replyLanguages = ['en', 'fr', 'pt', 'ar', 'ru', 'es', 'sw', 'hi', 'tr', 'id', 'de', 'ja', 'ko'];
  const languageNames = new Intl.DisplayNames(['zh-CN'], { type: 'language' });
  const localEngine = globalThis.WaLocalTranslation;
  const cache = new Map();
  const messageActions = new Map();
  let enabled = false;
  let autoIncoming = false;
  let automaticUpdates = 0;
  let active = null;
  let observer = null;
  let scheduled = 0;
  let poll = 0;
  let incomingInFlight = false;
  let nextIncomingAt = 0;
  let waiting = 0;
  let waitingUntil = 0;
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
    return node.closest(directionSelector) || node.querySelector(directionSelector) || node.closest(idSelector) ||
      node.closest(containerSelector) || node;
  }

  function messageIdentity(row) {
    const incoming = row.matches(incomingSelector);
    const outgoing = row.matches(outgoingSelector);
    const outer = row.closest(idSelector);
    const inner = findMessageElement(row, idSelector);
    const primary = outer || inner;
    const raw = primary && primary.getAttribute('data-id');
    const match = raw && /^(true|false)_([^_\s]+@[^_\s]+)_.+$/i.exec(raw);
    if (match) {
      const sent = match[1].toLowerCase() === 'true';
      if ((incoming && sent) || (outgoing && !sent)) return { id: '', chat: '', outgoing: true, directionKnown: false };
      return { id: raw, chat: match[2], outgoing: sent, directionKnown: true };
    }
    return { id: '', chat: '', outgoing, directionKnown: incoming || outgoing };
  }

  function findMessageElement(row, selector) {
    if (row.matches(selector) && !row.closest(ignoredMessageSelector)) return row;
    return Array.from(row.querySelectorAll(selector)).find(node => !node.closest(ignoredMessageSelector)) || null;
  }

  function extractMessageText(source) {
    const clone = source.cloneNode(true);
    for (const node of clone.querySelectorAll(ignoredMessageSelector)) node.remove();
    for (const lineBreak of clone.querySelectorAll('br')) lineBreak.replaceWith(document.createTextNode('\n'));
    for (const picture of clone.querySelectorAll('img[alt]')) picture.replaceWith(document.createTextNode(picture.alt));
    return clone.textContent.trim();
  }

  function readSource(row) {
    if (row.closest(ignoredMessageSelector)) return null;
    let source = findMessageElement(row, sourceSelector);
    let directText = '';
    if (!source) {
      const container = findMessageElement(row, containerSelector) || row;
      if (container.querySelector(mediaSelector)) return null;
      source = findMessageElement(container, plainTextSelector);
      if (!source && container.matches(containerSelector)) {
        source = findMessageElement(container, 'span[dir="auto"], span[dir="ltr"], span[dir="rtl"]');
        if (!source) {
          directText = Array.from(container.childNodes).filter(node => node.nodeType === Node.TEXT_NODE)
            .map(node => node.textContent).join('').trim();
          if (directText) source = container;
        }
      }
    }
    if (!source) return null;
    const text = directText || extractMessageText(source);
    return /\p{L}/u.test(text) ? { node: source, text } : null;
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
    return { main, panel, footer, editor: editor?.isContentEditable ? editor : null,
      rows, chat: latestKnown ? latestKnown.identity.chat : '', heading: identifyHeading(main) };
  }

  function clearPage() {
    for (const node of document.querySelectorAll(messageOutputSelector + ', ' + messageActionSelector + ', [data-wa-combined="composer"]')) node.remove();
    messageActions.clear();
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
        bar: null, newest: null, results: new Map(), manualTarget: 'auto', preview: null, waitForChat: oldChat,
        localLanguage: '', modeChange: 0 };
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

  function findScrollViewport(rows, main) {
    if (!rows.length) return null;
    const first = rows[0].source.node;
    let node = rows[rows.length - 1].source.node.parentElement;
    while (node && main.contains(node)) {
      const style = getComputedStyle(node);
      if ((style.overflowY === 'scroll' || style.overflowY === 'auto') && node.clientHeight > 0 &&
          node.contains(first) && node.scrollHeight > node.clientHeight + 1) return node;
      node = node.parentElement;
    }
    return null;
  }

  function nearNewest(viewport) {
    if (!viewport) return true;
    if (getComputedStyle(viewport).flexDirection === 'column-reverse') return viewport.scrollTop > -100;
    return viewport.scrollHeight - viewport.clientHeight - Math.max(0, viewport.scrollTop) < 100;
  }

  function clippedBounds(node, clips) {
    if (!node) return { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    if (clips.has(node)) return clips.get(node);
    let bounds = clippedBounds(node.parentElement, clips);
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' ||
        style.contentVisibility === 'hidden') bounds = null;
    else if (bounds && node !== document.body && node !== document.documentElement && style.display !== 'contents') {
      const clipX = /^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowX);
      const clipY = /^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowY);
      if (clipX || clipY) {
        const rect = node.getBoundingClientRect();
        bounds = {
          left: clipX ? Math.max(bounds.left, rect.left) : bounds.left,
          right: clipX ? Math.min(bounds.right, rect.right) : bounds.right,
          top: clipY ? Math.max(bounds.top, rect.top) : bounds.top,
          bottom: clipY ? Math.min(bounds.bottom, rect.bottom) : bounds.bottom
        };
      }
    }
    clips.set(node, bounds);
    return bounds;
  }

  function inViewport(source, clips) {
    const bounds = clippedBounds(source, clips);
    if (!bounds || bounds.right <= bounds.left || bounds.bottom <= bounds.top) return false;
    let rectangles = source.getClientRects();
    if (!rectangles.length) {
      const range = document.createRange();
      range.selectNodeContents(source);
      rectangles = range.getClientRects();
    }
    return Array.from(rectangles).some(rect => rect.width > 0 && rect.height > 0 &&
      rect.right > bounds.left && rect.left < bounds.right && rect.bottom > bounds.top && rect.top < bounds.bottom);
  }

  function noTranslationNeeded(text) {
    const letters = text.match(/\p{L}/gu) || [];
    const han = text.match(/\p{Script=Han}/gu) || [];
    return letters.length > 0 && han.length / letters.length > 0.85 && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
  }

  function renderMessageOutput(row, text, status) {
    let output = Array.from(row.children).find(item => item.matches(messageOutputSelector));
    if (!text) { if (output) output.remove(); return; }
    if (!output) {
      output = element('div');
      output.lang = 'zh-CN';
      row.append(output);
    }
    const marker = status ? 'translation-status' : 'translation';
    if (output.getAttribute(extensionMark) !== marker) own(output, marker);
    const className = status ? 'wac-translation wac-translation-status' : 'wac-translation';
    if (output.className !== className) output.className = className;
    if (output.textContent !== text) output.textContent = text;
  }

  function requestTranslation(text, source, target, priority) {
    return new Promise((resolve, reject) => {
      const request = { kind: 'translate', text, source, target };
      if (priority) request.priority = priority;
      chrome.runtime.sendMessage(request, (response) => {
        if (chrome.runtime.lastError) { reject(new Error('扩展连接已断开，请刷新 WhatsApp 网页。')); return; }
        if (!response || !response.ok) {
          const error = new Error(response && response.error || '翻译服务暂不可用。');
          const deadline = Number.isFinite(response?.retryAfter) ? response.retryAfter : 0;
          if (response?.rateLimited === true || deadline > Date.now()) {
            error.rateLimited = true;
            error.retryAfter = deadline > 0 ? deadline : Date.now() + 45000;
          }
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
    const detected = context.identityReliable && (context.newest?.result?.detected ||
      ((context.localLanguage || context.newest?.useLocalDetection) && context.newest?.localDetected));
    const code = typeof detected === 'string' ? detected.toLowerCase() : '';
    return /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(code) && code !== 'und' ? code : '';
  }

  function updateLanguage(context) {
    if (!context.bar) return;
    const code = targetFor(context);
    if (context.manualTarget !== 'auto') context.bar.target.textContent = '固定回复语种 · ' + displayLanguage(code);
    else if (!code && autoIncoming && context.newest && context.newest.error && Date.now() < context.newest.retryAfter)
      context.bar.target.textContent = context.newest.error;
    else if (!code) context.bar.target.textContent = context.visibleIncoming === 0
      ? '当前未找到可翻译的来信，可手动选语种' : '等待识别来信，也可手动选语种';
    else context.bar.target.textContent = '回复语种 · ' + displayLanguage(code);
  }

  async function translateForChat(context, text, target, record) {
    const localLanguage = context.localLanguage;
    if (!localLanguage) return requestTranslation(text, 'auto', target, record ? 'incoming' : undefined);
    const source = record ? (record.localDetected || await localEngine.detect(text) || localLanguage) : 'zh';
    const result = await localEngine.translate(text, source, target);
    if (result) return result;
    const error = new Error('这条消息的本地语言包未就绪，可切回在线翻译或准备对应语言。');
    error.localUnavailable = true;
    throw error;
  }

  function startIncoming(context, record) {
    incomingInFlight = true;
    nextIncomingAt = Date.now() + 650;
    record.pending = true;
    const before = settingUpdates;
    const automaticBefore = automaticUpdates;
    const mode = context.modeChange;
    const stillCurrent = () => enabled && autoIncoming && before === settingUpdates && automaticBefore === automaticUpdates &&
      context === active && mode === context.modeChange;
    translateForChat(context, record.text, 'zh-CN', record).then(result => {
      if (!stillCurrent()) return;
      record.result = result;
      record.error = '';
      record.retryAfter = 0;
      record.rateLimited = false;
      if (!context.localLanguage && !result.variants?.some(variant => variant.error)) remember(record.text, result);
      if (sameContext(context)) updateLanguage(context);
    }).catch(error => {
      if (!stillCurrent()) return;
      record.error = error.message;
      record.rateLimited = error.rateLimited === true;
      record.localUnavailable = error.localUnavailable;
      record.retryAfter = error.retryAfter || (error.localUnavailable ? Infinity : Date.now() + 18000);
    }).finally(() => {
      record.pending = false;
      incomingInFlight = false;
      schedule();
    });
  }

  function renderIncomingStatus(row, record, now) {
    if (record.result) {
      const {text, variants} = record.result;
      const comparison = variants?.length > 1
        ? variants.map(variant => `${providerNames[variant.provider]}\n${variant.text || variant.error}`).join('\n\n') : '';
      renderMessageOutput(row, comparison || (text.trim() === record.text ? '' : text), false);
      return;
    }
    if (record.retryAfter === Infinity) {
      renderMessageOutput(row, record.error, true);
    } else if (record.rateLimited && now < record.retryAfter) {
      renderMessageOutput(row, record.error || rateLimitLabel, true);
    } else if (record.pending) {
      renderMessageOutput(row, '正在翻译…', true);
    } else if (now < (record.retryAfter || 0)) {
      renderMessageOutput(row, '来信暂未译出，稍后自动重试', true);
    } else {
      renderMessageOutput(row, '', false);
    }
  }

  function renderMessageAction(context, row, node) {
    let control = messageActions.get(row);
    if (!control) {
      control = own(button('译', event => {
        if (!event.isTrusted || !sameContext(context)) return;
        event.stopPropagation();
        const source = readSource(row);
        if (!source || source.node.nextSibling !== control) return;
        const identity = messageIdentity(row);
        globalThis.WaMessageTranslation?.open({ root: context.main, node: source.node, text: source.text,
          keyboard: event.detail === 0, isCurrent: () => {
            if (!enabled || active !== context || !control.isConnected || source.node.nextSibling !== control ||
                messageIdentity(row).id !== identity.id) return false;
            const heading = identifyHeading(context.main);
            if (context.heading && heading && context.heading !== heading) return false;
            const latest = readSource(row);
            return latest?.node === source.node && latest.text === source.text;
          } });
      }), 'translate-message');
      control.className = 'wac-message-translate';
      control.setAttribute('aria-label', '翻译这条消息');
      control.title = '将这条消息译成中文';
      messageActions.set(row, control);
    }
    if (node.nextSibling !== control) node.after(control);
  }

  function scanIncoming(context, view) {
    const currentRows = [];
    const actionRows = new Set();
    for (const entry of view.rows) {
      if (context.chat && entry.identity.chat && entry.identity.chat !== context.chat) {
        renderMessageOutput(entry.row, '', false);
        continue;
      }
      const source = readSource(entry.row);
      if (!source) { renderMessageOutput(entry.row, '', false); continue; }
      renderMessageAction(context, entry.row, source.node);
      actionRows.add(entry.row);
      if (!entry.identity.directionKnown || entry.identity.outgoing) continue;
      const key = entry.identity.id || entry.row;
      let record = context.results.get(key);
      if (!record || record.text !== source.text) {
        if (record) renderMessageOutput(entry.row, '', false);
        record = { text: source.text, result: noTranslationNeeded(source.text) ? { text: source.text, detected: 'zh-CN' } : cache.get(source.text) };
        if (source.text.length > maximumTextLength && !record.result) {
          record.error = '该条来信过长，无法自动翻译。';
          record.retryAfter = Infinity;
        }
        context.results.set(key, record);
      }
      currentRows.push({ entry, record, source });
    }
    for (const [row, control] of messageActions) {
      if (actionRows.has(row)) continue;
      control.remove();
      messageActions.delete(row);
    }
    const viewport = findScrollViewport(currentRows, view.main);
    const clips = new Map();
    const visible = currentRows.filter(({ source }) => inViewport(source.node, clips));
    context.visibleIncoming = visible.length;
    if (!context.identityReliable) context.newest = null;
    else if ((!context.newest || nearNewest(viewport)) && visible.length) context.newest = visible[visible.length - 1].record;
    const latest = context.newest;
    if (latest && !autoIncoming) latest.useLocalDetection = true;
    if (localEngine && (!autoIncoming || localEngine.supported) && latest && !latest.result && !latest.detecting) {
      latest.detecting = true;
      localEngine.detect(latest.text).then(code => {
        latest.localDetected = code;
        if (active === context && context.newest === latest) updateLanguage(context);
      });
    }
    if (context.results.size > 500) {
      const previous = context.newest;
      context.results = new Map(currentRows.map(({ entry, record }) => [entry.identity.id || entry.row, record]));
      if (previous && !Array.from(context.results.values()).includes(previous)) context.newest = null;
    }
    updateLanguage(context);
    if (!autoIncoming) return;
    const now = Date.now();
    visible.reverse();
    if (!incomingInFlight) {
      let wakeAt = Infinity;
      for (const { record } of visible) {
        if (record.result || record.pending) continue;
        const availableAt = Math.max(nextIncomingAt, record.retryAfter || 0);
        if (availableAt <= now) { startIncoming(context, record); break; }
        wakeAt = Math.min(wakeAt, availableAt);
      }
      if (!incomingInFlight && Number.isFinite(wakeAt)) wakeWhenAvailable(wakeAt);
    }
    for (const { entry, record } of visible) renderIncomingStatus(entry.row, record, now);
  }

  function readDraft(editor) { return editor.innerText.replace(/\u00a0/g, ' ').trim(); }

  function button(text, onClick, primary) {
    const control = element('button', text, primary ? 'wac-primary' : '');
    control.type = 'button';
    control.addEventListener('click', onClick);
    return control;
  }

  function sameContext(context) { return enabled && !document.hidden && currentView(readView()) === context; }

  if (localEngine) localEngine.isPreferred = () => Boolean(active?.localLanguage && currentView(readView())?.localLanguage);

  function switchMode(context, language) {
    context.localLanguage = language;
    context.modeChange++;
    nextIncomingAt = 0;
    for (const record of context.results.values()) {
      if (record.retryAfter !== Infinity || record.localUnavailable) {
        record.retryAfter = 0;
        record.error = '';
        record.localUnavailable = false;
        record.rateLimited = false;
      }
    }
    updateLanguage(context);
    schedule();
  }

  async function toggleLocal(context) {
    if (!sameContext(context) || !context.bar || context.bar.local.disabled) return;
    if (context.localLanguage) {
      switchMode(context, '');
      context.bar.local.textContent = '本地翻译';
      context.bar.error.textContent = '当前会话已切回在线翻译。';
      return;
    }
    const language = targetFor(context) || context.newest?.localDetected;
    if (!language || /^zh(?:-cn)?$/i.test(language)) {
      context.bar.error.textContent = '请先从下拉框选择要准备的外语，再点「本地翻译」。';
      return;
    }
    const bar = context.bar;
    bar.local.disabled = true;
    const report = progress => {
      if (active === context && context.bar === bar) bar.error.textContent = `正在准备${displayLanguage(language)}语言包 ${progress}%`;
    };
    try {
      const ready = await localEngine.prepare(language, report);
      if (!sameContext(context) || context.bar !== bar) return;
      switchMode(context, ready);
      bar.local.textContent = '切回在线翻译';
      bar.error.textContent = '当前会话使用浏览器本地翻译。';
    } catch (error) {
      if (sameContext(context) && context.bar === bar) bar.error.textContent = error.message;
    } finally {
      bar.local.disabled = false;
    }
  }

  function renderDraftComparison(context) {
    const {bar, preview} = context;
    const {provider, variants} = preview;
    const others = variants.filter(variant => variant.provider !== provider);
    bar.comparison.replaceChildren();
    bar.comparison.hidden = others.length === 0;
    bar.provider.hidden = others.length === 0;
    bar.provider.textContent = providerNames[provider] || '';
    for (const variant of others) {
      const name = providerNames[variant.provider];
      const alternative = element('div', '', 'wac-alternative');
      alternative.append(element('strong', name), element('div', variant.text || variant.error));
      if (variant.text) alternative.append(button('采用 ' + name + ' 译文', () => {
        if (!sameContext(context) || context.preview !== preview) return;
        const previous = variants.find(item => item.provider === preview.provider);
        if (previous) previous.text = bar.editor.value;
        bar.editor.value = variant.text;
        preview.provider = variant.provider;
        renderDraftComparison(context);
        bar.editor.focus();
      }));
      bar.comparison.append(alternative);
    }
  }

  async function translateDraft(context) {
    if (!sameContext(context) || !context.bar || context.bar.translate.disabled) return;
    const view = readView();
    if (!view?.editor || view.footer !== context.footer) return;
    const text = readDraft(view.editor);
    const bar = context.bar;
    const target = targetFor(context);
    const mode = context.modeChange;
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
      const result = await translateForChat(context, text, target);
      if (!sameContext(context)) return;
      const latest = readView();
      if (!latest || context.bar !== bar || latest.editor !== view.editor ||
          readDraft(latest.editor) !== text || targetFor(context) !== target || context.modeChange !== mode) {
        bar.error.textContent = '草稿或目标语言已更新，请重新翻译。';
        return;
      }
      context.preview = { text, target, editor: latest.editor, provider: result.provider,
        variants: result.variants?.map(variant => ({...variant})) || [] };
      bar.editor.value = result.text;
      renderDraftComparison(context);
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
    const local = localEngine?.supported
      ? button(context.localLanguage ? '切回在线翻译' : '本地翻译', () => toggleLocal(context)) : null;
    row.append(translate, language);
    if (local) row.append(local);
    row.append(target, error);
    const preview = element('div', '', 'wac-preview');
    preview.hidden = true;
    const provider = element('strong', '', 'wac-draft-provider');
    provider.hidden = true;
    const editor = element('textarea');
    editor.setAttribute('aria-label', '发送前译文，可修改');
    const comparison = element('div', '', 'wac-draft-comparison');
    comparison.hidden = true;
    preview.append(provider, editor, button('填入 WhatsApp', () => fillDraft(context), true), button('复制译文', async () => {
      if (!sameContext(context) || !context.preview || !editor.value.trim()) return;
      try { await navigator.clipboard.writeText(editor.value); error.textContent = '译文已复制。'; }
      catch (_) { error.textContent = '无法使用剪贴板，可以选中译文后手动复制。'; }
    }), comparison);
    structure.append(row, preview);
    footer.before(structure);
    context.footer = footer;
    context.bar = { root: structure, translate, local, target, error, preview, editor, provider, comparison };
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
    if (view.editor) installComposer(context, view.footer);
    else if (context.bar) {
      context.bar.root.remove();
      context.bar = context.footer = context.preview = null;
    }
    scanIncoming(context, view);
  }

  function schedule() {
    if (!enabled || scheduled) return;
    scheduled = window.setTimeout(() => { scheduled = 0; scan(); }, 140);
  }

  function wakeWhenAvailable(time) {
    if (!enabled || document.hidden || (waiting && waitingUntil <= time)) return;
    window.clearTimeout(waiting);
    waitingUntil = time;
    waiting = window.setTimeout(() => {
      waiting = 0;
      schedule();
    }, Math.min(2147483647, Math.max(0, time - Date.now())));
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
      window.clearTimeout(waiting);
      waiting = 0;
      scheduled = 0;
      document.removeEventListener('scroll', schedule, true);
      document.removeEventListener('keydown', onKeyboard, true);
      document.removeEventListener('visibilitychange', schedule);
      clearPage();
      cache.clear();
    }
  }

  function configureAutomatic(value) {
    automaticUpdates++;
    if (autoIncoming === value) return;
    autoIncoming = value;
    if (!autoIncoming) {
      window.clearTimeout(waiting);
      waiting = 0;
      for (const node of document.querySelectorAll(messageOutputSelector)) node.remove();
    }
    schedule();
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.autoIncoming) configureAutomatic(changes.autoIncoming.newValue === true);
    if (changes.enabled) configure(changes.enabled.newValue === true);
  });
  const initial = settingUpdates;
  const initialAutomatic = automaticUpdates;
  chrome.storage.local.get({ enabled: false, autoIncoming: false }, settings => {
    if (chrome.runtime.lastError) return;
    if (initialAutomatic === automaticUpdates) configureAutomatic(settings.autoIncoming === true);
    if (initial === settingUpdates) configure(settings.enabled === true);
  });
}());
