'use strict';
const $ = (id) => document.getElementById(id);
const CATEGORIES = ['Welcome', 'Motivation', 'Buddy System', 'Challenge', 'Event', 'Learning'];
let db, user = null, me = null, page = 'home', owner = false, banned = false;

/* ---------- helpers ---------- */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat(3).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
const card = (...kids) => h('section', { className: 'card' }, ...kids);
const btn = (text, onclick, className = '') => h('button', { type: 'button', className, onclick }, text);
const note = (text) => h('p', { className: 'muted' }, text);
const rid = (n = 12) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const byNewest = (a, b) => b.at - a.at;
const pref = {
  get(k, d) { try { const v = localStorage.getItem('cib2-' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('cib2-' + k, JSON.stringify(v)); } catch {} },
};

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 3200);
}
function confetti() {
  if (!pref.get('anim', true)) return;
  for (let i = 0; i < 50; i++) {
    const c = h('i', { className: 'confetti', style: `left:${Math.random() * 100}vw;background:hsl(${Math.random() * 360} 85% 62%);animation-delay:${Math.random() * 0.4}s` });
    document.body.append(c);
    setTimeout(() => c.remove(), 2200);
  }
}
// Every user action goes through here: progress bar, error message, then a refresh.
let working = false;
async function act(task, message, party) {
  if (working) return false;
  working = true;
  document.body.classList.add('busy');
  let ok = false;
  try {
    await task();
    ok = true;
    if (message) toast(message);
    if (party) confetti();
  } catch (err) {
    toast(/permission.denied/i.test(err.code || err.message) ? 'The database refused that. Check your database rules.' : err.message);
  }
  working = false;
  document.body.classList.remove('busy');
  if (ok && me) await render(false);
  return ok;
}
function form(onsubmit, ...kids) {
  return h('form', { className: 'card', onsubmit: (e) => { e.preventDefault(); onsubmit(e.target); } }, ...kids);
}
const avatar = (p, big) => {
  const cls = 'avatar' + (big ? ' big' : '');
  return /^data:image\/(jpeg|png|webp);base64,/.test(p?.photo || '')
    ? h('img', { className: cls, src: p.photo, alt: '' })
    : h('span', { className: cls }, (p?.name || '?')[0].toUpperCase());
};
const profiles = async () => Object.fromEntries((await db.list('users')).map((u) => [u.id, u]));
const nameOf = (all, id) => all[id]?.name || 'Former member';
const pairId = (a, b) => [a, b].sort().join('_');
const copy = (text) => navigator.clipboard.writeText(text).then(() => toast('Copied!'), () => prompt('Copy this:', text));
function download(name, url) { h('a', { href: url, download: name }).click(); }

function shrinkImage(file, side) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) return reject(new Error('Pick an image file.'));
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const c = document.createElement('canvas'), s = Math.min(img.width, img.height);
      c.width = c.height = side;
      c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, side, side);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That image could not be read.')); };
    img.src = url;
  });
}

/* ---------- profile and 10-digit ID ---------- */
async function createProfile(u) {
  const existing = await db.get('users/' + u.uid);
  if (existing) return existing;
  for (let tries = 0; tries < 5; tries++) {
    const [a, b] = crypto.getRandomValues(new Uint32Array(2));
    const shortId = String(1000000000 + ((a * 2 ** 21 + (b >>> 11)) % 9000000000));
    if (await db.get('ids/' + shortId)) continue;
    await db.set('ids/' + shortId, { uid: u.uid });
    const profile = { name: (u.name || 'Guest ' + shortId.slice(-4)).slice(0, 24), bio: '', photo: '', shortId, at: Date.now() };
    await db.set('users/' + u.uid, profile);
    return profile;
  }
  throw new Error('Could not create your ID. Please try again.');
}

async function addFriend(shortId) {
  if (!/^\d{10}$/.test(shortId)) throw new Error('A friend ID has exactly 10 digits.');
  const found = await db.get('ids/' + shortId);
  if (!found) throw new Error('No member has that ID.');
  if (found.uid === user.uid) throw new Error('That is your own ID.');
  const id = pairId(user.uid, found.uid);
  if (await db.get('friends/' + id)) throw new Error('You are already friends or have a pending request.');
  await db.set('friends/' + id, { users: [user.uid, found.uid].sort(), from: user.uid, status: 'pending', at: Date.now() });
}

