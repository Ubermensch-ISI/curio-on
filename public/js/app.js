import { fetchFeed, fetchHealth, fetchReelById, searchWikipedia, fetchWikipediaReel } from './api.js';
import { getSavedItems, getSeenReelIds, markReelSeen, markReelsUnseen, mergeSavedItems, toggleSaved } from './storage.js';
import { createEmailAccount, deleteCloudBookmark, initializeAccount, saveCloudBookmark, sendPasswordReset, signInWithEmail, signInWithGoogle, signOutAccount } from './account.js';
import { escapeHtml, renderReel, renderSkeletonReel, updateSavedButtons } from './render.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const feedElement = $('#reelFeed');
const loadingPill = $('#feedLoadingPill');
const reelCounter = $('#reelCounter');
const prevReelButton = $('#prevReel');
const nextReelButton = $('#nextReel');

const state = {
  category: 'all',
  savedMode: false,
  items: [],
  offset: 0,
  hasMore: true,
  loading: false,
  activeIndex: 0,
  aiEnabled: false,
  entitlements: null,
  accountUser: null,
  seenIds: new Set(getSeenReelIds())
};

const readModal = $('#readModal');
const searchModal = $('#searchModal');
const aboutModal = $('#aboutModal');
const accountModal = $('#accountModal');
const readModalLink = $('#readModalLink');
const toastElement = document.createElement('div');
toastElement.className = 'toast';
toastElement.setAttribute('role', 'status');
toastElement.setAttribute('aria-live', 'polite');
document.body.append(toastElement);
let toastTimer;

function toast(message) {
  toastElement.textContent = message;
  toastElement.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastElement.classList.remove('is-visible'), 2300);
}

