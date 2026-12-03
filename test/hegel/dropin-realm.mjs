import { readFileSync } from 'node:fs';
import { createContext, Script } from 'node:vm';

const dropins = new URL('../../node_modules/@dropins/', import.meta.url);
const scripts = new Map();

const resolve = (specifier, parent) => (specifier.startsWith('@dropins/')
  ? new URL(specifier.slice('@dropins/'.length), dropins)
  : new URL(specifier, parent));

const aliases = (list) => list.split(',').filter((item) => item.trim()).map((item) => {
  const [local, alias = local] = item.trim().split(/\s+as\s+/);
  return [local, alias];
});

// vm.SourceTextModule never releases its realm (~0.7 MB per test case on Node 16-25), so the
// drop-in's minified ESM chunks, which only use leading named imports and one trailing
// `export{}`, are rewritten into scripts that are compiled once and run in many realms.
function toScript(url, text) {
  const dependencies = [];
  let prelude = '';
  // ES imports are hoisted, so they become a prelude wherever they appear.
  let body = text.replace(/\bimport\s*(?:\{([^}]*)\}\s*from\s*)?"([^"]+)";?/g, (_match, names, specifier) => {
    const index = dependencies.push(resolve(specifier, url).href) - 1;
    const bindings = aliases(names ?? '').map(([name, local]) => `${name}:${local}`).join(',');
    prelude += `${bindings ? `const{${bindings}}=` : ''}__import(__dependencies[${index}]);`;
    return '';
  });
  if (/\bimport\s*[({*"]/.test(body)) throw new Error(`Unsupported import in ${url.href}`);
  const exported = body.match(/export\s*\{([^}]*)\};?\s*(\/\/# sourceMappingURL=\S*\s*)?$/);
  if (!exported) throw new Error(`Unsupported module shape: ${url.href}`);
  const getters = aliases(exported[1]).map(([local, name]) => `${JSON.stringify(name)}:{enumerable:true,get:()=>${local}}`);
  body = `${prelude}${body.slice(0, exported.index)};Object.defineProperties(__exports,{${getters.join(',')}});`;
  return {
    dependencies,
    script: new Script(`(function(__import,__exports,__dependencies){"use strict";${body}\n})`, { filename: url.href }),
  };
}

function compiled(url, mutate) {
  const key = `${url.href}\n${mutate}`;
  if (!scripts.has(key)) scripts.set(key, toScript(url, mutate(url, readFileSync(url, 'utf8'))));
  return scripts.get(key);
}

function storage() {
  const items = new Map();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
  };
}

function element() {
  return {
    classList: { add() {}, toggle() {} },
    setAttribute() {},
    appendChild() {},
    remove() {},
  };
}

// A BroadcastChannel shared only by one realm, so drop-in events never cross test cases.
// Like browsers, delivery is a separate task (setImmediate), other open channels with the same name
// receive the message, and the sender does not.
function channelHub() {
  const open = new Set();
  return class IsolatedBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.listeners = new Set();
      open.add(this);
    }

    addEventListener(type, listener) {
      if (type === 'message') this.listeners.add(listener);
    }

    postMessage(data) {
      const receivers = [...open]
        .filter((channel) => channel !== this && channel.name === this.name);
      const message = structuredClone(data);
      setImmediate(() => receivers.forEach((channel) => {
        if (open.has(channel)) channel.listeners.forEach((listener) => listener({ data: message }));
      }));
    }

    close() {
      open.delete(this);
    }
  };
}

// Lets queued drop-in events reach their listeners.
export const deliverEvents = () => new Promise((done) => { setImmediate(done); });

function cookieJar() {
  const cookies = new Map();
  return {
    get: () => [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
    set: (text) => {
      const [pair, ...attributes] = text.split(';');
      const [name, value = ''] = pair.split('=');
      const expired = attributes.some((attribute) => /expires=Thu, 01 Jan 1970/i.test(attribute));
      if (expired || value === '') cookies.delete(name.trim());
      else cookies.set(name.trim(), value);
    },
  };
}

// Loads an installed drop-in API module into a fresh realm, so each test case starts with
// empty module state, event bus and storage. `mutate` may rewrite a module's source in memory
// to check that a property detects a seeded fault.
export function loadDropin(entry, { fetch, mutate = (_url, text) => text }) {
  const jar = cookieJar();
  const document = {
    body: element(), createElement: element, head: element(), querySelector: () => null,
  };
  Object.defineProperty(document, 'cookie', { get: jar.get, set: jar.set });
  const window = {
    addEventListener() {},
    document,
    localStorage: storage(),
    location: { href: 'http://localhost/' },
    sessionStorage: storage(),
  };
  window.window = window;
  const context = createContext({
    BroadcastChannel: channelHub(),
    clearTimeout,
    console: { ...console, error() {}, warn() {} },
    document,
    fetch,
    Headers,
    Intl,
    localStorage: window.localStorage,
    navigator: { userAgent: 'node' },
    Response,
    sessionStorage: window.sessionStorage,
    setTimeout,
    structuredClone,
    URL,
    URLSearchParams,
    window,
  });
  const modules = new Map();
  const load = (href) => {
    if (!modules.has(href)) {
      const exports = {};
      modules.set(href, exports);
      const { dependencies, script } = compiled(new URL(href), mutate);
      script.runInContext(context)(load, exports, dependencies);
    }
    return modules.get(href);
  };
  const loadInRealm = (path) => load(new URL(path, dropins).href);
  return { api: loadInRealm(entry), load: loadInRealm, window };
}
