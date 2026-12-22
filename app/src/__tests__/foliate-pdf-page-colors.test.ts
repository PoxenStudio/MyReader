import { describe, expect, it, vi } from 'vitest';

const OPS = {
  save: 1,
  restore: 2,
  transform: 3,
  paintImageXObject: 4,
  paintInlineImageXObject: 5,
  paintImageMaskXObject: 6,
  paintImageMaskXObjectGroup: 7,
  showText: 10,
  showSpacedText: 11,
  fill: 20,
  eoFill: 21,
  stroke: 22,
  constructPath: 23,
  beginGroup: 30,
  endGroup: 31,
  paintFormXObjectBegin: 32,
  paintFormXObjectEnd: 33,
  beginAnnotation: 34,
  endAnnotation: 35,
};

const makePageAnalysis = (overrides: Record<string, unknown> = {}) => ({
  imageRects: [[0, 0, 600, 800]],
  textOps: 0,
  vectorOps: 0,
  imageOps: 1,
  maxImageCoverage: 1,
  unionCoverage: 1,
  dominantRect: [0, 0, 600, 800],
  pageWidth: 600,
  pageHeight: 800,
  ...overrides,
});

const makeRgba = (
  width: number,
  height: number,
  fill: (x: number, y: number) => [number, number, number, number?],
) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = fill(x, y);
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  return data;
};

describe('PDF scanned page detection', () => {
  it('detects a full-page scan without text or vector content', async () => {
    const { isScannedPage } = await import('foliate-js/pdf.js');
    expect(isScannedPage(makePageAnalysis())).toBe(true);
  });

  it('rejects a digital page with many text or vector operations', async () => {
    const { isScannedPage } = await import('foliate-js/pdf.js');
    expect(isScannedPage(makePageAnalysis({ textOps: 11 }))).toBe(false);
    expect(isScannedPage(makePageAnalysis({ vectorOps: 21 }))).toBe(false);
  });

  it('requires enough image coverage and a matching aspect ratio', async () => {
    const { isScannedPage } = await import('foliate-js/pdf.js');
    expect(
      isScannedPage(
        makePageAnalysis({
          maxImageCoverage: 0.4,
          unionCoverage: 0.4,
          dominantRect: [0, 0, 240, 320],
        }),
      ),
    ).toBe(false);
    expect(
      isScannedPage(
        makePageAnalysis({
          dominantRect: [0, 0, 300, 300],
          maxImageCoverage: 0.8,
          unionCoverage: 0.8,
        }),
      ),
    ).toBe(false);
    expect(
      isScannedPage(
        makePageAnalysis({
          maxImageCoverage: 0.5,
          unionCoverage: 0.95,
          dominantRect: [0, 0, 420, 800],
        }),
      ),
    ).toBe(true);
  });

  it('analyzes operator lists for images, masks, text and vector ops', async () => {
    const { analyzePageOperatorList } = await import('foliate-js/pdf.js');
    (globalThis as unknown as { pdfjsLib: unknown }).pdfjsLib = { OPS };
    const analysis = analyzePageOperatorList(
      {
        fnArray: [
          OPS.paintImageXObject,
          OPS.paintImageMaskXObject,
          OPS.showText,
          OPS.paintImageMaskXObjectGroup,
          OPS.transform,
          OPS.paintImageXObject,
          OPS.restore,
        ],
        argsArray: [
          ['img'],
          ['mask'],
          ['text'],
          [[{ transform: [1, 0, 0, 1, 0, 0] }]],
          [0.5, 0, 0, 0.5, 0, 0],
          ['img2'],
          null,
        ],
      },
      [600, 0, 0, 800, 0, 0],
      600,
      800,
    );
    expect(analysis.imageRects).toHaveLength(2);
    expect(analysis.imageRects[1]).toEqual([0, 0, 300, 400]);
    expect(analysis.imageOps).toBe(4);
    expect(analysis.textOps).toBe(1);
    expect(analysis.maxImageCoverage).toBe(1);
    expect(analysis.unionCoverage).toBe(1);
  });

  it('tracks full-page image mask coverage separately from images', async () => {
    const { analyzePageOperatorList } = await import('foliate-js/pdf.js');
    (globalThis as unknown as { pdfjsLib: unknown }).pdfjsLib = { OPS };
    const analysis = analyzePageOperatorList(
      {
        fnArray: [OPS.paintImageMaskXObject],
        argsArray: [null],
      },
      [600, 0, 0, 800, 0, 0],
      600,
      800,
    );
    expect(analysis.maxMaskCoverage).toBe(1);
    expect(analysis.imageRects).toHaveLength(0);
  });
});

