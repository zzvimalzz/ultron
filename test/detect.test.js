'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-detect-'));
Object.assign(process.env, { HOME: TEMP, USERPROFILE: TEMP, LOCALAPPDATA: path.join(TEMP, 'Local'), APPDATA: path.join(TEMP, 'Roaming') });

const { parseClaudeInit, parseClaudeUsage, parseCodexReplies, parseOpencodeLimits, parseOpencodeModels, tierOf } = require('../src/hub/cli');
const { effectiveTier, eligible } = require('../src/main/crew');
const { healAccount, merge } = require('../src/main/detect');

test('parseClaudeInit reads the plan and each model with its effort levels', () => {
  const reply = {
    type: 'control_response',
    response: {
      subtype: 'success',
      response: {
        account: { subscriptionType: 'pro', email: 'someone@example.com' },
        models: [
          { value: 'default', displayName: 'Default (recommended)', description: 'The usual one', supportedEffortLevels: ['low', 'medium'] },
          { value: 'model-big', displayName: 'Big', description: 'Most capable', supportsEffort: true, supportedEffortLevels: ['low', 'high'] },
          { value: 'model-small', displayName: 'Small', supportsEffort: false },
        ],
      },
    },
  };
  assert.deepStrictEqual(parseClaudeInit(reply), {
    plan: 'pro', email: 'someone@example.com', tier: 'paid', limits: null,
    models: [
      { id: '', label: 'Default', description: 'The usual one', efforts: ['low', 'medium'] },
      { id: 'model-big', label: 'Big', description: 'Most capable', efforts: ['low', 'high'] },
      { id: 'model-small', label: 'Small', description: '', efforts: [] },
    ],
  });
});

test('parseCodexReplies joins model pages, drops hidden models and reads both limit windows', () => {
  const effort = reasoningEffort => ({ reasoningEffort });
  const found = parseCodexReplies({
    modelPages: [
      { data: [{ model: 'gpt-a', displayName: 'A', supportedReasoningEfforts: [effort('low'), effort('high')] }, { model: 'gpt-hidden', hidden: true }], nextCursor: 'next' },
      { data: [{ model: 'gpt-b', displayName: 'B', description: 'Fast' }] },
    ],
    account: { account: { planType: 'free', email: 'someone@example.com' } },
    rateLimits: { rateLimits: { primary: { usedPercent: 11, windowDurationMins: 300, resetsAt: 1800000000 }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: 1800500000 } } },
  });
  assert.strictEqual(found.plan, 'free');
  assert.strictEqual(found.email, 'someone@example.com');
  assert.strictEqual(found.tier, 'free');
  assert.deepStrictEqual(found.models.map(m => m.id), ['', 'gpt-a', 'gpt-b']);
  assert.deepStrictEqual(found.models[1].efforts, ['low', 'high']);
  assert.deepStrictEqual(found.models[0], { id: '', label: 'Default', description: '', efforts: ['low', 'high'] });
  assert.deepStrictEqual(found.limits, { windows: [{ minutes: 300, percent: 11, resetsAt: 1800000000000 }, { minutes: 10080, percent: 40, resetsAt: 1800500000000 }] });
});

test('plan names map to tiers, and anything unrecognised is unknown', () => {
  const table = [
    ['claude', 'free', 'free'], ['claude', 'pro', 'paid'], ['claude', 'max', 'paid'], ['claude', 'team', 'team'], ['claude', 'enterprise', 'team'],
    ['chatgpt', 'free', 'free'], ['chatgpt', 'plus', 'paid'], ['chatgpt', 'pro', 'paid'], ['chatgpt', 'team', 'team'], ['chatgpt', 'business', 'team'],
    ['chatgpt', 'mystery', 'unknown'], ['claude', null, 'unknown'],
  ];
  for (const [provider, plan, tier] of table) assert.strictEqual(tierOf(provider, plan), tier, `${provider} ${plan}`);
});

test('a detected plan wins over the user\'s answer, which only fills in while detection cannot tell', () => {
  const answered = { provider: 'claude', planAnswer: 'pro' };
  assert.strictEqual(effectiveTier(answered, 'free'), 'free');
  assert.strictEqual(effectiveTier(answered, 'unknown'), 'paid');
  assert.strictEqual(effectiveTier({ provider: 'claude', planAnswer: 'paid' }, 'unknown'), 'paid');
  assert.strictEqual(effectiveTier({ provider: 'chatgpt', planAnswer: 'business' }, 'unknown'), 'team');
  assert.strictEqual(effectiveTier({ provider: 'claude', planAnswer: null }, 'unknown'), 'unknown');
  assert.strictEqual(eligible(answered, 'unknown'), true);
  assert.strictEqual(eligible({ provider: 'claude' }, 'team'), true);
  assert.strictEqual(eligible({ provider: 'claude' }, 'free'), false);
  assert.strictEqual(eligible({ provider: 'claude' }, 'unknown'), false);
  assert.strictEqual(eligible({ provider: 'opencode' }, 'paid'), false, 'OpenCode takes no work yet');
});

