import { describe, expect, it } from 'vitest';
import { modKeyLabel } from './mod-key';

describe('modKeyLabel', () => {
  it('shows ⌘ on Apple platforms and Ctrl everywhere else', () => {
    expect(modKeyLabel('MacIntel')).toBe('⌘');
    expect(modKeyLabel('iPhone')).toBe('⌘');
    expect(modKeyLabel('Win32')).toBe('Ctrl');
    expect(modKeyLabel('Linux x86_64')).toBe('Ctrl');
  });
});
