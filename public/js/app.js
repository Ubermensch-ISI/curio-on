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

// Onboarding state
const onboardingState = {
  hasVisited: localStorage.getItem('qrio.hasVisited') === 'true',
  onboardingCompleted: localStorage.getItem('qrio.onboardingCompleted') === 'true',
  selectedInterests: JSON.parse(localStorage.getItem('qrio.selectedInterests') || '[]'),
  completedBooks: JSON.parse(localStorage.getItem('qrio.completedBooks') || '[]')
};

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
  seenIds: new Set(getSeenReelIds()),
  currentBook: null,
  currentChapter: 0,
  currentSegment: 0,
  books: []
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
  if (tab) {
    const category = tab.dataset.category;
    if (category === 'books') {
      showBooksInterestSelection();
    } else {
      loadCategory(category);
    }
  }
});

// Initialize topic tabs on load
function initTopicTabs() {
  const topicTabs = document.querySelectorAll('[data-category]');
  topicTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const category = tab.dataset.category;
      // Update active state
      topicTabs.forEach((t) => t.classList.remove('is-active'));
      tab.classList.add('is-active');
    });
  });
}

// Add philosophy and books to topic tabs if they exist
document.addEventListener('DOMContentLoaded', () => {
  const topicNav = $('#topicNav');
  if (topicNav) {
    // Add philosophy tab if not already present
    if (!document.querySelector('[data-category="philosophy"]')) {
      const philosophyTab = document.createElement('button');
      philosophyTab.type = 'button';
      philosophyTab.className = 'topic-tab';
      philosophyTab.dataset.category = 'philosophy';
      philosophyTab.setAttribute('role', 'tab');
      philosophyTab.setAttribute('aria-controls', 'reelFeed');
      philosophyTab.tabIndex = 0;
      philosophyTab.innerHTML = '<span>💭</span> Philosophy';
      topicNav.appendChild(philosophyTab);
    }
    // Add books tab if not already present
    if (!document.querySelector('[data-category="books"]')) {
      const booksTab = document.createElement('button');
      booksTab.type = 'button';
      booksTab.className = 'topic-tab';
      booksTab.dataset.category = 'books';
      booksTab.setAttribute('role', 'tab');
      booksTab.setAttribute('aria-controls', 'reelFeed');
      booksTab.tabIndex = 0;
      booksTab.innerHTML = '<span>📚</span> Books';
      topicNav.appendChild(booksTab);
    }
    initTopicTabs();
  }
});

// Book interest categories (10 topics)
const bookInterestCategories = [
  'History', 'Science', 'Philosophy', 'Psychology', 'Mathematics',
  'Art', 'Technology', 'Sports', 'Literature', 'Travel'
];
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

function initOnboarding() {
  // Check if this is first visit
  if (onboardingState.hasVisited) {
    $('#onboardingModal').hidden = true;
    return;
  }

  // Mark as visited
  localStorage.setItem('qrio.hasVisited', 'true');

  // Show onboarding modal
  $('#onboardingModal').showModal();

  // Initialize interest checkboxes
  const interestCategories = [
    'History', 'Science', 'Philosophy', 'Psychology', 'Mathematics',
    'Art', 'Technology', 'Sports', 'Literature', 'Travel'
  ];

  const interestCheckboxes = $('#interestCheckboxes');
  interestCategories.forEach((category, index) => {
    const label = document.createElement('label');
    label.className = 'interest-label';
    label.innerHTML = `
      <input type="checkbox" class="interest-checkbox" data-category="${category}" id="interest-${index}" ${onboardingState.selectedInterests.includes(category) ? 'checked' : ''}>
      <span>${category}</span>
    `;
    interestCheckboxes.appendChild(label);
  });

  // Handle skip button
  $('#interestSkipBtn').onclick = () => {
    localStorage.setItem('qrio.onboardingCompleted', 'true');
    localStorage.setItem('qrio.selectedInterests', JSON.stringify([]));
    $('#onboardingModal').close();
    loadCategory('all');
  };

  // Handle sign in
  $('#onboardingGoogleSignIn').onclick = async () => {
    try {
      await signInWithGoogle();
      closeDialog($('#onboardingModal'));
      showInterestSelection();
    } catch (error) {
      $('#onboardingMessage').textContent = error.message || 'Google sign-in failed. Please try again.';
    }
  };

  $('#onboardingForm').onsubmit = async (e) => {
    e.preventDefault();
    const email = $('#onboardingEmail').value.trim();
    const password = $('#onboardingPassword').value;
    try {
      await signInWithEmail(email, password);
      closeDialog($('#onboardingModal'));
      showInterestSelection();
    } catch (error) {
      $('#onboardingMessage').textContent = error.message || 'Sign in failed. Please try again.';
    }
  };

  $('#onboardingModeToggle').onclick = () => {
    const registering = $('#onboardingForm').dataset.mode !== 'register';
    $('#onboardingForm').dataset.mode = registering ? 'register' : 'signin';
    $('#onboardingSubmit').textContent = registering ? 'Create account' : 'Sign in with email';
    $('#onboardingPassword').autocomplete = registering ? 'new-password' : 'current-password';
    $('#onboardingModeToggle').textContent = registering ? 'I already have an account' : 'Create a new account';
  };
}

