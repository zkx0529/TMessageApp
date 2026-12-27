/* ======================================================================
   TMessage · 前端主程序
   ====================================================================== */
(function () {
  'use strict';

  const app = document.getElementById('app');
  const VERSION = '1.0';

  const state = {
    me: null,
    users: [],
    groups: [],
    peer: null,
    group: null,        // 当前群聊详情（含 members）
    chatType: '',       // '' | 'peer' | 'group'
    pendingMentions: [],// 群聊输入框里已 @ 的成员 [{id, nickname}]
    searchType: '',     // 全局搜索类型筛选 '' | text | image | video | voice
    messages: [],
    online: new Set(),
    es: null,
    reply: null,
    filter: '',
    panel: '',          // '' | 'emoji' | 'more'
    voiceMode: false,
    typingTimer: null,
    readTimer: null,
    loadingOlder: false,
    hasMore: false,
  };

  /* 品牌化状态：由 /api/server-info 下发（serverName / themeColor / announcement），
     拿不到时保持下面的默认外观，不影响登录/注册/聊天。 */
  const brand = {
    serverName: 'TMessage',
    themeColor: null,
    announcement: '',
  };

  /* ------------------------------------------------------------------ */
  /* 桌面通知（Notification API）                                        */
  /* 只在页面打开、SSE 连着时有效；关掉页面就没有通知。                   */
  /* 后台 Web Push 需要 HTTPS + Service Worker，局域网 HTTP 做不了，      */
  /* 这里不假装支持。通知不涉及网络请求，不需要放宽 CSP。                */
  /* ------------------------------------------------------------------ */

  const NOTIFY_ENABLED_KEY = 'tm_notify_enabled';
  const NOTIFY_PREVIEW_KEY = 'tm_notify_preview';

  function notifySupported() {
    return 'Notification' in window;
  }

  function notifyPermission() {
    return notifySupported() ? Notification.permission : 'unsupported';
  }

  function notifyEnabled() {
    try { return localStorage.getItem(NOTIFY_ENABLED_KEY) !== '0'; } catch (e) { return true; }
  }

  function notifyPreview() {
    try { return localStorage.getItem(NOTIFY_PREVIEW_KEY) === '1'; } catch (e) { return false; }
  }

  function setNotifyPref(key, on) {
    try { localStorage.setItem(key, on ? '1' : '0'); } catch (e) { /* 隐私模式下忽略 */ }
  }

  /** 仅由设置页按钮点击触发，绝不在进页面时自动弹授权框 */
  async function requestNotifyPermission() {
    if (!notifySupported()) return 'unsupported';
    try {
      return await Notification.requestPermission();
    } catch (e) {
      return notifyPermission();
    }
  }

  function messagePreviewText(m) {
    if (!m || m.recalled) return '发来一条新消息';
    if (m.type === 'image') return '[图片]';
    if (m.type === 'voice') return '[语音]';
    if (m.type === 'video') return '[视频]';
    const text = String(m.content || '').replace(/\s+/g, ' ').trim();
    return text.length > 80 ? text.slice(0, 80) + '…' : (text || '发来一条新消息');
  }

  /**
   * SSE 收到新消息时调用。页面在前台且正看着该会话则不弹；
   * 页面不在前台（切到别的标签/窗口）或不在当前会话时弹。
   * 正文默认不显示内容，只写「发来一条新消息」；设置里开了正文预览才显示。
   */
  function pageInFront() {
    return !document.hidden &&
      (typeof document.hasFocus !== 'function' || document.hasFocus());
  }

  function showNotification(title, body, tag, path) {
    if (!notifySupported() || Notification.permission !== 'granted') return;
    if (!notifyEnabled()) return;
    try {
      const n = new Notification(title, { body: body, tag: tag, icon: '/favicon.svg' });
      n.onclick = function () {
        try { window.focus(); } catch (e) { /* ignore */ }
        go(path);
        n.close();
      };
    } catch (e) { /* 个别浏览器构造 Notification 会抛错，静默降级 */ }
  }

  function maybeNotify(m, peerId, inThisChat) {
    if (!m || m.mine || m.recalled) return;
    if (pageInFront() && inThisChat) return;

    const sender = state.users.find(function (u) { return u.id === peerId; }) ||
      (state.peer && state.peer.id === peerId ? state.peer : null);
    const title = (sender && sender.nickname) || brand.serverName;
    showNotification(title,
      notifyPreview() ? messagePreviewText(m) : '发来一条新消息',
      'tmessage-' + peerId, // 同一会话的新通知替换旧的，不堆叠
      '/chat/' + peerId);
  }

  /** 群消息通知：免打扰不弹；被 @ 时强提醒（免打扰也弹，文案点明有人@我） */
  function maybeNotifyGroup(m, group, inThisChat) {
    if (!m || m.mine || m.recalled || !group) return;
    const mentioned = Array.isArray(m.mentions) && state.me &&
      m.mentions.map(Number).indexOf(Number(state.me.id)) >= 0;
    if (group.muted && !mentioned) return;
    if (pageInFront() && inThisChat) return;
    const senderName = m.senderNickname || '群成员';
    if (mentioned) {
      showNotification('有人@我 · ' + (group.name || '群聊'),
        senderName + ' 在群里@了你' + (notifyPreview() ? '：' + messagePreviewText(m) : ''),
        'tmessage-group-' + group.id, '/group/' + group.id);
    } else {
      showNotification(group.name || brand.serverName,
        notifyPreview() ? senderName + '：' + messagePreviewText(m) : '群里有新消息',
        'tmessage-group-' + group.id, '/group/' + group.id);
    }
  }

  /** 加入链接邀请码：优先 ?invite=CODE，也兼容 #/register?invite=CODE */
  function inviteCodeFromURL() {
    try {
      const q = new URLSearchParams(location.search || '');
      const v = q.get('invite');
      if (v) return v.trim().slice(0, 64);
    } catch (e) { /* ignore */ }
    const m = /[?&]invite=([^&#]+)/.exec(location.hash || '');
    if (m) {
      try { return decodeURIComponent(m[1]).trim().slice(0, 64); } catch (e) { return m[1].slice(0, 64); }
    }
    return '';
  }

  /* ------------------------------------------------------------------ */
  /* 图标                                                                */
  /* ------------------------------------------------------------------ */

  const ICON = {
    logo: '<svg viewBox="0 0 24 24" fill="none"><path d="M12 3.2c-4.9 0-8.9 3.3-8.9 7.4 0 2.3 1.3 4.4 3.4 5.8-.2 1.1-.8 2.2-1.7 3.1-.2.2 0 .6.3.5 1.6-.3 3-1 4.1-1.9 1 .2 1.9.3 2.8.3 4.9 0 8.9-3.3 8.9-7.4S16.9 3.2 12 3.2Z" fill="#fff"/><circle cx="8.7" cy="10.8" r="1.05" fill="currentColor"/><circle cx="12" cy="10.8" r="1.05" fill="currentColor"/><circle cx="15.3" cy="10.8" r="1.05" fill="currentColor"/></svg>',
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.4 10.6 12 3.6l8.6 7"/><path d="M5.6 9.7V20h12.8V9.7"/><path d="M9.8 20v-5.4h4.4V20"/></svg>',
    more: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="6.5" cy="6.5" r="2.4"/><circle cx="17.5" cy="6.5" r="2.4"/><circle cx="6.5" cy="17.5" r="2.4"/><circle cx="17.5" cy="17.5" r="2.4"/></svg>',
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1Z"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
    mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2.6" width="6" height="11.2" rx="3"/><path d="M5.2 11.2a6.8 6.8 0 0 0 13.6 0"/><path d="M12 18v3.2"/></svg>',
    keyboard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="2.4" y="5.6" width="19.2" height="12.8" rx="3"/><path d="M6.4 9.6h.01M9.6 9.6h.01M12.8 9.6h.01M16 9.6h.01M6.4 13h.01M9.6 13h.01M12.8 13h.01M16 13h.01M8.6 15.9h6.8"/></svg>',
    smile: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="8.8"/><path d="M8.4 14.3a4.4 4.4 0 0 0 7.2 0"/><circle cx="9.2" cy="9.9" r=".85" fill="currentColor" stroke="none"/><circle cx="14.8" cy="9.9" r=".85" fill="currentColor" stroke="none"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 8.2v7.6M8.2 12h7.6"/></svg>',
    image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.6" width="18" height="14.8" rx="3"/><circle cx="8.6" cy="9.8" r="1.6"/><path d="M4.4 17.6 9.4 12.9l3.1 2.9 2.7-2.2 4.4 4"/></svg>',
    video: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="2.6" y="6.2" width="13.4" height="11.6" rx="3"/><path d="M16 10.6l4.2-2.6c.5-.3 1.2.1 1.2.7v6.6c0 .6-.7 1-1.2.7L16 13.4"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="10.8" cy="10.8" r="6.6"/><path d="m15.6 15.6 5 5"/></svg>',
    shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.8 20 6v6.2c0 4.6-3.3 7.9-8 9.2-4.7-1.3-8-4.6-8-9.2V6l8-3.2Z"/><path d="m8.9 12.1 2.2 2.2 4-4.3"/></svg>',
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20.6 12.2c0 3.9-3.8 7-8.6 7-1 0-2-.1-2.9-.4-1 .8-2.5 1.5-4.1 1.8-.3.1-.5-.3-.3-.5.9-.9 1.5-2 1.7-3.1-1.6-1.3-2.6-3.1-2.6-5 0-3.9 3.8-7 8.6-7s8.2 3.1 8.2 7.2Z"/></svg>',
    bolt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M13.2 2.6 5 13.4h5.4L9.6 21.4 18.4 10h-5.6l.4-7.4Z"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="8.6" y="8.6" width="11" height="11" rx="2.4"/><path d="M15.4 5.4H6.8a1.8 1.8 0 0 0-1.8 1.8v8.6"/></svg>',
    quote: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9.4 6.4C6.6 7.8 5 10.2 5 13.2c0 2.6 1.3 4.4 3.4 4.4 1.8 0 3.1-1.3 3.1-3 0-1.7-1.2-2.9-2.8-2.9-.3 0-.6 0-.8.1.3-1.4 1.4-2.7 2.9-3.6l-1.4-1.8Z"/><path d="M18.4 6.4c-2.8 1.4-4.4 3.8-4.4 6.8 0 2.6 1.3 4.4 3.4 4.4 1.8 0 3.1-1.3 3.1-3 0-1.7-1.2-2.9-2.8-2.9-.3 0-.6 0-.8.1.3-1.4 1.4-2.7 2.9-3.6l-1.4-1.8Z"/></svg>',
    undo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.4h9.6a5.4 5.4 0 0 1 0 10.8H8.4"/><path d="M7.6 5.4 3.6 9.4l4 4"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.6 6.8h14.8M9.4 6.8V4.6h5.2v2.2M6.6 6.8 7.5 20h9l.9-13.2"/><path d="M10.4 10.4v6M13.6 10.4v6"/></svg>',
    wave: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 10v4M8 7.4v9.2M12 5v14M16 8.2v7.6M20 10.6v2.8"/></svg>',
    chev: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 5 7 7-7 7"/></svg>',
    phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6.4 3.6h3.1l1.6 4.1-2.1 1.5a11.4 11.4 0 0 0 5.8 5.8l1.5-2.1 4.1 1.6v3.1a2 2 0 0 1-2.2 2A17.6 17.6 0 0 1 4.4 5.8a2 2 0 0 1 2-2.2Z"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M13.6 3.4H7.2a2 2 0 0 0-2 2v13.2a2 2 0 0 0 2 2h9.6a2 2 0 0 0 2-2V8.8l-5.2-5.4Z"/><path d="M13.4 3.6v5.2H18.6"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5v11.6"/><path d="m7.8 11.4 4.2 4.2 4.2-4.2"/><path d="M4.4 19.6h15.2"/></svg>',
    users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8.4" r="3.2"/><path d="M3.6 19.4c.7-3 2.8-4.5 5.4-4.5s4.7 1.5 5.4 4.5"/><circle cx="17" cy="9.4" r="2.6"/><path d="M16.4 15c2.2.2 3.7 1.6 4.2 4.1"/></svg>',
    mute: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9.5a6 6 0 0 1 12 0c0 4 1.2 5.4 2 6.5H4c.8-1.1 2-2.5 2-6.5Z"/><path d="m4.5 4.5 15 15"/></svg>',
    megaphone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10.5v3l11 4.5V6L4 10.5Z"/><path d="M7.5 14.2v3.6a1.8 1.8 0 0 0 3.6 0v-2.4"/><path d="M18.5 9.5a3.6 3.6 0 0 1 0 5"/></svg>',
    logout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4.6H6.4a1.8 1.8 0 0 0-1.8 1.8v11.2a1.8 1.8 0 0 0 1.8 1.8H14"/><path d="M15.6 12h5.4m-2.6-2.8L21.2 12l-2.8 2.8"/></svg>',
  };


  /* ------------------------------------------------------------------ */
  /* 品牌化：服务器名 / 主题色 / 公告（/api/server-info + SSE 公告事件）   */
  /* ------------------------------------------------------------------ */

  const ANNOUNCEMENT_DISMISSED_KEY = 'tm_announcement_dismissed_hash';
  const THEME_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
  const DEFAULT_THEME_COLOR = '#07C160';

  /** 公告内容 hash：关闭状态按它存，公告变了 hash 就变、自动重新显示 */
  function announcementHash(text) {
    let h = 5381;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(36) + '-' + s.length;
  }

  let announcementDismissedMemory = null; // localStorage 不可用（隐私模式）时的会话内兜底

  function announcementDismissed() {
    if (!brand.announcement) return false;
    const hash = announcementHash(brand.announcement);
    if (announcementDismissedMemory === hash) return true;
    try {
      return localStorage.getItem(ANNOUNCEMENT_DISMISSED_KEY) === hash;
    } catch (e) { return false; }
  }

  /**
   * 公告条 HTML。kind: 'welcome' | 'auth'（登录/注册，不可关闭）| 'main'（登录后，可关闭）。
   * 公告文本一律 Tm.esc 转义后插入，防 XSS。
   */
  function announcementBarHTML(kind) {
    if (!brand.announcement) return '';
    if (kind === 'main' && announcementDismissed()) return '';
    const close = kind === 'main'
      ? '<button class="ann-close" type="button" data-announcement-close aria-label="关闭公告">×</button>'
      : '';
    return '<div class="announcement-bar announcement-bar--' + kind + '" role="note">' +
      '<span class="ann-tag">公告</span>' +
      '<span class="ann-text">' + Tm.esc(brand.announcement) + '</span>' + close + '</div>';
  }

  function announcementSlotHTML(kind) {
    return '<div data-announcement-slot="' + kind + '">' + announcementBarHTML(kind) + '</div>';
  }

  /** 首页标题：首字主题色 + 其余正文色，两段分别转义 */
  function brandTitleHTML() {
    const name = brand.serverName || 'TMessage';
    return '<span>' + Tm.esc(name.slice(0, 1)) + '</span>' + Tm.esc(name.slice(1));
  }

  function hexToRgb(hex) {
    return {
      r: parseInt(hex.slice(1, 3), 16),
      g: parseInt(hex.slice(3, 5), 16),
      b: parseInt(hex.slice(5, 7), 16),
    };
  }

  /** c 向 target 混合 ratio（0~1）；只用解析出的整数拼颜色，无注入面 */
  function mixRgb(c, target, ratio) {
    const m = function (a, b) { return Math.round(a + (b - a) * ratio); };
    return { r: m(c.r, target.r), g: m(c.g, target.g), b: m(c.b, target.b) };
  }

  function rgbCss(c) { return 'rgb(' + c.r + ', ' + c.g + ', ' + c.b + ')'; }

  /**
   * 主题色只接受 #RRGGBB，校验不过就撤掉内联变量、回到默认外观。
   * 派生色（深/浅/柔和底/欢迎页渐变）由主题色混合算出，整站跟随。
   */
  function applyThemeColor(color) {
    const root = document.documentElement;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!color || !THEME_COLOR_RE.test(color)) {
      ['--green', '--green-dark', '--green-light', '--green-soft',
       '--green-deep', '--green-rgb', '--welcome-bg']
        .forEach(function (p) { root.style.removeProperty(p); });
      if (meta) meta.setAttribute('content', DEFAULT_THEME_COLOR);
      return;
    }
    const c = hexToRgb(color);
    const black = { r: 0, g: 0, b: 0 };
    const white = { r: 255, g: 255, b: 255 };
    root.style.setProperty('--green', color);
    root.style.setProperty('--green-rgb', c.r + ', ' + c.g + ', ' + c.b);
    root.style.setProperty('--green-dark', rgbCss(mixRgb(c, black, 0.13)));
    root.style.setProperty('--green-light', rgbCss(mixRgb(c, white, 0.28)));
    root.style.setProperty('--green-soft', rgbCss(mixRgb(c, white, 0.92)));
    root.style.setProperty('--green-deep', rgbCss(mixRgb(c, black, 0.72)));
    root.style.setProperty('--welcome-bg',
      'linear-gradient(168deg, ' + rgbCss(mixRgb(c, black, 0.78)) + ' 0%, ' +
      rgbCss(mixRgb(c, black, 0.68)) + ' 38%, ' +
      rgbCss(mixRgb(c, black, 0.52)) + ' 76%, ' +
      rgbCss(mixRgb(c, black, 0.62)) + ' 100%)');
    if (meta) meta.setAttribute('content', color);
  }

  /** 把当前 brand 状态同步到已渲染的页面（标题 / 品牌名 / 公告条） */
  function syncBrandUI() {
    document.title = brand.serverName;
    const desc = document.querySelector('meta[name="description"]');
    if (desc) desc.setAttribute('content', brand.serverName + ' - 本地运行的轻量即时通讯工具');
    document.querySelectorAll('[data-brand-name]').forEach(function (el) {
      el.textContent = brand.serverName;
    });
    document.querySelectorAll('[data-brand-title]').forEach(function (el) {
      el.innerHTML = brandTitleHTML();
    });
    document.querySelectorAll('[data-announcement-slot]').forEach(function (el) {
      el.innerHTML = announcementBarHTML(el.dataset.announcementSlot || 'main');
    });
  }

  function applyServerInfo(info) {
    info = info || {};
    const name = typeof info.serverName === 'string' ? info.serverName.trim() : '';
    brand.serverName = name ? name.slice(0, 60) : 'TMessage';
    brand.themeColor = (typeof info.themeColor === 'string' && THEME_COLOR_RE.test(info.themeColor))
      ? info.themeColor : null;
    brand.announcement = typeof info.announcement === 'string'
      ? info.announcement.trim().slice(0, 1000) : '';
    applyThemeColor(brand.themeColor);
    syncBrandUI();
  }

  let serverInfoPromise = null;
  let serverInfoSeq = 0;

  /**
   * 拉 /api/server-info 并应用品牌化；结果缓存供注册页复用（邀请码/注册开关）。
   * force=true 时强制刷新（登录后拿最新公告/品牌）。失败返回 null 且清缓存，
   * 下次调用可重试；失败时不改现有外观。
   */
  function loadServerInfo(force) {
    if (serverInfoPromise && !force) return serverInfoPromise;
    const seq = ++serverInfoSeq;
    const p = fetch('/api/server-info', { credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (info) {
        const data = (info && typeof info === 'object') ? info : {};
        if (seq === serverInfoSeq) applyServerInfo(data); // 只认最后一次请求的结果
        return data;
      })
      .catch(function () { return null; });
    serverInfoPromise = p;
    p.then(function (info) {
      if (!info && serverInfoPromise === p) serverInfoPromise = null;
    });
    return p;
  }

  /** SSE 公告事件 {type:'announcement', text, at}：弹 toast 并更新公告条 */
  function onAnnouncementEvent(ev) {
    const text = typeof ev.text === 'string' ? ev.text.trim().slice(0, 1000) : '';
    brand.announcement = text;
    if (text) {
      // 管理员刚发布的公告强制显示，哪怕内容和之前关掉的一样
      announcementDismissedMemory = null;
      try { localStorage.removeItem(ANNOUNCEMENT_DISMISSED_KEY); } catch (e) { /* ignore */ }
      const flat = text.replace(/\s+/g, ' ');
      Tm.toast('公告：' + (flat.length > 80 ? flat.slice(0, 80) + '…' : flat));
    }
    syncBrandUI();
  }

  /* ------------------------------------------------------------------ */
  /* 路由                                                                */
  /* ------------------------------------------------------------------ */

  function parseHash() {
    const raw = (location.hash || '').replace(/^#/, '');
    return raw || '/';
  }

  function go(path) {
    if (parseHash() === path) { route(); return; }
    location.hash = '#' + path;
  }

  async function route() {
    const path = parseHash();
    const parts = path.split('/').filter(Boolean);
    const name = parts[0] || 'welcome';

    const isAuthPage = name === 'welcome' || name === 'login' || name === 'register';

    if (!state.me && !isAuthPage) { go('/welcome'); return; }
    if (state.me && isAuthPage) { go('/home'); return; }

    closeCtx();
    state.panel = '';
    state.voiceMode = false;
    state.pendingMentions = [];
    // 离开会话页就清掉当前会话标记，否则在首页收到消息会被误判为「正在看该会话」而不弹通知
    if (name !== 'chat' && name !== 'group' && name !== 'group-settings') {
      state.peer = null;
      state.group = null;
      state.chatType = '';
    }

    switch (name) {
      case 'login': return renderLogin();
      case 'register': return renderRegister();
      case 'home': return renderHome();
      case 'chat': {
        const peerId = parseInt(parts[1], 10);
        const mid = /[?&]mid=(\d+)/.exec(path);
        return renderChat(peerId, mid ? Number(mid[1]) : null);
      }
      case 'group': {
        const groupId = parseInt(parts[1], 10);
        const mid = /[?&]mid=(\d+)/.exec(path);
        return renderGroupChat(groupId, mid ? Number(mid[1]) : null);
      }
      case 'group-settings': return renderGroupSettings(parseInt(parts[1], 10));
      case 'create-group': return renderCreateGroup();
      case 'settings': return renderSettings();
      case 'history': return renderHistory();
      case 'more': return renderMore();
      default: return renderWelcome();
    }
  }

  /* ------------------------------------------------------------------ */
  /* 欢迎页                                                              */
  /* ------------------------------------------------------------------ */

  function renderWelcome() {
    app.innerHTML = `
      <div class="page">
        <div class="welcome">
          <div class="welcome-inner">
            <div class="welcome-top">
              <div class="logo-mark">${ICON.logo}</div>
              <h1>欢迎使用<em data-brand-name>${Tm.esc(brand.serverName)}</em></h1>
              <p class="lead">一个跑在你电脑里的即时通讯工具。账号、消息、图片和语音，全都保存在本机。</p>
              ${announcementSlotHTML('welcome')}
              <div class="features">
                <div class="feature"><span class="fi">${ICON.shield}</span>数据本地存储 · 不上传云端</div>
                <div class="feature"><span class="fi">${ICON.chat}</span>文字 / 语音 / 图片 / 视频</div>
                <div class="feature"><span class="fi">${ICON.bolt}</span>实时在线状态与消息推送</div>
              </div>

              <div class="preview-card">
                <div class="pc-row">
                  <span class="pc-avatar">鲍</span>
                  <span class="pc-bubble">晚上一起打球吗？</span>
                </div>
                <div class="pc-row me">
                  <span class="pc-bubble me">好啊，七点老地方见 🏀</span>
                  <span class="pc-avatar me">A</span>
                </div>
                <div class="pc-typing"><i></i><i></i><i></i> 对方正在输入</div>
              </div>
            </div>
            <div class="welcome-spacer"></div>
            <div class="welcome-actions">
              <button class="btn btn-primary" data-nav="/login">登录</button>
              <button class="btn btn-white" data-nav="/register">注册账号</button>
            </div>
            <div class="welcome-foot">Version ${VERSION} · 本地版</div>
          </div>
        </div>
      </div>`;
  }

  /* ------------------------------------------------------------------ */
  /* 登录 / 注册                                                         */
  /* ------------------------------------------------------------------ */

  function authBar() {
    return `<div class="auth-bar"><button class="icon-btn" data-nav="/welcome">${ICON.back}</button></div>`;
  }

  function renderLogin() {
    app.innerHTML = `
      <div class="page auth">
        ${authBar()}
        <div class="auth-body">
          <div class="auth-brand-row"><div class="auth-brand">${ICON.logo}</div><span class="auth-brand-name" data-brand-name>${Tm.esc(brand.serverName)}</span></div>
          <h1>登录</h1>
          <p class="sub">使用你的用户名和密码继续</p>
          ${announcementSlotHTML('auth')}
          <form id="loginForm" autocomplete="on">
            <div class="field">
              <label for="loginUser">用户名</label>
              <input class="tm-input" id="loginUser" name="username" autocomplete="username"
                     placeholder="请输入用户名" spellcheck="false">
            </div>
            <div class="field">
              <label for="loginPass">密码</label>
              <input class="tm-input" id="loginPass" name="password" type="password"
                     autocomplete="current-password" placeholder="请输入密码">
            </div>
            <div class="form-err" id="loginErr"></div>
            <button class="btn btn-primary auth-submit" type="submit" id="loginBtn">登录</button>
          </form>
          <div class="auth-switch">还没有账号？<a data-nav="/register">立即注册</a></div>
        </div>
      </div>`;

    const form = document.getElementById('loginForm');
    const errBox = document.getElementById('loginErr');
    const btn = document.getElementById('loginBtn');

    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      errBox.classList.remove('show');
      const username = document.getElementById('loginUser').value.trim();
      const password = document.getElementById('loginPass').value;
      if (!username || !password) { showErr(errBox, '请输入用户名和密码'); return; }

      btn.disabled = true;
      btn.textContent = '登录中…';
      try {
        const { user } = await API.post('/login', { username, password });
        onLoggedIn(user);
      } catch (err) {
        showErr(errBox, err.message);
        btn.disabled = false;
        btn.textContent = '登录';
      }
    });

    setTimeout(function () { document.getElementById('loginUser').focus(); }, 120);
  }

  function renderRegister() {
    let avatarData = null;

    app.innerHTML = `
      <div class="page auth">
        ${authBar()}
        <div class="auth-body">
          <div class="auth-brand-row"><div class="auth-brand">${ICON.logo}</div><span class="auth-brand-name" data-brand-name>${Tm.esc(brand.serverName)}</span></div>
          <h1>创建账号</h1>
          <p class="sub">注册后即可与本站其他用户互相聊天</p>
          ${announcementSlotHTML('auth')}
          <form id="regForm">
            <div class="avatar-picker">
              <div class="avatar-preview" id="avatarPick" title="选择头像">
                <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M12 6v12M6 12h12"/></svg>
              </div>
              <div class="ap-text">
                <b>头像（可不填）</b>
                点击左侧选择图片<br>
                <a id="avatarClear" class="hidden">移除头像</a>
              </div>
            </div>
            <div class="field">
              <label for="regUser">用户名</label>
              <input class="tm-input" id="regUser" placeholder="英文或数字，2-20 位" spellcheck="false" autocomplete="username">
              <div class="hint">用于登录，注册后仍可在设置中修改</div>
            </div>
            <div class="field">
              <label for="regNick">昵称</label>
              <input class="tm-input" id="regNick" placeholder="其他用户看到的名字" maxlength="20">
            </div>
            <div class="field">
              <label for="regPass">密码</label>
              <input class="tm-input" id="regPass" type="password" placeholder="至少 8 位" autocomplete="new-password">
            </div>
            <div class="field">
              <label for="regPass2">确认密码</label>
              <input class="tm-input" id="regPass2" type="password" placeholder="再输入一次密码" autocomplete="new-password">
            </div>
            <div class="field hidden" id="inviteField"><label for="regInvite">邀请码</label><input class="tm-input" id="regInvite" placeholder="请输入邀请码" autocomplete="off"><div class="hint hidden" id="inviteHint">已从加入链接自动填入邀请码</div></div>
            <div class="form-err" id="regErr"></div>
            <button class="btn btn-primary auth-submit" type="submit" id="regBtn">注册并登录</button>
          </form>
          <div class="auth-switch">已有账号？<a data-nav="/login">去登录</a></div>
        </div>
      </div>`;

    const pick = document.getElementById('avatarPick');
    const clearBtn = document.getElementById('avatarClear');
    pick.addEventListener('click', function () {
      chooseImage(function (dataUrl) {
        avatarData = dataUrl;
        pick.innerHTML = '<img src="' + dataUrl + '" alt="">';
        clearBtn.classList.remove('hidden');
      });
    });
    clearBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      avatarData = null;
      pick.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M12 6v12M6 12h12"/></svg>';
      clearBtn.classList.add('hidden');
    });

    // 加入链接 ?invite=CODE：自动填邀请码并展开输入框（server-info 回来前先显示，
    // 免得用户以为链接没生效；服务端若不要求邀请码，多填的码会被忽略）
    const inviteFromLink = inviteCodeFromURL();
    if (inviteFromLink) {
      document.getElementById('regInvite').value = inviteFromLink;
      document.getElementById('inviteField').classList.remove('hidden');
      document.getElementById('inviteHint').classList.remove('hidden');
    }

    const form = document.getElementById('regForm');
    const errBox = document.getElementById('regErr');
    const btn = document.getElementById('regBtn');
    // server-info 决定邀请码框是否显示 / 注册是否关闭；结果回来前先禁用提交，
    // 避免抢在邀请码框出现之前提交、被服务端以「邀请码不正确」拒绝。
    let serverInfo = null;
    btn.disabled = true;
    btn.textContent = '加载中…';

    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      errBox.classList.remove('show');
      const username = document.getElementById('regUser').value.trim();
      const nickname = document.getElementById('regNick').value.trim();
      const p1 = document.getElementById('regPass').value;
      const p2 = document.getElementById('regPass2').value;

      if (!/^[A-Za-z0-9]{2,20}$/.test(username)) return showErr(errBox, '用户名需为 2-20 位英文或数字');
      if (!nickname) return showErr(errBox, '请填写昵称');
      if (nickname.length > 20) return showErr(errBox, '昵称不能超过 20 个字');
      if (p1.length < 8) return showErr(errBox, '密码至少 8 位');
      if (p1 !== p2) return showErr(errBox, '两次输入的密码不一致');
      if (serverInfo && serverInfo.registrationOpen === false) {
        return showErr(errBox, '注册已关闭，请联系管理员');
      }
      if (serverInfo && serverInfo.inviteRequired &&
          !document.getElementById('regInvite').value.trim()) {
        return showErr(errBox, '请输入邀请码');
      }

      btn.disabled = true;
      btn.textContent = '注册中…';
      try {
        const inviteEl = document.getElementById('regInvite');
        const { user } = await API.post('/register', { username, nickname, password: p1, avatar: avatarData, inviteCode: inviteEl ? inviteEl.value.trim() : '' });
        onLoggedIn(user);
      } catch (err) {
        showErr(errBox, err.message);
        btn.disabled = false;
        btn.textContent = '注册并登录';
      }
    });

    loadServerInfo().then(function (info) {
      if (!info) {
        // 拿不到 server-info 时不拦人：放行提交，服务端会给出确切错误
        btn.disabled = false;
        btn.textContent = '注册并登录';
        return;
      }
      serverInfo = info;
      const inviteField = document.getElementById('inviteField');
      if ((serverInfo.inviteRequired || inviteFromLink) && inviteField) {
        inviteField.classList.remove('hidden');
      }
      if (serverInfo.registrationOpen === false) {
        showErr(errBox, '注册已关闭，请联系管理员');
        btn.textContent = '注册已关闭';
        return; // 保持禁用
      }
      btn.disabled = false;
      btn.textContent = '注册并登录';
    });

    setTimeout(function () { document.getElementById('regUser').focus(); }, 120);
  }

  function showErr(el, msg) {
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
  }

  // 与服务端 lib/media.js 白名单保持一致：头像只收 png/jpg/webp/gif（拒绝 svg/heic 等）
  const AVATAR_ACCEPT = '.png,.jpg,.jpeg,.gif,.webp,image/png,image/jpeg,image/gif,image/webp';
  const AVATAR_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp'];

  function fileExt(name) {
    const dot = String(name || '').lastIndexOf('.');
    return dot >= 0 ? String(name).slice(dot + 1).toLowerCase() : '';
  }

  function chooseImage(cb) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = AVATAR_ACCEPT;
    input.addEventListener('change', function () {
      const file = input.files && input.files[0];
      if (!file) return;
      if (AVATAR_EXTS.indexOf(fileExt(file.name)) < 0) {
        Tm.toast('头像仅支持 png/jpg/webp/gif 图片，请换一张');
        return;
      }
      if (file.size > 5 * 1024 * 1024) { Tm.toast('图片不能超过 5MB'); return; }
      const reader = new FileReader();
      reader.onload = function () { cb(String(reader.result)); };
      reader.readAsDataURL(file);
    });
    input.click();
  }

  async function onLoggedIn(user) {
    state.me = user;
    loadServerInfo(true); // 登录后刷新品牌/公告（登录页停留期间可能已变更）
    connectEvents();
    try { await loadConversations(); } catch (e) { /* 忽略 */ }
    go('/home');
  }

  /* ------------------------------------------------------------------ */
  /* 底部标签栏                                                          */
  /* ------------------------------------------------------------------ */

  function tabbar(active) {
    return `<nav class="tabbar">
      <button class="tab ${active === 'home' ? 'active' : ''}" data-nav="/home">
        ${ICON.home}<span>首页</span></button>
      <button class="tab ${active === 'more' ? 'active' : ''}" data-nav="/more">
        ${ICON.more}<span>更多</span></button>
      <button class="tab ${active === 'settings' ? 'active' : ''}" data-nav="/settings">
        ${ICON.gear}<span>设置</span></button>
    </nav>`;
  }

  function pageHead(title, opts) {
    opts = opts || {};
    return `<header class="page-head">
      ${opts.noBack ? '<div class="placeholder"></div>' : `<button class="icon-btn" data-nav="${opts.back || '/home'}">${ICON.back}</button>`}
      <h2>${Tm.esc(title)}</h2>
      <div class="placeholder"></div>
    </header>`;
  }

  /* ------------------------------------------------------------------ */
  /* 首页                                                                */
  /* ------------------------------------------------------------------ */

  async function loadUsers() {
    const data = await API.get('/users');
    state.users = data.users || [];
    state.online = new Set(state.users.filter(function (u) { return u.online; }).map(function (u) { return u.id; }));
    if (state.peer) {
      const fresh = state.users.find(function (u) { return u.id === state.peer.id; });
      if (fresh) state.peer = Object.assign({}, state.peer, fresh);
    }
    return state.users;
  }

  async function loadGroups() {
    const data = await API.get('/groups');
    state.groups = data.groups || [];
    // 当前群详情（含 members）不被列表数据覆盖，只同步列表字段
    if (state.group) {
      const fresh = state.groups.find(function (g) { return g.id === state.group.id; });
      if (fresh) {
        const members = state.group.members;
        state.group = Object.assign({}, state.group, fresh);
        if (members) state.group.members = members;
      }
    }
    return state.groups;
  }

  /** 单聊 + 群聊一起刷新；一路失败不拖垮另一路（如旧服务端没有 /groups） */
  async function loadConversations() {
    const results = await Promise.allSettled([loadUsers(), loadGroups()]);
    const firstErr = results.find(function (r) { return r.status === 'rejected'; });
    if (firstErr && results.every(function (r) { return r.status === 'rejected'; })) {
      throw firstErr.reason;
    }
    return results;
  }

  function groupAvatarHTML(g, size) {
    size = size || 48;
    // 群头像走与用户头像相同的渲染（含加载失败兜底）；没头像时显示群名首字
    return Tm.avatarHTML(
      { nickname: g.name || '群', username: 'group-' + g.id, avatar: g.avatar || null },
      size, 'group-avatar');
  }

  /** lastMessage 预览容错：preview / content / 按 type 生成 */
  function lastPreviewText(lm) {
    if (!lm) return '';
    if (lm.preview) return lm.preview;
    if (lm.type === 'image') return '[图片]';
    if (lm.type === 'voice') return '[语音]';
    if (lm.type === 'video') return '[视频]';
    if (lm.recalled) return '消息已撤回';
    return lm.content || '';
  }

  let searchTimer = null;
  const SEARCH_TYPES = [
    { key: '', label: '全部' },
    { key: 'text', label: '文本' },
    { key: 'image', label: '图片' },
    { key: 'video', label: '视频' },
    { key: 'voice', label: '语音' },
  ];

  function renderHome() {
    app.innerHTML = `
      <div class="page home">
        ${announcementSlotHTML('main')}
        <div class="home-head">
          <div class="row">
            <h1 data-brand-title>${brandTitleHTML()}</h1>
            <div class="home-actions">
              <button class="icon-btn" id="createGroupBtn" title="发起群聊">${ICON.users}</button>
              <button class="me-btn" data-nav="/settings" title="设置">
                ${Tm.avatarHTML(state.me, 34)}
              </button>
            </div>
          </div>
          <div class="search">
            ${ICON.search}
            <input id="userSearch" placeholder="搜索用户、群聊或聊天记录" spellcheck="false">
          </div>
          <div class="search-types hidden" id="searchTypes">
            ${SEARCH_TYPES.map(function (t) {
              return `<button class="chip ${state.searchType === t.key ? 'active' : ''}" data-stype="${t.key}">${t.label}</button>`;
            }).join('')}
          </div>
        </div>
        <div class="userlist" id="userList"></div>
        ${tabbar('home')}
      </div>`;

    state.filter = '';
    state.searchResults = [];
    state.searchPending = false;
    renderUserList();

    const search = document.getElementById('userSearch');
    const typeRow = document.getElementById('searchTypes');

    function queueSearch() {
      const kw = search.value.trim();
      state.filter = kw;
      clearTimeout(searchTimer);
      typeRow.classList.toggle('hidden', !kw && document.activeElement !== search);
      if (!kw) {
        state.searchResults = [];
        state.searchPending = false;
        renderUserList();
        return;
      }
      state.searchPending = true;
      renderUserList();
      searchTimer = setTimeout(function () { runSearch(kw, state.searchType); }, 220);
    }

    search.addEventListener('input', queueSearch);
    search.addEventListener('focus', function () { typeRow.classList.remove('hidden'); });
    search.addEventListener('blur', function () {
      if (!search.value.trim()) typeRow.classList.add('hidden');
    });

    typeRow.addEventListener('click', function (e) {
      const chip = e.target.closest('[data-stype]');
      if (!chip) return;
      state.searchType = chip.dataset.stype;
      typeRow.querySelectorAll('[data-stype]').forEach(function (c) {
        c.classList.toggle('active', c.dataset.stype === state.searchType);
      });
      if (search.value.trim()) queueSearch();
      else search.focus();
    });

    document.getElementById('createGroupBtn').addEventListener('click', function () {
      go('/create-group');
    });

    document.getElementById('userList').addEventListener('click', function (e) {
      const msgRow = e.target.closest('[data-mid]');
      if (msgRow) {
        if (msgRow.dataset.conv === 'group') go('/group/' + msgRow.dataset.gid + '?mid=' + msgRow.dataset.mid);
        else go('/chat/' + msgRow.dataset.peer + '?mid=' + msgRow.dataset.mid);
        return;
      }
      const grow = e.target.closest('[data-gid]');
      if (grow) { go('/group/' + grow.dataset.gid); return; }
      const row = e.target.closest('.urow');
      if (row) go('/chat/' + row.dataset.id);
    });

    loadConversations().then(renderUserList).catch(function () { /* 忽略 */ });
  }

  /** 全局搜索：GET /api/search/all?q=&type=，结果含单聊与群聊 */
  async function runSearch(q, type) {
    try {
      const data = await API.get('/search/all?q=' + encodeURIComponent(q) +
        (type ? '&type=' + encodeURIComponent(type) : '') + '&limit=30');
      if (state.filter !== q || state.searchType !== type) return; // 输入已变化，丢弃过期结果
      state.searchResults = data.results || [];
    } catch (err) {
      if (state.filter === q && state.searchType === type) state.searchResults = [];
    }
    state.searchPending = false;
    renderUserList();
  }

  function highlightHTML(text, kw) {
    const safe = Tm.esc(text);
    if (!kw) return safe;
    const needle = Tm.esc(kw);
    if (!needle) return safe;
    return safe.replace(new RegExp('(' + Tm.escapeReg(needle) + ')', 'gi'), '<mark>$1</mark>');
  }

  function snippetHTML(text, kw) {
    const raw = String(text || '');
    let start = 0;
    const idx = raw.toLowerCase().indexOf(String(kw).toLowerCase());
    if (idx > 14) start = idx - 10;
    let out = raw.slice(start, start + 44);
    if (start > 0) out = '…' + out;
    if (start + 44 < raw.length) out += '…';
    return highlightHTML(out, kw);
  }

  function userRowHTML(u) {
    const lm = u.lastMessage;
    // 没有聊天记录时副行显示对方个性签名（有记录时仍显示最后一条消息）
    const prev = lm ? lastPreviewText(lm) : (u.signature || '打个招呼吧～');
    const time = lm ? Tm.fmtListTime(lm.createdAt) : '';
    return `<div class="urow" data-id="${u.id}">
      <div class="ava-wrap">
        ${Tm.avatarHTML(u, 48)}
        ${u.online ? '<span class="dot-online"></span>' : ''}
      </div>
      <div class="u-main">
        <div class="u-top">
          <span class="u-name">${Tm.esc(u.nickname)}</span>
          <span class="u-time">${time}</span>
        </div>
        <div class="u-sub">
          <span class="u-prev ${lm && lm.mine ? 'mine' : ''}">${Tm.esc(prev)}</span>
          ${u.unread ? `<span class="badge">${u.unread > 99 ? '99+' : u.unread}</span>` : ''}
        </div>
      </div>
    </div>`;
  }

  function groupRowHTML(g) {
    const lm = g.lastMessage;
    let prev = lm ? lastPreviewText(lm) : '群聊已创建，来打个招呼吧';
    if (lm && !lm.mine && lm.senderNickname) prev = lm.senderNickname + '：' + prev;
    const time = lm ? Tm.fmtListTime(lm.createdAt) : Tm.fmtListTime(g.createdAt);
    const mentioned = g.mentioned || g.hasMention;
    return `<div class="urow" data-gid="${g.id}">
      <div class="ava-wrap">${groupAvatarHTML(g, 48)}</div>
      <div class="u-main">
        <div class="u-top">
          <span class="u-name">${Tm.esc(g.name || '群聊')}${g.memberCount ? `<span class="u-count">(${g.memberCount})</span>` : ''}</span>
          <span class="u-time">${time}</span>
        </div>
        <div class="u-sub">
          <span class="u-prev ${lm && lm.mine ? 'mine' : ''}">${mentioned ? '<em class="u-mention">[有人@我] </em>' : ''}${Tm.esc(prev)}</span>
          ${g.muted ? `<span class="mute-icon" title="消息免打扰">${ICON.mute}</span>` : ''}
          ${g.unread ? `<span class="badge ${g.muted ? 'badge-muted' : ''}">${g.unread > 99 ? '99+' : g.unread}</span>` : ''}
        </div>
      </div>
    </div>`;
  }

  function searchRowHTML(r, kw) {
    const isGroup = r.conversationType === 'group' || (r.groupId && !r.peerId);
    const name = r.conversationName ||
      (isGroup ? '群聊' : ((state.users.find(function (u) { return u.id === r.peerId; }) || {}).nickname || '聊天'));
    let avatar;
    if (isGroup) {
      const g = state.groups.find(function (x) { return x.id === r.groupId; });
      avatar = groupAvatarHTML(g || { id: r.groupId, name: name }, 44);
    } else {
      const u = state.users.find(function (x) { return x.id === r.peerId; });
      avatar = Tm.avatarHTML(u || { nickname: name, username: 'u' + r.peerId }, 44);
    }
    const typeLabel = r.type === 'image' ? '[图片]'
      : r.type === 'video' ? '[视频]'
      : r.type === 'voice' ? '[语音]' : '';
    const snippet = r.snippet || r.content || '';
    const body = snippet ? snippetHTML(snippet, kw) : Tm.esc(typeLabel);
    const sender = r.senderNickname ? Tm.esc(r.senderNickname) + '：' : '';
    const mid = r.messageId != null ? r.messageId : r.id;
    return `<div class="urow srow" data-conv="${isGroup ? 'group' : 'peer'}"
        data-peer="${r.peerId || ''}" data-gid="${r.groupId || ''}" data-mid="${mid}">
      <div class="ava-wrap">${avatar}</div>
      <div class="u-main">
        <div class="u-top">
          <span class="u-name">${Tm.esc(name)}${isGroup ? '<span class="u-count"> · 群聊</span>' : ''}</span>
          <span class="u-time">${Tm.fmtListTime(r.createdAt)}</span>
        </div>
        <div class="u-sub">
          <span class="u-prev">${sender}${typeLabel && snippet ? Tm.esc(typeLabel) + ' ' : ''}${body}</span>
        </div>
      </div>
    </div>`;
  }

  function renderUserList() {
    const box = document.getElementById('userList');
    if (!box) return;

    const kw = state.filter;

    if (!kw) {
      if (!state.users.length && !state.groups.length) {
        box.innerHTML = '<div class="empty-list">还没有其他用户注册<br>把网址分享给朋友，注册后即可互相聊天<br>也可以点右上角发起群聊</div>';
        return;
      }
      // 单聊 + 群聊合并，按最后一条消息时间倒序；没消息的排后面（保持原相对顺序）
      const items = state.users.map(function (u, i) {
          return { ts: u.lastMessage ? u.lastMessage.createdAt : 0, ord: i, html: userRowHTML(u) };
        })
        .concat(state.groups.map(function (g, i) {
          const ts = g.lastMessage ? g.lastMessage.createdAt : (g.createdAt || 0);
          return { ts: ts, ord: 10000 + i, html: groupRowHTML(g) };
        }))
        .sort(function (a, b) { return (b.ts - a.ts) || (a.ord - b.ord); });
      box.innerHTML = items.map(function (it) { return it.html; }).join('');
      return;
    }

    const kwLower = kw.toLowerCase();
    const matchedUsers = state.users.filter(function (u) {
      return (u.nickname || '').toLowerCase().includes(kwLower) ||
        (u.username || '').toLowerCase().includes(kwLower);
    });
    const matchedGroups = state.groups.filter(function (g) {
      return (g.name || '').toLowerCase().includes(kwLower);
    });

    const results = state.searchResults || [];
    let html = '';

    if (matchedUsers.length) {
      html += `<div class="list-section">用户</div>` + matchedUsers.map(userRowHTML).join('');
    }
    if (matchedGroups.length) {
      html += `<div class="list-section">群聊</div>` + matchedGroups.map(groupRowHTML).join('');
    }

    if (results.length) {
      html += `<div class="list-section">聊天记录</div>`;
      html += results.map(function (r) { return searchRowHTML(r, kw); }).join('');
    }

    if (!html) {
      html = state.searchPending
        ? '<div class="empty-list">搜索中…</div>'
        : '<div class="empty-list">没有找到相关内容<br>换个关键词试试</div>';
    } else if (state.searchPending) {
      html += '<div class="searching-tip">正在搜索更多记录…</div>';
    }

    box.innerHTML = html;
  }

  /* ------------------------------------------------------------------ */
  /* 聊天页                                                              */
  /* ------------------------------------------------------------------ */

  const EMOJIS = ('😀 😄 😁 😂 🤣 😊 😍 🥰 😘 😜 🤪 🤔 🤗 😴 😎 🥳 😭 😢 😡 🤯 ' +
    '😱 🥺 😏 🙄 😬 🥲 😇 🤫 🤭 🤨 😐 😶 🫡 👍 👎 👏 🙏 🤝 💪 ✌️ 🤞 👌 ' +
    '❤️ 💔 💯 🔥 ✨ 🎉 🎁 🌹 🍀 ☀️ 🌙 ⭐️ ☕️ 🍺 🍜 🍰 ⚽️ 🎮 🎵 📷 ' +
    '🐶 🐱 🐼 🦊 🐷 🐵 🦄 🐟 🌈 💤 👀 💡 ✅ ❌ ❓ ❗️ 👋 🙌 💐 🎈').split(' ');

  function chatHTML(peer) {
    return `<div class="page chat" id="chatPage">
      ${announcementSlotHTML('main')}
      <header class="chat-head">
        <button class="icon-btn back" id="chatBack">${ICON.back}</button>
        <div class="chat-title">
          <div class="n">${Tm.esc(peer.nickname)}</div>
          <div class="s" id="chatStatus">${peer.online ? '在线' : Tm.fmtLastSeen(peer.lastSeen)}</div>
          <div class="sig" id="chatSig" ${peer.signature ? '' : 'hidden'}>${Tm.esc(peer.signature || '')}</div>
        </div>
        <div class="placeholder"></div>
      </header>
      <div class="msgs" id="msgs"></div>
      <div class="mention-pop hidden" id="mentionPop"></div>
      <div class="reply-bar" id="replyBar"></div>
      <div class="panel" id="panel"></div>
      <div class="inputbar">
        <button class="icon-btn" id="voiceToggle" title="语音输入">${ICON.mic}</button>
        <div class="input-wrap" id="inputWrap">
          <textarea id="msgInput" rows="1" placeholder="发消息…"></textarea>
          <button class="talk-btn hidden" id="talkBtn">按住 说话</button>
        </div>
        <button class="icon-btn" id="emojiToggle" title="表情">${ICON.smile}</button>
        <button class="icon-btn" id="moreToggle" title="更多">${ICON.plus}</button>
        <button class="send-btn" id="sendBtn">发送</button>
      </div>
    </div>`;
  }

  async function renderChat(peerId, mid) {
    if (!peerId) { go('/home'); return; }

    let peer = state.users.find(function (u) { return u.id === peerId; });
    if (!peer) {
      try {
        const res = await API.get('/users/' + peerId);
        peer = res.user;
      } catch (err) {
        Tm.toast('该用户不存在');
        go('/home');
        return;
      }
    }

    state.peer = peer;
    state.group = null;
    state.chatType = 'peer';
    state.messages = [];
    state.reply = null;
    state.pendingMentions = [];
    state.voiceMode = false;

    app.innerHTML = chatHTML(peer);
    bindChat(peer);

    try {
      if (mid) await loadMessagesAround(peerId, mid);
      else await loadMessages(peerId, true);
      markChatRead();
    } catch (err) {
      Tm.toast(err.message);
    }
  }

  function groupChatHTML(group) {
    const count = group.memberCount || (group.members ? group.members.length : 0);
    return `<div class="page chat" id="chatPage">
      ${announcementSlotHTML('main')}
      <header class="chat-head">
        <button class="icon-btn back" id="chatBack">${ICON.back}</button>
        <div class="chat-title">
          <div class="n" id="groupTitle">${Tm.esc(group.name || '群聊')}${count ? `(${count})` : ''}</div>
          <div class="s" id="chatStatus">群聊</div>
        </div>
        <button class="icon-btn" id="groupSettingsBtn" title="群设置">${ICON.more}</button>
      </header>
      <div class="group-ann ${group.announcement ? '' : 'hidden'}" id="groupAnn">
        <span class="ga-icon">${ICON.megaphone}</span>
        <span class="ga-text" id="groupAnnText">${Tm.esc(group.announcement || '')}</span>
      </div>
      <div class="msgs" id="msgs"></div>
      <div class="mention-pop hidden" id="mentionPop"></div>
      <div class="reply-bar" id="replyBar"></div>
      <div class="panel" id="panel"></div>
      <div class="inputbar">
        <button class="icon-btn" id="voiceToggle" title="语音输入">${ICON.mic}</button>
        <div class="input-wrap" id="inputWrap">
          <textarea id="msgInput" rows="1" placeholder="发消息…（输入 @ 可提醒群成员）"></textarea>
          <button class="talk-btn hidden" id="talkBtn">按住 说话</button>
        </div>
        <button class="icon-btn" id="emojiToggle" title="表情">${ICON.smile}</button>
        <button class="icon-btn" id="moreToggle" title="更多">${ICON.plus}</button>
        <button class="send-btn" id="sendBtn">发送</button>
      </div>
    </div>`;
  }

  /** 拉群详情（含 members）；失败抛错由调用方提示 */
  async function loadGroupDetail(groupId) {
    const data = await API.get('/groups/' + groupId);
    const group = data.group || data;
    if (!group || !group.id) throw new Error('群聊不存在');
    group.members = group.members || [];
    if (!group.memberCount) group.memberCount = group.members.length;
    return group;
  }

  async function renderGroupChat(groupId, mid) {
    if (!groupId) { go('/home'); return; }

    let group;
    try {
      group = await loadGroupDetail(groupId);
    } catch (err) {
      Tm.toast(err.message || '群聊不存在');
      go('/home');
      return;
    }
    // 列表里的免打扰/未读等字段详情接口可能不带，合并一份
    const listed = state.groups.find(function (g) { return g.id === groupId; });
    if (listed) group = Object.assign({}, listed, group);

    state.group = group;
    state.peer = null;
    state.chatType = 'group';
    state.messages = [];
    state.reply = null;
    state.pendingMentions = [];
    state.voiceMode = false;

    app.innerHTML = groupChatHTML(group);
    bindChat(null);

    try {
      if (mid) await loadMessagesAround(groupId, mid);
      else await loadMessages(groupId, true);
      markChatRead(); // 打开群会话即上报已读（POST /api/read {groupId}）
    } catch (err) {
      Tm.toast(err.message);
    }
  }

  function refreshGroupAnnBar() {
    const bar = document.getElementById('groupAnn');
    if (!bar || !state.group) return;
    const text = state.group.announcement || '';
    bar.classList.toggle('hidden', !text);
    const el = document.getElementById('groupAnnText');
    if (el) el.textContent = text;
  }

  function messagesPath(id, qs) {
    return state.chatType === 'group'
      ? '/groups/' + id + '/messages?' + qs
      : '/messages?peer=' + id + '&' + qs;
  }

  function normalizeMessage(m) {
    if (m && m.mine === undefined && state.me) m.mine = Number(m.senderId) === Number(state.me.id);
    return m;
  }

  async function loadMessages(id, initial) {
    const box = document.getElementById('msgs');
    if (!box) return;
    if (initial) box.innerHTML = '<div class="empty-list">加载中…</div>';

    const data = await API.get(messagesPath(id, 'limit=40'));
    state.messages = (data.messages || []).map(normalizeMessage);
    state.hasMore = !!data.hasMore;
    renderMessages('bottom');
  }

  /** 从搜索结果 / 漫游跳转过来时，定位到指定消息 */
  async function loadMessagesAround(id, mid) {
    const box = document.getElementById('msgs');
    if (box) box.innerHTML = '<div class="empty-list">定位中…</div>';

    try {
      const data = await API.get(messagesPath(id, 'around=' + mid + '&limit=40'));
      state.messages = (data.messages || []).map(normalizeMessage);
      state.hasMore = !!data.hasMore;
    } catch (err) {
      // 服务端不支持 around 时退回最近一页再滚动定位（定位不到就停在底部）
      await loadMessages(id, false);
    }
    renderMessages('none');
    focusMessage(mid);
  }

  function focusMessage(mid) {
    const box = document.getElementById('msgs');
    if (!box) return;
    const el = box.querySelector('[data-id="' + mid + '"]');
    if (!el) { box.scrollTop = box.scrollHeight; return; }

    const r = el.getBoundingClientRect();
    const br = box.getBoundingClientRect();
    box.scrollTop += (r.top - br.top) - box.clientHeight / 2 + r.height / 2;

    el.classList.add('hl');
    setTimeout(function () { el.classList.remove('hl'); }, 2600);
  }

  async function loadOlder() {
    if (state.loadingOlder || !state.hasMore || !state.messages.length) return;
    state.loadingOlder = true;
    const box = document.getElementById('msgs');
    const prevHeight = box.scrollHeight;
    const prevTop = box.scrollTop;
    try {
      const first = state.messages[0].id;
      const convId = state.chatType === 'group' ? state.group.id : state.peer.id;
      const data = await API.get(messagesPath(convId, 'limit=30&before=' + first));
      state.hasMore = !!data.hasMore;
      if (data.messages && data.messages.length) {
        state.messages = data.messages.map(normalizeMessage).concat(state.messages);
        renderMessages('none');
        box.scrollTop = box.scrollHeight - prevHeight + prevTop;
      }
    } catch (err) {
      /* 忽略 */
    } finally {
      state.loadingOlder = false;
    }
  }

  function quoteHTML(m) {
    if (!m.quote) return '';
    const q = m.quote;
    return `<div class="quote"><b>${Tm.esc(q.nickname || '')}</b>${Tm.esc(q.preview || '')}</div>`;
  }

  /** 群成员资料（头像/昵称）：优先 members 列表，senderNickname 兜底 */
  function groupMemberOf(m) {
    const members = (state.group && state.group.members) || [];
    const found = members.find(function (x) { return Number(x.id) === Number(m.senderId); });
    return {
      id: m.senderId,
      nickname: m.senderNickname || (found && found.nickname) || '群成员',
      username: (found && found.username) || ('u' + m.senderId),
      avatar: (found && found.avatar) || m.senderAvatar || null,
    };
  }

  /** 文本转义后高亮 @昵称（成员 + 自己），再做网址成链；全程不拼未转义内容 */
  function mentionTextHTML(text, m) {
    let html = Tm.esc(text);
    if (state.chatType === 'group') {
      // 只高亮 mentions 里真正被 @ 的人（手打 @昵称但没选人的不算提醒）
      const names = new Set();
      const mentionIds = Array.isArray(m.mentions) ? m.mentions.map(Number) : [];
      ((state.group && state.group.members) || []).forEach(function (x) {
        if (x.nickname && mentionIds.indexOf(Number(x.id)) >= 0) names.add(x.nickname);
      });
      if (state.me && state.me.nickname && mentionIds.indexOf(Number(state.me.id)) >= 0) {
        names.add(state.me.nickname);
      }
      // 长昵称先匹配，避免短昵称截断长昵称
      Array.from(names).sort(function (a, b) { return b.length - a.length; }).forEach(function (name) {
        const needle = '@' + Tm.esc(name);
        html = html.replace(new RegExp(Tm.escapeReg(needle), 'g'),
          '<span class="mention">' + needle + '</span>');
      });
    }
    return Tm.linkify(html);
  }

  /** 已读回执：单聊 已读/未读，群聊 x人已读（只显示在自己消息旁） */
  function readReceiptHTML(m) {
    if (!m.mine || m.recalled) return '';
    if (state.chatType === 'group' || m.groupId) {
      const n = typeof m.readCount === 'number' ? m.readCount : 0;
      return `<div class="msg-read">${n}人已读</div>`;
    }
    return `<div class="msg-read ${m.readAt ? 'is-read' : ''}">${m.readAt ? '已读' : '未读'}</div>`;
  }

  function messageHTML(m, prev) {
    const me = m.mine;
    const isGroup = state.chatType === 'group';
    const who = me ? state.me : (isGroup ? groupMemberOf(m) : state.peer);

    if (m.recalled) {
      const name = me ? '你' : (isGroup ? who.nickname : state.peer.nickname);
      return `<div class="sys">${Tm.esc(name)} 撤回了一条消息</div>`;
    }

    const hideAvatar = prev && !prev.recalled && prev.senderId === m.senderId &&
      (m.createdAt - prev.createdAt < 3 * 60000);

    let content = '';

    const mentionedMe = isGroup && !me && Array.isArray(m.mentions) && state.me &&
      m.mentions.map(Number).indexOf(Number(state.me.id)) >= 0;
    if (m.type === 'text') {
      content = `<div class="bubble ${mentionedMe ? 'mentioned' : ''}">${quoteHTML(m)}${mentionTextHTML(m.content, m)}</div>`;
    } else if (m.type === 'image') {
      content = `<div class="bubble media ${m.quote ? 'has-quote' : ''}">${quoteHTML(m)}
        <img src="${Tm.esc(m.mediaUrl)}" alt="图片" data-preview="${Tm.esc(m.mediaUrl)}" loading="lazy">
      </div>`;
    } else if (m.type === 'video') {
      content = `<div class="bubble media video ${m.quote ? 'has-quote' : ''}">${quoteHTML(m)}
        <video src="${Tm.esc(m.mediaUrl)}" controls playsinline preload="metadata"></video>
      </div>`;
    } else if (m.type === 'voice') {
      const w = Math.min(210, 96 + Math.round((m.duration || 1) * 4));
      const bars = [5, 9, 13, 9, 5].map(function (h, i) {
        return `<i style="height:${h + (i % 2 ? 3 : 0)}px"></i>`;
      }).join('');
      content = `<div class="bubble voice" style="width:${w}px" data-voice="${Tm.esc(m.mediaUrl)}" data-dur="${m.duration || 0}">
        ${quoteHTML(m)}
        <span style="display:flex;align-items:center;gap:8px;width:100%">
          ${ICON.wave.replace('<svg', '<svg style="width:18px;height:18px"')}
          <span class="wave">${bars}</span>
          <span class="dur">${Tm.fmtDuration(m.duration)}</span>
        </span>
      </div>`;
    }

    const senderName = (isGroup && !me && !hideAvatar)
      ? `<div class="msg-sender">${Tm.esc(who.nickname)}</div>` : '';
    return `<div class="msg ${me ? 'mine' : ''} ${hideAvatar ? 'no-avatar' : ''}" data-id="${m.id}">
      ${Tm.avatarHTML(who, 38)}
      <div class="msg-body">${senderName}${content}${readReceiptHTML(m)}</div>
    </div>`;
  }

  function renderMessages(scrollMode) {
    const box = document.getElementById('msgs');
    if (!box) return;

    const list = state.messages;
    let html = '';
    let prev = null;

    if (!list.length) {
      html = `<div class="empty-list">还没有聊天记录<br>发送第一条消息开始聊天吧</div>`;
    } else {
      for (let i = 0; i < list.length; i++) {
        const m = list[i];
        if (!prev || m.createdAt - prev.createdAt > 5 * 60000) {
          html += `<div class="sys">${Tm.fmtTime(m.createdAt)}</div>`;
        }
        html += messageHTML(m, prev);
        prev = m;
      }
    }

    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
    box.innerHTML = html;

    if (scrollMode === 'bottom') box.scrollTop = box.scrollHeight;
    else if (scrollMode === 'auto' && nearBottom) box.scrollTop = box.scrollHeight;
  }

  function appendMessage(m) {
    if (!m || !state.me) return;
    normalizeMessage(m);
    let belongs = false;
    if (state.chatType === 'group' && state.group) {
      // groupId 缺失时按当前群容错（自己刚发出的消息服务端应带 groupId）
      belongs = m.groupId == null || Number(m.groupId) === Number(state.group.id);
    } else if (state.chatType === 'peer' && state.peer) {
      belongs = (m.senderId === state.peer.id && m.receiverId === state.me.id) ||
        (m.senderId === state.me.id && m.receiverId === state.peer.id);
    }
    if (!belongs) return;
    if (state.messages.some(function (x) { return x.id === m.id; })) return;
    state.messages.push(m);
    renderMessages(m.mine ? 'bottom' : 'auto');
  }

  function bindChat(peer) {
    const box = document.getElementById('msgs');
    const input = document.getElementById('msgInput');
    const sendBtn = document.getElementById('sendBtn');
    const panel = document.getElementById('panel');

    document.getElementById('chatBack').addEventListener('click', function () { go('/home'); });

    const groupSettingsBtn = document.getElementById('groupSettingsBtn');
    if (groupSettingsBtn && state.group) {
      groupSettingsBtn.addEventListener('click', function () {
        go('/group-settings/' + state.group.id);
      });
    }
    const groupAnn = document.getElementById('groupAnn');
    if (groupAnn && state.group) {
      groupAnn.addEventListener('click', function () {
        go('/group-settings/' + state.group.id);
      });
    }

    box.addEventListener('scroll', function () {
      if (box.scrollTop < 40) loadOlder();
    });

    /* 输入 */
    function autoGrow() {
      input.style.height = 'auto';
      input.style.height = Math.min(110, input.scrollHeight) + 'px';
      sendBtn.classList.toggle('show', !!input.value.trim());
    }
    /* 群聊 @某人：输入 @ 弹出成员选择，选中后插入 @昵称 并记录 mentions */
    const mentionPop = document.getElementById('mentionPop');
    let mentionQuery = null; // {start, text} 光标前未完成的 @片段
    let mentionIndex = 0;

    function mentionCandidates() {
      if (!mentionQuery || state.chatType !== 'group' || !state.group) return [];
      const q = mentionQuery.text.toLowerCase();
      return (state.group.members || []).filter(function (x) {
        if (state.me && Number(x.id) === Number(state.me.id)) return false;
        if (!q) return true;
        return (x.nickname || '').toLowerCase().includes(q) ||
          (x.username || '').toLowerCase().includes(q);
      }).slice(0, 8);
    }

    function hideMentionPop() {
      mentionQuery = null;
      if (mentionPop) { mentionPop.classList.add('hidden'); mentionPop.innerHTML = ''; }
    }

    function renderMentionPop() {
      if (!mentionPop) return;
      const list = mentionCandidates();
      if (!list.length) { hideMentionPop(); return; }
      if (mentionIndex >= list.length) mentionIndex = 0;
      mentionPop.innerHTML = list.map(function (x, i) {
        return `<button type="button" class="mention-item ${i === mentionIndex ? 'active' : ''}" data-mention-id="${x.id}">
          ${Tm.avatarHTML(x, 30)}
          <span class="mi-name">${Tm.esc(x.nickname)}</span>
          <span class="mi-user">@${Tm.esc(x.username || '')}</span>
        </button>`;
      }).join('');
      mentionPop.classList.remove('hidden');
    }

    function detectMention() {
      if (state.chatType !== 'group') { hideMentionPop(); return; }
      const caret = input.selectionStart == null ? input.value.length : input.selectionStart;
      const before = input.value.slice(0, caret);
      const m = /@([^\s@]*)$/.exec(before);
      if (!m) { hideMentionPop(); return; }
      mentionQuery = { start: caret - m[0].length, text: m[1] };
      mentionIndex = 0;
      renderMentionPop();
    }

    function pickMention(member) {
      if (!member || !mentionQuery) return;
      const caret = input.selectionStart == null ? input.value.length : input.selectionStart;
      const insert = '@' + member.nickname + ' ';
      input.value = input.value.slice(0, mentionQuery.start) + insert + input.value.slice(caret);
      const pos = mentionQuery.start + insert.length;
      if (!state.pendingMentions.some(function (x) { return Number(x.id) === Number(member.id); })) {
        state.pendingMentions.push({ id: member.id, nickname: member.nickname });
      }
      hideMentionPop();
      autoGrow();
      input.focus();
      try { input.setSelectionRange(pos, pos); } catch (e) { /* ignore */ }
    }

    if (mentionPop) {
      // mousedown 先于 blur，避免点选时浮层先消失
      mentionPop.addEventListener('mousedown', function (e) {
        const btn = e.target.closest('[data-mention-id]');
        if (!btn) return;
        e.preventDefault();
        const member = ((state.group && state.group.members) || []).find(function (x) {
          return Number(x.id) === Number(btn.dataset.mentionId);
        });
        pickMention(member);
      });
    }
    input.addEventListener('blur', function () {
      setTimeout(hideMentionPop, 120);
    });

    input.addEventListener('input', function () {
      autoGrow();
      notifyTyping();
      detectMention();
    });
    input.addEventListener('keydown', function (e) {
      if (mentionQuery && mentionPop && !mentionPop.classList.contains('hidden')) {
        const list = mentionCandidates();
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          mentionIndex = (mentionIndex + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
          renderMentionPop();
          return;
        }
        if (e.key === 'Enter' && !e.isComposing && list.length) {
          e.preventDefault();
          pickMention(list[mentionIndex]);
          return;
        }
        if (e.key === 'Escape') { hideMentionPop(); return; }
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        if (window.matchMedia('(min-width: 641px)').matches) {
          e.preventDefault();
          sendText();
        }
      }
    });

    sendBtn.addEventListener('click', sendText);

    async function sendText() {
      const text = input.value.trim();
      const isGroup = state.chatType === 'group' && state.group;
      if (!text || (!isGroup && !state.peer)) return;
      const quoteId = state.reply ? state.reply.id : null;
      // 只带上正文里还留着 @昵称 的成员（删掉 @ 的不算提醒）
      const mentions = isGroup
        ? state.pendingMentions
            .filter(function (x) { return text.indexOf('@' + x.nickname) >= 0; })
            .map(function (x) { return x.id; })
        : [];
      const pendingBackup = state.pendingMentions.slice();
      input.value = '';
      state.pendingMentions = [];
      hideMentionPop();
      autoGrow();
      closePanel();
      try {
        const res = isGroup
          ? await API.post('/groups/' + state.group.id + '/messages', {
              type: 'text', content: text, quoteId: quoteId, mentions: mentions,
            })
          : await API.post('/messages', {
              to: state.peer.id, type: 'text', content: text, quoteId: quoteId,
            });
        clearReply();
        appendMessage(res.message || res);
      } catch (err) {
        Tm.toast(err.message);
        input.value = text;
        state.pendingMentions = pendingBackup;
        autoGrow();
      }
    }

    /* 语音 / 键盘切换 */
    const voiceToggle = document.getElementById('voiceToggle');
    const talkBtn = document.getElementById('talkBtn');
    voiceToggle.addEventListener('click', function () {
      state.voiceMode = !state.voiceMode;
      voiceToggle.innerHTML = state.voiceMode ? ICON.keyboard : ICON.mic;
      input.classList.toggle('hidden', state.voiceMode);
      talkBtn.classList.toggle('hidden', !state.voiceMode);
      sendBtn.classList.toggle('show', !state.voiceMode && !!input.value.trim());
      if (!state.voiceMode) { input.focus(); closePanel(); }
      else closePanel();
    });

    /* 表情 / 更多 */
    const emojiToggle = document.getElementById('emojiToggle');
    const moreToggle = document.getElementById('moreToggle');
    emojiToggle.addEventListener('click', function () { togglePanel('emoji'); });
    moreToggle.addEventListener('click', function () { togglePanel('more'); });

    function togglePanel(kind) {
      if (state.panel === kind) { closePanel(); return; }
      state.panel = kind;
      panel.innerHTML = kind === 'emoji'
        ? `<div class="emoji-grid">${EMOJIS.map(function (e) { return `<button data-emoji="${e}">${e}</button>`; }).join('')}</div>`
        : `<div class="more-grid">
             <button class="more-item" data-pick="image">
               <span class="mi">${ICON.image}</span>图片</button>
             <button class="more-item" data-pick="video">
               <span class="mi">${ICON.video}</span>视频</button>
             <button class="more-item" data-pick="audio">
               <span class="mi">${ICON.mic}</span>录音文件</button>
             <button class="more-item disabled" data-soon="1">
               <span class="mi">${ICON.phone}</span>语音通话</button>
           </div>`;
      panel.classList.toggle('compact', kind === 'more');
      panel.classList.add('open');
      input.blur();
    }

    panel.addEventListener('click', function (e) {
      const emo = e.target.closest('[data-emoji]');
      if (emo) {
        input.value += emo.dataset.emoji;
        autoGrow();
        input.focus();
        detectMention();
        return;
      }
      const pick = e.target.closest('[data-pick]');
      if (pick) {
        closePanel();
        pickMedia(pick.dataset.pick);
        return;
      }
      if (e.target.closest('[data-soon]')) Tm.toast('该功能开发中，敬请期待');
    });

    /* 录音：按住说话、上滑取消、松手发送 */
    talkBtn.addEventListener('pointerdown', onTalkDown);
    talkBtn.addEventListener('pointermove', onTalkMove);
    talkBtn.addEventListener('pointerup', onTalkUp);
    talkBtn.addEventListener('pointercancel', onTalkUp);
    talkBtn.addEventListener('lostpointercapture', function () { if (recState.pointerId !== null) onTalkUp(); });
    talkBtn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    talkBtn.addEventListener('dragstart', function (e) { e.preventDefault(); });
    talkBtn.addEventListener('selectstart', function (e) { e.preventDefault(); });

    /* 消息长按 / 右键 */
    let pressTimer = null;
    let pressPoint = null;

    box.addEventListener('contextmenu', function (e) {
      const el = e.target.closest('.msg');
      if (!el) return;
      e.preventDefault();
      openCtx(Number(el.dataset.id), e.clientX, e.clientY);
    });

    box.addEventListener('touchstart', function (e) {
      const el = e.target.closest('.msg');
      if (!el) return;
      pressPoint = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      clearTimeout(pressTimer);
      pressTimer = setTimeout(function () {
        openCtx(Number(el.dataset.id), pressPoint.x, pressPoint.y);
      }, 450);
    }, { passive: true });

    box.addEventListener('touchend', function () { clearTimeout(pressTimer); });
    box.addEventListener('touchmove', function () { clearTimeout(pressTimer); }, { passive: true });

    /* 图片预览 & 语音播放 */
    box.addEventListener('click', function (e) {
      const img = e.target.closest('[data-preview]');
      if (img) { openLightbox(img.dataset.preview); return; }
      const voice = e.target.closest('[data-voice]');
      if (voice) playVoice(voice);
    });

    updateReplyBar();
    if (!Tm.isMobileLike()) setTimeout(function () { input.focus(); }, 200);
  }

  function updateChatStatus() {
    const el = document.getElementById('chatStatus');
    if (!el || state.chatType !== 'peer' || !state.peer) return;
    if (el.dataset.typing === '1') return;
    el.textContent = state.peer.online ? '在线' : Tm.fmtLastSeen(state.peer.lastSeen);
    el.classList.toggle('online', !!state.peer.online);
  }

  function closePanel() {
    const panel = document.getElementById('panel');
    if (panel) { panel.classList.remove('open'); panel.innerHTML = ''; }
    state.panel = '';
  }

  function updateReplyBar() {
    const bar = document.getElementById('replyBar');
    if (!bar) return;
    if (!state.reply) {
      bar.classList.remove('show');
      bar.innerHTML = '';
      return;
    }
    const m = state.reply;
    const who = m.mine ? '我'
      : state.chatType === 'group' ? (m.senderNickname || groupMemberOf(m).nickname)
      : (state.peer ? state.peer.nickname : '');
    const text = m.recalled ? '消息已撤回'
      : m.type === 'image' ? '[图片]'
      : m.type === 'voice' ? '[语音]'
      : m.type === 'video' ? '[视频]'
      : m.content;
    bar.innerHTML = `<div class="rb-main">
        <div class="rb-name">引用 ${Tm.esc(who)}</div>
        <div class="rb-text">${Tm.esc(text || '')}</div>
      </div><button id="replyClose" title="取消引用">✕</button>`;
    bar.classList.add('show');
    document.getElementById('replyClose').addEventListener('click', clearReply);
  }

  function clearReply() {
    state.reply = null;
    updateReplyBar();
  }

  /* ------------------------------------------------------------------ */
  /* 消息菜单                                                            */
  /* ------------------------------------------------------------------ */

  let ctxOutsideHandler = null;

  function closeCtx() {
    const el = document.getElementById('ctxMenu');
    if (el) el.remove();
    if (ctxOutsideHandler) {
      document.removeEventListener('pointerdown', ctxOutsideHandler, true);
      ctxOutsideHandler = null;
    }
  }

  function openCtx(id, x, y) {
    closeCtx();
    const m = state.messages.find(function (v) { return v.id === id; });
    if (!m || m.recalled) return;

    const items = [];
    if (m.type === 'text') items.push({ key: 'copy', label: '复制', icon: ICON.copy });
    items.push({ key: 'quote', label: '引用', icon: ICON.quote });
    if (m.mine) items.push({ key: 'recall', label: '撤回', icon: ICON.undo });
    items.push({ key: 'delete', label: '删除', icon: ICON.trash, danger: true });

    const menu = document.createElement('div');
    menu.className = 'ctx-menu';
    menu.id = 'ctxMenu';
    menu.innerHTML = items.map(function (it) {
      return `<button data-key="${it.key}" class="${it.danger ? 'danger' : ''}">${it.icon}${it.label}</button>`;
    }).join('');
    menu.dataset.openedAt = String(Date.now());
    document.body.appendChild(menu);

    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    menu.style.left = Math.max(8, Math.min(x, window.innerWidth - w - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(y, window.innerHeight - h - 8)) + 'px';

    menu.addEventListener('click', function (e) {
      const btn = e.target.closest('button');
      if (!btn) return;
      // 长按后抬手时浏览器可能补发一次 click，忽略刚刚打开菜单这几百毫秒内的点击
      if (Date.now() - Number(menu.dataset.openedAt) < 260) return;
      e.stopPropagation();
      closeCtx();
      handleMenuAction(btn.dataset.key, m);
    });

    // 只在点到菜单外部时关闭，避免 pointerdown 抢在 click 之前把菜单删掉
    ctxOutsideHandler = function (ev) {
      if (!menu.contains(ev.target)) closeCtx();
    };
    document.addEventListener('pointerdown', ctxOutsideHandler, true);
  }

  async function handleMenuAction(key, m) {
    if (key === 'copy') {
      copyText(m.content);
      return;
    }
    if (key === 'quote') {
      state.reply = m;
      updateReplyBar();
      const input = document.getElementById('msgInput');
      if (input) input.focus();
      Tm.toast('已引用该消息');
      return;
    }
    if (key === 'recall') {
      try {
        await API.post('/messages/' + m.id + '/recall');
        state.messages.forEach(function (x) {
          if (x.quote && x.quote.id === m.id) x.quote.preview = '消息已撤回';
        });
        m.recalled = true;
        m.content = '';
        m.mediaUrl = null;
        renderMessages('auto');
        Tm.toast('已撤回');
      } catch (err) { Tm.toast(err.message); }
      return;
    }
    if (key === 'delete') {
      try {
        await API.post('/messages/' + m.id + '/delete');
        state.messages = state.messages.filter(function (v) { return v.id !== m.id; });
        renderMessages('auto');
        Tm.toast('已删除');
      } catch (err) { Tm.toast(err.message); }
    }
  }

  function copyText(text, doneMsg) {
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () { Tm.toast(doneMsg || '已复制'); },
        function () { fallbackCopy(text, doneMsg); });
    } else {
      fallbackCopy(text, doneMsg);
    }
  }

  function fallbackCopy(text, doneMsg) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); Tm.toast(doneMsg || '已复制'); }
    catch (e) { Tm.toast('复制失败'); }
    ta.remove();
  }

  /* ------------------------------------------------------------------ */
  /* 图片灯箱                                                            */
  /* ------------------------------------------------------------------ */

  function openLightbox(url) {
    const box = document.getElementById('lightbox');
    const img = document.getElementById('lightboxImg');
    img.src = url;
    box.hidden = false;
  }

  document.getElementById('lightbox').addEventListener('click', function () {
    this.hidden = true;
  });

  /* ------------------------------------------------------------------ */
  /* 语音消息                                                            */
  /* ------------------------------------------------------------------ */

  let audioEl = null;
  let playingBubble = null;

  function playVoice(bubble) {
    const url = bubble.dataset.voice;
    if (!url) return;
    if (!audioEl) {
      audioEl = new Audio();
      audioEl.addEventListener('ended', stopVoiceUI);
      audioEl.addEventListener('error', function () { Tm.toast('播放失败'); stopVoiceUI(); });
    }
    if (playingBubble === bubble && !audioEl.paused) {
      audioEl.pause();
      stopVoiceUI();
      return;
    }
    stopVoiceUI();
    audioEl.src = url;
    audioEl.play().then(function () {
      playingBubble = bubble;
      bubble.classList.add('playing');
    }).catch(function () { Tm.toast('无法播放该语音'); });
  }

  function stopVoiceUI() {
    if (playingBubble) playingBubble.classList.remove('playing');
    playingBubble = null;
  }

  /* ------------------------------------------------------------------ */
  /* 录音                                                                */
  /* ------------------------------------------------------------------ */

  const recState = {
    active: false,
    starting: false,
    discard: false,
    cancelStart: false,
    cancelStartWantSend: false,
    recorder: null,
    chunks: [],
    startAt: 0,
    timer: null,
    maxTimer: null,
    stream: null,
    mime: '',
    pointerId: null,
    startY: 0,
    cancelZone: false,
  };

  /* ---- 微信风格的录音浮层（不吃指针事件，避免打断按住） ---- */

  function showHud() {
    let el = document.getElementById('recHud');
    if (el) return el;

    el = document.createElement('div');
    el.className = 'rec-hud';
    el.id = 'recHud';
    el.style.pointerEvents = 'none';
    el.innerHTML = `
      <div class="rec-hud-mic">${ICON.mic}</div>
      <div class="rec-hud-time" id="recTime">0:00</div>
      <div class="rec-hud-wave">${'<i></i>'.repeat(9)}</div>
      <div class="rec-hud-tip" id="recHudTip">正在准备麦克风…</div>
      <div class="rec-hud-hint" id="recHudHint">手指上滑，取消发送</div>`;
    app.appendChild(el);

    const bars = el.querySelectorAll('.rec-hud-wave i');
    for (let i = 0; i < bars.length; i++) {
      bars[i].style.animationDelay = (i * 0.08).toFixed(2) + 's';
    }
    return el;
  }

  function hideHud() {
    const el = document.getElementById('recHud');
    if (el) el.remove();
  }

  function setHudTip(text) {
    const el = document.getElementById('recHudTip');
    if (el) el.textContent = text;
  }

  function updateHudZone(inZone) {
    const hud = document.getElementById('recHud');
    if (hud) hud.classList.toggle('cancel', !!inZone);
    const hint = document.getElementById('recHudHint');
    if (hint) hint.textContent = inZone ? '松开手指，取消发送' : '手指上滑，取消发送';
    const tip = document.getElementById('recHudTip');
    if (tip) tip.textContent = inZone ? '松开 取消' : '松开 结束';
  }

  function setTalkLabel(text) {
    const btn = document.getElementById('talkBtn');
    if (!btn) return;
    btn.textContent = text;
    btn.classList.toggle('recording', text !== '按住 说话');
  }

  function updateRecTime() {
    const el = document.getElementById('recTime');
    if (!el) return;
    const sec = Math.max(0, Math.floor((Date.now() - recState.startAt) / 1000));
    el.textContent = Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  }

  function micErrorText(err) {
    const name = (err && err.name) || '';
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      return '麦克风权限被拒绝，请点击地址栏的麦克风图标允许后重试';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return '没有检测到麦克风设备';
    if (name === 'NotReadableError') return '麦克风被其他程序占用，请关闭后重试';
    return '无法使用麦克风：' + ((err && err.message) || name || '未知错误');
  }

  /* ---- 按住 / 滑动 / 松手 ---- */

  function onTalkDown(e) {
    if (recState.active || recState.starting) return;
    if (typeof e.button === 'number' && e.button !== 0) return;
    e.preventDefault();

    recState.pointerId = e.pointerId;
    recState.startY = e.clientY;
    recState.cancelZone = false;

    // 关键：捕获指针，手指滑出按钮也持续收到 move/up，不会被浏览器判成滚动而中断
    if (e.currentTarget && e.currentTarget.setPointerCapture) {
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
    }
    showHud();
    updateHudZone(false);
    startRecording();
  }

  function onTalkMove(e) {
    if (recState.pointerId === null) return;
    if (e.pointerId !== recState.pointerId) return;

    const dy = recState.startY - e.clientY; // 上滑为正
    const inZone = dy > 56;
    if (inZone !== recState.cancelZone) {
      recState.cancelZone = inZone;
      updateHudZone(inZone);
      if (inZone && navigator.vibrate) {
        try { navigator.vibrate(12); } catch (err) { /* 忽略 */ }
      }
    }
  }

  function onTalkUp() {
    if (recState.pointerId === null) return;
    const cancel = recState.cancelZone;

    recState.pointerId = null;
    recState.cancelZone = false;
    finishRecording(!cancel);
  }

  /** send=false 表示上滑取消 */
  function finishRecording(send) {
    updateHudZone(false);

    if (recState.starting) {
      // 权限还没拿到就松手了，丢弃本次
      recState.cancelStart = true;
      recState.cancelStartWantSend = !!send;
      recState.starting = false;
      hideHud();
      setTalkLabel('按住 说话');
      return;
    }
    if (!recState.active) {
      hideHud();
      setTalkLabel('按住 说话');
      return;
    }

    recState.discard = !send;
    try {
      recState.recorder.stop();
    } catch (err) {
      cleanupRecording();
    }
  }

  async function startRecording() {
    if (recState.active || recState.starting) return;

    if (!window.isSecureContext) {
      hideHud();
      Tm.toast('当前地址不是安全上下文，浏览器已禁用麦克风。请用 http://localhost:3000 打开');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      hideHud();
      Tm.toast('当前浏览器不支持录音，可点「+」→ 录音文件发送已有音频');
      return;
    }
    if (!window.MediaRecorder) {
      hideHud();
      Tm.toast('当前浏览器不支持录音，可点「+」→ 录音文件发送已有音频');
      return;
    }

    recState.starting = true;
    recState.discard = false;
    recState.cancelStart = false;
    recState.cancelStartWantSend = false;
    recState.chunks = [];

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (err) {
      recState.starting = false;
      hideHud();
      setTalkLabel('按住 说话');
      if (recState.cancelStart) { recState.cancelStart = false; return; }
      Tm.toast(micErrorText(err));
      return;
    }

    if (recState.cancelStart) {
      recState.cancelStart = false;
      recState.starting = false;
      stream.getTracks().forEach(function (t) { t.stop(); });
      if (recState.cancelStartWantSend) {
        recState.cancelStartWantSend = false;
        Tm.toast('麦克风已就绪，按住按钮再说一次即可');
      }
      return;
    }

    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
    let mime = '';
    for (const c of candidates) {
      if (MediaRecorder.isTypeSupported(c)) { mime = c; break; }
    }

    let recorder;
    try {
      recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    } catch (err) {
      stream.getTracks().forEach(function (t) { t.stop(); });
      recState.starting = false;
      hideHud();
      setTalkLabel('按住 说话');
      Tm.toast('录音初始化失败：' + err.message);
      return;
    }

    recState.active = true;
    recState.starting = false;
    recState.mime = mime;
    recState.startAt = Date.now();
    recState.stream = stream;
    recState.recorder = recorder;

    recorder.ondataavailable = function (e) {
      if (e.data && e.data.size) recState.chunks.push(e.data);
    };

    recorder.onerror = function () {
      Tm.toast('录音出错了，请重试');
      cleanupRecording();
    };

    recorder.onstop = async function () {
      const duration = (Date.now() - recState.startAt) / 1000;
      const chunks = recState.chunks.slice();
      const discard = recState.discard;
      const type = recState.mime || 'audio/webm';

      cleanupRecording();
      if (discard) return;
      if (!chunks.length || duration < 1) {
        Tm.toast('说话时间太短');
        return;
      }

      const blob = new Blob(chunks, { type: type });
      const ext = type.indexOf('mp4') >= 0 ? '.m4a' : type.indexOf('ogg') >= 0 ? '.ogg' : '.webm';
      const file = new File([blob], 'voice-' + Date.now() + ext, { type: type });

      try {
        const up = await API.upload(file);
        await sendMedia('voice', up.url, Math.max(1, Math.round(duration)), file.name);
      } catch (err) {
        Tm.toast(err.message);
      }
    };

    try {
      recorder.start(200);
    } catch (err) {
      Tm.toast('录音启动失败：' + err.message);
      cleanupRecording();
      return;
    }

    updateRecTime();
    setHudTip('松开 结束');
    setTalkLabel('松开 结束');
    recState.timer = setInterval(updateRecTime, 200);
    recState.maxTimer = setTimeout(function () {
      if (recState.active) {
        Tm.toast('已达到 60 秒上限，自动发送');
        finishRecording(true);
      }
    }, 60000);
  }

  function cleanupRecording() {
    recState.active = false;
    recState.starting = false;
    recState.discard = false;
    recState.cancelStart = false;
    recState.cancelStartWantSend = false;
    recState.pointerId = null;
    recState.cancelZone = false;

    clearInterval(recState.timer);
    clearTimeout(recState.maxTimer);
    recState.timer = null;
    recState.maxTimer = null;

    if (recState.stream) {
      recState.stream.getTracks().forEach(function (t) { t.stop(); });
    }
    recState.stream = null;
    recState.recorder = null;

    hideHud();
    setTalkLabel('按住 说话');
  }

  /* ------------------------------------------------------------------ */
  /* 发送媒体                                                            */
  /* ------------------------------------------------------------------ */

  // 与服务端 lib/media.js 白名单严格一致（扩展名 + MIME + 魔数三重校验）：
  // 图片 png/jpg/gif/webp、视频 mp4/webm/mov、音频 mp3/m4a/wav/ogg/webm。
  // accept 先把选择器收窄，扩展名再兜底拦截，中文提示与服务端文案对齐；
  // 伪造内容（魔数不符）由服务端拒绝，错误原样 toast。
  const MEDIA_RULES = {
    image: {
      accept: '.png,.jpg,.jpeg,.gif,.webp,image/png,image/jpeg,image/gif,image/webp',
      exts: ['png', 'jpg', 'jpeg', 'gif', 'webp'],
      reject: '不支持的图片类型，仅允许 png/jpg/gif/webp',
    },
    video: {
      accept: '.mp4,.webm,.mov,video/mp4,video/webm,video/quicktime',
      exts: ['mp4', 'webm', 'mov'],
      reject: '不支持的视频类型，仅允许 mp4/webm/mov',
    },
    audio: {
      accept: '.mp3,.m4a,.wav,.ogg,.webm,audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/x-wav,audio/ogg,audio/webm',
      exts: ['mp3', 'm4a', 'wav', 'ogg', 'webm'],
      reject: '不支持的音频类型，仅允许 mp3/m4a/wav/ogg/webm',
    },
  };

  function pickMedia(kind) {
    const rule = MEDIA_RULES[kind] || MEDIA_RULES.image;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = rule.accept;
    input.addEventListener('change', async function () {
      const file = input.files && input.files[0];
      if (!file) return;
      if (rule.exts.indexOf(fileExt(file.name)) < 0) { Tm.toast(rule.reject); return; }
      if (file.size > 80 * 1024 * 1024) { Tm.toast('文件不能超过 80MB'); return; }

      if (kind === 'audio') { await sendAudioFile(file); return; }

      Tm.toast(kind === 'image' ? '正在发送图片…' : '正在发送视频…');
      try {
        const up = await API.upload(file);
        await sendMedia(kind, up.url, 0, file.name);
      } catch (err) {
        Tm.toast(err.message);
      }
    });
    input.click();
  }

  /** 没有麦克风 / 非安全上下文时的兜底：直接选一段音频文件当语音发 */
  async function sendAudioFile(file) {
    let duration = 0;
    try {
      duration = await new Promise(function (resolve) {
        const audio = document.createElement('audio');
        const url = URL.createObjectURL(file);
        const done = function (v) { try { URL.revokeObjectURL(url); } catch (e) {} resolve(v); };
        audio.preload = 'metadata';
        audio.onloadedmetadata = function () {
          const d = audio.duration;
          done(Number.isFinite(d) && d > 0 ? Math.round(d) : 0);
        };
        audio.onerror = function () { done(0); };
        audio.src = url;
        setTimeout(function () { done(0); }, 2500);
      });
    } catch (e) {
      duration = 0;
    }

    Tm.toast('正在发送语音…');
    try {
      const up = await API.upload(file);
      await sendMedia('voice', up.url, Math.max(1, duration), file.name);
    } catch (err) {
      Tm.toast(err.message);
    }
  }

  async function sendMedia(type, url, duration, name) {
    const isGroup = state.chatType === 'group' && state.group;
    if (!isGroup && !state.peer) return;
    const body = {
      type: type,
      mediaUrl: url,
      mediaName: name,
      duration: duration,
      quoteId: state.reply ? state.reply.id : null,
    };
    const res = isGroup
      ? await API.post('/groups/' + state.group.id + '/messages', body)
      : await API.post('/messages', Object.assign({ to: state.peer.id }, body));
    clearReply();
    appendMessage(res.message || res);
  }

  /* ------------------------------------------------------------------ */
  /* 输入中提示                                                          */
  /* ------------------------------------------------------------------ */

  const notifyTyping = Tm.throttle(function () {
    if (state.chatType !== 'peer' || !state.peer) return;
    API.post('/typing', { to: state.peer.id }).catch(function () { /* ignore */ });
  }, 2500);

  /* ------------------------------------------------------------------ */
  /* 已读                                                                */
  /* ------------------------------------------------------------------ */

  /** 上报已读：POST /api/read {peerId}|{groupId}，并清本地未读角标 */
  function markChatRead() {
    const isGroup = state.chatType === 'group' && state.group;
    const isPeer = state.chatType === 'peer' && state.peer;
    if (!isGroup && !isPeer) return;
    const groupId = isGroup ? state.group.id : null;
    const peerId = isPeer ? state.peer.id : null;
    clearTimeout(state.readTimer);
    state.readTimer = setTimeout(function () {
      API.post('/read', groupId ? { groupId: groupId } : { peerId: peerId })
        .catch(function () {
          // 旧服务端没有 /read 时，单聊退回旧办法（拉一页消息触发已读）
          if (peerId) {
            fetch('/api/messages?peer=' + peerId + '&limit=1', { credentials: 'same-origin' }).catch(function () {});
          }
        });
      if (groupId) {
        const g = state.groups.find(function (x) { return x.id === groupId; });
        if (g) { g.unread = 0; g.mentioned = false; }
        if (state.group && state.group.id === groupId) {
          state.group.unread = 0;
          state.group.mentioned = false;
        }
      } else {
        const u = state.users.find(function (x) { return x.id === peerId; });
        if (u) u.unread = 0;
      }
    }, 400);
  }

  /* ------------------------------------------------------------------ */
  /* 实时事件                                                            */
  /* ------------------------------------------------------------------ */

  function connectEvents() {
    if (state.es) { try { state.es.close(); } catch (e) { /* ignore */ } }
    if (!state.me) return;

    const es = new EventSource('/api/events');
    state.es = es;

    es.onmessage = function (e) {
      let ev;
      try { ev = JSON.parse(e.data); } catch (err) { return; }
      handleEvent(ev);
    };

    let lastAuthCheck = 0;
    es.onerror = function () {
      // 浏览器会自动重连（断网/重启都会恢复）。但会话失效（其他设备改了密码）
      // 时服务端对 /api/events 回 401，EventSource 只会无限重连、界面无提示，
      // 所以节流探一次 /api/me：401 会走全局 tm:unauthorized 退回登录页。
      const now = Date.now();
      if (now - lastAuthCheck < 10000) return;
      lastAuthCheck = now;
      API.get('/me').catch(function () { /* 401 已由全局处理；网络错误等重连 */ });
    };
  }

  function handleEvent(ev) {
    if (!state.me) return;

    if (ev.type === 'announcement') { onAnnouncementEvent(ev); return; }

    if (ev.type === 'group-message' || (ev.type === 'message' && ev.message && ev.message.groupId)) {
      const m = normalizeMessage(ev.message || ev);
      const groupId = Number(m.groupId || ev.groupId);
      if (!groupId) return;
      const inThisChat = state.chatType === 'group' && state.group &&
        Number(state.group.id) === groupId && parseHash().indexOf('/group/') === 0;
      let g = state.groups.find(function (x) { return Number(x.id) === groupId; });
      if (!g && state.group && Number(state.group.id) === groupId) g = state.group;
      const mentioned = Array.isArray(m.mentions) &&
        m.mentions.map(Number).indexOf(Number(state.me.id)) >= 0;

      if (inThisChat) {
        appendMessage(m);
        if (!m.mine) markChatRead();
      }
      if (g) {
        g.lastMessage = {
          type: m.recalled ? 'system' : m.type,
          preview: m.recalled ? '消息已撤回' : lastPreviewText(m),
          content: m.content,
          senderNickname: m.senderNickname,
          createdAt: m.createdAt,
          mine: m.mine,
        };
        if (!m.mine && !inThisChat) {
          g.unread = (g.unread || 0) + 1;
          if (mentioned) g.mentioned = true;
        }
        maybeNotifyGroup(m, g, inThisChat);
        if (parseHash().indexOf('/home') === 0) renderUserList();
      } else {
        // 本地还没有这个群（刚被拉进群）：刷新列表，通知用事件里的群名兜底
        maybeNotifyGroup(m, { id: groupId, name: ev.groupName || '群聊', muted: false }, inThisChat);
        loadGroups().then(function () {
          if (parseHash().indexOf('/home') === 0) renderUserList();
        }).catch(function () {});
      }
      return;
    }

    if (ev.type === 'group:added') {
      const g = ev.group || {};
      loadGroups().then(function () {
        if (parseHash().indexOf('/home') === 0) renderUserList();
      }).catch(function () {});
      if (g.name) Tm.toast('你被加入群聊「' + g.name + '」');
      return;
    }

    if (ev.type === 'group:removed') {
      const groupId = Number(ev.groupId || (ev.group && ev.group.id));
      state.groups = state.groups.filter(function (x) { return Number(x.id) !== groupId; });
      const viewing = state.group && Number(state.group.id) === groupId &&
        (parseHash().indexOf('/group/') === 0 || parseHash().indexOf('/group-settings/') === 0);
      if (viewing) {
        state.group = null;
        state.chatType = '';
        Tm.toast(ev.reason === 'dissolved' ? '群聊已被群主解散' : '你已被移出群聊');
        go('/home');
      } else if (parseHash().indexOf('/home') === 0) {
        renderUserList();
      }
      return;
    }

    if (ev.type === 'group-announcement') {
      const groupId = Number(ev.groupId || (ev.group && ev.group.id));
      const text = typeof ev.announcement === 'string' ? ev.announcement
        : (typeof ev.text === 'string' ? ev.text : '');
      const g = state.groups.find(function (x) { return Number(x.id) === groupId; });
      if (g) g.announcement = text;
      if (state.group && Number(state.group.id) === groupId) {
        state.group.announcement = text;
        refreshGroupAnnBar();
      }
      if (text) {
        const flat = text.replace(/\s+/g, ' ');
        Tm.toast('群公告：' + (flat.length > 60 ? flat.slice(0, 60) + '…' : flat));
      }
      return;
    }

    if (ev.type === 'read') {
      // 对方/群成员已读：实时更新自己消息旁的已读回执
      const readerId = Number(ev.readerId);
      if (!readerId || readerId === Number(state.me.id)) return;
      const lastId = ev.lastReadMessageId != null ? Number(ev.lastReadMessageId) : null;
      let changed = false;
      if (ev.groupId && state.chatType === 'group' && state.group &&
          Number(state.group.id) === Number(ev.groupId)) {
        state.messages.forEach(function (x) {
          if (!x.mine || x.recalled) return;
          if (lastId !== null && Number(x.id) > lastId) return;
          x._readBy = x._readBy || new Set();
          if (x._readBy.has(readerId)) return; // 同一成员重复事件不重复计数
          x._readBy.add(readerId);
          x.readCount = (typeof x.readCount === 'number' ? x.readCount : 0) + 1;
          changed = true;
        });
      } else if (ev.peerId && state.chatType === 'peer' && state.peer &&
          Number(state.peer.id) === Number(ev.peerId)) {
        state.messages.forEach(function (x) {
          if (!x.mine || x.recalled || x.readAt) return;
          if (lastId !== null && Number(x.id) > lastId) return;
          x.readAt = ev.at || Date.now();
          changed = true;
        });
      }
      if (changed && document.getElementById('msgs')) renderMessages('auto');
      return;
    }

    if (ev.type === 'presence') {
      const id = Number(ev.userId);
      if (ev.online) state.online.add(id); else state.online.delete(id);
      const u = state.users.find(function (x) { return x.id === id; });
      if (u) {
        u.online = ev.online;
        if (ev.lastSeen) u.lastSeen = ev.lastSeen;
      }
      if (state.peer && state.peer.id === id) {
        state.peer.online = ev.online;
        if (ev.lastSeen) state.peer.lastSeen = ev.lastSeen;
        updateChatStatus();
      }
      if (state.group && state.group.members) {
        const member = state.group.members.find(function (x) { return Number(x.id) === id; });
        if (member) member.online = ev.online;
      }
      if (parseHash().indexOf('/home') === 0) renderUserList();
      return;
    }

    if (ev.type === 'message') {
      const m = ev.message;
      if (!m) return;

      const peerId = m.mine ? m.receiverId : m.senderId;
      const inThisChat = state.chatType === 'peer' && state.peer && peerId === state.peer.id &&
        parseHash().indexOf('/chat/') === 0 &&
        ((m.senderId === state.peer.id && m.receiverId === state.me.id) ||
          (m.senderId === state.me.id && m.receiverId === state.peer.id));

      if (inThisChat) {
        appendMessage(m);
        if (!m.mine) markChatRead();
      }
      maybeNotify(m, peerId, inThisChat);

      if (parseHash().indexOf('/home') === 0) {
        loadConversations().then(renderUserList).catch(function () {});
      } else if (state.users.length) {
        const u = state.users.find(function (x) { return x.id === peerId; });
        if (u && !inThisChat) {
          u.lastMessage = {
            type: m.recalled ? 'system' : m.type,
            preview: m.recalled ? '消息已撤回'
              : m.type === 'image' ? '[图片]'
              : m.type === 'voice' ? '[语音]'
              : m.type === 'video' ? '[视频]' : m.content,
            createdAt: m.createdAt,
            mine: m.mine,
          };
          if (!m.mine) u.unread = (u.unread || 0) + 1;
        }
      }
      return;
    }

    if (ev.type === 'recall' || ev.type === 'delete') {
      const target = state.messages.find(function (x) { return x.id === Number(ev.id); });
      if (target && ev.type === 'recall') {
        // 撤回会同步删服务端媒体文件：若灯箱正开着这张图，立刻关掉，
        // 引用它的消息预览也改成「消息已撤回」，不留失效链接
        const lb = document.getElementById('lightbox');
        const lbImg = document.getElementById('lightboxImg');
        if (lb && !lb.hidden && target.mediaUrl &&
            lbImg.getAttribute('src') === target.mediaUrl) {
          lb.hidden = true;
          lbImg.removeAttribute('src');
        }
        state.messages.forEach(function (x) {
          if (x.quote && x.quote.id === target.id) x.quote.preview = '消息已撤回';
        });
        target.recalled = true;
        target.content = '';
        target.mediaUrl = null;
        renderMessages('auto');
      } else if (target) {
        state.messages = state.messages.filter(function (x) { return x.id !== target.id; });
        renderMessages('auto');
      }
      // 首页最后一条预览 / 记录漫游也要跟上撤回结果（哪怕不在当前会话）
      if (parseHash().indexOf('/home') === 0) {
        loadConversations().then(renderUserList).catch(function () {});
      } else if (parseHash().indexOf('/history') === 0 && state.hist) {
        loadHistory(true);
      } else if (ev.type === 'recall') {
        loadConversations().catch(function () {});
      }
      return;
    }

    if (ev.type === 'typing') {
      if (!state.peer || Number(ev.userId) !== state.peer.id) return;
      const el = document.getElementById('chatStatus');
      if (!el) return;
      el.dataset.typing = '1';
      el.textContent = '对方正在输入…';
      el.classList.add('typing');
      clearTimeout(state.typingTimer);
      state.typingTimer = setTimeout(function () {
        el.dataset.typing = '0';
        el.classList.remove('typing');
        updateChatStatus();
      }, 3000);
      return;
    }

    if (ev.type === 'user:new' || ev.type === 'user:update') {
      if (ev.user && Number(ev.user.id) === Number(state.me.id)) {
        state.me = Object.assign({}, state.me, ev.user);
      }
      loadConversations().then(function () {
        if (parseHash().indexOf('/home') === 0) renderUserList();
        if (parseHash().indexOf('/chat') === 0 && state.peer) {
          const fresh = state.users.find(function (x) { return x.id === state.peer.id; });
          if (fresh) {
            state.peer = Object.assign({}, state.peer, fresh);
            const n = document.querySelector('.chat-title .n');
            if (n) n.textContent = state.peer.nickname;
            const sig = document.getElementById('chatSig');
            if (sig) {
              sig.textContent = state.peer.signature || '';
              sig.hidden = !state.peer.signature;
            }
          }
        }
      }).catch(function () {});
    }
  }

  /* ------------------------------------------------------------------ */
  /* 建群 / 群设置                                                       */
  /* ------------------------------------------------------------------ */

  function memberPickRowHTML(u, checked) {
    return `<label class="pick-row">
      <input type="checkbox" class="set-check pick-check" value="${u.id}" ${checked ? 'checked' : ''}>
      ${Tm.avatarHTML(u, 40)}
      <span class="pick-main">
        <span class="pick-name">${Tm.esc(u.nickname)}</span>
        <span class="pick-sub">@${Tm.esc(u.username || '')}${u.online ? ' · 在线' : ''}</span>
      </span>
    </label>`;
  }

  async function renderCreateGroup() {
    app.innerHTML = `
      <div class="page simple-page">
        ${announcementSlotHTML('main')}
        ${pageHead('发起群聊')}
        <div class="page-body">
          <div class="set-card">
            <div class="set-row">
              <span class="k">群名称</span>
              <input id="groupName" maxlength="30" placeholder="不填则用成员昵称生成">
            </div>
          </div>
          <div class="set-card-title">选择成员（<span id="pickCount">0</span> 人）</div>
          <div class="set-card pick-card" id="pickList">
            <div class="empty-list">加载中…</div>
          </div>
          <button class="logout-btn" id="createGroupSubmit" disabled
            style="color:#fff;background:var(--green);box-shadow:0 10px 22px rgba(var(--green-rgb),.28)">创建群聊</button>
          <div class="set-note">至少选择 1 位成员。创建后你就是群主，可以改群名、发公告、加人或踢人。</div>
        </div>
        ${tabbar('home')}
      </div>`;

    const listBox = document.getElementById('pickList');
    const submitBtn = document.getElementById('createGroupSubmit');
    const countEl = document.getElementById('pickCount');

    function selectedIds() {
      return Array.from(listBox.querySelectorAll('.pick-check:checked'))
        .map(function (c) { return Number(c.value); });
    }
    function refreshPick() {
      const n = selectedIds().length;
      countEl.textContent = String(n);
      submitBtn.disabled = n < 1;
      submitBtn.style.opacity = n < 1 ? '.45' : '';
    }

    try {
      if (!state.users.length) await loadUsers();
    } catch (err) { /* 下面按空列表提示 */ }

    if (!state.users.length) {
      listBox.innerHTML = '<div class="empty-list">还没有其他用户<br>先把加入链接分享给朋友注册吧</div>';
    } else {
      listBox.innerHTML = state.users.map(function (u) { return memberPickRowHTML(u, false); }).join('');
    }
    listBox.addEventListener('change', refreshPick);
    refreshPick();

    submitBtn.addEventListener('click', async function () {
      const memberIds = selectedIds();
      if (!memberIds.length) { Tm.toast('请至少选择一位成员'); return; }
      let name = document.getElementById('groupName').value.trim();
      if (!name) {
        const names = state.users
          .filter(function (u) { return memberIds.indexOf(u.id) >= 0; })
          .map(function (u) { return u.nickname; });
        name = ((state.me ? state.me.nickname + '、' : '') + names.join('、')).slice(0, 30);
      }
      submitBtn.disabled = true;
      submitBtn.textContent = '创建中…';
      try {
        const res = await API.post('/groups', { name: name, memberIds: memberIds });
        const group = res.group || res;
        await loadGroups().catch(function () {});
        Tm.toast('群聊已创建');
        if (group && group.id) go('/group/' + group.id);
        else go('/home');
      } catch (err) {
        Tm.toast(err.message);
        submitBtn.textContent = '创建群聊';
        refreshPick();
      }
    });
  }

  async function renderGroupSettings(groupId) {
    if (!groupId) { go('/home'); return; }

    app.innerHTML = `
      <div class="page simple-page">
        ${announcementSlotHTML('main')}
        <header class="page-head">
          <button class="icon-btn" data-nav="/group/${groupId}">${ICON.back}</button>
          <h2>群设置</h2>
          <div class="placeholder"></div>
        </header>
        <div class="page-body" id="groupSettingsBody">
          <div class="empty-list">加载中…</div>
        </div>
      </div>`;

    let group;
    try {
      group = await loadGroupDetail(groupId);
    } catch (err) {
      Tm.toast(err.message || '群聊不存在');
      go('/home');
      return;
    }
    const listed = state.groups.find(function (g) { return g.id === groupId; });
    if (listed && group.muted === undefined) group.muted = listed.muted;
    state.group = group;
    state.chatType = 'group';

    const isOwner = Number(group.ownerId) === Number(state.me.id) ||
      group.members.some(function (x) {
        return Number(x.id) === Number(state.me.id) && x.role === 'owner';
      });
    const body = document.getElementById('groupSettingsBody');
    if (!body) return;

    const memberRows = group.members.map(function (x) {
      const isSelf = Number(x.id) === Number(state.me.id);
      const roleTag = (Number(x.id) === Number(group.ownerId) || x.role === 'owner')
        ? '<span class="role-tag">群主</span>' : '';
      const actions = (isOwner && !isSelf)
        ? `<span class="member-actions">
             <button class="mini-btn" data-transfer="${x.id}">转让</button>
             <button class="mini-btn danger" data-kick="${x.id}">踢出</button>
           </span>` : '';
      return `<div class="set-row member-row">
        <span class="ava-wrap">${Tm.avatarHTML(x, 40)}${x.online ? '<span class="dot-online"></span>' : ''}</span>
        <span class="pick-main">
          <span class="pick-name">${Tm.esc(x.nickname)}${isSelf ? '（我）' : ''} ${roleTag}</span>
          <span class="pick-sub">@${Tm.esc(x.username || '')}${x.online ? ' · 在线' : ''}</span>
        </span>
        ${actions}
      </div>`;
    }).join('');

    body.innerHTML = `
      <div class="set-card">
        <div class="set-row ${isOwner ? 'clickable' : ''}" id="groupAvatarRow">
          <span class="k">群头像</span>
          <span class="v" id="groupAvatarHolder" style="display:flex;justify-content:flex-end">
            ${groupAvatarHTML(group, 44)}
          </span>
          ${isOwner ? ICON.chev.replace('<svg', '<svg class="chev"') : ''}
        </div>
        <div class="set-row">
          <span class="k">群名称</span>
          ${isOwner
            ? `<input id="groupNameInput" maxlength="30" value="${Tm.esc(group.name || '')}" placeholder="群名称">`
            : `<span class="v">${Tm.esc(group.name || '')}</span>`}
        </div>
        <div class="set-row">
          <span class="k">群成员</span>
          <span class="v">${group.memberCount || group.members.length} 人</span>
        </div>
        <label class="set-row" for="groupMute">
          <span class="k">消息免打扰</span>
          <input type="checkbox" id="groupMute" class="set-check" ${group.muted ? 'checked' : ''}>
        </label>
      </div>
      ${isOwner ? '<button class="logout-btn" id="saveGroupName" style="color:#fff;background:var(--green);box-shadow:0 10px 22px rgba(var(--green-rgb),.28)">保存群名</button>' : ''}

      <div class="set-card-title">群公告</div>
      <div class="set-card">
        ${isOwner
          ? `<div class="ann-edit"><textarea id="groupAnnInput" maxlength="500" rows="3"
               placeholder="写一条群公告，成员进群就能看到">${Tm.esc(group.announcement || '')}</textarea></div>`
          : `<div class="set-row"><span class="ann-read">${Tm.esc(group.announcement || '暂无群公告')}</span></div>`}
      </div>
      ${isOwner ? '<button class="logout-btn" id="saveGroupAnn" style="color:var(--green)">发布公告</button>' : ''}

      <div class="set-card-title">成员（${group.members.length}）</div>
      <div class="set-card pick-card">${memberRows}</div>

      <div class="set-card">
        <div class="set-row clickable" id="addMembersRow">
          <span class="k">添加成员</span>
          ${ICON.chev.replace('<svg', '<svg class="chev"')}
        </div>
      </div>
      <div id="addMembersBox" class="hidden">
        <div class="set-card pick-card" id="addPickList"><div class="empty-list">加载中…</div></div>
        <button class="logout-btn" id="addMembersSubmit" style="color:#fff;background:var(--green)">确认添加</button>
      </div>

      ${isOwner
        ? '<button class="logout-btn" id="dissolveGroup">解散群聊</button><div class="set-note">你是群主：解散后所有成员都会被移出，群聊不可恢复。想离开请先把群主转让给其他成员。</div>'
        : '<button class="logout-btn" id="leaveGroup">退出群聊</button>'}
    `;

    function rerender() { renderGroupSettings(groupId); }

    /* 免打扰（所有成员可设自己的） */
    document.getElementById('groupMute').addEventListener('change', async function () {
      const muted = this.checked;
      try {
        await API.post('/groups/' + groupId + '/mute', { muted: muted });
        group.muted = muted;
        const g = state.groups.find(function (x) { return x.id === groupId; });
        if (g) g.muted = muted;
        Tm.toast(muted ? '已开启消息免打扰（被@时仍会提醒）' : '已关闭消息免打扰');
      } catch (err) {
        this.checked = !muted;
        Tm.toast(err.message);
      }
    });

    if (isOwner) {
      document.getElementById('groupAvatarRow').addEventListener('click', function () {
        chooseImage(async function (dataUrl) {
          try {
            await API.patch('/groups/' + groupId, { avatar: dataUrl });
            group.avatar = dataUrl;
            document.getElementById('groupAvatarHolder').innerHTML = groupAvatarHTML(group, 44);
            loadGroups().catch(function () {});
            Tm.toast('群头像已更新');
          } catch (err) { Tm.toast(err.message); }
        });
      });

      document.getElementById('saveGroupName').addEventListener('click', async function () {
        const name = document.getElementById('groupNameInput').value.trim();
        if (!name) { Tm.toast('群名称不能为空'); return; }
        this.disabled = true;
        try {
          await API.patch('/groups/' + groupId, { name: name });
          group.name = name;
          loadGroups().catch(function () {});
          Tm.toast('群名已保存');
        } catch (err) { Tm.toast(err.message); }
        this.disabled = false;
      });

      document.getElementById('saveGroupAnn').addEventListener('click', async function () {
        const announcement = document.getElementById('groupAnnInput').value.trim();
        this.disabled = true;
        try {
          await API.patch('/groups/' + groupId, { announcement: announcement });
          group.announcement = announcement;
          const g = state.groups.find(function (x) { return x.id === groupId; });
          if (g) g.announcement = announcement;
          Tm.toast(announcement ? '群公告已发布' : '群公告已清空');
        } catch (err) { Tm.toast(err.message); }
        this.disabled = false;
      });

      document.getElementById('dissolveGroup').addEventListener('click', async function () {
        if (!confirm('确定解散这个群聊吗？所有成员都会被移出，不可恢复。')) return;
        try {
          await API.del('/groups/' + groupId);
          state.groups = state.groups.filter(function (x) { return x.id !== groupId; });
          state.group = null;
          state.chatType = '';
          Tm.toast('群聊已解散');
          go('/home');
        } catch (err) { Tm.toast(err.message); }
      });
    } else {
      document.getElementById('leaveGroup').addEventListener('click', async function () {
        if (!confirm('确定退出这个群聊吗？')) return;
        try {
          await API.post('/groups/' + groupId + '/leave');
          state.groups = state.groups.filter(function (x) { return x.id !== groupId; });
          state.group = null;
          state.chatType = '';
          Tm.toast('已退出群聊');
          go('/home');
        } catch (err) { Tm.toast(err.message); }
      });
    }

    /* 踢人 / 转让（群主） */
    body.addEventListener('click', async function (e) {
      const kickBtn = e.target.closest('[data-kick]');
      const transferBtn = e.target.closest('[data-transfer]');
      if (kickBtn) {
        const uid = Number(kickBtn.dataset.kick);
        const target = group.members.find(function (x) { return Number(x.id) === uid; });
        if (!confirm('确定把「' + (target ? target.nickname : '该成员') + '」移出群聊吗？')) return;
        try {
          await API.del('/groups/' + groupId + '/members/' + uid);
          Tm.toast('已移出群聊');
          rerender();
        } catch (err) { Tm.toast(err.message); }
      } else if (transferBtn) {
        const uid = Number(transferBtn.dataset.transfer);
        const target = group.members.find(function (x) { return Number(x.id) === uid; });
        if (!confirm('确定把群主转让给「' + (target ? target.nickname : '该成员') + '」吗？转让后你将成为普通成员。')) return;
        try {
          await API.post('/groups/' + groupId + '/transfer', { userId: uid });
          Tm.toast('群主已转让');
          rerender();
        } catch (err) { Tm.toast(err.message); }
      }
    });

    /* 添加成员 */
    const addBox = document.getElementById('addMembersBox');
    document.getElementById('addMembersRow').addEventListener('click', async function () {
      addBox.classList.toggle('hidden');
      if (addBox.classList.contains('hidden')) return;
      const listBox = document.getElementById('addPickList');
      try {
        if (!state.users.length) await loadUsers();
      } catch (err) { /* 按空列表提示 */ }
      const memberIds = new Set(group.members.map(function (x) { return Number(x.id); }));
      const candidates = state.users.filter(function (u) { return !memberIds.has(Number(u.id)); });
      listBox.innerHTML = candidates.length
        ? candidates.map(function (u) { return memberPickRowHTML(u, false); }).join('')
        : '<div class="empty-list">没有可添加的用户了</div>';
    });

    document.getElementById('addMembersSubmit').addEventListener('click', async function () {
      const userIds = Array.from(addBox.querySelectorAll('.pick-check:checked'))
        .map(function (c) { return Number(c.value); });
      if (!userIds.length) { Tm.toast('请先选择要添加的成员'); return; }
      this.disabled = true;
      try {
        await API.post('/groups/' + groupId + '/members', { userIds: userIds });
        Tm.toast('成员已添加');
        rerender();
      } catch (err) {
        Tm.toast(err.message);
        this.disabled = false;
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* 设置                                                                */
  /* ------------------------------------------------------------------ */

  function renderSettings() {
    const me = state.me;
    app.innerHTML = `
      <div class="page simple-page">
        ${announcementSlotHTML('main')}
        ${pageHead('设置')}
        <div class="page-body">
          <div class="set-card">
            <div class="set-row clickable" id="avatarRow">
              <span class="k">头像</span>
              <span class="v" id="setAvatar" style="display:flex;justify-content:flex-end">
                ${Tm.avatarHTML(me, 44)}
              </span>
              ${ICON.chev.replace('<svg', '<svg class="chev"')}
            </div>
            <div class="set-row">
              <span class="k">昵称</span>
              <input id="setNick" value="${Tm.esc(me.nickname)}" maxlength="20" placeholder="昵称">
            </div>
            <div class="set-row">
              <span class="k">用户名</span>
              <input id="setUser" value="${Tm.esc(me.username)}" spellcheck="false" placeholder="英文或数字">
            </div>
            <div class="set-row">
              <span class="k">个性签名</span>
              <input id="setSig" value="${Tm.esc(me.signature || '')}" maxlength="100" placeholder="一句话介绍自己">
            </div>
          </div>
          <button class="logout-btn" id="saveProfile" style="color:#fff;background:var(--green);box-shadow:0 10px 22px rgba(var(--green-rgb),.28)">保存资料</button>

          <div class="set-card-title">修改密码</div>
          <div class="set-card">
            <div class="set-row">
              <span class="k">原密码</span>
              <input id="oldPass" type="password" placeholder="当前密码" autocomplete="current-password">
            </div>
            <div class="set-row">
              <span class="k">新密码</span>
              <input id="newPass" type="password" placeholder="至少 8 位" autocomplete="new-password">
            </div>
            <div class="set-row">
              <span class="k">确认</span>
              <input id="newPass2" type="password" placeholder="再次输入新密码" autocomplete="new-password">
            </div>
          </div>
          <button class="logout-btn" id="savePass" style="color:var(--green)">修改密码</button>
          <div class="set-note">修改密码后，其他设备 / 浏览器上的登录会立即失效，需要用新密码重新登录；当前页面不受影响。</div>

          <div class="set-card-title">桌面通知</div>
          <div class="set-card">
            <div class="set-row">
              <span class="k">新消息通知</span>
              <span class="v" id="notifyStatus"></span>
            </div>
            <div class="set-row clickable" id="notifyEnableRow">
              <span class="k" id="notifyEnableLabel">开启桌面通知</span>
              ${ICON.chev.replace('<svg', '<svg class="chev"')}
            </div>
            <label class="set-row" for="notifyEnabled">
              <span class="k">接收新消息通知</span>
              <input type="checkbox" id="notifyEnabled" class="set-check">
            </label>
            <label class="set-row" for="notifyPreview">
              <span class="k">通知显示正文预览</span>
              <input type="checkbox" id="notifyPreview" class="set-check">
            </label>
          </div>
          <div class="set-note" id="notifyNote"></div>

          <div class="set-card-title">邀请朋友</div>
          <div class="set-card">
            <div class="set-row clickable" id="shareInviteRow">
              <span class="k">分享加入链接</span>
              <span class="v" id="shareInviteLink">${Tm.esc(location.origin)}/</span>
              ${ICON.copy.replace('<svg', '<svg class="chev"')}
            </div>
          </div>
          <div class="set-note" id="shareInviteNote">把链接发给朋友，打开就能注册加入。邀请码由管理员在后台管理；如果服务器开启了邀请码注册，普通用户拿不到邀请码，复制的链接只含服务器地址，朋友注册时需要另行输入管理员给的邀请码。</div>

          <div class="set-card-title">聊天记录</div>
          <div class="set-card">
            <div class="set-row clickable" data-nav="/history">
              <span class="k">聊天记录漫游</span>
              <span class="v">浏览 / 搜索 / 导出</span>
              ${ICON.chev.replace('<svg', '<svg class="chev"')}
            </div>
          </div>

          <div class="set-card-title">关于</div>
          <div class="set-card">
            <div class="set-row"><span class="k">服务器</span><span class="v" data-brand-name>${Tm.esc(brand.serverName)}</span></div>
            <div class="set-row"><span class="k">版本号</span><span class="v">Version ${VERSION}</span></div>
            <div class="set-row"><span class="k">数据存储</span><span class="v">本机 SQLite</span></div>
            <div class="set-row"><span class="k">当前账号</span><span class="v">@${Tm.esc(me.username)}</span></div>
          </div>

          <button class="logout-btn" id="logoutBtn">退出登录</button>
        </div>
        ${tabbar('settings')}
      </div>`;

    let pendingAvatar = null;

    document.getElementById('avatarRow').addEventListener('click', function () {
      chooseImage(function (dataUrl) {
        pendingAvatar = dataUrl;
        const holder = document.getElementById('setAvatar');
        holder.innerHTML = `<span class="avatar" style="width:44px;height:44px"><img src="${dataUrl}" alt=""></span>`;
        Tm.toast('头像已选择，记得保存资料');
      });
    });

    document.getElementById('saveProfile').addEventListener('click', async function () {
      const nickname = document.getElementById('setNick').value.trim();
      const username = document.getElementById('setUser').value.trim();
      if (!nickname) { Tm.toast('昵称不能为空'); return; }
      if (!/^[A-Za-z0-9]{2,20}$/.test(username)) { Tm.toast('用户名需为 2-20 位英文或数字'); return; }

      const body = { nickname: nickname, username: username, signature: document.getElementById('setSig').value.trim() };
      if (pendingAvatar) body.avatar = pendingAvatar;

      this.disabled = true;
      try {
        const res = await API.patch('/me', body);
        state.me = Object.assign({}, state.me, res.user);
        Tm.toast('资料已保存');
        renderSettings();
      } catch (err) {
        Tm.toast(err.message);
        this.disabled = false;
      }
    });

    document.getElementById('savePass').addEventListener('click', async function () {
      const oldPassword = document.getElementById('oldPass').value;
      const n1 = document.getElementById('newPass').value;
      const n2 = document.getElementById('newPass2').value;
      if (!oldPassword) { Tm.toast('请输入原密码'); return; }
      if (n1.length < 8) { Tm.toast('新密码至少 8 位'); return; }
      if (n1 !== n2) { Tm.toast('两次输入的新密码不一致'); return; }

      this.disabled = true;
      try {
        await API.patch('/me', { oldPassword: oldPassword, newPassword: n1 });
        Tm.toast('密码已修改，其他设备已退出登录');
        document.getElementById('oldPass').value = '';
        document.getElementById('newPass').value = '';
        document.getElementById('newPass2').value = '';
      } catch (err) {
        Tm.toast(err.message);
      }
      this.disabled = false;
    });

    /* 桌面通知：授权只在点击「开启桌面通知」时请求，不进页面就弹框 */
    (function bindNotifySettings() {
      const statusEl = document.getElementById('notifyStatus');
      const enableRow = document.getElementById('notifyEnableRow');
      const enableLabel = document.getElementById('notifyEnableLabel');
      const enabledBox = document.getElementById('notifyEnabled');
      const previewBox = document.getElementById('notifyPreview');
      const noteEl = document.getElementById('notifyNote');
      if (!statusEl) return;

      enabledBox.checked = notifyEnabled();
      previewBox.checked = notifyPreview();
      enabledBox.addEventListener('change', function () {
        setNotifyPref(NOTIFY_ENABLED_KEY, enabledBox.checked);
      });
      previewBox.addEventListener('change', function () {
        setNotifyPref(NOTIFY_PREVIEW_KEY, previewBox.checked);
        Tm.toast(previewBox.checked
          ? '通知将显示消息正文预览'
          : '通知只显示「发来一条新消息」，不显示正文');
      });

      function refresh() {
        const perm = notifyPermission();
        const insecure = !window.isSecureContext;
        if (perm === 'unsupported') {
          statusEl.textContent = '浏览器不支持';
          enableLabel.textContent = '当前浏览器不支持桌面通知';
          enableRow.classList.remove('clickable');
          noteEl.textContent = insecure
            ? '当前是局域网 HTTP 地址，不是安全上下文，浏览器禁用了通知。用 http://localhost:端口 打开（本机）或给服务器配 HTTPS 后即可开启。'
            : '当前浏览器不支持 Notification API，无法开启桌面通知。';
        } else if (perm === 'granted') {
          statusEl.textContent = '已开启';
          enableLabel.textContent = '桌面通知已开启';
          enableRow.classList.remove('clickable');
          noteEl.textContent = '页面保持打开时，收到新消息且页面不在前台（或不在当前会话）会弹桌面通知；关掉页面后不会通知（后台推送需要 HTTPS，局域网 HTTP 不支持）。';
        } else if (perm === 'denied') {
          statusEl.textContent = '已被浏览器拒绝';
          enableLabel.textContent = '通知权限已被拒绝';
          enableRow.classList.remove('clickable');
          noteEl.textContent = '浏览器已拒绝本站通知，页面内无法再次请求。请点地址栏左侧的站点设置图标，把「通知」改成允许后刷新页面。';
        } else {
          statusEl.textContent = '未开启';
          enableLabel.textContent = '开启桌面通知';
          enableRow.classList.add('clickable');
          noteEl.textContent = '开启后，页面保持打开时收到新消息会弹桌面通知（默认不显示正文）。关掉页面后不会通知：后台推送需要 HTTPS，局域网 HTTP 不支持。';
        }
      }

      enableRow.addEventListener('click', async function () {
        if (notifyPermission() !== 'default') return;
        const result = await requestNotifyPermission();
        refresh();
        if (result === 'granted') {
          setNotifyPref(NOTIFY_ENABLED_KEY, true);
          enabledBox.checked = true;
          Tm.toast('桌面通知已开启');
          try {
            new Notification(brand.serverName, { body: '桌面通知已开启', icon: '/favicon.svg' });
          } catch (e) { /* ignore */ }
        } else if (result === 'denied') {
          Tm.toast('通知权限被拒绝，可在浏览器站点设置里改回允许');
        }
      });

      refresh();
    })();

    /* 分享加入链接：server-info 若下发了邀请码（管理员场景）就拼 ?invite=CODE，
       否则只复制服务器地址并说明邀请码需管理员提供 */
    (function bindShareInvite() {
      const row = document.getElementById('shareInviteRow');
      const linkEl = document.getElementById('shareInviteLink');
      const noteEl = document.getElementById('shareInviteNote');
      if (!row) return;
      let inviteCode = '';
      function currentLink() {
        return location.origin + '/' +
          (inviteCode ? '?invite=' + encodeURIComponent(inviteCode) + '#/register' : '');
      }
      loadServerInfo().then(function (info) {
        if (!info) return;
        inviteCode = String(info.inviteCode || info.invite_code || '').trim();
        if (inviteCode) {
          linkEl.textContent = currentLink();
          noteEl.textContent = '链接里已带邀请码，朋友打开后注册页会自动填好，直接注册即可。';
        } else if (info.inviteRequired) {
          noteEl.textContent = '服务器开启了邀请码注册，邀请码由管理员在后台管理，普通用户拿不到。复制的链接只含服务器地址，朋友打开后注册时需要输入管理员给的邀请码。';
        } else {
          noteEl.textContent = '把链接发给朋友，打开就能注册加入（当前服务器未开启邀请码注册）。';
        }
      });
      row.addEventListener('click', function () {
        copyText(currentLink(), inviteCode
          ? '加入链接已复制（含邀请码）'
          : '服务器地址已复制（不含邀请码，见下方说明）');
      });
    })();

    document.getElementById('logoutBtn').addEventListener('click', async function () {
      if (!confirm('确定要退出登录吗？')) return;
      try { await API.post('/logout'); } catch (e) { /* ignore */ }
      logoutLocal();
    });
  }

  function logoutLocal() {
    if (state.es) { try { state.es.close(); } catch (e) { /* ignore */ } }
    state.es = null;
    state.me = null;
    state.users = [];
    state.groups = [];
    state.messages = [];
    state.peer = null;
    state.group = null;
    state.chatType = '';
    state.pendingMentions = [];
    go('/welcome');
  }

  /* ------------------------------------------------------------------ */
  /* 聊天记录漫游                                                        */
  /* ------------------------------------------------------------------ */

  function dayLabel(ts) {
    const d = new Date(ts);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return '今天';
    const y = new Date(now.getTime() - 86400000);
    if (d.toDateString() === y.toDateString()) return '昨天';
    if (d.getFullYear() === now.getFullYear()) return (d.getMonth() + 1) + '月' + d.getDate() + '日';
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }

  function historyPreview(m) {
    if (m.recalled) return '<span class="h-gray">消息已撤回</span>';
    if (m.type === 'image') return '[图片]';
    if (m.type === 'voice') return '[语音] ' + Tm.fmtDuration(m.duration);
    if (m.type === 'video') return '[视频]';
    return Tm.esc(m.content || '');
  }

  function renderHistory() {
    app.innerHTML = `
      <div class="page simple-page">
        ${announcementSlotHTML('main')}
        <header class="page-head">
          <button class="icon-btn" data-nav="/settings">${ICON.back}</button>
          <h2>聊天记录漫游</h2>
          <button class="icon-btn" id="exportBtn" title="导出全部记录">${ICON.download}</button>
        </header>
        <div class="history-head">
          <div class="search">
            ${ICON.search}
            <input id="historySearch" placeholder="搜索聊天记录" spellcheck="false">
          </div>
          <div class="hist-chips" id="histChips"></div>
        </div>
        <div class="page-body" id="histBody"></div>
      </div>`;

    state.hist = { items: [], before: null, hasMore: true, q: '', peer: null, loading: false };

    renderChips();
    loadHistory(true);

    let timer = null;
    document.getElementById('historySearch').addEventListener('input', function () {
      const v = this.value.trim();
      clearTimeout(timer);
      timer = setTimeout(function () {
        state.hist.q = v;
        loadHistory(true);
      }, 280);
    });

    document.getElementById('histChips').addEventListener('click', function (e) {
      const chip = e.target.closest('[data-peer]');
      if (!chip) return;
      const peer = Number(chip.dataset.peer) || null;
      if (state.hist.peer === peer) return;
      state.hist.peer = peer;
      renderChips();
      loadHistory(true);
    });

    document.getElementById('histBody').addEventListener('click', function (e) {
      const more = e.target.closest('#loadMore');
      if (more) { loadHistory(false); return; }

      const row = e.target.closest('[data-mid]');
      if (row) go('/chat/' + row.dataset.peer + '?mid=' + row.dataset.mid);
    });

    document.getElementById('exportBtn').addEventListener('click', async function () {
      const peer = state.hist.peer;
      if (!confirm(peer ? '导出与该联系人的聊天记录（txt）？' : '导出全部聊天记录（txt）？')) return;
      // 用 fetch 带 Cookie 下载：会话失效时能给出中文提示，
      // 而不是整页跳到原始 JSON 错误页
      try {
        const res = await fetch('/api/export' + (peer ? '?peer=' + peer : ''),
          { credentials: 'same-origin' });
        if (!res.ok) {
          if (res.status === 401) window.dispatchEvent(new CustomEvent('tm:unauthorized'));
          let msg = '导出失败（' + res.status + '）';
          try { msg = (await res.json()).error || msg; } catch (e) { /* ignore */ }
          Tm.toast(msg);
          return;
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = peer ? 'tmessage-chat-' + peer + '.txt' : 'tmessage-all-history.txt';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      } catch (err) {
        Tm.toast('导出失败，请检查网络');
      }
    });
  }

  function renderChips() {
    const box = document.getElementById('histChips');
    if (!box) return;
    const cur = state.hist.peer;
    let html = `<button class="chip ${cur ? '' : 'active'}" data-peer="0">全部</button>`;
    html += state.users.map(function (u) {
      return `<button class="chip ${cur === u.id ? 'active' : ''}" data-peer="${u.id}">${Tm.esc(u.nickname)}</button>`;
    }).join('');
    box.innerHTML = html;
  }

  async function loadHistory(reset) {
    const h = state.hist;
    if (!h || h.loading) return;
    h.loading = true;

    if (reset) {
      h.items = [];
      h.before = null;
      h.hasMore = true;
    }

    const body = document.getElementById('histBody');
    if (reset && body) body.innerHTML = '<div class="empty-list">加载中…</div>';

    const qs = ['limit=30'];
    if (h.q) qs.push('q=' + encodeURIComponent(h.q));
    if (h.peer) qs.push('peer=' + h.peer);
    if (!reset && h.before) qs.push('before=' + h.before);

    try {
      const data = await API.get('/history?' + qs.join('&'));
      const page = (data.items || []).slice().reverse(); // 最新在前
      h.items = reset ? page : h.items.concat(page);
      h.before = h.items.length ? h.items[h.items.length - 1].id : null;
      h.hasMore = !!data.hasMore;
    } catch (err) {
      h.hasMore = false;
      if (reset && body) body.innerHTML = `<div class="empty-list">${Tm.esc(err.message)}</div>`;
    }

    h.loading = false;
    renderHistoryList();
  }

  function renderHistoryList() {
    const body = document.getElementById('histBody');
    const h = state.hist;
    if (!body || !h) return;

    if (!h.items.length) {
      body.innerHTML = `<div class="empty-list">${h.q ? '没有找到相关聊天记录' : '还没有聊天记录'}</div>`;
      return;
    }

    let html = '<div class="hist-tip">聊天记录保存在本机服务器，任意设备登录同一账号即可漫游查看</div>';
    let lastDay = '';

    for (const m of h.items) {
      const day = dayLabel(m.createdAt);
      if (day !== lastDay) {
        html += `<div class="hist-day">${day}</div>`;
        lastDay = day;
      }
      html += `<div class="hrow" data-peer="${m.peer.id}" data-mid="${m.id}">
        <div class="ava-wrap">${Tm.avatarHTML(m.peer, 40)}</div>
        <div class="h-main">
          <div class="h-top">
            <span class="h-name">${Tm.esc(m.peer.nickname)}</span>
            <span class="h-time">${Tm.fmtListTime(m.createdAt)}</span>
          </div>
          <div class="h-text">${m.mine ? '<em class="s-me">我：</em>' : ''}${historyPreview(m)}</div>
        </div>
      </div>`;
    }

    if (h.hasMore) {
      html += '<button class="load-more" id="loadMore">加载更早的记录</button>';
    } else {
      html += '<div class="hist-end">— 没有更早的记录了 —</div>';
    }

    body.innerHTML = html;
  }

  function renderMore() {
    app.innerHTML = `
      <div class="page simple-page">
        ${announcementSlotHTML('main')}
        ${pageHead('更多')}
        <div class="page-body">
          <div class="set-card">
            <div class="set-row clickable" data-nav="/create-group">
              <span class="k">发起群聊</span>
              <span class="v">选成员建群</span>
              ${ICON.chev.replace('<svg', '<svg class="chev"')}
            </div>
            <div class="set-row clickable" data-nav="/history">
              <span class="k">聊天记录漫游</span>
              <span class="v">浏览 / 搜索 / 导出</span>
              ${ICON.chev.replace('<svg', '<svg class="chev"')}
            </div>
            <div class="set-row clickable" data-nav="/settings">
              <span class="k">分享加入链接</span>
              <span class="v">邀请朋友注册</span>
              ${ICON.chev.replace('<svg', '<svg class="chev"')}
            </div>
          </div>
          <div class="dev-box" style="padding-top:36px">
            <div class="dev-icon">${ICON.bolt.replace('<svg', '<svg style="width:44px;height:44px"')}</div>
            <h3>更多功能开发中</h3>
            <p>朋友圈、语音通话等功能<br>正在赶来的路上，敬请期待</p>
          </div>
        </div>
        ${tabbar('more')}
      </div>`;
  }

  /* ------------------------------------------------------------------ */
  /* 全局事件                                                            */
  /* ------------------------------------------------------------------ */

  document.addEventListener('click', function (e) {
    const annClose = e.target.closest('[data-announcement-close]');
    if (annClose) {
      announcementDismissedMemory = announcementHash(brand.announcement);
      try {
        localStorage.setItem(ANNOUNCEMENT_DISMISSED_KEY, announcementDismissedMemory);
      } catch (err) { /* 隐私模式下只记会话内，刷新后会再显示 */ }
      syncBrandUI();
      return;
    }
    const nav = e.target.closest('[data-nav]');
    if (nav) {
      e.preventDefault();
      go(nav.dataset.nav);
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      closePanel();
      closeCtx();
      const pop = document.getElementById('mentionPop');
      if (pop) { pop.classList.add('hidden'); pop.innerHTML = ''; }
    }
  });

  /* 会话失效统一处理：其他设备改密码 / 会话过期时，任意接口 401 都退回登录页。
     未登录状态（state.me 为空）不提示，避免打开页面就弹。 */
  let unauthorizedHandledAt = 0;
  window.addEventListener('tm:unauthorized', function () {
    if (!state.me) return;
    const now = Date.now();
    if (now - unauthorizedHandledAt < 3000) return;
    unauthorizedHandledAt = now;
    logoutLocal();
    Tm.toast('登录状态已失效，请重新登录（可能已在其他设备修改密码）');
  });

  /* 媒体加载失败兜底（撤回删文件、会话失效等）：不留破图/黑框。
     error 事件不冒泡，用捕获阶段监听；CSP 禁内联 onerror，所以统一在这里处理。 */
  document.addEventListener('error', function (e) {
    const el = e.target;
    if (!el || !el.tagName) return;
    if (el.tagName === 'IMG') {
      const avatar = el.closest('.avatar[data-initial]');
      if (avatar) {
        avatar.textContent = avatar.dataset.initial || '?';
        return;
      }
      const bubble = el.closest('.bubble.media');
      if (bubble) {
        const ph = document.createElement('div');
        ph.className = 'media-gone';
        ph.textContent = '图片已失效（可能已被撤回）';
        el.replaceWith(ph);
      }
    } else if (el.tagName === 'VIDEO') {
      const bubble = el.closest('.bubble.media');
      if (bubble && !bubble.querySelector('.media-gone')) {
        const ph = document.createElement('div');
        ph.className = 'media-gone';
        ph.textContent = '视频已失效（可能已被撤回）';
        el.replaceWith(ph);
      }
    }
  }, true);

  window.addEventListener('hashchange', route);

  // 兜底：指针没被按钮捕获时（部分浏览器），也能收到松手事件；重复触发由 pointerId 去重
  document.addEventListener('pointerup', function () {
    if (recState.pointerId !== null) onTalkUp();
  });
  document.addEventListener('pointercancel', function () {
    if (recState.pointerId !== null) onTalkUp();
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && (recState.active || recState.starting)) finishRecording(false);
  });

  window.addEventListener('beforeunload', function () {
    if (state.es) { try { state.es.close(); } catch (e) { /* ignore */ } }
  });

  /* ------------------------------------------------------------------ */
  /* 启动                                                                */
  /* ------------------------------------------------------------------ */

  (async function boot() {
    loadServerInfo(); // 与 /me 并行；回来后 syncBrandUI 更新已渲染页面，失败保持默认外观
    try {
      const res = await API.get('/me');
      state.me = res.user;
    } catch (err) {
      state.me = null;
    }

    if (state.me) {
      connectEvents();
      try { await loadConversations(); } catch (e) { /* ignore */ }
    }

    if (!location.hash) {
      // 加入链接 ?invite=CODE：未登录直达注册页并自动填邀请码
      location.replace(state.me ? '#/home' : (inviteCodeFromURL() ? '#/register' : '#/welcome'));
    }

    await route();
  })();
})();
