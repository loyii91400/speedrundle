import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(
  new URL('../public/content-script.js', import.meta.url),
  'utf8'
);

function createHarness(initialStorage = {}, initialCookies = {}, options = {}) {
  const localStorage = {
    getItem(key) {
      return Object.hasOwn(this, key) ? this[key] : null;
    },
  };
  for (const [key, value] of Object.entries(initialStorage)) {
    localStorage[key] = JSON.stringify(value);
  }

  const messages = [];
  const dispatchedEvents = [];
  const timeouts = [];
  const windowListeners = {};
  const document = { querySelectorAll: () => [], cookie: '' };
  const cookies = new Map();
  function setCookie(key, value) {
    cookies.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    document.cookie = [...cookies]
      .map(([name, cookieValue]) => `${name}=${cookieValue}`)
      .join('; ');
  }
  for (const [key, value] of Object.entries(initialCookies)) {
    setCookie(key, value);
  }
  const location = {
    href: options.href ?? 'https://www.nytimes.com/games/wordle/index.html',
    origin: options.origin ?? 'https://www.nytimes.com',
    pathname: options.pathname ?? '/games/wordle/index.html',
  };
  const window = {
    addEventListener(type, listener) {
      windowListeners[type] = listener;
    },
    dispatchEvent(event) {
      dispatchedEvents.push(event);
      windowListeners[event.type]?.(event);
    },
  };
  window.top = options.isSubframe ? {} : window;
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    localStorage,
    location,
    document,
    window,
    URL,
    CustomEvent: class {
      constructor(type, options = {}) {
        this.type = type;
        this.detail = options.detail;
      }
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    chrome: {
      runtime: {
        sendMessage(message) {
          messages.push(message);
          return Promise.resolve();
        },
      },
      storage: {
        // Keep the automatic initial update pending; tests arm explicitly.
        local: {
          get: options.storageGet ?? (() => new Promise(() => {})),
        },
        onChanged: { addListener() {} },
      },
    },
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: (callback) => {
      timeouts.push(callback);
      return timeouts.length;
    },
    clearTimeout() {},
  });
  vm.runInContext(
    `${source}\nglobalThis.__test = { arm, scan, update, pageMatchesPuzzle, urlMatchesPuzzle, collectStorageEntries, normalizeStorageCheck, sendPuzzleScore, findScoreButton, getPuzzleState: () => puzzleState, setScorePuzzle: (value) => { scorePuzzle = value; } };`,
    context
  );

  return {
    api: context.__test,
    messages,
    document,
    dispatchedEvents,
    pendingTimeouts() {
      return timeouts.length;
    },
    runNextTimeout() {
      timeouts.shift()?.();
    },
    set(key, value) {
      localStorage[key] = JSON.stringify(value);
    },
    setRaw(key, value) {
      localStorage[key] = value;
    },
    setCookie,
    statuses() {
      return messages.map((message) => message.data.status);
    },
  };
}

function arm(harness, winCheck, loseCheck = null) {
  harness.api.arm(
    {
      name: 'Test puzzle',
      url: 'https://www.nytimes.com/games/wordle/index.html',
      winCheck,
      loseCheck,
    },
    'test'
  );
  harness.api.scan(null);
}

const wordleKey = 'games-state-wordleV2/ANON';
const wordleWin = {
  type: 'storage',
  keyPrefix: 'games-state-wordleV2/',
  entryPath: 'states.*',
  path: 'data.status',
  equals: 'WIN',
};

const squirdleWin = {
  type: 'cookies',
  key: 'd_guessesv2',
  entryPath: '*',
  idKey: 'd_secret_poke',
  path: 'mosaic',
  equals: '11111',
};
const squirdleLose = {
  type: 'cookies',
  key: 'd_guessesv2',
  idKey: 'd_secret_poke',
  path: '8.mosaic.length',
  equals: 5,
};

test('a historical NYT win does not block the current puzzle win', () => {
  const harness = createHarness({
    [wordleKey]: {
      states: {
        yesterday: { data: { status: 'WIN' } },
        today: { data: { status: 'IN_PROGRESS' } },
      },
    },
  });
  arm(harness, wordleWin);
  assert.deepEqual(harness.statuses(), []);

  harness.set(wordleKey, {
    states: {
      yesterday: { data: { status: 'WIN' } },
      today: { data: { status: 'WIN' } },
    },
  });
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), ['WIN']);
});