const sendCheer = (to, message) => {
  const text = message.trim();
  if (text.length < 3 || text.length > 280) throw new Error('Write 3 to 280 characters.');
  return db.set('cheers/' + rid(), { from: user.uid, to, message: text, at: Date.now() });
};

async function claims() { return db.list(`users/${user.uid}/claims`); }

async function wipeMyData() {
  const uid = user.uid;
  for (const i of await db.list('ideas')) {
    if (i.author === uid) await db.del('ideas/' + i.id);
    else if (i.votes.includes(uid)) await db.toggle('ideas/' + i.id, 'votes', uid, false);
  }
  for (const c of await db.list('comments', 'author', '==', uid)) await db.del('comments/' + c.id);
  for (const field of ['from', 'to']) for (const c of await db.list('cheers', field, '==', uid)) await db.del('cheers/' + c.id);
  for (const f of await db.list('friends', 'users', 'array-contains', uid)) await db.del('friends/' + f.id);
  for (const sub of ['claims', 'keys']) for (const d of await db.list(`users/${uid}/${sub}`)) await db.del(`users/${uid}/${sub}/${d.id}`);
  await db.del('ids/' + me.shortId);
  await db.del('users/' + uid);
}

/* ---------- QR ---------- */
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
async function makeQr(text, { dark, light, logo }) {
  if (!text) throw new Error('Type a link or text first.');
  if ((luminance(light) + 0.05) / (luminance(dark) + 0.05) < 4) throw new Error('Use a darker code on a much lighter background so phones can scan it.');
  const qr = new QRCode(-1, 2);
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount(), cell = Math.floor(1024 / (n + 8)), size = cell * (n + 8);
  const canvas = h('canvas', { className: 'qr', width: size, height: size });
  const g = canvas.getContext('2d');
  g.fillStyle = light; g.fillRect(0, 0, size, size);
  g.fillStyle = dark;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) g.fillRect((c + 4) * cell, (r + 4) * cell, cell, cell);
  if (logo) {
    const img = new Image();
    img.src = logo;
    await img.decode();
    const side = n * cell * 0.2, at = (size - side) / 2;
    g.fillStyle = light; g.fillRect(at - cell, at - cell, side + cell * 2, side + cell * 2);
    g.drawImage(img, at, at, side, side);
  }
  return canvas;
}

