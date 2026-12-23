import { startCarousel } from '/rsrc/carousel/carousel.js?v=20261223';
import { beginMediaLoad } from '/rsrc/js/media-loading.js';
import { videoSource } from '/rsrc/js/cms.js?v=20261223';

const UNAVAILABLE = 'This video is unavailable. Try again.';

class SlideVideo {
  constructor(element, data, { changed, failed }) {
    this.source = data.video;
    this.video = element.querySelector('video');
    this.video.muted = true;
    this.controls = Boolean(this.source);
    this.ready = null;
    this.failed = false;
    this.changed = changed;
    this.video.addEventListener('playing', changed);
    this.video.addEventListener('pause', changed);
    this.video.addEventListener('error', () => failed(UNAVAILABLE));
  }

  get paused() { return this.video.paused; }

  prepare(retry = false) {
    if (!this.source || this.video.readyState >= 2) return Promise.resolve();
    if (this.ready && !(retry && this.failed)) return this.ready;
    this.failed = false;
    this.ready = this.load().catch(error => {
      this.failed = true;
      throw error;
    });
    return this.ready;
  }

  load() {
    const { video } = this;
    const loading = beginMediaLoad(video.parentElement);
    if (!video.canPlayType(this.source.type)) {
      loading.fail();
      return Promise.reject(new Error('Your browser does not support this video.'));
    }
    return new Promise((resolve, reject) => {
      const events = new AbortController();
      const finish = error => {
        if (events.signal.aborted) return;
        events.abort();
        clearTimeout(deadline);
        if (error) { loading.fail(); reject(error); }
        else { loading.ready(); resolve(); }
      };
      const ready = () => { if (video.readyState >= 2) finish(); };
      const deadline = setTimeout(() => finish(new Error('This video is taking too long to load. Try again.')), 15000);
      video.addEventListener('loadeddata', ready, { signal: events.signal });
      video.addEventListener('canplay', ready, { signal: events.signal });
      video.addEventListener('error', () => finish(new Error(UNAVAILABLE)), { signal: events.signal });
      video.src = videoSource(this.source, video);
      video.load();
    });
  }

  update({ visible, playing }) {
    if (!this.source) return;
    if (!visible || !playing) this.video.pause();
    // A blocked autoplay leaves the manual play control available.
    else if (this.video.paused) this.video.play().catch(() => {}).finally(this.changed);
  }

  warm() { void this.prepare().catch(() => {}); }
  activate() {}
  deactivate() { this.video.pause(); }

  destroy() {
    this.video.pause();
    this.video.removeAttribute('src');
    this.video.load();
  }
}

startCarousel({
  select: content => content.videos,
  createMedia: (element, data, events) => new SlideVideo(element, data, events),
  labels: { play: 'Play video', pause: 'Pause video' },
  fitTitles: true,
});