test('a result already complete at arm time remains suppressed until it clears', () => {
  const harness = createHarness({
    [wordleKey]: { states: { today: { data: { status: 'WIN' } } } },
  });
  arm(harness, wordleWin);
  assert.deepEqual(harness.statuses(), []);

  harness.set(wordleKey, {
    states: { today: { data: { status: 'IN_PROGRESS' } } },
  });
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), []);

  harness.set(wordleKey, {
    states: { today: { data: { status: 'WIN' } } },
  });
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), ['WIN']);
});

test('legacy wildcard checks are normalized to independent entries', () => {
  const harness = createHarness({
    [wordleKey]: {
      states: {
        yesterday: { data: { status: 'WIN' } },
        today: { data: { status: 'IN_PROGRESS' } },
      },
    },
  });
  arm(harness, {
    type: 'storage',
    keyPrefix: 'games-state-wordleV2/',
    path: 'states.*.data.status',
    equals: 'WIN',
  });
  assert.deepEqual(harness.statuses(), []);

  harness.set(wordleKey, {
    states: {
      yesterday: { data: { status: 'WIN' } },
      today: { data: { status: 'WIN' } },
    },
  });
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), ['WIN']);
});

test('a newly created matching daily entry is eligible after arming', () => {
  const harness = createHarness({
    [wordleKey]: {
      states: { yesterday: { data: { status: 'WIN' } } },
    },
  });
  arm(harness, wordleWin);
  harness.set(wordleKey, {
    states: {
      yesterday: { data: { status: 'WIN' } },
      today: { data: { status: 'WIN' } },
    },
  });
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), ['WIN']);
});

test('a suffix match detects a new per-day storage key', () => {
  const harness = createHarness({
    '100_gamestate': 'win',
    '101_gamestate': 'playing',
  });
  arm(harness, {
    type: 'storage',
    keySuffix: '_gamestate',
    path: '',
    equals: 'win',
  });
  assert.deepEqual(harness.statuses(), []);

  harness.set('101_gamestate', 'win');
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), ['WIN']);
});

test('storage values written as plain strings still match', () => {
  for (const [state, expected] of [
    ['win', 'WIN'],
    ['lose', 'LOSE'],
  ]) {
    const harness = createHarness();
    harness.setRaw('1234_gamestate', 'playing');
    const check = (equals) => ({
      type: 'storage',
      keySuffix: '_gamestate',
      path: '',
      equals,
    });
    arm(harness, check('win'), check('lose'));
    assert.deepEqual(harness.statuses(), []);

    harness.setRaw('1234_gamestate', state);
    harness.api.scan(null);
    assert.deepEqual(harness.statuses(), [expected]);
  }
});

test('a prefix and suffix match ignores sibling keys sharing the prefix', () => {
  const prefix = 'gameplay_Advanced 4 digit_916';
  const harness = createHarness({
    [`${prefix}_current_col`]: 0,
    [`${prefix}_status`]: 0,
  });
  const check = (equals) => ({
    type: 'storage',
    keyPrefix: 'gameplay_Advanced 4 digit_',
    keySuffix: '_status',
    path: '',
    equals,
  });
  arm(harness, check(1), check(-1));
  assert.deepEqual(harness.statuses(), []);

  // Entering the first digit moves the sibling cursor key to 1, not the status.
  harness.set(`${prefix}_current_col`, 1);
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), []);

  harness.set(`${prefix}_status`, 1);
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), ['WIN']);
});

test('a presence check detects a newly completed daily entry', () => {
  const key = 'minigolfle-game-results';
  const harness = createHarness({
    [key]: [{ day: 1, strokes: 12, replay: 'old-replay' }],
  });
  arm(harness, {
    type: 'storage',
    key,
    entryPath: '*',
    idPath: 'day',
    path: 'strokes',
    exists: true,
  });
  assert.deepEqual(harness.statuses(), []);

  harness.set(key, [
    { day: 1, strokes: 12, replay: 'old-replay' },
    { day: 2, strokes: 10, replay: 'new-replay' },
  ]);
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), ['WIN']);
});