function openDialog(dialog) {
  if (!dialog) return;
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}
function closeDialog(dialog) {
  if (!dialog) return;
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

function setNavigation(category, savedMode = false) {
  $$('.topic-tab').forEach((tab) => tab.classList.toggle('is-active', !savedMode && tab.dataset.category === category));
  $('#savedToggle').classList.toggle('is-saved-mode', savedMode);
  $('#savedToggle').setAttribute('aria-pressed', String(savedMode));
}

function setStatus(online, message) {
  const status = $('#systemStatus');
  status.classList.toggle('is-online', online);
  status.classList.toggle('is-offline', !online);
  $('#statusText').textContent = message;
}

async function checkHealth() {
  try {
    const health = await fetchHealth();
    state.aiEnabled = health.aiEnabled;
    setStatus(true, `${health.sourcesConfigured} source groups connected`);
    $('#aiStatus').textContent = health.aiEnabled
      ? 'AI summaries · on'
      : health.knowledgeBaseItems > 12 ? 'AI knowledge cards · active' : 'AI summaries · source fallback';
  } catch {
    setStatus(false, 'Live sources unavailable');
    $('#aiStatus').textContent = 'Using available source fallbacks';
  }
}

function showLoading() {
  feedElement.innerHTML = renderSkeletonReel();
  reelCounter.hidden = true;
  if (prevReelButton) prevReelButton.disabled = true;
  if (nextReelButton) nextReelButton.disabled = true;
  $('#progressFill').style.width = '0%';
}

function showError(message) {
  feedElement.innerHTML = `<section class="error-state">
    <div class="empty-badge" aria-hidden="true">📡</div>
    <p class="loading-kicker">A tiny internet hiccup</p>
    <h1>Curiosity is<br>temporarily offline<span>.</span></h1>
    <p>${escapeHtml(message || 'The content sources did not respond. Try again in a moment.')}</p>
    <div class="empty-actions">
      <button type="button" id="retryFeed">Try again</button>
      <button type="button" class="empty-secondary" id="openSavedFromError">View saved reels</button>
    </div>
  </section>`;
  $('#retryFeed')?.addEventListener('click', () => loadCategory(state.category, true));
  $('#openSavedFromError')?.addEventListener('click', () => loadSaved());
  reelCounter.hidden = true;
  $('#progressFill').style.width = '0%';
}

function showEmptySaved() {
  feedElement.innerHTML = `<section class="empty-state">
    <div class="empty-badge" aria-hidden="true">♡</div>
    <p class="empty-kicker">A shelf for your curiosity</p>
    <h1>Nothing saved<br>just yet<span>.</span></h1>
    <p>Tap the heart on any reel to keep it here for quick reading later.</p>
    <div class="empty-actions">
      <button type="button" id="backToFeed">Explore the feed</button>
      <button type="button" class="empty-secondary" id="searchFromEmpty">Search Wikipedia</button>
    </div>
  </section>`;
  $('#backToFeed')?.addEventListener('click', () => loadCategory('all'));
  $('#searchFromEmpty')?.addEventListener('click', () => $('#searchOpen')?.click());
  reelCounter.hidden = true;
  $('#progressFill').style.width = '0%';
}

function setPaginationLoading(active) {
  if (loadingPill) loadingPill.hidden = !active;
}

async function transitionFeed(task) {
  feedElement.classList.add('is-transitioning');
  try {
    await task();
  } finally {
    window.requestAnimationFrame(() => feedElement.classList.remove('is-transitioning'));
  }
}

async function loadCategory(category = 'all', fresh = false) {
  state.category = category;
  state.savedMode = false;
  state.items = [];
  state.offset = 0;
  state.hasMore = true;
  state.activeIndex = 0;
  state.loading = false;
  setNavigation(category, false);
  await transitionFeed(async () => {
    showLoading();
    feedElement.scrollTop = 0;
    await loadNextPage(fresh);
  });
}

async function loadSaved() {
  state.savedMode = true;
  state.category = 'saved';
  state.items = getSavedItems();
  state.offset = state.items.length;
  state.hasMore = false;
  state.activeIndex = 0;
  setNavigation('saved', true);
  await transitionFeed(async () => {
    feedElement.scrollTop = 0;
    if (!state.items.length) {
      showEmptySaved();
      return;
    }
    feedElement.innerHTML = state.items.map((item, index) => renderReel(item, index)).join('');
    updateProgress();
  });
}

async function loadNextPage(fresh = false) {
  if (state.loading || !state.hasMore || state.savedMode) return;
  state.loading = true;
  const wasEmpty = state.items.length === 0;
  if (!wasEmpty) setPaginationLoading(true);

  try {
    const fetchNextUnseen = async (refresh = false) => {
      let response;
      let incoming = [];
      const scannedIds = new Set();
      do {
        response = await fetchFeed(state.category, state.offset, 8, refresh);
        refresh = false;
        if (response.entitlements) state.entitlements = response.entitlements;
        const responseItems = Array.isArray(response.items) ? response.items : [];
        for (const item of responseItems) if (item?.id) scannedIds.add(item.id);
        const existing = new Set([...state.items.map((item) => item.id), ...state.seenIds]);
        incoming = responseItems.filter((item) => {
          if (!item?.id || existing.has(item.id)) return false;
          existing.add(item.id);
          return true;
        });
        const nextOffset = response.offset + responseItems.length;
        const advanced = nextOffset > state.offset;
        state.offset = nextOffset;
        state.hasMore = Boolean(response.hasMore && advanced);
      } while (!incoming.length && state.hasMore);
      return { incoming, scannedIds };
    };

    let result = await fetchNextUnseen(fresh);
    let restarted = false;
    if (!result.incoming.length && result.scannedIds.size === 0) {
      state.offset = 0;
      state.hasMore = true;
      result = await fetchNextUnseen(true);
    }
    if (!result.incoming.length && result.scannedIds.size > 0) {
      const cycleIds = new Set([...state.items.map((item) => item.id), ...result.scannedIds]);
      markReelsUnseen(cycleIds);
      for (const id of cycleIds) state.seenIds.delete(id);
      state.items = [];
      state.offset = 0;
      state.hasMore = true;
      feedElement.scrollTop = 0;
      result = await fetchNextUnseen(false);
      restarted = true;
    }

    const { incoming } = result;
    if (incoming.length) {
      const start = restarted ? 0 : state.items.length;
      if (restarted) state.items = incoming;
      else state.items.push(...incoming);
      if (wasEmpty || restarted) {
        feedElement.innerHTML = incoming.map((item, index) => renderReel(item, start + index)).join('');
      } else {
        feedElement.insertAdjacentHTML('beforeend', incoming.map((item, index) => renderReel(item, start + index)).join(''));
      }
    }
    if (wasEmpty && !incoming.length) {
      showError('The configured sources did not return any stories. Try again shortly.');
    }
    updateProgress();
  } catch (error) {
    if (wasEmpty) showError(error.message);
    else toast('Could not load more items. Scroll back in a moment.');
    state.hasMore = false;
  } finally {
    state.loading = false;
    setPaginationLoading(false);
    if (state.hasMore) updateProgress();
  }
}

function currentItem(id) {
  return state.items.find((item) => item.id === id) || getSavedItems().find((item) => item.id === id) || null;
}

function openReadMore(item) {
  if (!item) return;
  $('#readModalTitle').textContent = item.title || 'Read more';
  $('#readModalSource').textContent = [item.sourceLabel, item.period, item.publishedAt ? new Date(item.publishedAt).toLocaleDateString() : ''].filter(Boolean).join(' · ');
  $('#readModalGist').textContent = item.gist || 'Open the original source to explore the story.';
  const takeaways = Array.isArray(item.takeaways) ? item.takeaways : [];
  $('#readModalTakeaways').innerHTML = takeaways.map((point, index) => `<div class="modal-takeaway"><b>${index + 1}</b><span>${escapeHtml(point)}</span></div>`).join('');
  $('#readModalLicence').textContent = item.sourceLicense || 'Original content and publisher terms apply.';
  const sourceUrl = safeHttp(item.sourceUrl);
  readModalLink.href = sourceUrl || '#';
  readModalLink.hidden = !sourceUrl;
  openDialog(readModal);
}

function safeHttp(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch { return ''; }
}

function updateProgress() {
  const reels = $$('.reel:not(.skeleton-reel)', feedElement);
  if (!reels.length) return;
  const height = feedElement.clientHeight || 1;
  const index = Math.min(reels.length - 1, Math.max(0, Math.round(feedElement.scrollTop / height)));
  state.activeIndex = index;
  const activeItem = state.items[index];
  if (!state.savedMode && activeItem && !state.seenIds.has(activeItem.id)) {
    state.seenIds.add(activeItem.id);
    markReelSeen(activeItem.id);
  }
  const percent = reels.length <= 1 ? 100 : (index / (reels.length - 1)) * 100;
  $('#progressFill').style.width = `${percent}%`;
  if (prevReelButton) prevReelButton.disabled = index <= 0;
  if (nextReelButton) nextReelButton.disabled = index >= reels.length - 1 && !state.hasMore;

  if (!state.savedMode && state.hasMore && !state.loading && reels.length - index - 1 < 3) {
    loadNextPage();
  }
}

function scrollToReel(index) {
  const reels = $$('.reel:not(.skeleton-reel)', feedElement);
  if (!reels.length) return;
  const clamped = Math.max(0, Math.min(index, reels.length - 1));
  reels[clamped].scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function loadSharedReel(id, category) {
  const categories = ['all', 'history', 'science', 'world', 'india', 'sports', 'discovery'];
  const targetCategory = categories.includes(category) ? category : 'all';
  state.seenIds.delete(id);
  markReelsUnseen(new Set([id]));

  // Always refresh the feed for this category when navigating back
  await loadCategory(targetCategory, true); // fresh=true forces new data

  // Find and scroll to the shared reel
  const index = state.items.findIndex((item) => item.id === id);
  if (index >= 0) {
    scrollToReel(index);
    toast(`Viewing: ${item.title || 'Curio post'}`);
  } else {
    toast('This Curio post is no longer available.');
  }
}

async function shareItem(item) {
  if (!item) return;
  const sharedUrl = new URL('/', window.location.origin);
  sharedUrl.searchParams.set('reel', item.id);
  sharedUrl.searchParams.set('category', item.category || 'all');
  const url = sharedUrl.href;
  const shareData = { title: item.title || 'Curio', text: item.hook || item.gist || 'Something worth knowing from Curio.', url };
  try {
    if (navigator.share) await navigator.share(shareData);
    else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(`${shareData.title}\n${shareData.text}\n${url}`);
      toast('Curio post link copied.');
    } else {
      toast('Sharing is not available in this browser.');
    }
  } catch (error) {
    if (error?.name !== 'AbortError') toast('Sharing is not available in this browser.');
  }
}

feedElement.addEventListener('load', (event) => {
  const image = event.target;
  if (image instanceof HTMLImageElement && image.classList.contains('art-image')) {
    image.classList.add('is-loaded');
  }
}, true);

feedElement.addEventListener('error', (event) => {
  const image = event.target;
  if (image instanceof HTMLImageElement && image.classList.contains('art-image')) {
    image.hidden = true;
    if (image.nextElementSibling) image.nextElementSibling.hidden = false;
  }
}, true);

// Optimistic UI for save/bookmark + action handlers
feedElement.addEventListener('click', async (event) => {
  const actionButton = event.target.closest('[data-action]');
  if (!actionButton) return;
  const item = currentItem(actionButton.dataset.id);
  if (!item) return;
  const action = actionButton.dataset.action;
  if (action === 'read') openReadMore(item);
  if (action === 'share') shareItem(item);
  if (action === 'save') {
    const saved = toggleSaved(item);
    updateSavedButtons(feedElement);
    toast(saved
      ? (state.accountUser ? 'Saved and syncing to your account.' : 'Saved to your curiosity shelf.')
      : 'Removed from saved reels.');

    if (state.savedMode && !saved) {
      state.items = state.items.filter((savedItem) => savedItem.id !== item.id);
      actionButton.closest('.reel')?.remove();
      updateProgress();
      if (!state.items.length) showEmptySaved();
    }

    if (state.accountUser) {
      try {
        if (saved) await saveCloudBookmark(item);
        else await deleteCloudBookmark(item.id);
      } catch {
        // Revert optimistic local change only if user wants strict cloud parity; keep local safe & inform
        toast(saved ? 'Saved on this device; cloud sync will retry next sign-in.' : 'Removed locally; cloud sync failed.');
      }
    }
  }
});

let scrollRaf;
feedElement.addEventListener('scroll', () => {
  if (scrollRaf) return;
  scrollRaf = window.requestAnimationFrame(() => {
    scrollRaf = null;
    updateProgress();
  });
}, { passive: true });

feedElement.addEventListener('keydown', (event) => {
  if (['ArrowDown', 'PageDown', ' '].includes(event.key) && !['INPUT', 'TEXTAREA', 'BUTTON'].includes(event.target.tagName)) {
    event.preventDefault();
    scrollToReel(state.activeIndex + 1);
  }
  if (['ArrowUp', 'PageUp'].includes(event.key) && !['INPUT', 'TEXTAREA', 'BUTTON'].includes(event.target.tagName)) {
    event.preventDefault();
    scrollToReel(state.activeIndex - 1);
  }
});

prevReelButton?.addEventListener('click', () => scrollToReel(state.activeIndex - 1));
nextReelButton?.addEventListener('click', () => scrollToReel(state.activeIndex + 1));

$('#topicNav').addEventListener('click', (event) => {
  const tab = event.target.closest('[data-category]');
  if (tab) loadCategory(tab.dataset.category);
});
$('#savedToggle').addEventListener('click', () => state.savedMode ? loadCategory('all') : loadSaved());

function showAccountMessage(message = '') {
  $('#accountMessage').textContent = message;
}

function setAccountControlsEnabled(enabled) {
  $('#accountSignedOut').querySelectorAll('input, button').forEach((control) => { control.disabled = !enabled; });
  $('#accountSetupNote').hidden = enabled;
}

function setAccountUser(user) {
  state.accountUser = user;
  const signedIn = Boolean(user);
  $('#accountToggle').textContent = signedIn ? 'Account' : 'Sign in';
  $('#accountToggle').setAttribute('aria-label', signedIn ? `Account: ${user.email || 'signed in'}` : 'Sign in');
  $('#accountSignedOut').hidden = signedIn;
  $('#accountSignedIn').hidden = !signedIn;
  $('#accountUserEmail').textContent = user?.email || 'Signed in with Google';
}

$('#accountToggle').addEventListener('click', () => {
  showAccountMessage('');
  openDialog(accountModal);
});

$('#accountModeToggle').addEventListener('click', () => {
  const registering = $('#accountForm').dataset.mode !== 'register';
  $('#accountForm').dataset.mode = registering ? 'register' : 'signin';
  $('#accountSubmit').textContent = registering ? 'Create account' : 'Sign in with email';
  $('#accountPassword').autocomplete = registering ? 'new-password' : 'current-password';
  $('#accountModeToggle').textContent = registering ? 'I already have an account' : 'Create a new account';
  showAccountMessage('');
});

$('#passwordReset').addEventListener('click', async () => {
  const email = $('#accountEmail').value.trim();
  if (!email) {
    showAccountMessage('Enter your email address first.');
    $('#accountEmail').focus();
    return;
  }
  try {
    await sendPasswordReset(email);
    showAccountMessage('If an account exists for that address, Firebase will send a password reset email.');
  } catch (error) {
    showAccountMessage(error.message || 'Could not send a password reset email.');
  }
});

$('#accountForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const email = $('#accountEmail').value.trim();
  const password = $('#accountPassword').value;
  const submit = $('#accountSubmit');
  submit.disabled = true;
  showAccountMessage('');
  try {
    if ($('#accountForm').dataset.mode === 'register') await createEmailAccount(email, password);
    else await signInWithEmail(email, password);
    closeDialog(accountModal);
  } catch (error) {
    showAccountMessage(error.message || 'Could not sign in. Please try again.');
  } finally {
    submit.disabled = false;
  }
});

