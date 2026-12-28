const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let me = localStorage.username || null;

async function api(path, method = 'GET', body) {
  const r = await fetch('/api' + path, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (localStorage.token || '') },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Error');
  return data;
}

function nav() {
  $('#nav').innerHTML = me
    ? `<a href="#/">Home</a><a href="#/u/${esc(me)}">Profile</a><button id="out">Log out</button>`
    : `<a href="#/login">Log in</a><a href="#/login">Join Loopzy</a>`;
  if (me) $('#out').onclick = () => { localStorage.clear(); me = null; location.hash = '#/login'; route(); };
}

function postHTML(p) {
  return `<div class="card" data-id="${p.id}">
    <div class="post-author"><span class="avatar" aria-hidden="true">${esc(p.username.charAt(0).toUpperCase())}</span>
      <div><a href="#/u/${encodeURIComponent(p.username)}">@${esc(p.username)}</a>
      <span class="meta">${new Date(p.created_at + 'Z').toLocaleString()}</span></div></div>
    ${p.content ? `<p class="post-copy">${esc(p.content)}</p>` : ''}
    ${p.image ? `<img class="post-image" src="${esc(p.image)}" alt="Image shared by ${esc(p.username)}" loading="lazy">` : ''}
    <div class="actions">
      <button class="like ${p.liked ? 'on' : ''}" aria-label="${p.liked ? 'Unlike' : 'Like'} post">♥ <span>${p.likes}</span></button>
      <button class="cm" aria-expanded="false">💬 <span>${p.comments}</span> <span>Comments</span></button>
      ${p.username === me ? '<button class="del">Delete</button>' : ''}
    </div>
    <div class="comments"></div></div>`;
}

function bindPosts(root, reload) {
  root.querySelectorAll('.card[data-id]').forEach(card => {
    const id = card.dataset.id;
    card.querySelector('.like').onclick = async () => {
      try { await api(`/posts/${id}/like`, 'POST'); reload(); } catch { location.hash = '#/login'; }
    };
    const del = card.querySelector('.del');
    if (del) del.onclick = async () => { await api(`/posts/${id}`, 'DELETE'); reload(); };
    card.querySelector('.cm').onclick = async () => {
      const box = card.querySelector('.comments');
      const button = card.querySelector('.cm');
      if (button.getAttribute('aria-expanded') === 'true') {
        button.setAttribute('aria-expanded', 'false');
        box.innerHTML = '';
        return;
      }
      const list = await api(`/posts/${id}/comments`);
      box.innerHTML = list.map(c => `<div class="comment"><a href="#/u/${esc(c.username)}">@${esc(c.username)}</a> ${esc(c.content)}</div>`).join('')
        + (me ? `<input placeholder="Write a comment..." class="ci">` : '');
      button.setAttribute('aria-expanded', 'true');
      const ci = box.querySelector('.ci');
      if (ci) ci.onkeydown = async e => {
        if (e.key === 'Enter' && ci.value.trim()) { await api(`/posts/${id}/comments`, 'POST', { content: ci.value }); reload(); }
      };
    };
  });
}