/* ---------- pages ---------- */
const PAGES = {
  home: ['🏠', 'Home', async () => {
    const [all, ideas] = await Promise.all([profiles(), db.list('ideas')]);
    const week = Object.values(all).filter((u) => Date.now() - u.at < 7 * 864e5).sort(byNewest).slice(0, 8);
    return [
      h('section', { className: 'card hero' }, h('h1', {}, `Hi, ${me.name}!`), h('p', {}, 'Nobody should feel new alone.')),
      h('div', { className: 'grid' }, [[Object.keys(all).length, 'Members'], [ideas.length, 'Ideas']].map(([n, t]) => card(h('b', {}, String(n)), t))),
      card(h('h2', {}, 'New this week'), week.map((u) => h('div', { className: 'row card' }, avatar(u), h('span', { className: 'grow' }, u.name),
        u.id === user.uid ? h('span', { className: 'tag' }, 'You') : btn('👋 Welcome', () => act(() => sendCheer(u.id, 'Welcome to CIB! So glad you joined. 🎉'), 'Welcome sent!', true), 'primary')))),
    ];
  }],

  ideas: ['💡', 'Ideas', async () => {
    const [all, ideas, comments] = await Promise.all([profiles(), db.list('ideas'), db.list('comments')]);
    const list = h('div');
    const draw = (query) => list.replaceChildren(...ideas
      .filter((i) => (i.title + i.body + i.category).toLowerCase().includes(query.toLowerCase()))
      .sort((a, b) => b.votes.length - a.votes.length || b.at - a.at)
      .map((i) => {
        const mine = comments.filter((c) => c.idea === i.id).sort((a, b) => a.at - b.at);
        const liked = i.votes.includes(user.uid);
        return card(
          h('div', { className: 'row' }, avatar(all[i.author]), h('b', { className: 'grow' }, nameOf(all, i.author)), h('span', { className: 'tag' }, i.category)),
          h('h2', {}, i.title), h('p', { className: 'pre' }, i.body),
          h('div', { className: 'row' },
            btn('▲ ' + i.votes.length, () => act(() => db.toggle('ideas/' + i.id, 'votes', user.uid, !liked)), liked ? 'on' : ''),
            (i.author === user.uid || owner) && btn('Delete', () => confirm('Delete this idea?') && act(() => db.del('ideas/' + i.id), 'Deleted.'), 'danger')),
          mine.map((c) => h('div', { className: 'row' }, h('span', { className: 'grow' }, h('b', {}, nameOf(all, c.author) + ': '), c.text),
            (c.author === user.uid || owner) && btn('✕', () => act(() => db.del('comments/' + c.id))))),
          h('form', { className: 'row', onsubmit: (e) => {
            e.preventDefault();
            const text = e.target.text.value.trim();
            if (text) act(() => db.set('comments/' + rid(), { idea: i.id, author: user.uid, text, at: Date.now() }), 'Comment added.');
          } }, h('div', { className: 'grow' }, h('input', { name: 'text', placeholder: 'Comment…', maxLength: 300, required: true })), h('button', {}, 'Send')));
      }));
    draw('');
    const draft = pref.get('draft', {});
    return [
      form((f) => act(async () => {
        const title = f.elements.heading.value.trim(), body = f.elements.body.value.trim();
        if (title.length < 4 || body.length < 10) throw new Error('Title needs 4 characters and the idea needs 10.');
        await db.set('ideas/' + rid(), { author: user.uid, title, body, category: f.elements.category.value, votes: [], at: Date.now() });
        pref.set('draft', {});
      }, 'Idea posted!', true),
        h('h2', {}, 'Share an idea'),
        h('input', { name: 'heading', placeholder: 'Title', maxLength: 80, required: true, value: draft.title || '' }),
        h('textarea', { name: 'body', placeholder: 'How can we encourage a newcomer?', maxLength: 1000, required: true, value: draft.body || '' }),
        h('select', { name: 'category' }, CATEGORIES.map((c) => h('option', { value: c, selected: c === draft.category }, c))),
        h('button', { className: 'primary' }, 'Post idea')),
      h('input', { type: 'search', placeholder: 'Search ideas…', oninput: (e) => draw(e.target.value) }),
      list,
    ];
  }],

  spark: ['✨', 'Idea Spark', async () => {
    const actions = ['post a short hello on a welcome wall', 'pair them with a buddy for seven days', 'offer three easy starter quests', 'host a relaxed newcomer night', 'share one beginner guide with them', 'thank them for their first question'];
    const twists = ['Keep it optional.', 'Follow up a week later.', 'Let them choose the pace.', 'End with one clear next step.'];
    const pick = (l) => l[Math.floor(Math.random() * l.length)];
    const out = card(note('Tap the button to get an idea.'));
    return [btn('✨ Spark an idea', () => {
      const body = `To encourage a newcomer, ${pick(actions)}. ${pick(twists)}`;
      out.replaceChildren(h('p', { className: 'pre' }, body), btn('Edit and post', () => { pref.set('draft', { title: 'A warm welcome', body, category: 'Welcome' }); go('ideas'); }));
      out.animate([{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'none' }], pref.get('anim', true) ? 350 : 0);
    }, 'primary'), out];
  }],

  members: ['👥', 'Members', async () => {
    const [all, bans] = await Promise.all([profiles(), db.list('banned')]);
    const out = new Set(bans.map((b) => b.id));
    return Object.values(all).sort(byNewest).map((u) => card(h('div', { className: 'row' }, avatar(u),
      h('div', { className: 'grow' }, h('b', {}, u.name), note(u.bio || 'ID ' + u.shortId)),
      u.id !== user.uid && btn('Add friend', () => act(() => addFriend(u.shortId), 'Request sent!'), 'primary'),
      owner && u.id !== user.uid && btn(out.has(u.id) ? 'Restore' : 'Suspend', () => act(() => (out.has(u.id) ? db.del('banned/' + u.id) : db.set('banned/' + u.id, { at: Date.now() })), 'Updated.'), 'danger'))));
  }],

  friends: ['🤝', 'Friends', async () => {
    const [all, list] = await Promise.all([profiles(), db.list('friends', 'users', 'array-contains', user.uid)]);
    const other = (f) => f.users.find((id) => id !== user.uid);
    const rows = list.map((f) => {
      const u = all[other(f)], incoming = f.status === 'pending' && f.from !== user.uid;
      return card(h('div', { className: 'row' }, avatar(u),
        h('div', { className: 'grow' }, h('b', {}, nameOf(all, other(f))), note(f.status === 'accepted' ? 'Friend' : incoming ? 'Wants to be your friend' : 'Request sent')),
        incoming && btn('Accept', () => act(() => db.merge('friends/' + f.id, { status: 'accepted' }), 'You are now friends!', true), 'primary'),
        btn(f.status === 'accepted' ? 'Remove' : incoming ? 'Decline' : 'Cancel', () => act(() => db.del('friends/' + f.id), 'Removed.'))));
    });
    return [
      card(h('h2', {}, 'Your ID'), h('code', {}, me.shortId), btn('Copy ID', () => copy(me.shortId))),
      form((f) => act(() => addFriend(f.friend.value.trim()), 'Friend request sent!'),
        h('h2', {}, 'Add a friend'), h('input', { name: 'friend', inputMode: 'numeric', maxLength: 10, placeholder: '10-digit ID', required: true }), h('button', { className: 'primary' }, 'Send request')),
      rows.length ? rows : card(note('No friends yet. Share your ID!')),
    ];
  }],

  inbox: ['💌', 'Encouragement', async () => {
    const [all, got, friends] = await Promise.all([profiles(), db.list('cheers', 'to', '==', user.uid), db.list('friends', 'users', 'array-contains', user.uid)]);
    const targets = friends.filter((f) => f.status === 'accepted').map((f) => f.users.find((id) => id !== user.uid));
    return [
      targets.length ? form((f) => act(() => sendCheer(f.to.value, f.message.value), 'Encouragement sent!', true),
        h('h2', {}, 'Cheer a friend'), h('select', { name: 'to' }, targets.map((id) => h('option', { value: id }, nameOf(all, id)))),
        h('textarea', { name: 'message', maxLength: 280, required: true, placeholder: 'Write something kind…' }), h('button', { className: 'primary' }, 'Send'))
        : card(note('Add a friend to send personal encouragement.')),
      got.sort(byNewest).map((c) => card(h('div', { className: 'row' }, avatar(all[c.from]), h('b', { className: 'grow' }, nameOf(all, c.from)), note(new Date(c.at).toLocaleDateString('en'))),
        h('p', { className: 'pre' }, c.message), btn('Delete', () => act(() => db.del('cheers/' + c.id), 'Deleted.')))),
    ];
  }],

  profile: ['🙂', 'Profile', async () => {
    const mine = await claims();
    const points = mine.reduce((n, c) => n + c.points, 0);
    return [
      card(h('div', { className: 'row' }, avatar(me, true), h('div', { className: 'grow' }, h('h2', {}, me.name), note('ID ' + me.shortId), note(`${points} points`))),
        h('div', { className: 'row' }, mine.map((c) => h('span', { className: 'tag' }, c.badge)))),
      card(h('h2', {}, 'Profile photo'), h('input', { type: 'file', accept: 'image/*', id: 'photo', onchange: (e) => act(async () => {
        const photo = await shrinkImage(e.target.files[0], 160);
        await db.merge('users/' + user.uid, { photo });
        me.photo = photo;
      }, 'Photo updated!') }), me.photo && btn('Remove photo', () => act(async () => { await db.merge('users/' + user.uid, { photo: '' }); me.photo = ''; }, 'Photo removed.'))),
      form((f) => act(async () => {
        const name = f.elements.display.value.trim(), bio = f.elements.bio.value.trim();
        if (name.length < 3) throw new Error('Your name needs at least 3 characters.');
        await db.merge('users/' + user.uid, { name, bio });
        Object.assign(me, { name, bio });
      }, 'Profile saved.'),
        h('input', { name: 'display', value: me.name, maxLength: 24, required: true }), h('input', { name: 'bio', value: me.bio, maxLength: 160, placeholder: 'Short bio' }), h('button', { className: 'primary' }, 'Save')),
    ];
  }],

  redeem: ['🎁', 'Redeem Code', async () => {
    const mine = await claims();
    return [
      form((f) => act(async () => {
        const code = f.code.value.trim().toUpperCase();
        if (!/^[A-Z0-9-]{4,24}$/.test(code)) throw new Error('Codes are 4 to 24 letters, numbers or dashes.');
        if (mine.some((c) => c.id === code)) throw new Error('You already redeemed that code.');
        const reward = await db.get('codes/' + code);
        if (!reward) throw new Error('That code does not exist.');
        await db.set(`users/${user.uid}/claims/${code}`, { badge: reward.badge, points: reward.points, at: Date.now() });
      }, 'Code redeemed!', true),
        h('h2', {}, 'Redeem a code'), h('input', { name: 'code', placeholder: 'CODE', required: true, maxLength: 24, autocapitalize: 'characters' }), h('button', { className: 'primary' }, 'Redeem')),
      mine.sort(byNewest).map((c) => card(h('b', {}, `${c.badge} · +${c.points}`), note(c.id))),
    ];
  }],

  qr: ['▦', 'QR Studio', async () => {
    const s = pref.get('qr', { text: location.protocol.startsWith('http') ? location.origin + location.pathname : '', dark: '#14123a', light: '#ffffff', logo: 'cib' });
    const preview = h('div'), message = note('');
    let canvas = null, turn = 0;
    const save = btn('Download PNG', () => canvas && download('cib-qr.png', canvas.toDataURL('image/png')), 'primary');
    const CIB = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(await (async () => { try { return await (await fetch('icon.svg')).text(); } catch { return window.CIB_ICON || ''; } })());
    async function draw() {
      const mine = ++turn;
      pref.set('qr', s);
      save.disabled = true;
      try {
        const next = await makeQr(s.text, { dark: s.dark, light: s.light, logo: s.logo === 'cib' ? CIB : s.logo === 'photo' ? me.photo : '' });
        if (mine !== turn) return;
        canvas = next; preview.replaceChildren(next); message.textContent = ''; save.disabled = false;
      } catch (err) { if (mine === turn) { preview.replaceChildren(); message.textContent = err.message || 'Could not build that QR.'; } }
    }
    const bind = (key, el) => { el.value = s[key]; el.addEventListener('input', () => { s[key] = el.value; draw(); }); return el; };
    draw();
    return [card(h('h2', {}, 'QR Studio'),
      bind('text', h('input', { id: 'qrText', maxLength: 300, placeholder: 'Link or text' })),
      h('div', { className: 'row' }, h('label', { className: 'grow' }, 'Code', bind('dark', h('input', { type: 'color' }))), h('label', { className: 'grow' }, 'Background', bind('light', h('input', { type: 'color' })))),
      h('label', {}, 'Center image', bind('logo', h('select', {}, h('option', { value: 'cib' }, 'CIB logo'), me.photo && h('option', { value: 'photo' }, 'My photo'), h('option', { value: '' }, 'None')))),
      message, preview, h('div', { className: 'row' }, save, btn('Share link', () => (navigator.share ? navigator.share({ url: s.text }).catch(() => {}) : copy(s.text)))))];
  }],

  keys: ['🔑', 'API Keys', async () => {
    const list = await db.list(`users/${user.uid}/keys`);
    const fresh = h('div');
    return [
      card(h('h2', {}, 'Personal keys'), note('Create, check and revoke keys here. This site has no server, so no outside API accepts them yet.')),
      form((f) => {
        const label = f.label.value.trim() || 'My key', key = 'cib_' + rid(24);
        act(async () => db.set(`users/${user.uid}/keys/${rid()}`, { label, hash: await sha(key), tail: key.slice(-4), at: Date.now() }), 'Key created.').then((ok) => {
          if (ok) $('main').prepend(card(h('b', {}, 'Copy it now. It will not be shown again.'), h('code', { id: 'newKey' }, key), btn('Copy key', () => copy(key), 'primary')));
        });
      }, h('input', { name: 'label', placeholder: 'Key name', maxLength: 30 }), h('button', { className: 'primary' }, 'Create key')),
      fresh,
      list.sort(byNewest).map((k) => card(h('div', { className: 'row' }, h('div', { className: 'grow' }, h('b', {}, k.label), note('cib_••••' + k.tail)),
        btn('Revoke', () => confirm('Revoke this key?') && act(() => db.del(`users/${user.uid}/keys/${k.id}`), 'Key revoked.'), 'danger')))),
      form(async (f) => { const hash = await sha(f.check.value.trim()); toast(list.some((k) => k.hash === hash) ? '✅ Valid key of yours.' : '❌ Not one of your active keys.'); },
        h('h2', {}, 'Check a key'), h('input', { name: 'check', placeholder: 'cib_…', required: true }), h('button', {}, 'Check')),
    ];
  }],

  settings: ['⚙️', 'Settings', async () => {
    const toggle = (label, key, dflt) => h('label', { className: 'row' }, h('input', { type: 'checkbox', checked: pref.get(key, dflt), onchange: (e) => { pref.set(key, e.target.checked); applyLook(); toast('Saved.'); } }), label);
    const color = (label, key, dflt) => h('label', { className: 'grow' }, label, h('input', { type: 'color', value: pref.get(key, dflt), onchange: (e) => { pref.set(key, e.target.value); applyLook(); toast('Saved.'); } }));
    return [
      card(h('h2', {}, 'Appearance'), toggle('Light theme', 'light', false), toggle('Animations', 'anim', true), toggle('Welcome animation on start', 'splash', true),
        h('div', { className: 'row' }, color('Accent 1', 'a', '#4f46e5'), color('Accent 2', 'b', '#06b6d4')),
        btn('Reset colors', () => { pref.set('a', '#4f46e5'); pref.set('b', '#06b6d4'); applyLook(); render(false); }), btn('Play welcome', () => splash(true))),
      card(h('h2', {}, 'Your data'),
        btn('Export my data', () => act(async () => {
          const data = { profile: me, ideas: (await db.list('ideas')).filter((i) => i.author === user.uid), comments: await db.list('comments', 'author', '==', user.uid), received: await db.list('cheers', 'to', '==', user.uid), claims: await claims() };
          download('cib-my-data.json', 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(data, null, 2)));
        }, 'Exported.')),
        btn('Delete all my data', () => {
          if (prompt('This cannot be undone. Type DELETE to confirm.') !== 'DELETE') return;
          act(async () => { await wipeMyData(); me = null; await db.signOut(); }, 'Your data was deleted.');
        }, 'danger')),
      card(h('h2', {}, 'Account'), note(db.cloud ? 'Connected to your Firebase project.' : 'Local mode: data stays in this browser.'),
        btn('Sign out', () => { if (!db.cloud || user.email || confirm('A guest who signs out cannot get this account back. Continue?')) act(() => db.signOut(), 'Signed out.'); })),
    ];
  }],

  admin: ['🛡️', 'Admin', async () => {
    const codes = await db.list('codes');
    return [
      form((f) => act(async () => {
        const code = f.code.value.trim().toUpperCase(), badge = f.badge.value.trim(), points = Number(f.points.value);
        if (!/^[A-Z0-9-]{4,24}$/.test(code) || !badge || !Number.isInteger(points) || points < 0 || points > 10000) throw new Error('Check the code, badge and points (0 to 10000).');
        await db.set('codes/' + code, { badge, points, at: Date.now() });
      }, 'Code created!'),
        h('h2', {}, 'Create redeem code'), h('input', { name: 'code', placeholder: 'CIB-WELCOME', required: true, maxLength: 24 }),
        h('input', { name: 'badge', placeholder: 'Badge name', required: true, maxLength: 30 }), h('input', { name: 'points', type: 'number', min: 0, max: 10000, value: 50 }), h('button', { className: 'primary' }, 'Create')),
      codes.map((c) => card(h('div', { className: 'row' }, h('div', { className: 'grow' }, h('b', {}, c.id), note(`${c.badge} · ${c.points} points`)),
        btn('Delete', () => act(() => db.del('codes/' + c.id), 'Deleted.'), 'danger')))),
    ];
  }],

  help: ['❓', 'Help & About', async () => [
    card(h('h2', {}, 'CIB Community'), note('Community Intelligence Bedash')),
    [['How do I open the menu?', 'Tap the three lines, or swipe right from the left edge. Swipe left to close.'], ['How do I add a friend?', 'Ask for their 10-digit ID and enter it under Friends.'], ['Where do codes come from?', 'The community owner creates them in Admin.'], ['Community rules', 'Be kind, welcome newcomers and never share passwords or tokens.']]
      .map(([q, a]) => h('details', { className: 'card' }, h('summary', {}, q), h('p', { className: 'pre' }, a))),
  ]],
};

