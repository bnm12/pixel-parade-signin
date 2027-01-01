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
  const invitation = query.get("visit");
  const guest = invitation?.startsWith("guest-");
  const visit = guest ? invitation.slice(6) : invitation;
  const share = document.getElementById('share');
  const provider = share && new Map([
    ['dropbox', ['Dropbox', 'Paste a shared photo or folder link. All subfolders are included. For folders, Pixel Parade’s Cloudflare Worker reads the file list. Photos stream directly to your TV.']],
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
  const disclosure = document.getElementById('disclosure');
  function showDisclosure(visible) {
    if (!disclosure) return;
    disclosure.hidden = !visible;
    document.getElementById('renewal').hidden = !offline;
  }
  if (resume) {
    title.textContent = 'Reconnect your TV';
    description.textContent = 'Use the same Google account to return to your photos. You won’t need to choose them again if the selection is still available.';
  }
  if (offline) note.textContent = 'This TV can stay signed in until you sign out or Google withdraws access. Keep both devices on the same Wi-Fi and allow local network access.';
  function finish(heading, message, success) {
    if (disclosure) disclosure.hidden = true;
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
  let encryptedReplies = false;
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
    return visit ? sendVisitGrant(grant) : send(grant);
  }

  async function send(grant) {
    if (!publicKey) {
      const config = await fetch(endpoint, { targetAddressSpace: 'local', cache: 'no-store', credentials: 'omit', redirect: 'error' });
      if (!config.ok) throw new Error('Could not connect to your TV.');
      const info = await config.json();
      const macKey = await crypto.subtle.importKey('raw', decode64(pairing), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
      const keyBytes = decode64(info.key);
      const sealed = info.encryptedReplies === true;
      const proofInput = sealed ? new Uint8Array([1, ...keyBytes]) : keyBytes;
      if (!await crypto.subtle.verify('HMAC', macKey, decode64(info.proof), proofInput)) {
        throw new Error('TV identity did not match. Scan a new code.');
      }
      // Older TVs authenticate only the key and encrypt only visit replies.
      encryptedReplies = sealed || Boolean(visit);
      publicKey = info.key;
    }
    const rsa = await crypto.subtle.importKey('spki', decode64(publicKey),
      { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
    const aes = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const payload = new TextEncoder().encode(JSON.stringify({ ...grant, pairing }));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, payload);
    const wrapped = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, rsa, await crypto.subtle.exportKey('raw', aes));
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: encode64(wrapped), iv: encode64(iv), data: encode64(ciphertext) }),
      targetAddressSpace: 'local', cache: 'no-store', credentials: 'omit', redirect: 'error'
    });
    if (!visit && !drive && response.status === 409) {
      if (share) return finish('Check your TV', 'Scan a new code and try a different link.', false);
      finish('Check your TV', 'Google Photos could not open this selection. Try the original account or choose new photos.', false);
      return;
    }
    if (!response.ok) {
      if (visit) throw new Error('Visit unavailable');
      if (drive) throw new Error('Transfer interrupted');
      throw new Error('Could not connect to your TV. Check Wi-Fi and local network permissions.');
    }
    let reply = await response.json();
    if (encryptedReplies) {
      if (typeof reply.iv !== 'string' || typeof reply.data !== 'string') throw new Error('Invalid TV reply');
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode64(reply.iv) }, aes, decode64(reply.data));
      reply = JSON.parse(new TextDecoder().decode(plain));
    }
    if (visit) return reply;
    if (drive) {
      if (Boolean(reply.more) !== grant.more) throw new Error('Unexpected transfer response');
      return;
    }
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
    if (disclosure) disclosure.hidden = true;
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

  function loadGoogle() {
    if (window.google?.accounts?.oauth2 || document.querySelector('script[data-google]')) return;
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.dataset.google = 'true';
    script.onerror = () => script.remove();
    document.head.appendChild(script);
  }

  // A visit lives only in this tab. The TV owns the destination and checks every operation.
  function startVisit() {
    const field = id => document.getElementById(id);
    const form = field('visit');
    const name = field('collection');
    const contributor = field('contributor');
    const providerSelect = field('provider');
    const link = field('link');
    const done = field('done');
    const picker = field('picker');
    const cancel = field('cancel');
    const rename = visit === 'rename';
    const reconnect = visit === 'reconnect';
    const phone = encode64(crypto.getRandomValues(new Uint8Array(32)));
    let sequence = 0;
    let signedIn = false;
    let stopped = false;
    let waiting = false;
    let timer;
    let last = null;
    const randomId = () => encode64(crypto.getRandomValues(new Uint8Array(16)));
    const details = () => ({ contributor: contributor.value.trim(), name: name.hidden ? '' : name.value.trim() });

    function busy(value) {
      name.disabled = contributor.disabled = link.disabled = value;
      button.disabled = done.disabled = cancel.disabled = providerSelect.disabled = value;
    }
    function choose() {
      const google = providerSelect.value === 'picker';
      showDisclosure(google && !rename);
      if (google && !rename) loadGoogle();
      link.hidden = google || rename;
      link.value = '';
      button.textContent = rename ? 'Save name' : google
        ? (signedIn ? 'Add more from Google Photos' : 'Connect to Google Photos') : 'Add shared link';
      description.textContent = rename ? 'Change the name of the collection selected on TV.' :
        reconnect ? 'Sign in with the original Google account to restore this contribution.' :
        google ? (guest ? 'Google access stays in memory during this guest session. Choose up to 2,000 photos per batch.' : 'This TV saves your Google access encrypted to reopen your picks. Choose up to 2,000 photos per batch.') :
        (guest ? 'This TV keeps the link temporarily. ' : 'This TV saves the link encrypted and follows changes. ') + ({
          dropbox: 'Paste a Dropbox photo or folder link. The Pixel Parade Worker lists the folder and all subfolders.',
          icloud: 'Paste a public iCloud Shared Album website link.',
          immich: 'Paste an HTTPS Immich share without a password.'
        })[providerSelect.value];
    }
    function end(text) {
      stopped = true;
      clearTimeout(timer);
      form.hidden = done.hidden = picker.hidden = cancel.hidden = true;
      finish('All done', text, true);
    }
    function show(reply) {
      if (reply.finished) return end(rename ? 'Name saved on your TV.' : 'Phone access has ended.');
      if (reply.error) {
        status.textContent = reply.error;
        waiting = !!reply.retry;
        button.hidden = false;
        picker.hidden = true;
        cancel.hidden = !waiting;
        if (waiting) button.textContent = 'Retry selection';
        else choose();
        providerSelect.disabled = waiting;
        return;
      }
      if (reply.pending) {
        waiting = true;
        providerSelect.disabled = true;
        button.hidden = true;
        cancel.hidden = false;
        if (reply.pickerUrl) {
          const url = new URL(reply.pickerUrl);
          if (url.origin !== 'https://photos.google.com') throw new Error('Invalid picker');
          signedIn = true;
          if (!guest && !reply.renewable) note.textContent = "Google access is temporary. You may need to reconnect from Sources later.";
          picker.href = url.href;
          picker.hidden = false;
          status.textContent = 'Tap Done in Google Photos, then come back to this tab.';
        }
        timer = setTimeout(() => perform({ op: 'status' }), 2000);
        return;
      }
      waiting = false;
      picker.hidden = cancel.hidden = true;
      button.hidden = false;
      if (reply.cancelled) status.textContent = 'Selection cancelled. Earlier imports are unchanged.';
      else if (reply.added !== undefined) {
        name.hidden = true;
        status.textContent = reply.added + ' added · ' + reply.duplicates + ' duplicates skipped';
        title.textContent = 'Add more photos';
      } else {
        form.hidden = false;
        name.hidden = !rename && !reply.newCollection;
        contributor.hidden = providerSelect.hidden = rename || reconnect;
        done.hidden = rename || reconnect;
        status.textContent = '';
        step.textContent = 'PHONE CONNECTED';
        title.textContent = rename ? 'Rename collection' : reconnect ? 'Reconnect Google Photos' : 'Add photos';
      }
      choose();
    }
    async function perform(data) {
      if (stopped) return;
      clearTimeout(timer);
      busy(true);
      const request = last || { ...data, phone, sequence, request: randomId() };
      last = request;
      try {
        const reply = await send(request);
        if (reply.request !== request.request) throw new Error('Unexpected response');
        last = null;
        sequence++;
        busy(false);
        show(reply);
      } catch {
        button.hidden = button.disabled = false;
        button.textContent = 'Retry connection';
        status.textContent = 'Check Wi-Fi and retry. If TV access ended, scan a new code. Completed batches stay on TV.';
      }
    }
    providerSelect.value = ['icloud', 'immich', 'dropbox'].includes(visit) ? visit : 'picker';
    providerSelect.onchange = choose;
    done.onclick = () => perform({ op: 'finish' });
    cancel.onclick = () => perform({ op: 'cancel' });
    button.onclick = () => {
      if (last) return perform(last);
      if (sequence === 0) return perform({ op: 'claim' });
      if (rename) {
        if (!name.value.trim()) { status.textContent = 'Enter a name.'; return; }
        return perform({ op: 'rename', name: name.value });
      }
      if (waiting) return perform({ op: 'retry', ...details() });
      if (providerSelect.value !== 'picker') {
        if (!/^https:\/\//i.test(link.value.trim())) { status.textContent = 'Paste a complete HTTPS link.'; return; }
        return perform({ op: 'link', provider: providerSelect.value.toUpperCase(), sharedLink: link.value.trim(), ...details() });
      }
      if (signedIn) return perform({ op: 'google', ...details() });
      connect();
    };
    button.textContent = 'Connect to TV';
    button.disabled = false;
    title.textContent = rename ? 'Rename on TV' : 'Connect to your TV';
    step.textContent = 'PIXEL PARADE';
    description.textContent = 'Keep this tab open. Allow local network access to connect to the TV on your Wi-Fi.';
    note.textContent = 'Only this phone can use this visit. Access ends when the TV closes the screen or after 30 minutes.';
    if (guest) note.textContent = 'Just viewing · This session is temporary. Anyone with the remote can reopen it from Home. Choose Guest options → End guest session on the TV before you leave.';
    status.textContent = '';
    return grant => perform({ op: 'google', ...details(), ...grant });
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
      loadGoogle();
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
  const sendVisitGrant = visit ? startVisit() : null;
  if (visit) return;
  if (!share) loadGoogle();
  showDisclosure(true);
  button.addEventListener('click', connect);
  status.textContent = '';
  button.disabled = false;
})();
