// ==UserScript==
// @name         BiliLive Plus · 直播弹幕去重与画质保持
// @name:en      BiliLive Plus · Chat deduplication and quality lock
// @namespace    https://github.com/misaka-mikoto2/BiliLive-Plus
// @version      0.8.0
// @description  合并重复或相近的聊天消息，按需过滤画面弹幕并尝试恢复所选画质。
// @description:en  Merge duplicate or similar chat messages, filter on-screen comments and restore your preferred stream quality.
// @author       misaka-mikoto2
// @homepageURL  https://github.com/misaka-mikoto2/BiliLive-Plus
// @supportURL   https://github.com/misaka-mikoto2/BiliLive-Plus/issues
// @match        https://live.bilibili.com/*
// @match        https://www.bilibili.com/blackboard/live/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  var trackedShadowRoots = [];
  var originalAttachShadow = Element.prototype.attachShadow;

  if (originalAttachShadow && !Element.prototype.__blpQualityShadowTracker) {
    Element.prototype.attachShadow = function (options) {
      var root = originalAttachShadow.call(this, options);
      trackedShadowRoots.push(root);
      return root;
    };
    try {
      Object.defineProperty(Element.prototype, '__blpQualityShadowTracker', {
        value: true,
        configurable: false
      });
    } catch (e0) {}
  }

  var STORE_KEY = 'blp_bili_live_danmaku_deduper_v2';
  var DEFAULTS = {
    enabled: true,
    windowMs: 30000,
    maxRepeats: 1,
    cooldownMs: 90000,
    minLength: 2,
    showPanel: true,
    language: 'auto',
    hideMode: 'collapse',
    mergeSimilar: true,
    similarityThreshold: 0.82,
    similarScanLimit: 80,
    chatBadgeMinCount: 3,
    blockSeenExact: false,
    exactMemoryMs: 12000,
    scanVideoOverlay: false,
    videoSweepMs: 500,
    qualityLockEnabled: true,
    qualityTarget: '',
    qualityCheckMs: 700,
    uiRevision: 6
  };

  var state = {
    seen: {},
    hiddenKeys: {},
    groups: {},
    keyOrder: [],
    scanned: 0,
    hidden: 0,
    merged: 0,
    startedAt: Date.now(),
    panel: null,
    observer: null,
    sweepTimer: null,
    playerSweepTimer: null,
    qualityTimer: null,
    qualityApplyTimer: null,
    qualityApplying: false,
    qualityLastAppliedAt: 0,
    qualityLastResult: 'waiting',
    qualityTriggerRef: null,
    qualityOptionRef: null,
    qualityClickAt: 0,
    qualityMutationTimer: null,
    qualityLastKnownLabel: '',
    qualityRevealTimer: null,
    panelTab: null
  };

  var itemSelectors = [
    '.chat-item',
    '.danmaku-item',
    '.bili-dm'
  ];

  var videoItemSelectors = [
    '.bili-danmaku-x-dm',
    '.danmaku-item-container > .bili-danmaku-x-dm',
    '.bilibili-live-player-video-danmaku-item',
    '.bilibili-live-player-video-danmaku-text',
    '.bpx-player-dm-item',
    '.bpx-player-row-dm-item',
    '.bpx-player-dm-wrap > div',
    '.web-player-danmaku-item',
    '.mode-roll',
    '.mode-top',
    '.mode-bottom'
  ];

  var playerContainerSelectors = [
    '.bilibili-live-player',
    '.bilibili-live-player-video',
    '.bilibili-live-player-video-danmaku',
    '.bpx-player-container',
    '.bpx-player-video-area',
    '.bpx-player-dm-wrap',
    '.bpx-player-row-dm-wrap',
    '.web-player-danmaku'
  ];

  var contentSelectors = [
    '.danmaku-content',
    '.content',
    '.text',
    '.msg',
    '.chat-content',
    '.bili-dm-text',
    '.danmaku-item-right',
    '.bilibili-live-player-video-danmaku-text'
  ];

  function loadConfig() {
    var raw;
    var parsed;
    var cfg = {};
    var key;
    try {
      raw = window.localStorage.getItem(STORE_KEY);
      parsed = raw ? JSON.parse(raw) : {};
    } catch (e) {
      parsed = {};
    }
    for (key in DEFAULTS) {
      if (Object.prototype.hasOwnProperty.call(DEFAULTS, key)) {
        cfg[key] = DEFAULTS[key];
      }
    }
    for (key in parsed) {
      if (Object.prototype.hasOwnProperty.call(parsed, key) && Object.prototype.hasOwnProperty.call(DEFAULTS, key)) {
        cfg[key] = parsed[key];
      }
    }
    if (cfg.language !== 'zh' && cfg.language !== 'en') cfg.language = 'auto';
    cfg.windowMs = Math.max(3000, Number(cfg.windowMs) || DEFAULTS.windowMs);
    cfg.maxRepeats = Math.max(1, Number(cfg.maxRepeats) || DEFAULTS.maxRepeats);
    cfg.cooldownMs = Math.max(cfg.windowMs, Number(cfg.cooldownMs) || DEFAULTS.cooldownMs);
    cfg.minLength = Math.max(1, Number(cfg.minLength) || DEFAULTS.minLength);
    cfg.similarityThreshold = Number(cfg.similarityThreshold) || DEFAULTS.similarityThreshold;
    cfg.similarityThreshold = Math.max(0.5, Math.min(0.98, cfg.similarityThreshold));
    cfg.similarScanLimit = Math.max(10, Number(cfg.similarScanLimit) || DEFAULTS.similarScanLimit);
    cfg.chatBadgeMinCount = Math.max(2, Number(cfg.chatBadgeMinCount) || DEFAULTS.chatBadgeMinCount);
    cfg.exactMemoryMs = Math.max(3000, Number(cfg.exactMemoryMs) || DEFAULTS.exactMemoryMs);
    cfg.scanVideoOverlay = cfg.scanVideoOverlay === true;
    cfg.videoSweepMs = Math.max(250, Math.min(750, Number(cfg.videoSweepMs) || DEFAULTS.videoSweepMs));
    cfg.qualityLockEnabled = cfg.qualityLockEnabled !== false;
    cfg.qualityTarget = String(cfg.qualityTarget || '').trim();
    cfg.qualityCheckMs = Math.max(500, Number(cfg.qualityCheckMs) || DEFAULTS.qualityCheckMs);
    if (Number(parsed.uiRevision || 0) < DEFAULTS.uiRevision) {
      cfg.showPanel = true;
    }
    if (Number(parsed.uiRevision || 0) < 3) {
      // Version 0.5.1 could mistake opening the menu for choosing its current
      // low-quality item. Require one clean selection after this upgrade.
      cfg.qualityTarget = '';
    }
    cfg.uiRevision = DEFAULTS.uiRevision;
    return cfg;
  }

  var config = loadConfig();

  function saveConfig() {
    try {
      window.localStorage.setItem(STORE_KEY, JSON.stringify(config));
    } catch (e) {}
  }

  function normalizeText(text) {
    if (!text) {
      return '';
    }
    return String(text)
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/[x×]\d+$/i, '')
      .replace(/[：:]/g, ':')
      .replace(/[，。！？、,.!?~～\s\r\n\t"'“”‘’`·\-_=+*/\\|()[\]{}<>【】《》…]+/g, '')
      .replace(/(.)\1{4,}/g, '$1$1$1')
      .toLowerCase();
  }

  function charMap(text) {
    var map = {};
    var i;
    var ch;
    for (i = 0; i < text.length; i += 1) {
      ch = text.charAt(i);
      map[ch] = (map[ch] || 0) + 1;
    }
    return map;
  }

  function charSimilarity(a, b) {
    var ma;
    var mb;
    var key;
    var common = 0;
    var total = 0;
    if (!a || !b) {
      return 0;
    }
    if (a === b) {
      return 1;
    }
    if (a.length >= 5 && b.length >= 5 && (a.indexOf(b) !== -1 || b.indexOf(a) !== -1)) {
      return Math.min(a.length, b.length) / Math.max(a.length, b.length);
    }
    ma = charMap(a);
    mb = charMap(b);
    for (key in ma) {
      if (Object.prototype.hasOwnProperty.call(ma, key)) {
        total += ma[key];
        if (mb[key]) {
          common += Math.min(ma[key], mb[key]);
        }
      }
    }
    for (key in mb) {
      if (Object.prototype.hasOwnProperty.call(mb, key)) {
        total += mb[key];
      }
    }
    return total ? (common * 2) / total : 0;
  }

  function isSimilarKey(a, b) {
    if (!config.mergeSimilar) {
      return a === b;
    }
    if (a === b) {
      return true;
    }
    if (Math.min(a.length, b.length) < 4) {
      return false;
    }
    return charSimilarity(a, b) >= config.similarityThreshold;
  }

  function isElement(node) {
    return node && node.nodeType === 1;
  }

  function matchesAny(el, selectors) {
    var i;
    if (!isElement(el) || !el.matches) {
      return false;
    }
    for (i = 0; i < selectors.length; i += 1) {
      try {
        if (el.matches(selectors[i])) {
          return true;
        }
      } catch (e) {}
    }
    return false;
  }

  function isInsidePlayerArea(el) {
    var cur = el;
    while (cur && cur !== document.body) {
      if (matchesAny(cur, playerContainerSelectors)) {
        return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }

  function isChatAreaElement(el) {
    var cur = el;
    var className;
    while (cur && cur !== document.body) {
      className = String(cur.className || '').toLowerCase();
      if (className.indexOf('chat') !== -1 || className.indexOf('msg') !== -1 || className.indexOf('rank-list') !== -1) {
        return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }

  function isPlayerDanmakuElement(el) {
    return isInsidePlayerArea(el) && !isChatAreaElement(el);
  }

  function isActivePlayerDanmaku(el) {
    var rect;
    var style;
    if (!isPlayerDanmakuElement(el)) {
      return false;
    }
    try {
      rect = el.getBoundingClientRect();
      style = window.getComputedStyle(el);
      return rect.width >= 4 && rect.height >= 4 && style.display !== 'none' && style.visibility !== 'hidden';
    } catch (e) {
      return false;
    }
  }

  function getElementText(el) {
    return ((el && (el.innerText || el.textContent)) || '').trim();
  }

  function isLikelyVideoDanmaku(el) {
    var text;
    var style;
    var className;
    var rect;
    if (!isElement(el) || el.getAttribute('data-blp-dedupe-skip') === '1') {
      return false;
    }
    if (!isPlayerDanmakuElement(el)) {
      return false;
    }
    text = getElementText(el);
    if (!text || text.length < config.minLength || text.length > 80) {
      return false;
    }
    if (el.children && el.children.length > 3) {
      return false;
    }
    try {
      rect = el.getBoundingClientRect();
      if (!rect || rect.width < 6 || rect.height < 6) {
        return false;
      }
    } catch (e0) {}
    className = String(el.className || '').toLowerCase();
    if (className.indexOf('danmaku') !== -1 || className.indexOf('dm') !== -1 || className.indexOf('mode-') !== -1) {
      return true;
    }
    try {
      style = window.getComputedStyle(el);
      if ((style.position === 'absolute' || style.position === 'fixed') && (style.transform !== 'none' || Number(style.zIndex) >= 1)) {
        return true;
      }
      if ((style.textShadow && style.textShadow !== 'none') || Number(style.webkitTextStrokeWidth || 0) > 0) {
        return true;
      }
    } catch (e) {}
    return false;
  }

  function closestItem(el) {
    var cur = el;
    while (cur && cur !== document.body) {
      if (matchesAny(cur, itemSelectors)) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  function closestVideoItem(el) {
    var cur = isElement(el) ? el : (el ? el.parentElement : null);
    while (cur && cur !== document.body) {
      if (matchesAny(cur, videoItemSelectors)) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  function extractText(item) {
    var i;
    var el;
    var text;
    if (!item || item.getAttribute('data-blp-dedupe-skip') === '1') {
      return '';
    }
    for (i = 0; i < contentSelectors.length; i += 1) {
      try {
        el = item.querySelector(contentSelectors[i]);
        if (el) {
          text = (el.innerText || el.textContent || '').trim();
          if (text) {
            return text;
          }
        }
      } catch (e) {}
    }
    text = (item.innerText || item.textContent || '').trim();
    text = text.replace(/^\s*[^:：]{1,30}[:：]\s*/, '');
    return text;
  }

  function getLiveRepresentative(group) {
    var rect;
    var style;
    if (!group || !group.rep) {
      return null;
    }
    if (!document.documentElement.contains(group.rep)) {
      group.rep = null;
      return null;
    }
    if (group.scope === 'video') {
      if (group.rep.getAttribute('data-blp-dedupe-last-key') !== group.key ||
          group.rep.getAttribute('data-blp-dedupe-hidden') === '1') {
        group.rep = null;
        return null;
      }
      try {
        rect = group.rep.getBoundingClientRect();
        style = window.getComputedStyle(group.rep);
        if (!rect || rect.width < 4 || rect.height < 4 || style.display === 'none' || style.visibility === 'hidden') {
          group.rep = null;
          return null;
        }
      } catch (e) {}
    }
    return group.rep;
  }

  function getHideTarget(item) {
    var target;
    if (!item) {
      return item;
    }
    target = closestItem(item);
    if (target) {
      return target;
    }
    return item;
  }

  function ensureBadgeStyles() {
    var style;
    if (document.getElementById('blp-bili-dedupe-style')) {
      return;
    }
    style = document.createElement('style');
    style.id = 'blp-bili-dedupe-style';
    style.textContent =
      '.blp-dedupe-representative{' +
      'box-shadow:inset 2px 0 0 rgba(255,102,153,.75)!important;' +
      'background:rgba(255,102,153,.06)!important;' +
      '}' +
      '.blp-dedupe-badge{' +
      'display:inline-block!important;' +
      'min-width:22px!important;' +
      'height:15px!important;' +
      'margin-left:4px!important;' +
      'padding:0 4px!important;' +
      'border:0!important;' +
      'border-radius:999px!important;' +
      'background:rgba(255,79,139,.78)!important;' +
      'color:#fff!important;' +
      'font-size:10px!important;' +
      'line-height:15px!important;' +
      'font-weight:700!important;' +
      'font-family:Arial,\"Microsoft YaHei\",sans-serif!important;' +
      'text-shadow:none!important;' +
      'box-shadow:none!important;' +
      'vertical-align:middle!important;' +
      '}' +
      '.blp-dedupe-player-suffix{' +
      'color:#ff77aa!important;' +
      'font-size:1.2em!important;' +
      'font-weight:900!important;' +
      'text-shadow:0 0 3px #000,0 0 5px #000!important;' +
      '}';
    document.head.appendChild(style);
  }

  function mergedTooltip(group) {
    return t('已合并 ' + group.count + ' 条弹幕，示例：', 'Merged ' + group.count + ' messages · Example: ') + group.text;
  }

  function updateGroupBadge(group) {
    var rep;
    var badge;
    var baseText;
    var countText;
    if (!group || group.count <= 1) {
      return;
    }
    rep = getLiveRepresentative(group);
    if (!rep) {
      return;
    }
    ensureBadgeStyles();
    countText = ' x' + group.count;
    if (isPlayerDanmakuElement(rep)) {
      baseText = rep.getAttribute('data-blp-dedupe-original-text');
      if (!baseText) {
        baseText = getElementText(rep).replace(/\s*[x×]\d+$/i, '');
        rep.setAttribute('data-blp-dedupe-original-text', baseText);
      }
      if (rep.children && rep.children.length === 0) {
        rep.textContent = baseText + countText;
      } else {
        badge = rep.querySelector('.blp-dedupe-player-suffix');
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'blp-dedupe-player-suffix';
          badge.setAttribute('data-blp-dedupe-skip', '1');
          rep.appendChild(badge);
        }
        badge.textContent = countText;
      }
      rep.setAttribute('title', mergedTooltip(group));
      return;
    }
    if (group.count < config.chatBadgeMinCount) {
      return;
    }
    if (rep.classList) {
      rep.classList.add('blp-dedupe-representative');
    }
    badge = rep.querySelector('.blp-dedupe-badge');
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'blp-dedupe-badge';
      badge.setAttribute('data-blp-dedupe-skip', '1');
      rep.appendChild(badge);
    }
    badge.textContent = 'x' + group.count;
    rep.setAttribute('title', mergedTooltip(group));
  }

  function rememberGroup(group) {
    var i;
    state.keyOrder.push(group.storeKey);
    if (state.keyOrder.length > config.similarScanLimit * 2) {
      for (i = 0; i < state.keyOrder.length - config.similarScanLimit; i += 1) {
        if (state.groups[state.keyOrder[i]] && Date.now() - state.groups[state.keyOrder[i]].last > config.windowMs) {
          delete state.groups[state.keyOrder[i]];
        }
      }
      state.keyOrder = state.keyOrder.slice(-config.similarScanLimit);
    }
  }

  function findGroup(key, now, scope) {
    var storeKey = scope + '|' + key;
    var group = state.groups[storeKey];
    var i;
    var candidateKey;
    var candidate;
    if (group && now - group.last <= config.exactMemoryMs) {
      return group;
    }
    if (!config.mergeSimilar) {
      return null;
    }
    for (i = state.keyOrder.length - 1; i >= 0 && i >= state.keyOrder.length - config.similarScanLimit; i -= 1) {
      candidateKey = state.keyOrder[i];
      candidate = state.groups[candidateKey];
      if (candidate && candidate.scope === scope && now - candidate.last <= config.windowMs && isSimilarKey(key, candidate.key)) {
        return candidate;
      }
    }
    return null;
  }

  function registerGroup(key, text, item, now, scope) {
    var storeKey = scope + '|' + key;
    var group = findGroup(key, now, scope);
    var rep;
    if (!group) {
      group = {
        key: key,
        storeKey: storeKey,
        scope: scope,
        text: text,
        rep: item,
        count: 1,
        first: now,
        last: now,
        exact: true
      };
      state.groups[storeKey] = group;
      rememberGroup(group);
      return {
        group: group,
        hide: false
      };
    }
    group.count += 1;
    group.last = now;
    rep = getLiveRepresentative(group);
    if (!rep) {
      group.rep = item;
      updateGroupBadge(group);
      return {
        group: group,
        hide: false
      };
    }
    updateGroupBadge(group);
    return {
      group: group,
      hide: group.count > config.maxRepeats
    };
  }

  function restoreReusedVideoItem(item) {
    var suffix;
    if (!item) {
      return;
    }
    item.removeAttribute('data-blp-dedupe-hidden');
    item.removeAttribute('data-blp-dedupe-key');
    item.removeAttribute('data-blp-dedupe-seen');
    item.removeAttribute('data-blp-dedupe-original-text');
    item.removeAttribute('title');
    item.style.removeProperty('display');
    item.style.removeProperty('visibility');
    item.style.removeProperty('opacity');
    item.style.removeProperty('pointer-events');
    item.style.removeProperty('filter');
    if (item.classList) {
      item.classList.remove('blp-dedupe-representative');
    }
    suffix = item.querySelector ? item.querySelector('.blp-dedupe-player-suffix') : null;
    if (suffix && suffix.parentNode) {
      suffix.parentNode.removeChild(suffix);
    }
  }

  function markHidden(item, key, text, group) {
    var target = getHideTarget(item);
    if (!target || target.getAttribute('data-blp-dedupe-hidden') === '1') {
      return;
    }
    target.setAttribute('data-blp-dedupe-hidden', '1');
    target.setAttribute('data-blp-dedupe-key', key);
    target.setAttribute('title', t('已隐藏重复弹幕：', 'Hidden duplicate: ') + text);
    if (config.hideMode === 'fade') {
      target.style.opacity = '0.18';
      target.style.filter = 'grayscale(1)';
    } else {
      target.style.setProperty('display', 'none', 'important');
      target.style.setProperty('visibility', 'hidden', 'important');
      target.style.setProperty('opacity', '0', 'important');
      target.style.setProperty('pointer-events', 'none', 'important');
    }
    state.hidden += 1;
    state.merged += 1;
    updateGroupBadge(group);
    updatePanel();
  }

  function shouldHide(key, now) {
    var bucket = state.seen[key];
    var recent = [];
    var i;
    if (!bucket) {
      bucket = [];
      state.seen[key] = bucket;
    }
    for (i = 0; i < bucket.length; i += 1) {
      if (now - bucket[i] <= config.windowMs) {
        recent.push(bucket[i]);
      }
    }
    recent.push(now);
    state.seen[key] = recent;
    if (state.hiddenKeys[key] && now - state.hiddenKeys[key] <= config.cooldownMs) {
      state.hiddenKeys[key] = now;
      return true;
    }
    if (recent.length > config.maxRepeats) {
      state.hiddenKeys[key] = now;
      return true;
    }
    return false;
  }

  function scanItem(item) {
    var text;
    var key;
    var now;
    var result;
    var isVideo;
    var lastKey;
    var scope;
    if (!config.enabled || !item) {
      return;
    }
    isVideo = isPlayerDanmakuElement(item);
    text = extractText(item);
    key = normalizeText(text);
    if (!key || key.length < config.minLength) {
      return;
    }
    lastKey = item.getAttribute('data-blp-dedupe-last-key') || '';
    if (item.getAttribute('data-blp-dedupe-hidden') === '1') {
      if (!isVideo || !lastKey || lastKey === key) {
        return;
      }
      restoreReusedVideoItem(item);
    }
    if (isVideo && !isActivePlayerDanmaku(item)) {
      return;
    }
    if (item.getAttribute('data-blp-dedupe-seen') === '1' && (!isVideo || lastKey === key)) {
      return;
    }
    item.setAttribute('data-blp-dedupe-seen', '1');
    item.setAttribute('data-blp-dedupe-last-key', key);
    if (isVideo) {
      item.setAttribute('data-blp-dedupe-original-text', text.replace(/\s*[x×]\d+$/i, ''));
    }
    state.scanned += 1;
    now = Date.now();
    scope = isVideo ? 'video' : 'chat';
    result = registerGroup(key, text, item, now, scope);
    if (result.hide) {
      markHidden(item, result.group.key, text, result.group);
    } else {
      updateGroupBadge(result.group);
      updatePanel();
    }
  }

  function scanRoot(root) {
    var list;
    var i;
    var j;
    var item;
    if (!isElement(root)) {
      return;
    }
    if (matchesAny(root, itemSelectors)) {
      if (config.scanVideoOverlay || !isPlayerDanmakuElement(root)) {
        scanItem(root);
      }
    } else if (config.scanVideoOverlay && (matchesAny(root, videoItemSelectors) || isLikelyVideoDanmaku(root))) {
      scanItem(root);
    }
    for (i = 0; i < itemSelectors.length; i += 1) {
      try {
        list = root.querySelectorAll(itemSelectors[i]);
        for (j = 0; j < list.length; j += 1) {
          item = closestItem(list[j]) || list[j];
          if (config.scanVideoOverlay || !isPlayerDanmakuElement(item)) {
            scanItem(item);
          }
        }
      } catch (e) {}
    }
    if (config.scanVideoOverlay) {
      for (i = 0; i < videoItemSelectors.length; i += 1) {
        try {
          list = root.querySelectorAll(videoItemSelectors[i]);
          for (j = 0; j < list.length; j += 1) {
            scanItem(list[j]);
          }
        } catch (e2) {}
      }
      scanPlayerAreas(root);
    }
  }

  function scanPlayerAreas(root) {
    var containers = [];
    var list;
    var nodes;
    var i;
    var j;
    var el;
    if (!isElement(root)) {
      return;
    }
    if (matchesAny(root, playerContainerSelectors)) {
      containers.push(root);
    }
    for (i = 0; i < playerContainerSelectors.length; i += 1) {
      try {
        list = root.querySelectorAll(playerContainerSelectors[i]);
        for (j = 0; j < list.length && containers.length < 12; j += 1) {
          containers.push(list[j]);
        }
      } catch (e) {}
    }
    for (i = 0; i < containers.length; i += 1) {
      try {
        nodes = containers[i].querySelectorAll('div,span,p');
        for (j = 0; j < nodes.length && j < 800; j += 1) {
          el = nodes[j];
          if (isLikelyVideoDanmaku(el)) {
            scanItem(el);
          }
        }
      } catch (e2) {}
    }
  }

  function cleanup() {
    var now = Date.now();
    var key;
    var arr;
    var keep;
    var i;
    for (key in state.seen) {
      if (Object.prototype.hasOwnProperty.call(state.seen, key)) {
        arr = state.seen[key];
        keep = [];
        for (i = 0; i < arr.length; i += 1) {
          if (now - arr[i] <= config.windowMs) {
            keep.push(arr[i]);
          }
        }
        if (keep.length) {
          state.seen[key] = keep;
        } else {
          delete state.seen[key];
        }
      }
    }
    for (key in state.hiddenKeys) {
      if (Object.prototype.hasOwnProperty.call(state.hiddenKeys, key)) {
        if (now - state.hiddenKeys[key] > config.cooldownMs) {
          delete state.hiddenKeys[key];
        }
      }
    }
    for (key in state.groups) {
      if (Object.prototype.hasOwnProperty.call(state.groups, key)) {
        if (now - state.groups[key].last > Math.max(config.windowMs, config.exactMemoryMs)) {
          delete state.groups[key];
        }
      }
    }
  }

  function qualityLabel(text) {
    var value = String(text || '')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    var match;
    if (!value || value.length > 50 || /(?:\u7ebf\u8def|flv|hevc|avc|mp4)/i.test(value)) {
      return '';
    }
    match = value.match(/(?:8K|4K|2K|1080P|720P|480P|360P)\s*(?:\u539f\u753b|\u539f\u756b|\u84dd\u5149|\u85cd\u5149|\u8d85\u6e05|\u9ad8\u6e05|\u6d41\u7545)?(?:\s*[\(\uff08][^\)\uff09]{1,16}[\)\uff09])?/i);
    if (!match) {
      match = value.match(/(?:\u539f\u753b|\u539f\u756b|\u84dd\u5149|\u85cd\u5149|\u8d85\u6e05|\u9ad8\u6e05|\u6d41\u7545)(?:\s*[\(\uff08][^\)\uff09]{1,16}[\)\uff09])?/i);
    }
    return match ? match[0].replace(/\u539f\u756b/g, '\u539f\u753b').replace(/\u85cd\u5149/g, '\u84dd\u5149').trim() : '';
  }

  function qualityKey(text) {
    return qualityLabel(text)
      .replace(/\uff08/g, '(')
      .replace(/\uff09/g, ')')
      .replace(/\s+/g, '')
      .toUpperCase();
  }

  function qualityBaseKey(text) {
    return qualityKey(text).replace(/\([^)]*\)$/g, '');
  }

  function elementOwnText(el) {
    var text = '';
    var i;
    var node;
    if (!el) {
      return '';
    }
    for (i = 0; i < el.childNodes.length; i += 1) {
      node = el.childNodes[i];
      if (node.nodeType === 3) {
        text += node.nodeValue || '';
      }
    }
    return text.trim() || getElementText(el);
  }

  function isQualityElement(el) {
    if (!isElement(el) || !el.isConnected || el.getAttribute('data-blp-dedupe-skip') === '1') {
      return false;
    }
    return !!qualityLabel(elementOwnText(el));
  }

  function isVisibleQualityElement(el) {
    var rect;
    var style;
    try {
      rect = el.getBoundingClientRect();
      style = window.getComputedStyle(el);
      return rect.width > 4 && rect.height > 4 && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0.02;
    } catch (e) {
      return false;
    }
  }

  function elementClassText(el) {
    var value;
    if (!el) {
      return '';
    }
    value = el.className;
    if (typeof value === 'string') {
      return value.toLowerCase();
    }
    if (value && typeof value.baseVal === 'string') {
      return value.baseVal.toLowerCase();
    }
    return '';
  }

  function hasAncestorClass(el, pattern, limit) {
    var current = el;
    var count = 0;
    while (current && count < (limit || 5)) {
      if (pattern.test(elementClassText(current))) {
        return true;
      }
      current = current.parentElement;
      count += 1;
    }
    return false;
  }

  function isQualityTriggerElement(el) {
    var className;
    if (!isQualityElement(el) || !isVisibleQualityElement(el)) {
      return false;
    }
    className = elementClassText(el);
    if (/(list-it|quality-option|quality-item|menu-item|panel)/.test(className)) {
      return false;
    }
    if (/(selected-qn|current-qn|quality-text|quality-result|quality-btn)/.test(className)) {
      return true;
    }
    return hasAncestorClass(el, /(quality-wrap|quality-control|quality-btn)/, 4) &&
      !hasAncestorClass(el, /(quality-panel|quality-menu|popover|panel)/, 3);
  }

  function isQualityOptionElement(el) {
    var className;
    if (!isQualityElement(el) || !isVisibleQualityElement(el)) {
      return false;
    }
    className = elementClassText(el);
    if (/(selected-qn|current-qn|quality-result)/.test(className)) {
      return false;
    }
    if (/(list-it|quality-option|quality-item|menu-item)/.test(className)) {
      return true;
    }
    return /^(BUTTON|LI|A)$/.test(el.tagName) &&
      hasAncestorClass(el, /(quality-panel|quality-menu|popover|panel)/, 5);
  }

  function qualityTriggerScore(el) {
    var className;
    var rect;
    var score = 0;
    if (!isQualityTriggerElement(el)) {
      return -1;
    }
    className = elementClassText(el);
    if (/selected-qn/.test(className)) {
      score += 400;
    }
    if (/(current-qn|quality-text|quality-result|quality-btn)/.test(className)) {
      score += 220;
    }
    if (hasAncestorClass(el, /(quality-wrap|quality-control)/, 4)) {
      score += 160;
    }
    if (el.children.length === 0) {
      score += 30;
    }
    try {
      rect = el.getBoundingClientRect();
      if (rect.top > window.innerHeight * 0.45) {
        score += 40;
      }
    } catch (e) {}
    return score;
  }

  function qualityOptionScore(el, wantedKey, wantedBaseKey) {
    var key;
    var className;
    var score = 0;
    if (!isQualityOptionElement(el)) {
      return -1;
    }
    key = qualityKey(elementOwnText(el));
    if (!key) {
      return -1;
    }
    if (wantedKey && key !== wantedKey && qualityBaseKey(key) !== wantedBaseKey) {
      return -1;
    }
    className = elementClassText(el);
    if (/list-it/.test(className)) {
      score += 300;
    }
    if (/(quality-option|quality-item|menu-item)/.test(className)) {
      score += 220;
    }
    if (hasAncestorClass(el, /(quality-panel|quality-menu|popover|panel)/, 5)) {
      score += 100;
    }
    if (key === wantedKey) {
      score += 200;
    } else if (qualityBaseKey(key) === wantedBaseKey) {
      score += 80;
    }
    if (el.children.length === 0) {
      score += 20;
    }
    return score;
  }

  function collectQualityRoots() {
    var roots = [document];
    var seen = [];
    var index = 0;
    var root;
    var hosts;
    var i;
    while (index < roots.length && roots.length < 80) {
      root = roots[index];
      index += 1;
      if (!root || seen.indexOf(root) !== -1) {
        continue;
      }
      seen.push(root);
      try {
        hosts = root.querySelectorAll('*');
        for (i = 0; i < hosts.length && i < 12000; i += 1) {
          if (hosts[i].shadowRoot && roots.indexOf(hosts[i].shadowRoot) === -1) {
            roots.push(hosts[i].shadowRoot);
          }
        }
      } catch (e) {}
    }
    for (i = 0; i < trackedShadowRoots.length; i += 1) {
      if (trackedShadowRoots[i] && trackedShadowRoots[i].host && trackedShadowRoots[i].host.isConnected && roots.indexOf(trackedShadowRoots[i]) === -1) {
        roots.push(trackedShadowRoots[i]);
      }
    }
    return roots;
  }

  function findQualityElement(wantedKey, includeHidden) {
    var roots = collectQualityRoots();
    var selectors = 'button,li,a,span,div';
    var best = null;
    var bestScore = -1;
    var list;
    var score;
    var i;
    var j;
    for (i = 0; i < roots.length; i += 1) {
      try {
        list = roots[i].querySelectorAll(selectors);
        for (j = 0; j < list.length && j < 10000; j += 1) {
          score = qualityOptionScore(list[j], wantedKey, qualityBaseKey(wantedKey));
          if (score > bestScore) {
            best = list[j];
            bestScore = score;
          }
        }
      } catch (e) {}
    }
    return best;
  }

  function findQualityElementByBase(wantedBaseKey, includeHidden) {
    var roots = collectQualityRoots();
    var list;
    var el;
    var score;
    var best = null;
    var bestScore = -1;
    var i;
    var j;
    for (i = 0; i < roots.length; i += 1) {
      try {
        list = roots[i].querySelectorAll('button,li,a,span,div');
        for (j = 0; j < list.length && j < 10000; j += 1) {
          el = list[j];
          if (qualityBaseKey(elementOwnText(el)) !== wantedBaseKey) {
            continue;
          }
          score = qualityOptionScore(el, '', wantedBaseKey);
          if (score > bestScore) {
            best = el;
            bestScore = score;
          }
        }
      } catch (e) {}
    }
    return best;
  }

  function visibleQualityChoiceCount() {
    var roots = collectQualityRoots();
    var labels = {};
    var list;
    var label;
    var i;
    var j;
    for (i = 0; i < roots.length; i += 1) {
      try {
        list = roots[i].querySelectorAll('button,li,a,span,div');
        for (j = 0; j < list.length && j < 10000; j += 1) {
          if (!isQualityOptionElement(list[j])) {
            continue;
          }
          label = qualityBaseKey(elementOwnText(list[j]));
          if (label) {
            labels[label] = true;
          }
        }
      } catch (e) {}
    }
    return Object.keys(labels).length;
  }

  function findCurrentQualityElement() {
    var roots = collectQualityRoots();
    var best = null;
    var bestScore = -1;
    var list;
    var score;
    var i;
    var j;
    for (i = 0; i < roots.length; i += 1) {
      try {
        list = roots[i].querySelectorAll('button,li,a,span,div');
        for (j = 0; j < list.length && j < 10000; j += 1) {
          score = qualityTriggerScore(list[j]);
          if (score > bestScore) {
            best = list[j];
            bestScore = score;
          }
        }
      } catch (e) {}
    }
    return best;
  }

  function currentQualityElement() {
    var current;
    if (state.qualityTriggerRef && state.qualityTriggerRef.isConnected && isVisibleQualityElement(state.qualityTriggerRef)) {
      if (isQualityTriggerElement(state.qualityTriggerRef)) {
        state.qualityLastKnownLabel = qualityLabel(elementOwnText(state.qualityTriggerRef)) || state.qualityLastKnownLabel;
        return state.qualityTriggerRef;
      }
    }
    current = findCurrentQualityElement();
    state.qualityTriggerRef = current;
    if (current) {
      state.qualityLastKnownLabel = qualityLabel(elementOwnText(current)) || state.qualityLastKnownLabel;
    }
    return state.qualityTriggerRef;
  }

  function rememberQualityChoice(label, optionRef) {
    var normalized = qualityLabel(label);
    if (!normalized) {
      return;
    }
    config.qualityTarget = normalized;
    config.qualityLockEnabled = true;
    state.qualityOptionRef = optionRef || state.qualityOptionRef;
    state.qualityLastResult = 'locked';
    saveConfig();
    updatePanel();
  }

  function clickQualityElement(el) {
    if (!el) {
      return false;
    }
    try {
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true, view: window }));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, composed: true, view: window }));
      el.click();
      return true;
    } catch (e) {
      return false;
    }
  }

  function revealPlayerControls() {
    var roots = collectQualityRoots();
    var player = null;
    var rect;
    var options;
    var i;
    var PointerCtor;
    for (i = 0; i < roots.length; i += 1) {
      try {
        player = roots[i].querySelector('#live-player, #live-player-ctnr, .live-player-mounter');
      } catch (e0) {
        player = null;
      }
      if (player && player.isConnected) {
        break;
      }
    }
    if (!player) {
      return false;
    }
    try {
      rect = player.getBoundingClientRect();
      options = {
        bubbles: true,
        composed: true,
        view: window,
        clientX: Math.round(rect.left + rect.width * 0.55),
        clientY: Math.round(rect.top + rect.height * 0.55)
      };
      player.dispatchEvent(new MouseEvent('mouseenter', options));
      player.dispatchEvent(new MouseEvent('mousemove', options));
      PointerCtor = window.PointerEvent || window.MouseEvent;
      player.dispatchEvent(new PointerCtor('pointermove', options));
      return true;
    } catch (e1) {
      return false;
    }
  }

  function retryQualityAfterReveal() {
    if (!revealPlayerControls()) {
      state.qualityLastResult = 'controls-hidden';
      updatePanel();
      return;
    }
    state.qualityApplying = true;
    state.qualityLastResult = 'revealing-controls';
    updatePanel();
    window.clearTimeout(state.qualityRevealTimer);
    state.qualityRevealTimer = window.setTimeout(function () {
      state.qualityApplying = false;
      state.qualityTriggerRef = null;
      applyLockedQuality(true, false);
    }, 260);
  }

  function finishQualityApply(result, option) {
    if (option) {
      state.qualityOptionRef = option;
    }
    state.qualityLastResult = result;
    state.qualityApplying = false;
    state.qualityTriggerRef = findCurrentQualityElement() || state.qualityTriggerRef;
    updatePanel();
  }

  function qualityMatchesTarget(label, wantedKey, wantedBaseKey) {
    var currentKey = qualityKey(label);
    if (!currentKey) {
      return false;
    }
    return currentKey === wantedKey || qualityBaseKey(currentKey) === wantedBaseKey;
  }

  function verifyLockedQuality(wantedKey, wantedBaseKey, option, attempt) {
    var delays = [320, 850, 1600];
    window.clearTimeout(state.qualityApplyTimer);
    state.qualityApplyTimer = window.setTimeout(function () {
      var current = findCurrentQualityElement();
      state.qualityTriggerRef = current || state.qualityTriggerRef;
      if (current && qualityMatchesTarget(elementOwnText(current), wantedKey, wantedBaseKey)) {
        finishQualityApply('restored', option);
        return;
      }
      if (attempt + 1 < delays.length) {
        verifyLockedQuality(wantedKey, wantedBaseKey, option, attempt + 1);
        return;
      }
      finishQualityApply('verify-failed', option);
    }, delays[attempt]);
  }

  function selectLockedQualityOption(wantedKey, wantedBaseKey, attempt) {
    var delays = [180, 450, 900, 1500];
    var option = null;
    window.clearTimeout(state.qualityApplyTimer);
    state.qualityApplyTimer = window.setTimeout(function () {
      if (state.qualityOptionRef && state.qualityOptionRef.isConnected && qualityKey(elementOwnText(state.qualityOptionRef)) === wantedKey) {
        option = state.qualityOptionRef;
      }
      if (!option || !isVisibleQualityElement(option)) {
        option = findQualityElement(wantedKey, false);
      }
      if (!option) {
        option = findQualityElementByBase(wantedBaseKey, false);
      }
      if (option && clickQualityElement(option)) {
        verifyLockedQuality(wantedKey, wantedBaseKey, option, 0);
        return;
      }
      if (attempt + 1 < delays.length) {
        selectLockedQualityOption(wantedKey, wantedBaseKey, attempt + 1);
        return;
      }
      finishQualityApply('not-found', null);
    }, delays[attempt]);
  }

  function applyLockedQuality(force, revealMissing) {
    var wantedKey;
    var wantedBaseKey;
    var current;
    var currentKey;
    var option;
    var trigger;
    var now = Date.now();
    if (document.hidden || !document.hasFocus() || !config.qualityLockEnabled || !config.qualityTarget || state.qualityApplying) {
      return;
    }
    if (!force && now - state.qualityLastAppliedAt < 900) {
      return;
    }
    wantedKey = qualityKey(config.qualityTarget);
    wantedBaseKey = qualityBaseKey(config.qualityTarget);
    current = currentQualityElement();
    currentKey = current ? qualityKey(elementOwnText(current)) : '';
    if (qualityMatchesTarget(currentKey, wantedKey, wantedBaseKey)) {
      state.qualityLastResult = 'locked';
      updatePanel();
      return;
    }
    if (!current) {
      if (revealMissing) {
        retryQualityAfterReveal();
        return;
      }
      state.qualityLastResult = qualityMatchesTarget(state.qualityLastKnownLabel, wantedKey, wantedBaseKey) ?
        'locked-controls-hidden' : 'controls-hidden';
      updatePanel();
      return;
    }
    state.qualityApplying = true;
    state.qualityLastAppliedAt = now;
    trigger = current;
    option = findQualityElement(wantedKey, false) || findQualityElementByBase(wantedBaseKey, false);
    if (!option) {
      clickQualityElement(trigger);
    }
    selectLockedQualityOption(wantedKey, wantedBaseKey, 0);
  }

  function installQualityClickCapture() {
    document.addEventListener('click', function (event) {
      var path;
      var i;
      var el;
      var label;
      var choicesVisible;
      var trigger;
      if (state.qualityApplying) {
        return;
      }
      path = event.composedPath ? event.composedPath() : [event.target];
      choicesVisible = visibleQualityChoiceCount();
      trigger = currentQualityElement();
      for (i = 0; i < path.length; i += 1) {
        el = path[i];
        if (!isQualityElement(el)) {
          continue;
        }
        label = qualityLabel(elementOwnText(el));
        if (!isQualityOptionElement(el) || choicesVisible < 2) {
          state.qualityTriggerRef = trigger || el;
          return;
        }
        state.qualityClickAt = Date.now();
        window.setTimeout(function (chosenLabel, chosenEl) {
          return function () {
            var visibleCurrent = findCurrentQualityElement();
            if (visibleCurrent && qualityBaseKey(elementOwnText(visibleCurrent)) === qualityBaseKey(chosenLabel)) {
              rememberQualityChoice(chosenLabel, chosenEl);
              state.qualityTriggerRef = visibleCurrent;
            }
          };
        }(label, el), 650);
        break;
      }
    }, true);
  }

  function updateQualityTimer() {
    if (state.qualityTimer) {
      window.clearInterval(state.qualityTimer);
    }
    state.qualityTimer = window.setInterval(function () {
      if (!document.hidden && document.hasFocus()) {
        applyLockedQuality(false);
      }
    }, config.qualityCheckMs);
  }

  function isQualityMutationTarget(node) {
    var current = node && node.nodeType === 1 ? node : (node ? node.parentElement : null);
    var count = 0;
    while (current && count < 14) {
      if (current.id === 'blp-bili-danmaku-deduper-panel') {
        return false;
      }
      if (current.id === 'live-player' || current.id === 'live-player-ctnr' ||
          /(quality-wrap|selected-qn|quality-panel|quality-menu|control-area)/.test(elementClassText(current))) {
        return true;
      }
      current = current.parentElement;
      count += 1;
    }
    return false;
  }

  function scheduleQualityCheck(delay) {
    if (document.hidden || !document.hasFocus() || !config.qualityLockEnabled || !config.qualityTarget) {
      return;
    }
    window.clearTimeout(state.qualityMutationTimer);
    state.qualityMutationTimer = window.setTimeout(function () {
      state.qualityTriggerRef = null;
      applyLockedQuality(true);
    }, typeof delay === 'number' ? delay : 80);
  }

  function restoreQualityAfterForeground() {
    var delays = [150, 900, 2200, 4500];
    var i;
    for (i = 0; i < delays.length; i += 1) {
      window.setTimeout(function () {
        if (!document.hidden && document.hasFocus()) {
          state.qualityTriggerRef = null;
          applyLockedQuality(true, true);
        }
      }, delays[i]);
    }
  }

  function language() {
    if (config.language !== 'auto') return config.language;
    return /^zh(-|$)/i.test(navigator.language) ? 'zh' : 'en';
  }

  function t(zh, en) {
    return language() === 'zh' ? zh : en;
  }

  // Keep Bilibili's original labels as option values for matching and storage.
  function qualityName(label) {
    if (!label) return t('选择锁定画质', 'Choose stream quality');
    if (language() === 'zh') return label;
    return label.replace(/原画|原畫/g, 'Source').replace(/蓝光|藍光/g, 'Blu-ray')
      .replace(/超清/g, 'Super HD').replace(/高清/g, 'HD').replace(/流畅/g, 'Smooth')
      .replace(/高帧率/g, 'High FPS').replace(/（/g, ' (').replace(/）/g, ')');
  }

  function qualityStatus() {
    if (!config.qualityLockEnabled) return '';
    return {
      waiting: config.qualityTarget ? t('等待检查画质', 'Waiting to check quality') : t('等待选择画质', 'Waiting for a quality selection'),
      selected: t('已选择画质', 'Quality selected'),
      locked: t('画质与选择一致', 'Quality matches your selection'),
      'controls-hidden': t('未找到播放器控件', 'Player controls unavailable'),
      'locked-controls-hidden': t('控件已隐藏，上次画质符合选择', 'Controls hidden · Last quality matched'),
      'revealing-controls': t('正在显示播放器控件…', 'Showing player controls…'),
      restored: t('已恢复画质', 'Quality restored'),
      'verify-failed': t('无法确认画质是否已恢复', 'Could not verify stream quality'),
      'not-found': t('未找到所选画质', 'Selected quality unavailable')
    }[state.qualityLastResult] || '';
  }

  function languageSelect() {
    var select = document.createElement('select');
    select.id = 'blp-language';
    select.setAttribute('aria-label', '语言 / Language');
    select.style.cssText = 'background:#252525;color:white;border:1px solid #777;border-radius:4px;font-size:12px;padding:3px;';
    select.add(new Option(t('跟随浏览器', 'Auto'), 'auto'));
    select.add(new Option('简体中文', 'zh'));
    select.add(new Option('English', 'en'));
    select.value = config.language;
    select.addEventListener('change', function () {
      config.language = select.value;
      saveConfig();
      Object.keys(state.groups).forEach(function (key) {
        var group = state.groups[key];
        var rep = getLiveRepresentative(group);
        if (rep && (rep.classList.contains('blp-dedupe-representative') || (group.scope === 'video' && group.count > 1))) {
          rep.title = mergedTooltip(group);
        }
      });
      state.panel.remove();
      state.panel = null;
      createPanel();
      document.getElementById('blp-language').focus();
    });
    return select;
  }

  function actionLabel(action) {
    switch (action) {
      case 'pause': return config.enabled ? t('暂停', 'Pause') : t('继续', 'Resume');
      case 'merge': return config.mergeSimilar ? t('相似合并', 'Similar matches') : t('精确合并', 'Exact matches');
      case 'overlay': return config.scanVideoOverlay ? t('关闭画面过滤', 'Disable on-screen filter') : t('开启画面过滤', 'Enable on-screen filter');
      case 'lock': return config.qualityLockEnabled ? t('关闭画质保持', 'Disable quality lock') : t('开启画质保持', 'Enable quality lock');
    }
  }

  function actionButton(action, handler) {
    var button = makeButton(actionLabel(action), handler);
    button.dataset.action = action;
    return button;
  }

  function makeButton(text, handler) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = text;
    btn.style.cssText = 'margin:4px 4px 0 0;padding:3px 6px;border:1px solid #777;border-radius:4px;background:#2b2b2b;color:#fff;cursor:pointer;font-size:12px;';
    btn.addEventListener('click', handler);
    return btn;
  }

  function removePanelTab() {
    if (state.panelTab && state.panelTab.parentNode) {
      state.panelTab.parentNode.removeChild(state.panelTab);
    }
    state.panelTab = null;
  }

  function createPanelTab() {
    var tab;
    if (state.panelTab || !document.body) {
      return;
    }
    tab = document.createElement('button');
    tab.type = 'button';
    tab.id = 'blp-bili-danmaku-deduper-tab';
    tab.setAttribute('data-blp-dedupe-skip', '1');
    tab.lang = language();
    tab.textContent = t('弹幕/画质', 'Chat / Quality');
    tab.title = t('打开弹幕去重与画质锁定面板（Alt+Shift+Q）', 'Open chat and quality controls (Alt+Shift+Q)');
    tab.style.cssText =
      'position:fixed;right:0;bottom:90px;z-index:2147483647;' +
      'padding:7px 9px;border:0;border-radius:6px 0 0 6px;' +
      'background:rgba(255,79,139,.92);color:#fff;cursor:pointer;' +
      'font:12px/1.2 Arial,"Microsoft YaHei",sans-serif;font-weight:700;' +
      'box-shadow:0 3px 12px rgba(0,0,0,.35);';
    tab.addEventListener('click', function () {
      config.showPanel = true;
      saveConfig();
      removePanelTab();
      createPanel();
    });
    document.body.appendChild(tab);
    state.panelTab = tab;
  }

  function hidePanel() {
    config.showPanel = false;
    saveConfig();
    if (state.panel && state.panel.parentNode) {
      state.panel.parentNode.removeChild(state.panel);
    }
    state.panel = null;
    createPanelTab();
  }

  function togglePanel() {
    if (state.panel) {
      hidePanel();
      return;
    }
    config.showPanel = true;
    saveConfig();
    removePanelTab();
    createPanel();
  }

  function updatePlayerSweep() {
    if (state.playerSweepTimer) {
      window.clearInterval(state.playerSweepTimer);
      state.playerSweepTimer = null;
    }
    if (config.scanVideoOverlay) {
      state.playerSweepTimer = window.setInterval(function () {
        scanPlayerAreas(document.body);
      }, config.videoSweepMs);
    }
  }

  function restoreOldPartialHides() {
    var nodes;
    var i;
    var el;
    try {
      nodes = document.querySelectorAll('.danmaku-item-right[data-blp-dedupe-hidden="1"]');
      for (i = 0; i < nodes.length; i += 1) {
        el = nodes[i];
        el.removeAttribute('data-blp-dedupe-hidden');
        el.removeAttribute('data-blp-dedupe-key');
        el.removeAttribute('data-blp-dedupe-seen');
        el.removeAttribute('data-blp-dedupe-last-key');
        el.style.removeProperty('display');
        el.style.removeProperty('visibility');
        el.style.removeProperty('opacity');
        el.style.removeProperty('pointer-events');
        el.style.removeProperty('filter');
      }
    } catch (e) {}
  }

  function createPanel() {
    var panel;
    var title;
    var body;
    var row;
    var qualityRow;
    var qualitySelect;
    var qualityOptions;
    var option;
    var i;
    if (!config.showPanel || state.panel || !document.body) {
      if (!config.showPanel) {
        createPanelTab();
      }
      return;
    }
    removePanelTab();
    panel = document.createElement('div');
    panel.lang = language();
    panel.id = 'blp-bili-danmaku-deduper-panel';
    panel.setAttribute('data-blp-dedupe-skip', '1');
    panel.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;box-sizing:border-box;width:min(292px,calc(100vw - 24px));max-height:calc(100vh - 24px);overflow:auto;background:rgba(20,20,20,.88);color:#fff;font:12px/1.45 Arial,"Microsoft YaHei",sans-serif;padding:9px 10px;border-radius:8px;box-shadow:0 4px 20px rgba(0,0,0,.35);';
    title = document.createElement('div');
    title.style.cssText = 'display:flex;align-items:center;justify-content:space-between;font-weight:bold;margin-bottom:4px;';
    title.textContent = 'BiliLive Plus';
    title.appendChild(languageSelect());
    body = document.createElement('div');
    body.id = 'blp-bili-danmaku-deduper-body';
    qualityRow = document.createElement('div');
    qualityRow.setAttribute('data-blp-dedupe-skip', '1');
    qualityRow.style.cssText = 'display:flex;gap:5px;align-items:center;margin-top:6px;';
    qualitySelect = document.createElement('select');
    qualitySelect.id = 'blp-bili-quality-select';
    qualitySelect.setAttribute('data-blp-dedupe-skip', '1');
    qualitySelect.title = t('选择返回前台后要恢复的画质', 'Quality to restore when you return to this tab');
    qualitySelect.setAttribute('aria-label', qualitySelect.title);
    qualitySelect.style.cssText =
      'min-width:0;flex:1;height:27px;padding:2px 4px;border:1px solid #777;' +
      'border-radius:4px;background:#252525;color:#fff;font-size:12px;';
    qualityOptions = ['', '1080P 原画（高帧率）', '1080P 原画', '1080P 蓝光', '720P 超清', '原画'];
    for (i = 0; i < qualityOptions.length; i += 1) {
      var option = new Option(qualityName(qualityOptions[i]), qualityOptions[i]);
      if (qualityKey(config.qualityTarget) === qualityKey(option.value)) {
        option.selected = true;
      }
      qualitySelect.appendChild(option);
    }
    qualitySelect.addEventListener('change', function () {
      if (!qualitySelect.value) {
        return;
      }
      config.qualityTarget = qualitySelect.value;
      config.qualityLockEnabled = true;
      state.qualityOptionRef = null;
      state.qualityTriggerRef = null;
      state.qualityLastResult = 'selected';
      saveConfig();
      updatePanel();
      applyLockedQuality(true, true);
    });
    qualityRow.appendChild(qualitySelect);
    row = document.createElement('div');
    row.appendChild(actionButton('pause', function () {
      config.enabled = !config.enabled;
      saveConfig();
      updatePanel();
    }));
    row.appendChild(makeButton(t('少保留', 'Keep fewer'), function () {
      config.maxRepeats = Math.max(1, config.maxRepeats - 1);
      saveConfig();
      updatePanel();
    }));
    row.appendChild(makeButton(t('多保留', 'Keep more'), function () {
      config.maxRepeats += 1;
      saveConfig();
      updatePanel();
    }));
    row.appendChild(actionButton('merge', function () {
      config.mergeSimilar = !config.mergeSimilar;
      saveConfig();
      updatePanel();
    }));
    row.appendChild(actionButton('overlay', function () {
      config.scanVideoOverlay = !config.scanVideoOverlay;
      saveConfig();
      updatePlayerSweep();
      if (config.scanVideoOverlay) {
        scanRoot(document.body);
      }
      updatePanel();
    }));
    row.appendChild(actionButton('lock', function () {
      config.qualityLockEnabled = !config.qualityLockEnabled;
      saveConfig();
      if (config.qualityLockEnabled) {
        applyLockedQuality(true, true);
      }
      updatePanel();
    }));
    row.appendChild(makeButton(t('应用画质', 'Apply quality'), function () {
      var current = currentQualityElement();
      var label = current ? qualityLabel(elementOwnText(current)) : '';
      if (config.qualityTarget) {
        state.qualityOptionRef = null;
        state.qualityTriggerRef = null;
        applyLockedQuality(true, true);
      } else if (label) {
        rememberQualityChoice(label, null);
        state.qualityTriggerRef = current;
      } else {
        state.qualityLastResult = 'controls-hidden';
        updatePanel();
      }
    }));
    row.appendChild(makeButton(t('收起', 'Collapse'), hidePanel));
    panel.appendChild(title);
    panel.appendChild(body);
    panel.appendChild(qualityRow);
    panel.appendChild(row);
    document.body.appendChild(panel);
    state.panel = panel;
    updatePanel();
  }

  function updatePanel() {
    var body;
    var qualitySelect;
    if (!state.panel) {
      return;
    }
    body = document.getElementById('blp-bili-danmaku-deduper-body');
    if (body) {
      body.style.whiteSpace = 'pre-line';
      body.textContent = [
        (config.enabled ? t('运行中', 'Active') : t('已暂停', 'Paused')) + t(' · 扫描 ', ' · Scanned ') + state.scanned +
          t(' / 隐藏 ', ' / Hidden ') + state.hidden + t(' / 合并 ', ' / Merged ') + state.merged,
        t('每组保留 ', 'Keep ') + config.maxRepeats + t(' 条 · ', ' per group · ') +
          (config.mergeSimilar ? t('相似度 ≥ ', 'Similarity ≥ ') + Math.round(config.similarityThreshold * 100) + '%' : t('仅完全相同', 'Exact matches only')),
        t('画面弹幕过滤', 'On-screen filter: ') + (config.scanVideoOverlay ? t('已开启', 'On') : t('已关闭', 'Off')),
        t('画质保持', 'Quality lock: ') + (config.qualityLockEnabled ? t('已开启', 'On') : t('已关闭', 'Off')) +
          ' · ' + (config.qualityTarget ? qualityName(config.qualityTarget) : t('待选择', 'Not set')),
        qualityStatus()
      ].filter(Boolean).join('\n');
    }
    state.panel.querySelectorAll('button[data-action]').forEach(function (button) {
      button.textContent = actionLabel(button.dataset.action);
    });
    qualitySelect = document.getElementById('blp-bili-quality-select');
    if (qualitySelect && config.qualityTarget && qualitySelect.value !== config.qualityTarget) {
      // A room can offer more resolutions than the presets.
      var extra = qualitySelect.querySelector('[data-room-quality]');
      if (extra) extra.remove();
      qualitySelect.value = config.qualityTarget;
      if (!qualitySelect.value) {
        extra = new Option(qualityName(config.qualityTarget), config.qualityTarget, false, true);
        extra.setAttribute('data-room-quality', '');
        qualitySelect.add(extra);
      }
    }
  }

  function installObserver() {
    if (state.observer || !document.body) {
      return;
    }
    state.observer = new MutationObserver(function (records) {
      var i;
      var j;
      var nodes;
      var videoItem;
      var qualityChanged = false;
      for (i = 0; i < records.length; i += 1) {
        nodes = records[i].addedNodes;
        for (j = 0; j < nodes.length; j += 1) {
          scanRoot(nodes[j]);
        }
        if (config.scanVideoOverlay) {
          videoItem = closestVideoItem(records[i].target);
          if (videoItem) {
            scanItem(videoItem);
          }
        }
        if (!qualityChanged && isQualityMutationTarget(records[i].target)) {
          qualityChanged = true;
        }
      }
      if (qualityChanged) {
        scheduleQualityCheck(100);
      }
    });
    state.observer.observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true
    });
  }

  function boot() {
    saveConfig();
    restoreOldPartialHides();
    installQualityClickCapture();
    document.addEventListener('keydown', function (event) {
      if (event.altKey && event.shiftKey && String(event.key || '').toLowerCase() === 'q') {
        event.preventDefault();
        togglePanel();
      }
    }, true);
    createPanel();
    scanRoot(document.body);
    installObserver();
    state.sweepTimer = window.setInterval(function () {
      cleanup();
      scanRoot(document.body);
    }, 5000);
    updatePlayerSweep();
    updateQualityTimer();
    window.setTimeout(function () {
      applyLockedQuality(true, true);
    }, 1200);
    window.addEventListener('focus', function () {
      restoreQualityAfterForeground();
    }, true);
    window.addEventListener('pageshow', function () {
      restoreQualityAfterForeground();
    }, true);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        restoreQualityAfterForeground();
      }
    }, true);
    document.addEventListener('pointerdown', function () {
      if (config.qualityLockEnabled && config.qualityTarget) {
        window.setTimeout(function () {
          applyLockedQuality(true, false);
        }, 100);
      }
    }, true);
    window.addEventListener('online', function () {
      window.setTimeout(function () {
        applyLockedQuality(true, true);
      }, 500);
    });
    document.addEventListener('playing', function () {
      window.setTimeout(function () {
        applyLockedQuality(true, true);
      }, 500);
    }, true);
    document.addEventListener('loadedmetadata', function () {
      window.setTimeout(function () {
        applyLockedQuality(true, true);
      }, 500);
    }, true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
}());
