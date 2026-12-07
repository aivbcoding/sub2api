// Homepage login/registration dialogs, including the same-origin invitation guide.
export const HOME_AUTH_CSS = `
  html:has(.home-auth[open]) { overflow: hidden; }
  .home-auth { width: min(460px, calc(100% - 28px)); max-height: calc(100vh - 28px); max-height: calc(100dvh - 28px); margin: auto; padding: 0; border: 1px solid var(--line); border-radius: 19px; background: var(--white); color: var(--ink); box-shadow: 0 24px 88px #0c28354d; overflow: auto; overscroll-behavior: contain; }
  .home-auth:not([open]) { display: none; }
  .home-auth::backdrop { background: #10243b70; }
  .home-auth-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 16px 26px; border-bottom: 1px solid var(--line); background: var(--white); position: sticky; top: 0; z-index: 1; }
  .home-auth-brand { color: var(--teal); font-size: 15px; font-weight: 750; }
  .home-auth-close { display: grid; place-items: center; width: 36px; height: 36px; border: 0; border-radius: 9px; color: var(--muted); background: #f0f6f5; }
  .home-auth-close:hover { background: var(--mint); color: var(--strong); }
  .home-auth-body { padding: 22px 26px 26px; }
  .home-auth-body h2 { font-size: 25px; line-height: 1.25; font-weight: 750; }
  .home-auth-desc { margin: 5px 0 17px; color: var(--muted); font-size: 13px; }
  .home-auth-feedback { margin: 0 0 14px; padding: 8px 11px; border-radius: 9px; background: var(--mint); color: var(--strong); font-size: 13px; overflow-wrap: anywhere; scroll-margin-top: 76px; }
  .home-auth-feedback[data-kind="error"] { background: #fff0ef; color: #962525; }
  .home-auth-fields { display: grid; gap: 12px; min-width: 0; margin: 0; padding: 0; border: 0; }
  .home-auth-field { display: grid; gap: 5px; min-width: 0; }
  .home-auth-field label { font-size: 13px; font-weight: 650; }
  .home-auth-field label span { margin-left: 4px; color: var(--muted); font-weight: 400; }
  .home-auth-field input { width: 100%; min-width: 0; min-height: 42px; padding: 8px 10px; border: 1px solid #cddbdc; border-radius: 9px; color: var(--ink); background: #fcfefe; font: inherit; font-size: 16px; }
  .home-auth-field input:focus-visible { outline: 2px solid var(--teal); outline-offset: 1px; }
  .home-auth-inline { display: flex; align-items: stretch; gap: 7px; min-width: 0; }
  .home-auth-inline input { flex: 1 1 0; }
  .home-auth-aux { flex: 0 0 auto; padding: 0 9px; border: 1px solid var(--line); border-radius: 8px; background: #f0f8f5; color: var(--strong); font-size: 12px; white-space: nowrap; }
  .home-auth-submit { margin-top: 3px; width: 100%; }
  .home-auth button:disabled { opacity: .58; cursor: not-allowed; }
  .home-auth-switch { margin-top: 15px; text-align: center; color: var(--muted); font-size: 13px; }
  .home-auth-switch button, .home-auth-retry { border: 0; background: transparent; color: var(--teal); font-weight: 650; padding: 4px 5px; }
  .home-auth-switch button:hover, .home-auth-retry:hover { text-decoration: underline; }
  .home-auth-retry { display: block; margin: 0 0 8px; font-size: 13px; }
  .home-invite-guide { text-align: center; width: min(370px, calc(100% - 28px)); }
  .home-invite-guide img { display: block; width: min(210px, 100%); height: auto; margin: 16px auto; border: 1px solid var(--line); border-radius: 12px; }
  .home-invite-guide strong { color: var(--strong); }
  .home-invite-guide .btn { margin-top: 14px; width: 100%; }
  .home-invite-guide p { margin-top: 8px; color: var(--muted); font-size: 13px; }
  @media (max-width: 480px) { .home-auth-head { padding: 10px 18px; } .home-auth-body { padding: 17px 18px 19px; } }
`;

