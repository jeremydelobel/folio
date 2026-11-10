// The CMS export inlines each page's data in <script id="cms-data">, so no request
// stands between the HTML and the first media. The public manifest is the fallback.
const AV1_TYPE = 'video/mp4; codecs="av01.0.08M.08"';
// A 1×1, 8-bit AVIF: decoding it tells whether this browser displays AVIF.
const AVIF_PROBE = 'data:image/avif;base64,AAAAHGZ0eXBhdmlmAAAAAG1pZjFhdmlmbWlhZgAAANZtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAAA5waXRtAAAAAAABAAAAImlsb2MAAAAAREAAAQABAAAAAAD6AAEAAAAAAAAAFwAAACNpaW5mAAAAAAABAAAAFWluZmUCAAAAAAEAAGF2MDEAAAAAVmlwcnAAAAA4aXBjbwAAAAxhdjFDgQAMAAAAABRpc3BlAAAAAAAAAAEAAAABAAAAEHBpeGkAAAAAAwgICAAAABZpcG1hAAAAAAAAAAEAAQOBAgMAAAAfbWRhdBIACggYAAYICGg0IDIJGAAKKKKEAAVI';

let formats;

// Resolved once per page: which image and video formats this device handles well.
export function mediaFormats() {
  formats ??= Promise.all([supportsAvif(), supportsAv1()]).then(([avif, av1]) => ({ avif, av1 }));
  return formats;
}

function supportsAvif() {
  return new Promise(resolve => {
    const image = new Image();
    image.onload = () => resolve(image.naturalWidth > 0);
    image.onerror = () => resolve(false);
    image.src = AVIF_PROBE;
  });
}

async function supportsAv1() {
  try {
    if (!document.createElement('video').canPlayType(AV1_TYPE) || !navigator.mediaCapabilities) return false;
    const info = await navigator.mediaCapabilities.decodingInfo({
      type: 'file',
      video: { contentType: AV1_TYPE, width: 1920, height: 1080, bitrate: 2_500_000, framerate: 25 },
    });
    // Software AV1 decoding can stutter on modest devices: H.264 stays smoother there.
    return Boolean(info.supported && info.smooth && info.powerEfficient);
  } catch {
    return false;
  }
}

// Data saver or a slow connection: always the lighter video.
export function constrainedNetwork() {
  const connection = navigator.connection;
  return Boolean(connection?.saveData || /^(slow-2g|2g|3g)$/.test(connection?.effectiveType || ''));
}

// The lightest source that stays sharp in `element`, which covers its box (object-fit: cover).
export function videoSource(video, element) {
  if (!video) return '';
  const sources = video.sources?.length ? video.sources : [video];
  const box = element?.getBoundingClientRect();
  const width = box?.width || innerWidth;
  const height = box?.height || innerHeight;
  const ratio = video.width && video.height ? video.width / video.height : 16 / 9;
  const needed = Math.max(height, width / ratio) * Math.min(devicePixelRatio || 1, 1.5);
  const limit = constrainedNetwork() || needed <= 830 ? 720 : Infinity;
  const fitting = sources.filter(source => source.height <= limit);
  const pick = (list, larger) => list.reduce((best, source) =>
    (larger ? source.height > best.height : source.height < best.height) ? source : best);
  return (fitting.length ? pick(fitting, true) : pick(sources, false)).url;
}

async function readManifest(signal) {
  const inline = document.getElementById('cms-data');
  if (inline) {
    try {
      return JSON.parse(inline.textContent);
    } catch {
      // A damaged block falls back to the public manifest.
    }
  }
  const response = await fetch('/content/cms/manifest.json', { cache: 'no-cache', signal });
  if (!response.ok) throw new Error('Le contenu du portfolio est indisponible. Réessaie.');
  return response.json();
}

// Point the usual variant names at their AVIF versions, so every page script benefits.
function preferAvif(item) {
  const variants = { ...item.variants };
  for (const key of ['small', 'large', 'poster']) {
    if (variants[`${key}Avif`]) variants[key] = variants[`${key}Avif`];
  }
  return { ...item, variants };
}

function videoOf(item, av1) {
  const variants = item?.variants;
  if (!variants?.video) return null;
  const candidates = av1 && variants.videoAv1
    ? [variants.videoAv1, variants.videoAv1720]
    : [variants.video, variants.video720];
  const sources = candidates.filter(Boolean).map(source => ({ ...source, type: source.mimeType }));
  return { ...variants.video, type: variants.video.mimeType, sources, poster: variants.poster?.url || '' };
}

export async function loadContent(signal) {
  const [manifest, { avif, av1 }] = await Promise.all([readManifest(signal), mediaFormats()]);
  if (manifest.version !== 1 || !Array.isArray(manifest.media) ||
      !Array.isArray(manifest.projects) || !Array.isArray(manifest.collaborations)) {
    throw new Error('Le contenu du portfolio est invalide.');
  }
  const media = new Map(manifest.media.map(item => [item.id, avif ? preferAvif(item) : item]));
  // Preserve the CMS library order for navigation through enlarged photos.
  const photos = manifest.photos.map(id => media.get(id));
  const projects = manifest.projects.slice().reverse().map(record => ({
    ...record,
    url: record.url,
    photos: photos.filter(photo => photo?.projectId === record.id).map((photo, order) => ({
      ...photo,
      order,
      ...dimensions(photo),
      prepared: Boolean(photo.variants.small && photo.variants.large),
    })),
    showcase: record.showcase.map(id => media.get(id)).filter(Boolean).map(photo => ({
      id: photo.id, ...photo.variants.large,
    })),
  }));
  const videos = manifest.collaborations.slice().reverse().map(record => {
    const video = videoOf(media.get(record.videoId), av1);
    return {
      ...record,
      url: record.url,
      photos: record.images.map(id => media.get(id)).filter(Boolean).map((image, order) => ({
        ...image, order, ...dimensions(image), prepared: Boolean(image.variants.small && image.variants.large),
      })),
      // The video's own first frame, so the poster turns seamlessly into playback.
      poster: video?.poster || media.get(record.images[0])?.variants.large?.url || '',
      video,
    };
  });
  const showcaseVideo = videoOf(media.get(manifest.videoShowcaseId), av1);
  return { manifest, media, projects, videos, showcaseVideo };
}

function dimensions(media) {
  const variant = media.variants.large || media.variants.small;
  return { width: variant?.width, height: variant?.height };
}
