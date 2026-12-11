export const platformDetails = {
  instagram: { name: 'Instagram', image: 'Feed photo', video: 'Reel', story: 'Story', authorization: 'Instagram professional account with publishing permission' },
  facebook: { name: 'Facebook Page', image: 'Page photo', video: 'Reel or Page video', story: 'Story', authorization: 'Facebook Page with content access and publishing permission' },
  threads: { name: 'Threads', image: 'Image post', video: 'Video post', authorization: 'Threads account with publishing permission' },
  x: { name: 'X', image: 'Image post', video: 'Video post', authorization: 'Manual posting under the current budget' },
  youtube: { name: 'YouTube', image: null, video: 'Short', authorization: 'YouTube channel with upload permission' },
};

export function operationsOf(library) {
  return {
    stopped: library.operations?.stopped === true,
    platforms: Object.fromEntries(Object.keys(platformDetails).map(key => [key, library.operations?.platforms?.[key] !== false])),
  };
}

export function logOperation(library, event) {
  library.operationLog = [{ at: new Date().toISOString(), event }, ...(library.operationLog ?? [])].slice(0, 40);
}

export function needsInstagramPhoto(contentType, media) {
  const ratio = media.width / media.height;
  return contentType === 'image/png' || media.bytes > 8 * 1024 * 1024 || ratio < 0.8 || ratio > 1.91;
}

export function deliveryRoutes(job) {
  const keys = job.destination === 'all' || !job.destination ? Object.keys(platformDetails) : [job.destination];
  if (job.source === 'story') {
    return keys.filter(key => platformDetails[key]?.story).map(key => ({
      key, format: platformDetails[key].story, reason: '', adaptation: null, mode: 'api',
      ...(key === 'instagram' ? { mediaType: 'STORIES' } : {}),
    }));
  }
  return keys.map(key => {
    const details = platformDetails[key];
    let format = details?.[job.type];
    const video = job.type === 'video';
    const media = job.mediaInfo ?? {};
    if (key === 'facebook' && video) {
      const frameRateFits = media.fps ? media.fps >= 24 && media.fps <= 60 : job.source === 'routine';
      const codecFits = media.codec ? ['h264', 'hevc', 'vp9', 'av1'].includes(media.codec) : job.source === 'routine';
      const reel = media.width * 16 === media.height * 9 && media.width >= 540 &&
        media.duration >= 3 && media.duration <= 90 && frameRateFits && codecFits;
      format = reel ? 'Reel' : 'Page video';
    }
    let reason = '';
    if (!format) reason = key === 'youtube' ? 'YouTube Shorts needs a video.' : 'This platform does not accept this media type.';
    else if (media.missing) reason = 'The uploaded media is unavailable.';
    else if (key === 'instagram' && video && (media.duration < 3 || media.duration > 900)) reason = 'Instagram Reels needs a video between 3 seconds and 15 minutes.';
    else if (key === 'instagram' && !video && needsInstagramPhoto(job.contentType, media) && !job.instagramPhoto) reason = 'No compatible JPEG is available for Instagram.';
    else if (key === 'youtube' && media.width > media.height) reason = 'YouTube Shorts needs a square or vertical video.';
    else if (key === 'youtube' && media.duration > 180) reason = 'This video exceeds the three-minute Shorts limit.';
    else if (key === 'threads' && video && media.duration > 300) reason = 'This video exceeds the five-minute Threads limit.';
    else if (key === 'threads' && !video && media.bytes > 8 * 1024 * 1024) reason = 'This image exceeds the Threads image size limit.';
    else if (key === 'facebook' && !video && media.bytes > 10_000_000) reason = 'This image exceeds the Facebook Page photo limit of 10 MB.';
    else if (key === 'x' && !video && media.bytes > 5 * 1024 * 1024) reason = 'This image exceeds the X image size limit.';
    else if (video && (key === 'instagram' || key === 'threads') &&
      (media.width > 1920 || (media.fps && (media.fps < 23 || media.fps > 60)) ||
        (media.codec && !['h264', 'hevc'].includes(media.codec)))) reason = 'This destination needs compatible H.264 or HEVC video, 23–60 fps, up to 1920 pixels wide.';
    const adaptation = key === 'instagram' && job.instagramPhoto ? 'jpeg' : null;
    return { key, format, reason, adaptation, mode: key === 'x' ? 'manual' : 'api' };
  });
}