/* ---------- shell ---------- */
let renderTurn = 0;
async function render(animate = true) {
  if (!me) return;
  const turn = ++renderTurn, [, title, build] = PAGES[page], y = scrollY;
  $('title').textContent = title;
  $('who').replaceChildren(h('span', { onclick: () => go('profile') }, avatar(me)));
  $('menu').replaceChildren(...Object.entries(PAGES).filter(([k]) => k !== 'admin' || owner)
    .map(([k, [icon, label]], i) => h('button', { className: k === page ? 'on' : '', style: `--i:${i}`, onclick: () => go(k) }, h('span', {}, icon), label)));
  let content;
  try {
    content = banned ? [card(h('h2', {}, 'Account suspended'), note('Contact the community owner.'), btn('Sign out', () => db.signOut()))] : await build();
  } catch (err) {
    content = [card(h('h2', {}, 'Could not load this page'), note(/permission.denied/i.test(err.code || err.message) ? 'The database refused access. Publish the database rules.' : err.message), btn('Try again', () => render()))];
  }
  if (turn !== renderTurn || !me) return;
  const main = $('main');
  main.classList.remove('fresh');
  const nodes = content.flat(3).filter(Boolean);
  nodes.forEach((n, i) => n.style.setProperty('--i', Math.min(i, 10)));
  main.replaceChildren(...nodes);
  if (animate) { void main.offsetWidth; main.classList.add('fresh'); scrollTo(0, 0); } else scrollTo(0, y);
}
const drawer = (open) => document.body.classList.toggle('open', open);
function go(name) { page = name; drawer(false); render(); }

