// Full-screen project carousel shared by the video and photography pages.
//
// Each page calls startCarousel({ select, createMedia, ... }). `createMedia(element, data, sync)`
// returns the media of one slide:
//   prepare(retry, priority)  resolves once something can be shown
//   update({ active, visible, playing, reduced, transitioning })  follows the carousel state
//   activate(), deactivate(), warm(), destroy()  loading and memory
//   controls  whether the play button is useful; paused  its state
import { loadContent } from '/rsrc/js/cms.js?v=20261223';

const stage = document.querySelector('.project');
const slides = document.querySelector('.project__slides');
const template = document.querySelector('#project-slide');
const status = document.querySelector('.project__status');
const message = document.querySelector('.project__message');
const loader = document.querySelector('.project__loader');
const retry = document.querySelector('.project__retry');
const playback = document.querySelector('.project__playback');
const announcement = document.querySelector('.project__announcement');
const navigation = [...document.querySelectorAll('.project__nav')];
const viewCursor = document.querySelector('.project__cursor');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

let page;
let projects = [];
let activeIndex = 0;
let previewIndex = null;
let previewDirection = 0;
let hoveredDirection = 0;
let previewVersion = 0;
let reveal = 0;
let peekTarget = 0;
let peekFrame = 0;
let transitioning = false;
let userPaused = reducedMotion.matches;
let retryAction = loadProjects;
let generation = 0;
let request;
let cursorFrame = 0;
let cursorX = 0;
let cursorY = 0;
let cursorTargetX = 0;
let cursorTargetY = 0;
let cursorTime = 0;
let cursorWidth = 0;
let cursorHeight = 0;
let cursorActive = false;
let swipe = null;
let suppressClickUntil = 0;

async function prepareViewCursor() {
  await document.fonts.load('500 12px "JetBrains Mono"');
  cursorWidth = viewCursor.offsetWidth;
  cursorHeight = viewCursor.offsetHeight;
  viewCursor.dataset.ready = 'true';
}

function stopViewCursor() {
  cursorActive = false;
  cancelAnimationFrame(cursorFrame);
  cursorFrame = 0;
}

function hideViewCursor() {
  viewCursor.dataset.visible = 'false';
  // Keep following until the fade has finished.
  if (reducedMotion.matches) stopViewCursor();
}

viewCursor.addEventListener('transitionend', event => {
  if (event.propertyName === 'opacity' && viewCursor.dataset.visible !== 'true') {
    stopViewCursor();
  }
});

function followViewCursor(now) {
  const elapsed = Math.min(now - cursorTime, 64);
  cursorTime = now;
  const easing = reducedMotion.matches ? 1 : 1 - Math.exp(-elapsed / 90);
  cursorX += (cursorTargetX - cursorX) * easing;
  cursorY += (cursorTargetY - cursorY) * easing;
  const settled = Math.hypot(cursorTargetX - cursorX, cursorTargetY - cursorY) < 0.1;
  if (settled) {
    cursorX = cursorTargetX;
    cursorY = cursorTargetY;
  }
  viewCursor.style.transform = `translate3d(${cursorX}px, ${cursorY}px, 0)`;
  cursorFrame = settled ? 0 : requestAnimationFrame(followViewCursor);
}

stage.addEventListener('pointermove', event => {
  if (event.pointerType !== 'mouse' || stage.dataset.state !== 'ready') {
    hideViewCursor();
    return;
  }
  cursorTargetX = Math.max(8, Math.min(event.clientX + 16, innerWidth - cursorWidth - 8));
  cursorTargetY = Math.max(8, Math.min(event.clientY - cursorHeight - 16, innerHeight - cursorHeight - 8));
  if (transitioning || event.target.closest('button, a:not(.project__link), [role="button"]')) {
    hideViewCursor();
  } else {
    if (!cursorActive) {
      cursorX = cursorTargetX;
      cursorY = cursorTargetY;
    }
    cursorActive = true;
    viewCursor.dataset.visible = 'true';
  }
  if (!cursorActive || cursorFrame) return;
  cursorTime = performance.now();
  cursorFrame = requestAnimationFrame(followViewCursor);
});
stage.addEventListener('pointerleave', hideViewCursor);
window.addEventListener('blur', hideViewCursor);
window.addEventListener('resize', hideViewCursor);
void prepareViewCursor();

