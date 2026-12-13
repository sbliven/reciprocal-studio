// Frame-exact loop video: frame i is rendered offscreen at t = i·L/F
// (i = 0…F−1, F = round(fps·L)), so frame F would equal frame 0 and the file
// loops seamlessly. Frames are encoded with WebCodecs VideoEncoder and muxed
// into WebM with webm-muxer. No wall clock is involved.

import { Muxer, ArrayBufferTarget } from 'webm-muxer';

export const CODECS = {
  vp9: { label: 'VP9', webcodecs: 'vp09.00.40.08', mux: 'V_VP9' }, // level picked by size below
  vp8: { label: 'VP8', webcodecs: 'vp8', mux: 'V_VP8' },
};

export const hasWebCodecs = () => typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';

export function loopFrames(fps, loop) { return Math.max(1, Math.round(fps * loop)); }

/**
 * Encode one loop. `renderFrame(t)` must resolve to {width, height, data: RGBA top-down}.
 * Returns {bytes: Uint8Array, frames, mime, codec, firstFrame}.
 */
export async function encodeLoop({ renderFrame, width, height, fps, loop, frames, mbps = 16, codec = 'vp9', signal, onProgress }) {
  if (!hasWebCodecs()) throw new Error('WebCodecs is not available in this browser.');
  if (width % 2 || height % 2) throw new Error('Video width and height must be even.');
  const c = CODECS[codec] || CODECS.vp9;
  const F = frames ?? loopFrames(fps, loop);
  const area = width * height;
  const codecString = codec === 'vp8' ? c.webcodecs : `vp09.00.${area <= 2228224 ? '40' : area <= 8912896 ? '51' : '61'}.08`;
  const config = { codec: codecString, width, height, bitrate: Math.round(mbps * 1e6), framerate: fps, latencyMode: 'quality', bitrateMode: 'variable' };
  let support;
  try { support = await VideoEncoder.isConfigSupported(config); } catch (e) { support = { supported: false }; }
  if (!support.supported) {
    throw new Error(`This browser has WebCodecs but cannot encode ${c.label} at ${width}×${height}. Try ${codec === 'vp8' ? 'VP9' : 'VP8'} or a smaller size, or render the loop with tools/render.mjs.`);
  }
  const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: c.mux, width, height, frameRate: fps }, firstTimestampBehavior: 'offset' });
  let failure = null;
  const encoder = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => { failure = e; } });
  encoder.configure(config);
  const drain = () => new Promise((res) => {
    if ('ondequeue' in encoder) { encoder.addEventListener('dequeue', () => res(), { once: true }); setTimeout(res, 50); } else setTimeout(res, 5);
  });
  const dt = 1e6 / fps;
  const keyEvery = Math.max(1, Math.round(fps * 2));
  let firstFrame = null;
  try {
    for (let i = 0; i < F; i++) {
      if (signal?.aborted) throw new Error('Cancelled.');
      if (failure) throw failure;
      const t = (i * loop) / F;
      const img = await renderFrame(t, i, F);
      if (i === 0) firstFrame = img;
      const frame = new VideoFrame(img.data, { format: 'RGBA', codedWidth: width, codedHeight: height, timestamp: Math.round(i * dt), duration: Math.round(dt) });
      encoder.encode(frame, { keyFrame: i % keyEvery === 0 });
      frame.close();
      while (encoder.encodeQueueSize > 2 && !failure) await drain();
      onProgress?.(i + 1, F);
    }
    await encoder.flush();
    if (failure) throw failure;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  muxer.finalize();
  return { bytes: new Uint8Array(muxer.target.buffer), frames: F, mime: 'video/webm', codec, firstFrame };
}