function applyLook() {
  const root = document.documentElement;
  root.dataset.theme = pref.get('light', false) ? 'light' : 'dark';
  root.style.setProperty('--a', pref.get('a', '#4f46e5'));
  root.style.setProperty('--b', pref.get('b', '#06b6d4'));
  root.classList.toggle('still', !pref.get('anim', true));
}

// Welcome scene: welcome.mp4 when one was published, otherwise a drawn dawn with drifting embers.
function splash(force) {
  const box = $('splash');
  if (!force && (!pref.get('splash', true) || !pref.get('anim', true))) { box.hidden = true; return; }
  box.hidden = false; box.classList.remove('gone');
  const canvas = $('sky'), g = canvas.getContext('2d');
  canvas.width = innerWidth; canvas.height = innerHeight;
  const W = canvas.width, H = canvas.height, start = performance.now();
  const stars = Array.from({ length: 140 }, () => [Math.random() * W, Math.random() * H * 0.6, Math.random() * 1.4]);
  const embers = Array.from({ length: 70 }, () => ({ x: Math.random() * W, y: H * (0.6 + Math.random() * 0.6), v: 0.4 + Math.random() * 1.2, p: Math.random() * 6.3 }));
  const ridge = (base, amp, seed, fill) => {
    g.fillStyle = fill; g.beginPath(); g.moveTo(0, H);
    for (let x = 0; x <= W + 8; x += 8) g.lineTo(x, H * base + Math.sin(x / 90 + seed) * amp + Math.sin(x / 33 + seed * 3) * amp * 0.4);
    g.lineTo(W, H); g.fill();
  };
  let open = true;
  const close = () => { if (!open) return; open = false; box.classList.add('gone'); setTimeout(() => { box.hidden = true; }, 800); };
  box.onclick = close;
  setTimeout(close, window.CIB_CONFIG.video ? 6300 : 4500);
  box.querySelector('video')?.remove();
  (function frame(now) {
    if (!open) return;
    const t = Math.min(1, (now - start) / 4000);
    const sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#05060f'); sky.addColorStop(0.55, `hsl(250 55% ${10 + 18 * t}%)`); sky.addColorStop(0.8, `hsl(${340 + 40 * t} 75% ${20 + 35 * t}%)`);
    g.fillStyle = sky; g.fillRect(0, 0, W, H);
    g.fillStyle = `rgba(255,255,255,${0.9 - t * 0.6})`;
    for (const [x, y, r] of stars) { g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); }
    const sunY = H * (0.82 - 0.14 * t);
    const glow = g.createRadialGradient(W / 2, sunY, 0, W / 2, sunY, W * 0.6);
    glow.addColorStop(0, '#ffe9a8'); glow.addColorStop(0.12, '#ffb35c99'); glow.addColorStop(1, '#ff6a3d00');
    g.fillStyle = glow; g.fillRect(0, 0, W, H);
    ridge(0.76, 26, 1, '#2b1d4d'); ridge(0.83, 34, 4, '#170f30'); ridge(0.92, 20, 7, '#07050f');
    for (const e of embers) {
      e.y -= e.v; e.x += Math.sin(now / 600 + e.p) * 0.4;
      if (e.y < H * 0.3) e.y = H;
      g.fillStyle = `rgba(255,190,110,${0.35 + 0.35 * Math.sin(now / 200 + e.p)})`;
      g.fillRect(e.x, e.y, 2, 2);
    }
    requestAnimationFrame(frame);
  })(start);
  if (window.CIB_CONFIG.video) {
    const video = h('video', { src: 'welcome.mp4', muted: true, autoplay: true, playsInline: true, onerror: () => video.remove() });
    canvas.after(video);
    setTimeout(() => video.remove(), 7200);
  }
}