function showInterestSelection() {
  $('#onboardingModal').hidden = false;
  $('#onboardingModal').innerHTML = '';

  // Show interest selection section
  const interestCategories = [
    'History', 'Science', 'Philosophy', 'Psychology', 'Mathematics',
    'Art', 'Technology', 'Sports', 'Literature', 'Travel'
  ];

  const selected = JSON.parse(localStorage.getItem('qrio.selectedInterests') || '[]');

  const interestHTML = interestCategories.map((category, index) => {
    const checked = selected.includes(category) ? 'checked' : '';
    return `<label class="interest-label">
      <input type="checkbox" class="interest-checkbox" data-category="${category}" id="interest-${index}" ${checked}>
      <span>${category}</span>
    </label>`;
  }).join('');

  $('#onboardingModal').innerHTML = `
    <div class="modal-topline">
      <span class="modal-eyebrow">CHOOSE INTERESTS</span>
      <button class="modal-close" data-close="onboardingModal" aria-label="Close">×</button>
    </div>
    <h2>Select your interests</h2>
    <p>Choose at least one topic you're curious about:</p>
    <div id="interestCheckboxes">${interestHTML}</div>
    <button class="account-google" id="interestSkipBtn" type="button">Skip (show mix of all)</button>
  `;

  // Re-attach event listeners
  document.querySelectorAll('.interest-checkbox').forEach(checkbox => {
    checkbox.onchange = () => updateInterestState();
  });

  $('#interestSkipBtn').onclick = () => {
    localStorage.setItem('qrio.onboardingCompleted', 'true');
    localStorage.setItem('qrio.selectedInterests', JSON.stringify([]));
    $('#onboardingModal').close();
    loadCategory('all');
  };

  $('#onboardingModal').showModal();
}

function updateInterestState() {
  const checkboxes = document.querySelectorAll('.interest-checkbox');
  const selected = Array.from(checkboxes)
    .filter(cb => cb.checked)
    .map(cb => cb.dataset.category);

  localStorage.setItem('qrio.selectedInterests', JSON.stringify(selected));

  // If all 10 are selected, auto-complete
  if (selected.length === 10) {
    localStorage.setItem('qrio.onboardingCompleted', 'true');
    $('#onboardingModal').close();
    loadCategory('all');
  }
}