test('Bandle detects a new daily gameId even when the old win never clears', () => {
  const harness = createHarness({
    status: { gameId: 100, win: true, loose: false },
  });
  const check = {
    type: 'storage',
    key: 'status',
    idPath: 'gameId',
    path: 'win',
    equals: true,
  };
  arm(harness, check);
  assert.deepEqual(harness.statuses(), []);

  harness.set('status', { gameId: 101, win: true, loose: false });
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), ['WIN']);
});

test('learning an initially missing Bandle gameId does not rearm a stale win', () => {
  const harness = createHarness({ status: { win: true, loose: false } });
  const check = {
    type: 'storage',
    key: 'status',
    idPath: 'gameId',
    path: 'win',
    equals: true,
  };
  arm(harness, check);
  harness.set('status', { gameId: 100, win: true, loose: false });
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), []);

  harness.set('status', { gameId: 101, win: true, loose: false });
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), ['WIN']);
});

test('cookies report a Squirdle win before a ninth-guess loss', () => {
  const harness = createHarness({}, { d_secret_poke: '1' });
  arm(harness, squirdleWin, squirdleLose);
  const guesses = Array.from({ length: 9 }, () => ({ mosaic: '55555' }));
  guesses[8].mosaic = '11111';
  harness.setCookie('d_guessesv2', guesses);
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), ['WIN']);
});

test('cookies report a Squirdle loss on the ninth incorrect guess', () => {
  const harness = createHarness({}, { d_secret_poke: '1' });
  arm(harness, squirdleWin, squirdleLose);
  harness.setCookie(
    'd_guessesv2',
    Array.from({ length: 9 }, () => ({ mosaic: '55555' }))
  );
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), ['LOSE']);
});

test('cookie idKey detects a new daily when the old win never clears', () => {
  const harness = createHarness(
    {},
    {
      d_guessesv2: [{ mosaic: '11111' }],
      d_secret_poke: '1',
    }
  );
  arm(harness, squirdleWin, squirdleLose);
  assert.deepEqual(harness.statuses(), []);

  harness.setCookie('d_secret_poke', '2');
  harness.setCookie('d_guessesv2', [{ mosaic: '11111' }]);
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), ['WIN']);
});

test('Wiki Game Daily only fires when its cumulative counter increases', () => {
  const harness = createHarness({ wikipediaGameStats: { daysCompleted: 7 } });
  arm(harness, {
    type: 'storage',
    key: 'wikipediaGameStats',
    path: 'daysCompleted',
    increases: true,
  });
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), []);

  harness.set('wikipediaGameStats', { daysCompleted: 8 });
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), ['WIN']);
});

test('a first-time Wiki counter created after arming starts from zero', () => {
  const harness = createHarness();
  arm(harness, {
    type: 'storage',
    key: 'wikipediaGameStats',
    path: 'daysCompleted',
    increases: true,
  });
  harness.set('wikipediaGameStats', { daysCompleted: 1 });
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), ['WIN']);
});

test('Connections reports a win before the completion loss check', () => {
  const key = 'games-state-connections/ANON';
  const harness = createHarness({
    [key]: {
      states: {
        yesterday: { data: { puzzleWon: true, puzzleComplete: true } },
        today: { data: { puzzleWon: false, puzzleComplete: false } },
      },
    },
  });
  arm(
    harness,
    {
      type: 'storage',
      keyPrefix: 'games-state-connections/',
      entryPath: 'states.*',
      path: 'data.puzzleWon',
      equals: true,
    },
    {
      type: 'storage',
      keyPrefix: 'games-state-connections/',
      entryPath: 'states.*',
      path: 'data.puzzleComplete',
      equals: true,
    }
  );
  harness.set(key, {
    states: {
      yesterday: { data: { puzzleWon: true, puzzleComplete: true } },
      today: { data: { puzzleWon: true, puzzleComplete: true } },
    },
  });
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), ['WIN']);
});

test('Connections still reports a current-day loss with historical wins present', () => {
  const key = 'games-state-connections/ANON';
  const harness = createHarness({
    [key]: {
      states: {
        yesterday: { data: { puzzleWon: true, puzzleComplete: true } },
        today: { data: { puzzleWon: false, puzzleComplete: false } },
      },
    },
  });
  arm(
    harness,
    {
      type: 'storage',
      keyPrefix: 'games-state-connections/',
      entryPath: 'states.*',
      path: 'data.puzzleWon',
      equals: true,
    },
    {
      type: 'storage',
      keyPrefix: 'games-state-connections/',
      entryPath: 'states.*',
      path: 'data.puzzleComplete',
      equals: true,
    }
  );
  harness.set(key, {
    states: {
      yesterday: { data: { puzzleWon: true, puzzleComplete: true } },
      today: { data: { puzzleWon: false, puzzleComplete: true } },
    },
  });
  harness.api.scan(null);
  assert.deepEqual(harness.statuses(), ['LOSE']);
});

