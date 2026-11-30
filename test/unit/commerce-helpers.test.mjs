import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';

const dependencies = {
  '@dropins/tools/lib.js': ['getCookie'],
  '@dropins/tools/lib/aem/configs.js': [
    'getHeaders', 'getConfigValue', 'getRootPath', 'initializeConfig', 'getListOfRootPaths',
  ],
  '@dropins/tools/event-bus.js': ['events'],
  '@dropins/tools/fetch-graphql.js': ['FetchGraphQL'],
  './aem.js': ['buildBlock', 'getMetadata', 'readBlockConfig'],
  './initializers/index.js': ['default'],
};

async function loadModule(path, globals = {}) {
  const url = new URL(path, import.meta.url);
  const context = createContext({
    URL,
    window: {
      location: { href: 'http://localhost:3000/' },
      addEventListener: () => undefined,
    },
    ...globals,
  });
  const module = new SourceTextModule(await readFile(url, 'utf8'), {
    context,
    identifier: url.href,
  });
  await module.link((specifier) => new SyntheticModule(
    dependencies[specifier],
    function initialize() {
      dependencies[specifier].forEach((name) => {
        this.setExport(name, name === 'FetchGraphQL' ? class {} : () => {
          throw new Error(`Unexpected dependency call: ${specifier} ${name}`);
        });
      });
    },
    { context },
  ));
  await module.evaluate();
  return module.namespace;
}

test('index callers share a failed request and can retry and cache its successful result', async () => {
  const requests = [];
  let rejectFetch;
  const pending = new Promise((resolve, reject) => {
    rejectFetch = reject;
  });
  const data = [{ path: '/enrichment/product-banner' }];
  const { fetchIndex } = await loadModule('../../scripts/commerce.js', {
    fetch: (url) => {
      requests.push(url);
      return requests.length === 1 ? pending : Promise.resolve({
        json: async () => ({
          limit: 1, offset: 0, total: 1, data,
        }),
      });
    },
  });

  const callers = [
    fetchIndex('enrichment/enrichment', 1),
    fetchIndex('enrichment/enrichment', 1),
  ];
  assert.equal(requests.length, 1);
  const failure = new Error('Temporary network failure');
  const rejected = assert.rejects(Promise.all(callers), (error) => error === failure);
  rejectFetch(failure);
  await rejected;

  const [index, concurrent] = await Promise.all([
    fetchIndex('enrichment/enrichment', 1),
    fetchIndex('enrichment/enrichment', 1),
  ]);
  assert.equal(index, concurrent);
  assert.deepEqual(Array.from(index.data), data);
  assert.equal(await fetchIndex('enrichment/enrichment', 1), index);
  assert.deepEqual(requests, [
    '/enrichment/enrichment.json?limit=1&offset=0',
    '/enrichment/enrichment.json?limit=1&offset=0',
  ]);
});

test('failed index decoding preserves prior pages and retries the same offset', async () => {
  const requests = [];
  const firstPage = [{ path: '/enrichment/product-banner' }];
  const secondPage = [{ path: '/enrichment/category-banner' }];
  const failure = new SyntaxError('Invalid response JSON');
  const { fetchIndex } = await loadModule('../../scripts/commerce.js', {
    fetch: async (url) => {
      requests.push(url);
      return {
        json: async () => {
          if (requests.length === 2) throw failure;
          return {
            limit: 1,
            offset: requests.length === 1 ? 0 : 1,
            total: 2,
            data: requests.length === 1 ? firstPage : secondPage,
          };
        },
      };
    },
  });

  const first = await fetchIndex('enrichment/enrichment', 1);
  assert.deepEqual(Array.from(first.data), firstPage);
  await assert.rejects(fetchIndex('enrichment/enrichment', 1), (error) => error === failure);
  const retried = await fetchIndex('enrichment/enrichment', 1);
  assert.deepEqual(Array.from(retried.data), [...firstPage, ...secondPage]);
  assert.equal(retried.complete, true);
  assert.deepEqual(requests, [
    '/enrichment/enrichment.json?limit=1&offset=0',
    '/enrichment/enrichment.json?limit=1&offset=1',
    '/enrichment/enrichment.json?limit=1&offset=1',
  ]);
});

test('clearing a search phrase removes the old query without changing other URL state', async () => {
  const { applySearchStateToUrl, getSearchStateFromUrl } = await loadModule(
    '../../blocks/product-list-page/search-url.js',
  );
  const url = new URL('http://localhost:3000/search?q=old&page=2&sort=price_ASC&filter=color%3Ablue&campaign=summer#results');
  applySearchStateToUrl(url, { phrase: '' });

  assert.equal(url.searchParams.has('q'), false);
  assert.equal(getSearchStateFromUrl(url).phrase, '');
  assert.equal(url.href, 'http://localhost:3000/search?page=2&sort=price_ASC&filter=color%3Ablue&campaign=summer#results');
});

test('partial search updates preserve a phrase unless it is explicitly cleared', async () => {
  const { applySearchStateToUrl, getSearchStateFromUrl } = await loadModule(
    '../../blocks/product-list-page/search-url.js',
  );
  const url = new URL('http://localhost:3000/search?q=old');
  [{}, { phrase: undefined }, { phrase: null }, undefined].forEach((request) => {
    applySearchStateToUrl(url, request);
    assert.equal(getSearchStateFromUrl(url).phrase, 'old');
  });
  applySearchStateToUrl(url, { phrase: 'new & improved' });
  assert.equal(getSearchStateFromUrl(url).phrase, 'new & improved');
});
