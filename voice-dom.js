(function () {
  'use strict';

  const direction = '.message-in, .message-out, [data-testid="incoming-message"], [data-testid="outgoing-message"]';
  const messageIdSelector = '[data-id^="false_" i], [data-id^="true_" i], [data-message-id]';
  const conversationRow = '[data-testid^="conv-msg-" i]';
  const structuralRow = '[role="row"], [data-testid="message-row"], [data-testid="msg-row"]';
  const messageBubble = '[data-testid="msg-container"], [data-testid="message-container"]';
  const rowSelector = [direction, messageIdSelector, conversationRow, structuralRow, messageBubble, '[data-id]'].join(', ');
  const scanSelector = 'audio, video, [data-icon], [data-testid], [data-message-type], [data-media-type], [aria-label], [title]';
  const controls = 'button, [role="button"], [tabindex="0"]';
  const unavailable = '[disabled], [aria-disabled="true"], [hidden], [inert]';
  const excluded = 'header, footer, form, [role="toolbar"], [role="dialog"], [role="menu"], [role="search"], ' +
    '[role="textbox"], [contenteditable]:not([contenteditable="false"]), [data-testid*="composer" i], ' +
    '[data-testid="quoted-message"], [data-testid="msg-quote"], [data-testid="quoted-msg"], .quoted-mention, ' +
    '[data-wa-selection], [data-wa-combined], .wac-voice';

  const voiceWords = /\b(?:voice[- ](?:messages?|notes?|recordings?)|audio[- ]messages?|mensaj(?:e|es) de (?:voz|audio)|mensage(?:m|ns) de (?:voz|[aá]udio)|messages? voca(?:l|ux)|sprachnachricht(?:en)?|mesaj(?:ul)? vocal|sesli mesaj|pesan suara|ujumbe wa sauti)\b|语音(?:消息|讯息|留言)|語音(?:消息|訊息|留言)|音声メッセージ|음성 메시지|голосов\p{L}*\s+сообщен\p{L}*|رسالة\s+صوتية|الرسالة\s+الصوتية|(?:वॉइस|वॉयस|ऑडियो|आवाज़)\s+मैसेज/iu;
  const playWords = /\b(?:play|reproducir|reproduzir|escuchar|ouvir|lire|[ée]couter|abspielen|wiedergeben|red[aă]|verbalizar|oynat|putar|cheza)\b|播放|再生|재생|воспроизв\p{L}*|تشغيل|चलाएँ|चलाएं/iu;
  const pauseWords = /\b(?:pause|pausar|pausieren|anhalten|pauz[aă]|duraklat|jeda|sitisha)\b|暂停|暫停|一時停止|일시 정지|일시정지|приостанов\p{L}*|пауза|إيقاف مؤقت|إيقاف التشغيل|रोकें/iu;
  const downloadWords = /\b(?:download|descargar|baixar|transferir|télécharger|herunterladen|scaricare|indirmek|unduh)\b|скачать|загрузить|下载|下載|ダウンロード|다운로드|تنزيل|تحميل|डाउनलोड/iu;
  const simplePlay = /^(?:play|lire|reproducir|reproduzir|abspielen|oynat|putar|cheza|播放|再生|재생|تشغيل|воспроизвести)$/iu;
  const simplePause = /^(?:pause|pausar|pausieren|anhalten|duraklat|jeda|sitisha|暂停|暫停|一時停止|일시정지|إيقاف مؤقت|пауза)$/iu;
  const speedKnob = /\b(?:playback[- ]speed|change[- ]speed|speed|vitesse|velocidad|velocidade|geschwindigkeit|скорост\p{L}*)\b|播放速度|播放速率|倍速|再生速度|재생 속도|سرعة التشغيل/iu;

  function markerTokens(node) {
    return ['data-icon', 'data-testid', 'data-message-type', 'data-media-type'].map(name =>
      (node.getAttribute(name) || '').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replace(/[\s_]+/g, '-'));
  }

  function inspect(node) {
    const labels = [node.getAttribute('aria-label'), node.getAttribute('title')].filter(Boolean).map(text => text.trim());
    const label = labels.join(' ');
    const markers = markerTokens(node);
    const voiceLabel = voiceWords.test(label);
    const typedVoice = markers.some(name => /(?:^|-)ptt(?:-|$)|(?:^|-)voice-(?:message|note|recording|player|play|pause|waveform|download|loading)(?:-|$)/.test(name));
    const typedAudio = markers.some(name => /(?:^|-)audio-(?:player|message|play|pause|waveform)(?:-|$)/.test(name));
    const waveform = markers.some(name => /(?:^|-)(?:waveform|audio-wave|voice-wave)(?:-|$)/.test(name)) ||
      /\b(?:waveform|audio waveform)\b|音频波形|音訊波形|语音波形|語音波形/iu.test(label);
    const video = node.localName === 'video' || markers.some(name => /(?:^|-)(?:video|media-play)(?:-|$)/.test(name));
    const unavailableAction = speedKnob.test(label) || markers.some(name => /(?:^|-)(?:speed|download|loading|seek|progress)(?:-|$)/.test(name));
    const isVoice = voiceLabel || typedVoice || typedAudio;
    const downloadMarker = markers.some(name => /(?:^|-)download(?:-|$)/.test(name));
    // audio-download by itself is ambiguous. describe() accepts it only in a voice row.
    const audioDownload = markers.some(name => /(?:^|-)audio-(?:file-)?download(?:-|$)/.test(name));
    const voiceDownload = (isVoice && (downloadMarker || downloadWords.test(label))) || audioDownload;
    let action = '';
    let strong = false;
    if (!video && voiceDownload && !speedKnob.test(label)) {
      action = 'download'; strong = isVoice;
    } else if (!video && !unavailableAction) {
      if (isVoice && (pauseWords.test(label) || markers.some(name => /(?:^|-)pause(?:-|$)/.test(name)))) {
        action = 'pause'; strong = true;
      } else if (isVoice && (playWords.test(label) || markers.some(name => /(?:^|-)play(?:-|$)/.test(name)))) {
        action = 'play'; strong = true;
      } else if (labels.some(text => simplePause.test(text)) || markers.some(name => /^pause(?:-filled|-button)?$/.test(name))) {
        action = 'pause';
      } else if (labels.some(text => simplePlay.test(text)) || markers.some(name => /^play(?:-arrow)?(?:-filled|-button)?$/.test(name))) {
        action = 'play';
      }
    }
    return { node, voice: isVoice, waveform, video, audio: node.localName === 'audio', action, strong };
  }

  function inside(node, main) {
    return node && main && node !== main && main.contains(node) && !node.closest(excluded);
  }

  function rowFor(node, main) {
    for (const selectors of [direction, conversationRow, messageIdSelector, structuralRow, messageBubble, '[data-id]']) {
      const row = node.closest(selectors);
      if (inside(row, main)) return row;
    }
    return null;
  }

  function nodeId(node) {
    return (node?.getAttribute('data-message-id') || node?.getAttribute('data-id') || '').trim();
  }

  function messageId(row) {
    const main = row?.closest?.('#main');
    if (!inside(row, main)) return '';
    const outer = row.closest(messageIdSelector);
    if (inside(outer, main)) return nodeId(outer);
    const ownId = nodeId(row);
    if (ownId) return ownId;
    const ids = new Set(Array.from(row.querySelectorAll(messageIdSelector))
      .filter(node => inside(node, main)).map(nodeId).filter(Boolean));
    if (ids.size === 1) return ids.values().next().value;
    if (ids.size > 1) return '';
    const wrapper = row.closest(conversationRow);
    return inside(wrapper, main) ? wrapper.getAttribute('data-testid') || '' : '';
  }

  function clickable(mark, row) {
    const button = mark.node.closest(controls);
    if (!button || !row.contains(button) || button === row || button.closest(unavailable)) return null;
    if (button.matches('button, [role="button"]')) return button;
    if (mark.action === 'download') return null;
    const labels = [button.getAttribute('aria-label'), button.getAttribute('title')].filter(Boolean);
    if (mark.strong || labels.some(text => simplePlay.test(text) || simplePause.test(text))) return button;
    return null;
  }

  function describe(row) {
    const main = row?.closest?.('#main');
    if (!inside(row, main) || !row.matches(rowSelector)) return null;
    const marks = [row, ...row.querySelectorAll(scanSelector)].filter(node => inside(node, main)).map(inspect);
    const audio = marks.find(mark => mark.audio)?.node || null;
    const evidence = marks.find(mark => mark.voice);
    const waveform = marks.find(mark => mark.waveform);
    if (!audio && marks.some(mark => mark.video) && !evidence) return null;
    if (!audio && !evidence && !waveform) return null;

    let play = null;
    let pause = null;
    let download = null;
    // Prefer audio-labelled controls to an unlabelled control in the same message.
    for (const mark of marks.filter(mark => mark.action).sort((first, second) => Number(second.strong) - Number(first.strong))) {
      const button = clickable(mark, row);
      if (mark.action === 'play' && !play) play = button;
      if (mark.action === 'pause' && !pause) pause = button;
      if (mark.action === 'download' && !download) download = button;
    }
    if (play === pause) pause = null;
    if (!audio && !evidence && !(waveform && (play || pause || download))) return null;
    const anchor = play || pause || download || audio || evidence?.node || waveform.node;
    const container = anchor.closest(messageBubble + ', [role="gridcell"], td');
    const bubble = container && row.contains(container) ? container : row;
    if (bubble.matches('button, audio, video, input, tr, table, [role="button"]')) return null;
    return { row, bubble, anchor, play, pause, download, audio };
  }

  function find(main) {
    if (!main || main !== document.getElementById('main')) return [];
    const rows = new Set();
    for (const node of main.querySelectorAll(scanSelector)) {
      if (!inside(node, main)) continue;
      const mark = inspect(node);
      if (!mark.voice && !mark.waveform && !mark.audio) continue;
      const row = rowFor(node, main);
      if (row) rows.add(row);
    }
    const results = [];
    const ids = new Set();
    const anchors = new Set();
    for (const row of rows) {
      const descriptor = describe(row);
      if (!descriptor || anchors.has(descriptor.anchor)) continue;
      const id = messageId(row);
      if (id && ids.has(id)) continue;
      if (id) ids.add(id);
      anchors.add(descriptor.anchor);
      results.push(descriptor);
    }
    return results;
  }

  globalThis.WaVoiceDom = Object.freeze({ find, describe, messageId });
}());
