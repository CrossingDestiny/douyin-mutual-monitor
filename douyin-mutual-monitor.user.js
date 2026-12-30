// ==UserScript==
// @name         抖音互关取关检测
// @namespace    https://github.com/CrossingDestiny/douyin-mutual-monitor
// @version      1.1.0
// @description  网页端粉丝列表加载不全，改为读取抖音关注列表并本地备份：记录每个关注对象是否与你互相关注，对比历史找出原来互相关注、后来变成「已关注」的人（对方取关了你）以及改过名的人；保留昵称 / 抖音号 / 个人主页链接；新增「不再关注」名单标签页，可单独查看已不在关注列表的人；支持导入导出 JSON、CSV
// @author       CrossingDestiny
// @homepageURL  https://github.com/CrossingDestiny/douyin-mutual-monitor
// @supportURL   https://github.com/CrossingDestiny/douyin-mutual-monitor/issues
// @downloadURL  https://raw.githubusercontent.com/CrossingDestiny/douyin-mutual-monitor/main/douyin-mutual-monitor.user.js
// @updateURL    https://raw.githubusercontent.com/CrossingDestiny/douyin-mutual-monitor/main/douyin-mutual-monitor.meta.js
// @match        https://www.douyin.com/*
// @run-at       document-start
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @license      MIT
// ==/UserScript==

