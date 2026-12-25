'use strict';
const FIREBASE_VERSION = '13.5.1';
function localStore() {
  const KEY = 'cib2-db', UID = 'cib2-uid';
  let memory = {};
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return memory; } };
  const write = (db) => { memory = db; try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { throw new Error('Browser storage is full or blocked.'); } };
  const session = {
    get: () => { try { return localStorage.getItem(UID); } catch { return null; } },
    set: (v) => { try { v ? localStorage.setItem(UID, v) : localStorage.removeItem(UID); } catch {} }
  };
  let listener = () => {};
  const api = {
    cloud: false,
    onAuth(cb) { listener = cb; const id = session.get(); cb(id ? { uid: id, email: null } : null); },
    async google() { throw new Error('Google sign-in needs Firebase. Publish with your Firebase config first.'); },
    async guest() {
      const id = session.get() || ('local-' + crypto.getRandomValues(new Uint32Array(2)).join(''));
      session.set(id);
      listener({ uid: id, email: null });
    },
    async signOut() { session.set(null); listener(null); },
    async get(path) { return read()[path] ?? null; },
    async set(path, data) { const db = read(); db[path] = data; write(db); },
    async merge(path, data) {
      const db = read();
      if (!db[path]) throw new Error('That item no longer exists.');
      Object.assign(db[path], data);
      write(db);
    },
    async del(path) { const db = read(); delete db[path]; write(db); },
    async list(col, field, op, value) {
      const depth = col.split('/').length + 1;
      return Object.entries(read())
        .filter(([p]) => p.startsWith(col + '/') && p.split('/').length === depth)
        .map(([p, d]) => ({ ...d, id: p.split('/').pop() }))
        .filter((d) => !field || (op === 'array-contains' ? (Array.isArray(d[field]) && d[field].includes(value)) : d[field] === value));
    },
    async toggle(path, field, value, on) {
      const cur = (await api.get(path))?.[field] || [];
      const next = on ? [...new Set([...cur, value])] : cur.filter((v) => v !== value);
      await api.merge(path, { [field]: next });
    }
  };
  return api;
}
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('Could not load ' + src));
    document.head.append(s);
  });
}
async function cloudStore(config) {
  if (!window.firebase) {
    for (const name of ['app', 'auth', 'database']) {
      await loadScript(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-${name}-compat.js`);
    }
  }
  if (!firebase.apps.length) firebase.initializeApp(config);
  const auth = firebase.auth(), db = firebase.database();
  const ref = (path) => db.ref(path.replace(/^users\/([^/]+)\/(claims|keys)/, '$2/$1'));
  const encode = (path, data) => {
    if (path.startsWith('ideas/')) { const { votes, ...rest } = data; return rest; }
    if (path.startsWith('friends/') && data.users) { const { users, ...rest } = data; return { ...rest, u0: users[0], u1: users[1] }; }
    return data;
  };
  const decode = (path, data) => {
    if (data === null) return null;
    if (path.startsWith('ideas')) return { ...data, votes: Object.keys(data.votes || {}) };
    if (path.startsWith('friends')) return { ...data, users: [data.u0, data.u1].filter(Boolean) };
    return data;
  };
  const entries = (col, snap) => Object.entries(snap.val() || {}).map(([id, d]) => ({ ...decode(col, d), id }));
  return {
    cloud: true,
    onAuth(cb) { auth.onAuthStateChanged((u) => cb(u ? { uid: u.uid, email: u.emailVerified ? u.email : null, name: u.displayName } : null)); },
    google: async () => {
      const provider = new firebase.auth.GoogleAuthProvider();
      try {
        return await auth.signInWithPopup(provider);
      } catch (err) {
        if (err && (err.code === 'auth/popup-blocked' || err.code === 'auth/operation-not-supported-in-this-environment' || /popup/i.test(err.message || ''))) {
          return auth.signInWithRedirect(provider);
        }
        throw err;
      }
    },
    guest: () => auth.signInAnonymously(),
    signOut: () => auth.signOut(),
    async get(path) { return decode(path, (await ref(path).get()).val()); },
    set: (path, data) => ref(path).set(encode(path, data)),
    merge: (path, data) => ref(path).update(data),
    del: (path) => ref(path).remove(),
    async list(col, field, op, value) {
      if (op === 'array-contains') {
        const parts = await Promise.all(['u0', 'u1'].map((k) => ref(col).orderByChild(k).equalTo(value).get()));
        return parts.flatMap((snap) => entries(col, snap));
      }
      const query = field ? ref(col).orderByChild(field).equalTo(value) : ref(col);
      return entries(col, await query.get());
    },
    toggle: (path, field, value, on) => ref(`${path}/${field}/${value}`).set(on ? true : null)
  };
}
