/* TMessage 管理面板前端
 * 对接子任务 A 的 Admin API；会话走 Cookie（credentials:'same-origin'）。
 * 所有用户数据一律经 textContent / esc() 插入 DOM，防 XSS。
 */
(function () {
  'use strict';

  /* ---------------- 基础工具 ---------------- */
  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** 创建元素：text 一律走 textContent，杜绝 HTML 注入 */
  function el(tag, className, text) {
    var n = document.createElement(tag);
    if (className) n.className = className;
    if (text != null) n.textContent = String(text);
    return n;
  }

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    var units = ['KB', 'MB', 'GB', 'TB'];
    var v = n / 1024, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' ' + units[i];
  }

  function fmtNum(n) {
    n = Number(n) || 0;
    return n.toLocaleString('zh-CN');
  }

  /** 兼容毫秒 / 秒时间戳与 ISO 字符串 */
  function fmtTime(v) {
    if (v == null || v === '' || v === 0) return '—';
    var d;
    if (typeof v === 'number' || /^\d+$/.test(String(v))) {
      var ms = Number(v);
      if (ms < 1e12) ms *= 1000; // 秒级时间戳
      d = new Date(ms);
    } else {
      d = new Date(v);
    }
    if (isNaN(d.getTime())) return String(v);
    function p(x) { return (x < 10 ? '0' : '') + x; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
      ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function fmtUptime(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    var d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600),
        m = Math.floor(sec % 3600 / 60);
    if (d > 0) return d + ' 天 ' + h + ' 小时';
    if (h > 0) return h + ' 小时 ' + m + ' 分钟';
    if (m > 0) return m + ' 分钟';
    return sec + ' 秒';
  }

  /* ---------------- Toast ---------------- */
  var toastTimer = null;
  function toast(msg, isError) {
    var t = $('toast');
    t.textContent = String(msg || '');
    t.className = 'toast show' + (isError ? ' error' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      t.className = 'toast' + (isError ? ' error' : '');
      setTimeout(function () { t.hidden = true; }, 220);
    }, isError ? 3600 : 2400);
  }
  function toastErr(err) {
    toast((err && err.message) || '操作失败，请稍后重试', true);
  }

  /* ---------------- API ---------------- */
  var me = null; // 当前管理员 {id,username,nickname,role,...}

  function api(path, options) {
    options = options || {};
    var init = {
      method: options.method || 'GET',
      headers: {},
      credentials: 'same-origin'
    };
    if (options.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    return fetch(path, init).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          var err = new Error(data.error || ('请求失败（' + res.status + '）'));
          err.status = res.status;
          // 会话失效：退回登录页（登录接口本身的 401 不走这里）
          if (res.status === 401 && path !== '/api/login' && path !== '/api/me') {
            showLogin('登录已失效，请重新登录');
          }
          throw err;
        }
        return data;
      });
    }, function () {
      var err = new Error('网络连接失败，请检查服务器是否在线');
      err.status = 0;
      throw err;
    });
  }
  function apiGet(p) { return api(p); }
  function apiPost(p, body) { return api(p, { method: 'POST', body: body || {} }); }
  function apiPatch(p, body) { return api(p, { method: 'PATCH', body: body || {} }); }
  function apiPut(p, body) { return api(p, { method: 'PUT', body: body || {} }); }
  function apiDelete(p) { return api(p, { method: 'DELETE' }); }

  /* ---------------- 弹窗 ---------------- */
  var modalOnClose = null;
  function openModal(title, bodyNode, footButtons) {
    $('modalTitle').textContent = title;
    var body = $('modalBody');
    body.textContent = '';
    if (typeof bodyNode === 'string') {
      body.appendChild(el('p', 'confirm-text', bodyNode));
    } else if (bodyNode) {
      body.appendChild(bodyNode);
    }
    var foot = $('modalFoot');
    foot.textContent = '';
    (footButtons || []).forEach(function (b) { foot.appendChild(b); });
    $('modalOverlay').hidden = false;
    var first = body.querySelector('input, textarea, select');
    if (first) setTimeout(function () { first.focus(); }, 30);
  }
  function closeModal() {
    $('modalOverlay').hidden = true;
    if (modalOnClose) { var f = modalOnClose; modalOnClose = null; f(); }
  }
  function modalBtn(text, className, onClick) {
    var b = el('button', 'btn ' + (className || 'btn-ghost'), text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }
  /** 二次确认弹窗，返回 Promise<boolean> */
  function confirmModal(title, text, okText, danger) {
    return new Promise(function (resolve) {
      var done = false;
      function finish(v) { if (!done) { done = true; modalOnClose = null; closeModal(); resolve(v); } }
      modalOnClose = function () { if (!done) { done = true; resolve(false); } };
      var body = el('p', 'confirm-text' + (danger ? ' confirm-warn' : ''), text);
      openModal(title, body, [
        modalBtn('取消', 'btn-ghost', function () { finish(false); }),
        modalBtn(okText || '确认', danger ? 'btn-danger' : 'btn-primary', function () { finish(true); })
      ]);
    });
  }
  $('modalClose').addEventListener('click', closeModal);
  $('modalOverlay').addEventListener('click', function (e) {
    if (e.target === $('modalOverlay')) closeModal();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !$('modalOverlay').hidden) closeModal();
  });

  function formField(label, input) {
    var wrap = el('label', 'field');
    wrap.appendChild(el('span', 'field-label', label));
    wrap.appendChild(input);
    return wrap;
  }
  function textInput(type, placeholder, autocomplete) {
    var i = el('input', 'input');
    i.type = type || 'text';
    if (placeholder) i.placeholder = placeholder;
    if (autocomplete) i.autocomplete = autocomplete;
    return i;
  }

  /* ---------------- 登录 / 退出 ---------------- */
  function showLogin(msg) {
    me = null;
    $('appView').hidden = true;
    $('loginView').hidden = false;
    var err = $('loginError');
    if (msg) { err.textContent = msg; err.hidden = false; }
    else err.hidden = true;
  }

  function enterPanel(user) {
    me = user;
    $('loginView').hidden = true;
    $('appView').hidden = false;
    $('adminChip').textContent = '管理员：' + (user.nickname || user.username || '');
    switchPage('dashboard');
    loadSettings(true); // 静默同步服务器名 / 主题色到侧栏
  }

  /** 非管理员：提示并退出会话 */
  function rejectNonAdmin() {
    return apiPost('/api/logout').catch(function () { /* 忽略 */ }).then(function () {
      showLogin('该账号不是管理员，无权进入管理面板，已自动退出。');
    });
  }

  $('loginForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var username = $('loginUsername').value.trim();
    var password = $('loginPassword').value;
    var btn = $('loginBtn');
    btn.disabled = true;
    btn.textContent = '登录中…';
    apiPost('/api/login', { username: username, password: password })
      .then(function (data) {
        var user = data.user || {};
        if (user.role !== 'admin') return rejectNonAdmin();
        $('loginPassword').value = '';
        enterPanel(user);
        toast('欢迎回来，' + (user.nickname || user.username));
      })
      .catch(function (err) {
        var box = $('loginError');
        box.textContent = err.message || '登录失败';
        box.hidden = false;
      })
      .then(function () { btn.disabled = false; btn.textContent = '登 录'; });
  });

  $('logoutBtn').addEventListener('click', function () {
    apiPost('/api/logout').catch(function () { /* 忽略 */ }).then(function () {
      showLogin('');
      toast('已退出登录');
    });
  });

  /* 启动时检查已有会话 */
  apiGet('/api/me').then(function (data) {
    var user = data.user || {};
    if (user.role === 'admin') enterPanel(user);
    else if (user.id != null) rejectNonAdmin();
    else showLogin('');
  }).catch(function () { showLogin(''); });

  /* ---------------- 页面切换 ---------------- */
  var PAGE_TITLES = {
    dashboard: '仪表盘', users: '用户管理', groups: '群管理', join: '邀请加入',
    settings: '服务器设置', backup: '消息与备份', audit: '审计日志'
  };
  var currentPage = 'dashboard';
  function switchPage(page) {
    currentPage = page;
    Object.keys(PAGE_TITLES).forEach(function (p) {
      $('page-' + p).hidden = p !== page;
    });
    var items = $('sidebarNav').querySelectorAll('.nav-item');
    items.forEach(function (n) {
      n.classList.toggle('active', n.getAttribute('data-page') === page);
    });
    $('pageTitle').textContent = PAGE_TITLES[page] || '';
    closeSidebar();
    loadPage(page);
  }
  function loadPage(page) {
    if (page === 'dashboard') loadDashboard();
    else if (page === 'users') loadUsers();
    else if (page === 'groups') loadGroups();
    else if (page === 'join') loadJoin(false);
    else if (page === 'settings') loadSettings(false);
    else if (page === 'backup') loadBackupPage();
    else if (page === 'audit') loadAudit();
  }
  $('sidebarNav').addEventListener('click', function (e) {
    var btn = e.target.closest('[data-page]');
    if (btn) switchPage(btn.getAttribute('data-page'));
  });
  document.querySelectorAll('[data-refresh]').forEach(function (b) {
    b.addEventListener('click', function () { loadPage(b.getAttribute('data-refresh')); });
  });

  /* 移动端侧栏 */
  function closeSidebar() {
    $('sidebar').classList.remove('open');
    $('sidebarMask').hidden = true;
  }
  $('menuBtn').addEventListener('click', function () {
    $('sidebar').classList.add('open');
    $('sidebarMask').hidden = false;
  });
  $('sidebarMask').addEventListener('click', closeSidebar);

  /* ---------------- 仪表盘 ---------------- */
  function statCard(label, value, sub, small) {
    var card = el('div', 'card');
    card.appendChild(el('div', 'card-label', label));
    card.appendChild(el('div', 'card-value' + (small ? ' small' : ''), value));
    if (sub) card.appendChild(el('div', 'card-sub', sub));
    return card;
  }

  var MSG_TYPES = [
    { key: 'text', label: '文本', cls: '' },
    { key: 'image', label: '图片', cls: 'c-image' },
    { key: 'voice', label: '语音', cls: 'c-voice' },
    { key: 'video', label: '视频', cls: 'c-video' }
  ];
  function renderMsgBars(container, byType) {
    container.textContent = '';
    byType = byType || {};
    var max = 0;
    MSG_TYPES.forEach(function (t) { max = Math.max(max, Number(byType[t.key]) || 0); });
    MSG_TYPES.forEach(function (t) {
      var v = Number(byType[t.key]) || 0;
      var row = el('div', 'bar-row');
      row.appendChild(el('span', 'bar-label', t.label));
      var track = el('div', 'bar-track');
      var fill = el('div', 'bar-fill ' + t.cls);
      fill.style.width = (max > 0 ? Math.max(v / max * 100, v > 0 ? 2 : 0) : 0) + '%';
      track.appendChild(fill);
      row.appendChild(track);
      row.appendChild(el('span', 'bar-value', fmtNum(v) + ' 条'));
      container.appendChild(row);
    });
  }

  function loadDashboard() {
    /* 群数量：优先 overview.groups，缺失时取群列表长度；接口失败不拖垮仪表盘 */
    var groupsP = apiGet('/api/admin/groups')
      .then(function (d) { return d.groups || []; })
      .catch(function () { return null; });
    Promise.all([apiGet('/api/admin/overview'), groupsP]).then(function (res) {
      var o = res[0], groups = res[1];
      var up = o.uploads || {};
      var cards = $('overviewCards');
      cards.textContent = '';
      cards.appendChild(statCard('注册用户', fmtNum(o.users), '当前在线 ' + fmtNum(o.online) + ' 人'));
      cards.appendChild(statCard('消息总数', fmtNum(o.messages), '今日新增 ' + fmtNum(o.messagesToday) + ' 条'));
      var groupCount = o.groups != null ? Number(o.groups)
        : (groups ? groups.length : null);
      if (groupCount != null && !isNaN(groupCount)) {
        var disabledCount = groups
          ? groups.filter(function (g) { return g.status === 'disabled'; }).length : 0;
        cards.appendChild(statCard('群聊数量', fmtNum(groupCount),
          disabledCount > 0 ? '其中已禁用 ' + fmtNum(disabledCount) + ' 个' : '当前全部群聊'));
      }
      cards.appendChild(statCard('在线人数', fmtNum(o.online), '当前保持连接的用户'));
      cards.appendChild(statCard('上传文件', fmtNum(up.count) + ' 个', '占用 ' + fmtBytes(up.bytes)));
      cards.appendChild(statCard('数据目录大小', fmtBytes(o.dataDirBytes),
        '数据库 ' + fmtBytes(o.dbBytes)));
      cards.appendChild(statCard('服务器版本', o.version || '—',
        '已运行 ' + fmtUptime(o.uptimeSec) + '（启动于 ' + fmtTime(o.startedAt) + '）', true));
    }).catch(toastErr);
    apiGet('/api/admin/stats/messages').then(function (s) {
      renderMsgBars($('msgTypeBars'), s.byType);
    }).catch(toastErr);
  }

  /* 发布公告（推送在线用户） */
  $('announceBtn').addEventListener('click', function () {
    var text = $('announceText').value.trim();
    if (!text) { toast('请先输入公告内容', true); return; }
    var btn = $('announceBtn');
    btn.disabled = true;
    apiPost('/api/admin/announcement', { text: text }).then(function () {
      $('announceText').value = '';
      toast('公告已发布，已推送给在线用户');
    }).catch(toastErr).then(function () { btn.disabled = false; });
  });

  /* ---------------- 用户管理 ---------------- */
  var usersCache = [];

  function avatarNode(user) {
    var a = el('span', 'avatar');
    var url = user && user.avatar ? String(user.avatar) : '';
    if (/^\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(url) || /^data:image\//.test(url)) {
      var img = el('img');
      img.src = url;
      img.alt = '';
      img.loading = 'lazy';
      a.appendChild(img);
    } else {
      var name = (user && (user.nickname || user.username)) || '?';
      a.textContent = String(name).charAt(0).toUpperCase();
    }
    return a;
  }

  function roleTag(role) {
    if (role === 'admin') return el('span', 'tag tag-admin', '管理员');
    if (role === 'user' || !role) return el('span', 'tag tag-user', '普通用户');
    return el('span', 'tag tag-user', role);
  }
  function statusTag(status) {
    if (status === 'disabled') return el('span', 'tag tag-disabled', '已禁用');
    if (status === 'active' || !status) return el('span', 'tag tag-active', '正常');
    return el('span', 'tag tag-user', status);
  }

  function actionBtn(label, action, id, danger, disabled, title) {
    var b = el('button', 'link-btn' + (danger ? ' danger' : ''), label);
    b.type = 'button';
    b.setAttribute('data-action', action);
    b.setAttribute('data-id', String(id));
    if (disabled) b.disabled = true;
    if (title) b.title = title;
    return b;
  }

  function renderUsers(users) {
    usersCache = users;
    var tbody = $('userTbody');
    tbody.textContent = '';
    $('userCount').textContent = '共 ' + users.length + ' 人';
    $('userEmpty').hidden = users.length > 0;
    users.forEach(function (u) {
      var tr = el('tr');
      var isSelf = me && Number(u.id) === Number(me.id);

      var tdUser = el('td');
      var cell = el('div', 'user-cell');
      cell.appendChild(avatarNode(u));
      var nameBox = el('div');
      nameBox.appendChild(el('div', 'user-name',
        (u.nickname || u.username || '') + (isSelf ? '（我）' : '')));
      if (u.signature) nameBox.appendChild(el('div', 'user-sig', u.signature));
      cell.appendChild(nameBox);
      tdUser.appendChild(cell);
      tr.appendChild(tdUser);

      tr.appendChild(el('td', 'mono', u.username || ''));
      var tdRole = el('td'); tdRole.appendChild(roleTag(u.role)); tr.appendChild(tdRole);
      var tdStatus = el('td'); tdStatus.appendChild(statusTag(u.status)); tr.appendChild(tdStatus);

      var tdOnline = el('td');
      tdOnline.appendChild(el('span', 'dot ' + (u.online ? 'dot-on' : 'dot-off')));
      tdOnline.appendChild(document.createTextNode(u.online ? '在线' : '离线'));
      tr.appendChild(tdOnline);

      tr.appendChild(el('td', null, fmtTime(u.createdAt)));
      tr.appendChild(el('td', null, u.online ? '现在' : fmtTime(u.lastSeen)));

      var tdAct = el('td', 'td-actions');
      var disabled = u.status === 'disabled';
      tdAct.appendChild(actionBtn(disabled ? '启用' : '禁用', 'toggle-status', u.id,
        false, isSelf, isSelf ? '不能禁用自己' : ''));
      tdAct.appendChild(actionBtn('重置密码', 'reset-password', u.id));
      tdAct.appendChild(actionBtn(u.role === 'admin' ? '取消管理员' : '设为管理员',
        'toggle-role', u.id, false, isSelf, isSelf ? '不能修改自己的角色' : ''));
      tdAct.appendChild(actionBtn('强制下线', 'force-logout', u.id));
      tdAct.appendChild(actionBtn('删除', 'delete', u.id, true,
        isSelf, isSelf ? '不能删除自己' : ''));
      tr.appendChild(tdAct);

      tbody.appendChild(tr);
    });
  }

  function loadUsers() {
    var q = $('userSearch').value.trim();
    var path = '/api/admin/users' + (q ? '?q=' + encodeURIComponent(q) : '');
    return apiGet(path).then(function (data) {
      renderUsers(data.users || []);
    }).catch(toastErr);
  }
  $('userSearchBtn').addEventListener('click', loadUsers);
  var searchTimer = null;
  $('userSearch').addEventListener('input', function () {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadUsers, 350);
  });
  $('userSearch').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); loadUsers(); }
  });

  function findUser(id) {
    for (var i = 0; i < usersCache.length; i++) {
      if (Number(usersCache[i].id) === Number(id)) return usersCache[i];
    }
    return null;
  }
  function displayName(u) {
    return u ? ((u.nickname || u.username) + '（' + u.username + '）') : '';
  }

  /* 创建用户 */
  $('createUserBtn').addEventListener('click', function () {
    var username = textInput('text', '登录用户名（字母/数字/下划线）', 'off');
    var nickname = textInput('text', '昵称（留空则同用户名）', 'off');
    var password = textInput('password', '初始密码', 'new-password');
    var role = el('select', 'input');
    [['user', '普通用户'], ['admin', '管理员']].forEach(function (pair) {
      var opt = el('option', null, pair[1]);
      opt.value = pair[0];
      role.appendChild(opt);
    });
    var body = el('div');
    body.appendChild(formField('用户名', username));
    body.appendChild(formField('昵称', nickname));
    body.appendChild(formField('初始密码', password));
    body.appendChild(formField('角色', role));
    var submit = modalBtn('创建', 'btn-primary', function () {
      if (!username.value.trim()) { toast('请填写用户名', true); username.focus(); return; }
      if (!password.value) { toast('请填写初始密码', true); password.focus(); return; }
      submit.disabled = true;
      apiPost('/api/admin/users', {
        username: username.value.trim(),
        nickname: nickname.value.trim() || username.value.trim(),
        password: password.value,
        role: role.value
      }).then(function () {
        closeModal();
        toast('用户「' + username.value.trim() + '」创建成功');
        loadUsers();
      }).catch(function (err) {
        toastErr(err);
        submit.disabled = false;
      });
    });
    openModal('创建用户', body, [
      modalBtn('取消', 'btn-ghost', closeModal), submit
    ]);
  });

  /* 行操作 */
  $('userTbody').addEventListener('click', function (e) {
    var btn = e.target.closest('[data-action]');
    if (!btn || btn.disabled) return;
    var id = btn.getAttribute('data-id');
    var user = findUser(id);
    var action = btn.getAttribute('data-action');
    if (!user) { loadUsers(); return; }

    if (action === 'toggle-status') {
      var toDisable = user.status !== 'disabled';
      var doIt = function () {
        apiPatch('/api/admin/users/' + id, { status: toDisable ? 'disabled' : 'active' })
          .then(function () {
            toast(toDisable ? '已禁用「' + displayName(user) + '」'
                            : '已启用「' + displayName(user) + '」');
            loadUsers();
          }).catch(toastErr);
      };
      if (toDisable) {
        confirmModal('禁用用户',
          '确定禁用「' + displayName(user) + '」吗？\n禁用后该用户将无法登录，已登录的会话也会被下线。',
          '禁用', true).then(function (ok) { if (ok) doIt(); });
      } else doIt();

    } else if (action === 'toggle-role') {
      var toAdmin = user.role !== 'admin';
      confirmModal(toAdmin ? '设为管理员' : '取消管理员',
        toAdmin
          ? '确定把「' + displayName(user) + '」设为管理员吗？\n管理员可以进入本面板，管理用户、设置与备份。'
          : '确定取消「' + displayName(user) + '」的管理员权限吗？\n取消后其将无法再进入管理面板。',
        toAdmin ? '设为管理员' : '取消管理员', !toAdmin).then(function (ok) {
        if (!ok) return;
        apiPatch('/api/admin/users/' + id, { role: toAdmin ? 'admin' : 'user' })
          .then(function () { toast('角色已更新'); loadUsers(); })
          .catch(toastErr);
      });

    } else if (action === 'reset-password') {
      var pwd = textInput('password', '输入新密码', 'new-password');
      var pwd2 = textInput('password', '再次输入新密码', 'new-password');
      var body = el('div');
      body.appendChild(el('p', 'hint', '为「' + displayName(user) + '」设置新密码，重置后其现有会话将被下线，需用新密码重新登录。'));
      body.appendChild(formField('新密码', pwd));
      body.appendChild(formField('确认新密码', pwd2));
      var submit = modalBtn('重置密码', 'btn-primary', function () {
        if (!pwd.value) { toast('请填写新密码', true); pwd.focus(); return; }
        if (pwd.value !== pwd2.value) { toast('两次输入的密码不一致', true); pwd2.focus(); return; }
        submit.disabled = true;
        apiPost('/api/admin/users/' + id + '/reset-password', { password: pwd.value })
          .then(function () {
            closeModal();
            toast('「' + displayName(user) + '」的密码已重置');
            loadUsers();
          }).catch(function (err) { toastErr(err); submit.disabled = false; });
      });
      openModal('重置密码', body, [modalBtn('取消', 'btn-ghost', closeModal), submit]);

    } else if (action === 'force-logout') {
      confirmModal('强制下线',
        '确定强制下线「' + displayName(user) + '」吗？\n其所有设备的登录会话将立即失效，需要重新登录。',
        '强制下线', false).then(function (ok) {
        if (!ok) return;
        apiPost('/api/admin/users/' + id + '/force-logout')
          .then(function () { toast('已强制下线「' + displayName(user) + '」'); loadUsers(); })
          .catch(toastErr);
      });

    } else if (action === 'delete') {
      confirmModal('删除用户',
        '确定永久删除用户「' + displayName(user) + '」吗？\n\n' +
        '此操作不可恢复：将级联删除该用户的全部聊天记录、好友关系、上传文件与登录会话。',
        '永久删除', true).then(function (ok) {
        if (!ok) return;
        apiDelete('/api/admin/users/' + id)
          .then(function () { toast('用户「' + displayName(user) + '」已删除'); loadUsers(); })
          .catch(toastErr);
      });
    }
  });

  /* ---------------- 群管理 ----------------
   * 只展示统计（成员数 / 消息数），不查看群聊正文。 */
  var groupsCache = [];

  function renderGroups(groups) {
    groupsCache = groups;
    var tbody = $('groupTbody');
    tbody.textContent = '';
    $('groupCount').textContent = '共 ' + groups.length + ' 个';
    $('groupEmpty').hidden = groups.length > 0;
    groups.forEach(function (g) {
      var tr = el('tr');
      var tdName = el('td', 'group-name', g.name || '（未命名群）');
      tdName.title = g.name || '';
      tr.appendChild(tdName);
      tr.appendChild(el('td', null, g.ownerName || '—'));
      tr.appendChild(el('td', null, fmtNum(g.memberCount)));
      tr.appendChild(el('td', null, fmtNum(g.messageCount)));
      var tdStatus = el('td'); tdStatus.appendChild(statusTag(g.status)); tr.appendChild(tdStatus);
      tr.appendChild(el('td', null, fmtTime(g.createdAt)));

      var tdAct = el('td', 'td-actions');
      var disabled = g.status === 'disabled';
      tdAct.appendChild(actionBtn(disabled ? '启用' : '禁用', 'group-toggle', g.id));
      tdAct.appendChild(actionBtn('解散', 'group-dissolve', g.id, true));
      tr.appendChild(tdAct);

      tbody.appendChild(tr);
    });
  }

  function loadGroups() {
    return apiGet('/api/admin/groups').then(function (data) {
      renderGroups(data.groups || []);
    }).catch(toastErr);
  }

  function findGroup(id) {
    for (var i = 0; i < groupsCache.length; i++) {
      if (String(groupsCache[i].id) === String(id)) return groupsCache[i];
    }
    return null;
  }

  $('groupTbody').addEventListener('click', function (e) {
    var btn = e.target.closest('[data-action]');
    if (!btn || btn.disabled) return;
    var id = btn.getAttribute('data-id');
    var group = findGroup(id);
    var action = btn.getAttribute('data-action');
    if (!group) { loadGroups(); return; }
    var gname = group.name || '（未命名群）';

    if (action === 'group-toggle') {
      var toDisable = group.status !== 'disabled';
      var doIt = function () {
        apiPatch('/api/admin/groups/' + encodeURIComponent(id),
          { status: toDisable ? 'disabled' : 'active' })
          .then(function () {
            toast(toDisable ? '已禁用群「' + gname + '」' : '已启用群「' + gname + '」');
            loadGroups();
          }).catch(toastErr);
      };
      if (toDisable) {
        confirmModal('禁用群聊',
          '确定禁用群「' + gname + '」吗？\n禁用后成员将无法在该群发送消息，直到重新启用。',
          '禁用', true).then(function (ok) { if (ok) doIt(); });
      } else doIt();

    } else if (action === 'group-dissolve') {
      confirmModal('解散群聊',
        '确定解散群「' + gname + '」（' + fmtNum(group.memberCount) + ' 名成员）吗？\n\n' +
        '解散后成员将无法再进入该群，此操作不可恢复。',
        '解散群聊', true).then(function (ok) {
        if (!ok) return;
        apiDelete('/api/admin/groups/' + encodeURIComponent(id))
          .then(function () { toast('群「' + gname + '」已解散'); loadGroups(); })
          .catch(toastErr);
      });
    }
  });

  /* ---------------- 邀请加入（链接 + 二维码） ---------------- */
  function copyText(text, okMsg, fallbackInput) {
    if (!text) { toast('暂无可复制的内容，请先刷新', true); return; }
    function fallback() {
      if (fallbackInput) fallbackInput.select();
      try { document.execCommand('copy'); toast(okMsg); }
      catch (e) { toast('复制失败，请选中后手动复制', true); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast(okMsg); }, fallback);
    } else fallback();
  }

  /** 带时间戳刷新二维码图与下载链接，防浏览器缓存旧码 */
  function refreshJoinQr() {
    var src = '/api/admin/join-qr.svg?t=' + Date.now();
    $('joinQrError').hidden = true;
    $('joinQrImg').src = src;
    $('downloadQrBtn').href = src;
  }
  $('joinQrImg').addEventListener('error', function () {
    $('joinQrError').hidden = false;
  });
  $('joinQrImg').addEventListener('load', function () {
    $('joinQrError').hidden = true;
  });

  function loadJoin(silent) {
    return apiGet('/api/admin/join-info').then(function (info) {
      $('joinUrl').value = info.url || '';
      $('joinUri').value = info.uri || '';
      var meta = [];
      if (info.serverAddress) meta.push(info.serverAddress);
      if (info.inviteCode) meta.push('邀请码 ' + info.inviteCode);
      $('joinMeta').textContent = meta.length ? meta.join('　·　') : '—';
      refreshJoinQr();
    }).catch(function (err) {
      if (!silent) toastErr(err);
      $('joinQrError').hidden = false;
    });
  }

  $('copyJoinUrlBtn').addEventListener('click', function () {
    copyText($('joinUrl').value, '加入链接已复制', $('joinUrl'));
  });
  $('copyJoinUriBtn').addEventListener('click', function () {
    copyText($('joinUri').value, '加入 URI 已复制', $('joinUri'));
  });

  /* ---------------- 服务器设置 ---------------- */
  function applyTheme(color) {
    if (/^#[0-9a-fA-F]{6}$/.test(color || '')) {
      document.documentElement.style.setProperty('--accent', color);
      $('themePreview').style.background = color;
    }
  }
  function syncColor(fromText) {
    var picker = $('setThemeColor'), text = $('setThemeColorText');
    if (fromText) {
      var v = text.value.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(v)) { picker.value = v; applyTheme(v); }
    } else {
      text.value = picker.value;
      applyTheme(picker.value);
    }
  }
  $('setThemeColor').addEventListener('input', function () { syncColor(false); });
  $('setThemeColorText').addEventListener('input', function () { syncColor(true); });

  function loadSettings(silent) {
    return apiGet('/api/admin/settings').then(function (s) {
      $('setServerName').value = s.serverName || '';
      if (s.serverName) $('brandName').textContent = s.serverName;
      var color = /^#[0-9a-fA-F]{6}$/.test(s.themeColor || '') ? s.themeColor : '#07c160';
      $('setThemeColor').value = color;
      $('setThemeColorText').value = color;
      applyTheme(color);
      $('setAnnouncement').value = s.announcement || '';
      var mode = s.registrationMode || 'open';
      var radios = document.querySelectorAll('input[name="registrationMode"]');
      var matched = false;
      radios.forEach(function (r) {
        r.checked = r.value === mode;
        if (r.checked) matched = true;
      });
      if (!matched) {
        /* 服务端返回未知枚举时补一个选项，避免保存时被静默改掉 */
        var group = $('regModeGroup');
        var label = el('label', 'radio-item');
        var radio = el('input');
        radio.type = 'radio';
        radio.name = 'registrationMode';
        radio.value = mode;
        radio.checked = true;
        label.appendChild(radio);
        label.appendChild(document.createTextNode(' ' + mode));
        label.appendChild(el('span', 'radio-desc', '服务端当前模式'));
        group.appendChild(label);
      }
      $('inviteCode').value = s.inviteCode || '';
      $('setMaxUploadMB').value = s.maxUploadMB != null ? s.maxUploadMB : '';
    }).catch(function (err) { if (!silent) toastErr(err); });
  }

  $('settingsForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var modeEl = document.querySelector('input[name="registrationMode"]:checked');
    var maxMB = parseInt($('setMaxUploadMB').value, 10);
    var color = $('setThemeColorText').value.trim();
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
      toast('主题色格式不正确，应为 #RRGGBB', true);
      return;
    }
    if (isNaN(maxMB) || maxMB < 1) {
      toast('单文件上传上限至少为 1 MB', true);
      return;
    }
    var btn = $('saveSettingsBtn');
    btn.disabled = true;
    apiPut('/api/admin/settings', {
      serverName: $('setServerName').value.trim(),
      themeColor: color,
      announcement: $('setAnnouncement').value.trim(),
      registrationMode: modeEl ? modeEl.value : 'open',
      maxUploadMB: maxMB
    }).then(function () {
      toast('设置已保存');
      if ($('setServerName').value.trim()) {
        $('brandName').textContent = $('setServerName').value.trim();
      }
      loadSettings(true);
    }).catch(toastErr).then(function () { btn.disabled = false; });
  });

  $('copyInviteBtn').addEventListener('click', function () {
    var code = $('inviteCode').value;
    if (!code) { toast('暂无邀请码，请先重置生成', true); return; }
    function fallback() {
      $('inviteCode').select();
      try { document.execCommand('copy'); toast('邀请码已复制'); }
      catch (e) { toast('复制失败，请长按/选中手动复制', true); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).then(function () {
        toast('邀请码已复制');
      }, fallback);
    } else fallback();
  });

  $('resetInviteBtn').addEventListener('click', function () {
    confirmModal('重置邀请码',
      '确定重置邀请码吗？\n重置后旧邀请码立即失效，已发出但未使用的邀请将无法注册，' +
      '「邀请加入」页的旧二维码与旧链接也随之失效，需重新下载新二维码。',
      '重置', true).then(function (ok) {
      if (!ok) return;
      apiPost('/api/admin/settings/invite-code/reset').then(function (data) {
        $('inviteCode').value = data.inviteCode || '';
        toast('邀请码已重置，二维码已刷新');
        loadJoin(true); // 同步刷新加入链接 / URI / 二维码
      }).catch(toastErr);
    });
  });

  /* ---------------- 消息与备份 ---------------- */
  function loadBackupPage() {
    apiGet('/api/admin/stats/messages').then(function (s) {
      var cards = $('backupStatCards');
      cards.textContent = '';
      cards.appendChild(statCard('消息总数', fmtNum(s.total)));
      cards.appendChild(statCard('今日消息', fmtNum(s.today)));
      renderMsgBars($('backupMsgBars'), s.byType);
    }).catch(toastErr);
    loadBackups();
  }

  function loadBackups() {
    return apiGet('/api/admin/backups').then(function (data) {
      var backups = data.backups || [];
      var tbody = $('backupTbody');
      tbody.textContent = '';
      $('backupEmpty').hidden = backups.length > 0;
      backups.forEach(function (b) {
        var tr = el('tr');
        tr.appendChild(el('td', 'mono', b.name || ''));
        tr.appendChild(el('td', null, fmtTime(b.createdAt)));
        tr.appendChild(el('td', null, fmtBytes(b.size)));
        var tdAct = el('td', 'td-actions');
        var dl = el('a', 'link-btn', '下载');
        dl.href = '/api/admin/backups/' + encodeURIComponent(b.name) + '/download';
        dl.setAttribute('download', b.name || '');
        tdAct.appendChild(dl);
        tdAct.appendChild(actionBtn('恢复', 'restore', b.name));
        tdAct.appendChild(actionBtn('删除', 'delete-backup', b.name, true));
        tr.appendChild(tdAct);
        tbody.appendChild(tr);
      });
    }).catch(toastErr);
  }

  $('createBackupBtn').addEventListener('click', function () {
    var btn = $('createBackupBtn');
    btn.disabled = true;
    btn.textContent = '备份中…';
    apiPost('/api/admin/backups').then(function () {
      toast('备份创建成功');
      loadBackups();
    }).catch(toastErr).then(function () {
      btn.disabled = false;
      btn.textContent = '＋ 创建备份';
    });
  });

  $('backupTbody').addEventListener('click', function (e) {
    var btn = e.target.closest('[data-action]');
    if (!btn || btn.disabled) return;
    var name = btn.getAttribute('data-id');
    var action = btn.getAttribute('data-action');
    if (action === 'delete-backup') {
      confirmModal('删除备份',
        '确定删除备份「' + name + '」吗？\n删除后将无法用该备份恢复数据。',
        '删除', true).then(function (ok) {
        if (!ok) return;
        apiDelete('/api/admin/backups/' + encodeURIComponent(name))
          .then(function () { toast('备份已删除'); loadBackups(); })
          .catch(toastErr);
      });
    } else if (action === 'restore') {
      confirmModal('恢复备份',
        '确定用备份「' + name + '」恢复数据吗？\n\n' +
        '恢复将覆盖当前全部数据（用户、消息、设置）。恢复前系统会先自动为当前数据创建一份快照备份，' +
        '如恢复结果不对，可再用该快照回滚。恢复期间用户可能短暂断线。',
        '确认恢复', true).then(function (ok) {
        if (!ok) return;
        btn.disabled = true;
        apiPost('/api/admin/backups/' + encodeURIComponent(name) + '/restore')
          .then(function () {
            toast('恢复完成，数据已回滚到该备份');
            loadBackups();
          }).catch(toastErr).then(function () { btn.disabled = false; });
      });
    }
  });

  /* ---------------- 审计日志 ---------------- */
  function loadAudit() {
    apiGet('/api/admin/audit?limit=100').then(function (data) {
      var logs = data.logs || [];
      var tbody = $('auditTbody');
      tbody.textContent = '';
      $('auditEmpty').hidden = logs.length > 0;
      logs.forEach(function (log) {
        var tr = el('tr');
        tr.appendChild(el('td', null, fmtTime(log.createdAt)));
        tr.appendChild(el('td', null, log.adminName || ('#' + (log.adminId != null ? log.adminId : '—'))));
        tr.appendChild(el('td', null, log.action || ''));
        tr.appendChild(el('td', 'detail-cell', log.detail || ''));
        tbody.appendChild(tr);
      });
    }).catch(toastErr);
  }
})();
