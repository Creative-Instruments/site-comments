import { describe, expect, it } from 'vitest';
import { viewportLabel } from '../../src/screen';

describe('viewport labels', () => {
  it.each([
    [393, 'Phone'], [599, 'Phone'], [600, 'Tablet'], [1023, 'Tablet'], [1024, 'Desktop'],
  ])('labels %s CSS pixels as %s', (width, label) => {
    expect(viewportLabel(width)).toBe(`${label} · ${width} px`);
  });

  it('names the phone preset when it was recorded', () => {
    expect(viewportLabel(393, 'iphone')).toBe('Phone · 393 px · iPhone');
  });

  it.each([undefined, 0, -1, 599.5, NaN])('omits a label for invalid or absent width %s', width => {
    expect(viewportLabel(width)).toBeUndefined();
  });
});