$('#googleSignIn').addEventListener('click', async () => {
  const button = $('#googleSignIn');
  button.disabled = true;
  showAccountMessage('');
  try {
    await signInWithGoogle();
    closeDialog(accountModal);
  } catch (error) {
    showAccountMessage(error.message || 'Google sign-in failed. Please try again.');
  } finally {
    button.disabled = false;
  }
});

$('#accountSignOut').addEventListener('click', async () => {
  try {
    await signOutAccount();
    showAccountMessage('Signed out. Your saved reels remain on this device.');
  } catch (error) {
    showAccountMessage(error.message || 'Could not sign out. Please try again.');
  }
});

$('#accountSetupNote').textContent = 'Connecting to Firebase…';
setAccountControlsEnabled(false);

let searchDebounceTimer;
let searchAbortController = null;

async function runWikiSearch(query) {
  const resultsContainer = $('#wikiSearchResults');
  if (query.length < 2) {
    resultsContainer.innerHTML = '';
    return;
  }
  if (searchAbortController) searchAbortController.abort();
  searchAbortController = new AbortController();
  resultsContainer.innerHTML = '<p class="search-note">Looking for a good rabbit hole…</p>';
  try {
    const response = await searchWikipedia(query, searchAbortController.signal);
    if (!response.results?.length) {
      resultsContainer.innerHTML = '<div class="wiki-empty">No matching Wikipedia topics found for that phrase. Try broader keywords (e.g. <strong>quantum</strong>, <strong>Indus</strong>, <strong>astronomy</strong>).</div>';
      return;
    }
    resultsContainer.innerHTML = response.results.map((result) => `<button class="wiki-result" type="button" data-wiki-title="${escapeHtml(result.title)}"><span><strong>${escapeHtml(result.title)}</strong><small>${escapeHtml(result.description || result.excerpt || 'Wikipedia article')}</small></span><span class="result-arrow">↗</span></button>`).join('');
  } catch (error) {
    if (error?.name === 'AbortError') return;
    resultsContainer.innerHTML = `<div class="wiki-empty">${escapeHtml(error.message)}</div>`;
  }
}

