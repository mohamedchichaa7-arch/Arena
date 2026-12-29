#!/usr/bin/env node
'use strict';
/**
 * Local dev server without Firebase: any token "dev:<name>" signs in as <name>. Never use in production.
 *   node scripts/phasmo-dev-server.js   →  http://localhost:3009
 */
const Module = require('module');

const fakeAdmin = {
  initializeApp() {},
  credential: { cert: () => ({ getAccessToken: async () => ({ access_token: 'dev' }) }) },
  auth: () => ({
    verifyIdToken: async token => {
      if (!String(token).startsWith('dev:')) throw new Error('dev tokens look like dev:<name>');
      const name = String(token).slice(4) || 'Player';
      return { uid: 'dev-' + name.toLowerCase(), name };
    },
  }),
  firestore: Object.assign(() => {
    const store = new Map();
    const doc = path => ({
      get: async () => ({ exists: store.has(path), data: () => store.get(path) }),
      set: async (v, o) => { store.set(path, o && o.merge ? Object.assign({}, store.get(path), v) : v); },
    });
    const query = () => ({ where: query, orderBy: query, limit: query, get: async () => ({ docs: [], forEach() {} }) });
    return { listCollections: async () => [], collection: name => Object.assign(query(), { doc: id => doc(`${name}/${id}`) }) };
  }, { FieldValue: { increment: n => n, serverTimestamp: () => Date.now() } }),
};

const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'firebase-admin') return fakeAdmin;
  return load.call(this, request, ...rest);
};
process.env.FIREBASE_SERVICE_ACCOUNT = process.env.FIREBASE_SERVICE_ACCOUNT || '{"project_id":"dev"}';
// Keep the harness offline: no Firestore admin calls, and no yt-dlp install for Beat Rush.
const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => (String(url).includes('googleapis.com') ? Promise.reject(new Error('offline dev server')) : realFetch(url, opts));
require('../beatgame-audio').checkTools = () => Promise.resolve();
require('../server.js');