// Show book interest selection after Google sign-in
function showBooksInterestSelection() {
  const selected = JSON.parse(localStorage.getItem('qrio.selectedInterests') || '[]');

  const interestHTML = bookInterestCategories.map((category, index) => {
    const checked = selected.includes(category) ? 'checked' : '';
    return `<label class="interest-label">
      <input type="checkbox" class="interest-checkbox" data-category="${category}" id="book-interest-${index}" ${checked}>
      <span>${category}</span>
    </label>`;
  }).join('');

  $('#onboardingModal').innerHTML = `
    <div class="modal-topline">
      <span class="modal-eyebrow">SELECT BOOK INTERESTS</span>
      <button class="modal-close" data-close="onboardingModal" aria-label="Close">×</button>
    </div>
    <h2>Choose book topics</h2>
    <p>Select at least one topic to see relevant book suggestions:</p>
    <div id="interestCheckboxes">${interestHTML}</div>
    <button class="account-google" id="interestSkipBtn" type="button">Skip (show all books)</button>
  `;

  // Re-attach event listeners
  document.querySelectorAll('.interest-checkbox').forEach(checkbox => {
    checkbox.onchange = () => updateBookInterestState();
  });

  $('#interestSkipBtn').onclick = () => {
    localStorage.setItem('qrio.onboardingCompleted', 'true');
    localStorage.setItem('qrio.selectedInterests', JSON.stringify([]));
    $('#onboardingModal').close();
    loadBooksFeed();
  };

  $('#onboardingModal').showModal();
}

function updateBookInterestState() {
  const checkboxes = document.querySelectorAll('.interest-checkbox');
  const selected = Array.from(checkboxes)
    .filter(cb => cb.checked)
    .map(cb => cb.dataset.category);

  localStorage.setItem('qrio.selectedInterests', JSON.stringify(selected));

  // If all 10 are selected, auto-complete
  if (selected.length === 10) {
    localStorage.setItem('qrio.onboardingCompleted', 'true');
    $('#onboardingModal').close();
    loadBooksFeed();
  }
}

// Load books based on selected interests
async function loadBooksFeed(category = 'all') {
  // Show loading state
  feedElement.innerHTML = renderSkeletonReel();
  reelCounter.hidden = true;
  if (prevReelButton) prevReelButton.disabled = true;
  if (nextReelButton) nextReelButton.disabled = true;
  $('#progressFill').style.width = '0%';

  // Get selected interests or use all
  const selectedInterests = JSON.parse(localStorage.getItem('qrio.selectedInterests') || '[]');

  // Fetch books from knowledge base based on interests
  const books = await fetchBooksByInterests(selectedInterests);

  state.books = books;
  renderBooks(books);
}

// Fetch books by interests from the knowledge base
async function fetchBooksByInterests(interests) {
  // Import knowledge base files and filter by interests
  const categories = ['philosophy', 'science', 'history', 'discovery'];
  const allBooks = [];

  // Read from existing books.json
  try {
    const booksResponse = await fetch('/api/feed?action=books');
    if (booksResponse.ok) {
      const data = await booksResponse.json();
      allBooks.push(...(data.books || []));
    }
  } catch (e) {
    console.error('Failed to fetch books:', e);
  }

  // Filter by interests
  if (interests && interests.length > 0) {
    return allBooks.filter(book =>
      interests.some(interest =>
        book.category?.toLowerCase().includes(interest.toLowerCase()) ||
        book.title?.toLowerCase().includes(interest.toLowerCase())
      )
    );
  }

  return allBooks;
}

// Render books as reels
function renderBooks(books) {
  if (!books || books.length === 0) {
    feedElement.innerHTML = `
      <section class="empty-state">
        <div class="empty-badge" aria-hidden="true">📚</div>
        <p class="empty-kicker">No books found</p>
        <h1>No books match your interests</h1>
        <p>Try selecting different interests or skip to see all available books.</p>
        <div class="empty-actions">
          <button type="button" id="backToAllFeeds">Back to Feed</button>
        </div>
      </section>
    `;
    return;
  }

  feedElement.innerHTML = books.map((book, index) => renderBookReel(book, index)).join('');
  updateProgress();

  // Add click handlers for book reels
  document.querySelectorAll('.book-reel').forEach((reel, i) => {
    reel.onclick = () => openBook(reel.dataset.bookId, i);
  });
}