const models = [
  { id: '', label: 'Default', efforts: ['low', 'high'] },
  { id: 'big', label: 'Big', efforts: ['low', 'medium', 'high', 'max'] },
  { id: 'small', label: 'Small', efforts: [] },
];

test('a saved model the CLI no longer lists goes back to the default, and so does an unsupported effort', () => {
  assert.strictEqual(healAccount({ model: 'big', effort: 'max' }, models), null);
  assert.deepStrictEqual(healAccount({ model: 'gone', effort: 'low' }, models), { model: '', effort: 'low', modelReset: true });
  assert.deepStrictEqual(healAccount({ model: 'gone', effort: 'max' }, models), { model: '', effort: '', modelReset: true });
  assert.deepStrictEqual(healAccount({ model: 'small', effort: 'low' }, models), { model: 'small', effort: '', modelReset: false });
  assert.strictEqual(healAccount({ model: 'gone', effort: '' }, []), null);
});

test('CLI versions: read from the --version text, compared part by part', () => {
  const { newer, versionIn } = require('../src/main/cliversion');
  assert.strictEqual(versionIn('2.1.340 (Claude Code)'), '2.1.340');
  assert.strictEqual(versionIn('codex-cli 0.177.3'), '0.177.3');
  assert.strictEqual(versionIn('no digits'), '');
  assert.ok(newer('2.1.346', '2.1.340'));
  assert.ok(newer('0.200.0', '0.177.3'));
  assert.ok(!newer('2.1.340', '2.1.340'));
  assert.ok(!newer('1.9.9', '2.0.0'));
  assert.ok(!newer('19.9903.1', '19.9903.1.0'));
  assert.ok(newer('26.1209.2770.1', '26.1209.2770.0'));
  assert.strictEqual(versionIn('OpenAI.Codex_26.1209.2770.0_x64'), '26.1209.2770.0');
  const { newestIn } = require('../src/main/appversion');
  assert.strictEqual(newestIn('a AnthropicClaude-19.9902.0-full.nupkg\nb AnthropicClaude-19.9903.1-full.nupkg', /AnthropicClaude-(\d+(?:\.\d+){2})-full\.nupkg/g), '19.9903.1');
  assert.strictEqual(newestIn('nothing', /x(\d+)/g), '');
});

test('the newest CLI version is read from the update channel set in its settings', () => {
  const { releaseTag } = require('../src/main/cliversion');
  const cli = { channelKey: 'autoUpdatesChannel', defaultHome: fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-')) };
  assert.strictEqual(releaseTag(cli), 'latest');
  fs.writeFileSync(path.join(cli.defaultHome, 'settings.json'), JSON.stringify({ autoUpdatesChannel: 'stable' }));
  assert.strictEqual(releaseTag(cli), 'stable');
  assert.strictEqual(releaseTag({ defaultHome: cli.defaultHome }), 'latest');
  fs.rmSync(cli.defaultHome, { recursive: true });
});

test('OpenCode reports its plan by what its limits answer holds', () => {
  const window = (percent, resetsAt) => ({ percent, limited: false, resetsAt });
  const go = parseOpencodeLimits({ workspace: {}, go: { rolling: window(12, 5000), weekly: window(40, 9000), monthly: window(3, null) }, budgets: [] });
  assert.deepStrictEqual([go.plan, go.tier, go.limits.unmetered], ['Go', 'paid', false]);
  assert.deepStrictEqual(go.limits.windows, [{ minutes: 300, percent: 12, resetsAt: 5000 }, { minutes: 10080, percent: 40, resetsAt: 9000 }, { minutes: 43200, percent: 3, resetsAt: 0 }]);
  assert.deepStrictEqual(parseOpencodeLimits({ workspace: {}, budgets: [] }), { plan: 'Free', tier: 'free', limits: { windows: [], unmetered: true } });
  assert.strictEqual(parseOpencodeLimits({ workspace: {}, budgets: [{}] }).plan, 'Console');
  assert.deepStrictEqual(parseOpencodeLimits(null), { plan: null, tier: 'unknown', limits: { windows: [], unmetered: true } });
});

test('OpenCode models are its provider/model lines, after a Default entry', () => {
  const models = parseOpencodeModels('opencode/big-pickle\r\nanthropic/claude-x.1\nwarning: not a model\n\n');
  assert.deepStrictEqual(models.map(m => [m.id, m.label, m.description]), [['', 'Default', ''], ['opencode/big-pickle', 'big-pickle', 'opencode'], ['anthropic/claude-x.1', 'claude-x.1', 'anthropic']]);
  assert.throws(() => parseOpencodeModels(''), /No models/);
});