async function home(scope = 'all') {
  const posts = await api('/feed?scope=' + scope);
  $('#app').innerHTML = `
    <section class="feed-intro"><p class="eyebrow">Your people, your place</p><h1>Stay in the loop.</h1>
      <p>Little updates. Big conversations. All your kind of people.</p></section>
    ${me ? `<div class="card"><div class="composer-top"><span class="avatar" aria-hidden="true">${esc(me.charAt(0).toUpperCase())}</span>
        <div><strong>Make a little noise</strong><small>Share what's on your mind</small></div></div>
      <textarea id="pc" maxlength="280" placeholder="What's happening in your world?"></textarea>
      <div class="media-preview" id="media-preview" hidden><img id="media-preview-img" alt="Selected image preview"><button class="remove-media" id="remove-media" type="button">Remove image</button></div>
      <div class="composer-footer"><div class="composer-tools"><label class="media-picker" for="media-file">▧ Add photo or GIF</label>
        <input class="file-input" id="media-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif">
        <span class="char-count" id="cc" aria-live="polite">0 / 280</span></div><button class="btn" id="pb">Share post <span aria-hidden="true">↗</span></button></div>
      <p class="err" id="post-error" role="status"></p></div>` : ''}
    <div class="tabs">
      <button class="btn ${scope === 'all' ? '' : 'alt'}" id="t1" aria-pressed="${scope === 'all'}">For you</button>
      ${me ? `<button class="btn ${scope === 'following' ? '' : 'alt'}" id="t2" aria-pressed="${scope === 'following'}">Following</button>` : ''}
    </div>${posts.map(postHTML).join('') || '<div class="card empty-state"><strong>It\'s a little quiet here</strong>Be the first to start a conversation.</div>'}`;
  $('#t1').onclick = () => home('all');
  if (me) {
    $('#t2').onclick = () => home('following');
    const composer = $('#pc');
    const counter = $('#cc');
    const fileInput = $('#media-file');
    let selectedImage = '';
    composer.oninput = () => {
      counter.textContent = `${composer.value.length} / 280`;
      counter.classList.toggle('near-limit', composer.value.length >= 250);
    };
    fileInput.onchange = () => {
      const file = fileInput.files[0];
      if (!file) return;
      if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
        $('#post-error').textContent = 'Choose a PNG, JPEG, WebP, or GIF image.';
        fileInput.value = '';
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        $('#post-error').textContent = 'Images must be 5 MB or smaller.';
        fileInput.value = '';
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== 'string') {
          $('#post-error').textContent = 'Could not read that image. Please try again.';
          return;
        }
        selectedImage = reader.result;
        $('#media-preview-img').src = selectedImage;
        $('#media-preview').hidden = false;
        $('#post-error').textContent = '';
      };
      reader.onerror = () => { $('#post-error').textContent = 'Could not read that image. Please try again.'; };
      reader.readAsDataURL(file);
    };
    $('#remove-media').onclick = () => {
      selectedImage = '';
      fileInput.value = '';
      $('#media-preview-img').removeAttribute('src');
      $('#media-preview').hidden = true;
    };
    $('#pb').onclick = async () => {
      const content = composer.value.trim();
      if (!content && !selectedImage) {
        $('#post-error').textContent = 'Add a message or choose an image to share.';
        if (!content) composer.focus();
        return;
      }
      const button = $('#pb');
      button.disabled = true;
      button.textContent = 'Sharing...';
      try {
        await api('/posts', 'POST', { content, image: selectedImage || undefined });
        await home(scope);
      } catch (e) {
        $('#post-error').textContent = e.message;
        button.disabled = false;
        button.innerHTML = 'Share post <span aria-hidden="true">↗</span>';
      }
    };
  }
  bindPosts($('#app'), () => home(scope));
}

async function profile(name) {
  try {
    const u = await api('/users/' + encodeURIComponent(name));
    const mine = u.username === me;
    $('#app').innerHTML = `<div class="card">
      <div class="profile-heading"><span class="avatar" aria-hidden="true">${esc(u.username.charAt(0).toUpperCase())}</span><h2>@${esc(u.username)}</h2></div>
      <p class="profile-bio" id="bio">${esc(u.bio) || '<i>No bio yet</i>'}</p>
      <p class="stats"><span><b>${u.followers}</b> followers</span><span><b>${u.following}</b> following</span></p>
      ${mine ? `<input id="bi" maxlength="160" placeholder="Edit bio" value="${esc(u.bio)}"><button class="btn" id="bs">Save bio</button>`
        : me ? `<button class="btn" id="fb">${u.isFollowing ? 'Unfollow' : 'Follow'}</button>` : ''}
    </div>${u.posts.map(postHTML).join('')}`;
    if (mine) $('#bs').onclick = async () => { await api('/me', 'PUT', { bio: $('#bi').value }); profile(name); };
    else if (me) $('#fb').onclick = async () => { await api(`/users/${name}/follow`, 'POST'); profile(name); };
    bindPosts($('#app'), () => profile(name));
  } catch (e) { $('#app').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}

function login() {
  $('#app').innerHTML = `<div class="card"><h2>Login / Sign up</h2>
    <input id="u" placeholder="Username"><input id="p" type="password" placeholder="Password">
    <button class="btn" id="li">Login</button> <button class="btn alt" id="su">Sign up</button>
    <p class="err" id="e"></p></div>`;
  const go = path => async () => {
    try {
      const d = await api(path, 'POST', { username: $('#u').value, password: $('#p').value });
      localStorage.token = d.token; localStorage.username = d.username; me = d.username;
      location.hash = '#/'; route();
    } catch (e) { $('#e').textContent = e.message; }
  };
  $('#li').onclick = go('/login');
  $('#su').onclick = go('/register');
}

function route() {
  nav();
  const h = location.hash || '#/';
  if (h.startsWith('#/u/')) profile(decodeURIComponent(h.slice(4)));
  else if (h === '#/login') login();
  else home();
}
window.onhashchange = route;
route();