/** Reading and rewriting a project's `.env.prod` without disturbing the lines it does not name. */
export function parseEnv(env: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of env.split('\n')) {
    const separator = line.indexOf('=');
    if (separator > 0) values.set(line.slice(0, separator), line.slice(separator + 1).trim());
  }
  return values;
}

export function rewriteEnv(env: string, vars: Record<string, string>): string {
  const seen = new Set<string>();
  const trailingBlank = env.endsWith('\n');
  const lines = env.split('\n').map(line => {
    const separator = line.indexOf('=');
    if (separator <= 0) return line;
    const key = line.slice(0, separator);
    if (!(key in vars)) return line;
    seen.add(key);
    return `${key}=${vars[key]}`;
  });
  const missing = Object.entries(vars)
    .filter(([key]) => !seen.has(key))
    .map(([key, value]) => `${key}=${value}`);
  if (missing.length) {
    if (trailingBlank && lines[lines.length - 1] === '') lines.splice(lines.length - 1, 0, ...missing);
    else lines.push(...missing);
  }
  return lines.join('\n');
}