export const HOME_AUTH_HTML = `
<dialog class="home-auth" id="home-auth" data-login-target="__HOME_LOGIN_TARGET__" aria-labelledby="home-auth-title" aria-describedby="home-auth-desc">
  <div class="home-auth-head">
    <span class="home-auth-brand">sub2api</span>
    <button class="home-auth-close" id="home-auth-close" type="button" aria-label="关闭窗口"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button>
  </div>
  <div class="home-auth-body">
    <h2 id="home-auth-title">登录</h2>
    <p class="home-auth-desc" id="home-auth-desc">登录后进入 sub2api 控制台。</p>
    <p class="home-auth-feedback" id="home-auth-feedback" role="status" hidden></p>
    <button class="home-auth-retry" id="home-auth-retry" type="button" hidden>重新加载</button>
    <form id="home-login-form" method="post" novalidate>
      <fieldset class="home-auth-fields">
        <div class="home-auth-field"><label for="home-login-account">账号</label><input id="home-login-account" name="username" autocomplete="username" placeholder="用户名或邮箱" required></div>
        <div class="home-auth-field"><label for="home-login-password">密码</label><div class="home-auth-inline"><input id="home-login-password" name="password" type="password" autocomplete="current-password" placeholder="请输入密码" required><button class="home-auth-aux" type="button" data-auth-password="home-login-password" aria-label="显示或隐藏登录密码" aria-controls="home-login-password" aria-pressed="false">显示</button></div></div>
        <button class="btn btn--primary home-auth-submit" id="home-login-submit" type="submit">登录</button>
      </fieldset>
      <p class="home-auth-switch" id="home-register-switch" hidden>还没有账号？<button type="button" data-auth-switch="register">立即注册</button></p>
    </form>
    <form id="home-register-form" method="post" novalidate hidden>
      <fieldset class="home-auth-fields" id="home-register-fields" disabled>
        <div class="home-auth-field"><label for="home-register-email">邮箱</label><input id="home-register-email" name="email" type="email" maxlength="190" autocomplete="email" placeholder="请输入邮箱" required></div>
        <div class="home-auth-field"><label for="home-register-name">用户名<span>（可选）</span></label><input id="home-register-name" name="username" maxlength="64" autocomplete="username" placeholder="不填则使用邮箱"></div>
        <div class="home-auth-field"><label for="home-register-password">密码</label><div class="home-auth-inline"><input id="home-register-password" name="password" type="password" autocomplete="new-password" required><button class="home-auth-aux" type="button" data-auth-password="home-register-password" aria-label="显示或隐藏注册密码" aria-controls="home-register-password" aria-pressed="false">显示</button></div></div>
        <div class="home-auth-field"><label for="home-register-confirm">确认密码</label><div class="home-auth-inline"><input id="home-register-confirm" name="password_confirmation" type="password" autocomplete="new-password" placeholder="请再输入一次密码" required><button class="home-auth-aux" type="button" data-auth-password="home-register-confirm" aria-label="显示或隐藏确认密码" aria-controls="home-register-confirm" aria-pressed="false">显示</button></div></div>
        <div class="home-auth-field">
          <label for="home-register-invite">邀请码</label>
          <div class="home-auth-inline">
            <input id="home-register-invite" name="invite_code" maxlength="36" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="请输入邀请码（区分大小写）" required>
            <button class="home-auth-aux" id="home-open-invite-guide" type="button" aria-haspopup="dialog">获取邀请码</button>
          </div>
        </div>
        <button class="btn btn--primary home-auth-submit" id="home-register-submit" type="submit" disabled>申请注册</button>
      </fieldset>
      <p class="home-auth-switch">已有账号？<button type="button" data-auth-switch="login">立即登录</button></p>
    </form>
  </div>
</dialog>
<dialog class="home-auth home-invite-guide" id="home-invite-guide" aria-labelledby="home-invite-title">
  <div class="home-auth-body">
    <h2 id="home-invite-title">微信公众号领邀请码</h2>
    <p>微信扫一扫，或长按识别，关注<strong>「码小哥视界」</strong>。</p>
    <img id="home-invite-qr" width="258" height="258" alt="码小哥视界微信公众号关注二维码" decoding="async">
    <p>在公众号私信发送 <strong>邀请码</strong>，收到后回到这里填写。</p>
    <p>每个邀请码仅能使用一次；注册成功后绑定当前 IP 与填写的邮箱。六位邀请码区分大小写。</p>
    <p id="home-invite-status" role="status" hidden>自动发码暂未接通，也可联系管理员领取。</p>
    <button class="btn btn--primary" id="home-invite-done" type="button">返回填写邀请码</button>
  </div>
</dialog>
`;

