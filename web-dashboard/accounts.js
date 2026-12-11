(() => {
  const get = id => document.getElementById(id);
  const dialog = get('account-login'), image = get('account-login-frame');
  const status = get('account-login-status'), message = get('account-message');
  let active, attempt, windowId, frameToken, input = Promise.resolve(), frameTimer;
  const verificationKey = 'm4a.session-verification';
  const verifiedFor = 30 * 60 * 1000;
  let checked = {};
  try { checked = JSON.parse(sessionStorage.getItem(verificationKey)) || {}; } catch { /* Storage is optional. */ }
  let verificationTimer;

  async function request(path, data) {
    const response = await fetch(path, data ? {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data),
    } : {});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `Request failed (${response.status})`);
    return result;
  }
  const run = data => request('/api/accounts', data);
  function append(parent, tag, text) {
    const element = document.createElement(tag);
    element.textContent = text;
    parent.append(element);
    return element;
  }
  async function perform(button, fn) {
    button.disabled = true;
    const feedback = button.closest('[data-view="settings"]') ? get('settings-message') : message;
    feedback.textContent = '';
    try { await fn(); } catch (error) { feedback.textContent = error.message; }
    finally { button.disabled = false; }
  }
  function action(parent, label, fn) {
    const button = append(parent, 'button', label);
    button.type = 'button';
    button.className = 'btn ghost sm';
    button.onclick = () => perform(button, fn);
    return button;
  }
  function proxyOptions(select, proxies, selected) {
    select.replaceChildren(new Option('Choose a tested proxy', ''));
    for (const proxy of proxies) {
      const option = new Option(`${proxy.label} · ${proxy.country || 'Unknown country'} · ${proxy.health}`, proxy.id);
      option.disabled = proxy.health !== 'healthy' && proxy.id !== selected;
      select.add(option);
    }
    select.value = selected || '';
  }
  const accounts = get('account-list'), proxies = get('proxy-list');
  const add = get('account-add'), importer = get('proxy-import');
  const addProxy = add.elements.namedItem('proxy');
  let proxyDraft;
  addProxy.onchange = () => { proxyDraft = addProxy.value; };
  const assignments = get('proxy-assignments');
  const storage = get('storage-settings'), defaults = get('proxy-default');
  const storageChoice = storage.elements.namedItem('storage'), defaultChoice = defaults.elements.namedItem('proxy');
  const modes = {auto: 'Automatic', http: 'HTTP only', ui: 'UI only'};
  window.loadAccountDashboard = async () => {
    try {
      const data = await request('/api/accounts');
      storageChoice.value = data.smb ? 'smb' : 'local';
      proxyOptions(defaultChoice, data.proxies, data.defaultProxy);
      defaultChoice.options[0].textContent = 'Manually choose (no default)';
      storage.querySelector('button').disabled = false;
      defaults.querySelector('button').disabled = false;
      assignments.replaceChildren();
      const count = data.accounts.length;
      get('account-count').textContent = `${count} ${count === 1 ? 'connection' : 'connections'}`;
      proxyOptions(addProxy, data.proxies, proxyDraft ?? data.defaultProxy);
      if (addProxy.selectedOptions[0]?.disabled) addProxy.value = '';
      clearTimeout(verificationTimer);
      let nextExpiry = Infinity;
      accounts.replaceChildren();
      proxies.replaceChildren();
      if (!data.accounts.length) append(accounts, 'p', 'No connections yet. Add one to get started.').className = 'sub';
      for (const account of data.accounts) {
        const row = append(accounts, 'div', '');
        row.className = 'connection-row';
        const info = append(row, 'div', '');
        append(info, 'strong', account.alias);
        const meta = append(info, 'div', '');
        meta.className = 'meta';
        const labels = {ready: 'Ready', new: 'Not signed in', needs_login: 'Sign-in required', logging_in: 'Signing in', proxy_error: 'Proxy error'};
        const label = labels[account.state] ?? account.state.replaceAll('_', ' ');
        const tone = account.state === 'ready' ? 'ok' : account.state === 'logging_in' ? 'info' : 'warn';
        append(meta, 'span', label).className = `pill ${tone}`;
        const proxy = data.proxies.find(item => item.id === account.proxyId);
        append(meta, 'span', proxy ? `${proxy.label}${proxy.country ? ` · ${proxy.country}` : ''}` : 'No proxy').className = 'tag';
        const modeTag = account.execMode && append(meta, 'span', modes[account.execMode]);
        if (modeTag) modeTag.className = 'tag';
        const actions = append(row, 'div', '');
        actions.className = 'acts';
        const edit = action(actions, 'Edit mode', () => {
          editor.hidden = !editor.hidden;
          edit.setAttribute('aria-expanded', String(!editor.hidden));
          if (!editor.hidden) editor.querySelector('select')?.focus();
        });
        edit.setAttribute('aria-expanded', 'false');
        const key = `${account.id}:${account.proxyId}`;
        const verifiedUntil = (checked[key] || 0) + verifiedFor;
        const verified = proxy && !['new', 'needs_login', 'logging_in', 'proxy_error'].includes(account.state) && verifiedUntil > Date.now();
        const signIn = action(actions, verified ? 'Verified' : 'Sign in', () => start(account.id, account.proxyId));
        signIn.disabled = !proxy;
        if (verified) {
          signIn.classList.add('verified-action');
          signIn.title = 'Muse session verified recently. Click to check again.';
          signIn.setAttribute('aria-label', `${account.alias}: Verified. Check sign-in again`);
          nextExpiry = Math.min(nextExpiry, verifiedUntil);
        }
        const editor = append(row, 'div', '');
        editor.className = 'account-form connection-edit';
        editor.hidden = true;
        const assignment = append(assignments, 'div', '');
        assignment.className = 'connection-row';
        const field = append(assignment, 'label', account.alias);
        const select = append(field, 'select', '');
        proxyOptions(select, data.proxies, account.proxyId);
        const save = action(assignment, 'Apply proxy', async () => {
          await run({action: 'assign', id: account.id, proxyId: select.value});
          delete checked[key];
          try { sessionStorage.setItem(verificationKey, JSON.stringify(checked)); } catch { /* Storage is optional. */ }
          await window.loadAccountDashboard();
          get('settings-message').textContent = `Proxy updated for ${account.alias}.`;
        });
        save.disabled = true;
        select.onchange = () => { save.disabled = !select.value || select.value === account.proxyId; };
        if (account.execMode) {
          const modeField = append(editor, 'label', 'Execution mode');
          const mode = append(modeField, 'select', '');
          for (const [value, label] of Object.entries(modes)) mode.add(new Option(label, value));
          mode.value = account.execMode;
          const apply = action(editor, 'Save mode', async () => {
            mode.disabled = true;
            try {
              await run({action: 'execution', id: account.id, mode: mode.value});
              account.execMode = mode.value;
              modeTag.textContent = modes[mode.value];
              message.textContent = `Execution mode updated for ${account.alias}.`;
            } finally {
              mode.disabled = false;
            }
          });
          const submitMode = apply.onclick;
          apply.onclick = async () => {
            await submitMode();
            apply.disabled = mode.value === account.execMode;
          };
          apply.disabled = true;
          mode.onchange = () => { apply.disabled = mode.value === account.execMode; };
          append(modeField, 'span', 'New jobs only. Running jobs keep their current path.').className = 'sub';
        }
      }
      if (!data.proxies.length) append(proxies, 'p', 'No proxies configured. Import one, then test it.').className = 'sub';
      for (const proxy of data.proxies) {
        const row = append(proxies, 'div', '');
        row.className = 'connection-row';
        const info = append(row, 'div', '');
        append(info, 'strong', proxy.label);
        append(info, 'span', `${proxy.health}${proxy.country ? ` · ${proxy.country}` : ''}`).className = `pill ${proxy.health === 'healthy' ? 'ok' : 'warn'}`;
        const actions = append(row, 'div', '');
        actions.className = 'acts';
        action(actions, 'Test', async () => { await run({action: 'test', id: proxy.id}); await window.loadAccountDashboard(); });
        action(actions, 'Remove', async () => {
          if (!confirm(`Remove ${proxy.label}? Accounts using it will need a new proxy.`)) return;
          await run({action: 'removeProxy', id: proxy.id});
          await window.loadAccountDashboard();
        });
      }
      if (Number.isFinite(nextExpiry)) verificationTimer = setTimeout(window.loadAccountDashboard, Math.max(0, nextExpiry - Date.now()));
    } catch (error) { message.textContent = error.message; get('account-count').textContent = 'Connections unavailable'; }
  };
  add.onsubmit = event => {
    event.preventDefault();
    perform(event.submitter, async () => {
      const proxyId = addProxy.value;
      const result = await run({action: 'add', alias: add.elements.namedItem('alias').value, proxyId});
      add.reset();
      proxyDraft = undefined;
      get('account-add-panel').open = false;
      await window.loadAccountDashboard();
      await start(result.id, proxyId);
    });
  };
  for (const [form, read] of [[storage, () => ({action: 'storage', smb: storageChoice.value === 'smb'})], [defaults, () => ({action: 'defaultProxy', proxyId: defaultChoice.value || null})]]) {
    form.onsubmit = event => {
      event.preventDefault();
      perform(event.submitter, async () => {
        await run(read());
        addProxy.value = '';
        await window.loadAccountDashboard();
        get('settings-message').textContent = form === storage ? 'Output storage saved.' : 'Default proxy saved.';
      });
    };
  }
  importer.onsubmit = event => {
    event.preventDefault();
    perform(event.submitter, async () => {
      const data = await run({action: 'import', text: importer.elements.namedItem('proxy').value});
      importer.reset();
      if (!data.invalid.length) get('proxy-import-panel').open = false;
      get('settings-message').textContent = data.invalid.length ? 'Proxy URL was not accepted.' : `${data.added} imported, ${data.skipped} already present. Test imported proxies before assigning them.`;
      await window.loadAccountDashboard();
    });
  };
  async function start(id, proxyId) {
    if (dialog.open) return;
    ({attempt} = await run({action: 'start', id}));
    active = id;
    input = Promise.resolve();
    status.textContent = 'Opening the Muse sign-in page…';
    get('account-login-check').disabled = true;
    dialog.showModal();
    void frame(id, attempt, proxyId);
  }
  async function frame(id, ticket, proxyId) {
    try {
      const result = await request(`/api/login/${encodeURIComponent(id)}/${ticket}`);
      if (attempt !== ticket) return;
      const last = result.progress?.steps.at(-1);
      if (result.progress?.done) {
        windowId = undefined;
        image.hidden = true;
        image.removeAttribute('src');
        const verified = ['done', 'skipped'].includes(last?.state);
        status.textContent = verified ? 'Muse sign-in verified.' : `Sign-in ended: ${last?.state || 'closed'}.`;
        get('account-login-check').disabled = true;
        if (verified && proxyId) {
          checked[`${id}:${proxyId}`] = Date.now();
          try { sessionStorage.setItem(verificationKey, JSON.stringify(checked)); } catch { /* Storage is optional. */ }
        }
        await window.loadAccountDashboard();
        return;
      }
      if (!result.frame || frameToken !== result.token) windowId = undefined;
      if (result.frame) {
        image.src = `data:image/jpeg;base64,${result.frame}`;
        await image.decode();
        if (attempt !== ticket) return;
        windowId = result.window;
        frameToken = result.token;
      }
      image.hidden = !result.frame;
      const label = result.frame ? `${result.origin} · Click a field to type.` : 'Waiting for the Muse sign-in page…';
      if (status.textContent !== label) status.textContent = label;
      get('account-login-check').disabled = false;
    } catch (error) {
      if (attempt !== ticket) return;
      windowId = undefined;
      image.hidden = true;
      status.textContent = error.message;
    }
    if (attempt === ticket) frameTimer = setTimeout(() => frame(id, ticket, proxyId), 450);
  }
  function send(action, fields) {
    const id = active, window = windowId, token = frameToken;
    if (!id || !window) return;
    input = input.then(async () => {
      if (id === active && window === windowId && token === frameToken) await run({action, id, window, token, ...fields});
    }).catch(error => { status.textContent = error.message; });
  }
  image.onclick = event => {
    image.focus();
    const {left, top, width, height} = image.getBoundingClientRect();
    send('click', {x: (event.clientX - left) / width, y: (event.clientY - top) / height});
  };
  image.onkeydown = event => {
    if (event.key === 'Escape' || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    event.preventDefault();
    send('key', {key: event.key, shift: event.shiftKey});
  };
  get('account-login-check').onclick = async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try { await run({action: 'check', id: active, attempt}); }
    catch (error) { status.textContent = error.message; }
    finally { if (dialog.open) button.disabled = false; }
  };
  get('account-login-cancel').onclick = () => dialog.close();
  dialog.onclose = () => {
    const id = active, ticket = attempt;
    active = attempt = windowId = undefined;
    clearTimeout(frameTimer);
    image.hidden = true;
    image.removeAttribute('src');
    if (ticket) run({action: 'cancel', id, attempt: ticket}).catch(error => { message.textContent = error.message; }).finally(() => window.loadAccountDashboard());
  };
})();
