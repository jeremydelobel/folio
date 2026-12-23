import { loadMediaImage, cancelImageLoad } from "/rsrc/js/media-loading.js";
import { Gallery } from "./gallery.js?v=20261223";
import { ProjectMetadata } from "./metadata.js?v=20261223";
import { ProjectVideo } from "./video.js?v=20261223";
import { loadContent } from "/rsrc/js/cms.js?v=20261223";

const isVideo = document.body.dataset.category === "video";
const main = document.querySelector("main");
const backNavigation = document.querySelector(".project__navigation");
const header = document.querySelector(".project__header");
const title = document.querySelector(".project__title");
const skills = document.querySelector(".project__skills");
const metadata = document.querySelector(".project__meta");
const details = new ProjectMetadata(metadata, isVideo);
const hero = isVideo ? new ProjectVideo(document.querySelector(".project__hero")) : null;
const stills = document.querySelector(".project__stills");
const footer = document.querySelector(".contact");
const container = document.querySelector(".gallery");
const status = document.querySelector(".status");
const message = document.querySelector(".status__message");
const loader = document.querySelector(".status__loader");
const retry = status.querySelector(".status__retry");
const dialog = document.querySelector(".lightbox");
const stage = document.querySelector(".lightbox__stage");
const slide = document.querySelector(".lightbox__slide");
const enlarged = document.querySelector(".lightbox__image");
const lightboxMedia = document.querySelector(".lightbox__media");
const close = document.querySelector(".lightbox__close");
const photoNavigation = [...document.querySelectorAll(".lightbox__nav")];
const photoAnnouncement = document.querySelector(".lightbox__announcement");
// The project selector uses an 820 ms cubic wipe; photos run at 1.5× speed.
const PHOTO_WIPE_DURATION = 820 / 1.5;
const photoCache = new Map();
let photos = [], requestedPhotoIndex = 0, photoDirection = 1;
let switchingPhoto = false, finishPhotoTransition;
let photoSwipe = null, suppressClickUntil = 0;
let gallery, project, activePhoto, origin, savedScroll;
let request, lightboxRevision = 0;
let closingAnimation, closingPhotoAnimation;

function fitTitle() {
  if (!header || header.hidden) return;
  // Start from the responsive CSS size so a wider screen can grow it again.
  title.style.removeProperty("font-size");
  const available = title.clientWidth;
  const needed = title.scrollWidth;
  if (available > 0 && needed > available) {
    const size = parseFloat(getComputedStyle(title).fontSize);
    title.style.fontSize = `${size * (available - 1) / needed}px`;
  }
}

function showStatus(text, canRetry = false) {
  status.hidden = false;
  loader.hidden = true;
  message.classList.remove("sr-only");
  message.textContent = text;
  retry.hidden = !canRetry;
  main.setAttribute("aria-busy", "false");
}

async function load() {
  request?.abort();
  request = new AbortController();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
  gallery?.destroy();
  gallery = null;
  hero?.reset();
  backNavigation.hidden = false;
  metadata.hidden = footer.hidden = container.hidden = true;
  metadata.replaceChildren();
  if (header) header.hidden = true;
  if (stills) stills.hidden = true;
  status.hidden = loader.hidden = false;
  retry.hidden = true;
  message.classList.add("sr-only");
  message.textContent = "Loading project…";
  main.setAttribute("aria-busy", "true");
  try {
    const id = document.body.dataset.projectId;
    const content = await loadContent(signal);
    project = (isVideo ? content.videos : content.projects).find(item => item.id === id);
    if (!project) throw new Error("This project could not be found.");
    backNavigation.querySelector("a").href = `${isVideo ? '/video' : '/photography'}#${project.slug}`;
    document.title = `Jérémy Delobel | ${project.title}`;
    details.render(project);
    footer.hidden = false;
    hero?.load(project);
    if (header) {
      title.textContent = project.title;
      skills.replaceChildren(...project.skills.map(skill => {
        const tag = document.createElement("li");
        tag.className = "project__skill";
        tag.textContent = skill;
        return tag;
      }));
      header.hidden = false;
      fitTitle();
    }
    status.hidden = true;
    main.setAttribute("aria-busy", "false");
    photos = project.photos.filter(photo => photo.prepared);
    if (!photos.length) {
      if (!isVideo) showStatus(project.photos.length ? "The images of this project are unavailable." : "This project has no images yet.", true);
      return;
    }
    container.hidden = false;
    if (stills) stills.hidden = false;
    gallery = new Gallery(container, photos, project.title, openPhoto, {
      rows: isVideo ? 1 : 2,
      shuffle: !isVideo,
      wheel: !isVideo,
      speed: isVideo ? 24 : 12,
    });
    // Lay out and decode the first visible rows behind the black curtain.
    // Off-screen photos are lazy: they never load under the curtain, so waiting
    // for them only held every project page until the deadline.
    gallery.layout();
    let imageDeadline;
    const visibleImages = [...container.querySelectorAll("img")].filter(image => image.loading !== "lazy");
    await Promise.race([
      Promise.all(visibleImages.map(image => image.decode().catch(() => {}))),
      new Promise(resolve => { imageDeadline = setTimeout(resolve, 3000); }),
    ]);
    clearTimeout(imageDeadline);
  } catch (error) {
    if (error.name === "AbortError") return;
    showStatus(error.name === "TimeoutError" ? "Loading is taking too long. Try again." :
      error instanceof TypeError ? "The portfolio is unavailable. Try again." : error.message, true);
  } finally {
    void window.PageTransition.reveal();
  }
}