$('#searchOpen').addEventListener('click', () => {
  $('#wikiQuery').value = '';
  $('#wikiSearchResults').innerHTML = '';
  openDialog(searchModal);
  setTimeout(() => $('#wikiQuery').focus(), 50);
});

$('#wikiQuery').addEventListener('input', (event) => {
  clearTimeout(searchDebounceTimer);
  const query = event.target.value.trim();
  searchDebounceTimer = setTimeout(() => runWikiSearch(query), 320);
});

$('#wikiSearchForm').addEventListener('submit', (event) => {
  event.preventDefault();
  clearTimeout(searchDebounceTimer);
  runWikiSearch($('#wikiQuery').value.trim());
});

$('#wikiSearchResults').addEventListener('click', async (event) => {
  const resultButton = event.target.closest('[data-wiki-title]');
  if (!resultButton) return;
  const title = resultButton.dataset.wikiTitle;
  resultButton.disabled = true;
  resultButton.querySelector('small').textContent = 'Building your reel…';
  try {
    const response = await fetchWikipediaReel(title);
    const item = response.item;
    if (!item) throw new Error('No reel was created for that page.');
    if (!state.items.some((existing) => existing.id === item.id)) {
      state.items.push(item);
      feedElement.insertAdjacentHTML('beforeend', renderReel(item, state.items.length - 1));
    }
    closeDialog(searchModal);
    toast(`Added “${item.title}” to your feed.`);
    scrollToReel(state.items.findIndex((existing) => existing.id === item.id));
    updateProgress();
  } catch (error) {
    resultButton.disabled = false;
    resultButton.querySelector('small').textContent = error.message;
  }
});