describe('PDF scanned page classification', () => {
  it('classifies a neutral text scan as a document page', async () => {
    const { extractPageFeatures, classifyScannedPage } = await import('foliate-js/pdf.js');
    const width = 128;
    const height = 160;
    const data = makeRgba(width, height, (x, y) => {
      const inTextBand = y >= 20 && y < 28 && x >= 20 && x < 100;
      return inTextBand ? [20, 20, 20] : [244, 242, 235];
    });
    const features = extractPageFeatures(data, width, height);
    expect(features).not.toBeNull();
    expect(classifyScannedPage(features)).toBe('document');
  });

  it('classifies a near-blank paper scan as a document page', async () => {
    const { extractPageFeatures, classifyScannedPage } = await import('foliate-js/pdf.js');
    const data = makeRgba(64, 64, () => [250, 248, 240]);
    const features = extractPageFeatures(data, 64, 64);
    expect(classifyScannedPage(features)).toBe('document');
  });

  it('classifies tinted paper text scans as documents and remaps them to theme colors', async () => {
    const { extractPageFeatures, classifyScannedPage, remapScanPixels } = await import(
      'foliate-js/pdf.js'
    );
    const width = 128;
    const height = 160;
    const data = makeRgba(width, height, (x, y) => {
      const inTextBand = y >= 20 && y < 28 && x >= 20 && x < 100;
      return inTextBand ? [35, 30, 25] : [246, 234, 200];
    });
    const features = extractPageFeatures(data, width, height);
    expect(classifyScannedPage(features)).toBe('document');

    const blank = makeRgba(64, 64, () => [246, 234, 200]);
    expect(classifyScannedPage(extractPageFeatures(blank, 64, 64))).toBe('document');

    const pixels = new Uint8ClampedArray([246, 234, 200, 255, 30, 30, 30, 255]);
    remapScanPixels(pixels, 2, 1, '#e0e0e0', '#1e1e1e');
    expect(pixels[0]!).toBeCloseTo(30, 0);
    expect(pixels[1]!).toBeCloseTo(30, 0);
    expect(pixels[2]!).toBeCloseTo(30, 0);
    expect(pixels[4]!).toBeCloseTo(224, 0);
    expect(pixels[5]!).toBeCloseTo(224, 0);
    expect(pixels[6]!).toBeCloseTo(224, 0);
  });

  it('preserves colorful illustrations and grayscale photos', async () => {
    const { extractPageFeatures, classifyScannedPage } = await import('foliate-js/pdf.js');
    const colorful = makeRgba(128, 128, (x, y) => {
      const palette: [number, number, number][] = [
        [220, 40, 40],
        [40, 160, 60],
        [30, 60, 200],
        [240, 200, 40],
        [230, 120, 30],
      ];
      return palette[(Math.floor(x / 16) + Math.floor(y / 16)) % palette.length]!;
    });
    expect(classifyScannedPage(extractPageFeatures(colorful, 128, 128))).toBe('illustration');

    const photo = makeRgba(128, 128, (x, y) => {
      const v = Math.round(30 + ((x + y) / 254) * 140);
      return [v, v, v];
    });
    expect(classifyScannedPage(extractPageFeatures(photo, 128, 128))).toBe('photo');
  });
});

describe('PDF scanned page photo rect detection', () => {
  it('detects a dense photo region and ignores text rows', async () => {
    const { detectPhotoRectsFromPixels } = await import('foliate-js/pdf.js');
    const width = 200;
    const height = 300;
    const data = makeRgba(width, height, (x, y) => {
      if (y < 120) {
        if (y >= 20 && y < 110 && (y - 20) % 12 < 7 && x >= 20 && x < 180) {
          const phase = (x + Math.floor((y - 20) / 12) * 7) % 30;
          if (phase < 6) return [10, 10, 10];
          if (phase < 15) return [130, 130, 130];
        }
        return [248, 248, 245];
      }
      if (y >= 150 && y < 290 && x >= 15 && x < 185) {
        const v = Math.round(70 + ((x - 15) / 170) * 110 + ((x * 7 + y * 13) % 17) - 8);
        return [v, v, v];
      }
      return [250, 250, 248];
    });
    const rects = detectPhotoRectsFromPixels(data, width, height);
    expect(rects).toHaveLength(1);
    const [x0, y0, x1, y1] = rects[0]!;
    expect(x0).toBeLessThan(30);
    expect(x1).toBeGreaterThan(170);
    expect(y0).toBeGreaterThanOrEqual(140);
    expect(y0).toBeLessThanOrEqual(160);
    expect(y1).toBeGreaterThan(280);
  });

  it('returns no photo rects for a plain text scan page', async () => {
    const { detectPhotoRectsFromPixels } = await import('foliate-js/pdf.js');
    const data = makeRgba(200, 300, (x, y) => {
      const inText = y >= 20 && y < 280 && y % 14 < 6 && x >= 20 && x < 180 && x % 36 < 12;
      return inText ? [20, 20, 20] : [248, 248, 245];
    });
    expect(detectPhotoRectsFromPixels(data, 200, 300)).toEqual([]);
  });

  it('rejects antialiased text rows with gray edge pixels', async () => {
    const { detectPhotoRectsFromPixels } = await import('foliate-js/pdf.js');
    const data = makeRgba(240, 300, (x, y) => {
      if (y < 24 || y >= 284 || (y - 24) % 12 >= 7) return [248, 248, 245];
      const phase = (x + Math.floor((y - 24) / 12) * 7) % 30;
      if (phase < 6) return [10, 10, 10];
      if (phase < 15) return [130, 130, 130];
      return [248, 248, 245];
    });
    expect(detectPhotoRectsFromPixels(data, 240, 300)).toEqual([]);
  });
});