function renderBookReel(book, index) {
  const category = book.category || 'Discovery';
  const stickerMap = {
    history: ['🕰️', '📜'],
    science: ['🔬', '⚗️'],
    philosophy: ['💭', '📖'],
    psychology: ['🧠', '📘'],
    mathematics: ['🧮', '📐'],
    art: ['🎨', '🖼️'],
    technology: ['💻', '⚙️'],
    sports: ['⚽', '🏆'],
    literature: ['📚', '🖋️'],
    travel: ['🗺️', '✈️']
  };

  const stickers = stickerMap[category] || ['📖', '🔍'];
  const sticker = stickers[index % stickers.length];

  return `<article class="reel book-reel" data-book-id="${book.id}" aria-label="${book.title}" style="border-left: 4px solid var(--accent-${index % 6})">
    <div class="reel-number" aria-hidden="true">Book ${index + 1}</div>
    <div class="reel-copy">
      <div class="reel-topline"><span class="reel-category">${category}</span></div>
      <h1 class="reel-title">${escapeHtml(book.title)}</h1>
      <p class="reel-hook">${escapeHtml(book?.hook || 'Discover this book')}</p>
      <p class="reel-gist">${escapeHtml(book?.fallbackGist || 'A curated book suggestion')}</p>
    </div>
    <div class="reel-art" aria-hidden="true">
      <div class="art-orbit"></div>
      <div class="art-frame">
        <img class="lazy-load art-image" data-src="/placeholder-book-cover.jpg" alt="Cover for ${escapeHtml(book.title)}" loading="lazy" referrerpolicy="no-referrer">
        <span class="art-index">CURIO / BK</span>
        <span class="art-lettering">Qrio</span>
      </div>
      <span class="art-sticker">${sticker}</span>
    </div>
    <aside class="reel-action-rail" aria-label="Book actions">
      <button class="rail-action" type="button" data-action="read-book" data-id="${escapeHtml(book.id)}" aria-label="Read this book">Read <span>📖</span></button>
    </aside>
  </article>`;
}

function openBook(bookId, bookIndex) {
  const book = state.books.find(b => b.id === bookId) || state.books[bookIndex];
  if (!book) return;

  state.currentBook = book;
  state.currentChapter = 0;
  state.currentSegment = 0;

  // Hide feed, show book reader
  feedElement.style.display = 'none';
  $('#congratsModal').hidden = true;

  // Render the book reels
  renderBookChapters(book);

  // Show navigation
  if (prevReelButton) prevReelButton.style.display = 'block';
  if (nextReelButton) nextReelButton.style.display = 'block';

  // Update progress
  updateProgress();
}

function renderBookChapters(book) {
  // Generate chapters based on book content
  const chapterCount = Math.min(book.chapters || 5, 8); // variable chapters based on book length
  const chapters = [];

  for (let i = 0; i < chapterCount; i++) {
    const segmentCount = Math.floor(Math.random() * 2) + 2; // 2-3 segments per chapter
    chapters.push({
      id: `chapter-${i}`,
      title: `Chapter ${i + 1}: ${getChapterTitle(book, i)}`,
      segments: generateChapterSegments(book, i, segmentCount)
    });
  }

  state.books = [...state.books, { ...book, chapters }];
  renderBookReelViewer(chapters);
}

function getChapterTitle(book, chapterIndex) {
  const titles = {
    'Meditations': ['Self-Reflection', 'Leadership', 'Mortality', 'Virtue', 'Nature'],
    'The Alchemist': ['The Personal Legend', 'The Language of the World', 'Fear', 'Miracles', 'The Soul of the World'],
    'Atomic Habits': ['The Foundation', 'The 4 Laws', 'Making it Stick', 'Identity Change'],
    'Man\'s Search for Meaning': ['Experiences in a Concentration Camp', 'Freedom, Responsibility, Meaning', 'The Last Human Freedom'],
    'Thinking, Fast and Slow': ['The Two Systems', 'Heuristics and Biases', 'Overcoming Errors', 'Choice Architecture']
  };

  const bookTitle = book.title || '';
  if (titles[bookTitle] && titles[bookTitle][chapterIndex]) {
    return titles[bookTitle][chapterIndex];
  }
  return `Chapter ${chapterIndex + 1}`;
}