function fitPhoto() {
  if (!dialog.open || !activePhoto) return;
  for (const media of stage.querySelectorAll(".lightbox__media")) {
    const image = media.querySelector("img");
    const ratio = Number(image.getAttribute("width")) / Number(image.getAttribute("height"));
    const width = Math.min(stage.clientWidth, stage.clientHeight * ratio);
    media.style.width = image.style.width = `${width}px`;
    media.style.height = image.style.height = `${width / ratio}px`;
  }
  const photoBounds = lightboxMedia.getBoundingClientRect();
  const dialogBounds = dialog.getBoundingClientRect();
  dialog.style.setProperty("--lightbox-space-left", `${photoBounds.left - dialogBounds.left}px`);
  dialog.style.setProperty("--lightbox-space-right", `${dialogBounds.right - photoBounds.right}px`);
}

function preparePhoto(photo, priority = "low") {
  if (photoCache.has(photo.id)) return photoCache.get(photo.id).promise;
  const image = new Image();
  image.decoding = "async";
  image.fetchPriority = priority;
  const surface = document.createElement("div");
  const load = source => new Promise((resolve, reject) => {
    loadMediaImage(image, surface, source, {
      onReady: () => resolve(image),
      onError: () => {
        cancelImageLoad(image);
        reject(new Error("This photo is unavailable. Try again."));
      },
    });
  });
  const entry = { image, promise: null };
  photoCache.set(photo.id, entry);
  entry.promise = load(photo.variants.large.url).catch(() => {
    if (photoCache.get(photo.id) !== entry) throw new DOMException("Loading cancelled", "AbortError");
    return load(photo.variants.small.url);
  }).catch(error => {
    if (photoCache.get(photo.id) === entry) photoCache.delete(photo.id);
    throw error;
  });
  return entry.promise;
}

function warmPhotoNeighbors() {
  const index = photos.indexOf(activePhoto);
  const neighbors = new Set([-1, 1].map(direction => photos[(index + direction + photos.length) % photos.length]));
  const keep = new Set([activePhoto.id, ...[...neighbors].map(photo => photo.id)]);
  for (const [id, entry] of photoCache) {
    if (keep.has(id)) continue;
    cancelImageLoad(entry.image);
    entry.image.removeAttribute("src");
    photoCache.delete(id);
  }
  for (const photo of neighbors) {
    if (photo !== activePhoto) void preparePhoto(photo).catch(() => {});
  }
}

function openPhoto(photo, source, image) {
  if (dialog.open) return;
  ++lightboxRevision;
  activePhoto = photo;
  requestedPhotoIndex = photos.indexOf(photo);
  slide.classList.add("is-opening");
  photoAnnouncement.textContent = "";
  for (const button of photoNavigation) button.hidden = photos.length < 2;
  // Moving rows recycle their buttons while the lightbox is open. Restore
  // focus to a stable element, never to a button now showing a different photo.
  origin = source.classList.contains("rail") ? source : container;
  describePhoto(photo);
  loadMediaImage(enlarged, lightboxMedia, image?.naturalWidth ? image.currentSrc : photo.variants.small.url);
  savedScroll = { x: scrollX, y: scrollY };
  dialog.showModal();
  fitPhoto();
  close.focus({ preventScroll: true });
  sharpenPhoto();
  warmPhotoNeighbors();
}