const fontsReady = Promise.race([
  Promise.allSettled([
    document.fonts.load('700 72px "Special Gothic"'),
    document.fonts.load('500 12px "JetBrains Mono"'),
  ]),
  new Promise(resolve => setTimeout(resolve, 1800)),
]);

const neighbor = direction => (activeIndex + direction + projects.length) % projects.length;
const current = () => projects[activeIndex];

// Every media follows the same state, then the button describes the visible one.
function updatePlayback() {
  const ready = stage.dataset.state === 'ready';
  const playing = ready && !userPaused && !document.hidden;
  projects.forEach((item, index) => item.media.update({
    active: index === activeIndex,
    visible: index === activeIndex || index === previewIndex,
    playing, transitioning, reduced: reducedMotion.matches,
  }));
  refreshButton();
}

function refreshButton() {
  const media = current()?.media;
  playback.hidden = stage.dataset.state !== 'ready' || !media?.controls;
  if (playback.hidden) return;
  const paused = media.paused ?? userPaused;
  const label = paused ? page.labels.play : page.labels.pause;
  playback.disabled = page.lockPlayback && transitioning;
  playback.dataset.paused = String(paused);
  playback.setAttribute('aria-label', label);
  playback.title = label;
}

function updateNavigation() {
  for (const button of navigation) {
    button.hidden = projects.length < 2 || stage.dataset.state !== 'ready';
    const direction = Number(button.dataset.direction);
    const label = direction === 1 ? 'Next project' : 'Previous project';
    button.setAttribute('aria-label', `${label}: ${projects[neighbor(direction)]?.data.title || ''}`);
    button.setAttribute('aria-disabled', String(transitioning));
  }
}

function showFailure(text, action = loadProjects, fatal = false) {
  if (fatal) {
    stage.dataset.state = 'error';
    updateNavigation();
    updatePlayback();
  }
  stage.setAttribute('aria-busy', 'false');
  status.hidden = false;
  loader.hidden = true;
  message.classList.remove('sr-only');
  message.textContent = text;
  retry.hidden = false;
  retryAction = action;
}

function ensureReady(item, allowRetry = false) {
  return item.media.prepare(allowRetry, item === current() ? 'high' : 'low');
}

// Shrinks long titles so they stay on one line.
function fitProjectTitles() {
  if (!page.fitTitles) return;
  for (const item of projects) {
    const title = item.element.querySelector('.project__title');
    const available = title.parentElement.getBoundingClientRect().width;
    if (!available) continue;
    // Start from the responsive CSS size so titles can grow again on wider screens.
    title.style.removeProperty('font-size');
    const text = document.createRange();
    text.selectNodeContents(title);
    if (text.getBoundingClientRect().width <= available) continue;
    let small = 0;
    let large = parseFloat(getComputedStyle(title).fontSize);
    // Measure the real uppercase glyphs, including spacing and the loaded font.
    for (let step = 0; step < 12; step++) {
      const size = (small + large) / 2;
      title.style.fontSize = `${size}px`;
      if (text.getBoundingClientRect().width <= available) small = size;
      else large = size;
    }
    title.style.fontSize = `${small}px`;
  }
}

function createProject(data) {
  const element = template.content.firstElementChild.cloneNode(true);
  const link = element.querySelector('.project__link');
  const item = { data, element, link, media: null };
  element.dataset.projectId = data.id;
  link.href = data.url;
  link.setAttribute('aria-label', `View project ${data.title}`);
  link.addEventListener('click', event => {
    if (transitioning || current() !== item) event.preventDefault();
  });
  element.inert = true;
  element.querySelector('h1').textContent = data.title;
  element.querySelector('.project__skills').replaceChildren(...data.skills.map(skill => {
    const tag = document.createElement('li');
    tag.className = 'project__skill';
    tag.textContent = skill;
    return tag;
  }));
  item.media = page.createMedia(element, data, {
    changed: () => { if (current() === item) refreshButton(); },
    failed: text => {
      if (current() === item && stage.dataset.state === 'ready' && !transitioning) showFailure(text);
    },
  });
  return item;
}

function warmNeighbors() {
  for (const index of new Set([neighbor(-1), neighbor(1)])) {
    if (index !== activeIndex) projects[index].media.warm();
  }
}