function generateChapterSegments(book, chapterIndex, segmentCount) {
  const segments = [];
  const hook = book.hook || 'Discover key insights';

  for (let i = 0; i < segmentCount; i++) {
    segments.push({
      id: `segment-${chapterIndex}-${i}`,
      title: `Segment ${i + 1}`,
      content: generateSegmentContent(book, chapterIndex, i, hook)
    });
  }

  return segments;
}

function generateSegmentContent(book, chapterIndex, segmentIndex, hook) {
  // Generate varied but relevant content based on the book
  const bookTitle = book.title || '';

  const contentMap = {
    'Meditations': [
      "Remember you will die. This awareness helps you prioritize what truly matters in life.",
      "You have power over your mind - not outside events. Realize this, and you will find strength.",
      "The best revenge is to be unlike him who performed the injury.",
      "When you arise in the morning think of what a privilege it is to be alive."
    ],
    'The Alchemist': [
      "When you want something, all the universe conspires in helping you to achieve it.",
      "And, when you really want something, you can fail. It's a part of the process.",
      "Everyone seems to have a clear idea of how other people should lead their lives, but none about his or her own.",
      "The simple things are also the most extraordinary things, and only the wise can see them."
    ],
    'Atomic Habits': [
      "Habits are the compound interest of self-improvement. The effects of your habits multiply as you repeat them.",
      "You do not rise to the level of your goals. You fall to the level of your systems.",
      "Never miss twice. If you miss one day, try to get back on track immediately.",
      "Change your environment and you will change your behavior."
    ],
    'Man\'s Search for Meaning': [
      "He who has a why to live can bear almost any how.",
      "Everything can be taken from a man but one thing: the last of the human freedoms - to choose one's attitude in any given set of circumstances.",
      "When we are no longer able to change a situation, we are challenged to change ourselves.",
      "Life ultimately means taking the responsibility to find the right answer to its problems and to fulfill the tasks which it constantly sets for each individual."
    ],
    'Thinking, Fast and Slow': [
      "The confidence that individuals have in their own judgments is not a guarantee that those judgments are correct.",
      "A reliable way to make people believe in falsehoods is to repeat them often, because familiarity is not easily distinguished from truth.",
      "If you change the way you look at things, the things you look at change.",
      "The premise of System 1 is that it functions automatically and rapidly, with little or no effort and no sense of voluntary control."
    ]
  };

  const contents = contentMap[bookTitle];
  if (contents && contents[segmentIndex]) {
    return contents[segmentIndex];
  }

  // Generic fallback
  return `${hook}. This segment explores a key insight from the book that helps you understand its core message and apply it to your life.`;
}

// Render book reel viewer with chapters
function renderBookReelViewer(chapters) {
  feedElement.innerHTML = chapters.map((chapter, chapterIndex) => `
    <div class="chapter-section" id="chapter-${chapterIndex}" data-chapter="${chapterIndex}">
      <div class="chapter-header">
        <h2>${escapeHtml(chapter.title)}</h2>
        <span class="chapter-nav">
          <button class="chapter-prev" ${chapterIndex === 0 ? 'disabled' : ''}>&lt; Prev</button>
          <span>of ${chapters.length}</span>
          <button class="chapter-next" ${chapterIndex === chapters.length - 1 ? 'disabled' : ''}>Next &gt;</button>
        </span>
      </div>
      <div class="chapter-content">
        ${chapter.segments.map((segment, segmentIndex) => `
          <div class="chapter-segment" data-segment="${segmentIndex}">
            <div class="segment-header">
              <h3>${escapeHtml(segment.title)}</h3>
              <button class="segment-expand" aria-expanded="false">Expand</button>
            </div>
            <div class="segment-content">
              ${escapeHtml(segment.content)}
            </div>
          </div>
        `).join('')}
      </div>
    </div>
  `).join('');

  // Add event listeners for chapter navigation
  document.querySelectorAll('.chapter-prev').forEach((btn, i) => {
    btn.onclick = () => navigateChapter(-1);
  });
  document.querySelectorAll('.chapter-next').forEach((btn, i) => {
    btn.onclick = () => navigateChapter(1);
  });

  // Add segment expand listeners
  document.querySelectorAll('.segment-expand').forEach((btn, i) => {
    btn.onclick = (e) => toggleSegment(e.target);
  });
}