$$('[data-close]').forEach((button) => button.addEventListener('click', () => closeDialog(document.getElementById(button.dataset.close))));
$('#aboutOpen').addEventListener('click', () => openDialog(aboutModal));
[readModal, searchModal, aboutModal, accountModal].forEach((dialog) => dialog.addEventListener('click', (event) => {
  if (event.target === dialog) closeDialog(dialog);
}));

const toastStyle = document.createElement('style');
toastStyle.textContent = `.toast{position:fixed;z-index:1000;left:50%;bottom:52px;transform:translate(-50%,12px);opacity:0;pointer-events:none;background:#182333;color:#fff;padding:11px 16px;border-radius:99px;font-size:11px;font-weight:750;box-shadow:0 10px 30px rgba(24,35,51,.2);transition:opacity .18s ease,transform .18s ease;max-width:calc(100vw - 30px);text-align:center}.toast.is-visible{opacity:1;transform:translate(-50%,0)}.icon-button.is-saved-mode{background:#ffe474;color:#d34f40}`;
document.head.append(toastStyle);

initializeAccount(({ user, bookmarks, error, uid }) => {
  setAccountUser(user);
  if (user && bookmarks.length) {
    mergeSavedItems(bookmarks);
    updateSavedButtons(feedElement);
  }
  if (error) toast(error);
}).then((result) => {
  if (!result.configured) {
    $('#accountSetupNote').textContent = 'Set up Firebase using the project instructions to enable account sign-in and payments.';
  } else if (result.error) {
    $('#accountSetupNote').textContent = 'Firebase did not initialize. Check the setup and network connection.';
    showAccountMessage(result.error);
  } else {
    setAccountControlsEnabled(true);
    // TODO: Initialize Stripe/Razorpay here when ready for payments
    // Example: const stripe = Stripe('pk_test_YourKeyHere');
  }
}).catch((error) => {
  $('#accountSetupNote').textContent = 'Firebase did not initialize. Check the setup and network connection.';
  showAccountMessage(`Firebase initialization failed: ${error.message}`);
});

function setAccountControlsEnabled(enabled) {
  $('#accountSignedOut').querySelectorAll('input, button').forEach((control) => { control.disabled = !enabled; });
  $('#accountSetupNote').hidden = enabled;
}

const sharedUrl = new URL(window.location.href);
const sharedReelId = sharedUrl.searchParams.get('reel');
const initialFeedLoad = sharedReelId
  ? loadSharedReel(sharedReelId, sharedUrl.searchParams.get('category'))
  : loadCategory('all');

// Start health check in background - don't block feed initialization
checkHealth().then(() => {
  // Health check runs asynchronously; status updates will appear as data loads
}).catch(() => {
  // Health check failure is non-critical; feed will load regardless
  setStatus(false, 'Live sources unavailable');
  $('#aiStatus').textContent = 'Using available source fallbacks';
});
