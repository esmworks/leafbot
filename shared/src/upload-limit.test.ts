import { describe, expect, it } from 'vitest';
import { MAX_BUFFERED_FILE_BYTES, MAX_UPLOAD_BYTES, MAX_VIDEO_UPLOAD_BYTES, uploadLimit } from './schemas';

describe('uploadLimit', () => {
  it('gives a video the larger limit, by its type or its name', () => {
    expect(uploadLimit('x.bin', 'video/mp4')).toBe(MAX_VIDEO_UPLOAD_BYTES);
    expect(uploadLimit('Film.MOV')).toBe(MAX_VIDEO_UPLOAD_BYTES);
  });

  it('gives any other file the ordinary limit, and a TypeScript file is not a video', () => {
    expect(uploadLimit('rapor.pdf', 'application/pdf')).toBe(MAX_UPLOAD_BYTES);
    expect(uploadLimit('index.ts')).toBe(MAX_UPLOAD_BYTES);
  });

  it('keeps the in-memory limit under the upload limits', () => {
    expect(MAX_BUFFERED_FILE_BYTES).toBeLessThan(MAX_UPLOAD_BYTES);
    expect(MAX_UPLOAD_BYTES).toBeLessThan(MAX_VIDEO_UPLOAD_BYTES);
  });
});
