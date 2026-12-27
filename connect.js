/* The TV puts the one-time pairing data in the URL fragment. */
(() => {
  'use strict';
  const status = document.getElementById('status');
  const button = document.getElementById('connect');
  const title = document.getElementById('title');
  const description = document.getElementById('description');
  const step = document.getElementById('step');
  const note = document.getElementById('note');
  const query = new URLSearchParams(location.search);
  const share = document.getElementById('share');
  const provider = share && new Map([
    ['dropbox', ['Dropbox', 'Paste a shared photo or folder link. For folders, Pixel Parade’s Cloudflare Worker reads the file list. Photos stream directly to your TV.']],
    ['icloud', ['iCloud', 'Paste the Public Website link from a Shared Album. Anyone with that link can see the album.']],
    ['immich', ['Immich', 'Paste an HTTPS share link without a password. Make sure your TV can reach your Immich server.']]
  ]).get(query.get('p'));
  if (provider) {
    step.textContent = provider[0];
    title.textContent = 'Add photos from ' + provider[0];
    description.textContent = provider[1];
    share.placeholder = provider[0] + ' link';
  }
  const resume = !share && query.has('r');
  const offline = !share && query.get(resume ? 'r' : 'v') === '7';
  if (resume) {
    title.textContent = 'Reconnect your TV';
    description.textContent = 'Use the same Google account to return to your photos. You won’t need to choose them again if the selection is still available.';
  }
  if (offline) note.textContent = 'This TV can stay signed in until you sign out or Google withdraws access. Keep both devices on the same Wi-Fi and allow local network access.';
  function finish(heading, message, success) {
    document.body.dataset.state = success ? 'done' : 'error';
    step.textContent = success ? 'CONNECTED' : 'NEW CODE NEEDED';
    title.textContent = heading;
    description.textContent = message;
    button.hidden = true;
    if (share) { share.value = ''; share.hidden = true; }
    note.hidden = true;
    status.textContent = success ? 'You can close this tab.' : 'Return to Pixel Parade on your TV to try again.';
  }
  function retry(message) {
    document.body.dataset.state = 'error';
    button.disabled = false;
    button.textContent = 'Try again';
    status.textContent = message;
  }
  function decode64(value) {
    const text = value.replace(/-/g, '+').replace(/_/g, '/');
    return Uint8Array.from(atob(text + '='.repeat((4 - text.length % 4) % 4)), c => c.charCodeAt(0));
  }
  function encode64(value) {
    const bytes = new Uint8Array(value);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary)
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  const drive = window.oneDrive;
  const fragment = drive ? drive.restore(location.hash.slice(1)) : location.hash.slice(1);
  const packed = /^[A-Za-z0-9_-]{30}$/.test(fragment) ? decode64(fragment) : null;
  // Keep the pairing data out of later navigations and referrer headers.
  history.replaceState(null, '', location.pathname);
  const endpoint = packed ? `http://${Array.from(packed.slice(0, 4)).join('.')}:${packed[4] * 256 + packed[5]}/connect` : null;
  const pairing = packed ? encode64(packed.slice(6)) : null;
  let publicKey = null;
  const clientId = '301214340083-m1ivcsd5d4gr57ueobbgnh7lhj9g6q2v.apps.googleusercontent.com';
  const scope = 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly';

  function localEndpoint(value) {
    try {
      const url = new URL(value);
      const parts = url.hostname.split('.').map(Number);
      return url.protocol === 'http:' && url.pathname === '/connect' && !url.search && !url.hash &&
        parts.length === 4 && parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255) &&
        (parts[0] === 10 || (parts[0] === 192 && parts[1] === 168) ||
         (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31));
    } catch { return false; }
  }
  if (!localEndpoint(endpoint) || !/^[A-Za-z0-9_-]{20,}$/.test(pairing || '')) {
    finish('Scan a new code', 'Open Pixel Parade and scan the code on the TV.', false);
    return;
  }

  async function sendToken(result) {
    if (result.error || (offline ? !result.code : !result.access_token || !Number.isFinite(Number(result.expires_in)))) {
      throw new Error('Google did not grant access.');
    }
    const grant = offline ? { code: result.code } : { accessToken: result.access_token, expiresIn: Number(result.expires_in) };
    return send(grant);
  }

  async function send(grant) {
    if (!publicKey) {
      const config = await fetch(endpoint, { targetAddressSpace: 'local', cache: 'no-store', credentials: 'omit', redirect: 'error' });
      if (!config.ok) throw new Error('Could not connect to your TV.');
      const info = await config.json();
      const macKey = await crypto.subtle.importKey('raw', decode64(pairing), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
      if (!await crypto.subtle.verify('HMAC', macKey, decode64(info.proof), decode64(info.key))) {
        throw new Error('TV identity did not match. Scan a new code.');
      }
      publicKey = info.key;
    }
    const rsa = await crypto.subtle.importKey('spki', decode64(publicKey),
      { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
    const aes = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const payload = new TextEncoder().encode(JSON.stringify({ ...grant, pairing }));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, payload);
    const wrapped = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, rsa, await crypto.subtle.exportKey('raw', aes));
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: encode64(wrapped), iv: encode64(iv), data: encode64(ciphertext) }),
      targetAddressSpace: 'local', cache: 'no-store', credentials: 'omit', redirect: 'error'
    });
    if (drive) {
      if (!response.ok) throw new Error('Transfer interrupted');
      const reply = await response.json();
      if (Boolean(reply.more) !== grant.more) throw new Error('Unexpected transfer response');
      return;
    }
    if (response.status === 409) {
      if (share) return finish('Check your TV', 'Scan a new code and try a different link.', false);
      finish('Check your TV', 'Google Photos could not open this selection. Try the original account or choose new photos.', false);
      return;
    }
    if (!response.ok) throw new Error('Could not connect to your TV. Check Wi-Fi and local network permissions.');
    const reply = await response.json();
    if (share) return finish('Link sent', 'Check your TV to see whether the photos opened.', true);
    const temporary = offline && reply.renewable === false;
    if (reply.restored === true) {
      if (temporary) {
        finish(
          'Connected temporarily',
          'Your photos are ready on your TV, but Google did not return a renewal token. Sign-in will expire in about an hour unless you remove Pixel Parade in your Google Account permissions and reconnect.',
          true
        );
      } else {
        finish('Back on screen', 'Your photos are ready on your TV.', true);
      }
      return;
    }
    const picker = new URL(reply.pickerUrl);
    if (picker.protocol !== 'https:' || picker.hostname !== 'photos.google.com') {
      throw new Error('The TV returned an unexpected photo picker address.');
    }
    step.textContent = 'TV CONNECTED';
    title.textContent = 'Choose your photos';
    description.textContent = temporary
      ? 'Tap Done in Google Photos to start viewing. Google did not return a renewal token, so this sign-in will last about an hour.'
      : 'Tap Done in Google Photos to start viewing on TV.';
    note.hidden = true;
    status.textContent = 'Opening Google Photos…';
    button.textContent = 'Open Google Photos';
    button.disabled = false;
    button.onclick = () => location.assign(picker.href);
    button.removeEventListener('click', connect);
    location.assign(picker.href);
  }

  function connect() {
    if (share) {
      const link = share.value.trim();
      if (!/^https:\/\//i.test(link) || link.length > 2048) return retry('Paste a complete HTTPS link.');
      button.disabled = true;
      status.textContent = 'Allow local network access if asked.';
      return send({ sharedLink: link }).catch(() => retry('Could not send the link. Check Wi-Fi and scan a new code.'));
    }
    if (!window.google?.accounts?.oauth2) {
      retry('Google sign-in hasn’t loaded. Check your internet connection and try again.');
      return;
    }
    document.body.dataset.state = 'busy';
    button.disabled = true;
    button.textContent = 'Signing in…';
    status.textContent = 'Continue in the Google window.';
    try {
      const options = {
        client_id: clientId, scope, include_granted_scopes: false,
        callback: result => {
          button.textContent = 'Connecting…';
          status.textContent = resume ? 'Restoring your photos on TV…' : 'Allow local network access if asked.';
          sendToken(result).catch(error => retry(error instanceof TypeError
            ? 'Can’t reach the TV. Check Wi-Fi and local network access, then try again.'
            : error.message));
        },
        error_callback: error => retry(error.type === 'popup_failed_to_open'
          ? 'Allow pop-ups in your browser and try again.'
          : 'Sign-in was cancelled. You can try again when ready.')
      };
      const oauth = google.accounts.oauth2;
      if (offline) oauth.initCodeClient({ ...options, ux_mode: 'popup', prompt: 'select_account consent' }).requestCode();
      else oauth.initTokenClient(options).requestAccessToken();
    } catch {
      retry('Open this link in your phone’s browser and try again.');
    }
  }
  if (drive) {
    drive.start({ fragment, encode64, send, button, status, title, description, finish });
    return;
  }
  button.addEventListener('click', connect);
  status.textContent = '';
  button.disabled = false;
})();