function paintMask() {
  if (previewIndex === null) return;
  const hidden = ((1 - reveal) * 100).toFixed(4);
  projects[previewIndex].element.style.clipPath = previewDirection === 1
    ? `inset(0 0 0 ${hidden}%)`
    : `inset(0 ${hidden}% 0 0)`;
}

function removePreview() {
  if (previewIndex !== null && previewIndex !== activeIndex) {
    const item = projects[previewIndex];
    item.element.classList.remove('is-preview', 'is-entering');
    item.element.style.removeProperty('clip-path');
  }
  previewIndex = null;
  reveal = 0;
  updatePlayback();
}

function preparePreview(index, direction) {
  if (previewIndex === index && previewDirection === direction) return;
  removePreview();
  previewIndex = index;
  previewDirection = direction;
  projects[index].element.classList.add('is-preview');
  paintMask();
  updatePlayback();
}

function animatePeek() {
  if (peekFrame || transitioning) return;
  let previous = performance.now();
  const tick = now => {
    const elapsed = Math.min(now - previous, 64);
    previous = now;
    reveal += (peekTarget - reveal) * (1 - Math.exp(-elapsed / 75));
    if (Math.abs(peekTarget - reveal) < 0.0002) reveal = peekTarget;
    paintMask();
    if (reveal !== peekTarget) {
      peekFrame = requestAnimationFrame(tick);
    } else {
      peekFrame = 0;
      if (reveal === 0) removePreview();
    }
  };
  peekFrame = requestAnimationFrame(tick);
}

async function requestPreview(direction, depth = 0.13) {
  if (transitioning || reducedMotion.matches || stage.dataset.state !== 'ready') return;
  peekTarget = depth;
  if (hoveredDirection === direction && previewIndex !== null) {
    animatePeek();
    return;
  }
  if (hoveredDirection === direction) return;
  hoveredDirection = direction;
  const version = ++previewVersion;
  const index = neighbor(direction);
  try {
    await ensureReady(projects[index]);
    if (version !== previewVersion || transitioning) return;
    preparePreview(index, direction);
    animatePeek();
  } catch {
    // Keep the current project visible; clicking offers an explicit retry.
  }
}

function closePreview() {
  hoveredDirection = 0;
  previewVersion++;
  if (transitioning) return;
  peekTarget = 0;
  animatePeek();
}

// `released`: a swipe already set the pace, so the wipe only slows down from there.
function expandMask(released = false) {
  if (reducedMotion.matches) {
    reveal = 1;
    paintMask();
    return Promise.resolve();
  }
  const start = performance.now();
  const from = reveal;
  const duration = released ? Math.max(260, 620 * (1 - from)) : 820;
  return new Promise(resolve => {
    const tick = now => {
      const t = Math.min((now - start) / duration, 1);
      const eased = released ? 1 - (1 - t) ** 3 : t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      reveal = from + (1 - from) * eased;
      paintMask();
      if (t < 1) requestAnimationFrame(tick);
      else resolve();
    };
    requestAnimationFrame(tick);
  });
}

async function switchProject(direction, released = false) {
  if (transitioning || projects.length < 2 || stage.dataset.state !== 'ready') return;
  transitioning = true;
  hideViewCursor();
  previewVersion++;
  hoveredDirection = 0;
  cancelAnimationFrame(peekFrame);
  peekFrame = 0;
  status.hidden = true;
  const button = navigation.find(el => Number(el.dataset.direction) === direction);
  button.dataset.loading = 'true';
  updateNavigation();
  updatePlayback();
  const index = neighbor(direction);
  const next = projects[index];
  const outgoing = current();
  try {
    await ensureReady(next, true);
    delete button.dataset.loading;
    preparePreview(index, direction);
    outgoing.element.classList.add('is-leaving');
    next.element.classList.add('is-entering');
    await expandMask(released);
    outgoing.element.classList.remove('is-active', 'is-leaving');
    outgoing.element.setAttribute('aria-hidden', 'true');
    outgoing.element.inert = true;
    outgoing.link.tabIndex = -1;
    outgoing.media.deactivate();
    next.element.classList.remove('is-preview', 'is-entering');
    next.element.classList.add('is-active');
    next.element.style.removeProperty('clip-path');
    next.element.setAttribute('aria-hidden', 'false');
    next.element.inert = false;
    next.link.tabIndex = 0;
    next.media.activate();
    activeIndex = index;
    previewIndex = null;
    reveal = 0;
    warmNeighbors();
    history.replaceState(null, '', `#${next.data.slug}`);
    announcement.textContent = next.data.title;
  } catch (error) {
    removePreview();
    showFailure(error.message, () => switchProject(direction));
  } finally {
    transitioning = false;
    delete button.dataset.loading;
    updateNavigation();
    updatePlayback();
  }
}