// Ripple on every button, drawer swipes.
addEventListener('pointerdown', (e) => {
  const b = e.target.closest('button');
  if (!b || !pref.get('anim', true)) return;
  const r = b.getBoundingClientRect(), size = Math.max(r.width, r.height);
  const dot = h('span', { className: 'ripple', style: `width:${size}px;height:${size}px;left:${e.clientX - r.left - size / 2}px;top:${e.clientY - r.top - size / 2}px` });
  b.append(dot);
  setTimeout(() => dot.remove(), 600);
});
let touch = null;
addEventListener('touchstart', (e) => { const t = e.touches[0]; touch = { x: t.clientX, y: t.clientY }; }, { passive: true });
addEventListener('touchend', (e) => {
  if (!touch || !me) return;
  const t = e.changedTouches[0], dx = t.clientX - touch.x, dy = Math.abs(t.clientY - touch.y);
  if (dy < 60 && dx > 70 && touch.x < 45) drawer(true);
  if (dy < 60 && dx < -70) drawer(false);
  touch = null;
}, { passive: true });
$('burger').onclick = () => me && drawer(!document.body.classList.contains('open'));
$('shade').onclick = () => drawer(false);

(async () => {
  applyLook();
  splash(false);
  const config = window.CIB_CONFIG;
  try { db = config.firebase ? await cloudStore(config.firebase) : localStore(); }
  catch (err) { $('gateNote').textContent = err.message + ' Check your connection and reload.'; $('googleBtn').disabled = $('guestBtn').disabled = true; return; }
  if (!db.cloud) $('gateNote').textContent = 'Local mode: Google sign-in turns on once Firebase is connected.';
  $('googleBtn').onclick = () => act(() => db.google());
  $('guestBtn').onclick = () => act(() => db.guest());
  db.onAuth(async (u) => {
    user = u; me = null; drawer(false);
    $('gate').hidden = Boolean(u);
    $('main').replaceChildren();
    if (!u) return;
    try {
      const profile = await createProfile(u);
      // Local mode: the first profile owns the community. Cloud mode: the owner email from the publisher.
      owner = db.cloud ? Boolean(u.email && config.ownerHash && await sha(u.email.toLowerCase()) === config.ownerHash)
        : (await db.list('users')).sort((a, b) => a.at - b.at)[0]?.id === u.uid;
      banned = Boolean(await db.get('banned/' + u.uid));
      me = profile; page = 'home';
      render();
    } catch (err) {
      $('gate').hidden = false;
      $('gateNote').textContent = /permission.denied/i.test(err.code || err.message) ? 'The database refused access. Publish the database rules.' : err.message;
    }
  });
})();
