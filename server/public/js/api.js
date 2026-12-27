/* TMessage 接口封装 */
(function (global) {
  'use strict';

  async function request(path, options) {
    options = options || {};
    const init = {
      method: options.method || 'GET',
      headers: Object.assign({}, options.headers || {}),
      credentials: 'same-origin',
    };
    if (options.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    let res;
    try {
      res = await fetch('/api' + path, init);
    } catch (e) {
      const err = new Error('网络连接失败，请检查服务器是否在线');
      err.status = 0;
      throw err;
    }
    let data = {};
    try { data = await res.json(); } catch (e) { /* 空响应 */ }
    if (!res.ok) {
      const err = new Error(data.error || '请求失败（' + res.status + '）');
      err.status = res.status;
      // 会话失效（如在其他设备改了密码）：通知应用层统一退回登录页；
      // 登录/注册本身的 401/403 是表单错误，不走这条路。
      if (res.status === 401 && path !== '/login' && path !== '/register' && path !== '/logout') {
        window.dispatchEvent(new CustomEvent('tm:unauthorized'));
      }
      throw err;
    }
    return data;
  }

  /** 原始二进制上传，避免 base64 膨胀 */
  function upload(file, onProgress) {
    return new Promise(function (resolve, reject) {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/upload');
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name || 'file'));
      if (xhr.upload && onProgress) {
        xhr.upload.onprogress = function (e) {
          if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
        };
      }
      xhr.onload = function () {
        let data = {};
        try { data = JSON.parse(xhr.responseText); } catch (e) { /* ignore */ }
        if (xhr.status >= 200 && xhr.status < 300) { resolve(data); return; }
        const err = new Error(data.error || '上传失败（' + xhr.status + '）');
        err.status = xhr.status; // 429 限流等中文提示由服务端给出，前端原样展示
        if (xhr.status === 401) window.dispatchEvent(new CustomEvent('tm:unauthorized'));
        reject(err);
      };
      xhr.onerror = function () { reject(new Error('上传失败，请检查网络')); };
      xhr.send(file);
    });
  }

  global.API = {
    get: function (p) { return request(p); },
    post: function (p, body) { return request(p, { method: 'POST', body: body || {} }); },
    patch: function (p, body) { return request(p, { method: 'PATCH', body: body || {} }); },
    del: function (p) { return request(p, { method: 'DELETE' }); },
    upload: upload,
  };
})(window);
