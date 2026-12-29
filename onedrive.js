/* Shared private folder picker. Provider credentials stay in browser memory. */
window.oneDrive = (() => {
  const dropbox = window.dropbox;
  const clientId = dropbox ? dropbox.clientId : '03815177-2dad-4058-89ad-96d42b2fd6da';
  const authority = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/';
  const graph = 'https://graph.microsoft.com';
  const redirect = location.origin + location.pathname;
  const scope = dropbox ? 'files.metadata.read files.content.read' : 'https://graph.microsoft.com/Files.Read';
  const sessionKey = dropbox ? 'pixel-parade-dropbox' : 'pixel-parade-onedrive';
  let callback;

  function restore(fragment) {
    const params = new URLSearchParams(dropbox ? location.search : fragment);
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
    const endpoint = dropbox ? 'https://www.dropbox.com/oauth2/authorize' : authority + 'authorize';
    location.assign(endpoint + '?' + new URLSearchParams({
      client_id: clientId, response_type: 'code', redirect_uri: redirect,
      ...(dropbox ? { token_access_type: 'online' } : { response_mode: 'fragment', prompt: 'select_account' }),
      scope, state, code_challenge_method: 'S256', code_challenge: challenge
    }));
  }

  async function token() {
    if (!callback.code) throw new Error('Cancelled');
    const result = await fetch(dropbox ? 'https://api.dropboxapi.com/oauth2/token' : authority + 'token', {
      method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
      body: new URLSearchParams({ client_id: clientId, ...(dropbox ? {} : { scope }), grant_type: 'authorization_code',
        redirect_uri: redirect, code: callback.code, code_verifier: callback.verifier })
    });
    callback = null;
    const grant = await result.json();
    if (!result.ok || !grant.access_token) throw new Error('Sign-in failed');
    if (!dropbox) return grant.access_token;
    if (!grant.account_id) throw new Error('Missing account');
    return { token: grant.access_token, account: grant.account_id };
  }

  async function list(access, folder) {
    if (dropbox) return dropbox.list(access, folder);
    const path = folder ? 'items/' + encodeURIComponent(folder) : 'root';
    let next = graph + '/v1.0/me/drive/' + path + '/children?$expand=thumbnails';
    const folders = [], photos = [];
    let drive, folderId = folder;
    const pages = new Set();
    while (next) {
      if (pages.has(next) || pages.size >= 5000) throw new Error('Invalid pagination');
      pages.add(next);
      const url = new URL(next);
      if (url.origin !== graph || !url.pathname.startsWith('/v1.0/')) throw new Error('Invalid page');
      const response = await fetch(url, { headers: { Authorization: 'Bearer ' + access },
        redirect: 'error', cache: 'no-store', credentials: 'omit' });
      if (!response.ok) throw new Error('Cannot list folder');
      const page = await response.json();
      for (const item of page.value) {
        if (item.remoteItem) continue;
        if (item.folder) {
          if (!item.id) throw new Error('Invalid folder');
          folders.push({ id: item.id, name: item.name });
        }
        const image = item['@microsoft.graph.downloadUrl'];
        if (!item.folder && (!image || !item.file?.mimeType?.startsWith('image/'))) continue;
        drive ??= item.parentReference.driveId;
        folderId ??= item.parentReference.id;
        if (!drive || drive !== item.parentReference.driveId || !folderId || folderId !== item.parentReference.id)
          throw new Error('Unexpected folder');
        if (item.folder) continue;
        if (photos.length >= 20000) throw new RangeError('Too many photos');
        photos.push({ id: item.id, name: item.name, file: { mimeType: item.file.mimeType },
          image: item.image, photo: { takenDateTime: item.photo?.takenDateTime },
          url: image, preview: item.thumbnails?.[0]?.medium?.url });
      }
      next = page['@odata.nextLink'];
    }
    return { folders, photos, drive, folderId };
  }

  // Browse one level at a time. Only descend after the user chooses the root.
  async function tree(access, root, progress = () => {}) {
    const photos = [...root.photos];
    const pending = [...root.folders];
    const seen = new Set([root.folderId]);
    for (const folder of pending) {
      if (seen.has(folder.id)) continue;
      if (seen.size >= 5000) throw new Error('Too many folders');
      seen.add(folder.id);
      progress(seen.size, photos.length);
      const child = await list(access, folder.id);
      if (child.drive && root.drive !== child.drive) throw new Error('Unexpected drive');
      if (photos.length + child.photos.length > 20000) throw new RangeError('Too many photos');
      for (const photo of child.photos) photos.push(photo);
      for (const nested of child.folders) pending.push(nested);
    }
    return { photos, drive: root.drive, folderId: root.folderId };
  }

  function jsonStringUtf8Bytes(value) {
    const len = value.length;
    let bytes = len + 2;
    for (let i = 0; i < len; i++) {
      const code = value.charCodeAt(i);
      if (code >= 0x20 && code < 0x80) {
        if (code === 0x22 || code === 0x5c) bytes += 1;
      } else if (code < 0x20) {
        bytes += (code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) ? 1 : 5;
      } else if (code < 0x800) {
        bytes += 1;
      } else if (code >= 0xd800 && code <= 0xdbff) {
        const next = i + 1 < len ? value.charCodeAt(i + 1) : 0;
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 2;
          i++;
        } else {
          bytes += 5;
        }
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        bytes += 5;
      } else {
        bytes += 2;
      }
    }
    return bytes;
  }

  function jsonNumberBytes(value) {
    if (!Number.isFinite(value)) return 4;
    if (Number.isInteger(value) && value > -1e15 && value < 1e15) {
      if (value === 0) return 1;
      let n = value < 0 ? -value : value;
      let digits = value < 0 ? 2 : 1;
      while (n >= 10) {
        n = Math.floor(n / 10);
        digits++;
      }
      return digits;
    }
    return String(value).length;
  }

  const hasOwn = Object.prototype.hasOwnProperty;

  function unwrapJsonValue(value, key) {
    if (value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.toJSON === 'function') {
      return value.toJSON(key);
    }
    return value;
  }

  function jsonUtf8BytesResolved(value) {
    if (value === null) return 4;
    const type = typeof value;
    if (type === 'string') return jsonStringUtf8Bytes(value);
    if (type === 'number') return jsonNumberBytes(value);
    if (type === 'boolean') return value ? 4 : 5;
    if (type === 'bigint') throw new TypeError('Do not know how to serialize a BigInt');
    if (type !== 'object') return 0;
    if (Array.isArray(value)) {
      let bytes = 2;
      for (let i = 0; i < value.length; i++) {
        if (i > 0) bytes += 1;
        const item = value[i];
        const resolved = item !== null && (typeof item === 'object' || typeof item === 'function')
          ? unwrapJsonValue(item, String(i)) : item;
        if (resolved === undefined || typeof resolved === 'function' || typeof resolved === 'symbol') {
          bytes += 4;
        } else {
          bytes += jsonUtf8BytesResolved(resolved);
        }
      }
      return bytes;
    }
    let bytes = 2;
    let first = true;
    for (const key in value) {
      if (!hasOwn.call(value, key)) continue;
      const raw = value[key];
      const resolved = raw !== null && (typeof raw === 'object' || typeof raw === 'function')
        ? unwrapJsonValue(raw, key) : raw;
      if (resolved === undefined || typeof resolved === 'function' || typeof resolved === 'symbol') continue;
      if (!first) bytes += 1;
      first = false;
      bytes += jsonStringUtf8Bytes(key) + 1 + jsonUtf8BytesResolved(resolved);
    }
    return bytes;
  }

  function jsonUtf8Bytes(value) {
    return jsonUtf8BytesResolved(unwrapJsonValue(value, ''));
  }

  async function transfer(selection, send) {
    const { photos, drive, folderId } = selection;
    if (!photos.length || photos.length > 20000) throw new Error('Invalid number of photos');
    let sequence = 0, batch = [], size = 0, total = 0;
    for (const photo of photos) {
      const length = jsonUtf8Bytes(photo) + 1;
      total += length;
      if (total > 30 * 1024 * 1024 || length > 80000) throw new Error('Record too large');
      if (size + length > 80000 || batch.length === 200) {
        await send({ drive, folderId, sequence: sequence++, photos: batch, more: true });
        batch = [];
        size = 0;
      }
      batch.push(photo);
      size += length;
    }
    await send({ drive, folderId, sequence, photos: batch, more: false });
  }

  async function start({ fragment, encode64, send, button, status, title, description, finish }) {
    const folders = document.getElementById('folders');
    function failed() {
      folders.replaceChildren();
      finish('Scan a new code', 'Couldn’t open this folder on the TV. Check Wi-Fi and try again.', false);
    }
    if (!clientId) return finish('Dropbox setup needed', 'Private folders need a registered Dropbox app. Shared links still work.', false);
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
      description.textContent = 'Choose a folder to send all its photos, including subfolders.';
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
      status.textContent = '';
      button.textContent = selection.folders.length ? 'Send folder and subfolders' : count ? 'Send ' + count + (count === 1 ? ' photo' : ' photos') : 'No photos here';
      button.disabled = !count && !selection.folders.length;
      button.onclick = async () => {
        button.disabled = true;
        button.onclick = null;
        folders.replaceChildren();
        try {
          const result = await tree(access, selection, (n, photos) => {
            status.textContent = 'Scanning folder ' + n + ' · ' + photos + ' photos found';
          });
          if (!result.photos.length) {
            await browse();
            status.textContent = 'No photos found. Choose another folder.';
            return;
          }
          if (dropbox) await dropbox.resolve(access, result, (i, total) => {
            status.textContent = 'Preparing photo ' + (i + 1) + ' of ' + total;
          });
          access = null;
          status.textContent = 'Sending photo links to the TV…';
          await transfer(result, send);
          finish('Photos sent', 'Your TV can now open this folder’s photos.', true);
        } catch (error) {
          if (error instanceof RangeError && access) {
            await browse().catch(failed);
            status.textContent = 'More than 20,000 photos. Choose a smaller folder.';
          } else failed();
        }
      };
    }
    try { access = await token(); await browse(); } catch { failed(); }
  }

  return { restore, start, list, tree, transfer };
})();
