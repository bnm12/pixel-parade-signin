/* Personal OneDrive. Keep Microsoft credentials in the browser, never in the gallery. */
window.oneDrive = (() => {
  const clientId = '03815177-2dad-4058-89ad-96d42b2fd6da';
  const authority = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/';
  const graph = 'https://graph.microsoft.com';
  const redirect = location.origin + location.pathname;
  const scope = 'https://graph.microsoft.com/Files.Read';
  const sessionKey = 'pixel-parade-onedrive';
  let callback;

  function restore(fragment) {
    const params = new URLSearchParams(fragment);
    const saved = sessionStorage.getItem(sessionKey);
    sessionStorage.removeItem(sessionKey);
    if (!params.has('code') && !params.has('error')) return fragment;
    if (!saved) return '';
    const pending = JSON.parse(saved);
    if (pending.state !== params.get('state') || Date.now() > pending.expires) return '';
    callback = { verifier: pending.verifier, code: params.get('code') };
    return pending.fragment;
  }

  async function login(fragment, encode64) {
    const random = () => encode64(crypto.getRandomValues(new Uint8Array(32)));
    const verifier = random();
    const state = random();
    const challenge = encode64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    sessionStorage.setItem(sessionKey, JSON.stringify({ verifier, state, fragment, expires: Date.now() + 300000 }));
    location.assign(authority + 'authorize?' + new URLSearchParams({
      client_id: clientId, response_type: 'code', response_mode: 'fragment', redirect_uri: redirect,
      scope, state, code_challenge_method: 'S256', code_challenge: challenge, prompt: 'select_account'
    }));
  }

  async function token() {
    if (!callback.code) throw new Error('Cancelled');
    const result = await fetch(authority + 'token', {
      method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
      body: new URLSearchParams({ client_id: clientId, scope, grant_type: 'authorization_code',
        redirect_uri: redirect, code: callback.code, code_verifier: callback.verifier })
    });
    callback = null;
    const grant = await result.json();
    if (!result.ok || !grant.access_token) throw new Error('Sign-in failed');
    return grant.access_token;
  }

  async function list(access, folder) {
    const path = folder ? 'items/' + encodeURIComponent(folder) : 'root';
    let next = graph + '/v1.0/me/drive/' + path + '/children?$expand=thumbnails';
    const folders = [], photos = [];
    let drive;
    while (next) {
      const url = new URL(next);
      if (url.origin !== graph || !url.pathname.startsWith('/v1.0/')) throw new Error('Invalid page');
      const response = await fetch(url, { headers: { Authorization: 'Bearer ' + access },
        redirect: 'error', cache: 'no-store', credentials: 'omit' });
      if (!response.ok) throw new Error('Cannot list folder');
      const page = await response.json();
      for (const item of page.value) {
        if (item.remoteItem) continue;
        if (item.folder) folders.push({ id: item.id, name: item.name });
        const image = item['@microsoft.graph.downloadUrl'];
        if (!image || !item.file?.mimeType?.startsWith('image/')) continue;
        drive ??= item.parentReference.driveId;
        if (!drive || drive !== item.parentReference.driveId) throw new Error('Unexpected drive');
        photos.push({ id: item.id, name: item.name, file: { mimeType: item.file.mimeType },
          image: item.image, photo: { takenDateTime: item.photo?.takenDateTime },
          url: image, preview: item.thumbnails?.[0]?.medium?.url });
      }
      next = page['@odata.nextLink'];
    }
    return { folders, photos, drive };
  }

  async function transfer(selection, send) {
    const { photos, drive } = selection;
    if (!photos.length || photos.length > 20000) throw new Error('Invalid number of photos');
    const encoder = new TextEncoder();
    let sequence = 0, batch = [], size = 0, total = 0;
    for (const photo of photos) {
      const length = encoder.encode(JSON.stringify(photo)).length + 1;
      total += length;
      if (total > 30 * 1024 * 1024 || length > 80000) throw new Error('Record too large');
      if (size + length > 80000 || batch.length === 200) {
        await send({ drive, sequence: sequence++, photos: batch, more: true });
        batch = [];
        size = 0;
      }
      batch.push(photo);
      size += length;
    }
    await send({ drive, sequence, photos: batch, more: false });
  }

  async function start({ fragment, encode64, send, button, status, title, description, finish }) {
    const folders = document.getElementById('folders');
    function failed() {
      folders.replaceChildren();
      finish('Scan a new code', 'Couldn’t open this folder on the TV. Check Wi-Fi and try again.', false);
    }
    if (!callback) {
      status.textContent = '';
      button.disabled = false;
      button.onclick = () => { button.disabled = true; return login(fragment, encode64).catch(failed); };
      return;
    }
    const stack = [{ name: 'My files' }];
    let access;
    async function browse() {
      button.disabled = true;
      folders.replaceChildren();
      status.textContent = 'Loading folder…';
      const current = stack.at(-1);
      title.textContent = current.name;
      description.textContent = 'Open a folder or send its photos. Subfolders stay on your phone.';
      const selection = await list(access, current.id);
      function choice(label, move) {
        const row = document.createElement('button');
        row.textContent = label;
        row.onclick = () => { move(); browse().catch(failed); };
        folders.append(row);
      }
      if (stack.length > 1) choice('← Back to ' + stack.at(-2).name, () => stack.pop());
      for (const folder of selection.folders) choice(folder.name + ' →', () => stack.push(folder));
      const count = selection.photos.length;
      status.textContent = count > 20000 ? 'Choose a smaller folder.' : '';
      button.textContent = count ? 'Send ' + count + (count === 1 ? ' photo' : ' photos') : 'No photos here';
      button.disabled = !count || count > 20000;
      button.onclick = async () => {
        button.disabled = true;
        button.onclick = null;
        access = null;
        folders.replaceChildren();
        status.textContent = 'Sending photo links to the TV…';
        try {
          await transfer(selection, send);
          finish('Photos sent', 'Your TV can now open this folder’s photos.', true);
        } catch { failed(); }
      };
    }
    try { access = await token(); await browse(); } catch { failed(); }
  }

  return { restore, start, list, transfer };
})();
