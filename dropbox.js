/* Public OAuth client ID only. Private Dropbox access stays in this tab. */
window.dropbox = (() => {
  const clientId = 'mgagvsyahyh9201';
  async function api(access, method, data) {
    const response = await fetch('https://api.dropboxapi.com/2/files/' + method, {
      method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
      headers: { Authorization: 'Bearer ' + access.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    if (!response.ok) throw new Error('Dropbox request failed');
    return response.json();
  }

  async function list(access, folder) {
    const folders = [], photos = [], seen = new Set();
    let page = await api(access, 'list_folder', { path: folder || '', recursive: false });
    while (true) {
      for (const entry of page.entries) {
        if (!entry.id) throw new Error('Missing Dropbox identity');
        if (entry['.tag'] === 'folder') folders.push({ id: entry.id, name: entry.name });
        if (entry['.tag'] !== 'file' || entry.is_downloadable === false ||
            !/\.(jpe?g|png|webp|heic|heif|avif)$/i.test(entry.name)) continue;
        if (photos.length >= 20000) throw new RangeError('Too many photos');
        photos.push({ '.tag': 'file', id: entry.id, name: entry.name,
          media_info: { metadata: { '.tag': 'photo' } } });
      }
      if (!page.has_more) break;
      if (!page.cursor || seen.has(page.cursor) || seen.size >= 5000) throw new Error('Invalid pagination');
      seen.add(page.cursor);
      page = await api(access, 'list_folder/continue', { cursor: page.cursor });
    }
    return { folders, photos, drive: access.account, folderId: folder || 'root' };
  }

  // Fetch links only for the chosen tree. Bound concurrent requests on the phone.
  async function resolve(access, selection, progress) {
    const photos = selection.photos;
    for (let i = 0; i < photos.length; i += 4) {
      progress(i, photos.length);
      await Promise.all(photos.slice(i, i + 4).map(async photo => {
        const reply = await api(access, 'get_temporary_link', { path: photo.id });
        if (reply.metadata.id !== photo.id || new URL(reply.link).protocol !== 'https:')
          throw new Error('Invalid Dropbox file');
        photo.url = reply.link;
      }));
    }
  }
  return { clientId, list, resolve };
})();
