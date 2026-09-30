import { describe, expect, it } from 'vitest';
import { publicOrigin } from './public-origin';

describe('publicOrigin', () => {
  it('accepts http(s) origins and drops trailing slashes', () => {
    expect(publicOrigin('https://app.example.pl/')).toBe('https://app.example.pl');
    expect(publicOrigin(' http://localhost:3000 ')).toBe('http://localhost:3000');
  });
  it('refuses anything that could break out of an HTML attribute or point elsewhere', () => {
    expect(publicOrigin('https://x.pl"><script>alert(1)</script>')).toBeNull();
    expect(publicOrigin('javascript:alert(1)')).toBeNull();
    expect(publicOrigin('https://app.example.pl/path')).toBeNull();
    expect(publicOrigin('//app.example.pl')).toBeNull();
    expect(publicOrigin('')).toBeNull();
  });
});