function describePhoto(photo) {
  enlarged.alt = `${project.title} — photo ${photo.order + 1}`;
  enlarged.width = photo.width;
  enlarged.height = photo.height;
}

function showPhoto(photo, source) {
  cancelImageLoad(enlarged);
  enlarged.src = source;
  describePhoto(photo);
  lightboxMedia.dataset.mediaState = "ready";
  activePhoto = photo;
  fitPhoto();
}

// Replace the thumbnail with the large version once it is decoded.
function sharpenPhoto() {
  const revision = lightboxRevision, photo = activePhoto;
  void preparePhoto(photo, "high").then(image => {
    if (dialog.open && revision === lightboxRevision) showPhoto(photo, image.src);
  }).catch(() => {});
}

// Shows `photo` over the current one under complementary masks. The wipe can follow a finger
// with paint(), then settle(1) keeps the new photo and settle(0) returns to the previous one.
function wipePhoto(photo, image, direction) {
  const previous = { photo: activePhoto, source: enlarged.src };
  const outgoing = document.createElement("div");
  outgoing.className = "lightbox__slide is-switching";
  outgoing.setAttribute("aria-hidden", "true");
  outgoing.append(lightboxMedia.cloneNode(true));
  stage.prepend(outgoing);
  slide.classList.remove("is-opening");
  slide.classList.add("is-switching");
  showPhoto(photo, image.src);
  let reveal = 0, frame = 0;
  const paint = value => {
    reveal = value;
    const hidden = (1 - reveal) * 100;
    // Complementary masks also clear the old image outside a new portrait.
    slide.style.clipPath = direction === 1 ? `inset(0 0 0 ${hidden}%)` : `inset(0 ${hidden}% 0 0)`;
    outgoing.style.clipPath = direction === 1 ? `inset(0 ${reveal * 100}% 0 0)` : `inset(0 0 0 ${reveal * 100}%)`;
  };
  const clear = () => {
    cancelAnimationFrame(frame);
    outgoing.remove();
    slide.style.removeProperty("clip-path");
    slide.classList.remove("is-switching");
    finishPhotoTransition = null;
  };
  const restore = () => {
    clear();
    if (dialog.open) showPhoto(previous.photo, previous.source);
  };
  const settle = target => new Promise(resolve => {
    const from = reveal, start = performance.now();
    // After a swipe, only slow down from the position of the finger.
    const duration = from ? Math.max(180, PHOTO_WIPE_DURATION * Math.abs(target - from)) : PHOTO_WIPE_DURATION;
    const finish = () => {
      if (target) clear();
      else restore();
      resolve();
    };
    finishPhotoTransition = finish;
    const tick = now => {
      const t = Math.min((now - start) / duration, 1);
      const eased = from ? 1 - (1 - t) ** 3 : t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      paint(from + (target - from) * eased);
      if (t < 1 && !gallery.reduced) frame = requestAnimationFrame(tick);
      else finish();
    };
    if (gallery.reduced) finish();
    else frame = requestAnimationFrame(tick);
  });
  finishPhotoTransition = clear;
  paint(0);
  return { paint, settle, restore };
}

async function advancePhoto() {
  if (switchingPhoto || closingAnimation || !dialog.open || photos[requestedPhotoIndex] === activePhoto) return;
  switchingPhoto = true;
  const photo = photos[requestedPhotoIndex];
  const direction = photoDirection;
  const revision = ++lightboxRevision;
  const button = photoNavigation.find(button => Number(button.dataset.direction) === direction);
  button.dataset.loading = "true";
  photoAnnouncement.textContent = "";
  try {
    const image = await preparePhoto(photo, "high");
    if (!dialog.open || revision !== lightboxRevision) return;
    delete button.dataset.loading;
    await wipePhoto(photo, image, direction).settle(1);
    if (revision !== lightboxRevision) return;
    photoAnnouncement.textContent = enlarged.alt;
    warmPhotoNeighbors();
  } catch (error) {
    if (revision !== lightboxRevision) return;
    if (photos[requestedPhotoIndex] === photo) requestedPhotoIndex = photos.indexOf(activePhoto);
    photoAnnouncement.textContent = error.message;
  } finally {
    if (revision === lightboxRevision) {
      delete button.dataset.loading;
      switchingPhoto = false;
      void advancePhoto();
    }
  }
}