export const HOME_AUTH_JS = String.raw`
  (function bindHomeAuth() {
    const dialog = byId('home-auth');
    const login = byId('home-login-form');
    const register = byId('home-register-form');
    const account = byId('home-login-account');
    const loginPass = byId('home-login-password');
    const email = byId('home-register-email');
    const name = byId('home-register-name');
    const password = byId('home-register-password');
    const confirm = byId('home-register-confirm');
    const invite = byId('home-register-invite');
    const inviteGuide = byId('home-invite-guide');
    const inviteHelp = byId('home-open-invite-guide');
    const fields = byId('home-register-fields');
    const registerSubmit = byId('home-register-submit');
    const loginSubmit = byId('home-login-submit');
    const close = byId('home-auth-close');
    const feedback = byId('home-auth-feedback');
    const retry = byId('home-auth-retry');
    const switchButtons = dialog.querySelectorAll('[data-auth-switch]');
    const passwordButtons = dialog.querySelectorAll('[data-auth-password]');
    const requestedTarget = dialog.dataset.loginTarget || '';
    let loginTarget = /^\/(?:[a-z0-9_-]+)?$/.test(requestedTarget) ? requestedTarget : '';
    let autoLogin = !!loginTarget;
    let mode = 'login', opener = null, revision = 0, busy = '';
    let config = null, configRequest = null, activeConfig = null, backdropDown = false;

    function message(text, kind) {
      feedback.textContent = text;
      feedback.dataset.kind = kind || 'info';
      feedback.hidden = !text;
      if (text && kind === 'error' && dialog.open) feedback.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }

    function loadConfig() {
      if (!configRequest) {
        configRequest = readPublic('/api/admin/register').then((data) => {
          if (typeof data?.enabled !== 'boolean') {
            throw new Error('Invalid registration settings');
          }
          config = data;
          return data;
        }).catch(() => { config = null; return null; }).then((data) => {
          const enabled = data?.enabled === true;
          const note = !data ? '暂无法读取注册设置' : !enabled ? '自助注册暂未开放' :
            data.auto_approve === false ? '注册开放 · 提交后需审核' : '自助注册开放';
          byId('registration-note').textContent = note;
          byId('register-link').hidden = !enabled;
          byId('home-register-switch').hidden = !enabled;
          return data;
        }).finally(() => { configRequest = null; });
      }
      return configRequest;
    }

    function syncControls() {
      const waiting = !!busy;
      loginSubmit.disabled = waiting;
      loginSubmit.textContent = busy === 'login' ? '登录中…' : '登录';
      fields.disabled = !activeConfig;
      registerSubmit.disabled = waiting || !activeConfig;
      registerSubmit.textContent = busy === 'register' ? '提交中…' : '申请注册';
      switchButtons.forEach((button) => { button.disabled = waiting; });
      close.disabled = waiting;
      dialog.setAttribute('aria-busy', String(waiting));
    }

    function clearPrivateFields() {
      [loginPass, password, confirm, invite].forEach((input) => { input.value = ''; });
      passwordButtons.forEach((button) => {
        byId(button.dataset.authPassword).type = 'password';
        button.setAttribute('aria-pressed', 'false');
        button.textContent = '显示';
      });
    }

    async function prepareRegistration(view) {
      const isCurrent = () => dialog.open && mode === 'register' && revision === view;
      const data = await loadConfig();
      if (!isCurrent()) return;
      if (!data?.enabled) {
        message(data ? '自助注册暂未开放，请联系管理员。' : '暂无法读取注册设置，请重试。', 'error');
        retry.hidden = !!data;
        return;
      }
      activeConfig = data;
      const minLength = Number.isInteger(data.min_password_length) && data.min_password_length > 0 ? data.min_password_length : 8;
      password.minLength = minLength;
      password.placeholder = '至少 ' + minLength + ' 位';
      byId('home-auth-desc').textContent = data.auto_approve === false ? '提交后需要管理员审核。' : '注册后可登录控制台。';
      message('');
      syncControls();
      if (document.activeElement === close || document.activeElement === retry) email.focus({ preventScroll: true });
    }

    function updateRegistration() {
      const view = ++revision;
      activeConfig = null;
      retry.hidden = true;
      message('正在读取注册设置…');
      syncControls();
      void prepareRegistration(view);
    }

    function showMode(next, notice, focusPassword) {
      revision++;
      mode = next;
      activeConfig = null;
      clearPrivateFields();
      retry.hidden = true;
      login.hidden = next !== 'login';
      register.hidden = next !== 'register';
      byId('home-auth-title').textContent = next === 'login' ? '登录' : '申请注册';
      byId('home-auth-desc').textContent = next === 'login' ? '登录后进入 sub2api 控制台。' : '填写邮箱、密码和邀请码，申请注册。';
      if (!dialog.open) dialog.showModal();
      dialog.scrollTop = 0;
      if (next === 'register') {
        close.focus({ preventScroll: true });
        updateRegistration();
      } else {
        message(notice || '');
        syncControls();
        (focusPassword ? loginPass : account).focus({ preventScroll: true });
        if (!config) void loadConfig();
      }
    }

    document.querySelectorAll('[data-home-auth]').forEach((link) => link.addEventListener('click', (event) => {
      if (typeof dialog.showModal !== 'function' || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (busy) return;
      if (!dialog.open) opener = link;
      showMode(link.dataset.homeAuth);
    }));
    // 首页「控制台 / 进入控制台」: 已登录正常进; 未登录则原地弹登录窗, 成功后回原目标。
    // 这里只拦截普通左键点击, 保留新标签页/复制链接等浏览器默认行为。
    document.querySelectorAll('[data-home-console]').forEach((link) => link.addEventListener('click', async (event) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const requested = /^\/(?:[a-z0-9_-]+)?$/.test(link.dataset.homeConsole || '') ? link.dataset.homeConsole : '/';
      if (busy) return;
      let signedIn = false;
      try {
        const res = await fetch('/api/admin/me', { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(6000) });
        signedIn = res.ok;
      } catch { signedIn = false; }
      if (signedIn) {
        window.location.assign(requested);
        return;
      }
      loginTarget = requested;
      showMode('login');
    }));
    switchButtons.forEach((button) => button.addEventListener('click', () => { if (!busy) showMode(button.dataset.authSwitch); }));
    passwordButtons.forEach((button) => button.addEventListener('click', () => {
      const input = byId(button.dataset.authPassword);
      const reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      button.setAttribute('aria-pressed', String(reveal));
      button.textContent = reveal ? '隐藏' : '显示';
    }));
    inviteHelp.addEventListener('click', () => {
      if (busy || mode !== 'register' || inviteGuide.open) return;
      byId('home-invite-status').hidden = activeConfig?.wechat_invite_configured === true;
      byId('home-invite-qr').src = '/api/auth/wechat-invite-qr';
      inviteGuide.showModal();
    });
    byId('home-invite-done').addEventListener('click', () => inviteGuide.close());
    inviteGuide.addEventListener('close', () => {
      if (dialog.open && mode === 'register') invite.focus({ preventScroll: true });
    });
    retry.addEventListener('click', () => {
      if (busy || mode !== 'register') return;
      close.focus({ preventScroll: true });
      updateRegistration();
    });
    close.addEventListener('click', () => { if (!busy) dialog.close(); });
    dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
    dialog.addEventListener('pointerdown', (event) => { backdropDown = event.target === dialog; });
    dialog.addEventListener('click', (event) => {
      if (!busy && backdropDown && event.target === dialog) dialog.close();
      backdropDown = false;
    });
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      revision++;
      activeConfig = null;
      backdropDown = false;
      if (inviteGuide.open) inviteGuide.close();
      clearPrivateFields();
      account.value = '';
      email.value = '';
      name.value = '';
      message('');
      syncControls();
      const target = opener && !opener.hidden ? opener : document.querySelector('.head-login');
      opener = null;
      target?.focus({ preventScroll: true });
    });

    async function postAuth(path, body, fallback) {
      let response;
      try {
        response = await fetch(path, {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
        });
      } catch { throw new Error(fallback + '，请检查网络后重试。'); }
      const data = await response.json().catch(() => null);
      if (!response.ok || data?.ok !== true) {
        throw new Error(response.status < 500 && typeof data?.error?.message === 'string' && data.error.message ? data.error.message : fallback + '，请稍后重试。');
      }
      return data;
    }

    function setBusy(action) { busy = action; syncControls(); }
    function readEmail() {
      const value = email.value.trim();
      if (/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*$/.test(value) && value.length <= 190) return value;
      message('请填写有效的邮箱地址。', 'error');
      email.focus();
      return '';
    }

    login.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!dialog.open || mode !== 'login' || busy) return;
      const username = account.value.trim();
      if (!username || !loginPass.value) {
        message('请输入账号和密码。', 'error');
        (username ? loginPass : account).focus();
        return;
      }
      setBusy('login');
      message('');
      try {
        await postAuth('/api/admin/login', { username, password: loginPass.value }, '登录失败');
        loginPass.value = '';
        dialog.close();
        // 未登录访问控制台或走旧 /login 链接时, 回跳到获准的原菜单; 否则进默认控制台。
        window.location.assign(loginTarget || '/');
      } catch (error) { message(error.message, 'error'); }
      finally { setBusy(''); }
    });

    register.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!dialog.open || mode !== 'register' || busy || !activeConfig || inviteGuide.open) return;
      const address = readEmail();
      if (!address) return;
      if (password.value.length < password.minLength) { message('密码至少 ' + password.minLength + ' 位。', 'error'); password.focus(); return; }
      if (password.value !== confirm.value) { message('两次密码不一致。', 'error'); confirm.focus(); return; }
      const inviteCode = invite.value.trim();
      if (!/^(?=[A-Za-z0-9]*[A-Z])(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[0-9])[A-Za-z0-9]{6}$/.test(inviteCode) && !/^S2A-[0-9A-F]{32}$/i.test(inviteCode)) {
        message('请输入 6 位邀请码（区分大小写）或原有长码。', 'error'); invite.focus(); return;
      }
      const body = { email: address, username: name.value.trim(), password: password.value, invite_code: inviteCode };
      setBusy('register');
      message('');
      let result;
      try { result = await postAuth('/api/admin/register', body, '注册失败'); }
      catch (error) { message(error.message, 'error'); }
      finally { setBusy(''); }
      if (!result) return;
      account.value = address;
      email.value = '';
      name.value = '';
      const notice = typeof result.message === 'string' && result.message ? result.message :
        result.auto_approved === false ? '申请已提交，请等待管理员审核。' : '注册成功，请登录。';
      showMode('login', notice, true);
    });

    void loadConfig();
    // 服务端把未登录的控制台请求 / 旧 /login 链接重定向到这里时带 login=1,
    // 直接弹窗; data-login-target 已由 Worker 白名单过滤, 这里只用于回跳。
    if (autoLogin) showMode('login');
  }());
`;
