import firebaseConfig from './firebase-config.js';

const firebaseVersion = '11.6.1';
let sdk;
let auth;
let database;
let currentUser = null;

function isConfigured() {
  return firebaseConfig.apiKey
    && firebaseConfig.projectId
    && firebaseConfig.appId
    && !Object.values(firebaseConfig).some((value) => String(value).startsWith('PASTE_'));
}

async function loadSdk() {
  if (sdk) return sdk;
  const root = `https://www.gstatic.com/firebasejs/${firebaseVersion}`;
  const [app, authentication, firestore] = await Promise.all([
    import(`${root}/firebase-app.js`),
    import(`${root}/firebase-auth.js`),
    import(`${root}/firebase-firestore.js`)
  ]);
  sdk = { app, authentication, firestore };
  return sdk;
}

export async function initializeAccount(onChange) {
  if (!isConfigured()) return { configured: false };
  try {
    const modules = await loadSdk();
    const app = modules.app.getApps().length
      ? modules.app.getApp()
      : modules.app.initializeApp(firebaseConfig);
    auth = modules.authentication.getAuth(app);
    database = modules.firestore.getFirestore(app);
    modules.authentication.onAuthStateChanged(auth, async (user) => {
      currentUser = user;
      if (!user) {
        onChange({ user: null, bookmarks: [] });
        return;
      }
      try {
        const bookmarks = await loadAndSyncBookmarks(user);
        onChange({ user, bookmarks });
      } catch (error) {
        onChange({ user, bookmarks: [], error: `Signed in, but bookmark sync failed: ${error.message}` });
      }
    });
    return { configured: true };
  } catch (error) {
    return { configured: true, error: `Firebase could not initialize: ${error.message}` };
  }
}

async function loadAndSyncBookmarks(user) {
  const { collection, doc, getDocs, writeBatch } = (await loadSdk()).firestore;
  const bookmarkCollection = collection(database, 'users', user.uid, 'bookmarks');
  const snapshot = await getDocs(bookmarkCollection);
  const cloudItems = snapshot.docs.map((entry) => entry.data().item).filter((item) => item?.id);
  const cloudIds = new Set(cloudItems.map((item) => item.id));
  const localItems = (await import('./storage.js')).getSavedItems();
  const pending = localItems.filter((item) => !cloudIds.has(item.id));
  for (let offset = 0; offset < pending.length; offset += 400) {
    const batch = writeBatch(database);
    for (const item of pending.slice(offset, offset + 400)) {
      batch.set(doc(bookmarkCollection, encodeURIComponent(item.id)), {
        id: item.id,
        item,
        savedAt: new Date().toISOString()
      });
    }
    await batch.commit();
  }
  const merged = new Map([...cloudItems, ...localItems].map((item) => [item.id, item]));
  return [...merged.values()].slice(0, 250);
}

export function getCurrentUser() {
  return currentUser;
}

export async function createEmailAccount(email, password) {
  const { createUserWithEmailAndPassword } = (await loadSdk()).authentication;
  return createUserWithEmailAndPassword(auth, email, password);
}

export async function signInWithEmail(email, password) {
  const { signInWithEmailAndPassword } = (await loadSdk()).authentication;
  return signInWithEmailAndPassword(auth, email, password);
}

export async function sendPasswordReset(email) {
  const { sendPasswordResetEmail } = (await loadSdk()).authentication;
  return sendPasswordResetEmail(auth, email);
}

export async function signInWithGoogle() {
  const { GoogleAuthProvider, signInWithPopup } = (await loadSdk()).authentication;
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return signInWithPopup(auth, provider);
}

export async function signOutAccount() {
  const { signOut } = (await loadSdk()).authentication;
  return signOut(auth);
}

export async function saveCloudBookmark(item) {
  if (!currentUser) return;
  const { doc, setDoc } = (await loadSdk()).firestore;
  await setDoc(doc(database, 'users', currentUser.uid, 'bookmarks', encodeURIComponent(item.id)), {
    id: item.id,
    item,
    savedAt: new Date().toISOString()
  });
}

export async function deleteCloudBookmark(id) {
  if (!currentUser) return;
  const { deleteDoc, doc } = (await loadSdk()).firestore;
  await deleteDoc(doc(database, 'users', currentUser.uid, 'bookmarks', encodeURIComponent(id)));
}