(function () {
  'use strict';

  /* ======================================================================
   * 0. 主世界注入脚本
   *    被动旁听页面自身的 XHR / fetch 响应，从中提取关注接口返回的完整字段
   *    （uid / sec_uid / 昵称 / 抖音号 / short_id）。只读不改，不伪造请求。
   *    该函数会被 toString() 后注入 <script>，必须完全自包含。
   * ==================================================================== */
  function pageScript() {
    var TAG = '__dyMutualMonitor';
    try { if (window.top !== window.self) return; } catch (e) { return; }

    function send(payload) {
      try {
        payload[TAG] = true;
        payload.dir = 'to-sandbox';
        window.postMessage(payload, '*');
      } catch (e) {}
    }

    if (window.__dyFansMonitorHooked) { send({ kind: 'ready' }); return; }
    window.__dyFansMonitorHooked = true;

    function isListUrl(u) {
      try {
        u = String(u || '');
        if (!/aweme|web\/api/i.test(u)) return false;
        if (/(follower|fans)/i.test(u)) return false;
        return /following/i.test(u);
      } catch (e) { return false; }
    }

    function toUser(raw) {
      try {
        if (!raw || typeof raw !== 'object') return null;
        var u = raw.user || raw.user_info || raw;
        if (!u || typeof u !== 'object') return null;
        var secUid = u.sec_uid || u.sec_user_id || '';
        var uid = u.uid || u.user_id || '';
        if (!secUid && !uid) return null;
        if (u.nickname == null && u.unique_id == null && u.short_id == null) return null;
        return {
          uid: String(uid || ''),
          secUid: String(secUid || ''),
          nickname: String(u.nickname == null ? '' : u.nickname),
          uniqueId: String(u.unique_id == null ? '' : u.unique_id),
          shortId: String(u.short_id == null ? '' : u.short_id),
          followStatus: u.follow_status != null ? u.follow_status : (u.followStatus != null ? u.followStatus : null),
          followerStatus: u.follower_status != null ? u.follower_status : (u.followerStatus != null ? u.followerStatus : null)
        };
      } catch (e) { return null; }
    }

    function extractList(json) {
      if (!json || typeof json !== 'object') return null;
      var keys = ['followings', 'following_list', 'follow_list', 'user_list', 'users'];
      var roots = [json];
      if (json.data && typeof json.data === 'object') roots.push(json.data);
      for (var r = 0; r < roots.length; r++) {
        var root = roots[r];
        if (Array.isArray(root)) {
          for (var k = 0; k < root.length; k++) if (toUser(root[k])) return root;
        } else if (root && typeof root === 'object') {
          for (var i = 0; i < keys.length; i++) {
            var arr = root[keys[i]];
            if (Array.isArray(arr)) {
              if (arr.length === 0) return arr;
              for (var j = 0; j < arr.length; j++) {
                if (toUser(arr[j])) return arr;
              }
            }
          }
        }
      }
      return null;
    }

    function extractPage(json) {
      if (!json || typeof json !== 'object') return null;
      var hasMore = null;
      if (Object.prototype.hasOwnProperty.call(json, 'has_more')) hasMore = !!json.has_more;
      else if (Object.prototype.hasOwnProperty.call(json, 'hasMore')) hasMore = !!json.hasMore;
      var statusCode = json.status_code != null ? json.status_code : (json.statusCode != null ? json.statusCode : null);
      var total = json.total != null ? json.total : null;
      var maxTime = json.max_time != null ? json.max_time : (json.maxTime != null ? json.maxTime : null);
      var looksLikeFans = hasMore !== null || total !== null || maxTime !== null || statusCode !== null;
      if (!looksLikeFans) return null;
      return {
        statusCode: statusCode,
        statusMsg: json.status_msg || json.statusMsg || '',
        hasMore: hasMore,
        maxTime: maxTime,
        total: total
      };
    }

    function handleJson(url, json) {
      try {
        var arr = extractList(json);
        var page = extractPage(json);
        if (arr === null && page === null) return;
        var users = [];
        if (arr) {
          for (var i = 0; i < arr.length; i++) {
            var u = toUser(arr[i]);
            if (u) users.push(u);
          }
        }
        send({
          kind: 'api', url: String(url || ''), users: users,
          page: page || { statusCode: null, hasMore: null, maxTime: null, total: null }
        });
      } catch (e) {}
    }

    /* ---- XHR hook ---- */
    try {
      var XP = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
      if (XP && !XP.__dyFansPatched) {
        var origOpen = XP.open;
        var origSend = XP.send;
        XP.open = function (method, url) {
          try {
            this.__dyFansUrl = (url == null ? '' : String(url));
            this.__dyFansIsFans = isListUrl(this.__dyFansUrl);
          } catch (e) {}
          return origOpen.apply(this, arguments);
        };
        XP.send = function () {
          try {
            var url = this.__dyFansUrl || '';
            if (this.__dyFansIsFans) {
              send({ kind: 'req', url: url });
              this.addEventListener('load', function () {
                try {
                  var json = null;
                  var rt = this.responseType;
                  if (rt === '' || rt === 'text') json = JSON.parse(this.responseText);
                  else if (rt === 'json') json = this.response;
                  if (json) handleJson(url, json);
                } catch (e) {}
              });
            }
          } catch (e) {}
          return origSend.apply(this, arguments);
        };
        XP.__dyFansPatched = true;
      }
    } catch (e) {}

    /* ---- fetch hook ---- */
    var origFetch = window.fetch;
    try {
      if (typeof origFetch === 'function' && !origFetch.__dyFansPatched) {
        var wrappedFetch = function (input, init) {
          var url = '';
          try {
            url = typeof input === 'string' ? input : (input && input.url ? input.url : String(input || ''));
          } catch (e) {}
          var p = origFetch.apply(this, arguments);
          try {
            if (isListUrl(url)) {
              send({ kind: 'req', url: url });
              p.then(function (res) {
                try {
                  if (!res || typeof res.clone !== 'function') return;
                  res.clone().text().then(function (text) {
                    try { handleJson(url, JSON.parse(text)); } catch (e) {}
                  }).catch(function () {});
                } catch (e) {}
              }).catch(function () {});
            }
          } catch (e) {}
          return p;
        };
        wrappedFetch.__dyFansPatched = true;
        window.fetch = wrappedFetch;
      }
    } catch (e) {}

    /* ---- 响应沙箱脚本的 hello 探测 ---- */
    try {
      window.addEventListener('message', function (ev) {
        var d = ev.data;
        if (!d || d[TAG] !== true || d.dir !== 'to-page') return;
        if (d.kind === 'hello') send({ kind: 'ready' });
      });
    } catch (e) {}

    send({ kind: 'ready' });
  }

  /* ======================================================================
   * 1. 基础常量与全局状态
   * ==================================================================== */
  const TAG = '__dyMutualMonitor';
  const K_DATA = 'dyMutualMonitor_v1_data';
  const K_SETTINGS = 'dyMutualMonitor_v1_settings';
  const VERSION = '1.1.0';
  const HOST_ID = 'dy-mutual-monitor-host';
  const SELF_PATH = '/user/self';
  const USER_URL_PREFIX = 'https://www.douyin.com/user/';

  const SEL_ENTRY = '[data-e2e="user-info-follow"]';
  const SEL_CONTAINER = '[data-e2e="user-fans-container"]';
  const SEL_FOOTER = '[data-e2e="user-fans-footer"]';

  const REL_LABELS = new Set(['回关', '相互关注', '已关注', '关注', '移除', '确认移除', '取消', '互相关注', '取消关注']);
  const OPS_LABELS = new Set(['移除', '确认移除', '取消', '取消关注']);
  const BADGE_LABELS = new Set(['直播中', '认证徽章', '回关']);
  const END_LIMIT_RE = /火山版|前往对应\s*APP|前往\s*APP|APP\s*查看/i;
  const END_NORMAL_RE = /暂时没有更多了|没有更多了/;

  const S = {
    injected: false,
    settings: null,
    data: null,
    ui: null,
    session: null,
    selfNow: false,
    enteredAt: 0,
    autoProbeAt: 0,
    autoDoneForEntry: false,
    statusLine: '',
    lastResult: null,
    listTab: null,
    listLimit: 80,
    search: '',
    selfCheckAt: 0,
    selfCheckVal: false
  };

  /* ======================================================================
   * 2. 小工具
   * ==================================================================== */
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function pad2(n) { return String(n).padStart(2, '0'); }

  function fmtTime(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function fileStamp() {
    const d = new Date();
    return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '_' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
  }

  function normText(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }

  function directText(el) {
    let s = '';
    for (const n of el.childNodes) if (n.nodeType === 3) s += n.textContent;
    return s.replace(/\s+/g, ' ').trim();
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function parseCount(numStr, unit) {
    let n = parseFloat(String(numStr).replace(/,/g, ''));
    if (!isFinite(n)) return null;
    if (unit === '万' || unit === 'w' || unit === 'W') n *= 10000;
    else if (unit === '亿') n *= 100000000;
    return Math.round(n);
  }

  function gmGet(key, def) {
    try {
      if (typeof GM_getValue === 'function') {
        const v = GM_getValue(key);
        return v === undefined ? def : v;
      }
    } catch (e) {}
    return def;
  }

  function gmSet(key, value) {
    try {
      if (typeof GM_setValue === 'function') GM_setValue(key, value);
    } catch (e) {}
  }

  function toast(msg, ms) {
    if (!S.ui) return;
    const el = S.ui.els.toast;
    el.textContent = msg;
    el.classList.add('show');
    if (S.toastTimer) clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(() => { try { el.classList.remove('show'); } catch (e) {} }, ms || 3000);
  }

  function waitUntil(cond, timeout, interval, sess) {
    return new Promise((resolve) => {
      const start = Date.now();
      const tick = () => {
        if (sess && (!sess.active || sess.stopping)) { resolve(null); return; }
        let v = null;
        try { v = cond(); } catch (e) {}
        if (v) { resolve(v); return; }
        if (Date.now() - start >= timeout) { resolve(null); return; }
        setTimeout(tick, interval || 200);
      };
      tick();
    });
  }

  /* ======================================================================
   * 3. 数据读写（GM 本地存储，按被采集账号隔离）
   * ==================================================================== */
  function defaultSettings() {
    return { auto: false, cooldownHours: 6, collapsed: false, hidden: false };
  }

  function loadSettings() {
    let obj = {};
    try {
      const raw = gmGet(K_SETTINGS, '');
      obj = raw ? JSON.parse(raw) : {};
    } catch (e) { obj = {}; }
    if (!obj || typeof obj !== 'object') obj = {};
    const s = Object.assign(defaultSettings(), obj);
    s.auto = !!s.auto;
    s.collapsed = !!s.collapsed;
    s.hidden = !!s.hidden;
    s.cooldownHours = Number(s.cooldownHours);
    if (![0, 1, 6, 24].includes(s.cooldownHours)) s.cooldownHours = 6;
    return s;
  }

  function saveSettings() {
    try { gmSet(K_SETTINGS, JSON.stringify(S.settings)); } catch (e) {}
  }

  function loadData() {
    let d = null;
    try {
      const raw = gmGet(K_DATA, '');
      d = raw ? JSON.parse(raw) : null;
    } catch (e) { d = null; }
    if (!d || typeof d !== 'object' || !d.owners || typeof d.owners !== 'object') {
      d = { version: 1, owners: {}, activeOwner: '' };
    }
    return d;
  }

  function saveData() {
    try {
      gmSet(K_DATA, JSON.stringify(S.data));
    } catch (e) {
      toast('保存失败：油猴存储空间不足，请先导出 JSON 备份', 4500);
    }
  }

  function getOwner(key) {
    const k = key || S.data.activeOwner || 'default';
    if (!S.data.owners[k]) {
      S.data.owners[k] = { followers: {}, runs: [], lastRun: null, lastAttemptAt: 0, createdAt: Date.now(), updatedAt: 0 };
    }
    return S.data.owners[k];
  }

  function currentOwnerKey() {
    if (S.session && S.session.ownerKey) return S.session.ownerKey;
    return S.data.activeOwner || 'default';
  }

  function currentOwner() {
    return getOwner(currentOwnerKey());
  }

  function keyOfUser(u) {
    if (!u) return '';
    return u.secUid || (u.uid ? 'uid:' + u.uid : '');
  }

  function cooldownMs() {
    return (Number(S.settings.cooldownHours) || 0) * 3600 * 1000;
  }

  function countFollowing(owner) {
    let n = 0;
    const map = owner && owner.followers ? owner.followers : {};
    for (const k in map) if (map[k].status !== 'removed') n++;
    return n;
  }

  function ownerStats(owner) {
    let following = 0, mutual = 0, mutualLost = 0, newFollowing = 0, removed = 0;
    const map = (owner && owner.followers) || {};
    for (const k in map) {
      const r = map[k];
      if (r.status === 'removed') { removed++; continue; }
      following++;
      if (r.mutual === true) mutual++;
      else if (r.mutual === false && r.wasMutual === true && r.mutualLostAt > 0) mutualLost++;
      if (!r.fromBaseline) newFollowing++;
    }
    return { following, mutual, mutualLost, newFollowing, removed, last: (owner && owner.lastRun) || null };
  }

  function recordHref(r) {
    let u = '';
    if (r && typeof r.url === 'string' && r.url.indexOf(USER_URL_PREFIX) === 0 && r.url.length > USER_URL_PREFIX.length) u = r.url;
    if (!u && r && r.secUid) u = USER_URL_PREFIX + r.secUid;
    return u && u.indexOf(USER_URL_PREFIX) === 0 ? u : '';
  }

  /* ======================================================================
   * 4. 页面元素定位
   * ==================================================================== */
  function isSelfPage() {
    const p = location.pathname || '';
    if (p === SELF_PATH || p.startsWith(SELF_PATH + '/')) return true;
    if (p.indexOf('/user/') === 0) {
      const now = Date.now();
      if (S.selfCheckAt && now - S.selfCheckAt < 1500) return S.selfCheckVal;
      S.selfCheckAt = now;
      let v = false;
      try {
        const r = document.evaluate(
          "//*[normalize-space(text())='编辑资料' or normalize-space(text())='编辑主页' or normalize-space(text())='编辑简介']",
          document, null, XPathResult.ANY_TYPE, null
        );
        v = !!r.iterateNext();
      } catch (e) {}
      S.selfCheckVal = v;
      return v;
    }
    return false;
  }

  function findListContainer() {
    const list = document.querySelectorAll(SEL_CONTAINER);
    for (const el of list) if (isVisible(el)) return el;
    // 兜底 1：通过底部提示向上找
    const foot = document.querySelector(SEL_FOOTER);
    if (foot && isVisible(foot)) {
      let p = foot.parentElement;
      for (let i = 0; i < 5 && p; i++, p = p.parentElement) {
        if (p.querySelector('a[href*="/user/"]')) return p;
      }
    }
    // 兜底 2：包含用户主页链接与头像的弹层
    try {
      const dialogs = document.querySelectorAll('[role="dialog"], [class*="modal" i], [class*="drawer" i]');
      for (const d of dialogs) {
        if (!isVisible(d)) continue;
        if (d.querySelector('a[href*="/user/"]') && d.querySelector('img[src*="avatar"]')) return d;
      }
    } catch (e) {}
    return null;
  }

  function hasNumericSibling(el) {
    try {
      const p = el.parentElement;
      if (!p) return false;
      for (const sib of p.children) {
        if (sib === el || sib.contains(el)) continue;
        if (/^[\d.,]+\s*(万|w|W|亿)?$/.test(normText(sib.textContent || ''))) return true;
      }
    } catch (e) {}
    return false;
  }

  function findEntryCandidates() {
    const out = [];
    try {
      const marked = document.querySelector(SEL_ENTRY);
      if (marked && isVisible(marked)) out.push({ el: marked, top: -1 });
    } catch (e) {}
    try {
      const xp = document.evaluate(
        "//*[normalize-space(text())='关注' or starts-with(normalize-space(text()),'关注')]",
        document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null
      );
      for (let i = 0; i < xp.snapshotLength; i++) {
        const el = xp.snapshotItem(i);
        if (!el || el.nodeType !== 1) continue;
        if (el.closest(SEL_CONTAINER)) continue;
        if (el.closest('#' + HOST_ID)) continue;
        const own = directText(el);
        if (!own) continue;
        const ok = own === '关注' || /^关注[\s:：]?[\d.,]+(万|w|W|亿)?$/.test(own);
        if (!ok) continue;
        // 主页上「关注」二字也可能出现在普通按钮上；兜底时只认可像统计项的元素（旁边有纯数字）
        if (own === '关注' && !hasNumericSibling(el)) continue;
        if (!isVisible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.top < 0 || r.top > window.innerHeight) continue;
        out.push({ el: el, top: r.top });
      }
    } catch (e) {}
    out.sort((a, b) => a.top - b.top);
    const res = [];
    for (const o of out) {
      let dup = false;
      for (const x of res) {
        if (x === o.el || x.contains(o.el) || o.el.contains(x)) { dup = true; break; }
      }
      if (!dup) res.push(o.el);
    }
    return res;
  }

  function readProfileFollowCount() {
    try {
      const xp = document.evaluate(
        "//*[normalize-space(text())='关注' or starts-with(normalize-space(text()),'关注')]",
        document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null
      );
      const cands = [];
      for (let i = 0; i < xp.snapshotLength; i++) {
        const el = xp.snapshotItem(i);
        if (!el || el.nodeType !== 1) continue;
        if (el.closest(SEL_CONTAINER)) continue;
        if (el.closest('#' + HOST_ID)) continue;
        const ownCheck = directText(el);
        if (!ownCheck || ownCheck === '关注团') continue;
        if (!(ownCheck === '关注' || /^关注[\s:：]?[\d.,]+(万|w|W|亿)?$/.test(ownCheck))) continue;
        if (!isVisible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.top < 0 || r.top > window.innerHeight * 0.85) continue;
        cands.push({ el: el, top: r.top });
      }
      cands.sort((a, b) => a.top - b.top);

      const parseNumText = (s) => {
        const m = String(s || '').replace(/\s+/g, '').match(/^([\d.,]+)(万|w|W|亿)?$/);
        return m ? parseCount(m[1], m[2]) : null;
      };

      for (const c of cands) {
        const el = c.el;
        const own = (el.textContent || '').replace(/\s+/g, '');
        if (own !== '关注') {
          const m = own.match(/关注[:：]?([\d.,]+)(万|w|W|亿)?$/) || own.match(/^([\d.,]+)(万|w|W|亿)?关注$/);
          if (m) {
            const v = parseCount(m[1], m[2]);
            if (v != null) return v;
          }
        }
        const p = el.parentElement;
        if (p) {
          for (const sib of p.children) {
            if (sib === el || sib.contains(el)) continue;
            const v = parseNumText((sib.textContent || '').replace(/关注/g, ''));
            if (v != null) return v;
          }
          const pt = (p.textContent || '').replace(/\s+/g, ' ');
          const m = pt.match(/([\d.,]+)\s*(万|w|W|亿)?\s*关注/);
          if (m) {
            const v = parseCount(m[1], m[2]);
            if (v != null) return v;
          }
        }
        const gp = el.parentElement && el.parentElement.parentElement;
        if (gp) {
          const gt = (gp.textContent || '').replace(/\s+/g, ' ');
          const m = gt.match(/([\d.,]+)\s*(万|w|W|亿)?\s*关注/);
          if (m) {
            const v = parseCount(m[1], m[2]);
            if (v != null) return v;
          }
        }
      }
    } catch (e) {}
    return null;
  }

  /* ======================================================================
   * 5. 采集会话与核心逻辑
   * ==================================================================== */
  function newSession(auto) {
    return {
      active: true, done: false, auto: !!auto, stopping: false,
      ownerKey: null,
      apiUsers: new Map(), domUsers: new Map(), allKeys: new Set(),
      userCount: 0,
      apiRespCount: 0, reqCount: 0, domVersion: 0,
      domSig: '', domScannedContainer: null,
      page: null, hasMore: null, total: null,
      expectedTotal: readProfileFollowCount(),
      preopened: false,
      verifyRounds: 0, verifyShort: false, scrollerInfo: '',
      startedAt: Date.now(), lastDataAt: 0,
      phase: 'opening', atBottom: false,
      endReason: '', endText: '', footerText: '',
      container: null, scroller: null
    };
  }

  function addApiUser(sess, u) {
    const k = keyOfUser(u);
    if (!k) return;
    sess.apiUsers.set(k, u);
    if (!sess.allKeys.has(k)) {
      sess.allKeys.add(k);
      sess.userCount = sess.allKeys.size;
    }
  }

  function addDomUserRecord(sess, u) {
    const k = keyOfUser(u);
    if (!k) return false;
    const prev = sess.domUsers.get(k);
    if (!prev) {
      sess.domUsers.set(k, u);
      if (!sess.allKeys.has(k)) {
        sess.allKeys.add(k);
        sess.userCount = sess.allKeys.size;
      }
      return true;
    }
    let changed = false;
    if (u.nickname && !prev.nickname) { prev.nickname = u.nickname; changed = true; }
    if (u.uniqueId && !prev.uniqueId) { prev.uniqueId = u.uniqueId; changed = true; }
    if (u.rel && u.rel !== prev.rel) { prev.rel = u.rel; changed = true; }
    if (u.mutual !== null && u.mutual !== undefined) {
      if (prev.mutual !== u.mutual) { prev.mutual = u.mutual; changed = true; }
    }
    return changed;
  }

  /* ---- DOM 行解析（列表非虚拟化，加载过的行都留在 DOM 中） ---- */
  function rowFromElement(rowEl) {
    if (!rowEl) return null;
    let link = null;
    try { link = rowEl.querySelector('a[href*="/user/"]'); } catch (e) {}
    if (!link) return null;
    const href = link.getAttribute('href') || '';
    const m = href.match(/\/user\/([^/?#]+)/);
    if (!m) return null;
    let secUid = m[1];
    try { secUid = decodeURIComponent(secUid); } catch (e) {}
    if (!secUid || secUid === 'self') return null;

    let lines = [];
    try {
      lines = String(rowEl.innerText || '').split('\n').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
    } catch (e) { lines = []; }
    const fullText = lines.join(' ');

    let nickname = '';
    for (const line of lines) {
      if (REL_LABELS.has(line)) continue;
      if (BADGE_LABELS.has(line)) continue;
      if (/^抖音号/.test(line)) continue;
      if (/^\d+\+?个作品未看$/.test(line)) continue;
      if (/^[·•\-\d\s]+$/.test(line)) continue;
      nickname = line;
      break;
    }
    if (!nickname) nickname = normText(link.textContent || '');
    if (nickname.length > 60) nickname = nickname.slice(0, 60);

    let uniqueId = '';
    const mm = fullText.match(/抖音号[:：]?\s*([A-Za-z0-9_.\-]+)/);
    if (mm) uniqueId = mm[1];

    // 关系按钮文案：互相关注 / 相互关注 => 互关；回关 / 关注 => 你还没回关；已关注 => 交给接口字段判断
    let rel = '';
    for (const line of lines) {
      if (REL_LABELS.has(line) && !OPS_LABELS.has(line)) { rel = line; break; }
    }
    let mutual = mutualFromRel(rel);
    return { uid: '', secUid: secUid, nickname: nickname, uniqueId: uniqueId, shortId: '', rel: rel, mutual: mutual };
  }

  /* 互关判定（关注列表场景）：
   * DOM 关系按钮：「互相关注 / 相互关注」=> 互关；「已关注 / 关注 / 回关」=> 非互关
   * （关注列表里出现「已关注」表示你关注了对方、但对方没有回关你）。
   * 接口兜底：关注列表里你必然关注了对方，所以 follower_status（对方是否关注你）为 1/2 即互关，0 即非互关；
   * 若只有 follow_status=2 也按互关处理。
   */
  function mutualFromRel(rel) {
    const t = String(rel || '').replace(/\s+/g, '');
    if (!t) return null;
    if (/互相关注|相互关注/.test(t)) return true;
    if (t === '已关注' || t === '关注' || t === '回关') return false;
    return null;
  }

  function mutualFromApi(u) {
    if (!u) return null;
    const rawFollower = u.followerStatus != null ? u.followerStatus : (u.follower_status != null ? u.follower_status : null);
    if (rawFollower != null && rawFollower !== '') {
      const n = Number(rawFollower);
      if (isFinite(n)) {
        if (n === 0) return false;
        if (n === 1 || n === 2) return true;
      }
    }
    const rawFollow = u.followStatus != null ? u.followStatus : (u.follow_status != null ? u.follow_status : null);
    if (rawFollow != null && rawFollow !== '') {
      const n2 = Number(rawFollow);
      if (isFinite(n2) && n2 === 2) return true;
    }
    return null;
  }

  function findRowForAnchor(a, container) {
    let p = a;
    let best = a.parentElement || a;
    for (let i = 0; i < 12; i++) {
      p = p.parentElement;
      if (!p || p === container || p === document.body) break;
      let imgs = 0;
      try { imgs = p.querySelectorAll('img[src*="avatar"]').length; } catch (e) {}
      if (imgs === 1) return p;
      if (imgs > 1) break;
      let links = 0;
      try { links = p.querySelectorAll('a[href*="/user/"]').length; } catch (e) {}
      if (links >= 1 && links <= 2) best = p;
      if (links > 2) break;
    }
    return best;
  }

  function parseDomRows(container) {
    const map = new Map();
    const addRow = (rowEl) => {
      const u = rowFromElement(rowEl);
      if (!u) return;
      const prev = map.get(u.secUid);
      if (!prev) map.set(u.secUid, u);
      else {
        if (!prev.nickname && u.nickname) prev.nickname = u.nickname;
        if (!prev.uniqueId && u.uniqueId) prev.uniqueId = u.uniqueId;
      }
    };
    // 首选：每行含恰好 1 个头像，从主页链接向上爬即可定位行
    try {
      const anchors = container.querySelectorAll('a[href*="/user/"]');
      for (const a of anchors) addRow(findRowForAnchor(a, container));
    } catch (e) {}
    // 兜底：没有头像图片时，直接以链接文本作为昵称
    if (!map.size) {
      try {
        const anchors = container.querySelectorAll('a[href*="/user/"]');
        for (const a of anchors) {
          const href = a.getAttribute('href') || '';
          const m = href.match(/\/user\/([^/?#]+)/);
          if (!m) continue;
          let secUid = m[1];
          try { secUid = decodeURIComponent(secUid); } catch (e) {}
          if (!secUid || secUid === 'self') continue;
          let nickname = normText(a.textContent || '');
          if (nickname.length > 60 || /^抖音号/.test(nickname)) nickname = '';
          if (!map.has(secUid) || !map.get(secUid).nickname) {
            map.set(secUid, { uid: '', secUid: secUid, nickname: nickname, uniqueId: '', shortId: '' });
          }
        }
      } catch (e) {}
    }
    return Array.from(map.values());
  }

  function scanDomUsers(sess) {
    const container = findListContainer();
    if (!container) return 0;
    let sig = '';
    try {
      sig = container.querySelectorAll('img[src*="avatar"]').length + '|' +
        container.querySelectorAll('a[href*="/user/"]').length + '|' + container.childElementCount;
    } catch (e) {}
    if (sess.domScannedContainer === container && sig === sess.domSig) return 0;
    sess.domScannedContainer = container;
    sess.domSig = sig;

    let users = [];
    try { users = parseDomRows(container); } catch (e) {}
    let changed = 0;
    for (const u of users) {
      if (addDomUserRecord(sess, u)) changed++;
    }
    if (changed) sess.domVersion++;
    return changed;
  }

  function collectMergedUsers(sess) {
    const map = new Map();
    for (const pair of sess.domUsers) {
      const k = pair[0], u = pair[1];
      map.set(k, {
        uid: u.uid || '', secUid: u.secUid || '', nickname: u.nickname || '',
        uniqueId: u.uniqueId || '', shortId: u.shortId || '',
        rel: u.rel || '', mutual: (u.mutual === true || u.mutual === false) ? u.mutual : null
      });
    }
    for (const pair of sess.apiUsers) {
      const k = pair[0], u = pair[1];
      const prev = map.get(k) || {};
      // DOM 关系按钮优先；按钮没给出结论时用接口 follow_status 兜底
      let mutual = (prev.mutual === true || prev.mutual === false) ? prev.mutual : null;
      if (mutual === null) mutual = mutualFromApi(u);
      map.set(k, {
        uid: u.uid || prev.uid || '',
        secUid: u.secUid || prev.secUid || '',
        nickname: u.nickname || prev.nickname || '',
        uniqueId: u.uniqueId || prev.uniqueId || '',
        shortId: u.shortId || prev.shortId || '',
        rel: prev.rel || '',
        mutual: mutual
      });
    }
    return Array.from(map.values());
  }

  function applyPageMeta(sess, page) {
    if (!page) return;
    if (page.hasMore !== null && page.hasMore !== undefined) sess.hasMore = !!page.hasMore;
    if (page.total != null) {
      const n = Number(page.total);
      if (isFinite(n)) sess.total = n;
    }
    sess.page = Object.assign({}, sess.page || {});
    const keys = ['hasMore', 'total', 'maxTime', 'statusCode'];
    for (const k of keys) {
      if (page[k] !== null && page[k] !== undefined) sess.page[k] = page[k];
    }
  }

  function onApiMessage(sess, d) {
    sess.apiRespCount++;
    sess.lastDataAt = Date.now();
    if (d.url) {
      const ok = ownerKeyFromUrl(d.url);
      if (ok) sess.ownerKey = ok;
    }
    if (d.page) applyPageMeta(sess, d.page);
    if (Array.isArray(d.users)) {
      for (const u of d.users) addApiUser(sess, u);
    }
  }

  function ownerKeyFromUrl(url) {
    try {
      const sp = new URL(url, location.origin).searchParams;
      const su = sp.get('sec_user_id');
      if (su) return su;
      const uid = sp.get('user_id');
      if (uid && uid !== '0') return 'uid:' + uid;
      return null;
    } catch (e) { return null; }
  }

  /* ---------------- 滚动相关 ---------------- */
  function isScrollable(el) {
    if (!el) return false;
    try {
      const cs = getComputedStyle(el);
      const oy = cs.overflowY;
      return (oy === 'auto' || oy === 'scroll' || oy === 'overlay') && el.scrollHeight > el.clientHeight + 20;
    } catch (e) { return false; }
  }

  function getScroller(container) {
    if (!container) return document.scrollingElement || document.documentElement;
    // 先在容器内部找真正的列表滚动层：含头像/用户链接、可滚动，优先 scrollHeight 最大的那个
    const inner = [];
    try {
      for (const el of container.querySelectorAll('div, ul, ol, section')) {
        if (!isScrollable(el)) continue;
        if (!el.querySelector('img[src*="avatar"]') && !el.querySelector('a[href*="/user/"]')) continue;
        inner.push(el);
      }
    } catch (e) {}
    if (inner.length) {
      inner.sort((a, b) => (b.scrollHeight - a.scrollHeight) || (a.clientHeight - b.clientHeight));
      return inner[0];
    }
    if (isScrollable(container)) return container;
    if (container.scrollHeight > 0) return container;
    let node = container.parentElement;
    for (let i = 0; i < 6 && node && node !== document.body; i++, node = node.parentElement) {
      if (isScrollable(node) && node.querySelector('img[src*="avatar"]')) return node;
    }
    return container;
  }

  function describeScroller(el) {
    if (!el) return '';
    try {
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
      const e2e = el.getAttribute && el.getAttribute('data-e2e');
      return ((el.tagName || '') + (e2e ? '[' + e2e + ']' : '') + (cls ? '.' + cls : '') + ' sh=' + el.scrollHeight + ' ch=' + el.clientHeight + ' top=' + Math.round(el.scrollTop || 0)).slice(0, 120);
    } catch (e) { return ''; }
  }

  function isAtBottom(el) {
    if (!el) return false;
    try {
      const max = el.scrollHeight - el.clientHeight;
      if (max <= 2) return true;
      return el.scrollTop >= max - 24;
    } catch (e) { return false; }
  }

  function scrollStep(el) {
    if (!el) return false;
    try {
      const max = el.scrollHeight - el.clientHeight;
      if (max <= 2) return false;
      const cur = el.scrollTop;
      const step = Math.max(160, Math.floor(el.clientHeight * 0.8));
      let next = Math.min(max, cur + step);
      if (max - cur < step * 0.6) next = max;
      if (next <= cur + 1) return false;
      el.scrollTop = next;
      try { el.dispatchEvent(new Event('scroll', { bubbles: true })); } catch (e) {}
      return true;
    } catch (e) { return false; }
  }

  function nudgeScroller(el) {
    if (!el) return;
    try {
      const max = el.scrollHeight - el.clientHeight;
      if (max <= 2) return;
      const top = Math.min(Math.max(0, el.scrollTop), max);
      el.scrollTop = Math.max(0, top - Math.round(el.clientHeight * 0.6));
      try { el.dispatchEvent(new Event('scroll', { bubbles: true })); } catch (e) {}
      el.scrollTop = max;
      try { el.dispatchEvent(new Event('scroll', { bubbles: true })); } catch (e) {}
    } catch (e) {}
  }

  /* ---------------- 结束标志 ----------------
   * 只信任底部提示元素上的原文；只有当页面没有该元素时，才检查列表末尾一小段文本。
   * 避免把某个关注的昵称/签名误当成结束提示。
   */
  function detectEnd(container) {
    let foot = '';
    let hasFootEl = false;
    try {
      const f = document.querySelector(SEL_FOOTER);
      if (f) {
        hasFootEl = true;
        foot = normText((f.innerText || f.textContent) || '');
      }
    } catch (e) {}
    if (foot) {
      if (END_LIMIT_RE.test(foot)) return { kind: 'limited', text: foot };
      if (END_NORMAL_RE.test(foot)) return { kind: 'no-more-text', text: foot };
    }
    if (!hasFootEl) {
      let tail = '';
      try {
        const t = normText((container && (container.innerText || container.textContent)) || '');
        tail = t.length > 80 ? t.slice(-80) : t;
      } catch (e) {}
      if (END_LIMIT_RE.test(tail)) return { kind: 'limited', text: tail.slice(-80) };
      if (END_NORMAL_RE.test(tail)) return { kind: 'no-more-text', text: tail.slice(-80) };
    }
    return { kind: '', text: foot };
  }

  /* ---------------- 打开 / 关闭关注弹窗 ---------------- */
  /* 关注弹层内若同时有「关注 / 粉丝」两个标签，确保当前展示的是「关注」列表 */
  function ensureFollowingTab() {
    try {
      const tabs = document.querySelectorAll('[role="tab"]');
      for (const t of tabs) {
        const txt = normText(t.textContent || '');
        if (!/关注/.test(txt) || /粉丝/.test(txt)) continue;
        const cls = typeof t.className === 'string' ? t.className : '';
        const selected = t.getAttribute('aria-selected') === 'true' || /(^|[\s_-])(active|selected|is-active)/i.test(cls);
        if (!selected) {
          try { t.click(); return true; } catch (e) {}
        }
      }
    } catch (e) {}
    return false;
  }

  async function openFansModal(sess) {
    for (let round = 0; round < 2; round++) {
      if (!sess.active || sess.stopping) return false;
      const cands = findEntryCandidates().slice(0, 3);
      if (!cands.length) { await sleep(450); continue; }
      for (const el of cands) {
        let node = el;
        for (let up = 0; up < 4 && node && node !== document.body; up++) {
          if (!sess.active || sess.stopping) return false;
          try { node.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) {}
          try { node.click(); } catch (e) {}
          const found = await waitUntil(() => findListContainer(), 750, 120, sess);
          if (found) return true;
          node = node.parentElement;
        }
      }
    }
    return false;
  }

  async function closeFansModal(container) {
    let btn = null;
    try {
      let root = container;
      for (let i = 0; i < 8 && root && root !== document.body; i++, root = root.parentElement) {
        const list = root.querySelectorAll('button[aria-label*="关闭"], [role="button"][aria-label*="关闭"], button[class*="close" i]');
        for (const b of list) {
          if (isVisible(b)) { btn = b; break; }
        }
        if (btn) break;
      }
    } catch (e) {}
    if (btn) {
      try { btn.click(); } catch (e) {}
      const gone = await waitUntil(() => !findListContainer(), 900, 100, null);
      if (gone) return true;
    }
    try {
      const ev = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true });
      (document.activeElement || document.body).dispatchEvent(ev);
      document.dispatchEvent(ev);
    } catch (e) {}
    const gone2 = await waitUntil(() => !findListContainer(), 900, 100, null);
    return !!gone2;
  }

  /* ---------------- 完整性判定 ----------------
   * limited  ：仅当页面底部确实出现火山版等“网页端无法查看”的提示时才为 true
   * truncated：没有该提示，但数量明显少于已知总数（主页显示 / 接口 total），无法确认完整
   */
  function decideComplete(sess, usersCount, reason) {
    if (sess.stopping) return { complete: false, limited: false, truncated: false };
    const apiTotal = Number(sess.total) || 0;
    const expected = Number(sess.expectedTotal) || 0;
    const totalKnown = Math.max(apiTotal, expected);
    const markerLimited = reason === 'limited' || END_LIMIT_RE.test(sess.endText || '');
    let complete = false;
    let limited = false;
    let truncated = false;

    if (markerLimited) { complete = true; limited = true; }
    else if (reason === 'no-more' || reason === 'no-more-text' || reason === 'reached-total') complete = true;
    else if (reason === 'bottom-idle' || reason === 'verified-short') {
      if (sess.hasMore !== true && (!totalKnown || usersCount >= totalKnown * 0.98)) complete = true;
    }

    if (complete && !limited && totalKnown && usersCount < totalKnown * 0.90) {
      // 没有底部受限提示却少了一大截：不能当成正常完整，也不能归因于火山版
      complete = false;
      truncated = true;
    }
    if (complete && sess.preopened) {
      if (!totalKnown) complete = false;
      else if (usersCount < totalKnown * 0.90) complete = false;
    }
    if (!complete && !limited && !truncated && totalKnown && usersCount < totalKnown * 0.90) {
      if (reason === 'no-more' || reason === 'no-more-text' || reason === 'verified-short' || reason === 'bottom-idle') truncated = true;
    }
    return { complete: complete, limited: limited, truncated: truncated };
  }

  function applyToStore(ownerKey, users, meta) {
    const owner = getOwner(ownerKey);
    let store = owner.followers || (owner.followers = {});
    const now = meta.at;
    const seen = new Set();
    // 上一次“基线”本身不完整时，不能作为对比基准：本次重新建立基线
    if (owner.lastRun && owner.lastRun.isBaseline && !owner.lastRun.complete && !owner.lastRun.limited) {
      store = owner.followers = {};
      owner.runs = [];
    }
    const isBaseline = Object.keys(store).length === 0;
    let newCount = 0, renamed = 0, mutualLostNewCount = 0, mutualBackNewCount = 0, followBackCount = 0;

    for (const u of users) {
      const k = keyOfUser(u);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      const secUid = u.secUid || '';
      const url = secUid ? USER_URL_PREFIX + secUid : '';
      const douyinId = u.uniqueId || u.shortId || '';
      const m = (u.mutual === true || u.mutual === false) ? u.mutual : null;
      let rec = store[k];
      if (!rec) {
        rec = store[k] = {
          uid: u.uid || '', secUid: secUid, nickname: u.nickname || '',
          uniqueId: douyinId, shortId: u.shortId || '', url: url,
          firstSeen: now, lastSeen: now, status: 'following', removedAt: 0,
          prevNames: [], followBackCount: 0, fromBaseline: isBaseline,
          mutual: m, wasMutual: m === true,
          mutualAt: m === true ? now : 0, mutualLostAt: 0
        };
        if (!isBaseline) newCount++;
      } else {
        if (rec.status === 'removed') {
          rec.status = 'following';
          rec.removedAt = 0;
          rec.followBackCount = (rec.followBackCount || 0) + 1;
          followBackCount++;
        }
        if (u.nickname && u.nickname !== rec.nickname) {
          if (rec.nickname) {
            rec.prevNames = rec.prevNames || [];
            if (rec.prevNames[rec.prevNames.length - 1] !== rec.nickname) rec.prevNames.push(rec.nickname);
            if (rec.prevNames.length > 8) rec.prevNames = rec.prevNames.slice(-8);
          }
          rec.nickname = u.nickname;
          rec.nicknameChangedAt = now;
          renamed++;
        }
        if (douyinId) rec.uniqueId = douyinId;
        if (u.shortId) rec.shortId = u.shortId;
        if (u.uid) rec.uid = u.uid;
        if (secUid) { rec.secUid = secUid; rec.url = url; }
        // 互关状态：只在本次给出明确结论时更新；null 表示未知，保留旧值
        if (m === true) {
          if (rec.mutual === false && rec.mutualLostAt > 0) mutualBackNewCount++;
          rec.mutual = true;
          rec.wasMutual = true;
          if (!rec.mutualAt) rec.mutualAt = now;
          rec.mutualLostAt = 0;
        } else if (m === false) {
          if (rec.mutual === true) {
            rec.mutualLostAt = now;
            mutualLostNewCount++;
          }
          rec.mutual = false;
        }
        rec.lastSeen = now;
      }
    }

    // 完整采集时：本次不在关注列表里的旧记录标记为「不再关注」（你自己取消了关注）
    let removedNewCount = 0;
    if (meta.complete) {
      for (const k of Object.keys(store)) {
        const r = store[k];
        if (r.status !== 'removed' && !seen.has(k)) {
          r.status = 'removed';
          r.removedAt = now;
          removedNewCount++;
        }
      }
    }

    let followingCount = 0, mutualCount = 0, mutualLostTotal = 0;
    for (const k of Object.keys(store)) {
      const r = store[k];
      if (r.status === 'removed') continue;
      followingCount++;
      if (r.mutual === true) mutualCount++;
      else if (r.mutual === false && r.wasMutual === true && r.mutualLostAt > 0) mutualLostTotal++;
    }

    const lastRun = {
      at: now, count: seen.size,
      total: meta.total != null ? meta.total : null,
      expected: meta.expectedTotal != null ? meta.expectedTotal : null,
      complete: !!meta.complete, limited: !!meta.limited, truncated: !!meta.truncated,
      durationMs: Math.max(0, now - (meta.startedAt || now)),
      newCount: isBaseline ? 0 : newCount,
      mutualLostNewCount: mutualLostNewCount, mutualBackNewCount: mutualBackNewCount,
      removedNewCount: removedNewCount, followBackCount: followBackCount,
      renamed: renamed, mutualCount: mutualCount, mutualLostTotal: mutualLostTotal, followingCount: followingCount,
      isBaseline: isBaseline, suspicious: !!meta.suspicious,
      reason: meta.reason || '', footer: meta.footer || '', aborted: !!meta.aborted,
      diag: meta.diag || null
    };
    owner.lastRun = lastRun;
    owner.lastAttemptAt = now;
    owner.updatedAt = now;
    owner.runs = owner.runs || [];
    owner.runs.push({
      at: now, count: seen.size, complete: !!meta.complete, limited: lastRun.limited, truncated: lastRun.truncated,
      newCount: lastRun.newCount, mutualLostNewCount: mutualLostNewCount, mutualBackNewCount: mutualBackNewCount,
      removedNewCount: removedNewCount, renamed: renamed
    });
    if (owner.runs.length > 80) owner.runs = owner.runs.slice(-80);
    S.data.activeOwner = ownerKey;
    saveData();
    return lastRun;
  }

  /* ---------------- 滚动采集循环 ----------------
   * 实测行为：列表非虚拟化（加载过的行都留在 DOM）；懒加载慢（可延迟数秒）；
   * 每轮向下滚 0.8 屏并派发 scroll 事件等待新数据；触底时上下轻移触发下一批；
   * 只有“已触底 且 连续多轮无新增”才允许停止（非触底无新增不作为结束依据）。
   */
  async function collectPass(sess) {
    const WAIT_MS = 6000;
    const IDLE_LIMIT = 4;
    const MAX_ROUNDS = 800;
    let idle = 0;
    let rounds = 0;

    while (sess.active && !sess.stopping) {
      if (Date.now() - sess.startedAt > 60 * 60 * 1000) { sess.endReason = 'timeout'; break; }
      if (!isSelfPage()) { sess.endReason = 'left-page'; break; }
      rounds++;
      if (rounds > MAX_ROUNDS) { sess.endReason = 'max-rounds'; break; }

      let container = sess.container;
      if (!container || !container.isConnected) container = findListContainer();
      if (!container) {
        await sleep(700);
        container = findListContainer();
      }
      if (!container) { sess.endReason = 'modal-closed'; break; }
      sess.container = container;

      // 1) 结束标志：底部文案 / 接口 has_more / 数量达到总数
      let info = detectEnd(container);
      if (info.text) sess.footerText = info.text;
      if (info.kind) { sess.endReason = info.kind; sess.endText = info.text; break; }
      if (sess.hasMore === false) { sess.endReason = 'no-more'; break; }
      const target = Math.max(Number(sess.total) || 0, Number(sess.expectedTotal) || 0);
      if (target && sess.userCount >= target) { sess.endReason = 'reached-total'; break; }

      const scroller = getScroller(container);
      sess.scroller = scroller;
      sess.scrollerInfo = describeScroller(scroller);
      const countBefore = sess.userCount;
      const reqBefore = sess.reqCount;

      // 2) 滚动一步；已在底部则轻移触发懒加载
      if (isAtBottom(scroller)) nudgeScroller(scroller);
      else scrollStep(scroller);
      scanDomUsers(sess);
      updateProgressUI(sess, '滚动采集中');

      // 3) 等待本轮数据（最多 WAIT_MS；未到底且没有请求在途时可提前继续往下滚）
      const t0 = Date.now();
      while (sess.active && !sess.stopping && Date.now() - t0 < WAIT_MS) {
        await sleep(180);
        scanDomUsers(sess);
        if (sess.userCount > countBefore) { await sleep(160); scanDomUsers(sess); break; }
        const atBottom = isAtBottom(scroller);
        const reqPending = sess.reqCount > reqBefore;
        if (!atBottom && !reqPending && Date.now() - t0 > 900) break;
      }
      if (!sess.active || sess.stopping) break;
      scanDomUsers(sess);
      sess.atBottom = isAtBottom(scroller);

      // 4) 触底但本轮没有新增：再轻移一次，多等一轮（懒加载可能较慢）
      if (sess.atBottom && sess.userCount <= countBefore) {
        nudgeScroller(scroller);
        const t1 = Date.now();
        while (sess.active && !sess.stopping && Date.now() - t1 < WAIT_MS) {
          await sleep(200);
          scanDomUsers(sess);
          if (sess.userCount > countBefore) break;
        }
        if (!sess.active || sess.stopping) break;
        scanDomUsers(sess);
        sess.atBottom = isAtBottom(scroller);
      }
      updateProgressUI(sess, '滚动采集中');

      const progressed = sess.userCount > countBefore;
      if (progressed) idle = 0; else idle++;

      // 5) 再次检查结束标志
      info = detectEnd(container);
      if (info.text) sess.footerText = info.text;
      if (info.kind) { sess.endReason = info.kind; sess.endText = info.text; break; }
      if (sess.hasMore === false) { sess.endReason = 'no-more'; break; }

      if (sess.atBottom) {
        if (idle >= IDLE_LIMIT) {
          sess.endReason = sess.hasMore === true ? 'stuck' : 'bottom-idle';
          break;
        }
      } else {
        idle = 0; // 未触底时无新增不参与结束判定
      }
    }
    if (sess.stopping) sess.endReason = 'stopped';
    sess.endReason = sess.endReason || 'unknown';
  }

  /* 到底后复核数量：
   * 当一轮滚动结束（候选结束）时，如果已加载数量明显少于目标总数（主页显示数 / 接口 total），
   * 且页面没有任何结束提示，则再执行最多 3 轮「轻移 + 滚到最后一行 + 等待 5 秒」的复核。
   * 目的：避免懒加载慢、风控或滚动容器判断偏差导致的漏采，不凭数量推断「火山版限制」。
   */
  async function verifyShortCount(sess, container) {
    let info = detectEnd(container);
    if (info.kind) { sess.endReason = info.kind; sess.endText = info.text; return 'marker'; }
    const target = Math.max(Number(sess.total) || 0, Number(sess.expectedTotal) || 0);
    if (!target || sess.userCount >= target * 0.98) return 'done';

    for (let r = 0; r < 3 && sess.verifyRounds < 6 && sess.active && !sess.stopping; r++) {
      sess.verifyRounds++;
      const before = sess.userCount;
      setStatus('已滚到底（' + before + ' / ' + target + '），正在复核数量并重试加载（第 ' + sess.verifyRounds + ' 轮）…');
      const scroller = getScroller(container);
      sess.scroller = scroller;
      sess.scrollerInfo = describeScroller(scroller);
      nudgeScroller(scroller);
      try {
        const links = container.querySelectorAll('a[href*="/user/"]');
        if (links.length) {
          const last = links[links.length - 1];
          if (last.scrollIntoView) last.scrollIntoView({ block: 'end', inline: 'nearest' });
        }
        if (sess.scroller) nudgeScroller(sess.scroller);
      } catch (e) {}

      const t0 = Date.now();
      let progressed = false;
      while (sess.active && !sess.stopping && Date.now() - t0 < 5000) {
        await sleep(200);
        scanDomUsers(sess);
        if (sess.userCount > before) { progressed = true; break; }
        info = detectEnd(container);
        if (info.kind) { sess.endReason = info.kind; sess.endText = info.text; return 'marker'; }
      }
      if (!sess.active || sess.stopping) return 'done';
      scanDomUsers(sess);
      sess.atBottom = isAtBottom(getScroller(container));
      if (sess.userCount > before || progressed) return 'progress';
      info = detectEnd(container);
      if (info.kind) { sess.endReason = info.kind; sess.endText = info.text; return 'marker'; }
    }
    sess.atBottom = isAtBottom(getScroller(container));
    return 'short';
  }

  async function collectLoop(sess) {
    let guard = 0;
    while (sess.active && !sess.stopping && guard < 8) {
      guard++;
      sess.endReason = '';
      await collectPass(sess);
      if (!sess.active || sess.stopping) break;
      const reason = sess.endReason;
      if (!reason) { sess.endReason = 'unknown'; break; }

      // 只有在「可能提前结束」的候选原因下才复核数量
      if (reason !== 'no-more' && reason !== 'bottom-idle' && reason !== 'stuck') break;

      const container = (sess.container && sess.container.isConnected) ? sess.container : findListContainer();
      if (!container) break;

      const vr = await verifyShortCount(sess, container);
      if (!sess.active || sess.stopping) break;
      if (vr === 'progress') {
        // 复核期间又有新数据：回到正常滚动流程继续采
        sess.endReason = '';
        continue;
      }
      if (vr === 'marker') break; // endReason 已设为 limited / no-more-text
      if (vr === 'short') {
        // 复核 3 轮仍无进展且未出现结束提示：记录为“数量不足/未确认完整”，不再归因火山版
        sess.verifyShort = true;
        sess.endReason = 'verified-short';
        break;
      }
      // vr === 'done'：数量基本对上，沿用原结束原因
      break;
    }
    if (sess.stopping) sess.endReason = 'stopped';
    if (!sess.endReason) sess.endReason = 'unknown';
  }

  function buildDiag(sess, reason, mergedCount, now, users) {
    const list = Array.isArray(users) ? users : [];
    return {
      version: VERSION,
      mutualTrue: list.filter((u) => u && u.mutual === true).length,
      mutualKnown: list.filter((u) => u && (u.mutual === true || u.mutual === false)).length,
      at: now,
      reason: reason || '',
      footer: (sess.footerText || '').slice(0, 120),
      endText: (sess.endText || '').slice(0, 120),
      apiTotal: sess.total != null ? sess.total : null,
      profileTotal: sess.expectedTotal != null ? sess.expectedTotal : null,
      apiHasMore: sess.hasMore != null ? sess.hasMore : null,
      apiPages: sess.apiRespCount,
      apiUsers: sess.apiUsers.size,
      domUsers: sess.domUsers.size,
      merged: mergedCount,
      verifyRounds: sess.verifyRounds,
      verifyShort: !!sess.verifyShort,
      atBottom: !!sess.atBottom,
      preopened: !!sess.preopened,
      scroller: sess.scrollerInfo || '',
      durationMs: Math.max(0, now - sess.startedAt)
    };
  }

  async function finishCollection(sess, reason) {
    if (!sess || sess.done) return;
    sess.done = true;
    try { scanDomUsers(sess); } catch (e) {}
    const users = collectMergedUsers(sess);
    const ownerKey = sess.ownerKey || S.data.activeOwner || 'default';
    const owner = getOwner(ownerKey);
    const prevActive = countFollowing(owner);
    const stopped = !!sess.stopping;
    const now = Date.now();
    sess.active = false;
    sess.finishedAt = now;

    if (!users.length) {
      owner.lastAttemptAt = now;
      saveData();
      S.session = null;
      S.lastDiag = buildDiag(sess, reason, 0, now, []);
      let msg;
      if (reason === 'open-failed') msg = '没有找到关注列表弹窗，请手动点击主页上的「关注」后再试';
      else if (reason === 'stopped') msg = '已停止，本次未采集到数据';
      else if (reason === 'modal-closed') msg = '关注弹窗被关闭，本次未采集到数据';
      else msg = '未采集到关注数据（可能触发风控或页面改版），请稍后再试';
      S.statusLine = msg;
      setStatus(msg);
      if (reason !== 'stopped') toast(msg, 4200);
      refreshMainUI();
      return;
    }

    const dc = decideComplete(sess, users.length, reason);
    let complete = dc.complete;
    let limited = dc.limited;
    let truncated = dc.truncated;
    let suspicious = false;
    let note = '';
    const totalForNote = sess.expectedTotal || sess.total || 0;

    if (complete && prevActive >= 20 && users.length < prevActive * 0.7) {
      suspicious = true;
      complete = false;
      limited = false;
      truncated = false;
      note = '本次只采到 ' + users.length + ' 人，明显少于上次的关注数 ' + prevActive + ' 人，可能没有加载完整；互关变化仅按已看到的人记录，本次不更新「不再关注」名单';
    } else if (limited) {
      const footText = (sess.endText || '').slice(0, 80);
      note = '网页端可见 ' + users.length + ' 人' + (totalForNote ? '（主页显示关注 ' + totalForNote + ' 人）' : '') +
        '；页面底部提示「' + (footText || '网页端仅展示部分关注') + '」，差额部分网页端无法获取';
    } else if (truncated) {
      note = '已加载 ' + users.length + ' 人' + (totalForNote ? '，主页显示关注 ' + totalForNote + ' 人' : '') +
        '；到底后复核 ' + sess.verifyRounds + ' 轮仍无新增，且页面没有出现火山版等结束提示，无法确认是网页端限制还是未加载完；互关变化仅按已看到的人记录，本次不更新「不再关注」名单';
    } else if (!complete) {
      if (reason === 'stuck') note = '列表似乎没有加载完（接口仍显示还有更多数据）；本次不更新「不再关注」名单';
      else note = '未能确认列表已全部加载；本次不更新「不再关注」名单';
    }

    const diag = buildDiag(sess, reason, users.length, now, users);
    S.lastDiag = diag;

    const lastRun = applyToStore(ownerKey, users, {
      at: now, complete: complete, limited: limited, truncated: truncated,
      total: sess.total, expectedTotal: sess.expectedTotal,
      startedAt: sess.startedAt, suspicious: suspicious, reason: reason, aborted: stopped,
      footer: (sess.endText || sess.footerText || '').slice(0, 120),
      diag: diag
    });
    S.session = null;
    S.lastResult = lastRun;

    let msg;
    if (lastRun.isBaseline) {
      msg = '已建立对比基线：关注 ' + lastRun.count + ' 人，其中互关 ' + lastRun.mutualCount + ' 人';
    } else {
      const parts = [];
      if (lastRun.newCount) parts.push('新关注 ' + lastRun.newCount + ' 人');
      if (lastRun.mutualLostNewCount) parts.push('互关后取关 ' + lastRun.mutualLostNewCount + ' 人（已变为已关注）');
      if (lastRun.mutualBackNewCount) parts.push('重新互关 ' + lastRun.mutualBackNewCount + ' 人');
      if (lastRun.renamed) parts.push('改名 ' + lastRun.renamed + ' 人');
      if (lastRun.removedNewCount) parts.push('不再关注 ' + lastRun.removedNewCount + ' 人');
      if (lastRun.followBackCount) parts.push('重新关注 ' + lastRun.followBackCount + ' 人');
      msg = (complete ? '采集完成' : '已保存（不完整）') + '：' + (parts.length ? parts.join('，') : '关注与互关状态无变化');
    }
    if (note) msg += '。' + note;
    S.statusLine = msg;
    setStatus(msg);
    toast(msg, 4800);
    refreshMainUI();
    if (S.ui && S.ui.view === 'list') renderList();
  }

  async function startCollection(auto) {
    if (!isSelfPage()) {
      toast('请先打开你的抖音主页（/user/self）再采集');
      return;
    }
    if (S.session && S.session.active) return;
    S.autoDoneForEntry = true;
    const sess = newSession(auto);
    S.session = sess;
    S.statusLine = auto ? '自动采集开始…' : '开始采集…';
    refreshMainUI();
    setStatus(S.statusLine);

    try {
      let container = findListContainer();
      if (container) {
        // 已经打开着：先关掉再重开，确保第一页请求发生在会话开始之后
        setStatus('重新打开关注列表，准备采集…');
        const closed = await closeFansModal(container);
        if (!sess.active || sess.stopping) { await finishCollection(sess, 'stopped'); return; }
        if (closed) {
          container = null;
          await sleep(300);
        } else {
          sess.preopened = true;
        }
      }

      if (!container) {
        setStatus('正在打开「关注」列表…');
        await openFansModal(sess);
        container = findListContainer();
      }
      if (!sess.active || sess.stopping) { await finishCollection(sess, 'stopped'); return; }

      if (!container) {
        setStatus('请手动点击主页上的「关注」，脚本会自动继续采集…');
        container = await waitUntil(() => findListContainer(), 60000, 300, sess);
      }
      if (!sess.active || sess.stopping) { await finishCollection(sess, 'stopped'); return; }
      if (!container) { await finishCollection(sess, 'open-failed'); return; }

      // 若弹层里有「关注 / 粉丝」切换标签，先确认切到「关注」
      if (ensureFollowingTab()) {
        await sleep(900);
        sess.domSig = '';
        sess.domScannedContainer = null;
        sess.domUsers.clear();
        sess.allKeys.clear();
        sess.apiUsers.clear();
        sess.userCount = 0;
        sess.apiRespCount = 0;
        sess.reqCount = 0;
      }

      sess.phase = 'collecting';
      setStatus('正在读取关注列表…');
      await waitUntil(() => {
        scanDomUsers(sess);
        return sess.apiRespCount > 0 || sess.userCount > 0;
      }, 8000, 250, sess);
      if (!sess.active || sess.stopping) { await finishCollection(sess, 'stopped'); return; }

      if (sess.expectedTotal == null) sess.expectedTotal = readProfileFollowCount();
      if (sess.apiRespCount === 0 && sess.userCount === 0) {
        // 还没加载出任何数据，再给一次机会（可能网络较慢）
        await waitUntil(() => {
          scanDomUsers(sess);
          return sess.userCount > 0;
        }, 4000, 250, sess);
        if (!sess.active || sess.stopping) { await finishCollection(sess, 'stopped'); return; }
      }

      await collectLoop(sess);
      await finishCollection(sess, sess.endReason || 'unknown');
    } catch (err) {
      try { console.error('[互关取关检测]', err); } catch (e) {}
      try { await finishCollection(sess, 'error'); } catch (e) {}
    }
  }

  function stopCurrentSession() {
    const sess = S.session;
    if (!sess || !sess.active) return;
    sess.stopping = true;
    setStatus('正在停止…');
    refreshMainUI();
  }

  /* ---------------- 诊断信息 ---------------- */
  function diagnosticsText() {
    const owner = currentOwner();
    const lr = owner.lastRun || null;
    const d = (lr && lr.diag) || S.lastDiag || null;
    if (!lr && !d) {
      return '抖音互关取关检测 诊断信息\n脚本版本: ' + VERSION + '\n尚未采集过（当前没有可用的运行记录）';
    }
    const lines = ['抖音互关取关检测 诊断信息', '脚本版本: ' + VERSION];
    if (lr) {
      lines.push('上次采集时间: ' + fmtTime(lr.at));
      lines.push('判定: ' + (lr.complete ? '完整' : (lr.limited ? '网页端受限（有底部提示）' : (lr.truncated ? '数量不足/未确认完整' : '不完整'))) + (lr.isBaseline ? '（基线）' : '') + (lr.suspicious ? '（数量异常）' : ''));
      lines.push('已保存人数: ' + lr.count + ' 人');
      lines.push('主页显示关注数: ' + (lr.expected == null ? '未读取到' : lr.expected + ' 人'));
      lines.push('接口 total: ' + (lr.total == null ? '未返回' : lr.total + ' 人'));
      lines.push('当前关注/互关/互关后取关: ' + lr.followingCount + ' / ' + lr.mutualCount + ' / ' + lr.mutualLostTotal);
    }
    if (d) {
      lines.push('接口 has_more: ' + (d.apiHasMore === null || d.apiHasMore === undefined ? '未返回' : d.apiHasMore));
      lines.push('接口响应页数: ' + (d.apiPages == null ? '-' : d.apiPages) + '；接口用户: ' + (d.apiUsers == null ? '-' : d.apiUsers) + '；DOM 行: ' + (d.domUsers == null ? '-' : d.domUsers) + '；合并: ' + (d.merged == null ? '-' : d.merged));
      lines.push('结束原因: ' + (d.reason || '-'));
      lines.push('互关（本次采集）: ' + (d.mutualTrue == null ? '-' : d.mutualTrue + ' 人') + '（已判定互关/非互关共 ' + (d.mutualKnown == null ? '-' : d.mutualKnown) + ' 人）');
      lines.push('底部提示原文: ' + (d.footer ? '"' + d.footer + '"' : '（空）'));
      lines.push('到底后复核轮数: ' + (d.verifyRounds == null ? '-' : d.verifyRounds) + '；最终在底部: ' + (d.atBottom ? '是' : '否') + '；复核后仍少: ' + (d.verifyShort ? '是' : '否'));
      lines.push('滚动容器: ' + (d.scroller || '-'));
      lines.push('耗时: ' + Math.round((d.durationMs || 0) / 1000) + ' 秒');
    }
    if (S.statusLine) lines.push('面板状态: ' + S.statusLine);
    lines.push('其他: auto=' + !!(S.settings && S.settings.auto) + ', fast 已移除, 页面=' + location.pathname);
    return lines.join('\n');
  }

  function fallbackCopy(text) {
    let ok = false;
    let ta = null;
    try {
      ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      (document.body || document.documentElement).appendChild(ta);
      ta.focus();
      ta.select();
      ok = document.execCommand('copy');
    } catch (e) { ok = false; }
    try { if (ta && ta.parentNode) ta.parentNode.removeChild(ta); } catch (e) {}
    return ok;
  }

  function copyDiagnostics() {
    const text = diagnosticsText();
    const done = () => toast('诊断信息已复制，可直接粘贴反馈', 2600);
    const fail = () => toast('复制失败，请手动截图面板或重试', 3200);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(() => { if (fallbackCopy(text)) done(); else fail(); });
        return;
      }
    } catch (e) {}
    if (fallbackCopy(text)) done(); else fail();
  }

  /* ======================================================================
   * 6. 面板 UI（Shadow DOM 隔离）
   * ==================================================================== */
  const SHADOW_HTML = `
<style>
  :host { display: block; }
  * { box-sizing: border-box; }
  .wrap { width: 348px; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; font-size: 13px; line-height: 1.55; color: #f2f3f7; user-select: none; -webkit-font-smoothing: antialiased; }
  .wrap.collapsed { width: auto; }
  .card { position: relative; padding: 14px 14px 12px; border-radius: 16px; border: 1px solid rgba(255,255,255,.09); background: linear-gradient(168deg, rgba(30,32,48,.97) 0%, rgba(17,18,30,.98) 100%); box-shadow: 0 20px 50px rgba(0,0,0,.5), inset 0 1px 0 rgba(255,255,255,.06); backdrop-filter: blur(16px); }
  .wrap.collapsed .card { display: none; }
  .ball { display: none; align-items: center; gap: 7px; height: 42px; padding: 0 14px; border-radius: 21px; background: linear-gradient(135deg, #fe2c55, #ff5f7e); color: #fff; font-weight: 600; font-size: 13px; white-space: nowrap; cursor: pointer; box-shadow: 0 8px 24px rgba(254,44,85,.42); }
  .wrap.collapsed .ball { display: inline-flex; }
  .bdot { width: 8px; height: 8px; border-radius: 50%; background: #fff; opacity: .9; }
  .hd { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
  .logo { flex: none; width: 22px; height: 22px; border-radius: 7px; display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 12px; color: #fff; background: linear-gradient(135deg, #fe2c55, #25f4ee); }
  .ttl { flex: 1; font-size: 14px; font-weight: 700; letter-spacing: .2px; }
  .ghost { background: transparent; border: none; color: #9ca0b3; font-family: inherit; font-size: 12px; padding: 3px 6px; border-radius: 6px; cursor: pointer; }
  .ghost:hover { background: rgba(255,255,255,.08); color: #fff; }
  .status { min-height: 18px; font-size: 12px; color: #c9cce0; word-break: break-all; }
  .bar { height: 4px; margin: 8px 0 12px; border-radius: 3px; overflow: hidden; background: rgba(255,255,255,.08); }
  .bar > i { display: block; width: 0%; height: 100%; border-radius: 3px; background: linear-gradient(90deg, #fe2c55, #ff8a9e); transition: width .35s ease; }
  .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin-bottom: 12px; }
  .st { padding: 8px 4px 7px; text-align: center; border-radius: 10px; background: rgba(255,255,255,.05); border: 1px solid rgba(255,255,255,.05); }
  .st b { display: block; font-size: 17px; font-weight: 800; line-height: 1.2; letter-spacing: .3px; }
  .st span { font-size: 11px; color: #969ab0; white-space: nowrap; }
  .st.gone b { color: #ff7b8b; }
  .st.mutual b { color: #7fd3ff; }
  .st.new b { color: #4be3a8; }
  .acts { display: flex; gap: 8px; margin-bottom: 10px; }
  .btn { flex: 1; height: 36px; padding: 0 12px; border-radius: 9px; border: 1px solid rgba(255,255,255,.12); background: rgba(255,255,255,.06); color: #f2f3f7; font-family: inherit; font-size: 13px; font-weight: 600; white-space: nowrap; cursor: pointer; transition: .15s; }
  .btn:hover { background: rgba(255,255,255,.12); }
  .btn:disabled { opacity: .45; cursor: not-allowed; }
  .btn.primary { flex: 1.4; border-color: transparent; background: linear-gradient(135deg, #fe2c55, #ff4f6d); box-shadow: 0 6px 16px rgba(254,44,85,.32); }
  .btn.primary:hover { filter: brightness(1.08); }
  .btn.danger { flex: 1.4; border-color: transparent; background: linear-gradient(135deg, #b3203a, #d92c4c); box-shadow: 0 6px 16px rgba(217,44,76,.3); }
  .meta { margin-bottom: 10px; font-size: 11.5px; line-height: 1.55; color: #8e92a8; word-break: break-all; }
  .opts { display: flex; flex-direction: column; gap: 7px; margin-bottom: 10px; padding: 9px 10px; border-radius: 10px; background: rgba(255,255,255,.04); font-size: 12px; color: #c2c6da; }
  .opts .sec { font-size: 10.5px; color: #7d8198; letter-spacing: .5px; }
  .opts label { display: flex; align-items: center; gap: 7px; cursor: pointer; }
  .opts input[type=checkbox] { width: 14px; height: 14px; margin: 0; accent-color: #fe2c55; }
  .opts .row { justify-content: space-between; cursor: default; }
  .opts select { margin-left: auto; padding: 2px 4px; border-radius: 6px; border: 1px solid rgba(255,255,255,.14); background: #23263a; color: #fff; font-family: inherit; font-size: 12px; }
  .opts select:disabled { opacity: .4; }
  .foot { display: flex; gap: 6px; }
  .foot button { flex: 1; height: 28px; padding: 0 4px; border-radius: 8px; border: 1px solid rgba(255,255,255,.1); background: transparent; color: #b9bdd2; font-family: inherit; font-size: 11.5px; white-space: nowrap; cursor: pointer; }
  .foot button:hover { background: rgba(255,255,255,.08); color: #fff; }
  .toast { position: absolute; left: 50%; bottom: 10px; max-width: 90%; padding: 7px 12px; border-radius: 9px; border: 1px solid rgba(255,255,255,.12); background: rgba(10,11,18,.96); color: #fff; font-size: 12px; text-align: center; opacity: 0; pointer-events: none; transform: translate(-50%, 12px); transition: .25s; z-index: 5; }
  .toast.show { opacity: 1; transform: translate(-50%, 0); }
  .view { display: none; }
  .view.on { display: block; }
  .list-hd { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
  .lt { flex: 1; font-size: 14px; font-weight: 700; }
  .list-sum { margin: 0 0 8px; font-size: 11px; line-height: 1.5; color: #8e92a8; }
  .tabs { display: flex; gap: 4px; margin-bottom: 8px; padding: 3px; border-radius: 10px; background: rgba(255,255,255,.05); }
  .tabs button { flex: 1; height: 26px; border: none; border-radius: 8px; background: transparent; color: #a9adc2; font-family: inherit; font-size: 11.5px; white-space: nowrap; cursor: pointer; }
  .tabs button.on { background: rgba(254,44,85,.92); color: #fff; font-weight: 600; }
  .search { width: 100%; height: 30px; margin-bottom: 8px; padding: 0 10px; border-radius: 8px; border: 1px solid rgba(255,255,255,.08); background: rgba(255,255,255,.06); color: #fff; font-family: inherit; font-size: 12px; outline: none; }
  .search:focus { border-color: rgba(254,44,85,.6); }
  .search::placeholder { color: #7d8198; }
  .list { max-height: 44vh; overflow-y: auto; margin: 0 -4px; padding: 0 4px; }
  .row { margin-bottom: 6px; padding: 9px 10px; border-radius: 10px; background: rgba(255,255,255,.04); }
  .l1 { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  a.nick { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #fff; font-size: 13px; font-weight: 600; text-decoration: none; }
  a.nick:hover { color: #ff8a9e; text-decoration: underline; }
  span.nick { color: #fff; font-size: 13px; font-weight: 600; }
  .badge { padding: 1px 6px; border-radius: 20px; font-size: 10px; white-space: nowrap; }
  .badge.gone { color: #ff8a9b; background: rgba(255,90,110,.16); border: 1px solid rgba(255,90,110,.3); }
  .badge.new { color: #56e3ae; background: rgba(60,220,160,.14); border: 1px solid rgba(60,220,160,.28); }
  .badge.rename { color: #ffc861; background: rgba(255,190,80,.14); border: 1px solid rgba(255,190,80,.28); }
  .badge.mutual { color: #7fd3ff; background: rgba(80,180,255,.14); border: 1px solid rgba(80,180,255,.3); }
  .badge.mutualgone { color: #ffb0b0; background: rgba(255,110,130,.2); border: 1px solid rgba(255,110,130,.45); }
  .l2 { margin-top: 3px; font-size: 11.5px; color: #a3a7bd; word-break: break-all; }
  .l2 a { color: #7fb7ff; text-decoration: none; }
  .l2 a:hover { text-decoration: underline; }
  .l3 { margin-top: 2px; font-size: 10.5px; color: #7d8198; }
  .l4 { margin-top: 2px; font-size: 10.5px; color: #c9a45f; word-break: break-all; }
  .empty { padding: 26px 0; text-align: center; font-size: 12px; color: #7d8198; }
  .more { width: 100%; height: 28px; margin-top: 4px; border-radius: 8px; border: 1px dashed rgba(255,255,255,.18); background: transparent; color: #b9bdd2; font-family: inherit; font-size: 12px; cursor: pointer; }
  .more:hover { background: rgba(255,255,255,.06); }
  .list-foot { display: flex; justify-content: space-between; gap: 6px; margin-top: 6px; font-size: 11px; color: #7d8198; }
</style>
<div class="wrap" id="wrap">
  <div class="ball" id="ball"><i class="bdot"></i><span id="ballText">互关检测</span></div>
  <div class="card">
    <div class="view on" id="viewMain">
      <div class="hd">
        <div class="logo">互</div>
        <div class="ttl">互关取关检测</div>
        <button class="ghost" id="btnDiag" title="复制诊断信息（如采集数量不对，可复制发给开发者排查）">诊断</button>
        <button class="ghost" id="btnHide" title="收起为小浮窗">收起</button>
      </div>
      <div class="status" id="statusText">等待手动采集</div>
      <div class="bar"><i id="barFill"></i></div>
      <div class="stats">
        <div class="st"><b id="statFollowing">0</b><span>关注中</span></div>
        <div class="st mutual"><b id="statMutual">0</b><span>互关</span></div>
        <div class="st gone"><b id="statMutualLost">0</b><span>互关后取关</span></div>
        <div class="st new"><b id="statNew">0</b><span>新关注</span></div>
      </div>
      <div class="acts">
        <button class="btn primary" id="btnStart">立即采集并备份</button>
        <button class="btn" id="btnList">查看名单</button>
      </div>
      <div class="meta" id="metaText">尚未采集过。点击上方按钮采集关注列表并备份。</div>
      <div class="opts">
        <div class="sec">设置</div>
        <label><input type="checkbox" id="optAuto">进入我的主页时自动采集（默认关闭）</label>
        <label class="row">自动采集间隔
          <select id="optCooldown">
            <option value="0">每次进入</option>
            <option value="1">1 小时</option>
            <option value="6">6 小时</option>
            <option value="24">24 小时</option>
          </select>
        </label>
      </div>
      <div class="foot">
        <button id="btnExportJson">导出 JSON</button>
        <button id="btnExportCsv">导出 CSV</button>
        <button id="btnImport">导入</button>
        <button id="btnClear">清空</button>
      </div>
    </div>
    <div class="view" id="viewList">
      <div class="list-hd">
        <button class="ghost" id="btnBack" style="padding-left:0">← 返回</button>
        <div class="lt">关注名单</div>
      </div>
      <div id="listSummary" class="list-sum"></div>
      <div class="tabs" id="tabs">
        <button data-tab="mutualLost">互关后取关</button>
        <button data-tab="mutual">互关</button>
        <button data-tab="removed">不再关注</button>
        <button data-tab="all">全部</button>
        <button data-tab="new">新关注</button>
        <button data-tab="renamed">改过名</button>
      </div>
      <input class="search" id="searchInput" placeholder="搜索昵称 / 抖音号 / 曾用名" autocomplete="off">
      <div class="list" id="listBody"></div>
      <button class="more" id="btnMore" style="display:none">显示更多</button>
      <div class="list-foot"><span>数据仅保存在本机浏览器</span><span id="ownerHint"></span></div>
    </div>
    <div class="toast" id="toast"></div>
  </div>
</div>`;

  function mountPanel() {
    if (S.ui && S.ui.host && S.ui.host.isConnected) {
      S.ui.host.style.display = S.settings.hidden ? 'none' : '';
      return;
    }
    const old = document.getElementById(HOST_ID);
    if (old) old.remove();
    const parent = document.body || document.documentElement;
    if (!parent) return;

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;right:16px;bottom:22px;z-index:2147483646;';
    parent.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = SHADOW_HTML;

    const $ = (id) => root.getElementById(id);
    const els = {
      wrap: $('wrap'), ball: $('ball'), ballText: $('ballText'),
      viewMain: $('viewMain'), viewList: $('viewList'),
      statusText: $('statusText'), barFill: $('barFill'), toast: $('toast'),
      statFollowing: $('statFollowing'), statMutual: $('statMutual'), statMutualLost: $('statMutualLost'), statNew: $('statNew'),
      btnStart: $('btnStart'), btnList: $('btnList'), btnHide: $('btnHide'), btnBack: $('btnBack'), btnDiag: $('btnDiag'),
      metaText: $('metaText'), optAuto: $('optAuto'), optCooldown: $('optCooldown'),
      btnExportJson: $('btnExportJson'), btnExportCsv: $('btnExportCsv'), btnImport: $('btnImport'), btnClear: $('btnClear'),
      listSummary: $('listSummary'), tabs: $('tabs'), searchInput: $('searchInput'),
      listBody: $('listBody'), btnMore: $('btnMore'), ownerHint: $('ownerHint')
    };
    S.ui = { host: host, root: root, els: els, view: 'main' };

    els.btnStart.addEventListener('click', () => {
      if (S.session && S.session.active) {
        stopCurrentSession();
      } else {
        startCollection(false).catch((e) => { try { console.error(e); } catch (x) {} toast('采集出错，请重试'); });
      }
    });
    els.btnList.addEventListener('click', () => {
      S.listTab = null;
      S.search = '';
      S.listLimit = 80;
      els.searchInput.value = '';
      switchView('list');
      renderList();
    });
    els.btnBack.addEventListener('click', () => switchView('main'));
    els.btnHide.addEventListener('click', () => {
      S.settings.collapsed = true;
      saveSettings();
      refreshMainUI();
    });
    els.ball.addEventListener('click', () => {
      S.settings.collapsed = false;
      saveSettings();
      refreshMainUI();
    });
    els.optAuto.addEventListener('change', () => {
      S.settings.auto = !!els.optAuto.checked;
      saveSettings();
      refreshMainUI();
    });
    els.optCooldown.addEventListener('change', () => {
      S.settings.cooldownHours = Number(els.optCooldown.value) || 0;
      saveSettings();
      refreshMainUI();
    });
    els.btnExportJson.addEventListener('click', exportJson);
    els.btnExportCsv.addEventListener('click', exportCsv);
    els.btnImport.addEventListener('click', importJson);
    els.btnClear.addEventListener('click', clearCurrentOwner);
    els.btnDiag.addEventListener('click', copyDiagnostics);
    els.tabs.addEventListener('click', (e) => {
      let b = e.target;
      while (b && b !== els.tabs && !(b.getAttribute && b.getAttribute('data-tab'))) b = b.parentElement;
      if (!b || b === els.tabs) return;
      S.listTab = b.getAttribute('data-tab');
      S.listLimit = 80;
      renderList();
    });
    els.searchInput.addEventListener('input', () => {
      S.search = els.searchInput.value || '';
      S.listLimit = 80;
      renderList();
    });
    els.btnMore.addEventListener('click', () => {
      S.listLimit = (S.listLimit || 80) + 120;
      renderList();
    });

    host.style.display = S.settings.hidden ? 'none' : '';
    refreshMainUI();
  }

  function switchView(name) {
    if (!S.ui) return;
    S.ui.view = name;
    const els = S.ui.els;
    els.viewMain.classList.toggle('on', name === 'main');
    els.viewList.classList.toggle('on', name === 'list');
  }

  function setStatus(text) {
    S.statusLine = text;
    if (S.ui) S.ui.els.statusText.textContent = text;
  }

  function updateProgressUI(sess, prefix) {
    if (!S.ui) return;
    const target = Math.max(Number(sess.total) || 0, Number(sess.expectedTotal) || 0);
    let pct = 0;
    if (target) pct = Math.min(99, Math.round(sess.userCount / target * 100));
    S.ui.els.barFill.style.width = Math.max(target ? 4 : 8, pct) + '%';
    S.ui.els.statusText.textContent = (prefix || '采集中') + ' · 已加载 ' + sess.userCount + ' 人' + (target ? ' / 约 ' + target : '') + ' · 第 ' + Math.max(1, sess.apiRespCount) + ' 页';
  }

  function listSummaryText(st) {
    return '关注中 ' + st.following + ' · 互关 ' + st.mutual + ' · 互关后取关 ' + st.mutualLost + ' · 不再关注 ' + st.removed;
  }

  function refreshMainUI() {
    if (!S.ui) return;
    const els = S.ui.els;
    const owner = currentOwner();
    const st = ownerStats(owner);
    const running = !!(S.session && S.session.active);

    els.statFollowing.textContent = String(st.following);
    els.statMutual.textContent = String(st.mutual);
    els.statMutualLost.textContent = String(st.mutualLost);
    els.statNew.textContent = String(st.newFollowing);

    els.btnStart.textContent = running ? '停止采集' : '立即采集并备份';
    els.btnStart.classList.toggle('primary', !running);
    els.btnStart.classList.toggle('danger', running);

    els.optAuto.checked = !!S.settings.auto;
    els.optCooldown.value = String(S.settings.cooldownHours == null ? 6 : S.settings.cooldownHours);
    els.optCooldown.disabled = !S.settings.auto;

    const lr = st.last;
    let meta;
    if (!lr) {
      meta = '尚未采集过。点击上方按钮采集关注列表并备份，第一份快照会作为对比基线。';
    } else {
      meta = '上次采集 ' + fmtTime(lr.at) + ' · ' + lr.count + ' 人 · ' + (lr.complete ? '完整' : (lr.limited ? '网页端受限' : (lr.truncated ? '未确认完整' : '不完整')));
      if (lr.isBaseline) meta += ' · 已建立基线 · 互关 ' + lr.mutualCount + ' 人';
      else {
        const b = [];
        if (lr.newCount) b.push('新关注 ' + lr.newCount);
        if (lr.mutualLostNewCount) b.push('互关后取关 ' + lr.mutualLostNewCount);
        if (lr.mutualBackNewCount) b.push('重新互关 ' + lr.mutualBackNewCount);
        if (lr.renamed) b.push('改名 ' + lr.renamed);
        if (lr.removedNewCount) b.push('不再关注 ' + lr.removedNewCount);
        if (b.length) meta += ' · ' + b.join(' / ');
      }
      const totalForMeta = Number(lr.expected || lr.total) || 0;
      if (lr.limited) {
        meta += ' · 网页端可见 ' + lr.count + (totalForMeta ? ' / 主页 ' + totalForMeta : '') + '（页面有火山版提示）';
      } else if (lr.truncated) {
        meta += ' · 已加载 ' + lr.count + (totalForMeta ? ' / 主页 ' + totalForMeta : '') + '（未检测到结束提示）';
      }
      if (st.mutualLost > 0) meta += ' · 互关后取关共 ' + st.mutualLost + ' 人';
      if (st.removed > 0) meta += ' · 不再关注共 ' + st.removed + ' 人';
      if (lr.suspicious) meta += ' · 本次数量异常，未更新不再关注名单';
      else if (!lr.complete) meta += ' · 未更新不再关注名单';
    }
    els.metaText.textContent = meta;
    els.listSummary.textContent = listSummaryText(st);
    els.ballText.textContent = st.mutualLost ? '互关检测 · 互关后取关 ' + st.mutualLost : '互关检测';
    els.wrap.classList.toggle('collapsed', !!S.settings.collapsed);

    const key = currentOwnerKey();
    els.ownerHint.textContent = key && key !== 'default' ? '账号 ' + String(key).slice(-6) : '';

    if (!running) {
      els.statusText.textContent = S.statusLine || (lr ? '空闲（上次采集：' + fmtTime(lr.at) + '）' : '等待手动采集');
      els.barFill.style.width = lr && lr.count ? '100%' : '0%';
    }
  }

  /* ---------------- 名单列表 ---------------- */
  function listRecords(owner) {
    const tab = S.listTab || 'all';
    const recs = [];
    const map = owner.followers || {};
    for (const k in map) {
      const r = map[k];
      if (tab === 'mutualLost') { if (r.status !== 'removed' && r.mutual === false && r.wasMutual === true && r.mutualLostAt > 0) recs.push(r); }
      else if (tab === 'mutual') { if (r.status !== 'removed' && r.mutual === true) recs.push(r); }
      else if (tab === 'removed') { if (r.status === 'removed') recs.push(r); }
      else if (tab === 'new') { if (r.status !== 'removed' && !r.fromBaseline) recs.push(r); }
      else if (tab === 'renamed') { if (r.prevNames && r.prevNames.length) recs.push(r); }
      else recs.push(r);
    }
    const q = (S.search || '').trim().toLowerCase();
    let out = recs;
    if (q) {
      out = recs.filter((r) => {
        const hay = [(r.nickname || ''), (r.uniqueId || ''), (r.shortId || ''), (r.prevNames || []).join(' ')].join(' ').toLowerCase();
        return hay.indexOf(q) >= 0;
      });
    }
    if (tab === 'mutualLost') out.sort((a, b) => (b.mutualLostAt || 0) - (a.mutualLostAt || 0));
    else if (tab === 'removed') out.sort((a, b) => (b.removedAt || 0) - (a.removedAt || 0));
    else if (tab === 'renamed') out.sort((a, b) => (b.nicknameChangedAt || 0) - (a.nicknameChangedAt || 0));
    else if (tab === 'new') out.sort((a, b) => (b.firstSeen || 0) - (a.firstSeen || 0));
    else if (tab === 'mutual') out.sort((a, b) => String(a.nickname || '').localeCompare(String(b.nickname || ''), 'zh-Hans-CN'));
    else {
      out.sort((a, b) => {
        if ((a.status === 'removed') !== (b.status === 'removed')) return a.status === 'removed' ? 1 : -1;
        if (a.status === 'removed') return (b.removedAt || 0) - (a.removedAt || 0);
        const am = a.mutual === true ? 0 : 1, bm = b.mutual === true ? 0 : 1;
        if (am !== bm) return am - bm;
        return String(a.nickname || '').localeCompare(String(b.nickname || ''), 'zh-Hans-CN');
      });
    }
    return out;
  }

  function makeBadge(kind, text) {
    const s = document.createElement('span');
    s.className = 'badge ' + kind;
    s.textContent = text;
    return s;
  }

  function relationLabel(r) {
    if (r.status === 'removed') return '已不在关注列表';
    if (r.mutual === true) return '互相关注';
    if (r.mutual === false) return (r.wasMutual === true && r.mutualLostAt > 0) ? '已关注（原互相关注）' : '已关注';
    return '未知';
  }

  function buildRow(r, owner) {
    const row = document.createElement('div');
    row.className = 'row';

    const l1 = document.createElement('div');
    l1.className = 'l1';
    const href = recordHref(r);
    let nickEl;
    if (href) {
      nickEl = document.createElement('a');
      nickEl.className = 'nick';
      nickEl.href = href;
      nickEl.target = '_blank';
      nickEl.rel = 'noopener noreferrer';
      nickEl.title = '打开抖音主页：' + href;
    } else {
      nickEl = document.createElement('span');
      nickEl.className = 'nick';
    }
    nickEl.textContent = r.nickname || '（无昵称）';
    l1.appendChild(nickEl);

    if (r.status === 'removed') l1.appendChild(makeBadge('gone', '已不在关注列表'));
    else if (r.mutual === true) l1.appendChild(makeBadge('mutual', '互关'));
    else if (r.mutual === false && r.wasMutual === true && r.mutualLostAt > 0) l1.appendChild(makeBadge('mutualgone', '互关后取关'));
    const lastAt = owner.lastRun ? owner.lastRun.at : 0;
    if (r.status !== 'removed' && !r.fromBaseline && lastAt && (r.firstSeen || 0) >= lastAt - 7 * 86400000) l1.appendChild(makeBadge('new', '新关注'));
    if (r.prevNames && r.prevNames.length) l1.appendChild(makeBadge('rename', '改过名'));
    row.appendChild(l1);

    const l2 = document.createElement('div');
    l2.className = 'l2';
    l2.appendChild(document.createTextNode('关系：' + relationLabel(r) + ' · 抖音号：' + (r.uniqueId || r.shortId || '未设置')));
    if (href) {
      l2.appendChild(document.createTextNode(' · 主页：'));
      const a = document.createElement('a');
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = href;
      a.title = href;
      a.style.display = 'inline-block';
      a.style.maxWidth = '175px';
      a.style.overflow = 'hidden';
      a.style.textOverflow = 'ellipsis';
      a.style.whiteSpace = 'nowrap';
      a.style.verticalAlign = 'bottom';
      l2.appendChild(a);
    }
    row.appendChild(l2);

    const l3 = document.createElement('div');
    l3.className = 'l3';
    let t = '首次发现 ' + fmtTime(r.firstSeen) + ' · 最近确认 ' + fmtTime(r.lastSeen);
    if (r.status === 'removed') t += ' · 不再关注于 ' + fmtTime(r.removedAt);
    if (r.mutual === false && r.wasMutual === true && r.mutualLostAt > 0) t += ' · 互关后取关于 ' + fmtTime(r.mutualLostAt);
    if (r.followBackCount) t += ' · 重新关注过 ' + r.followBackCount + ' 次';
    l3.textContent = t;
    row.appendChild(l3);

    if (r.prevNames && r.prevNames.length) {
      const l4 = document.createElement('div');
      l4.className = 'l4';
      l4.textContent = '曾用名：' + r.prevNames.join(' → ');
      row.appendChild(l4);
    }
    return row;
  }

  function renderList() {
    if (!S.ui) return;
    const els = S.ui.els;
    const owner = currentOwner();
    const st = ownerStats(owner);
    if (!S.listTab) S.listTab = st.mutualLost > 0 ? 'mutualLost' : 'all';

    const tabBtns = els.tabs.querySelectorAll('button[data-tab]');
    for (const b of tabBtns) b.classList.toggle('on', b.getAttribute('data-tab') === S.listTab);

    const all = listRecords(owner);
    const total = all.length;
    const limit = S.listLimit || 80;
    const slice = all.slice(0, limit);

    els.listSummary.textContent = listSummaryText(st);
    els.listBody.textContent = '';
    if (!slice.length) {
      const d = document.createElement('div');
      d.className = 'empty';
      if (S.search) d.textContent = '没有匹配的记录';
      else if (S.listTab === 'mutualLost') d.textContent = '暂无「互关后取关」的人。需要先记录到互关，之后对方取关你（关系从互相关注变为已关注）才会出现在这里。';
      else if (S.listTab === 'mutual') d.textContent = '暂无互关记录，先采集一次关注列表。';
      else if (S.listTab === 'removed') d.textContent = '暂无「不再关注」的人。完整采集时，上次还在关注列表、这次不在的人会出现在这里（通常是你自己取消了关注，或账号注销/被封禁）。';
      else if (S.listTab === 'new') d.textContent = '暂无新增关注记录。基线之后新关注的账号会列在这里。';
      else if (S.listTab === 'renamed') d.textContent = '暂未发现改过名的关注对象。';
      else d.textContent = '暂无关注记录，先点「立即采集并备份」。';
      els.listBody.appendChild(d);
    } else {
      const frag = document.createDocumentFragment();
      for (const r of slice) frag.appendChild(buildRow(r, owner));
      els.listBody.appendChild(frag);
    }
    if (total > slice.length) {
      els.btnMore.style.display = '';
      els.btnMore.textContent = '显示更多（还有 ' + (total - slice.length) + ' 条）';
    } else {
      els.btnMore.style.display = 'none';
    }
  }

  /* ---------------- 导出 / 导入 / 清空 ---------------- */
  function downloadText(filename, text, mime) {
    const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    (document.body || document.documentElement).appendChild(a);
    try { a.click(); } catch (e) {}
    setTimeout(() => {
      try { a.remove(); } catch (e) {}
      try { URL.revokeObjectURL(url); } catch (e) {}
    }, 2000);
  }

  function exportBase() {
    const key = String(currentOwnerKey() || 'default');
    const tag = key.replace(/[^A-Za-z0-9]/g, '').slice(-8) || 'account';
    return 'douyin_mutual_' + tag + '_' + fileStamp();
  }

  function exportJson() {
    const key = currentOwnerKey();
    const owner = getOwner(key);
    const payload = {
      app: 'douyin-mutual-monitor', version: 1,
      exportedAt: new Date().toISOString(), ownerKey: key,
      followers: owner.followers || {}, runs: owner.runs || [], lastRun: owner.lastRun || null,
      settings: S.settings
    };
    downloadText(exportBase() + '.json', JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
    toast('已导出 JSON 备份（' + Object.keys(owner.followers || {}).length + ' 条记录）');
  }

  function csvCell(v) {
    const s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function exportCsv() {
    const owner = currentOwner();
    const map = owner.followers || {};
    const list = [];
    for (const k in map) list.push(map[k]);
    list.sort((a, b) => {
      if ((a.status === 'removed') !== (b.status === 'removed')) return a.status === 'removed' ? 1 : -1;
      return String(a.nickname || '').localeCompare(String(b.nickname || ''), 'zh-Hans-CN');
    });
    const rows = [['关注状态', '与我的关系', '昵称', '抖音号', '个人主页', '首次发现', '最近确认', '互关后取关时间', '不再关注时间', '曾用名']];
    for (const r of list) {
      rows.push([
        r.status === 'removed' ? '已不在关注列表' : '关注中',
        relationLabel(r),
        r.nickname || '',
        r.uniqueId || r.shortId || '',
        recordHref(r),
        fmtTime(r.firstSeen),
        fmtTime(r.lastSeen),
        (r.wasMutual === true && r.mutual === false && r.mutualLostAt) ? fmtTime(r.mutualLostAt) : '',
        r.status === 'removed' && r.removedAt ? fmtTime(r.removedAt) : '',
        (r.prevNames || []).join(' / ')
      ]);
    }
    const csv = '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
    downloadText(exportBase() + '.csv', csv, 'text/csv;charset=utf-8');
    toast('已导出 CSV（' + list.length + ' 条记录）');
  }

  function importJson() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
    (document.body || document.documentElement).appendChild(input);
    input.addEventListener('change', () => {
      const f = input.files && input.files[0];
      if (!f) { try { input.remove(); } catch (e) {} return; }
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const obj = JSON.parse(String(reader.result || ''));
          if (!obj || typeof obj !== 'object' || !obj.followers || typeof obj.followers !== 'object') throw new Error('bad format');
          const cnt = Object.keys(obj.followers).length;
          let ok = true;
          try { ok = confirm('导入 ' + cnt + ' 条关注记录将覆盖当前账号的数据，是否继续？'); } catch (e) { ok = true; }
          if (!ok) return;
          const key = obj.ownerKey || S.data.activeOwner || 'default';
          S.data.owners[key] = {
            followers: obj.followers,
            runs: Array.isArray(obj.runs) ? obj.runs : [],
            lastRun: obj.lastRun || null,
            lastAttemptAt: Date.now(),
            createdAt: Date.now(),
            updatedAt: Date.now()
          };
          S.data.activeOwner = key;
          saveData();
          S.statusLine = '已导入 ' + cnt + ' 条记录';
          refreshMainUI();
          renderList();
          toast('已导入 ' + cnt + ' 条记录');
        } catch (e) {
          toast('导入失败：文件格式不正确');
        }
      };
      reader.onerror = () => toast('读取文件失败');
      reader.readAsText(f);
      try { input.remove(); } catch (e) {}
    });
    input.click();
  }

  function clearCurrentOwner() {
    const key = currentOwnerKey();
    const owner = getOwner(key);
    const n = Object.keys(owner.followers || {}).length;
    if (!n) { toast('当前账号没有可清空的数据'); return; }
    let ok = false;
    try { ok = confirm('确定清空当前账号的 ' + n + ' 条关注记录吗？此操作不可恢复，建议先导出 JSON 备份。'); } catch (e) { ok = true; }
    if (!ok) return;
    owner.followers = {};
    owner.runs = [];
    owner.lastRun = null;
    owner.lastAttemptAt = 0;
    owner.updatedAt = Date.now();
    saveData();
    S.lastResult = null;
    S.statusLine = '已清空当前账号数据，可重新采集建立基线';
    refreshMainUI();
    renderList();
    toast('已清空当前账号数据');
  }

  /* ======================================================================
   * 7. 路由监听与自动采集（默认关闭，由设置选项控制）
   * ==================================================================== */
  function onEnterSelf() {
    S.enteredAt = Date.now();
    S.autoProbeAt = 0;
    S.autoDoneForEntry = false;
    mountPanel();
    refreshMainUI();
    if (S.ui) S.ui.host.style.display = S.settings.hidden ? 'none' : '';
  }

  function onLeaveSelf() {
    if (S.ui) S.ui.host.style.display = 'none';
    S.autoDoneForEntry = false;
    if (S.session && S.session.active) S.session.stopping = true;
  }

  function maybeAutoStart() {
    if (!S.settings.auto) return;
    if (S.session && S.session.active) return;
    if (S.autoDoneForEntry) return;
    if (document.visibilityState === 'hidden') { S.enteredAt = Date.now(); return; }
    if (Date.now() - S.enteredAt > 25000) return;

    const cd = cooldownMs();
    if (cd > 0) {
      const owner = getOwner(S.data.activeOwner || 'default');
      const last = Math.max(owner.lastRun ? owner.lastRun.at : 0, owner.lastAttemptAt || 0);
      if (last && Date.now() - last < cd) return;
    }
    if (Date.now() - S.autoProbeAt < 1200) return;
    S.autoProbeAt = Date.now();
    if (!findListContainer() && !findEntryCandidates().length) return;

    S.autoDoneForEntry = true;
    setTimeout(() => {
      if (S.selfNow && !(S.session && S.session.active)) {
        startCollection(true).catch((e) => { try { console.error(e); } catch (x) {} });
      }
    }, 500);
  }

  function routeTick() {
    let selfNow = false;
    try { selfNow = isSelfPage(); } catch (e) {}
    if (selfNow !== S.selfNow) {
      S.selfNow = selfNow;
      if (selfNow) onEnterSelf();
      else onLeaveSelf();
    }
    if (S.selfNow && S.settings) maybeAutoStart();
  }

  /* ======================================================================
   * 8. 消息、注入与启动
   * ==================================================================== */
  function onWindowMessage(ev) {
    const d = ev && ev.data;
    if (!d || d[TAG] !== true || d.dir !== 'to-sandbox') return;
    if (d.kind === 'ready') { S.injected = true; return; }
    if (d.kind === 'req') {
      const sess = S.session;
      if (sess && sess.active) {
        sess.reqCount++;
        if (!sess.ownerKey && d.url) {
          const ok = ownerKeyFromUrl(d.url);
          if (ok) sess.ownerKey = ok;
        }
      }
      return;
    }
    if (d.kind === 'api') {
      const sess = S.session;
      if (sess && sess.active) onApiMessage(sess, d);
    }
  }

  function injectPageScript() {
    const src = '(' + pageScript.toString() + ')();';
    const tryInject = () => {
      const parent = document.head || document.documentElement;
      if (!parent) return false;
      try {
        const s = document.createElement('script');
        s.textContent = src;
        s.setAttribute('data-dy-fans-monitor', '1');
        parent.appendChild(s);
        s.remove();
      } catch (e) {}
      return true;
    };
    if (tryInject()) return;
    try {
      const mo = new MutationObserver(() => {
        if (tryInject()) { try { mo.disconnect(); } catch (e) {} }
      });
      mo.observe(document.documentElement || document, { childList: true, subtree: true });
      setTimeout(() => { try { mo.disconnect(); } catch (e) {} }, 5000);
    } catch (e) {}
  }

  function registerMenus() {
    if (typeof GM_registerMenuCommand !== 'function') return;
    try {
      GM_registerMenuCommand('显示 / 隐藏互关取关检测面板', () => {
        S.settings.hidden = !S.settings.hidden;
        saveSettings();
        if (S.ui) S.ui.host.style.display = S.settings.hidden ? 'none' : '';
        if (!S.settings.hidden) { if (!S.selfNow) toast('面板会在进入个人主页时显示'); else toast('面板已显示'); }
      });
      GM_registerMenuCommand('立即采集关注列表（需在个人主页）', () => {
        if (!S.selfNow) return;
        if (S.session && S.session.active) { toast('已经在采集中'); return; }
        S.autoDoneForEntry = true;
        startCollection(false).catch((e) => { try { console.error(e); } catch (x) {} });
      });
    } catch (e) {}
  }

  function boot() {
    try { if (window.top !== window.self) return; } catch (e) { return; }
    S.settings = loadSettings();
    S.data = loadData();

    window.addEventListener('message', onWindowMessage);
    injectPageScript();
    registerMenus();

    setTimeout(() => {
      try { window.postMessage({ [TAG]: true, dir: 'to-page', kind: 'hello' }, '*'); } catch (e) {}
    }, 800);

    const begin = () => {
      routeTick();
      setInterval(routeTick, 900);
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', begin, { once: true });
    } else {
      begin();
    }
    window.addEventListener('popstate', () => { try { routeTick(); } catch (e) {} });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') { try { routeTick(); } catch (e) {} }
    });
  }

  boot();
})();
