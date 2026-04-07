/**
 * StyleX Runtime Shim
 * This provides the StyleX API for environments without a build-time compiler.
 */

let styleSheet: HTMLStyleElement | null = null;
const injectedRules = new Set<string>();

function ensureStyleSheet() {
  if (styleSheet) return;
  styleSheet = document.createElement('style');
  styleSheet.setAttribute('data-stylex', 'true');
  document.head.appendChild(styleSheet);
}

function camelToKebab(str: string): string {
  return str.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

function injectRule(className: string, property: string, value: unknown) {
  ensureStyleSheet();
  const rule = `.${className} { ${camelToKebab(property)}: ${value}; }`;
  if (!injectedRules.has(rule)) {
    styleSheet!.sheet?.insertRule(rule, styleSheet!.sheet.cssRules.length);
    injectedRules.add(rule);
  }
}

let classCounter = 0;
const styleCache = new Map<string, string>();

export function create<T extends Record<string, Record<string, unknown>>>(
  styles: T
): T {
  const result: Record<string, Record<string, string>> = {};

  for (const [key, rules] of Object.entries(styles)) {
    result[key] = {};
    for (const [prop, value] of Object.entries(rules)) {
      if (typeof value === 'object' && value !== null) {
        continue;
      }
      const cacheKey = `${prop}:${value}`;
      if (!styleCache.has(cacheKey)) {
        const className = `x${(++classCounter).toString(36)}`;
        styleCache.set(cacheKey, className);
        injectRule(className, prop, value);
      }
      result[key][prop] = styleCache.get(cacheKey)!;
    }
  }
  return result as T;
}

export function props(
  ...args: unknown[]
): { className?: string; style?: React.CSSProperties } {
  const classNames: string[] = [];

  for (const arg of args) {
    if (!arg) continue;
    if (typeof arg === 'object') {
      for (const val of Object.values(arg as Record<string, unknown>)) {
        if (typeof val === 'string') {
          classNames.push(val);
        }
      }
    }
  }

  return { className: classNames.join(' ') };
}

export function defineVars<T extends Record<string, string>>(vars: T): T {
  return vars;
}
