import { expect, it } from 'vitest';
import { shortAgent } from './user-agent';

it.each([
  ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36', 'Chrome · Linux'],
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', 'Safari · macOS'],
  ['Mozilla/5.0 (Windows NT 10.0) Unheard/1.0', 'Browser · Windows'],
  ['node', 'node'],
  ['curl/8.4.0', 'curl'],
  [null, 'Unknown device'],
])('names %s', (agent, name) => {
  expect(shortAgent(agent)).toBe(name);
});