function switchPhoto(direction) {
  if (!dialog.open || closingAnimation || photos.length < 2) return;
  requestedPhotoIndex = (requestedPhotoIndex + direction + photos.length) % photos.length;
  photoDirection = direction;
  void advancePhoto();
}

// Touch: the next photo follows the finger, then completes its wipe or goes back.
const SWIPE_START = 10;
const SWIPE_DISTANCE = .2;
const SWIPE_SPEED = .25;
const zoomedIn = () => (window.visualViewport?.scale || 1) > 1.01;

function movePhotoSwipe(event) {
  const gesture = photoSwipe;
  if (!gesture || event.pointerId !== gesture.id) return;
  const dx = event.clientX - gesture.x;
  if (!gesture.active) {
    const dy = Math.abs(event.clientY - gesture.y);
    if (dy > SWIPE_START && dy > Math.abs(dx)) { photoSwipe = null; return; }
    if (Math.abs(dx) < SWIPE_START) return;
    gesture.active = true;
    // During a change, the gesture only asks for the photo after it.
    gesture.queued = switchingPhoto;
    // Arrows and keys wait for the end of the gesture.
    switchingPhoto = true;
    dialog.setPointerCapture(event.pointerId);
  }
  const elapsed = Math.max(1, event.timeStamp - gesture.time);
  gesture.speed = gesture.speed * .4 + (event.clientX - gesture.lastX) / elapsed * .6;
  gesture.lastX = event.clientX;
  gesture.time = event.timeStamp;
  const direction = dx < 0 ? 1 : -1;
  if (direction !== gesture.direction) {
    gesture.wipe?.restore();
    gesture.wipe = null;
    gesture.direction = direction;
    if (gesture.queued) return;
    ++lightboxRevision;
    const photo = photos[(photos.indexOf(activePhoto) + direction + photos.length) % photos.length];
    void preparePhoto(photo, "high").then(image => {
      if (photoSwipe !== gesture || gesture.direction !== direction || gesture.wipe || gallery.reduced) return;
      gesture.wipe = wipePhoto(photo, image, direction);
      paintPhotoSwipe(gesture);
    }).catch(() => {});
  }
  paintPhotoSwipe(gesture);
}

function paintPhotoSwipe(gesture) {
  gesture.wipe?.paint(Math.min(1, Math.abs(gesture.lastX - gesture.x) / stage.clientWidth));
}

async function endPhotoSwipe(cancelled = false) {
  const gesture = photoSwipe;
  photoSwipe = null;
  if (!gesture?.active) return;
  suppressClickUntil = performance.now() + 400;
  const { direction, wipe } = gesture;
  const distance = Math.abs(gesture.lastX - gesture.x);
  const speed = (performance.now() - gesture.time > 100 ? 0 : gesture.speed) * -direction;
  const keep = !cancelled && (speed > SWIPE_SPEED || (distance > stage.clientWidth * SWIPE_DISTANCE && speed >= -SWIPE_SPEED));
  if (gesture.queued) {
    if (keep) switchPhoto(direction);
    return;
  }
  if (!wipe) {
    // The photo is still loading, or motion is reduced: use the regular change.
    switchingPhoto = false;
    if (keep) switchPhoto(direction);
    else sharpenPhoto();
    return;
  }
  const revision = lightboxRevision;
  await wipe.settle(keep ? 1 : 0);
  if (revision !== lightboxRevision) return;
  if (keep) {
    requestedPhotoIndex = photos.indexOf(activePhoto);
    photoAnnouncement.textContent = enlarged.alt;
  } else sharpenPhoto();
  warmPhotoNeighbors();
  switchingPhoto = false;
  void advancePhoto();
}

function closePhoto() {
  if (!dialog.open || closingAnimation) return;
  ++lightboxRevision;
  if (gallery.reduced) {
    dialog.close();
    return;
  }
  // Start at the current appearance, including when closing during the reveal.
  const opacity = getComputedStyle(dialog).opacity;
  const transform = getComputedStyle(enlarged).transform;
  const timing = { duration: 320, easing: "cubic-bezier(.22,.61,.36,1)", fill: "forwards" };
  closingAnimation = dialog.animate([{ opacity }, { opacity: 0 }], timing);
  closingPhotoAnimation = enlarged.animate([{ transform }, { transform: "scale(.98)" }], timing);
  closingAnimation.finished.then(() => {
    if (dialog.open) dialog.close();
  }, () => {});
}