async function loadProjects() {
  const version = ++generation;
  request?.abort();
  const controller = new AbortController();
  request = controller;
  previewVersion++;
  cancelAnimationFrame(peekFrame);
  peekFrame = 0;
  hideViewCursor();
  swipe = null;
  projects.forEach(item => item.media.destroy());
  projects = [];
  slides.replaceChildren();
  activeIndex = 0;
  previewIndex = null;
  hoveredDirection = 0;
  reveal = 0;
  transitioning = false;
  stage.dataset.state = 'loading';
  stage.setAttribute('aria-busy', 'true');
  updateNavigation();
  updatePlayback();
  status.hidden = false;
  loader.hidden = false;
  retry.hidden = true;
  message.classList.add('sr-only');
  message.textContent = 'Loading projects…';
  const deadline = setTimeout(() => controller.abort(), 8000);
  try {
    const content = await loadContent(controller.signal);
    clearTimeout(deadline);
    if (version !== generation) return;
    const records = page.select(content);
    if (!records.length) throw new Error('No projects yet.');
    projects = records.map(createProject);
    activeIndex = Math.max(0, projects.findIndex(item => item.data.slug === location.hash.slice(1)));
    slides.replaceChildren(...projects.map(item => item.element));
    fitProjectTitles();
    await Promise.all([ensureReady(current()), fontsReady]);
    if (version !== generation) return;
    fitProjectTitles();
    current().element.classList.add('is-active');
    current().element.setAttribute('aria-hidden', 'false');
    current().element.inert = false;
    current().link.tabIndex = 0;
    history.replaceState(null, '', `#${current().data.slug}`);
    stage.dataset.state = 'ready';
    stage.setAttribute('aria-busy', 'false');
    status.hidden = true;
    updateNavigation();
    current().media.activate();
    updatePlayback();
    // Neighbors must be decoded before the mask exposes them.
    warmNeighbors();
  } catch (error) {
    if (version !== generation) return;
    showFailure(error.name === 'AbortError'
      ? 'Loading is taking too long. Try again.'
      : error.message, loadProjects, true);
  } finally {
    clearTimeout(deadline);
    if (version === generation) void window.PageTransition.reveal();
  }
}

// The menu overlays the edge navigation but remains part of its hover area.
document.addEventListener('pointermove', event => {
  if (event.pointerType !== 'mouse' && event.pointerType !== 'pen') return;
  const overMenu = event.target.closest('.page-menu');
  if (overMenu || event.target.closest('.project__nav')) {
    for (const button of navigation) {
      if (button.hidden) continue;
      const direction = Number(button.dataset.direction);
      const rect = button.getBoundingClientRect();
      // Include the entire menu, even when it extends past the edge on small screens.
      if (overMenu) {
        if (direction !== -1) continue;
      } else if (event.clientX < rect.left || event.clientX > rect.right
        || event.clientY < rect.top || event.clientY > rect.bottom) continue;
      const proximity = direction === 1 ? (event.clientX - rect.left) / rect.width : (rect.right - event.clientX) / rect.width;
      void requestPreview(direction, 0.09 + Math.max(0, Math.min(1, proximity)) * 0.06);
      return;
    }
  }
  if (hoveredDirection) closePreview();
});
document.addEventListener('pointerleave', closePreview);
window.addEventListener('blur', closePreview);

for (const button of navigation) {
  const direction = Number(button.dataset.direction);
  button.addEventListener('focus', () => {
    if (button.matches(':focus-visible')) void requestPreview(direction);
  });
  button.addEventListener('blur', closePreview);
  button.addEventListener('click', () => { void switchProject(direction); });
}

// Touch: the neighbor follows the finger, then finishes the wipe or goes back.
const SWIPE_START = 10;
const SWIPE_DISTANCE = .2;
const SWIPE_SPEED = .25;