describe('PDF scan pixel remapping', () => {
  const foreground = '#e0e0e0';
  const background = '#1e1e1e';

  it('swaps paper and ink onto theme colors and preserves alpha', async () => {
    const { remapScanPixels } = await import('foliate-js/pdf.js');
    const data = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 128]);
    remapScanPixels(data, 2, 1, foreground, background);
    expect(data[0]).toBeCloseTo(30, 0);
    expect(data[1]).toBeCloseTo(30, 0);
    expect(data[2]).toBeCloseTo(30, 0);
    expect(data[4]).toBeCloseTo(224, 0);
    expect(data[5]).toBeCloseTo(224, 0);
    expect(data[6]).toBeCloseTo(224, 0);
    expect(data[3]).toBe(255);
    expect(data[7]).toBe(128);
  });

  it('maps midtones monotonically between background and foreground', async () => {
    const { remapScanPixels } = await import('foliate-js/pdf.js');
    const data = new Uint8ClampedArray([90, 90, 90, 255, 110, 110, 110, 255, 130, 130, 130, 255]);
    remapScanPixels(data, 3, 1, foreground, background);
    const dark = data[0]!;
    const mid = data[4]!;
    const light = data[8]!;
    expect(dark).toBeGreaterThan(mid);
    expect(mid).toBeGreaterThan(light);
    expect(light).toBeGreaterThan(30);
    expect(dark).toBeLessThanOrEqual(224);
  });

  it('sharpens midtone anti-aliased text toward the foreground color', async () => {
    const { remapScanPixels } = await import('foliate-js/pdf.js');
    const data = new Uint8ClampedArray([107, 107, 107, 255]);
    remapScanPixels(data, 1, 1, foreground, background);
    expect(data[0]!).toBeGreaterThan(185);
  });

  it('keeps light antialiased text strokes visible with a bright paper threshold', async () => {
    const { remapScanPixels } = await import('foliate-js/pdf.js');
    const data = new Uint8ClampedArray([160, 160, 160, 255]);
    remapScanPixels(data, 1, 1, foreground, background);
    expect(data[0]!).toBeGreaterThan(80);
  });

  it('adapts the paper threshold to page paper luminance', async () => {
    const { remapScanPixels } = await import('foliate-js/pdf.js');
    const dimPaper = new Uint8ClampedArray([190, 190, 190, 255]);
    remapScanPixels(dimPaper, 1, 1, foreground, background, { paperLuminance: 0.75 });
    expect(dimPaper[0]!).toBeCloseTo(30, 0);
    const brightPaper = new Uint8ClampedArray([190, 190, 190, 255]);
    remapScanPixels(brightPaper, 1, 1, foreground, background, { paperLuminance: 1 });
    expect(brightPaper[0]!).toBeGreaterThan(40);
  });

  it('protects colored pixels and compresses highlights', async () => {
    const { remapScanPixels } = await import('foliate-js/pdf.js');
    const data = new Uint8ClampedArray([255, 0, 0, 255, 255, 255, 0, 255]);
    remapScanPixels(data, 2, 1, foreground, background);
    expect(data[0]!).toBeGreaterThan(data[1]! + 100);
    expect(data[0]!).toBeGreaterThan(data[2]! + 100);
    expect(data[4]!).toBeGreaterThan(data[6]! + 50);
    expect(data[4]!).toBeLessThan(200);
  });

  it('maps warm paper tint onto the theme background', async () => {
    const { remapScanPixels } = await import('foliate-js/pdf.js');
    const data = new Uint8ClampedArray([245, 235, 205, 255]);
    remapScanPixels(data, 1, 1, foreground, background);
    expect(data[0]).toBeCloseTo(30, 0);
    expect(data[1]).toBeCloseTo(30, 0);
    expect(data[2]).toBeCloseTo(30, 0);
  });

  it('protects grayscale photo pixels inside photo rects', async () => {
    const { remapScanPixels } = await import('foliate-js/pdf.js');
    const data = new Uint8ClampedArray([128, 128, 128, 255, 128, 128, 128, 255]);
    remapScanPixels(data, 2, 1, foreground, background, { photoRects: [[0, 0, 1, 1]], offsetY: 0 });
    expect(data[0]).toBeCloseTo(128, 0);
    expect(data[1]).toBeCloseTo(128, 0);
    expect(data[2]).toBeCloseTo(128, 0);
    expect(data[4]).toBeGreaterThan(150);
  });

  it('matches photo rects against strip offsets', async () => {
    const { remapScanPixels } = await import('foliate-js/pdf.js');
    const data = new Uint8ClampedArray([128, 128, 128, 255, 128, 128, 128, 255]);
    remapScanPixels(data, 2, 1, foreground, background, { photoRects: [[0, 2, 1, 3]], offsetY: 2 });
    expect(data[0]).toBeCloseTo(128, 0);
    expect(data[4]).toBeGreaterThan(150);
  });

  it('preserves anti-aliased glyph coverage on stencil mask scans', async () => {
    const { remapStencilPixels } = await import('foliate-js/pdf.js');
    const data = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 200, 128, 128, 128, 255]);
    remapStencilPixels(data, 3, 1, foreground, background);
    expect(data[0]).toBeCloseTo(30, 0);
    expect(data[1]).toBeCloseTo(30, 0);
    expect(data[2]).toBeCloseTo(30, 0);
    expect(data[4]).toBeCloseTo(224, 0);
    expect(data[5]).toBeCloseTo(224, 0);
    expect(data[6]).toBeCloseTo(224, 0);
    expect(data[7]).toBe(200);
    expect(data[8]).toBeGreaterThan(100);
    expect(data[8]).toBeLessThan(155);
  });
});