test('completion clicks the configured Share control', () => {
  const harness = createHarness();
  let clicks = 0;
  const shareButton = {
    innerText: 'Share',
    textContent: 'Share',
    checkVisibility: () => true,
    getAttribute: () => null,
    click() {
      clicks++;
    },
  };
  harness.document.querySelectorAll = (query) =>
    query === 'button' ? [shareButton] : [];
  harness.api.arm(
    {
      name: 'Test puzzle',
      url: 'https://www.nytimes.com/games/wordle/index.html',
      winCheck: wordleWin,
      loseCheck: null,
      scoreButton: { query: 'button', text: 'Share' },
    },
    'test'
  );
  harness.set(wordleKey, {
    states: { today: { data: { status: 'WIN' } } },
  });

  harness.api.scan(null);

  assert.equal(clicks, 1);
  assert.ok(
    harness.dispatchedEvents.some(
      (event) => event.type === 'daily-games-speedrun:capture-result'
    )
  );
});

test('Share capture stops after the configured retry limit', () => {
  const harness = createHarness();
  let clicks = 0;
  const shareButton = {
    innerText: 'Share',
    textContent: 'Share',
    checkVisibility: () => false,
    getAttribute: () => null,
    click() {
      clicks++;
    },
  };
  harness.document.querySelectorAll = (query) =>
    query === 'button' ? [shareButton] : [];
  harness.api.arm(
    {
      name: 'Test puzzle',
      url: 'https://www.nytimes.com/games/wordle/index.html',
      winCheck: wordleWin,
      loseCheck: null,
      scoreButton: { query: 'button', text: 'Share', attempts: 2 },
    },
    'test'
  );
  harness.set(wordleKey, {
    states: { today: { data: { status: 'WIN' } } },
  });

  harness.api.scan(null);
  assert.equal(harness.pendingTimeouts(), 1);
  harness.runNextTimeout();
  assert.equal(harness.pendingTimeouts(), 1);
  harness.runNextTimeout();

  assert.equal(harness.pendingTimeouts(), 0);
  assert.equal(clicks, 0);
});

test('Share text is sent with the configured game identity', () => {
  const harness = createHarness();
  harness.api.setScorePuzzle({
    name: 'Wordle',
    url: 'https://www.nytimes.com/games/wordle/index.html',
    runId: 'run-1',
    puzzleIndex: 2,
  });
  const resultText = 'Wordle 1,234 4/6\n\n🟨⬛🟩';

  assert.equal(harness.api.sendPuzzleScore(resultText), true);
  const message = harness.messages.at(-1);
  assert.equal(message.type, 'PUZZLE_SCORE');
  assert.equal(message.data.gameName, 'Wordle');
  assert.equal(
    message.data.gameUrl,
    'https://www.nytimes.com/games/wordle/index.html'
  );
  assert.equal(message.data.resultText, resultText);
  assert.equal(message.data.runId, 'run-1');
  assert.equal(message.data.puzzleIndex, 2);
});

test('Share text is ignored when the page has no configured game', () => {
  const harness = createHarness();
  assert.equal(harness.api.sendPuzzleScore('Unrelated clipboard text'), false);
  assert.deepEqual(harness.messages, []);
});