// Once the page is zoomed in, one finger moves around it.
let zoomed = false;
window.visualViewport?.addEventListener('resize', () => {
  zoomed = visualViewport.scale > 1.01;
  stage.classList.toggle('is-zoomed', zoomed);
});

function endSwipe(event, cancelled = false) {
  const gesture = swipe;
  if (!gesture || (event && event.pointerId !== gesture.id)) return;
  swipe = null;
  if (!gesture.active) return;
  suppressClickUntil = performance.now() + 400;
  const distance = gesture.lastX - gesture.x;
  const direction = distance < 0 ? 1 : -1;
  const speed = performance.now() - gesture.time > 100 ? 0 : gesture.speed;
  const far = Math.abs(distance) > stage.clientWidth * SWIPE_DISTANCE && speed * -direction >= -SWIPE_SPEED;
  const flicked = speed * -direction > SWIPE_SPEED;
  if (!cancelled && (far || flicked)) void switchProject(direction, true);
  else closePreview();
}

stage.addEventListener('pointerdown', event => {
  if (event.pointerType !== 'touch') return;
  // A second finger is a pinch, never a swipe.
  if (!event.isPrimary) { endSwipe(null, true); return; }
  if (zoomed || transitioning || projects.length < 2 || stage.dataset.state !== 'ready') return;
  if (event.target.closest('.project__playback, .project__retry')) return;
  swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, lastX: event.clientX,
    time: event.timeStamp, speed: 0, active: false, direction: 0 };
});

stage.addEventListener('pointermove', event => {
  const gesture = swipe;
  if (!gesture || event.pointerId !== gesture.id) return;
  const dx = event.clientX - gesture.x;
  if (!gesture.active) {
    const dy = Math.abs(event.clientY - gesture.y);
    if (dy > SWIPE_START && dy > Math.abs(dx)) { swipe = null; return; }
    if (Math.abs(dx) < SWIPE_START) return;
    gesture.active = true;
    stage.setPointerCapture(event.pointerId);
    cancelAnimationFrame(peekFrame);
    peekFrame = 0;
  }
  const elapsed = Math.max(1, event.timeStamp - gesture.time);
  gesture.speed = gesture.speed * .4 + (event.clientX - gesture.lastX) / elapsed * .6;
  gesture.lastX = event.clientX;
  gesture.time = event.timeStamp;
  const direction = dx < 0 ? 1 : -1;
  if (direction !== gesture.direction) {
    gesture.direction = direction;
    const version = ++previewVersion;
    const index = neighbor(direction);
    removePreview();
    void ensureReady(projects[index]).then(() => {
      if (version !== previewVersion || swipe !== gesture || reducedMotion.matches) return;
      preparePreview(index, direction);
      followSwipe();
    }, () => { /* The release offers an explicit retry. */ });
  }
  followSwipe();
});

function followSwipe() {
  if (previewIndex === null || !swipe?.active) return;
  reveal = Math.min(1, Math.abs(swipe.lastX - swipe.x) / stage.clientWidth);
  paintMask();
}

stage.addEventListener('pointerup', event => endSwipe(event));
stage.addEventListener('pointercancel', event => endSwipe(event, true));
stage.addEventListener('click', event => {
  if (performance.now() > suppressClickUntil) return;
  event.preventDefault();
  event.stopPropagation();
}, true);

document.addEventListener('keydown', event => {
  if (window.PageTransition.busy) return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.target.isContentEditable) return;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    void switchProject(event.key === 'ArrowRight' ? 1 : -1);
  }
});

playback.addEventListener('click', () => {
  // A blocked autoplay shows a paused media: the button then starts it.
  userPaused = !(current().media.paused ?? userPaused);
  updatePlayback();
});

retry.addEventListener('click', () => { void retryAction(); });

reducedMotion.addEventListener('change', () => {
  userPaused = reducedMotion.matches;
  closePreview();
  updatePlayback();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hideViewCursor();
    closePreview();
  }
  updatePlayback();
});

window.addEventListener('pagehide', () => {
  stopViewCursor();
  current()?.media.deactivate();
});

window.addEventListener('pageshow', event => {
  if (event.persisted && stage.dataset.state === 'ready') {
    const item = current();
    item.media.activate();
    void ensureReady(item).then(updatePlayback, error => showFailure(error.message));
  }
});

export function startCarousel(options) {
  page = options;
  void loadProjects();
}