describe('PDF canvas pixel transform', () => {
  it('transforms strips and writes them back', async () => {
    const { transformCanvasPixels } = await import('foliate-js/pdf.js');
    const data = new Uint8ClampedArray(4);
    let puts = 0;
    const ctx = {
      getImageData: () => ({ data }),
      putImageData: (imageData: { data: Uint8ClampedArray }) => {
        puts++;
        imageData.data[1] = 77;
      },
    };
    const canvas = { width: 2, height: 1, getContext: () => ctx } as unknown as HTMLCanvasElement;
    expect(
      transformCanvasPixels(canvas, (pixels: Uint8ClampedArray) => {
        pixels[0] = 123;
      }),
    ).toBe(true);
    expect(puts).toBe(1);
    expect(data[0]).toBe(123);
    expect(data[1]).toBe(77);
  });

  it('returns false without throwing when canvas readback fails', async () => {
    const { transformCanvasPixels } = await import('foliate-js/pdf.js');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const canvas = {
      width: 10,
      height: 10,
      getContext: () => ({
        getImageData: () => {
          throw new Error('tainted canvas');
        },
      }),
    } as unknown as HTMLCanvasElement;
    expect(transformCanvasPixels(canvas, () => {})).toBe(false);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('PDF digital page color matrix', () => {
  it('maps black and white onto theme colors in the pixel fallback', async () => {
    const { getPageColorMatrix, applyColorMatrixPixels } = await import('foliate-js/pdf.js');
    const matrix = getPageColorMatrix({ foreground: '#e0e0e0', background: '#1e1e1e' });
    expect(matrix).not.toBeNull();
    const data = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]);
    applyColorMatrixPixels(data, matrix);
    expect(data[0]).toBeCloseTo(224, 0);
    expect(data[1]).toBeCloseTo(224, 0);
    expect(data[2]).toBeCloseTo(224, 0);
    expect(data[4]).toBeCloseTo(30, 0);
    expect(data[5]).toBeCloseTo(30, 0);
    expect(data[6]).toBeCloseTo(30, 0);
    expect(data[3]).toBe(255);
    expect(data[7]).toBe(255);
  });

  it('returns no matrix for the default white paper and black text', async () => {
    const { getPageColorMatrix } = await import('foliate-js/pdf.js');
    expect(getPageColorMatrix({ foreground: '#000000', background: '#ffffff' })).toBeNull();
  });
});
