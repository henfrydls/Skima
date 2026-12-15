import { describe, it, expect } from 'vitest';
import { injectConstant } from '../../scripts/injectConstant.mjs';

// build-sidecars writes the check-in URL, website ID and version into checkin.js (#198).
describe('injectConstant', () => {
  const source = "const BUILTIN_URL = '__CHECKIN_URL__';";
  const read = (code) => new Function(`${code}; return BUILTIN_URL;`)();

  it('writes a plain value', () => {
    expect(read(injectConstant(source, '__CHECKIN_URL__', 'https://checkin.example.invalid/api/send')))
      .toBe('https://checkin.example.invalid/api/send');
  });

  it("keeps $&, $' and $$ as they are", () => {
    const value = "https://x.invalid/?a=$&b=$'c=$$";
    expect(read(injectConstant(source, '__CHECKIN_URL__', value))).toBe(value);
  });

  it('escapes quotes and backslashes so the code still parses', () => {
    const value = "it's a \\ test\n";
    expect(read(injectConstant(source, '__CHECKIN_URL__', value))).toBe(value);
  });

  it('leaves the source alone when the sentinel is absent', () => {
    expect(injectConstant(source, '__OTHER__', 'x')).toBe(source);
  });
});
