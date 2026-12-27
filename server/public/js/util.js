/* TMessage 前端工具函数 */
(function (global) {
  'use strict';

  const AV_COLORS = ['#07C160', '#3B82F6', '#F59E0B', '#EF4444', '#8B5CF6', '#14B8A6', '#EC4899', '#6366F1', '#0EA5E9'];

  function esc(str) {
    return String(str === undefined || str === null ? '' : str).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  function colorOf(str) {
    let h = 0;
    const s = String(str || '?');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return AV_COLORS[h % AV_COLORS.length];
  }

  function initialOf(user) {
    const n = (user && (user.nickname || user.username)) || '?';
    return String(n).trim().slice(0, 1).toUpperCase();
  }

  /** 头像 HTML，size 为像素 */
  function avatarHTML(user, size, extraClass) {
    size = size || 44;
    const cls = 'avatar ' + (extraClass || '');
    if (user && user.avatar) {
      // 头像走 /uploads 鉴权（同源 Cookie 自动携带）；加载失败时 app.js 用
      // data-initial 兜底成首字母头像，不留破图。背景色与字号预先备好。
      const bg2 = colorOf((user && (user.username || user.nickname)) || '?');
      const fs2 = Math.round(size * 0.42);
      return '<span class="' + cls + '" data-initial="' + esc(initialOf(user)) +
        '" style="width:' + size + 'px;height:' + size + 'px;background:' + bg2 +
        ';font-size:' + fs2 + 'px">' +
        '<img src="' + esc(user.avatar) + '" alt="" loading="lazy"></span>';
    }
    const bg = colorOf((user && (user.username || user.nickname)) || '?');
    const fs = Math.round(size * 0.42);
    return '<span class="' + cls + '" style="width:' + size + 'px;height:' + size + 'px;background:' + bg + ';font-size:' + fs + 'px">' +
      esc(initialOf(user)) + '</span>';
  }

  function fmtTime(ts) {
    const d = new Date(ts);
    const now = new Date();
    const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
    if (d.toDateString() === now.toDateString()) return hm;
    const y = new Date(now.getTime() - 86400000);
    if (d.toDateString() === y.toDateString()) return '昨天 ' + hm;
    const diffDays = (now - d) / 86400000;
    if (diffDays < 7) return '星期' + '日一二三四五六'[d.getDay()] + ' ' + hm;
    if (d.getFullYear() === now.getFullYear()) return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;
    return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
  }

  /** 列表里的简版时间 */
  function fmtListTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
    if (d.toDateString() === now.toDateString()) return hm;
    const y = new Date(now.getTime() - 86400000);
    if (d.toDateString() === y.toDateString()) return '昨天';
    const diffDays = (now - d) / 86400000;
    if (diffDays < 7) return '星期' + '日一二三四五六'[d.getDay()];
    if (d.getFullYear() === now.getFullYear()) return (d.getMonth() + 1) + '/' + d.getDate();
    return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate();
  }

  function fmtLastSeen(ts) {
    if (!ts) return '离线';
    const diff = Date.now() - ts;
    if (diff < 60000) return '刚刚活跃';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前活跃';
    const d = new Date(ts);
    const now = new Date();
    const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
    if (d.toDateString() === now.toDateString()) return '今天 ' + hm + ' 活跃';
    const y = new Date(now.getTime() - 86400000);
    if (d.toDateString() === y.toDateString()) return '昨天 ' + hm + ' 活跃';
    return fmtTime(ts) + ' 活跃';
  }

  function fmtDuration(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m > 0 ? m + "'" + pad(s) + '"' : '' + s + '"';
  }

  function escapeReg(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  /** 文本中的网址自动成链 */
  function linkify(text) {
    const urlRe = /(https?:\/\/[^\s<]+)/gi;
    return text.replace(urlRe, function (u) {
      return '<a href="' + esc(u) + '" target="_blank" rel="noreferrer">' + esc(u) + '</a>';
    });
  }

  let toastTimer = null;
  function toast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 1900);
  }

  function throttle(fn, wait) {
    let last = 0;
    return function () {
      const now = Date.now();
      if (now - last >= wait) { last = now; fn.apply(this, arguments); }
    };
  }

  function isMobileLike() {
    return window.matchMedia('(max-width: 640px)').matches;
  }

  global.Tm = {
    esc: esc,
    colorOf: colorOf,
    avatarHTML: avatarHTML,
    fmtTime: fmtTime,
    fmtListTime: fmtListTime,
    fmtLastSeen: fmtLastSeen,
    fmtDuration: fmtDuration,
    linkify: linkify,
    toast: toast,
    throttle: throttle,
    isMobileLike: isMobileLike,
    escapeReg: escapeReg,
  };
})(window);
