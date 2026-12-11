import { describe, expect, it } from 'vitest';
import { bmpFileName, encodeBmp, encodeFdf, fdfFileName, formatCDouble, resizeWindowSize } from './export';

const encoder = new TextEncoder();
const params = { maxIter: 20, power: 5, colorint: 1, c1: -3.08, c2: -3.08, burn: true, julia: false };

describe('BMP export', () => {
  it('matches save_image_to_bmp, including bottom-up BGR and the padding of each row', () => {
    // Compiled fractol-V2 cbe574f and 1b67bfc save_image_to_bmp: identical contents.
    const rgba = new Uint8ClampedArray([
      0x10, 0x20, 0x30, 0x7f, 0x40, 0x50, 0x60, 0x00, 0x70, 0x80, 0x90, 0x81,
      0xa0, 0xb0, 0xc0, 0xff, 0xd0, 0xe0, 0xf0, 0x33, 0xfa, 0xfe, 0xff, 0x12,
    ]);
    expect(encodeBmp(rgba, 3, 2)).toEqual(new Uint8Array([
      66, 77, 78, 0, 0, 0, 0, 0, 0, 0, 54, 0, 0, 0,
      40, 0, 0, 0, 3, 0, 0, 0, 2, 0, 0, 0, 1, 0, 24, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      192, 176, 160, 240, 224, 208, 255, 254, 250, 0, 0, 0,
      48, 32, 16, 96, 80, 64, 144, 128, 112, 0, 0, 0,
    ]));
  });

  it('uses the fixed early name or the later parameterized name', () => {
    expect(bmpFileName('cbe574f', params)).toBe('image.bmp');
    expect(bmpFileName('d016cb1', params)).toBe('img_20-5-1--3.080000--3.080000-1-0.bmp');
  });
});

describe('FDF export', () => {
  it('matches c36cd2b: bottom row first, with signed image ints and the zero special case', () => {
    // Compiled save_fdf(t_data *img). The source writes LF on the original Linux target.
    const pixels = new Int32Array([0, 733599, 2200799, -733599, -733601, -2147483648]);
    expect(encodeFdf('c36cd2b', pixels, 3, 2)).toEqual(encoder.encode('0 -1 -2927 \n100 0 2 \n'));
    expect(fdfFileName('c36cd2b', {
      maxIter: 93, power: 2, colorint: 12, c1: -0.8, c2: 0.28, burn: false, julia: true,
    })).toBe('img_93-2-12--0.800000-0.280000-0-1.fdf');
  });

  it('matches baa4736: one line per image column, with unscaled signed calc values', () => {
    // Compiled save_fdf(t_data img) with these calc values. Non-square to disambiguate axes.
    const counts = new Int32Array([17, -46, -2147483648, 0, 1026438112, 2147483647]);
    expect(encodeFdf('baa4736', counts, 3, 2)).toEqual(encoder.encode(
      '17 0 \n-46 1026438112 \n-2147483648 2147483647 \n',
    ));
    expect(fdfFileName('baa4736', { ...params, maxIter: 35, power: 3, c1: -2.88, c2: -2.88 })).toBe(
      'img_35-3--2.880000--2.880000.fdf',
    );
  });
});

describe('C filename formatting', () => {
  it.each([
    [0.0078125, '0.007812'],
    [0.0234375, '0.023438'],
    [-0.0078125, '-0.007812'],
    [-0, '-0.000000'],
    [-0.0000001, '-0.000000'],
    [0.9999999, '1.000000'],
    [1e21, '1000000000000000000000.000000'],
  ] as const)('prints binary double %s as %%f', (value, printed) => {
    expect(formatCDouble(value)).toBe(printed);
  });
});

it('truncates the size of the fractolhome s-key resize', () => {
  expect(resizeWindowSize(503, 377)).toEqual({ width: 603, height: 452 });
});