test('openButton reveals and clicks a nested Copy control', () => {
  const harness = createHarness();
  let menuOpen = false;
  let copyClicks = 0;
  const openButton = {
    innerText: 'Share with friends',
    textContent: 'Share with friends',
    checkVisibility: () => true,
    getAttribute: () => null,
    click() {
      menuOpen = true;
    },
  };
  const copyButton = {
    innerText: 'Copy result',
    textContent: 'Copy result',
    checkVisibility: () => menuOpen,
    getAttribute: () => null,
    click() {
      copyClicks++;
    },
  };
  harness.document.querySelectorAll = (query) =>
    query === 'button' ? [openButton, copyButton] : [];
  harness.api.arm(
    {
      name: 'Flagle',
      url: 'https://www.nytimes.com/games/wordle/index.html',
      winCheck: wordleWin,
      loseCheck: null,
      scoreButton: {
        query: 'button',
        text: 'Copy result',
        openButton: { query: 'button', text: 'Share with friends' },
        attempts: 3,
      },
    },
    'test'
  );
  harness.set(wordleKey, {
    states: { today: { data: { status: 'WIN' } } },
  });

  harness.api.scan(null);
  assert.equal(menuOpen, true);
  assert.equal(copyClicks, 0);
  assert.equal(harness.pendingTimeouts(), 1);

  harness.runNextTimeout();
  assert.equal(copyClicks, 1);
});

test('frameUrl games arm only inside their matching subframe', () => {
  const dordle = {
    name: 'Dordle',
    url: 'https://dordle.online/',
    frameUrl: 'https://dordle.online/game/dordle/index.html',
  };
  const topHarness = createHarness(
    {},
    {},
    {
      href: 'https://dordle.online/',
      origin: 'https://dordle.online',
      pathname: '/',
      isSubframe: false,
    }
  );
  assert.equal(topHarness.api.pageMatchesPuzzle(dordle, [dordle]), false);

  const frameHarness = createHarness(
    {},
    {},
    {
      href: 'https://dordle.online/game/dordle/index.html',
      origin: 'https://dordle.online',
      pathname: '/game/dordle/index.html',
      isSubframe: true,
    }
  );
  assert.equal(frameHarness.api.pageMatchesPuzzle(dordle, [dordle]), true);
});

test('a root-path puzzle yields to a more specific subpath puzzle on the same origin', () => {
  const puzzles = [
    { name: 'vocalstim', url: 'https://vocalstim.app/' },
    { name: 'Letter Rip', url: 'https://vocalstim.app/rip/' },
  ];
  const ripHarness = createHarness(
    {},
    {},
    {
      href: 'https://vocalstim.app/rip/',
      origin: 'https://vocalstim.app',
      pathname: '/rip/',
    }
  );
  assert.equal(ripHarness.api.pageMatchesPuzzle(puzzles[0], puzzles), false);
  assert.equal(ripHarness.api.pageMatchesPuzzle(puzzles[1], puzzles), true);

  const rootHarness = createHarness(
    {},
    {},
    {
      href: 'https://vocalstim.app/',
      origin: 'https://vocalstim.app',
      pathname: '/',
    }
  );
  assert.equal(rootHarness.api.pageMatchesPuzzle(puzzles[0], puzzles), true);
  assert.equal(rootHarness.api.pageMatchesPuzzle(puzzles[1], puzzles), false);
});

test('Duotrigordle history distinguishes a numeric win from a null loss', () => {
  const winCheck = {
    type: 'storage',
    key: 'duotrigordle-stats',
    entryPath: 'history.*',
    path: 'guesses',
    increases: true,
  };
  const loseCheck = {
    type: 'storage',
    key: 'duotrigordle-stats',
    entryPath: 'history.*',
    path: 'guesses',
    equals: null,
  };

  const winHarness = createHarness({
    'duotrigordle-stats': {
      history: [
        { id: 100, guesses: 35 },
        { id: 101, guesses: null },
      ],
    },
  });
  arm(winHarness, winCheck, loseCheck);
  assert.deepEqual(winHarness.statuses(), []);

  winHarness.set('duotrigordle-stats', {
    history: [
      { id: 100, guesses: 35 },
      { id: 101, guesses: null },
      { id: 102, guesses: 36 },
    ],
  });
  winHarness.api.scan(null);
  assert.deepEqual(winHarness.statuses(), ['WIN']);

  const loseHarness = createHarness({
    'duotrigordle-stats': {
      history: [
        { id: 100, guesses: 35 },
        { id: 101, guesses: null },
      ],
    },
  });
  arm(loseHarness, winCheck, loseCheck);
  loseHarness.set('duotrigordle-stats', {
    history: [
      { id: 100, guesses: 35 },
      { id: 101, guesses: null },
      { id: 102, guesses: null },
    ],
  });
  loseHarness.api.scan(null);
  assert.deepEqual(loseHarness.statuses(), ['LOSE']);
});
