import { startCarousel } from '/rsrc/carousel/carousel.js?v=20261223';
import { Showcase } from './showcase.js?v=20261223';

startCarousel({
  select: content => content.projects,
  createMedia: (element, data) => new Showcase(element.querySelector('.project__photos'), data.showcase),
  labels: { play: 'Play slideshow', pause: 'Pause slideshow' },
  // The fade of the outgoing slideshow is paused during a transition.
  lockPlayback: true,
});