function restorePage() {
  ++lightboxRevision;
  finishPhotoTransition?.();
  switchingPhoto = false;
  photoSwipe = null;
  for (const button of photoNavigation) delete button.dataset.loading;
  for (const entry of photoCache.values()) {
    cancelImageLoad(entry.image);
    entry.image.removeAttribute("src");
  }
  photoCache.clear();
  closingAnimation?.cancel();
  closingPhotoAnimation?.cancel();
  closingAnimation = closingPhotoAnimation = null;
  activePhoto = null;
  window.scrollTo({ left: savedScroll.x, top: savedScroll.y, behavior: "instant" });
  if (origin?.isConnected) origin.focus({ preventScroll: true });
  cancelImageLoad(enlarged);
  enlarged.removeAttribute("src");
  origin = null;
}

close.addEventListener("click", closePhoto);
for (const button of photoNavigation) {
  button.addEventListener("click", () => switchPhoto(Number(button.dataset.direction)));
}
dialog.addEventListener("click", event => {
  if (event.target === dialog || event.target === stage || event.target.classList.contains("lightbox__slide")) closePhoto();
});
dialog.addEventListener("click", event => {
  if (performance.now() > suppressClickUntil) return;
  event.preventDefault();
  event.stopPropagation();
}, true);
dialog.addEventListener("pointerdown", event => {
  if (event.pointerType !== "touch") return;
  // A second finger is a pinch, never a swipe.
  if (!event.isPrimary) { void endPhotoSwipe(true); return; }
  if (photos.length < 2 || closingAnimation || zoomedIn()) return;
  photoSwipe = { id: event.pointerId, x: event.clientX, y: event.clientY, lastX: event.clientX,
    time: event.timeStamp, speed: 0, active: false, direction: 0, wipe: null };
});
dialog.addEventListener("pointermove", movePhotoSwipe);
dialog.addEventListener("pointerup", event => { if (event.pointerId === photoSwipe?.id) void endPhotoSwipe(); });
dialog.addEventListener("pointercancel", event => { if (event.pointerId === photoSwipe?.id) void endPhotoSwipe(true); });
dialog.addEventListener("cancel", event => {
  event.preventDefault();
  closePhoto();
});
dialog.addEventListener("close", restorePage);
// Keep the document and its scrollbar in place while the modal owns input.
window.addEventListener("wheel", event => {
  if (dialog.open && !event.ctrlKey && !event.metaKey) event.preventDefault();
}, { passive: false });
window.addEventListener("touchmove", event => {
  // Zoomed in, one finger moves around the photo.
  if (dialog.open && event.touches.length === 1 && !zoomedIn()) event.preventDefault();
}, { passive: false });
document.addEventListener("keydown", event => {
  if (!dialog.open) return;
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    switchPhoto(event.key === "ArrowRight" ? 1 : -1);
    return;
  }
  const scrollKeys = ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"];
  if (scrollKeys.includes(event.key) || (event.key === " " && !event.target.closest("button"))) {
    event.preventDefault();
  }
});
window.addEventListener("scroll", () => {
  // Also hold position if the native scrollbar is dragged or clicked.
  if (dialog.open && (scrollX !== savedScroll.x || scrollY !== savedScroll.y)) {
    window.scrollTo({ left: savedScroll.x, top: savedScroll.y, behavior: "instant" });
  }
});
window.addEventListener("resize", fitPhoto);
window.addEventListener("resize", fitTitle);
// Only width changes trigger fitting, avoiding a loop when fitting changes
// the header's height. Refit once the final font replaces its fallback too.
let titleContainerWidth = 0;
const titleResize = new ResizeObserver(([entry]) => {
  if (entry.contentRect.width === titleContainerWidth) return;
  titleContainerWidth = entry.contentRect.width;
  fitTitle();
});
if (header) titleResize.observe(header);
document.fonts.addEventListener("loadingdone", fitTitle);
void document.fonts.ready.then(fitTitle);
window.visualViewport?.addEventListener("resize", fitPhoto);
retry.addEventListener("click", load);
window.addEventListener("pagehide", () => gallery?.stop());
window.addEventListener("pageshow", () => gallery?.wake());
load();
