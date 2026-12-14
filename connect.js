/* The fragment is displayed as a QR code by the TV. It contains a public key,
   a one-time pairing secret, a local address and a public OAuth client ID. */
(() => {
  'use strict';
  const status = document.getElementById('status');
  const button = document.getElementById('connect');
  const fragment = location.hash.slice(1);
  const legacyCompact = /^([0-9.]+:[0-9]+)~([A-Za-z0-9_-]{22})$/.exec(fragment);
  const packed = /^[A-Za-z0-9_-]{30}$/.test(fragment) ? Uint8Array.from(atob(fragment.replace(/-/g, '+').replace(/_/g, '/') + '=='), c => c.charCodeAt(0)) : null;
  const compact = packed || legacyCompact;
  const params = new URLSearchParams(fragment);
  // Keep the pairing data out of later navigations and referrer headers.
  history.replaceState(null, '', location.pathname);
  const endpoint = packed ? `http://${Array.from(packed.slice(0, 4)).join('.')}:${packed[4] * 256 + packed[5]}/connect` : legacyCompact ? `http://${legacyCompact[1]}/connect` : params.get('tv');
  const pairing = packed ? btoa(String.fromCharCode(...packed.slice(6))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : legacyCompact ? legacyCompact[2] : params.get('pair');
  let publicKey = params.get('key');
  const keyHash = params.get('hash');
  const clientId = '301214340083-m1ivcsd5d4gr57ueobbgnh7lhj9g6q2v.apps.googleusercontent.com';
  const scope = 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly';

  function decode64(value) {
    const text = value.replace(/-/g, '+').replace(/_/g, '/');
    return Uint8Array.from(atob(text + '='.repeat((4 - text.length % 4) % 4)), c => c.charCodeAt(0));
  }
  function encode64(value) {
    return btoa(String.fromCharCode(...new Uint8Array(value)))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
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
  if (!localEndpoint(endpoint) || !/^[A-Za-z0-9_-]{20,}$/.test(pairing || '') ||
      !(compact || publicKey || /^[A-Za-z0-9_-]{22}$/.test(keyHash || '')) ||
      !/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId || '')) {
    status.textContent = 'This connection link is invalid. Scan a new QR code on your TV.';
    return;
  }

  async function sendToken(result) {
    if (result.error || !result.access_token || !Number.isFinite(Number(result.expires_in))) {
      throw new Error('Google did not grant access.');
    }
    if (!publicKey) {
    const config = await fetch(endpoint, { targetAddressSpace: 'local', cache: 'no-store', credentials: 'omit', redirect: 'error' });
    if (!config.ok) throw new Error('Could not connect to your TV.');
    const info = await config.json();
    const candidateKey = info.key;
    if (compact) {
      const macKey = await crypto.subtle.importKey('raw', decode64(pairing), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
      if (!await crypto.subtle.verify('HMAC', macKey, decode64(info.proof), decode64(candidateKey))) throw new Error('TV identity did not match. Scan a new code.');
    } else if (encode64((await crypto.subtle.digest('SHA-256', decode64(candidateKey))).slice(0, 16)) !== keyHash) {
      throw new Error('TV identity did not match. Scan a new code.');
    }
    publicKey = candidateKey;
    }
    const rsa = await crypto.subtle.importKey('spki', decode64(publicKey),
      { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
    const aes = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const payload = new TextEncoder().encode(JSON.stringify({
      accessToken: result.access_token, expiresIn: Number(result.expires_in), pairing
    }));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, payload);
    const wrapped = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, rsa, await crypto.subtle.exportKey('raw', aes));
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: encode64(wrapped), iv: encode64(iv), data: encode64(ciphertext) }),
      targetAddressSpace: 'local', cache: 'no-store', credentials: 'omit', redirect: 'error'
    });
    if (!response.ok) throw new Error('Could not connect to your TV. Check Wi-Fi and local network permissions.');
    const reply = await response.json();
    if (reply.restored === true) { status.textContent = 'Your selection is restored on the TV.'; return; }
    const picker = new URL(reply.pickerUrl);
    if (picker.protocol !== 'https:' || picker.hostname !== 'photos.google.com') {
      throw new Error('The TV returned an unexpected photo picker address.');
    }
    location.assign(picker.href);
  }

  button.addEventListener('click', () => {
    if (!window.google?.accounts?.oauth2) {
      status.textContent = 'Google sign-in is still loading. Please try again.';
      return;
    }
    const client = google.accounts.oauth2.initTokenClient({
      client_id: clientId, scope, include_granted_scopes: false,
      callback: result => {
        status.textContent = 'Connecting to your TV…';
        sendToken(result).catch(error => { status.textContent = error.message; button.disabled = false; });
      },
      error_callback: () => { status.textContent = 'Google sign-in did not finish. Please try again.'; button.disabled = false; }
    });
    button.disabled = true;
    client.requestAccessToken();
  });
  status.textContent = 'Ready to sign in.';
  button.disabled = false;
})();