function navigateChapter(direction) {
  const currentChapterEl = document.querySelector('.chapter-section.chapter-active');
  if (!currentChapterEl) return;

  let targetIndex = parseInt(currentChapterEl.dataset.chapter);

  // Wrap around
  if (direction === -1) {
    targetIndex = (targetIndex - 1 + state.books[0].chapters.length) % state.books[0].chapters.length;
  } else {
    targetIndex = (targetIndex + 1) % state.books[0].chapters.length;
  }

  const targetChapterEl = document.getElementById(`chapter-${targetIndex}`);
  if (targetChapterEl) {
    currentChapterEl.classList.remove('chapter-active');
    targetChapterEl.classList.add('chapter-active');
    // Scroll to chapter
    targetChapterEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function toggleSegment(button) {
  const segmentContent = button.nextElementSibling;
  const isExpanded = segmentContent.classList.toggle('expanded');
  button.setAttribute('aria-expanded', isExpanded);
  button.textContent = isExpanded ? 'Collapse' : 'Expand';
}

// Show congratulations screen when book is complete
function showCongratulations() {
  // Check if all chapters/segments are complete
  const totalSegments = state.books.reduce((sum, book) => sum + book.chapters.reduce((s, ch) => s + ch.segments.length, 0), 0);
  const completedSegments = state.completedBooks.reduce((sum, bookTitle) => {
    const book = state.books.find(b => b.title === bookTitle);
    return book ? sum + book.chapters.reduce((s, ch) => s + ch.segments.length, 0) : sum;
  }, 0);

  if (completedSegments >= totalSegments) {
    $('#congratsModal').hidden = false;
    $('#congratsModal').showModal();

    // Create shareable image
    createShareImage();
  }
}

function createShareImage() {
  const canvas = document.createElement('canvas');
  canvas.width = 800;
  canvas.height = 600;
  const ctx = canvas.getContext('2d');

  // Background
  ctx.fillStyle = '#fff9ec';
  ctx.fillRect(0, 0, 800, 600);

  // Title
  ctx.fillStyle = '#182333';
  ctx.font = 'bold 32px Inter';
  ctx.fillText('Qrio - Book Completed!', 20, 50);

  // Book title
  ctx.fillStyle = '#6f7c8e';
  ctx.font = '20px Inter';
  const bookTitle = state.currentBook ? state.currentBook.title : 'A Book';
  ctx.fillText(` "${bookTitle}"`, 20, 90);

  // Share link
  const shareUrl = window.location.origin + '/?reel=completed';
  ctx.fillStyle = '#38bdf8';
  ctx.font = '14px Inter';
  ctx.fillText(`Share: ${shareUrl}`, 20, 130);

  // Congrats message
  ctx.fillStyle = '#ff6b6b';
  ctx.font = 'bold 24px Inter';
  ctx.fillText('Congratulations!', 20, 180);

  // Convert to image and display
  const image = new Image();
  image.src = canvas.toDataURL('image/jpeg');
  image.onload = () => {
    const imageContainer = $('#congratsImage');
    imageContainer.innerHTML = '';
    imageContainer.appendChild(image);
  };
}

// Initialize interest checkboxes after Google sign-in
document.addEventListener('DOMContentLoaded', () => {
  initOnboarding();
  initTopicTabs();
});

// Handle congratrations share button
document.addEventListener('click', (e) => {
  if (e.target && e.target.id === 'shareCongratsBtn') {
    createShareImage();
    // Trigger share
    if (navigator.share) {
      navigator.share({
        title: 'Finished a book in Qrio!',
        text: `I just completed reading "${state.currentBook?.title}" in Qrio. Highly recommended!`,
        url: window.location.origin + '/'
      }).then(() => {
        toast('Shared successfully!');
      });
    }
    $('#congratsModal').close();
  }
});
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
